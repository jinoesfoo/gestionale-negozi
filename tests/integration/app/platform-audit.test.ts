import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { changePlatformAdmin, nominateAdmin } from '../../fixtures/admin';
import { rolledBack, sqlStateOf } from '../../fixtures/admin-panel';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';

// La lettura del registro di piattaforma, admin_platform_audit(p_filters jsonb, p_limit int, p_offset int) (08 OPS-022
// e §Registro; 02 §Funzioni di piattaforma, riga di admin_platform_audit; 07 §Letture; note del piano di OPS-T08,
// decisioni 2 e 13, e contratto della fase test, tests/ops-t08-contratto.md, «Database»). Si chiama come la chiamerà
// src/server/db/audit-read.ts dentro withUser(adminId): da app_user, in una transazione con app.user_id
// dell'amministratore e app.shop_id vuoto (tests/fixtures/admin-panel.ts, come admin-panel-reads.test.ts). Il contratto:
// - restituisce le sole righe con shop_id NULL, dalla più recente (created_at DESC, id DESC), con le colonne id,
//   created_at, actor_type, actor_user_id, actor_email (l'email dell'utente autore, NULL se l'utente non esiste più o
//   per le righe senza utente), action, object_type, object_id, before, after, ip, user_agent;
// - filtri in p_filters: action (uguale), user (id esatto, oppure email senza distinzione di maiuscole), from e to
//   ('AAAA-MM-GG', giorni di Roma compresi); p_limit da 1 a 200, p_offset da 0;
// - una chiave sconosciuta, un valore che non è testo, una data non valida, p_limit fuori da 1–200 o p_offset negativo
//   → 22023;
// - fuori da withUser (senza app.user_id), per un utente che non è amministratore (anche con la nomina revocata) e con
//   un contesto di negozio (app.shop_id impostato, come le altre funzioni del pannello) → 42501.
// Le righe di piattaforma di questo file le scrive il proprietario con azioni che portano un'etichetta casuale
// (ops_t08_<etichetta>_…), e ogni prova filtra per la sua azione: il database è condiviso con gli altri file. Alla fine
// si cancellano per azione. La funzione nasce in fase codice: finché manca, le prove falliscono (42883).

const owner = () => rolePool('owner');
const app = () => rolePool('app');
const RUN = randomBytes(4).toString('hex');
const PREFIX = `ops_t08_${RUN}_`;
const users: TestUser[] = [];
const shops: TestShop[] = [];

/** Un'azione di questo file. */
const action = (name: string) => `${PREFIX}${name}`;

afterAll(async () => {
  await owner().query('DELETE FROM public.audit_log WHERE shop_id IS NULL AND left(action, $2) = $1', [
    PREFIX,
    PREFIX.length,
  ]);
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await deleteTestUsers(
    owner(),
    users.map((user) => user.id),
  );
  await closeRolePools();
});

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  users.push(user);
  return user;
}

async function newAdmin(label: string): Promise<TestUser> {
  const user = await newUser(label);
  await nominateAdmin(owner(), user.id);
  return user;
}

interface PlatformRowInput {
  action: string;
  actorType?: 'user' | 'admin' | 'system';
  actorUserId?: string | null;
  objectType?: string | null;
  objectId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  userAgent?: string | null;
  /** Il negozio della riga: senza, una riga di piattaforma (shop_id NULL). */
  shopId?: string;
  /** L'id della riga; senza, quello del DEFAULT. */
  id?: string;
  /** created_at esatto… */
  at?: Date;
  /** …oppure a quest'ora di Roma (giorno AAAA-MM-GG e ora HH:MM:SS)… */
  romeAt?: { day: string; time: string };
  /** …oppure now() meno questi secondi (predefinito 60). */
  secondsAgo?: number;
}

/** Una riga di audit_log scritta dal proprietario; restituisce id e created_at. */
async function insertRow(input: PlatformRowInput): Promise<{ id: string; createdAt: Date }> {
  const result = await owner().query<{ id: string; createdAt: Date }>(
    `INSERT INTO public.audit_log
       (id, shop_id, actor_type, actor_user_id, action, object_type, object_id, before, after, ip, user_agent, created_at)
     VALUES (coalesce($1::uuid, uuidv7()), $2::uuid, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::inet, $11,
             CASE WHEN $12::timestamptz IS NOT NULL THEN $12::timestamptz
                  WHEN $13::date IS NOT NULL THEN ($13::date + $14::time) AT TIME ZONE 'Europe/Rome'
                  ELSE now() - make_interval(secs => $15::double precision) END)
     RETURNING id::text AS id, created_at AS "createdAt"`,
    [
      input.id ?? null,
      input.shopId ?? null,
      input.actorType ?? 'system',
      input.actorUserId ?? null,
      input.action,
      input.objectType ?? 'prova',
      input.objectId ?? null,
      input.before === undefined ? null : JSON.stringify(input.before),
      input.after === undefined ? null : JSON.stringify(input.after),
      input.ip ?? null,
      input.userAgent ?? null,
      input.at ?? null,
      input.romeAt?.day ?? null,
      input.romeAt?.time ?? '00:00:00',
      input.secondsAgo ?? 60,
    ],
  );
  return result.rows[0]!;
}

const CALL = 'SELECT * FROM public.admin_platform_audit($1::jsonb, $2::int, $3::int)';

interface AuditCall {
  fields: string[];
  rows: Record<string, unknown>[];
}

/** admin_platform_audit chiamata da app_user dentro withUser(userId), in una transazione annullata. */
async function platformAudit(
  userId: string,
  filters: Record<string, unknown>,
  limit = 200,
  offset = 0,
): Promise<AuditCall> {
  return rolledBack(app(), { userId }, async (client) => {
    const result = await client.query<Record<string, unknown>>(CALL, [JSON.stringify(filters), limit, offset]);
    return { fields: result.fields.map((field) => field.name), rows: result.rows };
  });
}

/** Gli id delle righe restituite, nell'ordine. */
async function idsOf(userId: string, filters: Record<string, unknown>, limit = 200, offset = 0): Promise<string[]> {
  return (await platformAudit(userId, filters, limit, offset)).rows.map((row) => String(row.id));
}

/** Il giorno di Roma di oggi più offset giorni (AAAA-MM-GG), dal database. */
async function romeDay(offset: number): Promise<string> {
  const result = await owner().query<{ day: string }>(
    "SELECT ((now() AT TIME ZONE 'Europe/Rome')::date + $1::int)::text AS day",
    [offset],
  );
  return result.rows[0]!.day;
}

const COLUMNS = [
  'id',
  'created_at',
  'actor_type',
  'actor_user_id',
  'actor_email',
  'action',
  'object_type',
  'object_id',
  'before',
  'after',
  'ip',
  'user_agent',
];

describe('admin_platform_audit: righe, ordine e colonne (OPS-022)', () => {
  it('OPS-022: restituisce le sole righe di piattaforma (shop_id NULL) dell’azione filtrata, dalla più recente per created_at e poi per id, con le colonne del contratto nell’ordine', async () => {
    const admin = await newAdmin('pa-ordine');
    const shop = await createTestShop(owner(), 'pa-ordine');
    shops.push(shop);
    const filtered = action('ordine');
    const oldest = await insertRow({ action: filtered, secondsAgo: 180 });
    const older = await insertRow({ action: filtered, secondsAgo: 120 });
    const at = new Date(Date.now() - 30_000);
    const twins = [randomUUID(), randomUUID()];
    for (const id of twins) await insertRow({ action: filtered, id, at });
    await insertRow({ action: filtered, shopId: shop.id, secondsAgo: 10 });
    await insertRow({ action: action('ordine_altra'), secondsAgo: 5 });

    const result = await platformAudit(admin.id, { action: filtered });
    expect(result.fields).toEqual(COLUMNS);
    expect(result.rows.map((row) => String(row.id))).toEqual([...[...twins].sort().reverse(), older.id, oldest.id]);
    expect(result.rows.every((row) => row.action === filtered)).toBe(true);
  });

  it('OPS-022: actor_email è l’email dell’utente autore; NULL per un utente che non esiste più e per una riga senza utente; le altre colonne come scritte', async () => {
    const admin = await newAdmin('pa-email');
    const author = await newUser('pa-autore');
    const gone = `prova-sparito-${RUN}`;
    const filtered = action('email');
    const byAuthor = await insertRow({
      action: filtered,
      actorType: 'user',
      actorUserId: author.id,
      objectType: 'user',
      objectId: author.id,
      before: { twoFactor: false },
      after: { twoFactor: true },
      ip: '198.51.100.9',
      userAgent: 'Agente di prova',
      secondsAgo: 90,
    });
    const byGone = await insertRow({ action: filtered, actorType: 'admin', actorUserId: gone, secondsAgo: 60 });
    const bySystem = await insertRow({ action: filtered, actorType: 'system', secondsAgo: 30 });

    const { rows } = await platformAudit(admin.id, { action: filtered });
    expect(rows).toEqual([
      expect.objectContaining({ id: bySystem.id, actor_type: 'system', actor_user_id: null, actor_email: null }),
      expect.objectContaining({ id: byGone.id, actor_type: 'admin', actor_user_id: gone, actor_email: null }),
      {
        id: byAuthor.id,
        created_at: byAuthor.createdAt,
        actor_type: 'user',
        actor_user_id: author.id,
        actor_email: author.email,
        action: filtered,
        object_type: 'user',
        object_id: author.id,
        before: { twoFactor: false },
        after: { twoFactor: true },
        ip: '198.51.100.9',
        user_agent: 'Agente di prova',
      },
    ]);
  });
});

describe('admin_platform_audit: filtri, limite e scarto (OPS-022)', () => {
  it('OPS-022: il filtro user trova le righe per id esatto oppure per email senza distinzione di maiuscole; un id con le maiuscole cambiate non trova nulla; l’id di un utente che non esiste più trova le sue righe', async () => {
    const admin = await newAdmin('pa-utente');
    const first = await newUser('pa-primo');
    const second = await newUser('pa-secondo');
    const gone = `prova-sparito-utente-${RUN}`;
    const filtered = action('utente');
    const firstRows = [
      await insertRow({ action: filtered, actorType: 'user', actorUserId: first.id, secondsAgo: 120 }),
      await insertRow({ action: filtered, actorType: 'user', actorUserId: first.id, secondsAgo: 90 }),
    ];
    const secondRow = await insertRow({ action: filtered, actorType: 'user', actorUserId: second.id, secondsAgo: 60 });
    const goneRow = await insertRow({ action: filtered, actorType: 'user', actorUserId: gone, secondsAgo: 30 });
    await insertRow({ action: filtered, actorType: 'system', secondsAgo: 10 });
    const firstIds = firstRows.map((row) => row.id).reverse();

    expect(await idsOf(admin.id, { action: filtered, user: first.id }), 'id').toEqual(firstIds);
    expect(await idsOf(admin.id, { action: filtered, user: first.email.toUpperCase() }), 'email maiuscola').toEqual(
      firstIds,
    );
    const mixed = second.email.replace(/^./, (c) => c.toUpperCase());
    expect(await idsOf(admin.id, { action: filtered, user: mixed }), 'email mista').toEqual([secondRow.id]);
    expect(await idsOf(admin.id, { action: filtered, user: first.id.toUpperCase() }), 'id maiuscolo').toEqual([]);
    expect(await idsOf(admin.id, { action: filtered, user: gone }), 'utente che non esiste più').toEqual([goneRow.id]);
  });

  it('OPS-022: il filtro action è un’uguaglianza (non un prefisso)', async () => {
    const admin = await newAdmin('pa-azione');
    const exact = await insertRow({ action: action('azione'), secondsAgo: 30 });
    await insertRow({ action: action('azione_lunga'), secondsAgo: 20 });
    expect(await idsOf(admin.id, { action: action('azione') })).toEqual([exact.id]);
  });

  it('OPS-022: from e to sono giorni di Roma compresi: una riga alle 23:30 di Roma del giorno «to» c’è, una alle 00:30 di Roma del giorno dopo no (in UTC sono lo stesso giorno)', async () => {
    const admin = await newAdmin('pa-date');
    const day = await romeDay(-10);
    const next = await romeDay(-9);
    const filtered = action('date');
    const evening = await insertRow({ action: filtered, romeAt: { day, time: '23:30:00' } });
    const night = await insertRow({ action: filtered, romeAt: { day: next, time: '00:30:00' } });
    const recent = await insertRow({ action: filtered, secondsAgo: 30 });

    expect(await idsOf(admin.id, { action: filtered, to: day })).toEqual([evening.id]);
    expect(await idsOf(admin.id, { action: filtered, from: next })).toEqual([recent.id, night.id]);
    expect(await idsOf(admin.id, { action: filtered, from: day, to: day })).toEqual([evening.id]);
    expect(await idsOf(admin.id, { action: filtered, from: next, to: next })).toEqual([night.id]);
    expect(await idsOf(admin.id, { action: filtered, from: day, to: next })).toEqual([night.id, evening.id]);
  });

  it('OPS-022: p_limit e p_offset scorrono le righe dalla più recente; p_limit 1 e 200 sono ammessi', async () => {
    const admin = await newAdmin('pa-pagine');
    const filtered = action('pagine');
    const rows: string[] = [];
    for (const secondsAgo of [50, 40, 30, 20, 10]) rows.push((await insertRow({ action: filtered, secondsAgo })).id);
    const newestFirst = [...rows].reverse();

    expect(await idsOf(admin.id, { action: filtered }, 2, 0)).toEqual(newestFirst.slice(0, 2));
    expect(await idsOf(admin.id, { action: filtered }, 2, 2)).toEqual(newestFirst.slice(2, 4));
    expect(await idsOf(admin.id, { action: filtered }, 2, 4)).toEqual(newestFirst.slice(4));
    expect(await idsOf(admin.id, { action: filtered }, 200, 5)).toEqual([]);
    expect(await idsOf(admin.id, { action: filtered }, 1, 0)).toEqual(newestFirst.slice(0, 1));
    expect(await idsOf(admin.id, { action: filtered }, 200, 0)).toEqual(newestFirst);
  });

  it.each([
    ['una chiave sconosciuta', { pippo: 'x' }, 10, 0],
    ['action non testo', { action: 5 }, 10, 0],
    ['user non testo', { user: true }, 10, 0],
    ['from non testo', { from: ['2026-12-01'] }, 10, 0],
    ['un mese che non esiste', { from: '2026-13-01' }, 10, 0],
    ['un giorno che non esiste', { to: '2026-02-30' }, 10, 0],
    ['una data in un altro formato', { to: '01/12/2026' }, 10, 0],
    ['p_limit 0', {}, 0, 0],
    ['p_limit 201', {}, 201, 0],
    ['p_offset −1', {}, 10, -1],
  ] as const)('OPS-022: %s → 22023', async (_label, filters, limit, offset) => {
    const admin = await newAdmin('pa-22023');
    expect(await sqlStateOf(app(), { userId: admin.id }, CALL, [JSON.stringify(filters), limit, offset])).toBe('22023');
  });
});

describe('admin_platform_audit: chi la può chiamare (OPS-022, NEG-006)', () => {
  it('OPS-022 NEG-006: fuori da withUser (senza app.user_id), per un utente che non è amministratore, per un amministratore con la nomina revocata e con un contesto di negozio → 42501; dentro withUser di un amministratore riesce', async () => {
    const admin = await newAdmin('pa-perm');
    const plain = await newUser('pa-semplice');
    const revoked = await newAdmin('pa-revocato');
    await changePlatformAdmin(owner(), revoked.id, { active: false });
    const shop = await createTestShop(owner(), 'pa-perm');
    shops.push(shop);
    const values = ['{}', 10, 0];

    expect(await sqlStateOf(app(), {}, CALL, values), 'senza utente').toBe('42501');
    expect(await sqlStateOf(app(), { userId: plain.id }, CALL, values), 'non amministratore').toBe('42501');
    expect(await sqlStateOf(app(), { userId: revoked.id }, CALL, values), 'nomina revocata').toBe('42501');
    expect(
      await sqlStateOf(app(), { userId: admin.id, shopId: shop.id }, CALL, values),
      'amministratore in un negozio',
    ).toBe('42501');
    expect(await sqlStateOf(app(), { userId: admin.id }, CALL, values), 'amministratore dentro withUser').toBeNull();
  });
});

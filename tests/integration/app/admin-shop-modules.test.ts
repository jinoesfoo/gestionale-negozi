import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { checkModuleGrantInput, grantModule, revokeModule } from '@/server/admin/shop-modules';
import { closeDb } from '@/server/db/client';
import { nominateAdmin } from '../../fixtures/admin';
import { sqlStateOf } from '../../fixtures/admin-panel';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { romeToday } from '../../fixtures/sdi-invoices';
import { grantTestModule } from '../../fixtures/shop-modules';
import { createTestShop, deleteTestShops, shopAudit, type TestShop } from '../../fixtures/shops';

// I moduli in prova o in omaggio dal pannello (07 ADM-005 e ADM-010; 04 MOD-005, MOD-006, MOD-007 e MOD-009; 02, righe
// 146-147; note del piano di ADM-T03 (2) e (3) e della fase test (b) e (c), 17/12/2026), sul database vero:
// checkModuleGrantInput, grantModule e revokeModule di src/server/admin/shop-modules.ts, che chiamano admin_grant_module
// e admin_revoke_module dentro withShop({ shopId, userId: adminId, actor: 'admin' }). Il contratto provato qui:
// - grantModule(adminId, shopId, { module, source, endsAt }) → { ok: true } oppure { ok: false, code }: la prova
//   (`trial`) finisce a now + 14 giorni (platform.moduleTrialDays, calcolati da checkModuleGrantInput), l'omaggio
//   (`gift`) senza scadenza o fino alla fine del giorno scelto; la riga ha starts_at = now() e created_by
//   l'amministratore; TRIAL_USED per una seconda prova dello stesso modulo (anche dopo la revoca o la fine della prima:
//   l'indice shop_modules_one_trial), MODULE_ACTIVE se il modulo ha già una riga attiva di qualunque origine (anche
//   plan o purchase), SHOP_CLOSED su un negozio closed, SHOP_NOT_FOUND per un negozio sconosciuto; un rifiuto non scrive
//   nulla;
// - revokeModule(adminId, shopId, module) → { ok: true } oppure NOTHING_TO_REVOKE: ends_at = now() sulle sole righe
//   trial e gift attive del modulo, senza cancellarle; le righe plan e purchase e quelle già finite non cambiano;
// - le righe di registro module_granted e module_revoked le scrive la funzione, nella stessa transazione: actor_type
//   'admin', actor_user_id l'amministratore, object_type 'shop_module', object_id l'id della riga, after con module e
//   source, senza IP né user agent (la funzione non li riceve);
// - le funzioni chiamate da app_user con il contesto di un altro negozio (app.shop_id diverso da p_shop_id), da chi non
//   è amministratore o senza utente danno 42501; app_user non scrive shop_modules direttamente (MOD-009).
// Le prove (`trial`) scritte qui finiscono oltre 3 giorni: trials_ending, chiamata in parallelo dai test del worker,
// prenota le prove di tutti i negozi del database condiviso. Negozi e utenti si cancellano alla fine (shop_modules e
// audit_log in cascata). In fase test il modulo src/server/admin/shop-modules.ts e le funzioni non esistono: il file
// fallisce al caricamento.

const owner = () => rolePool('owner');
const app = () => rolePool('app');
const RUN = randomBytes(4).toString('hex');
const DAY_SECONDS = 86_400;
const DAY_MS = DAY_SECONDS * 1000;
const TRIAL_DAYS = 14;
const TOLERANCE_MS = 60_000;
const shops: TestShop[] = [];
const users: TestUser[] = [];
let shopCounter = 0;

afterAll(async () => {
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await deleteTestUsers(
    owner(),
    users.map((user) => user.id),
  );
  await closeDb();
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

async function newShop(status: 'trial' | 'closed' = 'trial'): Promise<TestShop> {
  shopCounter += 1;
  const shop = await createTestShop(owner(), `adm3m-${shopCounter}`, { status });
  shops.push(shop);
  return shop;
}

interface ModuleRow {
  id: string;
  source: string;
  stripe_subscription_item_id: string | null;
  starts_at: Date;
  ends_at: Date | null;
  created_by: string;
}

/** Le righe di shop_modules del negozio per il modulo, dalla più vecchia. */
async function moduleRows(shopId: string, moduleCode: string): Promise<ModuleRow[]> {
  const result = await owner().query<ModuleRow>(
    `SELECT id::text AS id, source, stripe_subscription_item_id, starts_at, ends_at, created_by
       FROM public.shop_modules WHERE shop_id = $1::uuid AND module_code = $2 ORDER BY created_at, id`,
    [shopId, moduleCode],
  );
  return result.rows;
}

/** Tutte le righe di shop_modules del negozio, per confrontarle prima e dopo un rifiuto. */
async function allModuleRows(shopId: string): Promise<unknown[]> {
  const result = await owner().query(
    `SELECT id::text AS id, module_code, source, starts_at, ends_at FROM public.shop_modules
      WHERE shop_id = $1::uuid ORDER BY id`,
    [shopId],
  );
  return result.rows;
}

/** L'ora del database: una transazione aperta dopo questa lettura ha now() uguale o successivo. */
async function databaseNow(): Promise<Date> {
  return (await owner().query<{ now: Date }>('SELECT now() AS now')).rows[0]!.now;
}

/** Una riga plan o purchase, come la scrive la sincronizzazione con Stripe (voce obbligatoria). */
async function insertPaidModule(shopId: string, moduleCode: string, source: 'plan' | 'purchase'): Promise<string> {
  const result = await owner().query<{ id: string }>(
    `INSERT INTO public.shop_modules (shop_id, module_code, source, stripe_subscription_item_id, starts_at, created_by)
     VALUES ($1::uuid, $2, $3, $4, now() - interval '1 day', 'system:stripe') RETURNING id::text AS id`,
    [shopId, moduleCode, source, `si_adm3_${RUN}_${randomBytes(3).toString('hex')}`],
  );
  return result.rows[0]!.id;
}

/** Una prova già finita (iniziata 20 giorni fa, finita 6 giorni fa), scritta dal proprietario. */
async function insertEndedTrial(shopId: string, moduleCode: string): Promise<string> {
  const result = await owner().query<{ id: string }>(
    `INSERT INTO public.shop_modules (shop_id, module_code, source, starts_at, ends_at, created_by)
     VALUES ($1::uuid, $2, 'trial', now() - interval '20 days', now() - interval '6 days', 'test:adm-t03')
     RETURNING id::text AS id`,
    [shopId, moduleCode],
  );
  return result.rows[0]!.id;
}

const gift = (module: string, endsAt: Date | null = null) => ({ module, source: 'gift' as const, endsAt });
const trial = (module: string) => ({
  module,
  source: 'trial' as const,
  endsAt: new Date(Date.now() + TRIAL_DAYS * DAY_MS),
});

describe('grantModule (ADM-005, MOD-007)', () => {
  it('ADM-005 MOD-007 ADM-010: la prova dura 14 giorni: riga trial con starts_at = now(), ends_at 14 giorni dopo e created_by l’amministratore; module_granted con actor_type admin', async () => {
    const admin = await newAdmin('mod-prova');
    const shop = await newShop();
    const check = checkModuleGrantInput({ module: 'whatsapp', source: 'trial' }, new Date());
    expect(check).toEqual({ ok: true, input: { module: 'whatsapp', source: 'trial', endsAt: expect.any(Date) } });
    if (!check.ok) return;

    const before = await databaseNow();
    expect(await grantModule(admin.id, shop.id, check.input)).toEqual({ ok: true });
    const after = await databaseNow();
    const rows = await moduleRows(shop.id, 'whatsapp');
    expect(rows).toEqual([
      {
        id: expect.any(String),
        source: 'trial',
        stripe_subscription_item_id: null,
        starts_at: expect.any(Date),
        ends_at: check.input.endsAt,
        created_by: admin.id,
      },
    ]);
    const row = rows[0]!;
    expect(row.starts_at.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(row.starts_at.getTime()).toBeLessThanOrEqual(after.getTime());
    expect(Math.abs(row.ends_at!.getTime() - row.starts_at.getTime() - TRIAL_DAYS * DAY_MS)).toBeLessThan(TOLERANCE_MS);

    expect(await shopAudit(owner(), shop.id, ['module_granted'])).toEqual([
      expect.objectContaining({
        actor_type: 'admin',
        actor_user_id: admin.id,
        object_type: 'shop_module',
        object_id: row.id,
        after: expect.objectContaining({ module: 'whatsapp', source: 'trial' }),
        ip: null,
        user_agent: null,
      }),
    ]);
  });

  it('MOD-007 ADM-005: una seconda prova dello stesso modulo è rifiutata con TRIAL_USED, anche dopo la revoca della prima o dopo la sua fine, senza righe nuove né righe di registro', async () => {
    const admin = await newAdmin('mod-seconda');
    const revoked = await newShop();
    expect(await grantModule(admin.id, revoked.id, trial('whatsapp'))).toEqual({ ok: true });
    expect(await revokeModule(admin.id, revoked.id, 'whatsapp')).toEqual({ ok: true });
    const rowsBefore = await allModuleRows(revoked.id);
    expect(await grantModule(admin.id, revoked.id, trial('whatsapp'))).toEqual({ ok: false, code: 'TRIAL_USED' });
    expect(await allModuleRows(revoked.id)).toEqual(rowsBefore);
    expect(await shopAudit(owner(), revoked.id, ['module_granted']), 'solo la prima prova').toHaveLength(1);

    const expired = await newShop();
    await insertEndedTrial(expired.id, 'report');
    expect(await grantModule(admin.id, expired.id, trial('report'))).toEqual({ ok: false, code: 'TRIAL_USED' });
    expect(await moduleRows(expired.id, 'report')).toHaveLength(1);
    expect(await shopAudit(owner(), expired.id, ['module_granted'])).toEqual([]);
    // Una prova finita non impedisce l'omaggio dello stesso modulo.
    expect(await grantModule(admin.id, expired.id, gift('report'))).toEqual({ ok: true });
  });

  it('MOD-007 ADM-005 ADM-010: l’omaggio senza scadenza ha ends_at nullo; con una data finisce alla fine di quel giorno a Roma, come la calcola checkModuleGrantInput', async () => {
    const admin = await newAdmin('mod-omaggio');
    const shop = await newShop();
    expect(await grantModule(admin.id, shop.id, gift('sito'))).toEqual({ ok: true });
    expect(await moduleRows(shop.id, 'sito')).toEqual([
      expect.objectContaining({ source: 'gift', ends_at: null, created_by: admin.id }),
    ]);

    const endsOn = romeToday(new Date(Date.now() + 30 * DAY_MS));
    const check = checkModuleGrantInput({ module: 'report', source: 'gift', endsOn }, new Date());
    expect(check).toEqual({ ok: true, input: { module: 'report', source: 'gift', endsAt: expect.any(Date) } });
    if (!check.ok) return;
    // La fine del giorno a Roma: l'istante appena prima è ancora nel giorno scelto, un secondo dopo non più.
    expect(romeToday(new Date(check.input.endsAt!.getTime() - 1)), 'fino alla fine del giorno scelto').toBe(endsOn);
    expect(romeToday(new Date(check.input.endsAt!.getTime() + 1000)), 'non oltre').not.toBe(endsOn);
    expect(await grantModule(admin.id, shop.id, check.input)).toEqual({ ok: true });
    expect(await moduleRows(shop.id, 'report')).toEqual([
      expect.objectContaining({ source: 'gift', ends_at: check.input.endsAt, created_by: admin.id }),
    ]);

    const granted = await shopAudit(owner(), shop.id, ['module_granted']);
    expect(granted.map((row) => (row.after as { module?: unknown }).module).sort()).toEqual(['report', 'sito']);
    expect(granted.every((row) => row.actor_type === 'admin' && row.actor_user_id === admin.id)).toBe(true);
    expect(granted.every((row) => (row.after as { source?: unknown }).source === 'gift')).toBe(true);
  });

  it('MOD-007 ADM-005: un modulo già attivo, anche per il piano o per un acquisto, non si dà in prova né in omaggio: MODULE_ACTIVE senza righe nuove', async () => {
    const admin = await newAdmin('mod-attivo');
    const shop = await newShop();
    expect(await grantModule(admin.id, shop.id, gift('whatsapp'))).toEqual({ ok: true });
    await insertPaidModule(shop.id, 'cassa', 'plan');
    await insertPaidModule(shop.id, 'sito', 'purchase');
    const before = await allModuleRows(shop.id);

    for (const code of ['whatsapp', 'cassa', 'sito']) {
      expect(await grantModule(admin.id, shop.id, trial(code)), `${code} in prova`).toEqual({
        ok: false,
        code: 'MODULE_ACTIVE',
      });
      expect(await grantModule(admin.id, shop.id, gift(code)), `${code} in omaggio`).toEqual({
        ok: false,
        code: 'MODULE_ACTIVE',
      });
    }
    expect(await allModuleRows(shop.id)).toEqual(before);
    expect(await shopAudit(owner(), shop.id, ['module_granted']), 'solo il primo omaggio').toHaveLength(1);
  });

  it('MOD-006 ADM-005: su un negozio closed SHOP_CLOSED, su un negozio sconosciuto SHOP_NOT_FOUND, senza righe', async () => {
    const admin = await newAdmin('mod-chiuso');
    const closed = await newShop('closed');
    expect(await grantModule(admin.id, closed.id, gift('whatsapp'))).toEqual({ ok: false, code: 'SHOP_CLOSED' });
    expect(await grantModule(admin.id, closed.id, trial('whatsapp'))).toEqual({ ok: false, code: 'SHOP_CLOSED' });
    expect(await allModuleRows(closed.id)).toEqual([]);
    expect(await shopAudit(owner(), closed.id)).toEqual([]);
    expect(await grantModule(admin.id, randomUUID(), gift('whatsapp'))).toEqual({
      ok: false,
      code: 'SHOP_NOT_FOUND',
    });
  });
});

describe('revokeModule (ADM-005, MOD-005)', () => {
  it('MOD-005 MOD-009 ADM-005 ADM-010: togliere un modulo imposta ends_at = now() sulla sola riga gift attiva, senza cancellarla; la riga purchase e l’omaggio già finito non cambiano; module_revoked con actor_type admin', async () => {
    const admin = await newAdmin('mod-togli');
    const shop = await newShop();
    const ended = await grantTestModule(owner(), shop.id, 'whatsapp', {
      source: 'gift',
      startedSecondsAgo: 3 * DAY_SECONDS,
      endsInSeconds: -2 * DAY_SECONDS,
    });
    const purchase = await insertPaidModule(shop.id, 'whatsapp', 'purchase');
    const active = await grantTestModule(owner(), shop.id, 'whatsapp', { source: 'gift' });
    const rowsBefore = new Map((await moduleRows(shop.id, 'whatsapp')).map((row) => [row.id, row]));

    const before = await databaseNow();
    expect(await revokeModule(admin.id, shop.id, 'whatsapp')).toEqual({ ok: true });
    const after = await databaseNow();
    const rows = new Map((await moduleRows(shop.id, 'whatsapp')).map((row) => [row.id, row]));
    expect(rows.size, 'nessuna riga cancellata').toBe(3);
    const revokedEnd = rows.get(active)!.ends_at;
    expect(revokedEnd).not.toBeNull();
    expect(revokedEnd!.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(revokedEnd!.getTime()).toBeLessThanOrEqual(after.getTime());
    expect(rows.get(ended), 'omaggio già finito').toEqual(rowsBefore.get(ended));
    expect(rows.get(purchase), 'riga purchase').toEqual(rowsBefore.get(purchase));

    expect(await shopAudit(owner(), shop.id, ['module_revoked'])).toEqual([
      expect.objectContaining({
        actor_type: 'admin',
        actor_user_id: admin.id,
        object_type: 'shop_module',
        object_id: active,
        after: expect.objectContaining({ module: 'whatsapp', source: 'gift' }),
        ip: null,
        user_agent: null,
      }),
    ]);
    // Resta attivo per l'acquisto, ma non c'è più niente da togliere dal pannello.
    expect(await revokeModule(admin.id, shop.id, 'whatsapp')).toEqual({ ok: false, code: 'NOTHING_TO_REVOKE' });
    expect(await shopAudit(owner(), shop.id, ['module_revoked'])).toHaveLength(1);
  });

  it('ADM-005 MOD-007: togliere una prova data dal pannello la fa finire adesso; un modulo con la sola riga del piano, o senza righe, dà NOTHING_TO_REVOKE', async () => {
    const admin = await newAdmin('mod-togli-prova');
    const shop = await newShop();
    expect(await grantModule(admin.id, shop.id, trial('report'))).toEqual({ ok: true });
    const before = await databaseNow();
    expect(await revokeModule(admin.id, shop.id, 'report')).toEqual({ ok: true });
    const [row] = await moduleRows(shop.id, 'report');
    expect(row!.source).toBe('trial');
    expect(row!.ends_at!.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(row!.ends_at!.getTime()).toBeLessThanOrEqual((await databaseNow()).getTime());

    await insertPaidModule(shop.id, 'cassa', 'plan');
    const planBefore = await moduleRows(shop.id, 'cassa');
    expect(await revokeModule(admin.id, shop.id, 'cassa')).toEqual({ ok: false, code: 'NOTHING_TO_REVOKE' });
    expect(await moduleRows(shop.id, 'cassa'), 'la riga del piano non cambia').toEqual(planBefore);
    expect(await revokeModule(admin.id, shop.id, 'vetrina')).toEqual({ ok: false, code: 'NOTHING_TO_REVOKE' });
    expect(await shopAudit(owner(), shop.id, ['module_revoked']), 'solo la prova tolta').toHaveLength(1);
  });
});

describe('admin_grant_module e admin_revoke_module da app_user (MOD-007, NEG-006)', () => {
  it('MOD-007 NEG-006: con l’amministratore nel contesto del negozio: seconda prova → 23505 sull’indice shop_modules_one_trial; origine, fine o modulo non validi (anche fiscale, non vendibile) → 22023; negozio closed → 55000; niente da togliere o negozio sconosciuto → P0002', async () => {
    const admin = await newAdmin('mod-codici');
    const shop = await newShop();
    const closed = await newShop('closed');
    await insertEndedTrial(shop.id, 'report');
    const unknown = randomUUID();
    const grant = 'SELECT public.admin_grant_module($1::uuid, $2::text, $3::text, $4::timestamptz)';
    const revoke = 'SELECT public.admin_revoke_module($1::uuid, $2::text)';
    const as = (shopId: string) => ({ userId: admin.id, shopId });
    const future = new Date(Date.now() + TRIAL_DAYS * DAY_MS);
    const past = new Date(Date.now() - DAY_MS);

    expect(await sqlStateOf(app(), as(shop.id), grant, [shop.id, 'report', 'trial', future]), 'seconda prova').toBe(
      '23505',
    );
    const invalid: readonly (readonly [label: string, values: unknown[]])[] = [
      ['prova senza fine', [shop.id, 'whatsapp', 'trial', null]],
      ['prova già finita', [shop.id, 'whatsapp', 'trial', past]],
      ['omaggio già finito', [shop.id, 'whatsapp', 'gift', past]],
      ['origine plan', [shop.id, 'whatsapp', 'plan', null]],
      ['origine sconosciuta', [shop.id, 'whatsapp', 'regalo', null]],
      ['modulo sconosciuto', [shop.id, 'inesistente', 'gift', null]],
      ['modulo non vendibile', [shop.id, 'fiscale', 'gift', null]],
    ];
    for (const [label, values] of invalid) {
      expect(await sqlStateOf(app(), as(shop.id), grant, values), label).toBe('22023');
    }
    expect(await sqlStateOf(app(), as(shop.id), grant, [shop.id, 'whatsapp', 'gift', null]), 'ammessa').toBeNull();
    expect(await sqlStateOf(app(), as(closed.id), grant, [closed.id, 'whatsapp', 'gift', null]), 'closed').toBe(
      '55000',
    );
    expect(await sqlStateOf(app(), as(unknown), grant, [unknown, 'whatsapp', 'gift', null]), 'sconosciuto').toBe(
      'P0002',
    );
    expect(await sqlStateOf(app(), as(shop.id), revoke, [shop.id, 'whatsapp']), 'niente da togliere').toBe('P0002');
    expect(await sqlStateOf(app(), as(unknown), revoke, [unknown, 'whatsapp']), 'revoca, sconosciuto').toBe('P0002');
    expect(await moduleRows(shop.id, 'whatsapp'), 'transazioni annullate: nessuna riga').toEqual([]);
  });
});

describe('permessi delle scritture dei moduli (NEG-006, MOD-009)', () => {
  it('NEG-006 ADM-005 ADM-012: admin_grant_module, admin_revoke_module, admin_close_shop e admin_reopen_shop con il contesto di un altro negozio, da chi non è amministratore o senza utente danno 42501', async () => {
    const admin = await newAdmin('mod-contesto');
    const plain = await newUser('mod-non-admin');
    const shop = await newShop();
    const other = await newShop();
    const closed = await newShop('closed');
    await grantTestModule(owner(), shop.id, 'whatsapp', { source: 'gift' });
    const writes: readonly (readonly [name: string, target: TestShop, text: string, values: unknown[]])[] = [
      [
        'admin_grant_module',
        shop,
        "SELECT public.admin_grant_module($1::uuid, 'sito', 'gift', NULL::timestamptz)",
        [shop.id],
      ],
      ['admin_revoke_module', shop, "SELECT public.admin_revoke_module($1::uuid, 'whatsapp')", [shop.id]],
      [
        'admin_close_shop',
        shop,
        'SELECT public.admin_close_shop($1::uuid, $2::text)',
        [shop.id, 'Motivo di prova abbastanza lungo'],
      ],
      ['admin_reopen_shop', closed, 'SELECT public.admin_reopen_shop($1::uuid)', [closed.id]],
    ];
    for (const [name, target, text, values] of writes) {
      expect(
        await sqlStateOf(app(), { userId: admin.id, shopId: other.id }, text, values),
        `${name}: altro negozio`,
      ).toBe('42501');
      expect(await sqlStateOf(app(), { userId: admin.id }, text, values), `${name}: senza negozio`).toBe('42501');
      expect(await sqlStateOf(app(), { userId: plain.id, shopId: target.id }, text, values), `${name}: non admin`).toBe(
        '42501',
      );
      expect(await sqlStateOf(app(), { shopId: target.id }, text, values), `${name}: senza utente`).toBe('42501');
      // Il controllo: con l'amministratore e il contesto del negozio la chiamata riesce (in una transazione annullata).
      expect(
        await sqlStateOf(app(), { userId: admin.id, shopId: target.id }, text, values),
        `${name}: ammessa`,
      ).toBeNull();
    }
    expect(await moduleRows(shop.id, 'sito')).toEqual([]);
  });

  it('MOD-009 NEG-012: app_user non scrive shop_modules direttamente, nemmeno con un amministratore nel contesto del negozio (42501)', async () => {
    const admin = await newAdmin('mod-diretto');
    const shop = await newShop();
    await grantTestModule(owner(), shop.id, 'whatsapp', { source: 'gift' });
    const context = { userId: admin.id, shopId: shop.id };
    expect(
      await sqlStateOf(
        app(),
        context,
        `INSERT INTO public.shop_modules (shop_id, module_code, source, starts_at, created_by)
         VALUES ($1::uuid, 'sito', 'gift', now(), $2)`,
        [shop.id, admin.id],
      ),
    ).toBe('42501');
    expect(
      await sqlStateOf(app(), context, 'UPDATE public.shop_modules SET ends_at = now() WHERE shop_id = $1::uuid', [
        shop.id,
      ]),
    ).toBe('42501');
  });
});

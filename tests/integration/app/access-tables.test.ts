import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbContext, type DbContext } from '@/server/db/context';
import { DbError } from '@/server/db/errors';
import { createFixtureShop, type FixtureShop } from '@/server/db/isolation/fixtures';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';

// Tabelle dell'accesso (03 §Tabelle e §Better Auth; 02 NEG-003 e §Funzioni di piattaforma; ACC-T01).
// - Nomi fisici di Better Auth singolari e in camelCase, letti da information_schema con un confronto sensibile alle
//   maiuscole: esistono rateLimit, userId, expiresAt, non rate_limit, user_id, expires_at; i campi aggiuntivi della
//   sessione hanno i tipi e l'obbligatorietà di 03 §Better Auth; nessuna tabella di Better Auth ha shop_id.
// - memberships: senza contesto non si legge nulla; con withUser l'utente legge le sole membership sue, in ogni negozio
//   (policy own_memberships), e non ne scrive; con withShop(A) legge solo quelle del negozio A, anche le sue in B no.
// - is_platform_admin(text): vero solo per un utente attivo in platform_admins; eseguibile da app_user, non da
//   app_worker; platform_admins non si legge direttamente.
// - Chiavi esterne verso "user": memberships rifiuta un utente che non esiste; known_logins e platform_admins seguono
//   la cancellazione dell'utente (ON DELETE CASCADE, decisione del piano di ACC-T01).
// - two_factor_failures (ACC-T04, 03 ACC-004 e §Tabelle): colonne, chiave primaria user_id e chiave esterna verso
//   "user" con ON DELETE CASCADE.
// Negozi e utenti hanno nomi casuali (i file girano in parallelo sul database di sviluppo); il file cancella solo ciò
// che ha creato. Da ACC-T04 la pulizia notturna auth.cleanupLoginFailures, che un altro file può lanciare in qualunque
// momento, cancella le righe di twoFactor non verificate con pending_since più vecchia di 15 minuti: nessuna riga di
// questo file resta così fra due istruzioni.

const owner = () => rolePool('owner');
const POLICY_VIOLATION = /^new row violates row-level security policy/;

let appPool: Pool;
let context: DbContext;
let shopA: FixtureShop;
let shopB: FixtureShop;
let userA: TestUser;
let userB: TestUser;
const createdShopIds: string[] = [];
const createdUsers: TestUser[] = [];

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

async function newShop(label: string, userId: string): Promise<FixtureShop> {
  const suffix = randomUUID().slice(0, 8);
  const shop = await createFixtureShop(owner(), {
    subdomain: `acc-${label}-${suffix}`,
    name: `Negozio ACC-T01 ${label}`,
    userId,
  });
  createdShopIds.push(shop.id);
  return shop;
}

async function addMembership(shop: FixtureShop, user: TestUser): Promise<void> {
  await owner().query(
    'INSERT INTO public.memberships (shop_id, user_id, role, active) VALUES ($1::uuid, $2, $3, true)',
    [shop.id, user.id, 'owner'],
  );
}

beforeAll(async () => {
  userA = await newUser('membro-a');
  userB = await newUser('membro-b');
  shopA = await newShop('a', userA.id);
  shopB = await newShop('b', userB.id);
  // userA è membro di A e di B, userB solo di B.
  await addMembership(shopA, userA);
  await addMembership(shopB, userA);
  await addMembership(shopB, userB);
  appPool = new Pool({ connectionString: testDatabaseUrl('app'), max: 1 });
  appPool.on('error', () => undefined);
  context = createDbContext(appPool);
});

afterAll(async () => {
  // Le membership seguono il negozio (ON DELETE CASCADE verso shops).
  if (createdShopIds.length > 0) {
    await owner().query('DELETE FROM public.shops WHERE id = ANY($1::uuid[])', [createdShopIds]);
  }
  const ids = createdUsers.map((user) => user.id);
  if (ids.length > 0) {
    await owner().query('DELETE FROM public.platform_admins WHERE user_id = ANY($1::text[])', [ids]);
    await owner().query('DELETE FROM public.known_logins WHERE user_id = ANY($1::text[])', [ids]);
  }
  await deleteTestUsers(owner(), ids);
  await appPool?.end();
  await closeRolePools();
});

interface ColumnRow {
  table: string;
  column: string;
  type: string;
  nullable: 'YES' | 'NO';
}

const BETTER_AUTH_TABLES = ['user', 'session', 'account', 'verification', 'rateLimit'] as const;

/** Le colonne delle tabelle date dello schema public, con i nomi esatti. */
async function columnsOf(tables: readonly string[]): Promise<ColumnRow[]> {
  const result = await owner().query<ColumnRow>(
    `SELECT table_name::text AS "table", column_name::text AS "column", data_type::text AS type,
            is_nullable::text AS nullable
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ANY($1::text[])
      ORDER BY table_name, ordinal_position`,
    [tables],
  );
  return result.rows;
}

async function existingTables(names: readonly string[]): Promise<string[]> {
  const result = await owner().query<{ table: string }>(
    `SELECT table_name::text AS "table" FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = ANY($1::text[]) ORDER BY 1`,
    [names],
  );
  return result.rows.map((row) => row.table);
}

describe('nomi fisici delle tabelle di Better Auth', () => {
  it('ACC-T01: le tabelle user, session, account, verification e rateLimit esistono con quei nomi esatti, rate_limit no', async () => {
    expect(await existingTables([...BETTER_AUTH_TABLES, 'rate_limit', 'users', 'sessions'])).toEqual(
      [...BETTER_AUTH_TABLES].sort(),
    );
  });

  it('ACC-T01: le colonne citate dal SQL scritto a mano esistono in camelCase, e le varianti snake_case no', async () => {
    const columns = await columnsOf(BETTER_AUTH_TABLES);
    const has = (table: string, column: string) => columns.some((row) => row.table === table && row.column === column);
    const expected: [string, string][] = [
      ['user', 'id'],
      ['session', 'id'],
      ['session', 'userId'],
      ['session', 'expiresAt'],
      ['account', 'userId'],
      ['account', 'providerId'],
      ['account', 'password'],
      ['verification', 'identifier'],
      ['verification', 'value'],
      ['verification', 'expiresAt'],
      // ACC-T03 (03, riga di ACC-T01): la colonna del plugin twoFactor su user e le colonne di verification citate
      // dalle query di src/server/db/auth-counters.ts (fattori dell'utente e link di conferma del primo fattore).
      ['user', 'twoFactorEnabled'],
      ['verification', 'id'],
      ['verification', 'createdAt'],
      ['verification', 'updatedAt'],
      // ACC-T04b (03, nota (b) di ACC-T04 nella riga di ACC-T04b e punti (2), (8) e (12) del suo piano): il numero di
      // recupero, campo aggiuntivo di user, e le colonne di "user" citate dal SQL di src/server/db/two-factor-reset.ts
      // (--lookup di admin:reset-2fa e reimpostazione del secondo fattore).
      ['user', 'recoveryPhone'],
      ['user', 'email'],
      ['user', 'updatedAt'],
    ];
    expect(expected.filter(([table, column]) => !has(table, column))).toEqual([]);
    const snake = columns.filter((row) => /_/.test(row.column)).map((row) => `${row.table}.${row.column}`);
    expect(snake).toEqual([]);
  });

  it('ACC-T01: nessuna tabella di Better Auth ha la colonna shop_id', async () => {
    const columns = await columnsOf(BETTER_AUTH_TABLES);
    expect(columns.filter((row) => row.column === 'shop_id')).toEqual([]);
  });

  it('ACC-003 ACC-007: i campi aggiuntivi di session hanno i tipi di 03 §Better Auth; kind, originHost, rememberMe, authenticatedAt e lastActivityAt sono obbligatori, passkeyId, fromInvite e factorEnrollUntil no', async () => {
    const columns = await columnsOf(['session']);
    const shape = (column: string) => {
      const row = columns.find((candidate) => candidate.column === column);
      return row === undefined ? 'mancante' : `${row.type} ${row.nullable === 'NO' ? 'NOT NULL' : 'NULL'}`;
    };
    expect({
      kind: shape('kind'),
      originHost: shape('originHost'),
      rememberMe: shape('rememberMe'),
      authenticatedAt: shape('authenticatedAt'),
      lastActivityAt: shape('lastActivityAt'),
      passkeyId: shape('passkeyId'),
      fromInvite: shape('fromInvite'),
      factorEnrollUntil: shape('factorEnrollUntil'),
    }).toEqual({
      kind: 'text NOT NULL',
      originHost: 'text NOT NULL',
      rememberMe: 'boolean NOT NULL',
      authenticatedAt: 'timestamp with time zone NOT NULL',
      lastActivityAt: 'timestamp with time zone NOT NULL',
      passkeyId: 'text NULL',
      fromInvite: 'boolean NULL',
      factorEnrollUntil: 'timestamp with time zone NULL',
    });
  });

  it('ACC-T01: le tabelle memberships, platform_admins, known_logins e login_failures hanno le colonne di 03 §Tabelle', async () => {
    const columns = await columnsOf(['memberships', 'platform_admins', 'known_logins', 'login_failures']);
    const names = (table: string) =>
      columns
        .filter((row) => row.table === table)
        .map((row) => row.column)
        .sort();
    expect(names('memberships')).toEqual(['active', 'created_at', 'id', 'role', 'shop_id', 'user_id']);
    expect(names('platform_admins')).toEqual(['active', 'created_at', 'user_id']);
    expect(names('known_logins')).toEqual(['device_hash', 'first_seen_at', 'user_id']);
    expect(names('login_failures')).toEqual(expect.arrayContaining(['email_hash', 'failed_at']));
  });
});

type Outcome = { ok: true; rows: Record<string, unknown>[]; rowCount: number } | { ok: false; error: unknown };

async function attempt(run: () => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>) {
  try {
    const result = await run();
    return { ok: true, rows: result.rows, rowCount: result.rowCount ?? 0 } satisfies Outcome;
  } catch (error) {
    return { ok: false, error } satisfies Outcome;
  }
}

const membershipsQuery = sql`SELECT shop_id::text AS shop_id, user_id FROM public.memberships ORDER BY shop_id, user_id`;
const pairsOf = (rows: Record<string, unknown>[]) =>
  rows.map((row) => `${String(row.shop_id)} ${String(row.user_id)}`).sort();

describe('memberships', () => {
  it('NEG-003: con withUser l’utente legge solo le proprie membership, in tutti i suoi negozi (own_memberships)', async () => {
    const rows = await context.withUser(userA.id, async (tx) => (await tx.execute(membershipsQuery)).rows);
    expect(pairsOf(rows)).toEqual([`${shopA.id} ${userA.id}`, `${shopB.id} ${userA.id}`].sort());
  });

  it('NEG-003: con withShop(A) si leggono solo le membership del negozio A: quella di userA in B non si vede', async () => {
    const rows = await context.withShop({ shopId: shopA.id, userId: userA.id, actor: 'user' }, async (tx) => {
      return (await tx.execute(membershipsQuery)).rows;
    });
    expect(pairsOf(rows)).toEqual([`${shopA.id} ${userA.id}`]);
  });

  it('NEG-003: senza contesto memberships dà 0 righe e un inserimento è rifiutato dalla policy', async () => {
    const client = await appPool.connect();
    try {
      const rows = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM public.memberships');
      expect(rows.rows).toEqual([{ n: 0 }]);
      const insert = await attempt(() =>
        client.query(
          'INSERT INTO public.memberships (shop_id, user_id, role, active) VALUES ($1::uuid, $2, $3, true)',
          [shopA.id, userB.id, 'manager'],
        ),
      );
      expect(insert.ok).toBe(false);
      expect(insert.ok ? '' : (insert.error as { message?: string }).message).toMatch(POLICY_VIOLATION);
    } finally {
      client.release();
    }
  });

  it('NEG-003: con withUser own_memberships è di sola lettura: l’inserimento è rifiutato, modifica e cancellazione non toccano righe', async () => {
    const insert = await attempt(() =>
      context.withUser(userB.id, (tx) =>
        tx.execute(
          sql`INSERT INTO public.memberships (shop_id, user_id, role, active) VALUES (${shopA.id}::uuid, ${userB.id}, 'manager', true)`,
        ),
      ),
    );
    expect(insert.ok).toBe(false);
    if (!insert.ok) {
      expect(insert.error).toBeInstanceOf(DbError);
      expect((insert.error as DbError).message).toMatch(POLICY_VIOLATION);
    }
    const update = await context.withUser(userB.id, (tx) =>
      tx.execute(sql`UPDATE public.memberships SET active = false WHERE user_id = ${userB.id}`),
    );
    expect(update.rowCount).toBe(0);
    const remove = await context.withUser(userB.id, (tx) =>
      tx.execute(sql`DELETE FROM public.memberships WHERE user_id = ${userB.id}`),
    );
    expect(remove.rowCount).toBe(0);
    const left = await owner().query('SELECT active FROM public.memberships WHERE user_id = $1', [userB.id]);
    expect(left.rows).toEqual([{ active: true }]);
  });

  it('ACC-T01: memberships.user_id è una chiave esterna verso "user": un utente che non esiste è rifiutato', async () => {
    await expect(
      owner().query('INSERT INTO public.memberships (shop_id, user_id, role, active) VALUES ($1::uuid, $2, $3, true)', [
        shopA.id,
        `utente-inesistente-${randomUUID()}`,
        'manager',
      ]),
    ).rejects.toMatchObject({ code: '23503' });
  });
});

describe('amministratori della piattaforma', () => {
  it('ACC-T01: is_platform_admin è vera solo per un utente attivo in platform_admins', async () => {
    const active = await newUser('admin-attivo');
    const inactive = await newUser('admin-disattivo');
    await owner().query('INSERT INTO public.platform_admins (user_id, active, created_at) VALUES ($1, true, now())', [
      active.id,
    ]);
    await owner().query('INSERT INTO public.platform_admins (user_id, active, created_at) VALUES ($1, false, now())', [
      inactive.id,
    ]);
    const check = async (userId: string) => {
      const result = await rolePool('app').query<{ admin: boolean }>('SELECT public.is_platform_admin($1) AS admin', [
        userId,
      ]);
      return result.rows[0]?.admin;
    };
    expect(await check(active.id)).toBe(true);
    expect(await check(inactive.id)).toBe(false);
    expect(await check(userA.id)).toBe(false);
    expect(await check(`utente-inesistente-${randomUUID()}`)).toBe(false);
  });

  it('ACC-T01: app_user non legge platform_admins, e app_worker non esegue is_platform_admin', async () => {
    await expect(rolePool('app').query('SELECT * FROM public.platform_admins')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(rolePool('worker').query('SELECT public.is_platform_admin($1)', [userA.id])).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('ACC-T01: cancellare un utente cancella le sue righe di platform_admins e known_logins (ON DELETE CASCADE)', async () => {
    const user = await newUser('cancellato');
    await owner().query('INSERT INTO public.platform_admins (user_id, active, created_at) VALUES ($1, true, now())', [
      user.id,
    ]);
    await owner().query(
      'INSERT INTO public.known_logins (user_id, device_hash, first_seen_at) VALUES ($1, $2, now())',
      [user.id, 'impronta-di-prova'],
    );
    await deleteTestUsers(owner(), [user.id]);
    const admins = await owner().query('SELECT 1 FROM public.platform_admins WHERE user_id = $1', [user.id]);
    const logins = await owner().query('SELECT 1 FROM public.known_logins WHERE user_id = $1', [user.id]);
    expect(admins.rowCount).toBe(0);
    expect(logins.rowCount).toBe(0);
  });
});

// ACC-T03: le tabelle dei plugin twoFactor e passkey (03 §Better Auth e §Tabelle; note del piano di ACC-T03, (2)). Nomi
// fisici di Better Auth in camelCase, nessuna colonna shop_id; in twoFactor la colonna del progetto pending_since
// (timestamptz NOT NULL DEFAULT now()), riportata ad adesso dal trigger two_factor_pending_since a ogni inserimento e
// a ogni cambio del segreto, non quando cambia un'altra colonna; credentialID di passkey unico; le righe seguono la
// cancellazione dell'utente (ON DELETE CASCADE).
describe('tabelle twoFactor e passkey', () => {
  async function insertTwoFactor(userId: string, pendingSince = "now() - interval '1 hour'"): Promise<string> {
    const id = randomUUID();
    await owner().query(
      `INSERT INTO public."twoFactor" ("id", "secret", "backupCodes", "userId", "verified", "pending_since")
       VALUES ($1, 'segreto-cifrato', 'codici-cifrati', $2, false, ${pendingSince})`,
      [id, userId],
    );
    return id;
  }

  async function pendingSinceAgeSeconds(id: string): Promise<number> {
    const result = await owner().query<{ age: number }>(
      `SELECT extract(epoch FROM now() - "pending_since")::float AS age FROM public."twoFactor" WHERE "id" = $1`,
      [id],
    );
    return result.rows[0]!.age;
  }

  async function insertPasskeyRow(userId: string, credentialID: string): Promise<void> {
    await owner().query(
      `INSERT INTO public."passkey" ("id", "name", "publicKey", "userId", "credentialID", "counter", "deviceType",
                                     "backedUp", "transports", "createdAt")
       VALUES ($1, 'prova', 'chiave', $2, $3, 0, 'singleDevice', false, 'internal', now())`,
      [randomUUID(), userId, credentialID],
    );
  }

  it('ACC-008: le tabelle twoFactor e passkey esistono con quei nomi esatti, two_factor no, e nessuna ha shop_id', async () => {
    expect(await existingTables(['twoFactor', 'passkey', 'two_factor', 'passkeys'])).toEqual(['passkey', 'twoFactor']);
    const columns = await columnsOf(['twoFactor', 'passkey']);
    expect(columns.filter((row) => row.column === 'shop_id')).toEqual([]);
  });

  it('ACC-008: le colonne di Better Auth sono in camelCase; l’unica snake_case è pending_since, timestamptz NOT NULL con predefinito now()', async () => {
    const columns = await columnsOf(['twoFactor', 'passkey']);
    const names = (table: string) => columns.filter((row) => row.table === table).map((row) => row.column);
    expect(names('twoFactor')).toEqual(expect.arrayContaining(['id', 'secret', 'backupCodes', 'userId', 'verified']));
    expect(names('passkey')).toEqual(
      expect.arrayContaining(['id', 'name', 'publicKey', 'userId', 'credentialID', 'counter', 'createdAt']),
    );
    const snake = columns.filter((row) => /_/.test(row.column)).map((row) => `${row.table}.${row.column}`);
    expect(snake).toEqual(['twoFactor.pending_since']);
    const pending = await owner().query<{ type: string; nullable: string; fallback: string | null }>(
      `SELECT data_type::text AS type, is_nullable::text AS nullable, column_default::text AS fallback
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'twoFactor' AND column_name = 'pending_since'`,
    );
    expect(pending.rows[0]).toMatchObject({ type: 'timestamp with time zone', nullable: 'NO' });
    expect(pending.rows[0]!.fallback).toMatch(/now\(\)/);
  });

  it('ACC-008: il trigger two_factor_pending_since riporta pending_since ad adesso all’inserimento e al cambio del segreto, non al cambio di un’altra colonna', async () => {
    const user = await newUser('pending-trigger');
    const id = await insertTwoFactor(user.id);
    expect(await pendingSinceAgeSeconds(id), 'all’inserimento, anche con un valore dato').toBeLessThan(5);

    // Retrodatata e verificata nella stessa istruzione (03, nota (7) del piano di ACC-T04): una riga non verificata
    // di 20 minuti, rimasta tale fra due istruzioni, la cancellerebbe la pulizia lanciata da un altro file.
    const backdated = await owner().query(
      `UPDATE public."twoFactor" SET "pending_since" = now() - interval '20 minutes', "verified" = true
        WHERE "id" = $1`,
      [id],
    );
    expect(backdated.rowCount, 'riga retrodatata e verificata').toBe(1);
    expect(await pendingSinceAgeSeconds(id), 'verified nella stessa istruzione non lo tocca').toBeGreaterThan(19 * 60);
    await owner().query(`UPDATE public."twoFactor" SET "backupCodes" = 'codici-nuovi' WHERE "id" = $1`, [id]);
    expect(await pendingSinceAgeSeconds(id), 'un’altra colonna non lo tocca').toBeGreaterThan(19 * 60);

    await owner().query(`UPDATE public."twoFactor" SET "secret" = 'segreto-nuovo' WHERE "id" = $1`, [id]);
    expect(await pendingSinceAgeSeconds(id), 'al cambio del segreto').toBeLessThan(5);
  });

  it('ACC-008: passkey.credentialID è unico: un secondo inserimento con lo stesso valore è rifiutato, anche per un altro utente', async () => {
    const first = await newUser('credenziale-a');
    const second = await newUser('credenziale-b');
    const credentialID = `credenziale-${randomUUID()}`;
    await insertPasskeyRow(first.id, credentialID);
    await expect(insertPasskeyRow(second.id, credentialID)).rejects.toMatchObject({ code: '23505' });
    await expect(insertPasskeyRow(first.id, credentialID)).rejects.toMatchObject({ code: '23505' });
  });

  // Nota (u) della sesta revisione di ACC-T03: /two-factor/enable cerca la riga dell'utente e la crea se manca, senza
  // transazione; con l'indice unico due richieste simultanee non lasciano due righe.
  it('ACC-008: twoFactor ha un indice unico su userId: una seconda riga per lo stesso utente è rifiutata con 23505 e il vincolo twoFactor_userId_unique', async () => {
    const user = await newUser('due-righe-totp');
    await insertTwoFactor(user.id);
    await expect(insertTwoFactor(user.id)).rejects.toMatchObject({
      code: '23505',
      constraint: 'twoFactor_userId_unique',
    });
  });

  it('ACC-T03: cancellare un utente cancella le sue righe di twoFactor e passkey (ON DELETE CASCADE)', async () => {
    const user = await newUser('cancellato-fattori');
    await insertTwoFactor(user.id);
    await insertPasskeyRow(user.id, `credenziale-${randomUUID()}`);
    await owner().query('DELETE FROM public."session" WHERE "userId" = $1', [user.id]);
    await owner().query('DELETE FROM public."account" WHERE "userId" = $1', [user.id]);
    await owner().query('DELETE FROM public."user" WHERE "id" = $1', [user.id]);
    const twoFactor = await owner().query('SELECT 1 FROM public."twoFactor" WHERE "userId" = $1', [user.id]);
    const passkey = await owner().query('SELECT 1 FROM public."passkey" WHERE "userId" = $1', [user.id]);
    expect(twoFactor.rowCount).toBe(0);
    expect(passkey.rowCount).toBe(0);
  });

  it('NEG-012: app_user legge e scrive twoFactor e passkey; app_worker non ha nessun permesso', async () => {
    const user = await newUser('permessi-fattori');
    await insertTwoFactor(user.id);
    const read = await rolePool('app').query('SELECT "id" FROM public."twoFactor" WHERE "userId" = $1', [user.id]);
    expect(read.rowCount).toBe(1);
    for (const table of ['twoFactor', 'passkey']) {
      await expect(rolePool('worker').query(`SELECT 1 FROM public."${table}" LIMIT 1`), table).rejects.toMatchObject({
        code: '42501',
      });
    }
  });
});

// ACC-T04: il contatore per utente dei fallimenti del secondo fattore (03 ACC-004, §Tabelle; nota (6) del piano di
// ACC-T04). Tabella di piattaforma, senza shop_id: user_id text chiave primaria, con chiave esterna verso "user" e ON
// DELETE CASCADE (la cancellazione di un utente, per esempio alla fine di purge_shop, porta via la sua riga); count,
// window_start e last_failure_at obbligatori; alerted_at facoltativa (avviso «tentativi falliti» già prenotato nella
// finestra). I permessi li prova il test di NEG-012 con l'elenco consentito.
describe('tabella two_factor_failures', () => {
  async function insertFailures(userId: string): Promise<void> {
    await owner().query(
      `INSERT INTO public.two_factor_failures (user_id, count, window_start, last_failure_at)
       VALUES ($1, 1, now(), now())`,
      [userId],
    );
  }

  it('ACC-004: two_factor_failures ha le colonne di 03 §Tabelle: user_id text, count integer, window_start e last_failure_at timestamptz obbligatorie, alerted_at timestamptz facoltativa, e nessun’altra', async () => {
    const columns = await columnsOf(['two_factor_failures']);
    const shapes = Object.fromEntries(
      columns.map((row) => [row.column, `${row.type} ${row.nullable === 'NO' ? 'NOT NULL' : 'NULL'}`]),
    );
    expect(shapes).toEqual({
      user_id: 'text NOT NULL',
      count: 'integer NOT NULL',
      window_start: 'timestamp with time zone NOT NULL',
      last_failure_at: 'timestamp with time zone NOT NULL',
      alerted_at: 'timestamp with time zone NULL',
    });
  });

  it('ACC-004: la chiave primaria di two_factor_failures è user_id: una seconda riga per lo stesso utente è rifiutata con 23505', async () => {
    const primary = await owner().query<{ columns: string[] }>(
      `SELECT array(SELECT a.attname::text FROM pg_attribute a
                     WHERE a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey) ORDER BY a.attnum) AS columns
         FROM pg_constraint c
        WHERE c.conrelid = to_regclass('public.two_factor_failures') AND c.contype = 'p'`,
    );
    expect(primary.rows).toEqual([{ columns: ['user_id'] }]);

    const user = await newUser('contatore-doppio');
    await insertFailures(user.id);
    await expect(insertFailures(user.id)).rejects.toMatchObject({ code: '23505' });
  });

  it('ACC-004: two_factor_failures.user_id è una chiave esterna verso "user": un utente che non esiste è rifiutato, e cancellare un utente cancella la sua riga (ON DELETE CASCADE)', async () => {
    await expect(insertFailures(`utente-inesistente-${randomUUID()}`)).rejects.toMatchObject({ code: '23503' });

    const user = await newUser('contatore-cancellato');
    await insertFailures(user.id);
    await deleteTestUsers(owner(), [user.id]);
    const left = await owner().query('SELECT 1 FROM public.two_factor_failures WHERE user_id = $1', [user.id]);
    expect(left.rowCount).toBe(0);
  });
});

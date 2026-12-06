import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import {
  adminFunctionsOf,
  enrollmentHashOf,
  enrollmentTokenOf,
  insertEnrollmentToken,
  nominateAdmin,
  platformAdminOf,
} from '../../fixtures/admin';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import { createTestShop, deleteTestShops } from '../../fixtures/shops';

// La tabella admin_enrollment_tokens e le funzioni di piattaforma di ADM-T01 (07 §Area e accesso, ADM-011; 03
// §Tabelle; 02 §Funzioni di piattaforma e NEG-006; ADM-T01, nota (4) del piano), con i ruoli veri:
// - admin_enrollment_tokens (token_hash text PK, user_id text NOT NULL con chiave esterna verso "user" ON DELETE
//   CASCADE, expires_at timestamptz NOT NULL, used_at timestamptz NULL, created_at timestamptz NOT NULL DEFAULT now()):
//   nessun permesso ad app_user e app_worker (42501), le righe seguono la cancellazione dell'utente;
// - platform_admin_since(user_id): created_at della riga attiva di platform_admins, NULL per una riga inattiva, per un
//   utente senza riga e per un id inesistente;
// - admin_enrollment_claim(token_hash): l'user_id del link valido (non usato, non scaduto) e used_at = now() in una sola
//   istruzione; NULL per un link già usato, scaduto o sconosciuto e dentro un contesto di negozio (app.shop_id
//   impostato, come invitation_claim); fra più chiamate simultanee una sola riceve l'utente; nessuna riga di registro;
// - admin_create_shop(…), definitiva: con app.user_id di un amministratore attivo e senza contesto di negozio crea il
//   negozio `trial` con i dati passati e ne restituisce l'id; con un utente non amministratore, con una nomina
//   inattiva, senza utente o con app.shop_id impostato rifiuta con 42501 senza creare nulla; il commento provvisorio di
//   NEG-T02 non c'è più (COMMENT … IS NULL) e nemmeno il segno nel corpo; app_worker non la esegue (42501).
// Le funzioni si chiamano da app_user in una transazione con set_config(…, true), come withNewShop e withShop; gli
// utenti e i negozi del file si cancellano alla fine. In fase test tabella e funzioni nuove non esistono (le crea la
// migrazione di ADM-T01) e la admin_create_shop provvisoria non si crea più: le prove falliscono per 42P01 e 42883.

const owner = () => rolePool('owner');
const app = () => rolePool('app');
const createdUsers: TestUser[] = [];
const createdShops: string[] = [];
const pools: Pool[] = [];

const SIGNATURE = 'public.admin_create_shop(text, text, text, text, text, text, text, jsonb, boolean)';

afterAll(async () => {
  await deleteTestShops(owner(), createdShops);
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await Promise.all(pools.map((pool) => pool.end()));
  await closeRolePools();
});

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

async function errorOf(promise: Promise<unknown>): Promise<{ code?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { code?: string };
  }
  throw new Error('la promessa doveva fallire');
}

/** Esegue `fn` da app_user in una transazione con il contesto dato (app.user_id e app.shop_id), poi COMMIT. */
async function asAppUser<T>(
  context: { userId?: string; shopId?: string },
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await app().connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.shop_id', $2, true)", [
      context.userId ?? '',
      context.shopId ?? '',
    ]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** admin_enrollment_claim(hash) da app_user, senza contesto di negozio salvo shopId. */
async function claim(token: string, shopId?: string): Promise<string | null> {
  return asAppUser({ shopId }, async (client) => {
    const result = await client.query<{ user_id: string | null }>(
      'SELECT public.admin_enrollment_claim($1) AS user_id',
      [enrollmentHashOf(token)],
    );
    return result.rows[0]!.user_id;
  });
}

const subdomainOf = () => `adm-t01-${randomUUID().slice(0, 8)}`;

/** admin_create_shop da app_user con il contesto dato; restituisce l'id. */
async function createShop(context: { userId?: string; shopId?: string }, subdomain: string, isTest = false) {
  return asAppUser(context, async (client) => {
    const result = await client.query<{ id: string }>(
      `SELECT public.admin_create_shop($1, $2, $3, NULL, NULL, NULL, NULL, $4::jsonb, $5)::text AS id`,
      [
        'Negozio ADM-T01',
        subdomain,
        'Negozio ADM-T01 S.r.l.',
        JSON.stringify({ street: 'Via Roma 1', city: 'Milano', zip: '20100', province: 'MI', country: 'IT' }),
        isTest,
      ],
    );
    const id = result.rows[0]!.id;
    createdShops.push(id);
    return id;
  });
}

async function shopsWithSubdomain(subdomain: string): Promise<number> {
  const result = await owner().query('SELECT 1 FROM public.shops WHERE subdomain = $1', [subdomain]);
  return result.rowCount ?? 0;
}

describe('tabella admin_enrollment_tokens', () => {
  it('ADM-011: colonne, chiave primaria token_hash e chiave esterna verso "user" con ON DELETE CASCADE', async () => {
    const columns = await owner().query<{ column_name: string; data_type: string; is_nullable: string }>(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'admin_enrollment_tokens' ORDER BY column_name`,
    );
    expect(columns.rows).toEqual([
      { column_name: 'created_at', data_type: 'timestamp with time zone', is_nullable: 'NO' },
      { column_name: 'expires_at', data_type: 'timestamp with time zone', is_nullable: 'NO' },
      { column_name: 'token_hash', data_type: 'text', is_nullable: 'NO' },
      { column_name: 'used_at', data_type: 'timestamp with time zone', is_nullable: 'YES' },
      { column_name: 'user_id', data_type: 'text', is_nullable: 'NO' },
    ]);
    const keys = await owner().query<{ contype: string; definition: string }>(
      `SELECT contype, pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conrelid = 'public.admin_enrollment_tokens'::regclass AND contype IN ('p', 'f') ORDER BY contype`,
    );
    expect(keys.rows).toEqual([
      { contype: 'f', definition: expect.stringMatching(/REFERENCES "?user"?\("?id"?\) ON DELETE CASCADE/) },
      { contype: 'p', definition: 'PRIMARY KEY (token_hash)' },
    ]);
  });

  it('ADM-011 NEG-012: app_user e app_worker non leggono né scrivono la tabella (42501)', async () => {
    for (const role of ['app', 'worker'] as const) {
      expect(await errorOf(rolePool(role).query('SELECT 1 FROM public.admin_enrollment_tokens LIMIT 1'))).toMatchObject(
        { code: '42501' },
      );
      expect(
        await errorOf(
          rolePool(role).query(
            "INSERT INTO public.admin_enrollment_tokens (token_hash, user_id, expires_at) VALUES ('x', 'y', now())",
          ),
        ),
      ).toMatchObject({ code: '42501' });
    }
  });

  it('ADM-011: le righe seguono la cancellazione dell’utente', async () => {
    const user = await createTestUser(owner(), 'token-cascata');
    const token = await insertEnrollmentToken(owner(), user.id);
    expect(await enrollmentTokenOf(owner(), token)).toBeDefined();
    await deleteTestUsers(owner(), [user.id]);
    expect(await enrollmentTokenOf(owner(), token)).toBeUndefined();
  });
});

describe('platform_admin_since', () => {
  it('ADM-001 NEG-006: restituisce created_at della riga attiva, NULL per una riga inattiva, per un utente senza riga e per un id inesistente', async () => {
    const active = await newUser('since-attivo');
    await nominateAdmin(owner(), active.id, { createdSecondsAgo: 7200 });
    const row = await platformAdminOf(owner(), active.id);
    expect(await adminFunctionsOf(app(), active.id)).toEqual({ isAdmin: true, since: row!.createdAt });

    const inactive = await newUser('since-inattivo');
    await nominateAdmin(owner(), inactive.id, { active: false });
    expect(await adminFunctionsOf(app(), inactive.id)).toEqual({ isAdmin: false, since: null });

    const plain = await newUser('since-nessuno');
    expect(await adminFunctionsOf(app(), plain.id)).toEqual({ isAdmin: false, since: null });
    expect(await adminFunctionsOf(app(), `inesistente-${randomUUID()}`)).toEqual({ isAdmin: false, since: null });
  });
});

describe('admin_enrollment_claim', () => {
  it('ADM-011: un link valido restituisce l’utente e diventa usato; la seconda volta restituisce NULL', async () => {
    const user = await newUser('claim-valido');
    const token = await insertEnrollmentToken(owner(), user.id);
    const before = Date.now();
    expect(await claim(token)).toBe(user.id);
    const row = await enrollmentTokenOf(owner(), token);
    expect(row?.usedAt).toBeInstanceOf(Date);
    expect(row!.usedAt!.getTime()).toBeGreaterThanOrEqual(before - 5000);
    expect(await claim(token)).toBeNull();
  });

  it('ADM-011: un link scaduto, già usato o sconosciuto restituisce NULL, e il link scaduto resta non usato', async () => {
    const user = await newUser('claim-no');
    const expired = await insertEnrollmentToken(owner(), user.id, { expiresInSeconds: -1 });
    const used = await insertEnrollmentToken(owner(), user.id, { used: true });
    expect(await claim(expired)).toBeNull();
    expect((await enrollmentTokenOf(owner(), expired))?.usedAt).toBeNull();
    expect(await claim(used)).toBeNull();
    expect(await claim(randomUUID())).toBeNull();
  });

  it('ADM-011: dentro un contesto di negozio restituisce NULL e il link resta non usato', async () => {
    const user = await newUser('claim-negozio');
    const shop = await createTestShop(owner(), 'claim-ctx');
    createdShops.push(shop.id);
    const token = await insertEnrollmentToken(owner(), user.id);
    expect(await claim(token, shop.id)).toBeNull();
    expect((await enrollmentTokenOf(owner(), token))?.usedAt).toBeNull();
    expect(await claim(token)).toBe(user.id);
  });

  it('ADM-011: fra 10 chiamate simultanee da connessioni diverse una sola riceve l’utente', async () => {
    const user = await newUser('claim-gara');
    const token = await insertEnrollmentToken(owner(), user.id);
    const pool = new Pool({ connectionString: testDatabaseUrl('app'), max: 10 });
    pool.on('error', () => undefined);
    pools.push(pool);
    const results = await Promise.all(
      Array.from({ length: 10 }, async () => {
        const result = await pool.query<{ user_id: string | null }>(
          'SELECT public.admin_enrollment_claim($1) AS user_id',
          [enrollmentHashOf(token)],
        );
        return result.rows[0]!.user_id;
      }),
    );
    expect(results.filter((value) => value === user.id)).toHaveLength(1);
    expect(results.filter((value) => value === null)).toHaveLength(9);
  });

  it('ADM-011 OPS-020: la riserva non scrive righe di registro', async () => {
    const user = await newUser('claim-registro');
    const token = await insertEnrollmentToken(owner(), user.id);
    const count = async () =>
      Number(
        (
          await owner().query<{ n: string }>('SELECT count(*) AS n FROM public.audit_log WHERE actor_user_id = $1', [
            user.id,
          ])
        ).rows[0]!.n,
      );
    const before = await count();
    expect(await claim(token)).toBe(user.id);
    expect(await count()).toBe(before);
  });
});

describe('admin_create_shop definitiva', () => {
  it('ADM-003 NEG-013: con un amministratore attivo e senza contesto di negozio crea il negozio trial con i dati passati', async () => {
    const admin = await newUser('crea-admin');
    await nominateAdmin(owner(), admin.id);
    const subdomain = subdomainOf();
    const id = await createShop({ userId: admin.id }, subdomain, true);
    const shop = await owner().query(
      'SELECT name, subdomain, legal_name, address, is_test, status FROM public.shops WHERE id = $1',
      [id],
    );
    expect(shop.rows).toEqual([
      {
        name: 'Negozio ADM-T01',
        subdomain,
        legal_name: 'Negozio ADM-T01 S.r.l.',
        address: { street: 'Via Roma 1', city: 'Milano', zip: '20100', province: 'MI', country: 'IT' },
        is_test: true,
        status: 'trial',
      },
    ]);
  });

  it('ADM-003 NEG-006: rifiuta con 42501, senza creare il negozio, un utente non amministratore, una nomina inattiva e l’utente mancante', async () => {
    const plain = await newUser('crea-utente');
    const inactive = await newUser('crea-inattivo');
    await nominateAdmin(owner(), inactive.id, { active: false });
    for (const userId of [plain.id, inactive.id, undefined]) {
      const subdomain = subdomainOf();
      expect(await errorOf(createShop({ userId }, subdomain)), `utente ${String(userId)}`).toMatchObject({
        code: '42501',
      });
      expect(await shopsWithSubdomain(subdomain)).toBe(0);
    }
  });

  it('ADM-003 NEG-006: rifiuta con 42501 un amministratore dentro un contesto di negozio', async () => {
    const admin = await newUser('crea-ctx');
    await nominateAdmin(owner(), admin.id);
    const shop = await createTestShop(owner(), 'crea-ctx');
    createdShops.push(shop.id);
    const subdomain = subdomainOf();
    expect(await errorOf(createShop({ userId: admin.id, shopId: shop.id }, subdomain))).toMatchObject({
      code: '42501',
    });
    expect(await shopsWithSubdomain(subdomain)).toBe(0);
  });

  it('NEG-006: la funzione non porta più il commento né il segno della versione provvisoria di NEG-T02', async () => {
    const result = await owner().query<{ comment: string | null; source: string }>(
      `SELECT obj_description(p.oid, 'pg_proc') AS comment, p.prosrc AS source
         FROM pg_proc p WHERE p.oid = to_regprocedure($1)`,
      [SIGNATURE],
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.comment).toBeNull();
    expect(result.rows[0]!.source).not.toContain('provvisoria NEG-T02');
  });

  it('NEG-006: app_worker non esegue admin_create_shop, platform_admin_since e admin_enrollment_claim (42501)', async () => {
    const worker = rolePool('worker');
    for (const call of [
      `SELECT ${SIGNATURE.replace('(text, text, text, text, text, text, text, jsonb, boolean)', '')}('x', 'xyz', NULL, NULL, NULL, NULL, NULL, NULL, false)`,
      "SELECT public.platform_admin_since('x')",
      "SELECT public.admin_enrollment_claim('x')",
    ]) {
      expect(await errorOf(worker.query(call)), call).toMatchObject({ code: '42501' });
    }
  });
});

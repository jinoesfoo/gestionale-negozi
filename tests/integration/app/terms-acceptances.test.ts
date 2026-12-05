import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { closeRolePools, rolePool, type TestRole } from '../../fixtures/db';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';

// La tabella terms_acceptances (08 OPS-048; 00 §6, permessi per colonna; 02 NEG-003), ACC-T06, piano (7)(b) e punto
// (2)(a)-(b), sul modello delle prove dei permessi di shops.test.ts:
// - colonne di OPS-048 (id uuid, shop_id uuid, user_id text, version text, clauses jsonb, accepted_at timestamptz,
//   ip inet), la sola chiave esterna verso shops con ON DELETE CASCADE (user_id senza chiave esterna verso "user": tiene
//   l'id storico), RLS abilitata e forzata con la policy standard shop_isolation;
// - app_user, con il contesto del negozio, inserisce con le sole colonne del permesso (shop_id, user_id, version,
//   clauses, ip): id (uuidv7) e accepted_at (now()) vengono dai DEFAULT; un inserimento che nomina id o accepted_at è
//   rifiutato con 42501 «permission denied»; UPDATE e DELETE sono rifiutati con 42501 (nessun permesso ai ruoli di
//   runtime);
// - app_worker legge le righe del negozio del contesto (il lavoro exports.build legge ogni tabella con shop_id) e non
//   inserisce, né aggiorna né cancella (42501);
// - separazione: con il contesto di un altro negozio, o senza contesto, la riga non si vede; un inserimento di app_user
//   per un altro negozio è rifiutato dalla policy.
// Le istruzioni dei ruoli di runtime girano in una transazione con set_config('app.shop_id', …, true), come la withShop
// dell'app e del worker; i controlli e le letture di verifica li fa il proprietario. user_id è un testo qualunque (la
// colonna non ha chiave esterna). I negozi hanno sottodominio casuale e si cancellano per id alla fine, con le righe di
// terms_acceptances in cascata. In fase test la tabella non esiste ancora (nasce con le migrazioni 0018 e 0019 in fase
// codice): le prove falliscono con 42P01 o perché il catalogo non ha la tabella.

const owner = () => rolePool('owner');
const createdShops: string[] = [];

/** Un IP di documentazione (RFC 5737) per la colonna inet. */
const IP = '203.0.113.9';
const PERMISSION_DENIED = /^permission denied for table terms_acceptances/;
const POLICY_VIOLATION = /^new row violates row-level security policy/;

afterAll(async () => {
  // Le righe di terms_acceptances seguono la cancellazione dei negozi (ON DELETE CASCADE verso shops).
  await deleteTestShops(owner(), createdShops);
  await closeRolePools();
});

async function newShop(label: string): Promise<TestShop> {
  const shop = await createTestShop(owner(), label);
  createdShops.push(shop.id);
  return shop;
}

/** Un id di utente di prova: la colonna user_id non ha chiave esterna verso "user". */
const newUserId = (label: string) => `prova-${label}-${randomUUID().slice(0, 8)}`;

/** Esegue fn in una transazione con il ruolo dato e, se shopId non è null, con il contesto del negozio e dell'utente. */
async function asRole<T>(
  role: TestRole,
  context: { shopId: string; userId?: string } | null,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await rolePool(role).connect();
  try {
    await client.query('BEGIN');
    if (context !== null) {
      await client.query("SELECT set_config('app.shop_id', $1, true), set_config('app.user_id', $2, true)", [
        context.shopId,
        context.userId ?? '',
      ]);
    }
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

async function errorOf(promise: Promise<unknown>): Promise<{ code: string; message: string } | undefined> {
  try {
    await promise;
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string };
    return { code: code ?? 'senza codice', message: message ?? '' };
  }
  return undefined;
}

const permissionDenied = () => ({ code: '42501', message: expect.stringMatching(PERMISSION_DENIED) });

interface Acceptance {
  shopId: string;
  userId: string;
  version: string;
  clauses: string[];
}

const newAcceptance = (shop: TestShop, label: string): Acceptance => ({
  shopId: shop.id,
  userId: newUserId(label),
  version: `prova-${randomUUID().slice(0, 8)}`,
  clauses: ['clausola-recesso', 'clausola-foro'],
});

/** L'inserimento di app_user con le sole colonne del permesso, come lo scrive invites/accept (00 §6). */
const INSERT_SQL = `INSERT INTO public.terms_acceptances (shop_id, user_id, version, clauses, ip)
  VALUES ($1::uuid, $2, $3, $4::jsonb, $5::inet)
  RETURNING id::text AS id, uuid_extract_version(id) AS id_version, accepted_at, accepted_at = now() AS at_now`;

const insertValues = (row: Acceptance) => [row.shopId, row.userId, row.version, JSON.stringify(row.clauses), IP];

/** Una riga scritta dal proprietario, per le prove di lettura, modifica e cancellazione; restituisce l'id. */
async function ownerInsert(row: Acceptance): Promise<string> {
  const result = await owner().query<{ id: string }>(
    `INSERT INTO public.terms_acceptances (shop_id, user_id, version, clauses, ip)
     VALUES ($1::uuid, $2, $3, $4::jsonb, $5::inet) RETURNING id::text AS id`,
    insertValues(row),
  );
  return result.rows[0]!.id;
}

interface StoredRow {
  id: string;
  shop_id: string;
  user_id: string;
  version: string;
  clauses: unknown;
  ip: string | null;
}

/** Le righe del negozio, lette dal proprietario. */
async function storedRows(shopId: string): Promise<StoredRow[]> {
  const result = await owner().query<StoredRow>(
    `SELECT id::text AS id, shop_id::text AS shop_id, user_id, version, clauses, host(ip) AS ip
       FROM public.terms_acceptances WHERE shop_id = $1::uuid ORDER BY accepted_at, id`,
    [shopId],
  );
  return result.rows;
}

const storedRow = (id: string, row: Acceptance): StoredRow => ({
  id,
  shop_id: row.shopId,
  user_id: row.userId,
  version: row.version,
  clauses: row.clauses,
  ip: IP,
});

describe('terms_acceptances: tabella', () => {
  it('OPS-048: terms_acceptances ha le colonne di OPS-048 (id uuid, shop_id uuid, user_id text, version text, clauses jsonb, accepted_at timestamptz, ip inet facoltativo)', async () => {
    const result = await owner().query<{ column_name: string; data_type: string; is_nullable: string }>(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'terms_acceptances' ORDER BY column_name`,
    );
    expect(result.rows.map((row) => [row.column_name, row.data_type, row.is_nullable])).toEqual([
      ['accepted_at', 'timestamp with time zone', 'NO'],
      ['clauses', 'jsonb', 'NO'],
      ['id', 'uuid', 'NO'],
      ['ip', 'inet', 'YES'],
      ['shop_id', 'uuid', 'NO'],
      ['user_id', 'text', 'NO'],
      ['version', 'text', 'NO'],
    ]);
  });

  it('OPS-048: terms_acceptances ha RLS abilitata e forzata con la policy standard shop_isolation, e la sola chiave esterna verso shops con ON DELETE CASCADE (user_id non ne ha)', async () => {
    const flags = await owner().query(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.terms_acceptances'::regclass",
    );
    expect(flags.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    const policies = await owner().query<{ policyname: string; cmd: string; qual: string; with_check: string }>(
      `SELECT policyname, cmd, qual, with_check FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'terms_acceptances'`,
    );
    expect(policies.rows.map((row) => [row.policyname, row.cmd])).toEqual([['shop_isolation', 'ALL']]);
    expect(policies.rows[0]?.qual).toMatch(/\bshop_id = app_shop_id\(\)/);
    expect(policies.rows[0]?.with_check).toMatch(/\bshop_id = app_shop_id\(\)/);
    const foreignKeys = await owner().query<{ columns: string[]; referenced: string; on_delete: string }>(
      `SELECT ARRAY(SELECT a.attname::text FROM unnest(c.conkey) AS k(n)
                      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n) AS columns,
              c.confrelid::regclass::text AS referenced, c.confdeltype::text AS on_delete
         FROM pg_constraint c WHERE c.conrelid = 'public.terms_acceptances'::regclass AND c.contype = 'f'`,
    );
    expect(foreignKeys.rows).toEqual([{ columns: ['shop_id'], referenced: 'shops', on_delete: 'c' }]);
  });
});

describe('terms_acceptances: permessi di app_user', () => {
  it('OPS-048: con il contesto del negozio app_user inserisce con le sole colonne shop_id, user_id, version, clauses e ip; id (uuidv7) e accepted_at (now() della transazione) vengono dai DEFAULT', async () => {
    const shop = await newShop('termini');
    const row = newAcceptance(shop, 'termini');
    const inserted = await asRole('app', { shopId: shop.id, userId: row.userId }, async (client) => {
      const result = await client.query<{ id: string; id_version: number; accepted_at: Date; at_now: boolean }>(
        INSERT_SQL,
        insertValues(row),
      );
      return result.rows;
    });
    expect(inserted).toEqual([{ id: expect.any(String), id_version: 7, accepted_at: expect.any(Date), at_now: true }]);
    expect(await storedRows(shop.id)).toEqual([storedRow(inserted[0]!.id, row)]);
  });

  it('OPS-048: un inserimento di app_user che nomina id o accepted_at è rifiutato con 42501 (permesso per colonne), senza righe', async () => {
    const shop = await newShop('termini-col');
    const row = newAcceptance(shop, 'termini-col');
    const attempts = [
      {
        label: 'id',
        text: `INSERT INTO public.terms_acceptances (id, shop_id, user_id, version, clauses, ip)
               VALUES ($6::uuid, $1::uuid, $2, $3, $4::jsonb, $5::inet)`,
        extra: [randomUUID()],
      },
      {
        label: 'accepted_at',
        text: `INSERT INTO public.terms_acceptances (shop_id, user_id, version, clauses, ip, accepted_at)
               VALUES ($1::uuid, $2, $3, $4::jsonb, $5::inet, $6::timestamptz)`,
        extra: ['2020-01-01T00:00:00Z'],
      },
    ];
    for (const { label, text, extra } of attempts) {
      expect(
        await errorOf(
          asRole('app', { shopId: shop.id, userId: row.userId }, (client) =>
            client.query(text, [...insertValues(row), ...extra]),
          ),
        ),
        label,
      ).toEqual(permissionDenied());
    }
    expect(await storedRows(shop.id), 'nessuna riga').toEqual([]);
  });

  it('OPS-048: app_user non aggiorna né cancella le righe di terms_acceptances (42501), nemmeno con il contesto del negozio, e la riga resta com’era', async () => {
    const shop = await newShop('termini-mod');
    const row = newAcceptance(shop, 'termini-mod');
    const id = await ownerInsert(row);
    const statements = [
      { label: 'UPDATE di version', text: "UPDATE public.terms_acceptances SET version = 'altra' WHERE id = $1::uuid" },
      {
        label: 'UPDATE di accepted_at',
        text: "UPDATE public.terms_acceptances SET accepted_at = now() - interval '1 day' WHERE id = $1::uuid",
      },
      {
        label: 'UPDATE di clauses',
        text: "UPDATE public.terms_acceptances SET clauses = '[]'::jsonb WHERE id = $1::uuid",
      },
      { label: 'DELETE', text: 'DELETE FROM public.terms_acceptances WHERE id = $1::uuid' },
    ];
    for (const { label, text } of statements) {
      expect(
        await errorOf(asRole('app', { shopId: shop.id, userId: row.userId }, (client) => client.query(text, [id]))),
        label,
      ).toEqual(permissionDenied());
    }
    expect(await storedRows(shop.id)).toEqual([storedRow(id, row)]);
  });
});

describe('terms_acceptances: permessi di app_worker', () => {
  it('OPS-048: con il contesto del negozio app_worker legge le righe del negozio, e non inserisce, non aggiorna né cancella (42501)', async () => {
    const shop = await newShop('term-worker');
    const row = newAcceptance(shop, 'termini-worker');
    const id = await ownerInsert(row);

    const read = await asRole('worker', { shopId: shop.id }, async (client) => {
      const result = await client.query<{ id: string; user_id: string; version: string }>(
        'SELECT id::text AS id, user_id, version FROM public.terms_acceptances',
      );
      return result.rows;
    });
    expect(read).toEqual([{ id, user_id: row.userId, version: row.version }]);

    const other = newAcceptance(shop, 'termini-worker-b');
    const statements = [
      {
        label: 'INSERT',
        text: `INSERT INTO public.terms_acceptances (shop_id, user_id, version, clauses, ip)
               VALUES ($1::uuid, $2, $3, $4::jsonb, $5::inet)`,
        values: insertValues(other),
      },
      {
        label: 'UPDATE',
        text: "UPDATE public.terms_acceptances SET version = 'altra' WHERE id = $1::uuid",
        values: [id],
      },
      { label: 'DELETE', text: 'DELETE FROM public.terms_acceptances WHERE id = $1::uuid', values: [id] },
    ];
    for (const { label, text, values } of statements) {
      expect(
        await errorOf(asRole('worker', { shopId: shop.id }, (client) => client.query(text, values))),
        label,
      ).toEqual(permissionDenied());
    }
    expect(await storedRows(shop.id)).toEqual([storedRow(id, row)]);
  });
});

describe('terms_acceptances: separazione', () => {
  it('OPS-048 NEG-003: la riga del negozio A non si vede con il contesto del negozio B né senza contesto, da app_user e da app_worker; un inserimento di app_user per A con il contesto di B è rifiutato dalla policy', async () => {
    const shopA = await newShop('termini-a');
    const shopB = await newShop('termini-b');
    const row = newAcceptance(shopA, 'termini-a');
    const inserted = await asRole('app', { shopId: shopA.id, userId: row.userId }, async (client) => {
      return (await client.query<{ id: string }>(INSERT_SQL, insertValues(row))).rows;
    });
    expect(inserted, 'preparativi: la riga di A').toHaveLength(1);

    const countAs = (role: TestRole, shopId: string | null) =>
      asRole(role, shopId === null ? null : { shopId }, async (client) => {
        const result = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM public.terms_acceptances');
        return result.rows[0]!.n;
      });
    for (const role of ['app', 'worker'] as const) {
      expect(await countAs(role, shopA.id), `${role}, contesto di A`).toBe(1);
      expect(await countAs(role, shopB.id), `${role}, contesto di B`).toBe(0);
      expect(await countAs(role, null), `${role}, senza contesto`).toBe(0);
    }

    const intruder = newAcceptance(shopA, 'termini-intruso');
    const refused = await errorOf(
      asRole('app', { shopId: shopB.id, userId: intruder.userId }, (client) =>
        client.query(
          `INSERT INTO public.terms_acceptances (shop_id, user_id, version, clauses, ip)
           VALUES ($1::uuid, $2, $3, $4::jsonb, $5::inet)`,
          insertValues(intruder),
        ),
      ),
    );
    expect(refused).toEqual({ code: '42501', message: expect.stringMatching(POLICY_VIOLATION) });
    expect(
      (await storedRows(shopA.id)).map((stored) => stored.user_id),
      'righe di A',
    ).toEqual([row.userId]);
    expect(await storedRows(shopB.id), 'righe di B').toEqual([]);
  });
});

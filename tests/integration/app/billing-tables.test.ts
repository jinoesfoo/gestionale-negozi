import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeRolePools, rolePool, type TestRole } from '../../fixtures/db';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';

// Le tabelle della fatturazione di BIL-T02 (05 §Tabelle; 00 R-DATI-4 e R-DATI-5; BIL-T02, note del piano «Migrazioni» e
// «Colonne»): subscriptions (tabella di negozio con la policy standard; app_user e app_worker la leggono e basta),
// stripe_events (di piattaforma, senza shop_id né RLS, nessun permesso ai ruoli di runtime) e le colonne
// suspended_at e failure_reminder_sent_at di shops (nessun permesso di modifica per app_user, R-DATI-5). Le righe di
// subscriptions le scrive qui il proprietario dei test (fixture, con BYPASSRLS), perché i ruoli di runtime non hanno
// scritture: le scrivono solo billing_attach_checkout (BIL-T02, provata in billing-functions.test.ts) e
// billing_apply_state (BIL-T05). Clienti e id degli eventi portano un suffisso casuale di questo file; i negozi hanno
// sottodomini casuali (tests/fixtures/shops.ts) e si cancellano alla fine, con le loro righe in cascata.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const customer = (tag: string) => `cus_bilt02_${RUN}_${tag}`;
const EVENT_PREFIX = `evt_bilt02_tab_${RUN}_`;
const shops: TestShop[] = [];
let shopA: TestShop;
let shopB: TestShop;

/** Il codice SQLSTATE e il vincolo dell'errore di `run`, oppure `ok` se riesce. */
async function outcome(run: () => Promise<unknown>): Promise<{ code: string; constraint?: string } | 'ok'> {
  try {
    await run();
    return 'ok';
  } catch (error) {
    const { code, constraint } = error as { code?: string; constraint?: string };
    return constraint === undefined ? { code: String(code) } : { code: String(code), constraint };
  }
}

/** Esegue fn come `role`, in una transazione con il contesto del negozio (o senza, con null), poi annulla. */
async function inShop<T>(role: TestRole, shopId: string | null, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await rolePool(role).connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.shop_id', $1, true), set_config('app.user_id', '', true)", [
      shopId ?? '',
    ]);
    return await fn(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

/** Inserisce la riga di subscriptions del negozio con il proprietario. */
async function insertSubscription(shopId: string, customerId: string | null): Promise<void> {
  await owner().query(
    `INSERT INTO public.subscriptions (shop_id, stripe_customer_id, open_checkout_session_id) VALUES ($1::uuid, $2, NULL)`,
    [shopId, customerId],
  );
}

interface ColumnInfo {
  column: string;
  type: string;
  nullable: boolean;
  default_expr: string | null;
}

/** Le colonne della tabella di public, in ordine di nome, con tipo, nullabilità e valore predefinito. */
async function columnsOf(table: string): Promise<ColumnInfo[]> {
  const result = await owner().query<ColumnInfo>(
    `SELECT a.attname::text AS column, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable,
            pg_get_expr(d.adbin, d.adrelid) AS default_expr
       FROM pg_attribute a
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = to_regclass('public.' || $1) AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attname`,
    [table],
  );
  return result.rows;
}

/** Le colonne come (nome → [tipo, nullabile]) per un confronto compatto. */
async function shapeOf(table: string): Promise<Record<string, [string, boolean]>> {
  return Object.fromEntries((await columnsOf(table)).map((c) => [c.column, [c.type, c.nullable]]));
}

const TS = 'timestamp with time zone';

beforeAll(async () => {
  shopA = await createTestShop(owner(), 'bil-a');
  shopB = await createTestShop(owner(), 'bil-b');
  shops.push(shopA, shopB);
  await insertSubscription(shopA.id, customer('a'));
  await insertSubscription(shopB.id, customer('b'));
});

afterAll(async () => {
  await owner().query('DELETE FROM public.stripe_events WHERE id LIKE $1', [`${EVENT_PREFIX}%`]);
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await closeRolePools();
});

describe('subscriptions: struttura', () => {
  it('BIL-002: subscriptions ha le colonne di 05 §Tabelle, con i tipi e la nullabilità del piano', async () => {
    expect(await shapeOf('subscriptions')).toEqual({
      shop_id: ['uuid', false],
      open_checkout_session_id: ['text', true],
      stripe_customer_id: ['text', true],
      stripe_subscription_id: ['text', true],
      stripe_status: ['text', true],
      plan_code: ['text', true],
      current_period_end: [TS, true],
      cancel_at_period_end: ['boolean', false],
      last_paid_at: [TS, true],
      last_payment_failed_at: [TS, true],
      latest_payment_processing: ['boolean', false],
      synced_at: [TS, true],
      created_at: [TS, false],
    });
  });

  it('BIL-002: i valori predefiniti: cancel_at_period_end e latest_payment_processing false, created_at now()', async () => {
    const result = await owner().query<{
      cancel_at_period_end: boolean;
      latest_payment_processing: boolean;
      recent: boolean;
    }>(
      `SELECT cancel_at_period_end, latest_payment_processing, created_at > now() - interval '1 hour' AS recent
         FROM public.subscriptions WHERE shop_id = $1::uuid`,
      [shopA.id],
    );
    expect(result.rows).toEqual([{ cancel_at_period_end: false, latest_payment_processing: false, recent: true }]);
  });

  it('BIL-002: una sola riga per negozio (shop_id chiave primaria) e un cliente Stripe per al più un negozio (stripe_customer_id unica, ma più righe possono averlo nullo)', async () => {
    expect(await outcome(() => insertSubscription(shopA.id, customer('altro')))).toMatchObject({ code: '23505' });
    expect(
      await outcome(() =>
        owner().query('UPDATE public.subscriptions SET stripe_customer_id = $2 WHERE shop_id = $1::uuid', [
          shopB.id,
          customer('a'),
        ]),
      ),
    ).toMatchObject({ code: '23505' });

    const first = await createTestShop(owner(), 'bil-null1');
    const second = await createTestShop(owner(), 'bil-null2');
    shops.push(first, second);
    expect(await outcome(() => insertSubscription(first.id, null))).toBe('ok');
    expect(await outcome(() => insertSubscription(second.id, null))).toBe('ok');
  });

  it('BIL-002: shop_id è chiave esterna verso shops: un negozio inesistente è rifiutato, e la cancellazione del negozio porta via la riga (ON DELETE CASCADE)', async () => {
    expect(await outcome(() => insertSubscription('01936a3e-0000-7000-8000-0000000000ff', null))).toMatchObject({
      code: '23503',
    });
    const doomed = await createTestShop(owner(), 'bil-del');
    await insertSubscription(doomed.id, customer('del'));
    await deleteTestShops(owner(), [doomed.id]);
    const rows = await owner().query('SELECT 1 FROM public.subscriptions WHERE shop_id = $1::uuid', [doomed.id]);
    expect(rows.rowCount).toBe(0);
  });

  it('BIL-002: RLS abilitata e forzata su subscriptions, con la policy standard shop_isolation', async () => {
    const result = await owner().query<{ enabled: boolean; forced: boolean; policies: string[] }>(
      `SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
              coalesce((SELECT array_agg(p.policyname::text ORDER BY p.policyname) FROM pg_policies p
                         WHERE p.schemaname = 'public' AND p.tablename = 'subscriptions'), '{}') AS policies
         FROM pg_class c WHERE c.oid = 'public.subscriptions'::regclass`,
    );
    expect(result.rows).toEqual([{ enabled: true, forced: true, policies: ['shop_isolation'] }]);
  });
});

describe('subscriptions: nessuna scrittura per i ruoli di runtime', () => {
  const runtimeRoles: TestRole[] = ['app', 'worker'];

  it('BIL-002: con il contesto del negozio, INSERT INTO subscriptions fallisce per mancanza di permesso sia come app_user sia come app_worker', async () => {
    const shop = await createTestShop(owner(), 'bil-ins');
    shops.push(shop);
    for (const role of runtimeRoles) {
      const result = await outcome(() =>
        inShop(role, shop.id, (client) =>
          client.query('INSERT INTO public.subscriptions (shop_id, stripe_customer_id) VALUES ($1::uuid, $2)', [
            shop.id,
            customer(`ins-${role}`),
          ]),
        ),
      );
      expect(result, role).toEqual({ code: '42501' });
    }
  });

  it('BIL-002: con il contesto del negozio, UPDATE e DELETE su subscriptions falliscono per mancanza di permesso sia come app_user sia come app_worker', async () => {
    for (const role of runtimeRoles) {
      for (const statement of [
        'UPDATE public.subscriptions SET stripe_customer_id = NULL WHERE shop_id = $1::uuid',
        "UPDATE public.subscriptions SET open_checkout_session_id = 'cs_prova' WHERE shop_id = $1::uuid",
        "UPDATE public.subscriptions SET stripe_status = 'active' WHERE shop_id = $1::uuid",
        'DELETE FROM public.subscriptions WHERE shop_id = $1::uuid',
      ]) {
        const result = await outcome(() => inShop(role, shopA.id, (client) => client.query(statement, [shopA.id])));
        expect(result, `${role}: ${statement}`).toEqual({ code: '42501' });
      }
    }
    const rows = await owner().query<{ stripe_customer_id: string | null }>(
      'SELECT stripe_customer_id FROM public.subscriptions WHERE shop_id = $1::uuid',
      [shopA.id],
    );
    expect(rows.rows).toEqual([{ stripe_customer_id: customer('a') }]);
  });

  it('BIL-002: con il contesto del negozio, app_user e app_worker leggono la riga di quel negozio e nessuna dell’altro; senza contesto nessuna', async () => {
    for (const role of runtimeRoles) {
      const counts = await inShop(role, shopA.id, async (client) => {
        const result = await client.query<{ own: number; other: number }>(
          `SELECT count(*) FILTER (WHERE shop_id = $1::uuid)::int AS own,
                  count(*) FILTER (WHERE shop_id = $2::uuid)::int AS other
             FROM public.subscriptions`,
          [shopA.id, shopB.id],
        );
        return result.rows[0];
      });
      expect(counts, role).toEqual({ own: 1, other: 0 });
      const without = await inShop(role, null, async (client) => {
        const result = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM public.subscriptions');
        return result.rows[0]?.n;
      });
      expect(without, `${role} senza contesto`).toBe(0);
    }
  });
});

describe('stripe_events: struttura e accesso', () => {
  it('BIL-006: stripe_events ha le colonne di 05 §Tabelle, con i tipi e la nullabilità del piano, e nessuna colonna shop_id', async () => {
    expect(await shapeOf('stripe_events')).toEqual({
      id: ['text', false],
      type: ['text', false],
      customer_id: ['text', true],
      received_at: [TS, false],
      invoice_id: ['text', true],
      charge_id: ['text', true],
      refund_id: ['text', true],
      created_at_stripe: [TS, true],
      paid_at: [TS, true],
      failed_at: [TS, true],
      dispute_id: ['text', true],
      amount_cents: ['integer', true],
      alerted_at: [TS, true],
      processed_at: [TS, true],
      attempts: ['integer', false],
      error: ['text', true],
    });
  });

  it('BIL-006: id è la chiave primaria; received_at vale now() e attempts 0 se non indicati; RLS non abilitata (tabella di piattaforma)', async () => {
    const id = `${EVENT_PREFIX}struttura`;
    await owner().query(`INSERT INTO public.stripe_events (id, type) VALUES ($1, 'invoice.paid')`, [id]);
    expect(
      await outcome(() =>
        owner().query(`INSERT INTO public.stripe_events (id, type) VALUES ($1, 'invoice.paid')`, [id]),
      ),
    ).toMatchObject({ code: '23505' });
    const row = await owner().query<{ recent: boolean; attempts: number; processed_at: Date | null }>(
      `SELECT received_at > now() - interval '1 hour' AS recent, attempts, processed_at
         FROM public.stripe_events WHERE id = $1`,
      [id],
    );
    expect(row.rows).toEqual([{ recent: true, attempts: 0, processed_at: null }]);
    const rls = await owner().query<{ enabled: boolean }>(
      `SELECT relrowsecurity AS enabled FROM pg_class WHERE oid = 'public.stripe_events'::regclass`,
    );
    expect(rls.rows).toEqual([{ enabled: false }]);
  });

  it('BIL-006: l’indice parziale stripe_events_pending_customer_idx su (customer_id) copre solo gli eventi non elaborati', async () => {
    const result = await owner().query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'stripe_events' AND indexname = 'stripe_events_pending_customer_idx'`,
    );
    expect(result.rows).toHaveLength(1);
    const definition = result.rows[0]!.indexdef;
    expect(definition).toMatch(/\(customer_id\)/);
    expect(definition).toMatch(/WHERE \(processed_at IS NULL\)/);
  });

  it('BIL-006: SELECT, INSERT, UPDATE e DELETE diretti su stripe_events falliscono per mancanza di permesso sia come app_user sia come app_worker', async () => {
    const id = `${EVENT_PREFIX}permessi`;
    await owner().query(`INSERT INTO public.stripe_events (id, type) VALUES ($1, 'invoice.paid')`, [id]);
    for (const role of ['app', 'worker'] as const) {
      for (const statement of [
        'SELECT id FROM public.stripe_events WHERE id = $1',
        "INSERT INTO public.stripe_events (id, type) VALUES ($1::text || '-copia', 'invoice.paid')",
        'UPDATE public.stripe_events SET processed_at = now() WHERE id = $1',
        'DELETE FROM public.stripe_events WHERE id = $1',
      ]) {
        const result = await outcome(() => inShop(role, null, (client) => client.query(statement, [id])));
        expect(result, `${role}: ${statement}`).toEqual({ code: '42501' });
      }
    }
    const rows = await owner().query<{ processed_at: Date | null }>(
      'SELECT processed_at FROM public.stripe_events WHERE id = $1',
      [id],
    );
    expect(rows.rows).toEqual([{ processed_at: null }]);
  });
});

describe('shops: colonne di stato di BIL-T02', () => {
  it('BIL-002: shops ha suspended_at e failure_reminder_sent_at, timestamptz nullabili e senza valore predefinito', async () => {
    const columns = (await columnsOf('shops')).filter((c) =>
      ['suspended_at', 'failure_reminder_sent_at'].includes(c.column),
    );
    expect(columns).toEqual([
      { column: 'failure_reminder_sent_at', type: TS, nullable: true, default_expr: null },
      { column: 'suspended_at', type: TS, nullable: true, default_expr: null },
    ]);
  });

  it('BIL-002: con il contesto del negozio, UPDATE di suspended_at e di failure_reminder_sent_at fallisce per mancanza di permesso sia come app_user sia come app_worker (R-DATI-5)', async () => {
    for (const role of ['app', 'worker'] as const) {
      for (const column of ['suspended_at', 'failure_reminder_sent_at']) {
        const result = await outcome(() =>
          inShop(role, shopA.id, (client) =>
            client.query(`UPDATE public.shops SET ${column} = now() WHERE id = $1::uuid`, [shopA.id]),
          ),
        );
        expect(result, `${role}: ${column}`).toEqual({ code: '42501' });
      }
    }
    const row = await owner().query<{ suspended_at: Date | null; failure_reminder_sent_at: Date | null }>(
      'SELECT suspended_at, failure_reminder_sent_at FROM public.shops WHERE id = $1::uuid',
      [shopA.id],
    );
    expect(row.rows).toEqual([{ suspended_at: null, failure_reminder_sent_at: null }]);
  });
});

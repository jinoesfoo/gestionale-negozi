import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { closeRolePools, rolePool, type TestRole } from '../../fixtures/db';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';

// Le funzioni di piattaforma di BIL-T05 (02 §Funzioni di piattaforma; 05 §Lavoro `billing.sync`; nota «Funzioni» del
// piano di BIL-T05). Proprietà e ruoli li prova anche il test generico NEG-006 (platform-functions.test.ts); qui il
// comportamento. Tutte sono di app_worker (W): app_user riceve 42501.
// - billing_apply_state(p_shop_id, p_subscription, p_state, p_transition): contesto diverso o assente → 42501; stato
//   sconosciuto, negozio o riga di subscriptions assenti → 22023. Aggiorna subscriptions (last_paid_at e
//   last_payment_failed_at con GREATEST, synced_at = now(), open_checkout_session_id solo se la chiave c'è); su un
//   negozio non closed scrive status (status_changed_at solo se cambia) e le chiavi di p_transition (una data imposta,
//   null azzera, una chiave assente lascia); su un negozio closed aggiorna solo subscriptions (BIL-008).
// - billing_sync_modules(p_shop_id, p_items): contesto come sopra; righe plan/purchase allineate all'elenco espanso
//   [{ module_code, source, item_id }]: le aperte senza elemento uguale ricevono ends_at = now(), gli elementi senza riga
//   aperta uguale si inseriscono (starts_at = now(), created_by = 'system:stripe'); un elemento non valido → 22023 e
//   nessuna modifica; trial e gift non si toccano (BIL-009, MOD-009).
// - stripe_events_pending, stripe_events_mark, stripe_events_set_customer, stripe_disputes_with_failure: come nella
//   nota del piano. stripe_events_exhausted e stripe_events_pending_customers guardano le righe di tutti i clienti, e il
//   lavoro billing.events.retry elabora quelle più vecchie di 5 minuti: le loro prove stanno in un solo file,
//   tests/integration/worker/billing-events-retry.test.ts, dove i test girano in fila. Qui nessuna riga è retrodatata,
//   così quel lavoro non le prende.
// I negozi hanno sottodomini casuali e si cancellano alla fine (subscriptions e shop_modules in cascata); gli eventi e i
// clienti portano un suffisso casuale di questo file e si cancellano alla fine.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const customer = (tag: string) => `cus_bilt05_fn_${RUN}_${tag}`;
const eventId = (tag: string) => `evt_bilt05_fn_${RUN}_${tag}`;
const shops: TestShop[] = [];

afterAll(async () => {
  await owner().query('DELETE FROM public.stripe_events WHERE id LIKE $1', [`evt_bilt05_fn_${RUN}_%`]);
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await closeRolePools();
});

async function newShop(label: string, customerId: string | null = null): Promise<TestShop> {
  const shop = await createTestShop(owner(), label);
  shops.push(shop);
  if (customerId !== null) {
    await owner().query('INSERT INTO public.subscriptions (shop_id, stripe_customer_id) VALUES ($1::uuid, $2)', [
      shop.id,
      customerId,
    ]);
  }
  return shop;
}

/** Il codice SQLSTATE dell'errore di `run`, oppure `ok` se riesce. */
async function outcome(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'ok';
  } catch (error) {
    return String((error as { code?: string }).code);
  }
}

/** Esegue fn come `role` in una transazione con il contesto del negozio (o senza, con null): commit se riesce. */
async function asRole<T>(role: TestRole, shopId: string | null, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await rolePool(role).connect();
  let ok = false;
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.shop_id', $1, true), set_config('app.user_id', '', true)", [
      shopId ?? '',
    ]);
    const result = await fn(client);
    ok = true;
    return result;
  } finally {
    await client.query(ok ? 'COMMIT' : 'ROLLBACK').catch(() => undefined);
    client.release();
  }
}

const applyState = (
  client: PoolClient,
  shopId: string,
  subscription: Record<string, unknown>,
  state: string | null,
  transition: Record<string, unknown> = {},
) =>
  client.query('SELECT public.billing_apply_state($1::uuid, $2::jsonb, $3::text, $4::jsonb)', [
    shopId,
    JSON.stringify(subscription),
    state,
    JSON.stringify(transition),
  ]);

const syncModules = (client: PoolClient, shopId: string, items: unknown) =>
  client.query('SELECT public.billing_sync_modules($1::uuid, $2::jsonb)', [shopId, JSON.stringify(items)]);

/** Una riga di subscriptions completa per billing_apply_state. */
function subscriptionInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    stripe_subscription_id: `sub_bilt05_${RUN}`,
    stripe_status: 'active',
    plan_code: 'bottega',
    current_period_end: '2027-01-08T10:00:00.000Z',
    cancel_at_period_end: false,
    last_paid_at: null,
    last_payment_failed_at: null,
    latest_payment_processing: false,
    ...overrides,
  };
}

async function shopRow(shopId: string) {
  const result = await owner().query<{
    status: string;
    status_changed_at: Date;
    grace_started_at: Date | null;
    suspended_at: Date | null;
    closed_at: Date | null;
    failure_reminder_sent_at: Date | null;
  }>(
    `SELECT status, status_changed_at, grace_started_at, suspended_at, closed_at, failure_reminder_sent_at
       FROM public.shops WHERE id = $1::uuid`,
    [shopId],
  );
  return result.rows[0]!;
}

async function subscriptionRow(shopId: string) {
  const result = await owner().query<{
    stripe_subscription_id: string | null;
    stripe_status: string | null;
    plan_code: string | null;
    current_period_end: Date | null;
    cancel_at_period_end: boolean;
    last_paid_at: Date | null;
    last_payment_failed_at: Date | null;
    latest_payment_processing: boolean;
    open_checkout_session_id: string | null;
    synced_at: Date | null;
  }>('SELECT * FROM public.subscriptions WHERE shop_id = $1::uuid', [shopId]);
  return result.rows[0]!;
}

async function moduleRows(shopId: string) {
  const result = await owner().query<{
    module_code: string;
    source: string;
    stripe_subscription_item_id: string | null;
    open: boolean;
    created_by: string;
  }>(
    `SELECT module_code, source, stripe_subscription_item_id, (ends_at IS NULL OR ends_at > now()) AS open, created_by
       FROM public.shop_modules WHERE shop_id = $1::uuid ORDER BY module_code, source, created_at`,
    [shopId],
  );
  return result.rows;
}

async function insertEvent(id: string, values: Record<string, unknown>): Promise<void> {
  const columns = ['id', ...Object.keys(values)];
  const params = [id, ...Object.values(values)];
  await owner().query(
    `INSERT INTO public.stripe_events (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
    params,
  );
}

async function eventRow(id: string) {
  const result = await owner().query<{
    customer_id: string | null;
    invoice_id: string | null;
    charge_id: string | null;
    refund_id: string | null;
    created_at_stripe: Date | null;
    paid_at: Date | null;
    failed_at: Date | null;
    dispute_id: string | null;
    amount_cents: number | null;
    processed_at: Date | null;
    attempts: number;
    error: string | null;
  }>('SELECT * FROM public.stripe_events WHERE id = $1', [id]);
  return result.rows[0]!;
}

describe('ruoli delle funzioni di BIL-T05 (NEG-006)', () => {
  it('NEG-006 BIL-008 BIL-009 BIL-006: app_user non esegue nessuna delle otto funzioni del worker (42501)', async () => {
    const shop = await newShop('ruoli', customer('ruoli'));
    const calls: [string, unknown[]][] = [
      ['SELECT public.billing_apply_state($1::uuid, $2::jsonb, $3::text, $4::jsonb)', [shop.id, '{}', 'active', '{}']],
      ['SELECT public.billing_sync_modules($1::uuid, $2::jsonb)', [shop.id, '[]']],
      ['SELECT * FROM public.stripe_events_pending($1::text)', [customer('ruoli')]],
      ['SELECT public.stripe_events_mark($1::jsonb)', ['{}']],
      ["SELECT * FROM public.stripe_events_pending_customers(interval '5 minutes')", []],
      ['SELECT public.stripe_events_set_customer($1::text, $2::text)', [eventId('ruoli'), customer('ruoli')]],
      ['SELECT * FROM public.stripe_events_exhausted()', []],
      ['SELECT * FROM public.stripe_disputes_with_failure($1::text[])', [['dp_x']]],
    ];
    for (const [sql, params] of calls) {
      expect(await outcome(() => asRole('app', shop.id, (client) => client.query(sql, params))), sql).toBe('42501');
    }
  });
});

describe('billing_apply_state (BIL-008, BIL-007, BIL-014)', () => {
  it('BIL-008: con un negozio diverso dal contesto, o senza contesto, rifiuta con 42501', async () => {
    const shop = await newShop('ctx-a', customer('ctx-a'));
    const other = await newShop('ctx-b');
    expect(
      await outcome(() => asRole('worker', other.id, (c) => applyState(c, shop.id, subscriptionInput(), 'active'))),
    ).toBe('42501');
    expect(
      await outcome(() => asRole('worker', null, (c) => applyState(c, shop.id, subscriptionInput(), 'active'))),
    ).toBe('42501');
  });

  it('BIL-008: uno stato sconosciuto, o un negozio senza riga di subscriptions, rifiuta con 22023', async () => {
    const shop = await newShop('bad-state', customer('bad-state'));
    const bare = await newShop('no-sub');
    expect(
      await outcome(() => asRole('worker', shop.id, (c) => applyState(c, shop.id, subscriptionInput(), 'sconosciuto'))),
    ).toBe('22023');
    expect(
      await outcome(() => asRole('worker', bare.id, (c) => applyState(c, bare.id, subscriptionInput(), 'active'))),
    ).toBe('22023');
  });

  it('BIL-008: aggiorna la riga di subscriptions e lo stato del negozio, con status_changed_at solo se lo stato cambia', async () => {
    const shop = await newShop('apply', customer('apply'));
    const before = await shopRow(shop.id);
    await asRole('worker', shop.id, (c) =>
      applyState(
        c,
        shop.id,
        subscriptionInput({ cancel_at_period_end: true, latest_payment_processing: true }),
        'active',
      ),
    );
    const sub = await subscriptionRow(shop.id);
    expect(sub).toMatchObject({
      stripe_subscription_id: `sub_bilt05_${RUN}`,
      stripe_status: 'active',
      plan_code: 'bottega',
      cancel_at_period_end: true,
      latest_payment_processing: true,
    });
    expect(sub.current_period_end?.toISOString()).toBe('2027-01-08T10:00:00.000Z');
    expect(sub.synced_at).not.toBeNull();
    const after = await shopRow(shop.id);
    expect(after.status).toBe('active');
    expect(after.status_changed_at.getTime()).toBeGreaterThan(before.status_changed_at.getTime());
    await asRole('worker', shop.id, (c) => applyState(c, shop.id, subscriptionInput(), 'active'));
    expect((await shopRow(shop.id)).status_changed_at).toEqual(after.status_changed_at);
  });

  it('BIL-007: last_paid_at e last_payment_failed_at non tornano indietro: un valore più vecchio non sostituisce quello salvato (GREATEST)', async () => {
    const shop = await newShop('greatest', customer('greatest'));
    const newer = '2026-12-05T10:00:00.000Z';
    const older = '2026-12-01T10:00:00.000Z';
    await asRole('worker', shop.id, (c) =>
      applyState(c, shop.id, subscriptionInput({ last_paid_at: newer, last_payment_failed_at: newer }), 'active'),
    );
    await asRole('worker', shop.id, (c) =>
      applyState(c, shop.id, subscriptionInput({ last_paid_at: older, last_payment_failed_at: null }), 'active'),
    );
    const sub = await subscriptionRow(shop.id);
    expect(sub.last_paid_at?.toISOString()).toBe(newer);
    expect(sub.last_payment_failed_at?.toISOString()).toBe(newer);
  });

  it('BIL-008 BIL-014: le chiavi di p_transition impostano (una data), azzerano (null) o lasciano (assenti) le colonne di stato', async () => {
    const shop = await newShop('transition', customer('transition'));
    const date = '2026-12-08T10:00:00.000Z';
    await asRole('worker', shop.id, (c) =>
      applyState(c, shop.id, subscriptionInput(), 'payment_failed', {
        grace_started_at: date,
        suspended_at: date,
        failure_reminder_sent_at: date,
      }),
    );
    let row = await shopRow(shop.id);
    expect(row.status).toBe('payment_failed');
    expect(row.grace_started_at?.toISOString()).toBe(date);
    expect(row.suspended_at?.toISOString()).toBe(date);
    await asRole('worker', shop.id, (c) =>
      applyState(c, shop.id, subscriptionInput(), 'active', { grace_started_at: null, suspended_at: null }),
    );
    row = await shopRow(shop.id);
    expect(row).toMatchObject({ status: 'active', grace_started_at: null, suspended_at: null });
    expect(row.failure_reminder_sent_at?.toISOString()).toBe(date);
    await asRole('worker', shop.id, (c) =>
      applyState(c, shop.id, subscriptionInput(), 'closed', { closed_at: date, failure_reminder_sent_at: null }),
    );
    row = await shopRow(shop.id);
    expect(row.status).toBe('closed');
    expect(row.closed_at?.toISOString()).toBe(date);
    expect(row.failure_reminder_sent_at).toBeNull();
  });

  it('BIL-008: su un negozio closed, con esito trial o active, lo stato resta closed, la transizione è ignorata e si aggiorna solo subscriptions', async () => {
    const shop = await newShop('closed', customer('closed'));
    await owner().query(
      "UPDATE public.shops SET status = 'closed', closed_at = now() - interval '1 day' WHERE id = $1::uuid",
      [shop.id],
    );
    const before = await shopRow(shop.id);
    for (const state of ['trial', 'active']) {
      await asRole('worker', shop.id, (c) =>
        applyState(c, shop.id, subscriptionInput({ stripe_status: 'canceled', plan_code: `p_${state}` }), state, {
          closed_at: null,
          grace_started_at: '2026-12-08T10:00:00.000Z',
        }),
      );
      const after = await shopRow(shop.id);
      expect(after).toEqual(before);
      expect((await subscriptionRow(shop.id)).plan_code).toBe(`p_${state}`);
    }
  });

  it('BIL-008: open_checkout_session_id cambia solo se la chiave è nell’ingresso (assente: invariata; null: azzerata)', async () => {
    const shop = await newShop('session', customer('session'));
    await owner().query(
      "UPDATE public.subscriptions SET open_checkout_session_id = 'cs_aperta' WHERE shop_id = $1::uuid",
      [shop.id],
    );
    await asRole('worker', shop.id, (c) => applyState(c, shop.id, subscriptionInput(), 'active'));
    expect((await subscriptionRow(shop.id)).open_checkout_session_id).toBe('cs_aperta');
    await asRole('worker', shop.id, (c) =>
      applyState(c, shop.id, subscriptionInput({ open_checkout_session_id: null }), 'active'),
    );
    expect((await subscriptionRow(shop.id)).open_checkout_session_id).toBeNull();
  });
});

// billing_state_for_update(p_shop_id) (correzione 7 della revisione di BIL-T05; 02 §Funzioni di piattaforma): la prima
// lettura della transazione dei passi 3–7 di billing.sync. Blocca la riga di shops (FOR NO KEY UPDATE) e poi quella di
// subscriptions (FOR UPDATE) e restituisce stato, grace_started_at, suspended_at, reopened_at, last_paid_at e
// last_payment_failed_at; contesto diverso o assente 42501, negozio o riga di subscriptions assenti 22023.
const stateForUpdate = (client: PoolClient, shopId: string) =>
  client.query('SELECT * FROM public.billing_state_for_update($1::uuid)', [shopId]);

describe('billing_state_for_update (BIL-008, NEG-006)', () => {
  it('BIL-008: restituisce stato, tolleranza, sospensione, riapertura e date di pagamento del negozio del contesto', async () => {
    const shop = await newShop('sfu-read', customer('sfu-read'));
    const grace = new Date('2026-12-01T10:00:00.000Z');
    const reopened = new Date('2026-11-20T10:00:00.000Z');
    const paid = new Date('2026-11-01T10:00:00.000Z');
    const failed = new Date('2026-12-01T09:00:00.000Z');
    await owner().query(
      `UPDATE public.shops SET status = 'payment_failed', grace_started_at = $2, suspended_at = NULL, reopened_at = $3
        WHERE id = $1::uuid`,
      [shop.id, grace, reopened],
    );
    await owner().query(
      'UPDATE public.subscriptions SET last_paid_at = $2, last_payment_failed_at = $3 WHERE shop_id = $1::uuid',
      [shop.id, paid, failed],
    );
    const result = await asRole('worker', shop.id, (c) => stateForUpdate(c, shop.id));
    expect(result.rows).toEqual([
      {
        status: 'payment_failed',
        grace_started_at: grace,
        suspended_at: null,
        reopened_at: reopened,
        last_paid_at: paid,
        last_payment_failed_at: failed,
      },
    ]);
  });

  it('BIL-008 NEG-006: con un negozio diverso dal contesto, senza contesto o come app_user rifiuta con 42501; senza riga di subscriptions con 22023', async () => {
    const shop = await newShop('sfu-ctx', customer('sfu-ctx'));
    const other = await newShop('sfu-other');
    expect(await outcome(() => asRole('worker', other.id, (c) => stateForUpdate(c, shop.id)))).toBe('42501');
    expect(await outcome(() => asRole('worker', null, (c) => stateForUpdate(c, shop.id)))).toBe('42501');
    expect(await outcome(() => asRole('app', shop.id, (c) => stateForUpdate(c, shop.id)))).toBe('42501');
    expect(await outcome(() => asRole('worker', other.id, (c) => stateForUpdate(c, other.id)))).toBe('22023');
  });

  it('BIL-008: tiene bloccate le righe di shops e subscriptions fino alla fine della transazione: un UPDATE da un’altra connessione con lock_timeout fallisce con 55P03, e dopo il commit riesce', async () => {
    const shop = await newShop('sfu-lock', customer('sfu-lock'));
    const worker = await rolePool('worker').connect();
    const other = await owner().connect();
    /** Un UPDATE dell'altra connessione, in una transazione con lock_timeout breve: il codice dell'esito. */
    const tryUpdate = async (sql: string) => {
      await other.query('BEGIN');
      try {
        await other.query("SET LOCAL lock_timeout = '300ms'");
        return await outcome(() => other.query(sql, [shop.id]));
      } finally {
        await other.query('ROLLBACK');
      }
    };
    const shopsUpdate = 'UPDATE public.shops SET status_changed_at = now() WHERE id = $1::uuid';
    const subscriptionsUpdate = 'UPDATE public.subscriptions SET synced_at = now() WHERE shop_id = $1::uuid';
    try {
      await worker.query('BEGIN');
      await worker.query("SELECT set_config('app.shop_id', $1, true), set_config('app.user_id', '', true)", [shop.id]);
      expect((await stateForUpdate(worker, shop.id)).rows).toHaveLength(1);
      expect(await tryUpdate(shopsUpdate)).toBe('55P03');
      expect(await tryUpdate(subscriptionsUpdate)).toBe('55P03');
      await worker.query('COMMIT');
      expect(await tryUpdate(shopsUpdate)).toBe('ok');
      expect(await tryUpdate(subscriptionsUpdate)).toBe('ok');
    } finally {
      await worker.query('ROLLBACK').catch(() => undefined);
      worker.release();
      other.release();
    }
  });
});

describe('billing_sync_modules (BIL-009, MOD-009)', () => {
  const planItems = (item: string, codes: readonly string[]) =>
    codes.map((code) => ({ module_code: code, source: 'plan', item_id: item }));

  it('BIL-009: con un negozio diverso dal contesto rifiuta con 42501', async () => {
    const shop = await newShop('mod-ctx');
    const other = await newShop('mod-ctx-b');
    expect(await outcome(() => asRole('worker', other.id, (c) => syncModules(c, shop.id, [])))).toBe('42501');
  });

  it('BIL-009: inserisce una riga plan per ogni modulo della voce di piano e una riga purchase per la voce del modulo, con l’id della voce e created_by system:stripe; una seconda chiamata uguale non cambia nulla', async () => {
    const shop = await newShop('mod-insert');
    const items = [
      ...planItems('si_plan', ['cassa', 'sospesi']),
      { module_code: 'whatsapp', source: 'purchase', item_id: 'si_wa' },
    ];
    await asRole('worker', shop.id, (c) => syncModules(c, shop.id, items));
    const rows = await moduleRows(shop.id);
    expect(rows).toEqual([
      {
        module_code: 'cassa',
        source: 'plan',
        stripe_subscription_item_id: 'si_plan',
        open: true,
        created_by: 'system:stripe',
      },
      {
        module_code: 'sospesi',
        source: 'plan',
        stripe_subscription_item_id: 'si_plan',
        open: true,
        created_by: 'system:stripe',
      },
      {
        module_code: 'whatsapp',
        source: 'purchase',
        stripe_subscription_item_id: 'si_wa',
        open: true,
        created_by: 'system:stripe',
      },
    ]);
    await asRole('worker', shop.id, (c) => syncModules(c, shop.id, items));
    expect(await moduleRows(shop.id)).toEqual(rows);
  });

  it('BIL-009: un modulo tolto dalle voci riceve ends_at, uno nuovo si inserisce; i moduli rimasti restano la stessa riga aperta', async () => {
    const shop = await newShop('mod-change');
    await asRole('worker', shop.id, (c) =>
      syncModules(c, shop.id, [
        ...planItems('si_p', ['cassa', 'sospesi']),
        { module_code: 'whatsapp', source: 'purchase', item_id: 'si_wa' },
      ]),
    );
    // Cambio di piano: stessa voce, moduli del nuovo piano; il modulo acquistato è tolto.
    await asRole('worker', shop.id, (c) =>
      syncModules(c, shop.id, planItems('si_p', ['cassa', 'sospesi', 'magazzino', 'report'])),
    );
    const rows = await moduleRows(shop.id);
    expect(rows.filter((row) => row.open).map((row) => `${row.module_code}/${row.source}`)).toEqual([
      'cassa/plan',
      'magazzino/plan',
      'report/plan',
      'sospesi/plan',
    ]);
    expect(rows.filter((row) => row.module_code === 'cassa')).toHaveLength(1);
    expect(rows.find((row) => row.module_code === 'whatsapp')).toMatchObject({ open: false });
  });

  it('BIL-009 MOD-009: l’elenco vuoto chiude tutte le righe plan e purchase aperte, senza toccare quelle trial e gift', async () => {
    const shop = await newShop('mod-empty');
    await owner().query(
      `INSERT INTO public.shop_modules (shop_id, module_code, source, starts_at, ends_at, created_by)
       VALUES ($1::uuid, 'report', 'trial', now(), now() + interval '10 days', 'admin'),
              ($1::uuid, 'sito', 'gift', now(), NULL, 'admin')`,
      [shop.id],
    );
    await asRole('worker', shop.id, (c) => syncModules(c, shop.id, planItems('si_e', ['cassa'])));
    await asRole('worker', shop.id, (c) => syncModules(c, shop.id, []));
    const rows = await moduleRows(shop.id);
    expect(
      rows
        .filter((row) => row.open)
        .map((row) => `${row.module_code}/${row.source}`)
        .sort(),
    ).toEqual(['report/trial', 'sito/gift']);
  });

  it('BIL-009: un elemento non valido (origine trial, voce vuota) rifiuta con 22023, e un modulo che non esiste nel catalogo fa fallire la chiamata; in tutti i casi nessuna modifica parziale', async () => {
    const shop = await newShop('mod-invalid');
    await asRole('worker', shop.id, (c) => syncModules(c, shop.id, planItems('si_v', ['cassa'])));
    const before = await moduleRows(shop.id);
    const bad: unknown[][] = [
      [{ module_code: 'sospesi', source: 'trial', item_id: 'si_v' }],
      [{ module_code: 'sospesi', source: 'plan', item_id: '' }],
      [...planItems('si_v', ['sospesi']), { module_code: 'cassa', source: 'purchase' }],
    ];
    for (const items of bad) {
      expect(
        await outcome(() => asRole('worker', shop.id, (c) => syncModules(c, shop.id, items))),
        JSON.stringify(items),
      ).toBe('22023');
    }
    expect(
      await outcome(() =>
        asRole('worker', shop.id, (c) =>
          syncModules(c, shop.id, [
            ...planItems('si_v', ['sospesi']),
            { module_code: 'non_esiste', source: 'purchase', item_id: 'si_x' },
          ]),
        ),
      ),
    ).not.toBe('ok');
    expect(await moduleRows(shop.id)).toEqual(before);
  });
});

describe('le funzioni degli eventi (BIL-006, BIL-018)', () => {
  it('BIL-006: stripe_events_pending restituisce gli eventi non elaborati del cliente con attempts < 10, in ordine di created_at_stripe (nulli per ultimi), poi received_at', async () => {
    const cus = customer('pending');
    await insertEvent(eventId('p-late'), {
      type: 'invoice.paid',
      customer_id: cus,
      created_at_stripe: '2026-12-02T10:00:00Z',
    });
    await insertEvent(eventId('p-early'), {
      type: 'invoice.paid',
      customer_id: cus,
      created_at_stripe: '2026-12-01T10:00:00Z',
    });
    await insertEvent(eventId('p-null'), { type: 'invoice.paid', customer_id: cus });
    await insertEvent(eventId('p-done'), {
      type: 'invoice.paid',
      customer_id: cus,
      processed_at: '2026-12-03T10:00:00Z',
    });
    await insertEvent(eventId('p-tired'), { type: 'invoice.paid', customer_id: cus, attempts: 10 });
    await insertEvent(eventId('p-other'), { type: 'invoice.paid', customer_id: customer('pending-other') });
    const rows = await asRole('worker', null, (c) =>
      c.query<{ id: string; invoice_id: string | null; error: string | null }>(
        'SELECT * FROM public.stripe_events_pending($1::text)',
        [cus],
      ),
    );
    expect(rows.rows.map((row) => row.id)).toEqual([eventId('p-early'), eventId('p-late'), eventId('p-null')]);
    expect(Object.keys(rows.rows[0]!).sort()).toEqual(
      [
        'amount_cents',
        'attempts',
        'charge_id',
        'created_at_stripe',
        'dispute_id',
        'error',
        'failed_at',
        'id',
        'invoice_id',
        'paid_at',
        'refund_id',
        'type',
      ].sort(),
    );
  });

  it('BIL-006: stripe_events_mark salva i campi ricavati senza cancellare con un nullo un valore salvato, segna processed_at e incrementa attempts solo con un errore che non sia un’attesa', async () => {
    const cus = customer('mark');
    await insertEvent(eventId('m-1'), { type: 'charge.dispute.created', customer_id: cus });
    await insertEvent(eventId('m-2'), { type: 'invoice.paid', customer_id: cus });
    await insertEvent(eventId('m-3'), { type: 'invoice.paid', customer_id: cus });
    await insertEvent(eventId('m-4'), { type: 'invoice.paid', customer_id: cus });
    const mark = (updates: Record<string, unknown>) =>
      asRole('worker', null, (c) => c.query('SELECT public.stripe_events_mark($1::jsonb)', [JSON.stringify(updates)]));
    await mark({
      [eventId('m-1')]: {
        invoice_id: 'in_1',
        charge_id: 'ch_1',
        created_at_stripe: '2026-12-01T10:00:00Z',
        failed_at: '2026-12-01T10:00:00Z',
        dispute_id: 'dp_1',
        amount_cents: 4900,
        processed: false,
        error: 'multiple_subscriptions',
      },
      [eventId('m-2')]: { processed: false, error: 'stripe_unreachable' },
      [eventId('m-3')]: { processed: true, error: 'unknown_customer' },
      [eventId('m-4')]: { processed: false, error: 'invoice_not_issued' },
      [eventId('m-assente')]: { processed: true, error: null },
    });
    expect(await eventRow(eventId('m-1'))).toMatchObject({
      invoice_id: 'in_1',
      charge_id: 'ch_1',
      dispute_id: 'dp_1',
      amount_cents: 4900,
      processed_at: null,
      attempts: 0,
      error: 'multiple_subscriptions',
    });
    expect(await eventRow(eventId('m-2'))).toMatchObject({
      processed_at: null,
      attempts: 1,
      error: 'stripe_unreachable',
    });
    expect(await eventRow(eventId('m-3'))).toMatchObject({ attempts: 1, error: 'unknown_customer' });
    expect((await eventRow(eventId('m-3'))).processed_at).not.toBeNull();
    expect(await eventRow(eventId('m-4'))).toMatchObject({
      processed_at: null,
      attempts: 0,
      error: 'invoice_not_issued',
    });
    // Un secondo passaggio con i campi nulli non cancella gli id salvati; error null azzera l'errore.
    await mark({
      [eventId('m-1')]: { invoice_id: null, charge_id: null, dispute_id: null, processed: true, error: null },
    });
    const done = await eventRow(eventId('m-1'));
    expect(done).toMatchObject({ invoice_id: 'in_1', charge_id: 'ch_1', dispute_id: 'dp_1', error: null, attempts: 0 });
    expect(done.processed_at).not.toBeNull();
    expect(done.created_at_stripe?.toISOString()).toBe('2026-12-01T10:00:00.000Z');
  });

  it('BIL-006: stripe_events_mark non incrementa attempts per customer_metadata_mismatch con processed falso, un’attesa dell’intervento a mano come multiple_subscriptions; un errore qualsiasi dopo l’attesa sì (correzione 13 della seconda revisione)', async () => {
    const cus = customer('markmeta');
    await insertEvent(eventId('mm-1'), { type: 'invoice.paid', customer_id: cus });
    const mark = (updates: Record<string, unknown>) =>
      asRole('worker', null, (c) => c.query('SELECT public.stripe_events_mark($1::jsonb)', [JSON.stringify(updates)]));
    await mark({ [eventId('mm-1')]: { processed: false, error: 'customer_metadata_mismatch' } });
    await mark({ [eventId('mm-1')]: { processed: false, error: 'customer_metadata_mismatch' } });
    expect(await eventRow(eventId('mm-1'))).toMatchObject({
      processed_at: null,
      attempts: 0,
      error: 'customer_metadata_mismatch',
    });
    await mark({ [eventId('mm-1')]: { processed: false, error: 'sync_error' } });
    expect(await eventRow(eventId('mm-1'))).toMatchObject({ processed_at: null, attempts: 1, error: 'sync_error' });
  });

  it('BIL-018: stripe_events_set_customer scrive il cliente su un evento non elaborato senza cliente; con lo stesso cliente o su un evento elaborato non fa nulla; con un cliente diverso o argomenti vuoti rifiuta con 22023', async () => {
    const cus = customer('set');
    await insertEvent(eventId('s-1'), { type: 'charge.dispute.created' });
    await insertEvent(eventId('s-done'), { type: 'charge.dispute.created', processed_at: '2026-12-01T10:00:00Z' });
    const set = (id: string | null, value: string | null) =>
      asRole('worker', null, (c) =>
        c.query('SELECT public.stripe_events_set_customer($1::text, $2::text)', [id, value]),
      );
    await set(eventId('s-1'), cus);
    expect((await eventRow(eventId('s-1'))).customer_id).toBe(cus);
    expect(await outcome(() => set(eventId('s-1'), cus))).toBe('ok');
    expect(await outcome(() => set(eventId('s-1'), customer('set-other')))).toBe('22023');
    expect((await eventRow(eventId('s-1'))).customer_id).toBe(cus);
    await set(eventId('s-done'), cus);
    expect((await eventRow(eventId('s-done'))).customer_id).toBeNull();
    expect(await outcome(() => set(null, cus))).toBe('22023');
    expect(await outcome(() => set(eventId('s-1'), ''))).toBe('22023');
  });

  it('BIL-018: stripe_disputes_with_failure restituisce solo le contestazioni dell’elenco che hanno già un evento con failed_at (una creazione registrata)', async () => {
    const cus = customer('disputes');
    const dp = (tag: string) => `dp_bilt05_${RUN}_${tag}`;
    await insertEvent(eventId('d-open'), {
      type: 'charge.dispute.created',
      customer_id: cus,
      dispute_id: dp('a'),
      failed_at: '2026-12-01T10:00:00Z',
    });
    await insertEvent(eventId('d-closed'), { type: 'charge.dispute.closed', customer_id: cus, dispute_id: dp('b') });
    const result = await asRole('worker', null, (c) =>
      c.query<{ id: string }>('SELECT x AS id FROM public.stripe_disputes_with_failure($1::text[]) AS x', [
        [dp('a'), dp('b'), dp('c')],
      ]),
    );
    expect(result.rows.map((row) => row.id)).toEqual([dp('a')]);
  });
});

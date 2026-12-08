import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeRolePools, rolePool, type TestRole } from '../../fixtures/db';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';

// Le funzioni di piattaforma di BIL-T02 (02 §Funzioni di piattaforma; 05 §Endpoint e §Tabelle; BIL-002, BIL-006;
// BIL-T02, nota del piano «Funzioni»). Proprietà e ruoli di tutte e quattro li prova anche il test generico NEG-006
// (platform-functions.test.ts); qui il comportamento.
// - billing_customer_for_shop(p_shop_id) (U): il cliente Stripe salvato, o null. Con p_shop_id diverso dal negozio del
//   contesto, o senza contesto, 42501. Blocca sempre prima la riga di shops con FOR NO KEY UPDATE, poi, se c'è, quella
//   di subscriptions con FOR UPDATE: due chiamate per lo stesso negozio si serializzano, e la seconda, dopo l'attesa,
//   legge il cliente salvato dalla prima. FOR NO KEY UPDATE, e non FOR UPDATE, perché la transazione del Checkout dura
//   quanto le chiamate a Stripe: gli inserimenti con chiave esterna verso il negozio (FOR KEY SHARE) non aspettano.
// - billing_attach_checkout(p_shop_id, p_customer_id, p_session_id) (U): crea o aggiorna la riga del negozio, senza
//   duplicarla. stripe_customer_id si scrive solo se è nullo: un cliente diverso da quello salvato dà 22023, un cliente
//   già di un altro negozio dà 23505 dall'indice unico; open_checkout_session_id prende il valore passato, anche nullo.
//   Contesto diverso o assente: 42501; cliente nullo o vuoto: 22023.
// - stripe_event_record(p_id, p_type, p_customer) (U, senza contesto: il webhook non ne ha): inserisce con
//   ON CONFLICT (id) DO NOTHING e restituisce true se l'evento non è ancora elaborato; id o tipo nulli o vuoti: 22023.
// - shop_id_for_stripe_customer(p_customer) (W, senza contesto): il negozio del cliente, o null.
// Le scritture qui passano dalle funzioni come app_user; il proprietario dei test prepara e controlla le righe. I
// clienti e gli id degli eventi portano un suffisso casuale di questo file; i negozi hanno sottodomini casuali e si
// cancellano alla fine, con le loro righe di subscriptions in cascata.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const customer = (tag: string) => `cus_bilt02_${RUN}_${tag}`;
const EVENT_PREFIX = `evt_bilt02_fn_${RUN}_`;
const shops: TestShop[] = [];

/** Un negozio di prova nuovo, cancellato alla fine. */
async function newShop(label: string): Promise<TestShop> {
  const shop = await createTestShop(owner(), label);
  shops.push(shop);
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

/** Una connessione del ruolo in una transazione aperta con il contesto del negozio (o senza, con null). */
async function openTx(role: TestRole, shopId: string | null): Promise<PoolClient> {
  const client = await rolePool(role).connect();
  await client.query('BEGIN');
  await client.query("SELECT set_config('app.shop_id', $1, true), set_config('app.user_id', '', true)", [shopId ?? '']);
  return client;
}

/** Chiude la transazione (commit o rollback) e rilascia la connessione. */
async function closeTx(client: PoolClient, commit: boolean): Promise<void> {
  try {
    await client.query(commit ? 'COMMIT' : 'ROLLBACK');
  } finally {
    client.release();
  }
}

/** Esegue fn come `role` con il contesto del negozio: commit se riesce, rollback se fallisce. */
async function asRole<T>(role: TestRole, shopId: string | null, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await openTx(role, shopId);
  let ok = false;
  try {
    const result = await fn(client);
    ok = true;
    return result;
  } finally {
    await closeTx(client, ok).catch(() => undefined);
  }
}

const customerFor = (client: PoolClient, shopId: string) =>
  client
    .query<{ customer: string | null }>('SELECT public.billing_customer_for_shop($1::uuid) AS customer', [shopId])
    .then((result) => result.rows[0]?.customer ?? null);

const attach = (client: PoolClient, shopId: string, customerId: string | null, sessionId: string | null) =>
  client.query('SELECT public.billing_attach_checkout($1::uuid, $2::text, $3::text)', [shopId, customerId, sessionId]);

const record = (client: PoolClient, id: string | null, type: string | null, customerId: string | null) =>
  client
    .query<{ pending: boolean }>('SELECT public.stripe_event_record($1::text, $2::text, $3::text) AS pending', [
      id,
      type,
      customerId,
    ])
    .then((result) => result.rows[0]?.pending);

/** La riga di subscriptions del negozio letta dal proprietario, o undefined. */
async function subscriptionOf(shopId: string) {
  const result = await owner().query<{ stripe_customer_id: string | null; open_checkout_session_id: string | null }>(
    'SELECT stripe_customer_id, open_checkout_session_id FROM public.subscriptions WHERE shop_id = $1::uuid',
    [shopId],
  );
  expect(result.rows.length, 'righe di subscriptions del negozio').toBeLessThanOrEqual(1);
  return result.rows[0];
}

/** Le righe di stripe_events con l'id dato, lette dal proprietario. */
async function eventRows(id: string) {
  const result = await owner().query<{
    id: string;
    type: string;
    customer_id: string | null;
    attempts: number;
    processed_at: Date | null;
    recent: boolean;
  }>(
    `SELECT id, type, customer_id, attempts, processed_at, received_at > now() - interval '1 hour' AS recent
       FROM public.stripe_events WHERE id = $1`,
    [id],
  );
  return result.rows;
}

/** Il pid della connessione. */
async function pidOf(client: PoolClient): Promise<number> {
  const result = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  return result.rows[0]!.pid;
}

/** Aspetta (al più 10 s) che la connessione con quel pid sia ferma su un blocco non ancora concesso. */
async function waitUntilBlocked(pid: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await owner().query<{ n: number }>(
      'SELECT count(*)::int AS n FROM pg_locks WHERE pid = $1 AND NOT granted',
      [pid],
    );
    if ((result.rows[0]?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('La seconda chiamata non si è fermata ad aspettare il blocco.');
}

/** Una promessa che non rifiuta mai: l'esito, oppure l'errore. */
function settle<T>(promise: Promise<T>): Promise<{ value: T } | { error: unknown }> {
  return promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
}

let shopA: TestShop;
let shopB: TestShop;

beforeAll(async () => {
  shopA = await newShop('fn-a');
  shopB = await newShop('fn-b');
  await owner().query('INSERT INTO public.subscriptions (shop_id, stripe_customer_id) VALUES ($1::uuid, $2)', [
    shopA.id,
    customer('a'),
  ]);
});

afterAll(async () => {
  await owner().query('DELETE FROM public.stripe_events WHERE id LIKE $1', [`${EVENT_PREFIX}%`]);
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await closeRolePools();
});

describe('billing_customer_for_shop', () => {
  it('BIL-002: restituisce il cliente salvato del negozio del contesto; null senza riga di subscriptions o con il cliente nullo', async () => {
    expect(await asRole('app', shopA.id, (client) => customerFor(client, shopA.id))).toBe(customer('a'));
    expect(await asRole('app', shopB.id, (client) => customerFor(client, shopB.id))).toBeNull();
    const reset = await newShop('fn-reset');
    await owner().query('INSERT INTO public.subscriptions (shop_id, stripe_customer_id) VALUES ($1::uuid, NULL)', [
      reset.id,
    ]);
    expect(await asRole('app', reset.id, (client) => customerFor(client, reset.id))).toBeNull();
  });

  it('BIL-002: rifiuta (42501) un p_shop_id diverso dal negozio del contesto e la chiamata senza contesto', async () => {
    expect(await outcome(() => asRole('app', shopB.id, (client) => customerFor(client, shopA.id)))).toBe('42501');
    expect(await outcome(() => asRole('app', null, (client) => customerFor(client, shopA.id)))).toBe('42501');
  });

  it('BIL-002 NEG-006: app_worker non la può eseguire (42501)', async () => {
    expect(await outcome(() => asRole('worker', shopA.id, (client) => customerFor(client, shopA.id)))).toBe('42501');
  });

  it('BIL-002: due chiamate simultanee per lo stesso negozio si serializzano: mentre la prima tiene il blocco la seconda aspetta (con lock_timeout fallisce con 55P03), con e senza riga di subscriptions', async () => {
    for (const shop of [shopA, shopB]) {
      const first = await openTx('app', shop.id);
      try {
        await customerFor(first, shop.id);
        const result = await outcome(() =>
          asRole('app', shop.id, async (client) => {
            await client.query("SET LOCAL lock_timeout = '300ms'");
            return customerFor(client, shop.id);
          }),
        );
        expect(result, shop.subdomain).toBe('55P03');
      } finally {
        await closeTx(first, false);
      }
    }
  });

  it('BIL-002: la seconda chiamata, dopo l’attesa, legge il cliente salvato dalla prima con billing_attach_checkout (un solo cliente Stripe per negozio)', async () => {
    const shop = await newShop('fn-serial');
    const first = await openTx('app', shop.id);
    let firstOpen = true;
    let second: PoolClient | undefined;
    try {
      expect(await customerFor(first, shop.id)).toBeNull();
      second = await openTx('app', shop.id);
      const pid = await pidOf(second);
      const waiting = settle(customerFor(second, shop.id));
      await waitUntilBlocked(pid);
      await attach(first, shop.id, customer('serial'), 'cs_prova_serial');
      firstOpen = false;
      await closeTx(first, true);
      expect(await waiting).toEqual({ value: customer('serial') });
    } finally {
      if (second !== undefined) await closeTx(second, false).catch(() => undefined);
      if (firstOpen) await closeTx(first, false).catch(() => undefined);
    }
    expect(await subscriptionOf(shop.id)).toEqual({
      stripe_customer_id: customer('serial'),
      open_checkout_session_id: 'cs_prova_serial',
    });
  });

  it('BIL-002: il blocco sulla riga di shops è FOR NO KEY UPDATE: mentre la chiamata lo tiene, FOR KEY SHARE sul negozio (quello delle chiavi esterne) non aspetta; la riga di subscriptions, se c’è, è bloccata FOR UPDATE', async () => {
    const first = await openTx('app', shopA.id);
    try {
      await customerFor(first, shopA.id);
      const check = await owner().connect();
      try {
        await check.query('BEGIN');
        await check.query("SET LOCAL lock_timeout = '1s'");
        expect(
          await outcome(() => check.query('SELECT 1 FROM public.shops WHERE id = $1::uuid FOR KEY SHARE', [shopA.id])),
        ).toBe('ok');
        expect(
          await outcome(() =>
            check.query('SELECT 1 FROM public.subscriptions WHERE shop_id = $1::uuid FOR UPDATE NOWAIT', [shopA.id]),
          ),
        ).toBe('55P03');
      } finally {
        await check.query('ROLLBACK').catch(() => undefined);
        check.release();
      }
    } finally {
      await closeTx(first, false);
    }
  });
});

describe('billing_attach_checkout', () => {
  it('BIL-002: senza riga la crea con cliente e sessione; una seconda chiamata con lo stesso cliente aggiorna la sessione senza duplicare la riga', async () => {
    const shop = await newShop('fn-attach');
    await asRole('app', shop.id, (client) => attach(client, shop.id, customer('attach'), 'cs_prova_1'));
    expect(await subscriptionOf(shop.id)).toEqual({
      stripe_customer_id: customer('attach'),
      open_checkout_session_id: 'cs_prova_1',
    });
    await asRole('app', shop.id, (client) => attach(client, shop.id, customer('attach'), 'cs_prova_2'));
    expect(await subscriptionOf(shop.id)).toEqual({
      stripe_customer_id: customer('attach'),
      open_checkout_session_id: 'cs_prova_2',
    });
    const count = await owner().query('SELECT 1 FROM public.subscriptions WHERE shop_id = $1::uuid', [shop.id]);
    expect(count.rowCount).toBe(1);
  });

  it('BIL-002: la sessione aperta si sovrascrive anche con null (billing:test-clock-customer non ha una sessione)', async () => {
    const shop = await newShop('fn-nosess');
    await asRole('app', shop.id, (client) => attach(client, shop.id, customer('nosess'), 'cs_prova_x'));
    await asRole('app', shop.id, (client) => attach(client, shop.id, customer('nosess'), null));
    expect(await subscriptionOf(shop.id)).toEqual({
      stripe_customer_id: customer('nosess'),
      open_checkout_session_id: null,
    });
  });

  it('BIL-002: un cliente diverso da quello salvato è rifiutato (22023) e la riga non cambia', async () => {
    const shop = await newShop('fn-other');
    await asRole('app', shop.id, (client) => attach(client, shop.id, customer('primo'), 'cs_prova_p'));
    expect(
      await outcome(() => asRole('app', shop.id, (client) => attach(client, shop.id, customer('secondo'), 'cs_x'))),
    ).toBe('22023');
    expect(await subscriptionOf(shop.id)).toEqual({
      stripe_customer_id: customer('primo'),
      open_checkout_session_id: 'cs_prova_p',
    });
  });

  it('BIL-002: con stripe_customer_id nullo (dopo billing:reset-customer) scrive il cliente nella riga esistente', async () => {
    const shop = await newShop('fn-null');
    await owner().query(
      `INSERT INTO public.subscriptions (shop_id, stripe_customer_id, open_checkout_session_id)
       VALUES ($1::uuid, NULL, 'cs_vecchia')`,
      [shop.id],
    );
    await asRole('app', shop.id, (client) => attach(client, shop.id, customer('nuovo'), 'cs_nuova'));
    expect(await subscriptionOf(shop.id)).toEqual({
      stripe_customer_id: customer('nuovo'),
      open_checkout_session_id: 'cs_nuova',
    });
  });

  it('BIL-002: un cliente già di un altro negozio è rifiutato dall’indice unico (23505), senza righe nuove', async () => {
    const shop = await newShop('fn-dup');
    expect(
      await outcome(() => asRole('app', shop.id, (client) => attach(client, shop.id, customer('a'), 'cs_dup'))),
    ).toBe('23505');
    expect(await subscriptionOf(shop.id)).toBeUndefined();
  });

  it('BIL-002: un cliente nullo o vuoto è rifiutato (22023), senza righe nuove', async () => {
    const shop = await newShop('fn-empty');
    for (const value of [null, '']) {
      expect(
        await outcome(() => asRole('app', shop.id, (client) => attach(client, shop.id, value, 'cs_vuota'))),
        String(value),
      ).toBe('22023');
    }
    expect(await subscriptionOf(shop.id)).toBeUndefined();
  });

  it('BIL-002: rifiuta (42501) un p_shop_id diverso dal negozio del contesto e la chiamata senza contesto; app_worker non la può eseguire (42501)', async () => {
    const shop = await newShop('fn-ctx');
    expect(
      await outcome(() => asRole('app', shopB.id, (client) => attach(client, shop.id, customer('ctx'), 'cs_ctx'))),
    ).toBe('42501');
    expect(
      await outcome(() => asRole('app', null, (client) => attach(client, shop.id, customer('ctx'), 'cs_ctx'))),
    ).toBe('42501');
    expect(
      await outcome(() => asRole('worker', shop.id, (client) => attach(client, shop.id, customer('ctx'), 'cs_ctx'))),
    ).toBe('42501');
    expect(await subscriptionOf(shop.id)).toBeUndefined();
  });
});

describe('stripe_event_record', () => {
  it('BIL-006: un evento nuovo si inserisce con id, tipo e cliente, senza contesto di negozio, e restituisce true', async () => {
    const id = `${EVENT_PREFIX}nuovo`;
    expect(await asRole('app', null, (client) => record(client, id, 'invoice.paid', customer('ev')))).toBe(true);
    expect(await eventRows(id)).toEqual([
      { id, type: 'invoice.paid', customer_id: customer('ev'), attempts: 0, processed_at: null, recent: true },
    ]);
  });

  it('BIL-006: lo stesso evento non ancora elaborato restituisce di nuovo true, senza una seconda riga e senza cambiare tipo e cliente salvati', async () => {
    const id = `${EVENT_PREFIX}ripetuto`;
    expect(await asRole('app', null, (client) => record(client, id, 'invoice.paid', customer('ev1')))).toBe(true);
    expect(await asRole('app', null, (client) => record(client, id, 'invoice.payment_failed', customer('ev2')))).toBe(
      true,
    );
    const rows = await eventRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: 'invoice.paid', customer_id: customer('ev1') });
  });

  it('BIL-006: un evento già elaborato restituisce false e la riga non cambia', async () => {
    const id = `${EVENT_PREFIX}elaborato`;
    await asRole('app', null, (client) => record(client, id, 'invoice.paid', customer('done')));
    await owner().query('UPDATE public.stripe_events SET processed_at = now() WHERE id = $1', [id]);
    expect(await asRole('app', null, (client) => record(client, id, 'invoice.paid', customer('done')))).toBe(false);
    const rows = await eventRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.processed_at).not.toBeNull();
  });

  it('BIL-006: un evento senza cliente si inserisce con customer_id nullo e restituisce true', async () => {
    const id = `${EVENT_PREFIX}senza-cliente`;
    expect(await asRole('app', null, (client) => record(client, id, 'charge.dispute.created', null))).toBe(true);
    expect(await eventRows(id)).toMatchObject([{ id, type: 'charge.dispute.created', customer_id: null }]);
  });

  it('BIL-006: id o tipo nulli o vuoti sono rifiutati (22023), senza righe', async () => {
    const id = `${EVENT_PREFIX}tipo-vuoto`;
    for (const [eventId, type] of [
      [null, 'invoice.paid'],
      ['', 'invoice.paid'],
      [id, null],
      [id, ''],
    ] as const) {
      expect(
        await outcome(() => asRole('app', null, (client) => record(client, eventId, type, null))),
        `${String(eventId)} ${String(type)}`,
      ).toBe('22023');
    }
    expect(await eventRows(id)).toEqual([]);
    const empty = await owner().query("SELECT 1 FROM public.stripe_events WHERE id = ''");
    expect(empty.rowCount).toBe(0);
  });

  it('BIL-006 NEG-006: app_worker non la può eseguire (42501)', async () => {
    const id = `${EVENT_PREFIX}worker`;
    expect(await outcome(() => asRole('worker', null, (client) => record(client, id, 'invoice.paid', null)))).toBe(
      '42501',
    );
    expect(await eventRows(id)).toEqual([]);
  });
});

describe('shop_id_for_stripe_customer', () => {
  const shopFor = (client: PoolClient, customerId: string | null) =>
    client
      .query<{ shop_id: string | null }>('SELECT public.shop_id_for_stripe_customer($1::text)::text AS shop_id', [
        customerId,
      ])
      .then((result) => result.rows[0]?.shop_id ?? null);

  it('BIL-006: come app_worker, senza contesto di negozio, restituisce il negozio del cliente; null per un cliente sconosciuto o nullo', async () => {
    expect(await asRole('worker', null, (client) => shopFor(client, customer('a')))).toBe(shopA.id);
    expect(await asRole('worker', null, (client) => shopFor(client, customer('sconosciuto')))).toBeNull();
    expect(await asRole('worker', null, (client) => shopFor(client, null))).toBeNull();
  });

  it('BIL-006 NEG-006: app_user non la può eseguire (42501)', async () => {
    expect(await outcome(() => asRole('app', shopA.id, (client) => shopFor(client, customer('a'))))).toBe('42501');
  });
});

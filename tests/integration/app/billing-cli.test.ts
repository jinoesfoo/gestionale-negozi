import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createBillingResetCustomerCommand } from '@/cli/commands/billing-reset-customer';
import { createBillingTestClockCustomerCommand } from '@/cli/commands/billing-test-clock-customer';
import { type CliCommand, type CliIo, runCli } from '@/cli/run';
import type { TestEnv } from '../../fixtures/env';
import { validCliEnv } from '../../fixtures/env';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import { insertSubscriptionRow, subscriptionRowOf } from '../../fixtures/shop-billing';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';
import { resourceMissing, stripeError } from '../../fixtures/stripe-fake';

// I comandi billing:test-clock-customer e billing:reset-customer (05 §Test; 01, righe 113-114 e 126; 00 R-DATI-5; note
// del piano di BIL-T07, decisione 4 e «Scelte del piano»), eseguiti nello stesso processo con runCli e l'ambiente del
// CLI (credenziali del proprietario del database dei test), con un client Stripe finto iniettato nella fabbrica del
// comando (createBillingTestClockCustomerCommand({ stripe }), createBillingResetCustomerCommand({ stripe }): la funzione
// riceve la chiave e restituisce il client). La prova contro la sandbox vera sta in billing-cli-stripe.test.ts.
// Il contratto:
// - billing:test-clock-customer <shopId>: parte solo con STRIPE_TEST_CLOCK_SETUP=true e una STRIPE_SECRET_KEY sk_test_
//   senza CAMBIA (altrimenti 2, con il nome della variabile e mai il valore, e nessuna chiamata a Stripe); accetta solo
//   un negozio is_test senza cliente Stripe (altrimenti 3, nessuna chiamata a Stripe); crea un test clock all'ora
//   attuale e un cliente collegato (test_clock, metadata.shop_id), poi salva il cliente con billing_attach_checkout
//   senza sessione e scrive la riga di piattaforma billing_test_clock_customer_created (object_type 'shop', object_id
//   il negozio, after { customerId, testClockId }); stampa gli id ed esce con 0. Uso sbagliato: 2. Se dopo la creazione
//   del test clock un passo fallisce (Stripe rifiuta il cliente, oppure il salvataggio nel database non riesce), il
//   comando cancella il test clock ed esce con 1, senza righe di piattaforma; lo standard error dice l'esito della
//   cancellazione, «il test clock <id> è stato cancellato» oppure «non sono riuscito a cancellare il test clock <id>:
//   cancellalo a mano dal Dashboard della sandbox», e sul salvataggio fallito segue la riga di runCli con il DbError
//   (correzione 1 della quinta revisione).
// - billing:reset-customer <shopId> [--live]: senza --live la chiave è STRIPE_SECRET_KEY (sk_test_ senza CAMBIA), con
//   --live STRIPE_LIVE_SECRET_KEY (sk_live_ senza CAMBIA), altrimenti 2; azzera stripe_customer_id,
//   stripe_subscription_id e open_checkout_session_id solo se il cliente è sparito (resource_missing o deleted: true) e
//   l'abbonamento è sparito (resource_missing, annullato, o assente nella riga); altrimenti non tocca nulla, lo dice ed
//   esce con 3 (anche senza cliente da azzerare, e con «il negozio non esiste» per un id di nessun negozio). Con
//   APP_ENV=prod e senza --live un cliente resource_missing non conta mai come sparito (anche per un negozio is_test):
//   uscita 3 con il suggerimento di --live; fuori da produzione o con --live sì. Se azzera, nella stessa transazione
//   riporta il negozio allo stato senza abbonamento (trial, closed resta closed; tolleranza, sospensione e secondo avviso
//   azzerati; campi dell'abbonamento e date di pagamento vuoti; righe plan e purchase chiuse, trial e gift intatte),
//   scrive la riga di piattaforma billing_customer_reset (before { customerId, subscriptionId, status }, after
//   { status }), stampa lo stato «prima → dopo» ed esce con 0 (05 §Test; correzioni della terza revisione di BIL-T07).
// I negozi hanno un sottodominio casuale e si cancellano alla fine con le loro righe; le righe di piattaforma dei
// comandi (shop_id nullo) si cancellano per object_id.

const owner = () => rolePool('owner');
const shops: TestShop[] = [];
const TEST_KEY = 'sk_test_VALORE-PROVA-BILT07';
const LIVE_KEY = 'sk_live_VALORE-PROVA-BILT07';

afterAll(async () => {
  const ids = shops.map((shop) => shop.id);
  await owner().query('DELETE FROM public.audit_log WHERE shop_id IS NULL AND object_id = ANY($1::text[])', [ids]);
  await deleteTestShops(owner(), ids);
  await closeRolePools();
});

async function newShop(label: string, options: { isTest?: boolean } = {}): Promise<TestShop> {
  const shop = await createTestShop(owner(), label);
  shops.push(shop);
  if (options.isTest !== false)
    await owner().query('UPDATE public.shops SET is_test = true WHERE id = $1::uuid', [shop.id]);
  return shop;
}

interface Run {
  code: number;
  out: string;
  err: string;
}

async function run(name: string, command: CliCommand, args: readonly string[], extra: TestEnv): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const env = { ...validCliEnv(), DATABASE_OWNER_URL: testDatabaseUrl('owner'), ...extra };
  const code = await runCli([name, ...args], env, { [name]: command }, io);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

async function platformRows(shopId: string, action: string) {
  const result = await owner().query<{ actor_type: string; object_type: string; before: unknown; after: unknown }>(
    `SELECT actor_type, object_type, before, after FROM public.audit_log
      WHERE shop_id IS NULL AND object_id = $1 AND action = $2 ORDER BY created_at`,
    [shopId, action],
  );
  return result.rows;
}

interface ClockStripeOptions {
  /** La creazione del cliente risponde con un errore di Stripe (correzione 2 della revisione di BIL-T07). */
  customerFails?: boolean;
  /** La cancellazione del test clock risponde con un errore di Stripe (correzione 1 della quinta revisione). */
  delFails?: boolean;
  /** Eseguita dentro la creazione del cliente, prima della risposta: dopo la lettura del negozio, prima del salvataggio. */
  duringCustomerCreate?: () => Promise<void>;
}

/** Lo Stripe finto di billing:test-clock-customer: registra chiavi e chiamate, con i guasti delle opzioni. */
function clockStripe(options: ClockStripeOptions = {}) {
  const keys: string[] = [];
  const calls: { method: string; args: unknown[] }[] = [];
  const factory = (key: string) => {
    keys.push(key);
    return {
      testHelpers: {
        testClocks: {
          create: async (params: unknown) => {
            calls.push({ method: 'testClocks.create', args: [params] });
            return { id: 'clock_finto_bilt07', object: 'test_helpers.test_clock', status: 'ready' };
          },
          del: async (id: string) => {
            calls.push({ method: 'testClocks.del', args: [id] });
            if (options.delFails === true) throw stripeError('rate_limit');
            return { id, deleted: true };
          },
        },
      },
      customers: {
        create: async (params: unknown) => {
          calls.push({ method: 'customers.create', args: [params] });
          if (options.customerFails === true) throw stripeError('api_connection_error');
          await options.duringCustomerCreate?.();
          return { id: `cus_finto_bilt07_${randomUUID().slice(0, 8)}`, object: 'customer' };
        },
      },
    };
  };
  return { keys, calls, command: createBillingTestClockCustomerCommand({ stripe: factory as never }) };
}

/**
 * Un Checkout concorrente: salva sul negozio, con il proprietario dei test, la riga di subscriptions con un altro
 * cliente; poi billing_attach_checkout rifiuta il cliente del comando con 22023 (0030, «il negozio ha già un altro
 * cliente Stripe»).
 */
const concurrentCheckout = (shopId: string, customerId: string) => () =>
  insertSubscriptionRow(owner(), shopId, { customerId });

const CLOCK = 'billing:test-clock-customer';
const RESET = 'billing:reset-customer';
const CLOCK_ENV: TestEnv = { STRIPE_TEST_CLOCK_SETUP: 'true', STRIPE_SECRET_KEY: TEST_KEY };
// Le righe dello standard error quando un passo fallisce dopo la creazione del test clock (correzione 1 della quinta
// revisione): la causa, poi l'esito della cancellazione del clock; sul salvataggio fallito segue la riga di runCli.
const REFUSED = `${CLOCK}: Stripe ha rifiutato la richiesta (StripeInvalidRequestError, api_connection_error);`;
const SAVE_FAILED = `${CLOCK}: il salvataggio del cliente nel database è fallito;`;
const CLOCK_DROPPED = 'il test clock clock_finto_bilt07 è stato cancellato.';
const CLOCK_LEFT =
  'non sono riuscito a cancellare il test clock clock_finto_bilt07: cancellalo a mano dal Dashboard della sandbox.';
const DB_REFUSED = `Comando ${CLOCK} non riuscito: Errore del database (codice 22023).`;

describe('billing:test-clock-customer (05 §Test, BIL-010 BIL-011 BIL-012 per C08)', () => {
  it('BIL-011: su un negozio is_test senza cliente crea test clock e cliente collegato, salva il cliente senza sessione e scrive la riga di piattaforma', async () => {
    const shop = await newShop('tc-ok');
    const fake = clockStripe();
    const result = await run(CLOCK, fake.command, [shop.id], CLOCK_ENV);

    expect(result.code).toBe(0);
    expect(fake.keys).toEqual([TEST_KEY]);
    expect(fake.calls.map((call) => call.method)).toEqual(['testClocks.create', 'customers.create']);
    expect(fake.calls[0]!.args[0]).toMatchObject({ frozen_time: expect.any(Number) });
    expect(Math.abs((fake.calls[0]!.args[0] as { frozen_time: number }).frozen_time - Date.now() / 1000)).toBeLessThan(
      120,
    );
    expect(fake.calls[1]!.args[0]).toMatchObject({ test_clock: 'clock_finto_bilt07', metadata: { shop_id: shop.id } });

    const row = await subscriptionRowOf(owner(), shop.id);
    expect(row?.stripe_customer_id).toMatch(/^cus_finto_bilt07_/);
    expect(row?.open_checkout_session_id).toBeNull();
    expect(result.out).toContain('clock_finto_bilt07');
    expect(result.out).toContain(row!.stripe_customer_id);
    expect(await platformRows(shop.id, 'billing_test_clock_customer_created')).toEqual([
      {
        actor_type: 'system',
        object_type: 'shop',
        before: null,
        after: { customerId: row!.stripe_customer_id, testClockId: 'clock_finto_bilt07' },
      },
    ]);
    for (const text of [result.out, result.err]) expect(text).not.toContain(TEST_KEY);
  });

  it('BIL-011: un negozio is_test con la riga di subscriptions senza cliente (dopo billing:reset-customer) riceve il cliente nuovo', async () => {
    const shop = await newShop('tc-riga');
    await owner().query('INSERT INTO public.subscriptions (shop_id) VALUES ($1::uuid)', [shop.id]);
    const fake = clockStripe();
    expect((await run(CLOCK, fake.command, [shop.id], CLOCK_ENV)).code).toBe(0);
    expect((await subscriptionRowOf(owner(), shop.id))?.stripe_customer_id).toMatch(/^cus_finto_bilt07_/);
  });

  it.each([
    ['senza STRIPE_TEST_CLOCK_SETUP', { STRIPE_SECRET_KEY: TEST_KEY }, 'STRIPE_TEST_CLOCK_SETUP'],
    [
      'con STRIPE_TEST_CLOCK_SETUP=false',
      { STRIPE_TEST_CLOCK_SETUP: 'false', STRIPE_SECRET_KEY: TEST_KEY },
      'STRIPE_TEST_CLOCK_SETUP',
    ],
    ['senza chiave', { STRIPE_TEST_CLOCK_SETUP: 'true' }, 'STRIPE_SECRET_KEY'],
    [
      'con il segnaposto',
      { STRIPE_TEST_CLOCK_SETUP: 'true', STRIPE_SECRET_KEY: 'placeholder-stripe-secret' },
      'STRIPE_SECRET_KEY',
    ],
    ['con una chiave reale', { STRIPE_TEST_CLOCK_SETUP: 'true', STRIPE_SECRET_KEY: LIVE_KEY }, 'STRIPE_SECRET_KEY'],
    ['con CAMBIA', { STRIPE_TEST_CLOCK_SETUP: 'true', STRIPE_SECRET_KEY: 'sk_test_CAMBIA' }, 'STRIPE_SECRET_KEY'],
  ] as const)(
    'BIL-011: %s il comando esce con 2, nomina la variabile della chiave o dell’interruttore e non chiama Stripe',
    async (_label, extra, variable) => {
      const shop = await newShop('tc-chiave');
      const fake = clockStripe();
      const result = await run(CLOCK, fake.command, [shop.id], extra);
      expect(result.code).toBe(2);
      expect(result.err).toContain(variable);
      expect(fake.calls).toEqual([]);
      expect(await subscriptionRowOf(owner(), shop.id)).toBeUndefined();
      for (const text of [result.out, result.err]) {
        expect(text).not.toContain(TEST_KEY);
        expect(text).not.toContain(LIVE_KEY);
      }
    },
  );

  it.each([
    ['senza negozio', []],
    ['con un id non valido', ['non-un-uuid']],
    ['con un argomento in più', ['00000000-0000-0000-0000-000000000000', '--live']],
  ] as const)('BIL-011: %s il comando esce con 2 senza chiamare Stripe', async (_label, args) => {
    const fake = clockStripe();
    expect((await run(CLOCK, fake.command, args, CLOCK_ENV)).code).toBe(2);
    expect(fake.calls).toEqual([]);
  });

  it('BIL-011: un negozio che non è is_test è rifiutato con 3, senza chiamare Stripe: un cliente di prova non si lega a un negozio reale', async () => {
    const shop = await newShop('tc-vero', { isTest: false });
    const fake = clockStripe();
    expect((await run(CLOCK, fake.command, [shop.id], CLOCK_ENV)).code).toBe(3);
    expect(fake.calls).toEqual([]);
    expect(await subscriptionRowOf(owner(), shop.id)).toBeUndefined();
  });

  it('BIL-011: un negozio is_test che ha già un cliente Stripe è rifiutato con 3, senza chiamare Stripe', async () => {
    const shop = await newShop('tc-cliente');
    await insertSubscriptionRow(owner(), shop.id, { customerId: `cus_esistente_${randomUUID().slice(0, 8)}` });
    const fake = clockStripe();
    expect((await run(CLOCK, fake.command, [shop.id], CLOCK_ENV)).code).toBe(3);
    expect(fake.calls).toEqual([]);
  });

  it('BIL-011: se Stripe rifiuta la creazione del cliente il comando cancella il test clock appena creato, esce con 1 e non scrive nulla (correzione 2 della revisione)', async () => {
    const shop = await newShop('tc-noclient');
    const fake = clockStripe({ customerFails: true });
    const result = await run(CLOCK, fake.command, [shop.id], CLOCK_ENV);
    expect(result.code).toBe(1);
    expect(fake.calls.map((call) => call.method)).toEqual(['testClocks.create', 'customers.create', 'testClocks.del']);
    expect(fake.calls[2]!.args).toEqual(['clock_finto_bilt07']);
    expect(await subscriptionRowOf(owner(), shop.id)).toBeUndefined();
    expect(await platformRows(shop.id, 'billing_test_clock_customer_created')).toEqual([]);
    expect(result.err).toBe(`${REFUSED} ${CLOCK_DROPPED}`);
  });

  it('BIL-011: se Stripe rifiuta la creazione del cliente e anche la cancellazione del test clock, il comando esce con 1 e chiede di cancellare a mano il clock invece di dirlo cancellato (correzione 1 della quinta revisione)', async () => {
    const shop = await newShop('tc-nodel');
    const fake = clockStripe({ customerFails: true, delFails: true });
    const result = await run(CLOCK, fake.command, [shop.id], CLOCK_ENV);
    expect(result.code).toBe(1);
    expect(result.out).toBe('');
    expect(fake.calls.map((call) => call.method)).toEqual(['testClocks.create', 'customers.create', 'testClocks.del']);
    expect(fake.calls[2]!.args).toEqual(['clock_finto_bilt07']);
    expect(await subscriptionRowOf(owner(), shop.id)).toBeUndefined();
    expect(await platformRows(shop.id, 'billing_test_clock_customer_created')).toEqual([]);
    // L'errore riportato è quello della creazione del cliente, non quello della cancellazione.
    expect(result.err).toBe(`${REFUSED} ${CLOCK_LEFT}`);
  });

  it.each([
    ['riesce', 'tc-nosave', false, CLOCK_DROPPED],
    ['fallisce', 'tc-nosavedel', true, CLOCK_LEFT],
  ] as const)(
    'BIL-011: se il salvataggio del cliente nel database fallisce (un Checkout concorrente ha già salvato un altro cliente) e la cancellazione del test clock %s, il comando esce con 1, non scrive righe di piattaforma e dice l’esito del clock prima dell’errore del database (correzione 1 della quinta revisione)',
    async (_label, shopLabel, delFails, clockOutcome) => {
      const shop = await newShop(shopLabel);
      const rival = `cus_concorrente_${randomUUID().slice(0, 8)}`;
      const fake = clockStripe({ delFails, duringCustomerCreate: concurrentCheckout(shop.id, rival) });
      const result = await run(CLOCK, fake.command, [shop.id], CLOCK_ENV);
      expect(result.code).toBe(1);
      expect(result.out).toBe('');
      expect(fake.calls.map((call) => call.method)).toEqual([
        'testClocks.create',
        'customers.create',
        'testClocks.del',
      ]);
      expect(fake.calls[2]!.args).toEqual(['clock_finto_bilt07']);
      expect((await subscriptionRowOf(owner(), shop.id))?.stripe_customer_id).toBe(rival);
      expect(await platformRows(shop.id, 'billing_test_clock_customer_created')).toEqual([]);
      expect(result.err.split('\n')).toEqual([`${SAVE_FAILED} ${clockOutcome}`, DB_REFUSED]);
    },
  );

  it('BIL-011: un negozio che non esiste è rifiutato con 3', async () => {
    const fake = clockStripe();
    expect((await run(CLOCK, fake.command, [randomUUID()], CLOCK_ENV)).code).toBe(3);
    expect(fake.calls).toEqual([]);
  });
});

/** Lo Stripe finto di billing:reset-customer: cliente e abbonamento come li dà il test. */
function resetStripe(customer: () => unknown, subscription: () => unknown) {
  const keys: string[] = [];
  const calls: string[] = [];
  const factory = (key: string) => {
    keys.push(key);
    return {
      customers: {
        retrieve: async (id: string) => {
          calls.push(`customers.retrieve:${id}`);
          return customer();
        },
      },
      subscriptions: {
        retrieve: async (id: string) => {
          calls.push(`subscriptions.retrieve:${id}`);
          return subscription();
        },
      },
    };
  };
  return { keys, calls, command: createBillingResetCustomerCommand({ stripe: factory as never }) };
}

const missing = (id: string) => () => {
  throw resourceMissing(id);
};

async function shopWithCustomer(label: string, options: { subscription?: boolean; isTest?: boolean } = {}) {
  const shop = await newShop(label, { isTest: options.isTest });
  const suffix = randomUUID().slice(0, 8);
  const customerId = `cus_reset_${suffix}`;
  const subscriptionId = options.subscription === false ? null : `sub_reset_${suffix}`;
  await insertSubscriptionRow(owner(), shop.id, {
    customerId,
    subscriptionId,
    openCheckoutSessionId: `cs_reset_${suffix}`,
    stripeStatus: 'canceled',
  });
  return { shop, customerId, subscriptionId };
}

describe('billing:reset-customer (05 §Test; decisione 4 del piano di BIL-T07)', () => {
  it('BIL-011: con cliente e abbonamento resource_missing azzera cliente, abbonamento e sessione e scrive la riga di piattaforma', async () => {
    const s = await shopWithCustomer('rc-spariti');
    const fake = resetStripe(missing(s.customerId), missing(s.subscriptionId!));
    const result = await run(RESET, fake.command, [s.shop.id], { STRIPE_SECRET_KEY: TEST_KEY });

    expect(result.code).toBe(0);
    expect(fake.keys).toEqual([TEST_KEY]);
    expect(await subscriptionRowOf(owner(), s.shop.id)).toMatchObject({
      stripe_customer_id: null,
      stripe_subscription_id: null,
      open_checkout_session_id: null,
    });
    expect(await platformRows(s.shop.id, 'billing_customer_reset')).toEqual([
      {
        actor_type: 'system',
        object_type: 'shop',
        before: { customerId: s.customerId, subscriptionId: s.subscriptionId, status: 'trial' },
        after: { status: 'trial' },
      },
    ]);
    expect(result.out).toContain('trial → trial');
  });

  // Un abbonamento canceled o incomplete_expired è sparito (05 §Test); incomplete_expired dalla correzione 3 della
  // quinta revisione, che lo prova.
  it.each([
    ['canceled', 'rc-cancel'],
    ['incomplete_expired', 'rc-expired'],
  ] as const)(
    'BIL-011: un cliente cancellato (deleted: true, come quelli dei test clock dopo 30 giorni) con l’abbonamento %s conta come sparito',
    async (status, label) => {
      const s = await shopWithCustomer(label);
      const fake = resetStripe(
        () => ({ id: s.customerId, object: 'customer', deleted: true }),
        () => ({ id: s.subscriptionId, object: 'subscription', status, customer: s.customerId }),
      );
      expect((await run(RESET, fake.command, [s.shop.id], { STRIPE_SECRET_KEY: TEST_KEY })).code).toBe(0);
      expect((await subscriptionRowOf(owner(), s.shop.id))?.stripe_customer_id).toBeNull();
    },
  );

  it('BIL-011: senza abbonamento nella riga basta il cliente sparito', async () => {
    const s = await shopWithCustomer('rc-nosub', { subscription: false });
    const fake = resetStripe(missing(s.customerId), missing('nessuno'));
    expect((await run(RESET, fake.command, [s.shop.id], { STRIPE_SECRET_KEY: TEST_KEY })).code).toBe(0);
    expect(fake.calls).toEqual([`customers.retrieve:${s.customerId}`]);
    expect((await subscriptionRowOf(owner(), s.shop.id))?.stripe_customer_id).toBeNull();
  });

  it.each([
    ['il cliente esiste', () => ({ id: 'x', object: 'customer' }), () => ({ status: 'active' })],
    ['il cliente è sparito ma l’abbonamento è attivo', 'missing', () => ({ status: 'active' })],
  ] as const)(
    'BIL-011: se %s il comando non tocca nulla, lo dice ed esce con 3',
    async (_label, customer, subscription) => {
      const s = await shopWithCustomer('rc-resta');
      const fake = resetStripe(customer === 'missing' ? missing(s.customerId) : customer, subscription);
      const result = await run(RESET, fake.command, [s.shop.id], { STRIPE_SECRET_KEY: TEST_KEY });
      expect(result.code).toBe(3);
      expect(result.out + result.err).not.toBe('');
      expect(await subscriptionRowOf(owner(), s.shop.id)).toMatchObject({
        stripe_customer_id: s.customerId,
        stripe_subscription_id: s.subscriptionId,
      });
      expect(await platformRows(s.shop.id, 'billing_customer_reset')).toEqual([]);
    },
  );

  it('BIL-011: un errore di Stripe diverso da resource_missing non azzera nulla ed esce con 1', async () => {
    const s = await shopWithCustomer('rc-errore');
    const fake = resetStripe(() => {
      throw stripeError('api_connection_error');
    }, missing(s.subscriptionId!));
    expect((await run(RESET, fake.command, [s.shop.id], { STRIPE_SECRET_KEY: TEST_KEY })).code).toBe(1);
    expect((await subscriptionRowOf(owner(), s.shop.id))?.stripe_customer_id).toBe(s.customerId);
  });

  it('BIL-011: un negozio che non esiste: il comando dice «il negozio non esiste», esce con 3 e non chiama Stripe (correzione 6 della terza revisione)', async () => {
    const fake = resetStripe(missing('x'), missing('y'));
    const result = await run(RESET, fake.command, [randomUUID()], { STRIPE_SECRET_KEY: TEST_KEY });
    expect(result.code).toBe(3);
    expect(result.out + result.err).toContain('il negozio non esiste');
    expect(fake.calls).toEqual([]);
  });

  it('BIL-011: un negozio senza cliente Stripe non ha nulla da azzerare: esce con 3 senza chiamare Stripe', async () => {
    const shop = await newShop('rc-vuoto');
    const fake = resetStripe(missing('x'), missing('y'));
    expect((await run(RESET, fake.command, [shop.id], { STRIPE_SECRET_KEY: TEST_KEY })).code).toBe(3);
    expect(fake.calls).toEqual([]);
  });

  it('BIL-011: con --live usa STRIPE_LIVE_SECRET_KEY, che deve essere sk_live_ senza CAMBIA', async () => {
    const s = await shopWithCustomer('rc-live');
    const fake = resetStripe(missing(s.customerId), missing(s.subscriptionId!));
    const result = await run(RESET, fake.command, [s.shop.id, '--live'], {
      STRIPE_SECRET_KEY: TEST_KEY,
      STRIPE_LIVE_SECRET_KEY: LIVE_KEY,
    });
    expect(result.code).toBe(0);
    expect(fake.keys).toEqual([LIVE_KEY]);
    for (const text of [result.out, result.err]) expect(text).not.toContain(LIVE_KEY);
  });

  it.each([
    ['senza --live e senza chiave', [], {}, 'STRIPE_SECRET_KEY'],
    ['senza --live con una chiave reale', [], { STRIPE_SECRET_KEY: LIVE_KEY }, 'STRIPE_SECRET_KEY'],
    ['con --live senza la chiave reale', ['--live'], { STRIPE_SECRET_KEY: TEST_KEY }, 'STRIPE_LIVE_SECRET_KEY'],
    ['con --live e una chiave di prova', ['--live'], { STRIPE_LIVE_SECRET_KEY: TEST_KEY }, 'STRIPE_LIVE_SECRET_KEY'],
    ['con --live e CAMBIA', ['--live'], { STRIPE_LIVE_SECRET_KEY: 'sk_live_CAMBIA' }, 'STRIPE_LIVE_SECRET_KEY'],
  ] as const)(
    'BIL-011: %s il comando esce con 2, nomina la variabile della chiave o dell’interruttore e non chiama Stripe',
    async (_label, flags, extra, variable) => {
      const s = await shopWithCustomer('rc-chiave');
      const fake = resetStripe(missing(s.customerId), missing(s.subscriptionId!));
      const result = await run(RESET, fake.command, [s.shop.id, ...flags], extra);
      expect(result.code).toBe(2);
      expect(result.err).toContain(variable);
      expect(fake.calls).toEqual([]);
    },
  );

  it.each([
    ['senza negozio', []],
    ['con un id non valido', ['non-un-uuid']],
    ['con un’opzione sconosciuta', ['00000000-0000-0000-0000-000000000000', '--tutto']],
  ] as const)('BIL-011: %s il comando esce con 2', async (_label, args) => {
    const fake = resetStripe(missing('x'), missing('y'));
    expect((await run(RESET, fake.command, args, { STRIPE_SECRET_KEY: TEST_KEY })).code).toBe(2);
    expect(fake.calls).toEqual([]);
  });
});

// In produzione la chiave senza --live è sempre una sk_test_ (01): un cliente reale, letto con quella chiave, risponde
// resource_missing. Con APP_ENV=prod e senza --live resource_missing non vale mai come sparito, nemmeno per un negozio
// is_test, che dopo il passaggio alle chiavi reali può avere un abbonamento vero (BIL-T09, 01); deleted: true vale
// sempre (05 §Test, correzione 3 della seconda revisione di BIL-T07, ristretta dalla correzione 2 della terza). In
// produzione parseCliEnv richiede anche APP_VERSION.
describe('billing:reset-customer in produzione (05 §Test; correzione 3 della seconda revisione e 2 della terza)', () => {
  const PROD = { APP_ENV: 'prod', APP_VERSION: 'v9.9.9' } as const;

  it('BIL-011: senza --live un negozio non di prova con il cliente resource_missing non si tocca: esce con 3, suggerisce --live e non legge l’abbonamento', async () => {
    const s = await shopWithCustomer('rcp-vero', { isTest: false });
    const fake = resetStripe(missing(s.customerId), missing(s.subscriptionId!));
    const result = await run(RESET, fake.command, [s.shop.id], { ...PROD, STRIPE_SECRET_KEY: TEST_KEY });
    expect(result.code).toBe(3);
    expect(result.out + result.err).toContain('--live');
    expect(fake.calls).toEqual([`customers.retrieve:${s.customerId}`]);
    expect(await subscriptionRowOf(owner(), s.shop.id)).toMatchObject({
      stripe_customer_id: s.customerId,
      stripe_subscription_id: s.subscriptionId,
    });
    expect(await platformRows(s.shop.id, 'billing_customer_reset')).toEqual([]);
  });

  it('BIL-011: senza --live anche un negozio is_test con il cliente resource_missing non si tocca: esce con 3, suggerisce --live e non legge l’abbonamento (correzione 2 della terza revisione)', async () => {
    const s = await shopWithCustomer('rcp-prova', { isTest: true });
    const fake = resetStripe(missing(s.customerId), missing(s.subscriptionId!));
    const result = await run(RESET, fake.command, [s.shop.id], { ...PROD, STRIPE_SECRET_KEY: TEST_KEY });
    expect(result.code).toBe(3);
    expect(result.out + result.err).toContain('--live');
    // Il messaggio non parla di negozi di prova: la regola vale per ogni negozio (verifica del piano della terza revisione).
    expect(result.out + result.err).not.toContain('non è di prova');
    expect(fake.calls).toEqual([`customers.retrieve:${s.customerId}`]);
    expect(await subscriptionRowOf(owner(), s.shop.id)).toMatchObject({
      stripe_customer_id: s.customerId,
      stripe_subscription_id: s.subscriptionId,
    });
    expect(await platformRows(s.shop.id, 'billing_customer_reset')).toEqual([]);
  });

  it('BIL-011: senza --live un negozio non di prova con il cliente cancellato (deleted: true) e l’abbonamento annullato si azzera', async () => {
    const s = await shopWithCustomer('rcp-cancel', { isTest: false });
    const fake = resetStripe(
      () => ({ id: s.customerId, object: 'customer', deleted: true }),
      () => ({ id: s.subscriptionId, object: 'subscription', status: 'canceled', customer: s.customerId }),
    );
    const result = await run(RESET, fake.command, [s.shop.id], { ...PROD, STRIPE_SECRET_KEY: TEST_KEY });
    expect(result.code).toBe(0);
    expect((await subscriptionRowOf(owner(), s.shop.id))?.stripe_customer_id).toBeNull();
  });

  it('BIL-011: con --live un negozio non di prova con il cliente resource_missing (un cliente di test del collaudo) si azzera', async () => {
    const s = await shopWithCustomer('rcp-live', { isTest: false });
    const fake = resetStripe(missing(s.customerId), missing(s.subscriptionId!));
    const result = await run(RESET, fake.command, [s.shop.id, '--live'], {
      ...PROD,
      STRIPE_SECRET_KEY: TEST_KEY,
      STRIPE_LIVE_SECRET_KEY: LIVE_KEY,
    });
    expect(result.code).toBe(0);
    expect(fake.keys).toEqual([LIVE_KEY]);
    expect((await subscriptionRowOf(owner(), s.shop.id))?.stripe_customer_id).toBeNull();
  });
});

// Fuori da produzione la regola resta quella di prima: resource_missing conta come sparito anche per un negozio non
// is_test, perché lì le chiavi sono sempre di test e non c'è una chiave sk_live_ per --live (05 §Test; correzione 8
// della terza revisione: prima nessun test lo provava, tutti i negozi fuori da produzione erano is_test).
describe('billing:reset-customer fuori da produzione (05 §Test; correzione 8 della terza revisione)', () => {
  it.each(['dev', 'test'] as const)(
    'BIL-011: con APP_ENV=%s e senza --live un negozio non di prova con cliente e abbonamento resource_missing si azzera',
    async (appEnv) => {
      const s = await shopWithCustomer(`rcn-${appEnv}`, { isTest: false });
      const fake = resetStripe(missing(s.customerId), missing(s.subscriptionId!));
      const result = await run(RESET, fake.command, [s.shop.id], { APP_ENV: appEnv, STRIPE_SECRET_KEY: TEST_KEY });
      expect(result.code).toBe(0);
      expect((await subscriptionRowOf(owner(), s.shop.id))?.stripe_customer_id).toBeNull();
      expect(await platformRows(s.shop.id, 'billing_customer_reset')).toHaveLength(1);
    },
  );
});

/** Porta il negozio nello stato dato, con le date della tolleranza come le lascerebbe la sincronizzazione. */
async function setBillingState(shopId: string, status: 'active' | 'payment_failed' | 'suspended' | 'closed') {
  await owner().query(
    `UPDATE public.shops
        SET status = $2,
            status_changed_at = now() - interval '1 day',
            grace_started_at = CASE WHEN $2 IN ('payment_failed', 'suspended') THEN now() - interval '20 days' END,
            suspended_at = CASE WHEN $2 = 'suspended' THEN now() - interval '13 days' END,
            failure_reminder_sent_at = CASE WHEN $2 IN ('payment_failed', 'suspended')
                                            THEN now() - interval '15 days' END,
            closed_at = CASE WHEN $2 = 'closed' THEN now() - interval '1 day' END
      WHERE id = $1::uuid`,
    [shopId, status],
  );
}

/** I campi dell'abbonamento come li lascerebbe la sincronizzazione di un abbonamento unpaid. */
async function setSubscriptionDetails(shopId: string) {
  await owner().query(
    `UPDATE public.subscriptions
        SET stripe_status = 'unpaid', plan_code = 'bottega', current_period_end = now() + interval '10 days',
            cancel_at_period_end = true, last_paid_at = now() - interval '50 days',
            last_payment_failed_at = now() - interval '20 days', latest_payment_processing = true
      WHERE shop_id = $1::uuid`,
    [shopId],
  );
}

/**
 * Una riga di shop_modules scritta dal proprietario: le righe plan e purchase con una voce di Stripe
 * (shop_modules_stripe_item_check); `endsIn` è un intervallo da adesso (negativo nel passato) o null senza fine. Le prove
 * finiscono oltre 3 giorni, perché trials_ending, chiamata da altri file, prenota quelle più vicine.
 */
async function moduleRow(
  shopId: string,
  moduleCode: string,
  source: 'plan' | 'purchase' | 'trial' | 'gift',
  endsIn: string | null,
) {
  await owner().query(
    `INSERT INTO public.shop_modules
       (shop_id, module_code, source, stripe_subscription_item_id, starts_at, ends_at, created_by)
     VALUES ($1::uuid, $2, $3, CASE WHEN $3 IN ('plan', 'purchase') THEN 'si_reset_' || $2 END,
             now() - interval '30 days', CASE WHEN $4::text IS NULL THEN NULL ELSE now() + $4::interval END,
             'test:bil-t07')`,
    [shopId, moduleCode, source, endsIn],
  );
}

/** Le righe di shop_modules del negozio come `<codice>/<origine>`, aperte o no, con la fine. */
async function moduleRows(shopId: string) {
  const result = await owner().query<{ key: string; open: boolean; ends_at: Date | null }>(
    `SELECT module_code || '/' || source AS key, (ends_at IS NULL OR ends_at > now()) AS open, ends_at
       FROM public.shop_modules WHERE shop_id = $1::uuid ORDER BY 1`,
    [shopId],
  );
  return result.rows;
}

async function shopStateOf(shopId: string) {
  const result = await owner().query<{
    status: string;
    status_changed_at: Date;
    grace_started_at: Date | null;
    suspended_at: Date | null;
    failure_reminder_sent_at: Date | null;
    closed_at: Date | null;
  }>(
    `SELECT status, status_changed_at, grace_started_at, suspended_at, failure_reminder_sent_at, closed_at
       FROM public.shops WHERE id = $1::uuid`,
    [shopId],
  );
  return result.rows[0]!;
}

async function subscriptionDetailsOf(shopId: string) {
  const result = await owner().query(
    `SELECT stripe_customer_id, stripe_subscription_id, open_checkout_session_id, stripe_status, plan_code,
            current_period_end, cancel_at_period_end, last_paid_at, last_payment_failed_at, latest_payment_processing
       FROM public.subscriptions WHERE shop_id = $1::uuid`,
    [shopId],
  );
  return result.rows[0];
}

/** Stripe dà per spariti cliente e abbonamento: cliente cancellato e abbonamento annullato. */
function goneStripe(s: { customerId: string; subscriptionId: string | null }) {
  return resetStripe(
    () => ({ id: s.customerId, object: 'customer', deleted: true }),
    () => ({ id: s.subscriptionId, object: 'subscription', status: 'canceled', customer: s.customerId }),
  );
}

// Dopo l'azzeramento nessun lavoro ricalcolerebbe il negozio (senza cliente billing.sync non parte, billing.sweep salta
// le righe senza cliente, shops_close_inactive_trials guarda solo i trial): il comando lo riporta, nella stessa
// transazione, allo stato di un negozio senza abbonamento, come la sincronizzazione (riga 1 di computeBillingState;
// 05 §Test, correzione 3 della terza revisione di BIL-T07).
describe('billing:reset-customer e lo stato del negozio (05 §Test; correzione 3 della terza revisione)', () => {
  it('BIL-011 BIL-012: azzerato un negozio suspended, torna trial come un negozio senza abbonamento: tolleranza, sospensione e secondo avviso azzerati, abbonamento e date di pagamento vuoti, righe plan e purchase aperte chiuse, le altre intatte', async () => {
    const s = await shopWithCustomer('rcs-sosp');
    await setBillingState(s.shop.id, 'suspended');
    await setSubscriptionDetails(s.shop.id);
    await moduleRow(s.shop.id, 'cassa', 'plan', null);
    await moduleRow(s.shop.id, 'sospesi', 'plan', '-5 days');
    await moduleRow(s.shop.id, 'whatsapp', 'purchase', null);
    await moduleRow(s.shop.id, 'report', 'trial', '10 days');
    await moduleRow(s.shop.id, 'magazzino', 'gift', null);
    const before = await shopStateOf(s.shop.id);
    const modulesBefore = await moduleRows(s.shop.id);

    const result = await run(RESET, goneStripe(s).command, [s.shop.id], { STRIPE_SECRET_KEY: TEST_KEY });

    expect(result.code).toBe(0);
    expect(result.out).toContain('suspended → trial');
    const after = await shopStateOf(s.shop.id);
    expect(after).toMatchObject({
      status: 'trial',
      grace_started_at: null,
      suspended_at: null,
      failure_reminder_sent_at: null,
      closed_at: null,
    });
    expect(after.status_changed_at.getTime()).toBeGreaterThan(before.status_changed_at.getTime());
    expect(await subscriptionDetailsOf(s.shop.id)).toEqual({
      stripe_customer_id: null,
      stripe_subscription_id: null,
      open_checkout_session_id: null,
      stripe_status: null,
      plan_code: null,
      current_period_end: null,
      cancel_at_period_end: false,
      last_paid_at: null,
      last_payment_failed_at: null,
      latest_payment_processing: false,
    });
    const modulesAfter = await moduleRows(s.shop.id);
    expect(modulesAfter.map((row) => [row.key, row.open])).toEqual([
      ['cassa/plan', false],
      ['magazzino/gift', true],
      ['report/trial', true],
      ['sospesi/plan', false],
      ['whatsapp/purchase', false],
    ]);
    for (const key of ['magazzino/gift', 'report/trial', 'sospesi/plan']) {
      expect(modulesAfter.find((row) => row.key === key)?.ends_at, key).toEqual(
        modulesBefore.find((row) => row.key === key)?.ends_at,
      );
    }
    expect(await platformRows(s.shop.id, 'billing_customer_reset')).toEqual([
      {
        actor_type: 'system',
        object_type: 'shop',
        before: { customerId: s.customerId, subscriptionId: s.subscriptionId, status: 'suspended' },
        after: { status: 'trial' },
      },
    ]);
  });

  it('BIL-011: azzerato un negozio active, torna trial e le sue righe plan si chiudono', async () => {
    const s = await shopWithCustomer('rcs-attivo');
    await setBillingState(s.shop.id, 'active');
    await moduleRow(s.shop.id, 'cassa', 'plan', null);

    const result = await run(RESET, goneStripe(s).command, [s.shop.id], { STRIPE_SECRET_KEY: TEST_KEY });

    expect(result.code).toBe(0);
    expect(result.out).toContain('active → trial');
    expect((await shopStateOf(s.shop.id)).status).toBe('trial');
    expect((await moduleRows(s.shop.id)).map((row) => [row.key, row.open])).toEqual([['cassa/plan', false]]);
  });

  it('BIL-011: azzerato un negozio closed, resta closed con la sua data di chiusura, e le sue righe plan si chiudono', async () => {
    const s = await shopWithCustomer('rcs-chiuso');
    await setBillingState(s.shop.id, 'closed');
    await moduleRow(s.shop.id, 'cassa', 'plan', null);
    const before = await shopStateOf(s.shop.id);

    const result = await run(RESET, goneStripe(s).command, [s.shop.id], { STRIPE_SECRET_KEY: TEST_KEY });

    expect(result.code).toBe(0);
    expect(result.out).toContain('closed → closed');
    const after = await shopStateOf(s.shop.id);
    expect(after.status).toBe('closed');
    expect(after.closed_at).toEqual(before.closed_at);
    expect(after.status_changed_at).toEqual(before.status_changed_at);
    expect((await moduleRows(s.shop.id)).map((row) => [row.key, row.open])).toEqual([['cassa/plan', false]]);
    expect((await platformRows(s.shop.id, 'billing_customer_reset'))[0]).toMatchObject({
      before: { status: 'closed' },
      after: { status: 'closed' },
    });
  });
});

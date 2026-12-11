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
//   il negozio, after { customerId, testClockId }); stampa gli id ed esce con 0. Uso sbagliato: 2.
// - billing:reset-customer <shopId> [--live]: senza --live la chiave è STRIPE_SECRET_KEY (sk_test_ senza CAMBIA), con
//   --live STRIPE_LIVE_SECRET_KEY (sk_live_ senza CAMBIA), altrimenti 2; azzera stripe_customer_id,
//   stripe_subscription_id e open_checkout_session_id solo se il cliente è sparito (resource_missing o deleted: true) e
//   l'abbonamento è sparito (resource_missing, annullato, o assente nella riga); altrimenti non tocca nulla, lo dice ed
//   esce con 3 (anche senza cliente da azzerare); se azzera scrive la riga di piattaforma billing_customer_reset
//   (before { customerId, subscriptionId }) ed esce con 0.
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

/**
 * Lo Stripe finto di billing:test-clock-customer: registra chiavi e chiamate; con `customerFails` la creazione del
 * cliente risponde con un errore di Stripe (correzione 2 della revisione di BIL-T07).
 */
function clockStripe(options: { customerFails?: boolean } = {}) {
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
            return { id, deleted: true };
          },
        },
      },
      customers: {
        create: async (params: unknown) => {
          calls.push({ method: 'customers.create', args: [params] });
          if (options.customerFails === true) throw stripeError('api_connection_error');
          return { id: `cus_finto_bilt07_${randomUUID().slice(0, 8)}`, object: 'customer' };
        },
      },
    };
  };
  return { keys, calls, command: createBillingTestClockCustomerCommand({ stripe: factory as never }) };
}

const CLOCK = 'billing:test-clock-customer';
const RESET = 'billing:reset-customer';
const CLOCK_ENV: TestEnv = { STRIPE_TEST_CLOCK_SETUP: 'true', STRIPE_SECRET_KEY: TEST_KEY };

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
  });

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

async function shopWithCustomer(label: string, options: { subscription?: boolean } = {}) {
  const shop = await newShop(label);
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
        before: { customerId: s.customerId, subscriptionId: s.subscriptionId },
        after: null,
      },
    ]);
  });

  it('BIL-011: un cliente cancellato (deleted: true, come quelli dei test clock dopo 30 giorni) con l’abbonamento annullato conta come sparito', async () => {
    const s = await shopWithCustomer('rc-cancel');
    const fake = resetStripe(
      () => ({ id: s.customerId, object: 'customer', deleted: true }),
      () => ({ id: s.subscriptionId, object: 'subscription', status: 'canceled', customer: s.customerId }),
    );
    expect((await run(RESET, fake.command, [s.shop.id], { STRIPE_SECRET_KEY: TEST_KEY })).code).toBe(0);
    expect((await subscriptionRowOf(owner(), s.shop.id))?.stripe_customer_id).toBeNull();
  });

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

import { randomBytes } from 'node:crypto';
import type Stripe from 'stripe';
import { afterAll, expect, it } from 'vitest';
import { command as resetCommand } from '@/cli/commands/billing-reset-customer';
import { command as clockCommand } from '@/cli/commands/billing-test-clock-customer';
import { type CliCommand, type CliIo, runCli } from '@/cli/run';
import { createStripeClient } from '@/server/billing/stripe-client';
import { validCliEnv } from '../../fixtures/env';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import { insertSubscriptionRow, subscriptionRowOf } from '../../fixtures/shop-billing';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';
import { describeStripe } from '../../fixtures/stripe';

// I comandi billing:test-clock-customer e billing:reset-customer contro la sandbox Stripe della postazione (05 §Test;
// riga di BIL-T07: «billing:reset-customer non tocca un negozio il cui cliente esiste su Stripe»; test Stripe con
// describeStripe, 01 §CI/CD; note del piano di BIL-T07). I comandi sono quelli veri (export `command`), con il client
// Stripe vero e la chiave sk_test_ di .env.test, eseguiti con runCli e l'ambiente del CLI (proprietario del database dei
// test). Alla fine si cancellano gli orologi (con i loro clienti), gli altri clienti, i negozi e le righe di
// piattaforma dei comandi.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const shops: TestShop[] = [];
const clocks: string[] = [];
const customers: string[] = [];

function stripe(): Stripe {
  return createStripeClient(process.env.STRIPE_SECRET_KEY ?? '');
}

afterAll(async () => {
  for (const id of clocks)
    await stripe()
      .testHelpers.testClocks.del(id)
      .catch(() => undefined);
  for (const id of customers)
    await stripe()
      .customers.del(id)
      .catch(() => undefined);
  const ids = shops.map((shop) => shop.id);
  await owner().query('DELETE FROM public.audit_log WHERE shop_id IS NULL AND object_id = ANY($1::text[])', [ids]);
  await deleteTestShops(owner(), ids);
  await closeRolePools();
});

async function testShop(label: string): Promise<TestShop> {
  const shop = await createTestShop(owner(), label);
  shops.push(shop);
  await owner().query('UPDATE public.shops SET is_test = true WHERE id = $1::uuid', [shop.id]);
  return shop;
}

async function run(name: string, command: CliCommand, args: readonly string[], extra: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const env = {
    ...validCliEnv(),
    DATABASE_OWNER_URL: testDatabaseUrl('owner'),
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY ?? '',
    ...extra,
  };
  const code = await runCli([name, ...args], env, { [name]: command }, io);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describeStripe('comandi Stripe del CLI contro la sandbox (05 §Test)', () => {
  it('BIL-011: billing:test-clock-customer crea su Stripe un cliente legato a un test clock, con metadata.shop_id, e lo salva sul negozio di prova', async () => {
    const shop = await testShop('cs-clock');
    const result = await run('billing:test-clock-customer', clockCommand, [shop.id], {
      STRIPE_TEST_CLOCK_SETUP: 'true',
    });
    expect(result.code).toBe(0);

    const customerId = (await subscriptionRowOf(owner(), shop.id))?.stripe_customer_id;
    expect(customerId).toMatch(/^cus_/);
    const customer = (await stripe().customers.retrieve(customerId!)) as Stripe.Customer;
    const clockId = typeof customer.test_clock === 'string' ? customer.test_clock : customer.test_clock?.id;
    expect(clockId).toMatch(/^clock_/);
    clocks.push(clockId!);
    expect(customer.metadata.shop_id).toBe(shop.id);
    expect(result.out).toContain(clockId!);
  });

  it('BIL-011: billing:reset-customer non tocca un negozio il cui cliente esiste su Stripe; cancellato il cliente, lo azzera', async () => {
    const shop = await testShop('cs-reset');
    const customer = await stripe().customers.create({ metadata: { shop_id: shop.id, test: `bilt07-${RUN}` } });
    customers.push(customer.id);
    await insertSubscriptionRow(owner(), shop.id, { customerId: customer.id });

    const kept = await run('billing:reset-customer', resetCommand, [shop.id], {});
    expect(kept.code).toBe(3);
    expect((await subscriptionRowOf(owner(), shop.id))?.stripe_customer_id).toBe(customer.id);

    await stripe().customers.del(customer.id);
    const reset = await run('billing:reset-customer', resetCommand, [shop.id], {});
    expect(reset.code).toBe(0);
    expect((await subscriptionRowOf(owner(), shop.id))?.stripe_customer_id).toBeNull();
  });
});

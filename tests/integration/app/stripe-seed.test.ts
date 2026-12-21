import type Stripe from 'stripe';
import { beforeAll, expect, it } from 'vitest';
import { seedStripe } from '@/server/billing/seed';
import { createStripeClient } from '@/server/billing/stripe-client';
import { describeStripe } from '../../fixtures/stripe';

// BIL-001 e BIL-003 (05, riga 9 e la sua accettazione, corrette dal piano di BIL-T01; note del piano): seedStripe
// contro la sandbox Stripe della postazione (sviluppo-yoo su yoo, sviluppo-joo su joo), con la chiave sk_test_ di
// .env.test; con il segnaposto, in CI, il gruppo si salta (describeStripe, 01 §CI/CD). Il listino è di prova, con
// codici dedicati e mai quelli veri: i suoi prodotti restano nella sandbox, con id fissi riusati a ogni esecuzione, e
// ogni esecuzione aggiunge al più due prezzi archiviati. La configurazione del portale è quella unica della sandbox,
// la stessa che crea lo stripe:seed del listino vero.

const PLAN = 'test_bil001_piano';
const MODULE = 'test_bil001_modulo';
const AMOUNT_A = 1000;
const AMOUNT_B = 1100;
const MODULE_AMOUNT = 500;
const TIMEOUT = 120_000;

function testListino(planCents: number) {
  return {
    plans: [{ code: PLAN, name: 'Prova BIL-001 (piano)', monthlyCents: planCents, modules: ['cassa'] }],
    purchasableModules: [{ code: MODULE, name: 'Prova BIL-001 (modulo)', monthlyCents: MODULE_AMOUNT }],
  };
}

describeStripe('seedStripe contro la sandbox Stripe della postazione', () => {
  let stripe: Stripe;

  beforeAll(() => {
    stripe = createStripeClient(process.env.STRIPE_SECRET_KEY ?? '');
  });

  async function allPrices(product: string): Promise<Stripe.Price[]> {
    const prices: Stripe.Price[] = [];
    for await (const price of stripe.prices.list({ product, limit: 100 })) prices.push(price);
    return prices;
  }

  async function seedPortalConfigurations(): Promise<Stripe.BillingPortal.Configuration[]> {
    const found: Stripe.BillingPortal.Configuration[] = [];
    for await (const configuration of stripe.billingPortal.configurations.list({ limit: 100 })) {
      if (configuration.metadata?.seed === 'portal') found.push(configuration);
    }
    return found;
  }

  it(
    'BIL-001: due esecuzioni consecutive non creano prodotti né prezzi nuovi',
    async () => {
      await seedStripe(stripe, testListino(AMOUNT_A));
      const planBefore = await allPrices(`prod_${PLAN}`);
      const moduleBefore = await allPrices(`prod_${MODULE}`);

      const summary = await seedStripe(stripe, testListino(AMOUNT_A));

      expect(summary.products.created).toEqual([]);
      expect(summary.prices.created).toEqual([]);
      expect(summary.prices.archived).toEqual([]);
      expect(await allPrices(`prod_${PLAN}`)).toHaveLength(planBefore.length);
      expect(await allPrices(`prod_${MODULE}`)).toHaveLength(moduleBefore.length);
      expect(await stripe.products.retrieve(`prod_${PLAN}`)).toMatchObject({
        active: true,
        name: 'Prova BIL-001 (piano)',
      });
    },
    TIMEOUT,
  );

  it(
    'BIL-001: un importo cambiato crea un prezzo nuovo con la lookup_key sullo stesso prodotto e archivia il vecchio',
    async () => {
      const key = `plan_${PLAN}_monthly`;
      await seedStripe(stripe, testListino(AMOUNT_A));
      const before = await stripe.prices.list({ lookup_keys: [key], active: true });
      expect(before.data).toHaveLength(1);
      const old = before.data[0];
      if (!old) throw new Error('prezzo di partenza mancante');
      expect(old.unit_amount).toBe(AMOUNT_A);

      await seedStripe(stripe, testListino(AMOUNT_B));

      const current = await stripe.prices.list({ lookup_keys: [key], active: true });
      expect(current.data).toHaveLength(1);
      expect(current.data[0]).toMatchObject({
        product: `prod_${PLAN}`,
        currency: 'eur',
        unit_amount: AMOUNT_B,
        lookup_key: key,
        active: true,
        metadata: { code: PLAN },
      });
      expect(current.data[0]?.recurring?.interval).toBe('month');
      expect(await stripe.prices.retrieve(old.id)).toMatchObject({
        product: `prod_${PLAN}`,
        lookup_key: null,
        active: false,
      });
    },
    TIMEOUT,
  );

  it(
    'BIL-001 e BIL-003: il portale ha solo metodo di pagamento, fatture e annullamento a fine periodo, ed è una sola configurazione con lo stesso id',
    async () => {
      const first = await seedStripe(stripe, testListino(AMOUNT_A));
      const second = await seedStripe(stripe, testListino(AMOUNT_A));

      expect(second.portal.id).toBe(first.portal.id);
      expect((await seedPortalConfigurations()).map((c) => c.id)).toEqual([first.portal.id]);

      const configuration = await stripe.billingPortal.configurations.retrieve(first.portal.id);
      expect(configuration.active).toBe(true);
      expect(configuration.features.payment_method_update.enabled).toBe(true);
      expect(configuration.features.invoice_history.enabled).toBe(true);
      expect(configuration.features.subscription_cancel).toMatchObject({
        enabled: true,
        mode: 'at_period_end',
        proration_behavior: 'none',
      });
      expect(configuration.features.subscription_update.enabled).toBe(false);
      expect(configuration.features.subscription_pause.enabled).toBe(false);
      expect(configuration.features.customer_update.enabled).toBe(false);
    },
    TIMEOUT,
  );
});

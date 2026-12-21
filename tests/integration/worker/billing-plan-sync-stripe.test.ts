import { randomBytes } from 'node:crypto';
import type Stripe from 'stripe';
import { afterAll, expect, it } from 'vitest';
import { stripeLookupKey, stripeProductId } from '@/config/plans';
import { createStripeClient } from '@/server/billing/stripe-client';
import { runBillingSync } from '@/server/billing/sync';
import { closeDb } from '@/server/db/client';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { billingStateOf, insertSubscriptionRow, openPaidModules } from '../../fixtures/shop-billing';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';
import { describeStripe } from '../../fixtures/stripe';

// La sincronizzazione dopo un cambio di piano, contro la sandbox Stripe della postazione (05 BIL-003, accettazione:
// «dopo la sincronizzazione i moduli plan sono quelli del nuovo piano, il modulo purchase resta attivo,
// subscriptions.plan_code è aggiornato»; note del piano di BIL-T06). L'endpoint che cambia il piano (app_user) lo prova
// tests/integration/app/billing-checkout-stripe.test.ts; qui, con il ruolo app_worker di billing_apply_state e
// billing_sync_modules, si fa su Stripe lo stesso cambio dell'endpoint (subscriptionItems.update della voce di piano,
// trovata dal prodotto, al prezzo corrente del nuovo piano, con create_prorations) e poi la sincronizzazione forzata,
// come il lavoro billing.sync { force: true } che l'endpoint accoda. Prima del cambio una sincronizzazione porta il
// negozio su bottega con il modulo acquistato whatsapp. Prezzi correnti di `stripe:seed` (prerequisito). Alla fine
// l'abbonamento si annulla e il cliente si cancella. Il file non ha codice nuovo da aspettare: in fase test passa se la
// sincronizzazione di BIL-T05 tratta già il cambio, ed è la prova dell'accettazione lato sincronizzazione.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const ADMIN = 'avvisi-bilt06-stripe@example.com';
const shops: TestShop[] = [];
const customers: string[] = [];

function stripe(): Stripe {
  return createStripeClient(process.env.STRIPE_SECRET_KEY ?? '');
}

afterAll(async () => {
  for (const id of customers) {
    for await (const sub of stripe().subscriptions.list({ customer: id, status: 'all', limit: 100 })) {
      if (sub.status !== 'canceled' && sub.status !== 'incomplete_expired') await stripe().subscriptions.cancel(sub.id);
    }
    await stripe().customers.del(id);
  }
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await closeRolePools();
  await closeDb();
});

async function currentPrice(kind: 'plan' | 'module', code: string): Promise<Stripe.Price> {
  const key = stripeLookupKey(kind, code);
  const price = (await stripe().prices.list({ lookup_keys: [key], active: true })).data[0];
  if (price === undefined) {
    throw new Error(`Nella sandbox manca il prezzo ${key}: lancia prima bash .claude/hooks/gabbia.sh cli stripe:seed.`);
  }
  return price;
}

const sync = (customerId: string) =>
  runBillingSync(
    { stripe: stripe(), boss: { send: async () => 'job' }, adminAlertEmail: ADMIN },
    { customerId, force: true },
  );

describeStripe('billing.sync dopo un cambio di piano contro la sandbox Stripe (BIL-003)', () => {
  it('BIL-003: da bottega con whatsapp a professionale: dopo la sincronizzazione i moduli plan sono quelli di professionale, whatsapp purchase resta e plan_code è professionale', async () => {
    const bottega = await currentPrice('plan', 'bottega');
    const professionale = await currentPrice('plan', 'professionale');
    const whatsapp = await currentPrice('module', 'whatsapp');

    const shop = await createTestShop(owner(), 'ps-piano');
    shops.push(shop);
    const customer = await stripe().customers.create({ metadata: { shop_id: shop.id, test: `bilt06-${RUN}` } });
    customers.push(customer.id);
    const card = await stripe().paymentMethods.attach('pm_card_visa', { customer: customer.id });
    const subscription = await stripe().subscriptions.create({
      customer: customer.id,
      default_payment_method: card.id,
      items: [{ price: bottega.id }, { price: whatsapp.id }],
    });
    await insertSubscriptionRow(owner(), shop.id, { customerId: customer.id });

    await sync(customer.id);
    expect(await billingStateOf(owner(), shop.id)).toMatchObject({ status: 'active', plan_code: 'bottega' });
    expect(await openPaidModules(owner(), shop.id)).toEqual(['cassa/plan', 'sospesi/plan', 'whatsapp/purchase']);

    const planItem = subscription.items.data.find((item) => item.price.product === stripeProductId('bottega'))!;
    await stripe().subscriptionItems.update(planItem.id, {
      price: professionale.id,
      proration_behavior: 'create_prorations',
    });
    await sync(customer.id);

    expect(await billingStateOf(owner(), shop.id)).toMatchObject({ status: 'active', plan_code: 'professionale' });
    expect(await openPaidModules(owner(), shop.id)).toEqual([
      'cassa/plan',
      'magazzino/plan',
      'report/plan',
      'sospesi/plan',
      'whatsapp/purchase',
    ]);
  });
});

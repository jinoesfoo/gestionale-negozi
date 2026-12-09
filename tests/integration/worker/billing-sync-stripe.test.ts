import { randomBytes } from 'node:crypto';
import type Stripe from 'stripe';
import { afterAll, expect, it } from 'vitest';
import { stripeLookupKey, stripeProductId } from '@/config/plans';
import { createStripeClient } from '@/server/billing/stripe-client';
import { runBillingSync } from '@/server/billing/sync';
import { closeDb } from '@/server/db/client';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';
import { describeStripe } from '../../fixtures/stripe';

// La sincronizzazione contro la sandbox Stripe della postazione (05 BIL-T05; BIL-009 e BIL-001 lato sincronizzazione;
// decisione 8 del piano; test Stripe con describeStripe, 01 §CI/CD: saltati con il segnaposto). Gli abbonamenti sono
// veri, sui prodotti e sui prezzi correnti creati da `stripe:seed` (prerequisito: lanciato nella sandbox della
// postazione; il test si ferma con un messaggio chiaro se un prezzo manca). Nessun webhook e nessuna Stripe CLI: il
// test esegue la sincronizzazione direttamente, con { force: true }. Il «prezzo vecchio senza lookup_key» lo crea il
// test sullo stesso prodotto (metadata.code del prodotto, metadata.test per ritrovarlo alle esecuzioni successive, senza
// chiave), lo usa e poi lo archivia: niente `stripe:seed` con importi cambiati, che sposterebbe i prezzi veri della
// sandbox, condivisa con i test dell'altra postazione. Alla fine gli abbonamenti si annullano e i clienti si cancellano.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const ADMIN = 'avvisi-bilt05-stripe@example.com';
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

const fakeBoss = () => ({ send: async () => 'job' });

/** Il prezzo corrente con la lookup_key; se manca, il messaggio dice di lanciare stripe:seed. */
async function currentPrice(kind: 'plan' | 'module', code: string): Promise<Stripe.Price> {
  const key = stripeLookupKey(kind, code);
  const list = await stripe().prices.list({ lookup_keys: [key], active: true });
  const price = list.data[0];
  if (price === undefined) {
    throw new Error(`Nella sandbox manca il prezzo ${key}: lancia prima bash .claude/hooks/gabbia.sh cli stripe:seed.`);
  }
  return price;
}

/** Un prezzo «vecchio» del prodotto, senza lookup_key, riattivato per l'uso (si archivia alla fine del test). */
async function oldPrice(code: string, cents: number): Promise<Stripe.Price> {
  const product = stripeProductId(code);
  for await (const price of stripe().prices.list({ product, active: false, limit: 100 })) {
    if (price.metadata.test === 'bilt05-old' && price.lookup_key === null) {
      return stripe().prices.update(price.id, { active: true });
    }
  }
  return stripe().prices.create({
    product,
    currency: 'eur',
    unit_amount: cents,
    recurring: { interval: 'month' },
    metadata: { code, test: 'bilt05-old' },
  });
}

/** Un negozio con il suo cliente Stripe (metadata.shop_id) e la riga di subscriptions; restituisce anche la carta. */
async function shopWithCustomer(tag: string): Promise<{ shop: TestShop; customer: string; paymentMethod: string }> {
  const shop = await createTestShop(owner(), `bs-${tag}`);
  shops.push(shop);
  const customer = await stripe().customers.create({ metadata: { shop_id: shop.id, test: `bilt05-${RUN}` } });
  customers.push(customer.id);
  const card = await stripe().paymentMethods.attach('pm_card_visa', { customer: customer.id });
  await owner().query('INSERT INTO public.subscriptions (shop_id, stripe_customer_id) VALUES ($1::uuid, $2)', [
    shop.id,
    customer.id,
  ]);
  return { shop, customer: customer.id, paymentMethod: card.id };
}

async function openModules(shopId: string): Promise<string[]> {
  const result = await owner().query<{ key: string }>(
    `SELECT module_code || '/' || source AS key FROM public.shop_modules
      WHERE shop_id = $1::uuid AND source IN ('plan', 'purchase') AND (ends_at IS NULL OR ends_at > now())
      ORDER BY 1`,
    [shopId],
  );
  return result.rows.map((row) => row.key);
}

async function shopStatus(shopId: string): Promise<{ status: string; plan_code: string | null }> {
  const result = await owner().query<{ status: string; plan_code: string | null }>(
    `SELECT s.status, sub.plan_code FROM public.shops s JOIN public.subscriptions sub ON sub.shop_id = s.id
      WHERE s.id = $1::uuid`,
    [shopId],
  );
  return result.rows[0]!;
}

const sync = (customerId: string) =>
  runBillingSync({ stripe: stripe(), boss: fakeBoss(), adminAlertEmail: ADMIN }, { customerId, force: true });

describeStripe('billing.sync contro la sandbox Stripe (BIL-009, BIL-001)', () => {
  it('BIL-009: i moduli plan e purchase corrispondono alle voci dell’abbonamento dopo ogni sincronizzazione: aggiungere una voce di modulo produce la riga, toglierla imposta ends_at', async () => {
    const bottega = await currentPrice('plan', 'bottega');
    const whatsapp = await currentPrice('module', 'whatsapp');
    const sito = await currentPrice('module', 'sito');
    const { shop, customer, paymentMethod } = await shopWithCustomer('bil009');
    const sub = await stripe().subscriptions.create({
      customer,
      default_payment_method: paymentMethod,
      items: [{ price: bottega.id }, { price: whatsapp.id }],
    });
    expect(sub.status).toBe('active');
    await sync(customer);
    expect(await shopStatus(shop.id)).toEqual({ status: 'active', plan_code: 'bottega' });
    expect(await openModules(shop.id)).toEqual(['cassa/plan', 'sospesi/plan', 'whatsapp/purchase']);

    await stripe().subscriptionItems.create({ subscription: sub.id, price: sito.id, proration_behavior: 'none' });
    await sync(customer);
    expect(await openModules(shop.id)).toEqual(['cassa/plan', 'sito/purchase', 'sospesi/plan', 'whatsapp/purchase']);

    const whatsappItem = (await stripe().subscriptions.retrieve(sub.id)).items.data.find(
      (item) => item.price.product === stripeProductId('whatsapp'),
    );
    await stripe().subscriptionItems.del(whatsappItem!.id, { proration_behavior: 'none' });
    await sync(customer);
    expect(await openModules(shop.id)).toEqual(['cassa/plan', 'sito/purchase', 'sospesi/plan']);
    const ended = await owner().query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.shop_modules
          WHERE shop_id = $1::uuid AND module_code = 'whatsapp' AND ends_at IS NOT NULL AND ends_at <= now()`,
      [shop.id],
    );
    expect(ended.rows[0]?.n).toBe(1);
  }, 120_000);

  it('BIL-001: un abbonamento con la voce di piano e una voce di modulo su prezzi vecchi senza lookup_key (archiviati dopo la creazione) si sincronizza: plan_code e moduli plan/purchase allineati dal prodotto', async () => {
    const oldPlan = await oldPrice('bottega', 4500);
    const oldModule = await oldPrice('sito', 1700);
    const { shop, customer, paymentMethod } = await shopWithCustomer('bil001');
    try {
      await stripe().subscriptions.create({
        customer,
        default_payment_method: paymentMethod,
        items: [{ price: oldPlan.id }, { price: oldModule.id }],
      });
    } finally {
      await stripe().prices.update(oldPlan.id, { active: false });
      await stripe().prices.update(oldModule.id, { active: false });
    }
    expect(oldPlan.lookup_key).toBeNull();
    await sync(customer);
    expect(await shopStatus(shop.id)).toEqual({ status: 'active', plan_code: 'bottega' });
    expect(await openModules(shop.id)).toEqual(['cassa/plan', 'sito/purchase', 'sospesi/plan']);
  }, 120_000);
});

import { randomBytes } from 'node:crypto';
import type Stripe from 'stripe';
import { afterAll, expect, it } from 'vitest';
import { stripeLookupKey } from '@/config/plans';
import { createStripeClient } from '@/server/billing/stripe-client';
import { runBillingSweep } from '@/server/billing/sweep';
import { runBillingSync } from '@/server/billing/sync';
import { shopsInBillingSweep } from '@/server/db/billing-sweep';
import { closeDb } from '@/server/db/client';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { addShopOwner, createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';
import { describeStripe } from '../../fixtures/stripe';

// Tolleranza, sospensione, ripresa e chiusura contro la sandbox Stripe della postazione (05 BIL-010, BIL-011, BIL-012,
// BIL-014; riga di BIL-T07: test clock di Stripe per il tempo di Stripe, e per la piattaforma grace_started_at e
// suspended_at retrodatati con il proprietario, 00 §5; test Stripe con describeStripe, 01 §CI/CD; note del piano di
// BIL-T07). Prerequisito: `stripe:seed` lanciato nella sandbox della postazione (prezzi correnti).
// Nessun webhook: le sincronizzazioni le fa il test, forzate, come quelle che billing.sweep accoda ogni ora; pg-boss è
// finta e raccoglie gli invii (email ai titolari e sincronizzazioni).
// (A) Un cliente legato a un test clock paga il primo mese con la carta di prova buona; poi la carta di default diventa
// quella che fallisce (pm_card_chargeCustomerFail) e l'orologio passa la fine del periodo: il rinnovo fallisce, e
// l'abbonamento è past_due con la fattura aperta (controllato nella fase test: l'orologio è pronto in circa 12
// secondi). La sincronizzazione porta il negozio in payment_failed con l'email ai titolari (BIL-010); con
// grace_started_at retrodatato oltre i 7 giorni la sincronizzazione lo sospende, con l'email (BIL-011); pagata la
// fattura aperta con la carta buona l'abbonamento torna active, e la sincronizzazione riporta il negozio ad active,
// azzera la tolleranza e manda l'email (BIL-014).
// (B) Un negozio sospeso da più di 60 giorni (suspended_at retrodatato) con un abbonamento vero rimasto past_due: il
// rinnovo fallisce con il test clock, come in (A). billing.sweep, solo sulla riga di questo negozio (il database dei
// test è condiviso), rilegge l'abbonamento, ancora di mancato pagamento, lo annulla su Stripe e accoda la
// sincronizzazione forzata, che chiude il negozio (BIL-012). Un abbonamento active non si annullerebbe (correzione 4
// della terza revisione di BIL-T07): lo provano i test con lo Stripe finto.
// Alla fine si cancellano gli orologi (con i loro clienti e abbonamenti), gli altri clienti, i negozi e gli utenti.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const ADMIN = 'avvisi-bilt07-clock@example.com';
const HOUR = 60 * 60 * 1000;
const shops: TestShop[] = [];
const users: TestUser[] = [];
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
  await deleteTestUsers(
    owner(),
    users.map((user) => user.id),
  );
  await closeDb();
  await closeRolePools();
});

async function currentPrice(): Promise<Stripe.Price> {
  const key = stripeLookupKey('plan', 'bottega');
  const price = (await stripe().prices.list({ lookup_keys: [key], active: true })).data[0];
  if (price === undefined) {
    throw new Error(`Nella sandbox manca il prezzo ${key}: lancia prima bash .claude/hooks/gabbia.sh cli stripe:seed.`);
  }
  return price;
}

function fakeBoss() {
  const sent: { name: string; data: Record<string, unknown> }[] = [];
  return {
    sent,
    send: async (name: string, data: object) => {
      sent.push({ name, data: data as Record<string, unknown> });
      return `job-${sent.length}`;
    },
  };
}

/** I modelli delle email accodate al titolare della prova. */
const templatesTo = (boss: ReturnType<typeof fakeBoss>, user: TestUser) =>
  boss.sent.filter((job) => job.name === 'email.send' && job.data.to === user.email).map((job) => job.data.template);

async function shopRow(shopId: string) {
  const result = await owner().query<{
    status: string;
    grace_started_at: Date | null;
    suspended_at: Date | null;
    closed_at: Date | null;
  }>('SELECT status, grace_started_at, suspended_at, closed_at FROM public.shops WHERE id = $1::uuid', [shopId]);
  return result.rows[0]!;
}

async function waitForClock(id: string): Promise<void> {
  const deadline = Date.now() + 180_000;
  for (;;) {
    if ((await stripe().testHelpers.testClocks.retrieve(id)).status === 'ready') return;
    if (Date.now() > deadline) throw new Error('Il test clock non è tornato pronto in 3 minuti.');
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

/** Un negozio con il suo titolare e un cliente Stripe (legato a un nuovo test clock, se `clock`) con la riga di subscriptions. */
async function shopWithCustomer(label: string, options: { clock: boolean }) {
  const shop = await createTestShop(owner(), label);
  shops.push(shop);
  const titolare = await createTestUser(owner(), `${label}-tit`);
  users.push(titolare);
  await addShopOwner(owner(), shop.id, titolare.id);
  let clock: Stripe.TestHelpers.TestClock | null = null;
  if (options.clock) {
    clock = await stripe().testHelpers.testClocks.create({ frozen_time: Math.floor(Date.now() / 1000) });
    clocks.push(clock.id);
  }
  const customer = await stripe().customers.create({
    metadata: { shop_id: shop.id, test: `bilt07-${RUN}` },
    ...(clock === null ? {} : { test_clock: clock.id }),
  });
  if (clock === null) customers.push(customer.id);
  await owner().query('INSERT INTO public.subscriptions (shop_id, stripe_customer_id) VALUES ($1::uuid, $2)', [
    shop.id,
    customer.id,
  ]);
  const boss = fakeBoss();
  const sync = () =>
    runBillingSync({ stripe: stripe(), boss, adminAlertEmail: ADMIN }, { customerId: customer.id, force: true });
  return { shop, titolare, clock, customer, boss, sync };
}

describeStripe(
  'tolleranza, sospensione, ripresa e chiusura con i test clock (BIL-010, BIL-011, BIL-012, BIL-014)',
  () => {
    it(
      'BIL-010 BIL-011 BIL-014: il rinnovo fallito porta il negozio in payment_failed con l’email, la fine della tolleranza lo sospende con l’email, il pagamento della fattura aperta lo riattiva con l’email',
      { timeout: 300_000 },
      async () => {
        const price = await currentPrice();
        const s = await shopWithCustomer('tc-tolle', { clock: true });
        const good = await stripe().paymentMethods.attach('pm_card_visa', { customer: s.customer.id });
        const sub = await stripe().subscriptions.create({
          customer: s.customer.id,
          default_payment_method: good.id,
          items: [{ price: price.id }],
        });
        await s.sync();
        expect((await shopRow(s.shop.id)).status).toBe('active');

        const bad = await stripe().paymentMethods.attach('pm_card_chargeCustomerFail', { customer: s.customer.id });
        await stripe().subscriptions.update(sub.id, { default_payment_method: bad.id });
        const periodEnd = sub.items.data[0]!.current_period_end;
        await stripe().testHelpers.testClocks.advance(s.clock!.id, { frozen_time: periodEnd + 2 * 3600 });
        await waitForClock(s.clock!.id);
        expect((await stripe().subscriptions.retrieve(sub.id)).status).toBe('past_due');

        s.boss.sent.length = 0;
        await s.sync();
        const failed = await shopRow(s.shop.id);
        expect(failed.status).toBe('payment_failed');
        expect(failed.grace_started_at).not.toBeNull();
        expect(templatesTo(s.boss, s.titolare)).toEqual(['payment-failed']);

        await owner().query(
          `UPDATE public.shops SET grace_started_at = now() - interval '7 days 1 hour' WHERE id = $1::uuid`,
          [s.shop.id],
        );
        s.boss.sent.length = 0;
        await s.sync();
        const suspended = await shopRow(s.shop.id);
        expect(suspended.status).toBe('suspended');
        expect(suspended.suspended_at).not.toBeNull();
        expect(templatesTo(s.boss, s.titolare)).toEqual(['shop-suspended']);

        await stripe().subscriptions.update(sub.id, { default_payment_method: good.id });
        const open = await stripe().subscriptions.retrieve(sub.id);
        await stripe().invoices.pay(String(open.latest_invoice), { payment_method: good.id });
        expect((await stripe().subscriptions.retrieve(sub.id)).status).toBe('active');
        s.boss.sent.length = 0;
        await s.sync();
        const restored = await shopRow(s.shop.id);
        expect(restored).toMatchObject({ status: 'active', grace_started_at: null, suspended_at: null });
        expect(templatesTo(s.boss, s.titolare)).toEqual(['payment-restored']);
      },
    );

    it(
      'BIL-012: un negozio sospeso da più di 60 giorni con l’abbonamento ancora past_due ha l’abbonamento annullato su Stripe da billing.sweep, dopo la rilettura, e la sincronizzazione forzata lo chiude',
      { timeout: 300_000 },
      async () => {
        const price = await currentPrice();
        const s = await shopWithCustomer('tc-chiude', { clock: true });
        const good = await stripe().paymentMethods.attach('pm_card_visa', { customer: s.customer.id });
        const sub = await stripe().subscriptions.create({
          customer: s.customer.id,
          default_payment_method: good.id,
          items: [{ price: price.id }],
        });
        await s.sync();
        // Correzione 4 della terza revisione: billing.sweep annulla solo un abbonamento ancora di mancato pagamento,
        // quindi prima il rinnovo fallisce, come nel caso (A).
        const bad = await stripe().paymentMethods.attach('pm_card_chargeCustomerFail', { customer: s.customer.id });
        await stripe().subscriptions.update(sub.id, { default_payment_method: bad.id });
        const periodEnd = sub.items.data[0]!.current_period_end;
        await stripe().testHelpers.testClocks.advance(s.clock!.id, { frozen_time: periodEnd + 2 * 3600 });
        await waitForClock(s.clock!.id);
        expect((await stripe().subscriptions.retrieve(sub.id)).status).toBe('past_due');
        await owner().query(
          `UPDATE public.shops
            SET status = 'suspended', status_changed_at = now(),
                grace_started_at = now() - interval '68 days', suspended_at = now() - interval '61 days'
          WHERE id = $1::uuid`,
          [s.shop.id],
        );
        await owner().query(
          `UPDATE public.subscriptions SET stripe_subscription_id = $2, last_payment_failed_at = now() - interval '68 days'
          WHERE shop_id = $1::uuid`,
          [s.shop.id, sub.id],
        );

        const sweepBoss = fakeBoss();
        const result = await runBillingSweep({
          stripe: stripe(),
          boss: sweepBoss,
          rows: async () => (await shopsInBillingSweep()).filter((row) => row.shopId === s.shop.id),
        });
        expect(result).toEqual({ enqueued: 1, canceled: 1, skipped: 0 });
        expect((await stripe().subscriptions.retrieve(sub.id)).status).toBe('canceled');
        expect(sweepBoss.sent.filter((job) => job.name === 'billing.sync').map((job) => job.data)).toEqual([
          { customerId: s.customer.id, force: true },
        ]);

        await s.sync();
        const closed = await shopRow(s.shop.id);
        expect(closed.status).toBe('closed');
        expect(closed.closed_at).not.toBeNull();
        expect(Date.now() - closed.closed_at!.getTime()).toBeLessThan(HOUR);
      },
    );
  },
);

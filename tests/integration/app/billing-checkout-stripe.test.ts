import { randomBytes } from 'node:crypto';
import type Stripe from 'stripe';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { POST as checkoutPOST } from '@/app/x-gestione/[slug]/api/billing/checkout/route';
import { POST as modulesPOST } from '@/app/x-gestione/[slug]/api/billing/modules/route';
import { POST as planPOST } from '@/app/x-gestione/[slug]/api/billing/plan/route';
import { POST as portalPOST } from '@/app/x-gestione/[slug]/api/billing/portal/route';
import { stripeLookupKey, stripeProductId } from '@/config/plans';
import { createStripeClient } from '@/server/billing/stripe-client';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { changeSession, deleteQueuedEmails, signIn } from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import {
  billingSyncJobs,
  COMPLETE_FISCAL_DATA,
  deleteBillingSyncJobs,
  insertSubscriptionRow,
  setFiscalData,
  subscriptionRowOf,
} from '../../fixtures/shop-billing';
import { addShopOwner, createTestShop, deleteTestShops, shopAudit, type TestShop } from '../../fixtures/shops';
import { describeStripe } from '../../fixtures/stripe';

// Le route di fatturazione contro la sandbox Stripe della postazione (05 §Endpoint; BIL-002, BIL-003, BIL-004; test
// Stripe con describeStripe, 01 §CI/CD: saltati con il segnaposto; note del piano di BIL-T06). Le route sono quelle vere,
// con il loro client Stripe (appStripe, chiave sk_test_ di .env.test); prezzi e configurazione del portale sono quelli
// di `stripe:seed` (prerequisito: lanciato nella sandbox della postazione; il test si ferma con un messaggio chiaro se
// manca un prezzo o la configurazione). Nessun webhook: la sincronizzazione dopo il cambio di piano la prova
// tests/integration/worker/billing-plan-sync-stripe.test.ts, con il ruolo app_worker (qui gira app_user, come la route).
// Si controlla su Stripe:
// - BIL-002: la sessione di Checkout (aperta, modalità abbonamento, cliente del negozio, client_reference_id, voci sui
//   prezzi correnti, lingua, indirizzi di ritorno), il cliente intestato (metadata.shop_id, email del titolare, ragione
//   sociale, indirizzo); un secondo Checkout fa scadere la sessione aperta e salva la nuova; con un abbonamento attivo
//   il Checkout risponde SUBSCRIPTION_EXISTS;
// - BIL-003: il cambio da bottega a professionale porta la voce di piano sul prezzo corrente nuovo e lascia intatta la
//   voce del modulo; la configurazione del portale del seed ha attive solo metodo di pagamento, ricevute e annullamento
//   a fine periodo, e spente aggiornamento, pausa e dati del cliente; una sessione vera del portale si crea con quella
//   configurazione; una configurazione inesistente dà PORTAL_NOT_CONFIGURED;
// - BIL-004: aggiungere e togliere un modulo cambia le voci dell'abbonamento; la voce aggiunta ha lo stesso
//   current_period_end della voce di piano (fatturazione flexible: dedotto negli anticipi di BIL-T01, riga 889).
// Alla fine gli abbonamenti si annullano, i clienti si cancellano, i lavori in coda dei clienti si tolgono; le sessioni
// di Checkout aperte scadono da sole dopo 24 ore. Le route nascono in fase codice: finché mancano, il file fallisce al
// caricamento.

const owner = () => rolePool('owner');
const jobs = () => rolePool('jobs');
const RUN = randomBytes(4).toString('hex');
const APP = `http://${APP_HOST}`;
const createdUsers: TestUser[] = [];
const createdShopIds: string[] = [];
const customers: string[] = [];

function stripe(): Stripe {
  return createStripeClient(process.env.STRIPE_SECRET_KEY ?? '');
}

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  if (customers.length > 0) {
    for (const id of customers) {
      for await (const sub of stripe().subscriptions.list({ customer: id, status: 'all', limit: 100 })) {
        if (sub.status !== 'canceled' && sub.status !== 'incomplete_expired')
          await stripe().subscriptions.cancel(sub.id);
      }
      await stripe().customers.del(id);
    }
  }
  await deleteBillingSyncJobs(jobs(), customers);
  await deleteTestShops(owner(), createdShopIds);
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

/** Il prezzo corrente con la lookup_key; se manca, il messaggio dice di lanciare stripe:seed. */
async function currentPrice(kind: 'plan' | 'module', code: string): Promise<Stripe.Price> {
  const key = stripeLookupKey(kind, code);
  const price = (await stripe().prices.list({ lookup_keys: [key], active: true })).data[0];
  if (price === undefined) {
    throw new Error(`Nella sandbox manca il prezzo ${key}: lancia prima bash .claude/hooks/gabbia.sh cli stripe:seed.`);
  }
  return price;
}

/** La configurazione del portale creata da stripe:seed (metadata.seed = 'portal'): deve essere una sola. */
async function seedPortalConfiguration(): Promise<Stripe.BillingPortal.Configuration> {
  const found: Stripe.BillingPortal.Configuration[] = [];
  for await (const configuration of stripe().billingPortal.configurations.list({ limit: 100 })) {
    if (configuration.metadata?.seed === 'portal') found.push(configuration);
  }
  if (found.length !== 1) {
    throw new Error(
      `Nella sandbox ci sono ${found.length} configurazioni del portale del seed: lancia stripe:seed (ne vuole una).`,
    );
  }
  return found[0]!;
}

interface Owned {
  shop: TestShop;
  titolare: TestUser;
  cookie: string;
}

/** Un negozio con il titolare (sessione forte e recente) e i dati fiscali completi. */
async function readyShop(label: string): Promise<Owned> {
  const shop = await createTestShop(owner(), label);
  createdShopIds.push(shop.id);
  const titolare = await createTestUser(owner(), `${label}-tit`);
  createdUsers.push(titolare);
  await addShopOwner(owner(), shop.id, titolare.id);
  await setFiscalData(owner(), shop.id, COMPLETE_FISCAL_DATA);
  const { cookie } = await signIn(titolare);
  await changeSession(owner(), cookie, { kind: 'password_totp', authenticatedSecondsAgo: 0 });
  return { shop, titolare, cookie };
}

/** Un abbonamento vero del negozio (carta di prova), con la riga di subscriptions come la lascia la sincronizzazione. */
async function subscribe(owned: Owned, items: readonly Stripe.Price[], planCode: string): Promise<Stripe.Subscription> {
  const customer = await stripe().customers.create({
    metadata: { shop_id: owned.shop.id, test: `bilt06-${RUN}` },
  });
  customers.push(customer.id);
  const card = await stripe().paymentMethods.attach('pm_card_visa', { customer: customer.id });
  const subscription = await stripe().subscriptions.create({
    customer: customer.id,
    default_payment_method: card.id,
    items: items.map((price) => ({ price: price.id })),
  });
  expect(subscription.status).toBe('active');
  await insertSubscriptionRow(owner(), owned.shop.id, {
    customerId: customer.id,
    subscriptionId: subscription.id,
    stripeStatus: 'active',
    planCode,
  });
  return subscription;
}

function billingRequest(owned: Owned, path: string, body: unknown = {}): Request {
  return new Request(`${APP}/n/${owned.shop.subdomain}/api/billing/${path}`, {
    method: 'POST',
    headers: {
      host: APP_HOST,
      origin: APP,
      cookie: owned.cookie,
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'cors',
    },
    body: JSON.stringify(body),
  });
}

async function call(
  handler: (request: Request, context: { params: Promise<{ slug: string }> }) => Promise<Response>,
  owned: Owned,
  path: string,
  body?: unknown,
) {
  const response = await handler(billingRequest(owned, path, body), {
    params: Promise.resolve({ slug: owned.shop.subdomain }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const itemOf = (subscription: Stripe.Subscription, code: string) =>
  subscription.items.data.find((item) => item.price.product === stripeProductId(code));

describeStripe('Route di fatturazione contro la sandbox Stripe (BIL-002, BIL-003, BIL-004)', () => {
  it('BIL-002: il Checkout crea sul cliente intestato una sessione aperta con i prezzi correnti; un secondo Checkout fa scadere la prima; con un abbonamento attivo risponde SUBSCRIPTION_EXISTS', async () => {
    const bottega = await currentPrice('plan', 'bottega');
    const whatsapp = await currentPrice('module', 'whatsapp');
    const owned = await readyShop('cs-checkout');

    const first = await call(checkoutPOST, owned, 'checkout', { plan: 'bottega', modules: ['whatsapp'] });
    expect(first.status).toBe(200);
    expect(first.body.url).toEqual(expect.stringMatching(/^https:\/\/checkout\.stripe\.com\//));
    const row = (await subscriptionRowOf(owner(), owned.shop.id))!;
    customers.push(row.stripe_customer_id);

    const session = await stripe().checkout.sessions.retrieve(row.open_checkout_session_id!, {
      expand: ['line_items'],
    });
    expect(session).toMatchObject({
      status: 'open',
      mode: 'subscription',
      customer: row.stripe_customer_id,
      client_reference_id: owned.shop.id,
      locale: 'it',
      success_url: `${APP}/n/${owned.shop.subdomain}/abbonamento?checkout=completato`,
      cancel_url: `${APP}/n/${owned.shop.subdomain}/abbonamento?checkout=annullato`,
    });
    expect(session.line_items?.data.map((line) => line.price?.id).sort()).toEqual([bottega.id, whatsapp.id].sort());

    const customer = (await stripe().customers.retrieve(row.stripe_customer_id)) as Stripe.Customer;
    expect(customer).toMatchObject({
      email: owned.titolare.email,
      name: 'Bottega Prova S.r.l.',
      address: { line1: 'Via Roma 1', city: 'Torino', postal_code: '10121', state: 'TO', country: 'IT' },
    });
    expect(customer.metadata.shop_id).toBe(owned.shop.id);

    expect((await call(checkoutPOST, owned, 'checkout', { plan: 'bottega', modules: [] })).status).toBe(200);
    expect((await stripe().checkout.sessions.retrieve(session.id)).status).toBe('expired');
    const second = (await subscriptionRowOf(owner(), owned.shop.id))!;
    expect(second.stripe_customer_id).toBe(row.stripe_customer_id);
    expect(second.open_checkout_session_id).not.toBe(session.id);
    expect((await stripe().checkout.sessions.retrieve(second.open_checkout_session_id!)).status).toBe('open');

    const card = await stripe().paymentMethods.attach('pm_card_visa', { customer: row.stripe_customer_id });
    await stripe().subscriptions.create({
      customer: row.stripe_customer_id,
      default_payment_method: card.id,
      items: [{ price: bottega.id }],
    });
    expect(await call(checkoutPOST, owned, 'checkout', { plan: 'bottega', modules: [] })).toEqual({
      status: 409,
      body: { code: 'SUBSCRIPTION_EXISTS', message: expect.any(String) },
    });
    expect(await shopAudit(owner(), owned.shop.id, ['checkout_started'])).toHaveLength(2);
  });

  it('BIL-003: dall’endpoint un negozio con bottega e whatsapp passa a professionale: voce di piano sul prezzo corrente nuovo, voce del modulo intatta, plan_changed e billing.sync { force: true } accodato', async () => {
    const bottega = await currentPrice('plan', 'bottega');
    const professionale = await currentPrice('plan', 'professionale');
    const whatsapp = await currentPrice('module', 'whatsapp');
    const owned = await readyShop('cs-piano');
    const before = await subscribe(owned, [bottega, whatsapp], 'bottega');
    const moduleItem = itemOf(before, 'whatsapp')!;

    expect(await call(planPOST, owned, 'plan', { plan: 'professionale' })).toEqual({ status: 200, body: { ok: true } });
    const after = await stripe().subscriptions.retrieve(before.id);
    expect(itemOf(after, 'professionale')?.price.id).toBe(professionale.id);
    expect(itemOf(after, 'bottega')).toBeUndefined();
    expect(itemOf(after, 'whatsapp')).toMatchObject({ id: moduleItem.id, price: { id: whatsapp.id } });
    expect(after.items.data).toHaveLength(2);

    expect(await shopAudit(owner(), owned.shop.id, ['plan_changed'])).toEqual([
      expect.objectContaining({ before: { plan: 'bottega' }, after: { plan: 'professionale' }, object_id: before.id }),
    ]);
    const customer = before.customer as string;
    expect(await billingSyncJobs(jobs(), customer)).toEqual([
      expect.objectContaining({ data: { customerId: customer, force: true }, singleton_key: customer }),
    ]);
  });

  it('BIL-004: aggiungere e togliere un modulo dal gestionale cambia le voci dell’abbonamento; la voce aggiunta ha la fine del periodo della voce di piano', async () => {
    const bottega = await currentPrice('plan', 'bottega');
    const whatsapp = await currentPrice('module', 'whatsapp');
    const sito = await currentPrice('module', 'sito');
    const owned = await readyShop('cs-moduli');
    const subscription = await subscribe(owned, [bottega, whatsapp], 'bottega');

    expect(await call(modulesPOST, owned, 'modules', { add: 'sito' })).toEqual({ status: 200, body: { ok: true } });
    const added = await stripe().subscriptions.retrieve(subscription.id);
    expect(itemOf(added, 'sito')?.price.id).toBe(sito.id);
    expect(itemOf(added, 'sito')?.current_period_end).toBe(itemOf(added, 'bottega')?.current_period_end);

    expect(await call(modulesPOST, owned, 'modules', { remove: 'whatsapp' })).toEqual({
      status: 200,
      body: { ok: true },
    });
    const removed = await stripe().subscriptions.retrieve(subscription.id);
    expect(itemOf(removed, 'whatsapp')).toBeUndefined();
    expect(itemOf(removed, 'sito')).toBeDefined();
    expect(itemOf(removed, 'bottega')).toBeDefined();
    expect(
      (await shopAudit(owner(), owned.shop.id, ['module_added', 'module_removed'])).map((row) => row.action),
    ).toEqual(['module_added', 'module_removed']);
  });

  it('BIL-003: la configurazione del portale del seed ha attive solo metodo di pagamento, ricevute e annullamento a fine periodo; il portale si apre con quella; una configurazione inesistente dà PORTAL_NOT_CONFIGURED', async () => {
    const configuration = await seedPortalConfiguration();
    expect(configuration.active).toBe(true);
    expect(configuration.features.payment_method_update.enabled).toBe(true);
    expect(configuration.features.invoice_history.enabled).toBe(true);
    expect(configuration.features.subscription_cancel).toMatchObject({ enabled: true, mode: 'at_period_end' });
    expect(configuration.features.subscription_update.enabled).toBe(false);
    expect(configuration.features.subscription_pause.enabled).toBe(false);
    expect(configuration.features.customer_update.enabled).toBe(false);

    const bottega = await currentPrice('plan', 'bottega');
    const owned = await readyShop('cs-portale');
    await subscribe(owned, [bottega], 'bottega');

    vi.stubEnv('STRIPE_PORTAL_CONFIGURATION_ID', configuration.id);
    const opened = await call(portalPOST, owned, 'portal');
    expect(opened.status).toBe(200);
    expect(opened.body.url).toEqual(expect.stringMatching(/^https:\/\/billing\.stripe\.com\//));

    vi.stubEnv('STRIPE_PORTAL_CONFIGURATION_ID', `bpc_inesistente${RUN}`);
    expect(await call(portalPOST, owned, 'portal')).toEqual({
      status: 503,
      body: { code: 'PORTAL_NOT_CONFIGURED', message: expect.any(String) },
    });
  });
});

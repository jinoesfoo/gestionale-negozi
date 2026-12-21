import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { createTestUser, deleteTestUsers, type TestUser } from '../fixtures/auth';
import { billingStateOf, deleteBillingSyncJobs, openPaidModules, subscriptionRowOf } from '../fixtures/shop-billing';
import {
  addShopOwner,
  createTestShop,
  deleteTestShops,
  sessionTokenFromCookieValue,
  strengthenSession,
  type TestShop,
} from '../fixtures/shops';
import { deliverStripeEvents } from '../fixtures/stripe-events';
import { closeJobsPool, deleteQueuedEmails } from './support/jobs-pool';
import { closeOwnerPool, ownerPool } from './support/owner-pool';
import {
  billingJobsPool,
  closeStripeBilling,
  e2eStripe,
  runQueuedBillingSync,
  stripeE2eMode,
  webhookSecret,
} from './support/stripe-billing';
import { payOnStripeCheckout } from './support/stripe-checkout';

// Il Checkout dal gestionale, da capo a fondo (05 BIL-017 e BIL-002; 01 §CI/CD, riga 152; 02 NEG-011; note del piano di
// BIL-T06, decisione 1). Il server è `next dev` di Playwright, sugli host *.localhost. Il titolare di un negozio di
// prova (sottodominio casuale, tests/fixtures/shops.ts) entra con la password e la sua sessione diventa forte e recente
// (strengthenSession, come in shop-access.spec.ts); poi:
// 1. apre /n/<slug>/abbonamento: <h1>Abbonamento</h1> e la dicitura «IVA esclusa, se dovuta»;
// 2. sceglie Bottega e WhatsApp e preme «Abbonati»: senza dati fiscali l'endpoint risponde FISCAL_DATA_REQUIRED e la
//    pagina lo porta su /n/<slug>/impostazioni?da=abbonamento, che chiede di completare i dati fiscali;
// 3. compila i dati fiscali (Ragione sociale, Partita IVA, Codice destinatario SDI, Via e numero civico, Città, CAP,
//    Provincia) e preme «Salva i dati fiscali»: compare «Dati fiscali salvati.»;
// 4. torna all'abbonamento, rifà la scelta e preme «Abbonati»: il browser va sulla pagina di Checkout di Stripe, dove
//    paga con la carta di prova (tests/e2e/support/stripe-checkout.ts) e torna su /n/<slug>/abbonamento?checkout=completato,
//    che dice che l'abbonamento si attiva appena Stripe conferma il pagamento;
// 5. l'aiuto di tests/fixtures/stripe-events.ts legge dalla sandbox gli eventi del cliente e li consegna, firmati, al
//    webhook del server (http://localhost:3000/api/webhooks/stripe): tutti 200, e il webhook accoda billing.sync;
// 6. il processo dei test esegue quel lavoro (runQueuedBillingSync, ruolo app_worker) e la pagina ricaricata mostra
//    «Piano attuale: Bottega» e «Stato: attivo»; nel database i moduli cassa e sospesi (plan) e whatsapp (purchase).
// La prova si salta con il segnaposto di STRIPE_SECRET_KEY in .env.test (stessa regola di describeStripe). Alla fine
// l'abbonamento si annulla, il cliente si cancella, e si tolgono eventi, lavori, negozio, utente ed email accodate.
// Una prova a parte, senza Stripe: un POST senza Origin all'endpoint del cambio di piano è rifiutato dal proxy con 403
// (NEG-011). In fase test le pagine e gli endpoint non ci sono ancora: la prova del Checkout fallisce al primo passo.

const APP = 'http://app.localhost:3000';
const WEBHOOK = 'http://localhost:3000/api/webhooks/stripe';
const SESSION_COOKIE = '__Host-ba.session_token';
/** Il tempo massimo di un rimando dentro il gestionale: senza, un indirizzo che non arriva aspetterebbe fino alla fine della prova. */
const NAVIGATION_TIMEOUT_MS = 30_000;

/** Gli eventi abbonati dell'endpoint dei webhook (05 §Endpoint, «Eventi da abbonare»). */
const SUBSCRIBED_EVENTS = [
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'invoice.paid',
  'invoice.payment_failed',
  'invoice.payment_action_required',
  'payment_intent.processing',
  'payment_intent.payment_failed',
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.dispute.closed',
  'charge.refunded',
  'refund.updated',
  'refund.failed',
] as const;

const createdUsers: TestUser[] = [];
const createdShops: TestShop[] = [];
const customers: string[] = [];

test.afterAll(async () => {
  for (const id of customers) {
    for await (const sub of e2eStripe().subscriptions.list({ customer: id, status: 'all', limit: 100 })) {
      if (sub.status !== 'canceled' && sub.status !== 'incomplete_expired')
        await e2eStripe().subscriptions.cancel(sub.id);
    }
    await e2eStripe().customers.del(id);
    await ownerPool().query('DELETE FROM public.stripe_events WHERE customer_id = $1', [id]);
  }
  await deleteBillingSyncJobs(billingJobsPool(), customers);
  await deleteTestShops(
    ownerPool(),
    createdShops.map((shop) => shop.id),
  );
  await deleteTestUsers(
    ownerPool(),
    createdUsers.map((user) => user.id),
  );
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await closeStripeBilling();
  await closeJobsPool();
  await closeOwnerPool();
});

/** Rende forte e recente la sessione del contesto (password_totp, authenticatedAt adesso), scritta dal proprietario. */
async function strengthen(context: BrowserContext): Promise<void> {
  const cookie = (await context.cookies(APP)).find((entry) => entry.name === SESSION_COOKIE);
  expect(cookie, 'cookie di sessione').toBeDefined();
  await strengthenSession(ownerPool(), sessionTokenFromCookieValue(cookie!.value));
}

/**
 * Login con email e password da /accedi verso la pagina dell'abbonamento: con la sola password il titolare arriva
 * all'attivazione dell'accesso forte (ACC-003), poi la prova rende forte la sessione (strengthen).
 */
async function signIn(page: Page, user: TestUser, next: string): Promise<void> {
  await page.goto(`${APP}/accedi?next=${encodeURIComponent(next)}`);
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByLabel('Ricordami').setChecked(true);
  await page.getByRole('button', { name: 'Entra', exact: true }).click();
  await page.waitForURL((url) => url.pathname === '/attiva-accesso', { timeout: NAVIGATION_TIMEOUT_MS });
}

/** Sceglie Bottega e WhatsApp nella pagina dell'abbonamento e preme «Abbonati». */
async function subscribe(page: Page): Promise<void> {
  await page.getByRole('radio', { name: /Bottega/ }).check();
  await page.getByRole('checkbox', { name: /WhatsApp/ }).check();
  await page.getByRole('button', { name: 'Abbonati' }).click();
}

test.describe('Checkout dal gestionale (BIL-017, BIL-002)', () => {
  test.skip(stripeE2eMode() === 'skip', 'STRIPE_SECRET_KEY di .env.test è il segnaposto: niente sandbox Stripe.');

  test('BIL-017: senza dati fiscali il titolare va alle impostazioni; dopo averli salvati paga su Stripe e, consegnati gli eventi e sincronizzato, il negozio è attivo con i moduli del piano e WhatsApp', async ({
    browser,
  }) => {
    test.setTimeout(300_000);
    const since = Math.floor(Date.now() / 1000) - 60;
    const user = await createTestUser(ownerPool(), 'e2e-bilt06');
    createdUsers.push(user);
    const shop = await createTestShop(ownerPool(), 'e2e-co');
    createdShops.push(shop);
    await addShopOwner(ownerPool(), shop.id, user.id);
    const subscriptionUrl = `${APP}/n/${shop.subdomain}/abbonamento`;

    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await signIn(page, user, `/n/${shop.subdomain}/abbonamento`);
      await strengthen(context);

      await page.goto(subscriptionUrl);
      await expect(page.getByRole('heading', { level: 1, name: 'Abbonamento' })).toBeVisible();
      await expect(page.getByText('IVA esclusa, se dovuta').first()).toBeVisible();

      await subscribe(page);
      await page.waitForURL(`${APP}/n/${shop.subdomain}/impostazioni?da=abbonamento`, {
        timeout: NAVIGATION_TIMEOUT_MS,
      });
      await expect(page.getByText('Completa i dati fiscali')).toBeVisible();

      await page.getByLabel('Ragione sociale').fill('Bottega Prova S.r.l.');
      await page.getByLabel('Partita IVA').fill('01234567890');
      await page.getByLabel('Codice destinatario SDI').fill('ABC1234');
      await page.getByLabel('Via e numero civico').fill('Via Roma 1');
      await page.getByLabel('Città').fill('Torino');
      await page.getByLabel('CAP').fill('10121');
      await page.getByLabel('Provincia').fill('TO');
      await page.getByRole('button', { name: 'Salva i dati fiscali' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Dati fiscali salvati.' })).toBeVisible();

      await page.goto(subscriptionUrl);
      await subscribe(page);
      await payOnStripeCheckout(page, { cardholder: 'Bottega Prova' });
      await page.waitForURL(`${subscriptionUrl}?checkout=completato`, { timeout: 90_000 });
      await expect(page.getByText('si attiva appena Stripe conferma il pagamento')).toBeVisible();

      const row = await subscriptionRowOf(ownerPool(), shop.id);
      expect(row, 'riga di subscriptions del Checkout').toBeDefined();
      const customer = row!.stripe_customer_id;
      customers.push(customer);

      const delivered = await deliverStripeEvents({
        stripe: e2eStripe(),
        secret: webhookSecret(),
        endpoint: WEBHOOK,
        customerId: customer,
        since,
        types: SUBSCRIBED_EVENTS,
        expect: ['checkout.session.completed', 'customer.subscription.created', 'invoice.paid'],
      });
      expect(delivered.map((event) => event.status)).toEqual(delivered.map(() => 200));

      await runQueuedBillingSync(customer);
      expect(await billingStateOf(ownerPool(), shop.id)).toMatchObject({ status: 'active', plan_code: 'bottega' });
      expect(await openPaidModules(ownerPool(), shop.id)).toEqual(['cassa/plan', 'sospesi/plan', 'whatsapp/purchase']);

      await page.goto(subscriptionUrl);
      await expect(page.getByText('Piano attuale: Bottega')).toBeVisible();
      await expect(page.getByText('Stato: attivo')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Abbonati' })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

test.describe('Origine delle richieste di fatturazione (NEG-011)', () => {
  test('NEG-011: un POST senza Origin all’endpoint del cambio di piano è rifiutato dal proxy con 403', async ({
    request,
  }) => {
    const response = await request.post(`${APP}/n/negozio-b/api/billing/plan`, {
      data: { plan: 'professionale' },
      headers: { 'content-type': 'application/json' },
    });
    expect(response.status()).toBe(403);
  });
});

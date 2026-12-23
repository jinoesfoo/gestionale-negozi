import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as checkoutPOST } from '@/app/x-gestione/[slug]/api/billing/checkout/route';
import { POST as portalPOST } from '@/app/x-gestione/[slug]/api/billing/portal/route';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { changeSession, deleteQueuedEmails, signIn } from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import {
  COMPLETE_FISCAL_DATA,
  deleteTermsAcceptances,
  insertSubscriptionRow,
  setFiscalData,
  subscriptionRowOf,
} from '../../fixtures/shop-billing';
import { FakeShopBillingStripe } from '../../fixtures/shop-billing-fake';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  setMembership,
  setShopStatus,
  shopAudit,
  type TestMembershipRole,
  type TestShop,
} from '../../fixtures/shops';
import { resourceMissing } from '../../fixtures/stripe-fake';

// Le route del Checkout e del portale (05 §Endpoint; BIL-002, BIL-003, BIL-017, OPS-048 nel Checkout, ACC-010; note
// del piano di BIL-T06). Si chiamano le route vere (src/app/x-gestione/[slug]/api/billing/checkout/route.ts e
// portal/route.ts) come le chiama Next dopo la riscrittura del proxy: POST(request, { params }), con la richiesta di un
// browser su app (Host, Origin, cookie della sessione forte del membro, x-forwarded-for, user-agent). Il client Stripe
// della route (appStripe di src/server/billing/app-stripe.ts) è sostituito con lo Stripe finto di
// tests/fixtures/shop-billing-fake.ts, che registra ogni chiamata; la prova contro la sandbox vera sta in
// billing-checkout-stripe.test.ts. Database vero, con il ruolo app_user del progetto int-app.
// Il contratto delle risposte: successo 200 con { url } (la pagina porta il browser su Stripe); errori con
// { code, message }: 400 INVALID_REQUEST (corpo non valido), 409 FISCAL_DATA_REQUIRED (BIL-017), 403 TERMS_REQUIRED
// (OPS-048, regola delle condizioni di 03 passo 4: una membership oggi owner e attiva ha accettato la versione corrente),
// 409 SUBSCRIPTION_EXISTS (BIL-002, controllato su Stripe), 503 PRICE_NOT_CONFIGURED, BILLING_NOT_CONFIGURED e
// PORTAL_NOT_CONFIGURED, 409 NO_CUSTOMER; i rifiuti di requireShopAccess (403 ACCESS_DENIED con la riga access_denied,
// 410 SHOP_CLOSED). L'ordine dei controlli del Checkout: accesso (da OPS-T11 con le condizioni, 403 TERMS_REQUIRED, 08
// OPS-048), corpo, dati fiscali, di nuovo le condizioni nella withShop, poi Stripe; il portale salta le condizioni
// (allowTermsPending, BIL-003). Il
// Checkout aggiorna il cliente (email del titolare che avvia il pagamento, ragione sociale e indirizzo) a ogni avvio,
// anche quando il cliente esiste già. I negozi sono propri, con sottodominio casuale, e si cancellano alla fine con le
// righe di subscriptions e di audit_log; poi gli utenti. Le route nascono in fase codice: finché mancano, il file
// fallisce al caricamento.

const stripeState = vi.hoisted(() => ({ current: null as unknown, notConfigured: false }));

vi.mock('@/server/billing/app-stripe', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/billing/app-stripe')>();
  return {
    ...original,
    appStripe: () => {
      if (stripeState.notConfigured) throw new original.BillingNotConfiguredError();
      return stripeState.current;
    },
  };
});

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const createdShopIds: string[] = [];

const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const IP = '203.0.113.61';
const APP = `http://${APP_HOST}`;

let fake: FakeShopBillingStripe;

beforeEach(() => {
  fake = new FakeShopBillingStripe();
  stripeState.current = fake.client();
  stripeState.notConfigured = false;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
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

interface Member {
  user: TestUser;
  membershipId: string;
  cookie: string;
}

async function newShop(label: string): Promise<TestShop> {
  const shop = await createTestShop(owner(), label);
  createdShopIds.push(shop.id);
  return shop;
}

/** Un membro con una sessione forte e recente su app (password_totp, accesso adesso); i titolari con addShopOwner. */
async function newMember(shop: TestShop, label: string, role: TestMembershipRole): Promise<Member> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  const membershipId =
    role === 'owner'
      ? await addShopOwner(owner(), shop.id, user.id)
      : await addShopMember(owner(), shop.id, user.id, role);
  const { cookie } = await signIn(user);
  await changeSession(owner(), cookie, { kind: 'password_totp', authenticatedSecondsAgo: 0 });
  return { user, membershipId, cookie };
}

/** Un negozio con il titolare e i dati fiscali completi (BIL-017), pronto per il Checkout. */
async function readyShop(label: string): Promise<{ shop: TestShop; titolare: Member }> {
  const shop = await newShop(label);
  const titolare = await newMember(shop, `${label}-tit`, 'owner');
  await setFiscalData(owner(), shop.id, COMPLETE_FISCAL_DATA);
  return { shop, titolare };
}

/** La richiesta del browser su app a /n/<slug>/api/billing/<percorso>, con un corpo JSON o grezzo. */
function billingRequest(shop: TestShop, path: string, cookie: string, body?: unknown, raw?: string): Request {
  return new Request(`${APP}/n/${shop.subdomain}/api/billing/${path}`, {
    method: 'POST',
    headers: {
      host: APP_HOST,
      origin: APP,
      cookie,
      'content-type': 'application/json',
      'user-agent': USER_AGENT,
      'x-forwarded-for': IP,
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'cors',
    },
    body: raw ?? JSON.stringify(body ?? {}),
  });
}

const params = (shop: TestShop) => ({ params: Promise.resolve({ slug: shop.subdomain }) });

async function checkout(shop: TestShop, member: Member, body: unknown, raw?: string) {
  const response = await checkoutPOST(billingRequest(shop, 'checkout', member.cookie, body, raw), params(shop));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function portal(shop: TestShop, member: Member) {
  const response = await portalPOST(billingRequest(shop, 'portal', member.cookie), params(shop));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const failure = (code: string) => ({ code, message: expect.any(String) });

/** I metodi chiamati sullo Stripe finto, nell'ordine, senza le letture dei prezzi. */
const stripeMethods = () => fake.calls.map((call) => call.method).filter((method) => method !== 'prices.list');

describe('POST /n/<slug>/api/billing/checkout (BIL-002, BIL-017, OPS-048)', () => {
  it('BIL-002: il primo Checkout crea il cliente (chiave customer-<shop_id>, solo metadata.shop_id), lo intesta, crea la sessione con i prezzi correnti, salva cliente e sessione e scrive checkout_started', async () => {
    const { shop, titolare } = await readyShop('co-primo');
    const result = await checkout(shop, titolare, { plan: 'bottega', modules: ['whatsapp'] });

    const session = [...fake.sessionsById.values()][0];
    expect(session, 'sessione creata').toBeDefined();
    expect(result).toEqual({ status: 200, body: { url: session!.url } });
    expect(stripeMethods()).toEqual([
      'customers.create',
      'customers.update',
      'subscriptions.list',
      'checkout.sessions.create',
    ]);

    const [createParams, createOptions] = fake.callsOf('customers.create')[0]!;
    expect(createParams).toEqual({ metadata: { shop_id: shop.id } });
    expect(createOptions).toEqual({ idempotencyKey: `customer-${shop.id}` });
    const customer = [...fake.customers.keys()][0]!;
    expect(fake.callsOf('customers.update')[0]).toEqual([
      customer,
      {
        email: titolare.user.email,
        name: 'Bottega Prova S.r.l.',
        address: { line1: 'Via Roma 1', city: 'Torino', postal_code: '10121', state: 'TO', country: 'IT' },
      },
    ]);
    expect(fake.callsOf('subscriptions.list')[0]![0]).toMatchObject({ customer, status: 'all' });

    expect(session!.params).toEqual(
      expect.objectContaining({
        mode: 'subscription',
        customer,
        client_reference_id: shop.id,
        line_items: [
          { price: fake.currentPrice('plan', 'bottega').id, quantity: 1 },
          { price: fake.currentPrice('module', 'whatsapp').id, quantity: 1 },
        ],
        success_url: `${APP}/n/${shop.subdomain}/abbonamento?checkout=completato`,
        cancel_url: `${APP}/n/${shop.subdomain}/abbonamento?checkout=annullato`,
        locale: 'it',
      }),
    );
    expect(session!.params).not.toHaveProperty('payment_method_types');

    expect(await subscriptionRowOf(owner(), shop.id)).toMatchObject({
      stripe_customer_id: customer,
      open_checkout_session_id: session!.id,
    });
    expect(await shopAudit(owner(), shop.id, ['checkout_started'])).toEqual([
      expect.objectContaining({
        action: 'checkout_started',
        actor_type: 'user',
        actor_user_id: titolare.user.id,
        object_type: 'checkout_session',
        object_id: session!.id,
        before: null,
        after: { plan: 'bottega', modules: ['whatsapp'] },
        ip: IP,
        user_agent: USER_AGENT,
      }),
    ]);
  });

  it('BIL-002: con un cliente già salvato il Checkout lo riusa (nessun customers.create) e lo intesta di nuovo', async () => {
    const { shop, titolare } = await readyShop('co-riuso');
    const customer = fake.addCustomer(shop.id);
    await insertSubscriptionRow(owner(), shop.id, { customerId: customer });

    const result = await checkout(shop, titolare, { plan: 'professionale', modules: [] });
    expect(result.status).toBe(200);
    expect(stripeMethods()).toEqual(['customers.update', 'subscriptions.list', 'checkout.sessions.create']);
    expect(fake.callsOf('customers.update')[0]![0]).toBe(customer);
    const session = [...fake.sessionsById.values()][0]!;
    expect(session.params).toMatchObject({
      customer,
      line_items: [{ price: fake.currentPrice('plan', 'professionale').id, quantity: 1 }],
    });
    expect(await subscriptionRowOf(owner(), shop.id)).toMatchObject({
      stripe_customer_id: customer,
      open_checkout_session_id: session.id,
    });
  });

  it('BIL-002: con una open_checkout_session_id salvata e ancora open il Checkout chiama expire e la sostituisce', async () => {
    const { shop, titolare } = await readyShop('co-aperta');
    const customer = fake.addCustomer(shop.id);
    const old = fake.addSession(customer, 'open');
    await insertSubscriptionRow(owner(), shop.id, { customerId: customer, openCheckoutSessionId: old.id });

    expect((await checkout(shop, titolare, { plan: 'bottega', modules: [] })).status).toBe(200);
    expect(fake.callsOf('checkout.sessions.retrieve')).toEqual([[old.id]]);
    expect(fake.callsOf('checkout.sessions.expire')).toEqual([[old.id]]);
    expect(old.status).toBe('expired');
    const fresh = [...fake.sessionsById.values()].find((session) => session.id !== old.id)!;
    expect((await subscriptionRowOf(owner(), shop.id))?.open_checkout_session_id).toBe(fresh.id);
  });

  it.each(['expired', 'complete'] as const)(
    'BIL-002: una sessione salvata già %s (per esempio abbandonata da più di 24 ore) non si fa scadere: nuova sessione e id sovrascritto',
    async (status) => {
      const { shop, titolare } = await readyShop(`co-${status.slice(0, 6)}`);
      const customer = fake.addCustomer(shop.id);
      const old = fake.addSession(customer, status);
      await insertSubscriptionRow(owner(), shop.id, { customerId: customer, openCheckoutSessionId: old.id });

      expect((await checkout(shop, titolare, { plan: 'bottega', modules: [] })).status).toBe(200);
      expect(fake.callsOf('checkout.sessions.retrieve')).toEqual([[old.id]]);
      expect(fake.callsOf('checkout.sessions.expire')).toEqual([]);
      const fresh = [...fake.sessionsById.values()].find((session) => session.id !== old.id)!;
      expect((await subscriptionRowOf(owner(), shop.id))?.open_checkout_session_id).toBe(fresh.id);
    },
  );

  it('BIL-002: con resource_missing sulla rilettura della sessione salvata il Checkout procede e sovrascrive l’id', async () => {
    const { shop, titolare } = await readyShop('co-sparita');
    const customer = fake.addCustomer(shop.id);
    await insertSubscriptionRow(owner(), shop.id, { customerId: customer, openCheckoutSessionId: 'cs_sparita_123' });

    expect((await checkout(shop, titolare, { plan: 'bottega', modules: [] })).status).toBe(200);
    expect(fake.callsOf('checkout.sessions.retrieve')).toEqual([['cs_sparita_123']]);
    expect(fake.callsOf('checkout.sessions.expire')).toEqual([]);
    const fresh = [...fake.sessionsById.values()][0]!;
    expect((await subscriptionRowOf(owner(), shop.id))?.open_checkout_session_id).toBe(fresh.id);
  });

  it.each(['active', 'trialing', 'past_due', 'unpaid', 'paused', 'incomplete'] as const)(
    'BIL-002: un secondo Checkout per un negozio con un abbonamento %s su Stripe è rifiutato con SUBSCRIPTION_EXISTS, senza sessione né riga di registro',
    async (status) => {
      const { shop, titolare } = await readyShop(`co-ex-${status.replace('_', '').slice(0, 5)}`);
      const customer = fake.addCustomer(shop.id);
      fake.addSubscription(customer, { status });
      await insertSubscriptionRow(owner(), shop.id, { customerId: customer, openCheckoutSessionId: null });

      expect(await checkout(shop, titolare, { plan: 'bottega', modules: [] })).toEqual({
        status: 409,
        body: failure('SUBSCRIPTION_EXISTS'),
      });
      expect(fake.callsOf('checkout.sessions.create')).toEqual([]);
      expect((await subscriptionRowOf(owner(), shop.id))?.open_checkout_session_id).toBeNull();
      expect(await shopAudit(owner(), shop.id, ['checkout_started'])).toEqual([]);
    },
  );

  it.each(['canceled', 'incomplete_expired'] as const)(
    'BIL-002: un abbonamento %s (stato finale) non impedisce un nuovo Checkout',
    async (status) => {
      const { shop, titolare } = await readyShop(`co-fin-${status.slice(0, 5)}`);
      const customer = fake.addCustomer(shop.id);
      fake.addSubscription(customer, { status });
      await insertSubscriptionRow(owner(), shop.id, { customerId: customer });

      expect((await checkout(shop, titolare, { plan: 'bottega', modules: [] })).status).toBe(200);
      expect(fake.callsOf('checkout.sessions.create')).toHaveLength(1);
    },
  );

  it('BIL-017: senza dati fiscali completi il Checkout risponde 409 FISCAL_DATA_REQUIRED senza chiamare Stripe', async () => {
    const shop = await newShop('co-fiscali');
    const titolare = await newMember(shop, 'co-fisc-tit', 'owner');
    await setFiscalData(owner(), shop.id, { ...COMPLETE_FISCAL_DATA, sdi_code: null, pec: null });

    expect(await checkout(shop, titolare, { plan: 'bottega', modules: [] })).toEqual({
      status: 409,
      body: failure('FISCAL_DATA_REQUIRED'),
    });
    expect(fake.calls).toEqual([]);
    expect(await subscriptionRowOf(owner(), shop.id)).toBeUndefined();

    await setFiscalData(owner(), shop.id, COMPLETE_FISCAL_DATA);
    expect((await checkout(shop, titolare, { plan: 'bottega', modules: [] })).status).toBe(200);
  });

  it('OPS-048: senza condizioni accettate nella versione corrente il Checkout risponde 403 TERMS_REQUIRED senza chiamare Stripe', async () => {
    const { shop, titolare } = await readyShop('co-cond');
    await deleteTermsAcceptances(owner(), shop.id);

    expect(await checkout(shop, titolare, { plan: 'bottega', modules: [] })).toEqual({
      status: 403,
      body: failure('TERMS_REQUIRED'),
    });
    expect(fake.calls).toEqual([]);
  });

  it('OPS-048: l’accettazione di un titolare poi declassato non conta per il Checkout', async () => {
    const { shop, titolare } = await readyShop('co-declas');
    const secondo = await newMember(shop, 'co-declas-2', 'owner');
    await owner().query('DELETE FROM public.terms_acceptances WHERE shop_id = $1::uuid AND user_id = $2', [
      shop.id,
      secondo.user.id,
    ]);
    await setMembership(owner(), titolare.membershipId, { role: 'manager' });

    expect(await checkout(shop, secondo, { plan: 'bottega', modules: [] })).toEqual({
      status: 403,
      body: failure('TERMS_REQUIRED'),
    });
    expect(fake.calls).toEqual([]);
  });

  it('BIL-017 OPS-048: senza dati fiscali e senza condizioni prevale TERMS_REQUIRED (da OPS-T11 il controllo delle condizioni è in requireShopAccess, prima dei dati fiscali; 05, nota di BIL-T06)', async () => {
    const shop = await newShop('co-ordine');
    const titolare = await newMember(shop, 'co-ord-tit', 'owner');
    await deleteTermsAcceptances(owner(), shop.id);

    expect(await checkout(shop, titolare, { plan: 'bottega', modules: [] })).toEqual({
      status: 403,
      body: failure('TERMS_REQUIRED'),
    });
    expect(fake.calls).toEqual([]);
  });

  it.each([
    ['piano fuori listino', { plan: 'oro', modules: [] }, undefined],
    ['modulo non acquistabile', { plan: 'bottega', modules: ['cassa'] }, undefined],
    ['modulo sconosciuto', { plan: 'bottega', modules: ['volantini'] }, undefined],
    ['modulo ripetuto', { plan: 'bottega', modules: ['sito', 'sito'] }, undefined],
    ['moduli non in elenco', { plan: 'bottega', modules: 'sito' }, undefined],
    ['piano mancante', { modules: [] }, undefined],
    ['JSON non valido', undefined, '{"plan":'],
  ] as const)('BIL-002: corpo con %s → 400 INVALID_REQUEST senza chiamare Stripe', async (_label, body, raw) => {
    const { shop, titolare } = await readyShop('co-corpo');
    expect(await checkout(shop, titolare, body, raw)).toEqual({ status: 400, body: failure('INVALID_REQUEST') });
    expect(fake.calls).toEqual([]);
  });

  it.each(['manager', 'accountant'] as const)(
    'BIL-002: il Checkout è billing.manage (solo il titolare): %s → 403 ACCESS_DENIED con la riga access_denied, senza chiamare Stripe',
    async (role) => {
      const { shop } = await readyShop(`co-${role.slice(0, 7)}`);
      const member = await newMember(shop, `co-${role.slice(0, 4)}-m`, role);

      expect(await checkout(shop, member, { plan: 'bottega', modules: [] })).toEqual({
        status: 403,
        body: { code: 'ACCESS_DENIED', message: expect.any(String) },
      });
      expect(fake.calls).toEqual([]);
      expect(await shopAudit(owner(), shop.id, ['access_denied'])).toEqual([
        expect.objectContaining({
          actor_user_id: member.user.id,
          object_type: 'permission',
          object_id: 'billing.manage',
        }),
      ]);
    },
  );

  it('BIL-002: su un negozio chiuso il Checkout risponde 410 SHOP_CLOSED', async () => {
    const { shop, titolare } = await readyShop('co-chiuso');
    await setShopStatus(owner(), shop.id, 'closed');
    expect((await checkout(shop, titolare, { plan: 'bottega', modules: [] })).status).toBe(410);
    expect(fake.calls).toEqual([]);
  });

  it('BIL-002: senza il prezzo corrente nel listino di Stripe il Checkout risponde 503 PRICE_NOT_CONFIGURED e non salva nulla', async () => {
    const { shop, titolare } = await readyShop('co-prezzo');
    fake.removeCurrentPrice('module', 'sito');

    expect(await checkout(shop, titolare, { plan: 'bottega', modules: ['sito'] })).toEqual({
      status: 503,
      body: failure('PRICE_NOT_CONFIGURED'),
    });
    expect(fake.callsOf('checkout.sessions.create')).toEqual([]);
    expect(await subscriptionRowOf(owner(), shop.id)).toBeUndefined();
    expect(await shopAudit(owner(), shop.id, ['checkout_started'])).toEqual([]);
  });

  it('BIL-002: con la chiave Stripe segnaposto il Checkout risponde 503 BILLING_NOT_CONFIGURED', async () => {
    const { shop, titolare } = await readyShop('co-chiave');
    stripeState.notConfigured = true;
    expect(await checkout(shop, titolare, { plan: 'bottega', modules: [] })).toEqual({
      status: 503,
      body: failure('BILLING_NOT_CONFIGURED'),
    });
  });
});

describe('POST /n/<slug>/api/billing/portal (BIL-003)', () => {
  it('BIL-003: il portale si apre con la configurazione di STRIPE_PORTAL_CONFIGURATION_ID, il ritorno su /abbonamento e la lingua italiana', async () => {
    vi.stubEnv('STRIPE_PORTAL_CONFIGURATION_ID', 'bpc_prova_123');
    const { shop, titolare } = await readyShop('po-ok');
    const customer = fake.addCustomer(shop.id);
    await insertSubscriptionRow(owner(), shop.id, { customerId: customer });

    const result = await portal(shop, titolare);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ url: expect.stringMatching(/^https:\/\/billing\.stripe\.com\//) });
    expect(fake.callsOf('billingPortal.sessions.create')).toEqual([
      [
        {
          customer,
          configuration: 'bpc_prova_123',
          return_url: `${APP}/n/${shop.subdomain}/abbonamento`,
          locale: 'it',
        },
      ],
    ]);
  });

  it('BIL-003: il portale non richiede le condizioni accettate (metodo di pagamento, ricevute, annullamento)', async () => {
    vi.stubEnv('STRIPE_PORTAL_CONFIGURATION_ID', 'bpc_prova_123');
    const { shop, titolare } = await readyShop('po-cond');
    await insertSubscriptionRow(owner(), shop.id, { customerId: fake.addCustomer(shop.id) });
    await deleteTermsAcceptances(owner(), shop.id);
    expect((await portal(shop, titolare)).status).toBe(200);
  });

  it.each(['', 'placeholder-portale'])(
    'BIL-003: con STRIPE_PORTAL_CONFIGURATION_ID «%s» il portale risponde 503 PORTAL_NOT_CONFIGURED senza chiamare Stripe',
    async (value) => {
      vi.stubEnv('STRIPE_PORTAL_CONFIGURATION_ID', value);
      const { shop, titolare } = await readyShop('po-novar');
      await insertSubscriptionRow(owner(), shop.id, { customerId: fake.addCustomer(shop.id) });
      expect(await portal(shop, titolare)).toEqual({ status: 503, body: failure('PORTAL_NOT_CONFIGURED') });
      expect(fake.calls).toEqual([]);
    },
  );

  it('BIL-003: una configurazione rifiutata da Stripe (disattivata o di un’altra sandbox) dà 503 PORTAL_NOT_CONFIGURED', async () => {
    vi.stubEnv('STRIPE_PORTAL_CONFIGURATION_ID', 'bpc_altra_sandbox');
    const { shop, titolare } = await readyShop('po-rifiuto');
    await insertSubscriptionRow(owner(), shop.id, { customerId: fake.addCustomer(shop.id) });
    fake.portalError = resourceMissing('bpc_altra_sandbox');
    expect(await portal(shop, titolare)).toEqual({ status: 503, body: failure('PORTAL_NOT_CONFIGURED') });
  });

  it('BIL-003: senza un cliente Stripe il portale risponde 409 NO_CUSTOMER', async () => {
    vi.stubEnv('STRIPE_PORTAL_CONFIGURATION_ID', 'bpc_prova_123');
    const { shop, titolare } = await readyShop('po-nocli');
    expect(await portal(shop, titolare)).toEqual({ status: 409, body: failure('NO_CUSTOMER') });
    expect(fake.calls).toEqual([]);
  });

  it.each(['manager', 'accountant'] as const)(
    'BIL-003: il portale è billing.manage: %s → 403 ACCESS_DENIED senza chiamare Stripe',
    async (role) => {
      vi.stubEnv('STRIPE_PORTAL_CONFIGURATION_ID', 'bpc_prova_123');
      const { shop } = await readyShop(`po-${role.slice(0, 7)}`);
      await insertSubscriptionRow(owner(), shop.id, { customerId: fake.addCustomer(shop.id) });
      const member = await newMember(shop, `po-${role.slice(0, 4)}-m`, role);
      expect((await portal(shop, member)).status).toBe(403);
      expect(fake.calls).toEqual([]);
    },
  );
});

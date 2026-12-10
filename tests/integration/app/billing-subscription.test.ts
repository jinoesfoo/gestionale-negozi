import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as modulesPOST } from '@/app/x-gestione/[slug]/api/billing/modules/route';
import { POST as planPOST } from '@/app/x-gestione/[slug]/api/billing/plan/route';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { changeSession, deleteQueuedEmails, signIn } from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import {
  billingSyncJobs,
  COMPLETE_FISCAL_DATA,
  deleteBillingSyncJobs,
  deleteTermsAcceptances,
  insertSubscriptionRow,
  setFiscalData,
} from '../../fixtures/shop-billing';
import { FakeShopBillingStripe, type FakeSubscription } from '../../fixtures/shop-billing-fake';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  shopAudit,
  type TestMembershipRole,
  type TestShop,
} from '../../fixtures/shops';

// Il cambio di piano e i moduli dal gestionale (05 §Endpoint; BIL-003, BIL-004, OPS-048, ACC-010; note del piano di
// BIL-T06, decisioni 2 e 3). Si chiamano le route vere (src/app/x-gestione/[slug]/api/billing/plan/route.ts e
// modules/route.ts) con la richiesta di un browser su app, come in billing-checkout.test.ts, con lo Stripe finto di
// tests/fixtures/shop-billing-fake.ts al posto del client della route; database e coda veri (int-app). La prova contro
// la sandbox vera, con la sincronizzazione, sta in billing-checkout-stripe.test.ts e in
// tests/integration/worker/billing-plan-sync-stripe.test.ts.
// Il contratto: successo 200 con { ok: true }; dopo la modifica su Stripe la route scrive la riga di registro del
// negozio (plan_changed con before/after { plan }; module_added con after { module }; module_removed con
// before { module }; object_type 'subscription', object_id l'abbonamento Stripe) e accoda billing.sync
// { customerId, force: true } con singletonKey = cliente. Le voci si riconoscono dal prodotto del prezzo
// (prod_<codice>, BIL-001), anche su un prezzo vecchio senza lookup_key; il prezzo nuovo è sempre il corrente, cercato
// per lookup_key; ogni modifica usa proration_behavior 'create_prorations'; le voci non toccate restano come sono.
// Errori { code, message }: 400 INVALID_REQUEST, 403 TERMS_REQUIRED (anche per i moduli, decisione 2), 409
// NO_SUBSCRIPTION (nessun abbonamento non finale), SAME_PLAN, MODULE_ALREADY_ACTIVE, MODULE_NOT_IN_SUBSCRIPTION; i
// rifiuti di requireShopAccess (billing.manage: solo il titolare). Un rifiuto non chiama i metodi che scrivono su Stripe,
// non scrive righe di registro e non accoda lavori. Le route nascono in fase codice: finché mancano, il file fallisce al
// caricamento.

const stripeState = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('@/server/billing/app-stripe', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/billing/app-stripe')>();
  return { ...original, appStripe: () => stripeState.current };
});

const owner = () => rolePool('owner');
const jobs = () => rolePool('jobs');
const createdUsers: TestUser[] = [];
const createdShopIds: string[] = [];
const createdCustomers: string[] = [];

const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const IP = '203.0.113.62';
const APP = `http://${APP_HOST}`;
const WRITES = ['subscriptionItems.create', 'subscriptionItems.update', 'subscriptionItems.del'];

let fake: FakeShopBillingStripe;

beforeEach(() => {
  fake = new FakeShopBillingStripe();
  stripeState.current = fake.client();
});

afterAll(async () => {
  await deleteBillingSyncJobs(jobs(), createdCustomers);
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
  cookie: string;
}

async function newMember(shop: TestShop, label: string, role: TestMembershipRole): Promise<Member> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  if (role === 'owner') await addShopOwner(owner(), shop.id, user.id);
  else await addShopMember(owner(), shop.id, user.id, role);
  const { cookie } = await signIn(user);
  await changeSession(owner(), cookie, { kind: 'password_totp', authenticatedSecondsAgo: 0 });
  return { user, cookie };
}

interface Subscribed {
  shop: TestShop;
  titolare: Member;
  customer: string;
  subscription: FakeSubscription;
}

/**
 * Un negozio con titolare, dati fiscali e un abbonamento attivo su Stripe (piano e moduli dati, la voce di piano sul
 * prezzo dato o sul corrente), con la riga di subscriptions come la lascia la sincronizzazione.
 */
async function subscribedShop(
  label: string,
  options: { plan?: string; modules?: readonly string[]; oldPlanPrice?: boolean } = {},
): Promise<Subscribed> {
  const shop = await createTestShop(owner(), label);
  createdShopIds.push(shop.id);
  const titolare = await newMember(shop, `${label}-tit`, 'owner');
  await setFiscalData(owner(), shop.id, COMPLETE_FISCAL_DATA);
  const customer = fake.addCustomer(shop.id);
  createdCustomers.push(customer);
  const plan = options.plan ?? 'bottega';
  const subscription = fake.addSubscription(customer, {
    plan,
    ...(options.oldPlanPrice === true ? { planPrice: fake.oldPrice(plan) } : {}),
    modules: options.modules ?? ['whatsapp'],
  });
  await insertSubscriptionRow(owner(), shop.id, {
    customerId: customer,
    subscriptionId: subscription.id,
    stripeStatus: 'active',
    planCode: plan,
  });
  return { shop, titolare, customer, subscription };
}

function billingRequest(shop: TestShop, path: string, cookie: string, body: unknown): Request {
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
    body: JSON.stringify(body),
  });
}

const params = (shop: TestShop) => ({ params: Promise.resolve({ slug: shop.subdomain }) });

async function changePlan(shop: TestShop, member: Member, body: unknown) {
  const response = await planPOST(billingRequest(shop, 'plan', member.cookie, body), params(shop));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function changeModules(shop: TestShop, member: Member, body: unknown) {
  const response = await modulesPOST(billingRequest(shop, 'modules', member.cookie, body), params(shop));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const failure = (code: string) => ({ code, message: expect.any(String) });
const writes = () => fake.calls.filter((call) => WRITES.includes(call.method));
const itemOf = (subscription: FakeSubscription, code: string) =>
  subscription.items.find((item) => item.price.product === `prod_${code}`);

/** Nessuna scrittura su Stripe, nessuna riga di registro di fatturazione e nessun lavoro per il cliente. */
async function expectNothingDone(shop: TestShop, customer: string | null): Promise<void> {
  expect(writes()).toEqual([]);
  expect(await shopAudit(owner(), shop.id, ['plan_changed', 'module_added', 'module_removed'])).toEqual([]);
  if (customer !== null) expect(await billingSyncJobs(jobs(), customer)).toEqual([]);
}

describe('POST /n/<slug>/api/billing/plan (BIL-003)', () => {
  it('BIL-003: da bottega con un modulo aggiuntivo a professionale: la voce di piano passa al prezzo corrente del nuovo piano con create_prorations, la voce del modulo resta intatta, plan_changed nel registro e billing.sync { force: true } accodato', async () => {
    const { shop, titolare, customer, subscription } = await subscribedShop('pl-ok', { modules: ['whatsapp'] });
    const planItem = itemOf(subscription, 'bottega')!;
    const moduleItem = { ...itemOf(subscription, 'whatsapp')! };

    expect(await changePlan(shop, titolare, { plan: 'professionale' })).toEqual({ status: 200, body: { ok: true } });
    expect(writes()).toEqual([
      {
        method: 'subscriptionItems.update',
        args: [
          planItem.id,
          { price: fake.currentPrice('plan', 'professionale').id, proration_behavior: 'create_prorations' },
        ],
      },
    ]);
    expect(itemOf(subscription, 'whatsapp')).toEqual(moduleItem);

    expect(await shopAudit(owner(), shop.id, ['plan_changed'])).toEqual([
      expect.objectContaining({
        action: 'plan_changed',
        actor_type: 'user',
        actor_user_id: titolare.user.id,
        object_type: 'subscription',
        object_id: subscription.id,
        before: { plan: 'bottega' },
        after: { plan: 'professionale' },
        ip: IP,
        user_agent: USER_AGENT,
      }),
    ]);
    expect(await billingSyncJobs(jobs(), customer)).toEqual([
      expect.objectContaining({ data: { customerId: customer, force: true }, singleton_key: customer }),
    ]);
  });

  it('BIL-003: lo stesso riesce se la voce di piano è su un prezzo vecchio la cui lookup_key è stata trasferita (voce trovata dal prodotto)', async () => {
    const { shop, titolare, subscription } = await subscribedShop('pl-vecchio', { oldPlanPrice: true });
    const planItem = itemOf(subscription, 'bottega')!;
    expect(planItem.price.lookup_key).toBeNull();

    expect((await changePlan(shop, titolare, { plan: 'professionale' })).status).toBe(200);
    expect(fake.callsOf('subscriptionItems.update')).toEqual([
      [planItem.id, { price: fake.currentPrice('plan', 'professionale').id, proration_behavior: 'create_prorations' }],
    ]);
  });

  it.each([
    ['un codice di piano non in listino', { plan: 'oro' }],
    ['un modulo al posto del piano', { plan: 'whatsapp' }],
    ['il piano mancante', {}],
    ['il piano non testuale', { plan: 3 }],
  ] as const)('BIL-003: %s → 400 INVALID_REQUEST', async (_label, body) => {
    const { shop, titolare, customer } = await subscribedShop('pl-400');
    expect(await changePlan(shop, titolare, body)).toEqual({ status: 400, body: failure('INVALID_REQUEST') });
    await expectNothingDone(shop, customer);
  });

  it('BIL-003: il piano già attivo → 409 SAME_PLAN, senza modifiche', async () => {
    const { shop, titolare, customer } = await subscribedShop('pl-uguale', { plan: 'professionale' });
    expect(await changePlan(shop, titolare, { plan: 'professionale' })).toEqual({
      status: 409,
      body: failure('SAME_PLAN'),
    });
    await expectNothingDone(shop, customer);
  });

  it('BIL-003: senza un abbonamento non finale su Stripe → 409 NO_SUBSCRIPTION', async () => {
    const { shop, titolare, customer, subscription } = await subscribedShop('pl-annull');
    subscription.status = 'canceled';
    expect(await changePlan(shop, titolare, { plan: 'professionale' })).toEqual({
      status: 409,
      body: failure('NO_SUBSCRIPTION'),
    });
    await expectNothingDone(shop, customer);
  });

  it('BIL-003: un negozio senza cliente Stripe → 409 NO_SUBSCRIPTION senza chiamare Stripe', async () => {
    const shop = await createTestShop(owner(), 'pl-nocli');
    createdShopIds.push(shop.id);
    const titolare = await newMember(shop, 'pl-nocli-tit', 'owner');
    expect(await changePlan(shop, titolare, { plan: 'professionale' })).toEqual({
      status: 409,
      body: failure('NO_SUBSCRIPTION'),
    });
    expect(fake.calls).toEqual([]);
  });

  it('OPS-048: senza condizioni accettate il cambio di piano → 403 TERMS_REQUIRED senza chiamare Stripe', async () => {
    const { shop, titolare, customer } = await subscribedShop('pl-cond');
    await deleteTermsAcceptances(owner(), shop.id);
    expect(await changePlan(shop, titolare, { plan: 'professionale' })).toEqual({
      status: 403,
      body: failure('TERMS_REQUIRED'),
    });
    expect(fake.calls).toEqual([]);
    await expectNothingDone(shop, customer);
  });

  it.each(['manager', 'accountant'] as const)(
    'BIL-003: il cambio di piano è billing.manage: %s → 403 ACCESS_DENIED senza chiamare Stripe',
    async (role) => {
      const { shop, customer } = await subscribedShop(`pl-${role.slice(0, 7)}`);
      const member = await newMember(shop, `pl-${role.slice(0, 4)}-m`, role);
      expect((await changePlan(shop, member, { plan: 'professionale' })).body).toEqual({
        code: 'ACCESS_DENIED',
        message: expect.any(String),
      });
      expect(fake.calls).toEqual([]);
      await expectNothingDone(shop, customer);
    },
  );
});

describe('POST /n/<slug>/api/billing/modules (BIL-004)', () => {
  it('BIL-004: aggiungere un modulo crea la voce con il prezzo corrente e create_prorations, scrive module_added e accoda billing.sync { force: true }', async () => {
    const { shop, titolare, customer, subscription } = await subscribedShop('mo-add', { modules: ['whatsapp'] });

    expect(await changeModules(shop, titolare, { add: 'sito' })).toEqual({ status: 200, body: { ok: true } });
    expect(writes()).toEqual([
      {
        method: 'subscriptionItems.create',
        args: [
          {
            subscription: subscription.id,
            price: fake.currentPrice('module', 'sito').id,
            quantity: 1,
            proration_behavior: 'create_prorations',
          },
        ],
      },
    ]);
    expect(await shopAudit(owner(), shop.id, ['module_added', 'module_removed'])).toEqual([
      expect.objectContaining({
        action: 'module_added',
        actor_user_id: titolare.user.id,
        object_type: 'subscription',
        object_id: subscription.id,
        before: null,
        after: { module: 'sito' },
        ip: IP,
        user_agent: USER_AGENT,
      }),
    ]);
    expect(await billingSyncJobs(jobs(), customer)).toEqual([
      expect.objectContaining({ data: { customerId: customer, force: true }, singleton_key: customer }),
    ]);
  });

  it('BIL-004: togliere un modulo elimina la voce riconosciuta dal prodotto con create_prorations, scrive module_removed e accoda billing.sync { force: true }', async () => {
    const { shop, titolare, customer, subscription } = await subscribedShop('mo-del', {
      modules: ['whatsapp', 'sito'],
    });
    const whatsappItem = itemOf(subscription, 'whatsapp')!;
    whatsappItem.price = { ...whatsappItem.price, lookup_key: null };

    expect(await changeModules(shop, titolare, { remove: 'whatsapp' })).toEqual({ status: 200, body: { ok: true } });
    expect(writes()).toEqual([
      { method: 'subscriptionItems.del', args: [whatsappItem.id, { proration_behavior: 'create_prorations' }] },
    ]);
    expect(itemOf(subscription, 'sito')).toBeDefined();
    expect(await shopAudit(owner(), shop.id, ['module_added', 'module_removed'])).toEqual([
      expect.objectContaining({
        action: 'module_removed',
        object_id: subscription.id,
        before: { module: 'whatsapp' },
        after: null,
      }),
    ]);
    expect(await billingSyncJobs(jobs(), customer)).toEqual([
      expect.objectContaining({ data: { customerId: customer, force: true }, singleton_key: customer }),
    ]);
  });

  it('BIL-004: aggiungere un modulo già nell’abbonamento → 409 MODULE_ALREADY_ACTIVE', async () => {
    const { shop, titolare, customer } = await subscribedShop('mo-gia', { modules: ['whatsapp'] });
    expect(await changeModules(shop, titolare, { add: 'whatsapp' })).toEqual({
      status: 409,
      body: failure('MODULE_ALREADY_ACTIVE'),
    });
    await expectNothingDone(shop, customer);
  });

  it('BIL-004: togliere un modulo che non è nell’abbonamento → 409 MODULE_NOT_IN_SUBSCRIPTION', async () => {
    const { shop, titolare, customer } = await subscribedShop('mo-manca', { modules: ['whatsapp'] });
    expect(await changeModules(shop, titolare, { remove: 'sito' })).toEqual({
      status: 409,
      body: failure('MODULE_NOT_IN_SUBSCRIPTION'),
    });
    await expectNothingDone(shop, customer);
  });

  it.each([
    ['il corpo vuoto', {}],
    ['aggiunta e rimozione insieme', { add: 'sito', remove: 'whatsapp' }],
    ['un modulo del piano', { add: 'cassa' }],
    ['un modulo sconosciuto', { add: 'volantini' }],
    ['un modulo non testuale', { remove: 5 }],
  ] as const)('BIL-004: %s → 400 INVALID_REQUEST', async (_label, body) => {
    const { shop, titolare, customer } = await subscribedShop('mo-400');
    expect(await changeModules(shop, titolare, body)).toEqual({ status: 400, body: failure('INVALID_REQUEST') });
    await expectNothingDone(shop, customer);
  });

  it('BIL-004: senza un abbonamento non finale su Stripe → 409 NO_SUBSCRIPTION', async () => {
    const { shop, titolare, customer, subscription } = await subscribedShop('mo-annull');
    subscription.status = 'incomplete_expired';
    expect(await changeModules(shop, titolare, { add: 'sito' })).toEqual({
      status: 409,
      body: failure('NO_SUBSCRIPTION'),
    });
    await expectNothingDone(shop, customer);
  });

  it('OPS-048: senza condizioni accettate anche l’acquisto di un modulo → 403 TERMS_REQUIRED (decisione 2 del piano)', async () => {
    const { shop, titolare, customer } = await subscribedShop('mo-cond');
    await deleteTermsAcceptances(owner(), shop.id);
    expect(await changeModules(shop, titolare, { add: 'sito' })).toEqual({
      status: 403,
      body: failure('TERMS_REQUIRED'),
    });
    expect(fake.calls).toEqual([]);
    await expectNothingDone(shop, customer);
  });

  it.each(['manager', 'accountant'] as const)(
    'BIL-004: i moduli sono billing.manage: %s → 403 ACCESS_DENIED senza chiamare Stripe',
    async (role) => {
      const { shop, customer } = await subscribedShop(`mo-${role.slice(0, 7)}`);
      const member = await newMember(shop, `mo-${role.slice(0, 4)}-m`, role);
      expect((await changeModules(shop, member, { add: 'sito' })).status).toBe(403);
      expect(fake.calls).toEqual([]);
      await expectNothingDone(shop, customer);
    },
  );
});

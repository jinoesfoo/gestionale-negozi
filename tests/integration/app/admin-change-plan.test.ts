import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { changePlanFromPanel } from '@/server/admin/change-plan';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { nominateAdmin } from '../../fixtures/admin';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool } from '../../fixtures/db';
import {
  billingSyncJobs,
  deleteBillingSyncJobs,
  deleteTermsAcceptances,
  insertSubscriptionRow,
} from '../../fixtures/shop-billing';
import { FakeShopBillingStripe, type FakeSubscription } from '../../fixtures/shop-billing-fake';
import { stripeError } from '../../fixtures/stripe-fake';
import { addShopOwner, createTestShop, deleteTestShops, shopAudit, type TestShop } from '../../fixtures/shops';

// Il cambio di piano dal pannello (07 ADM-005 e ADM-010, §Letture e scritture «Cambio piano»; 05 BIL-003; note del
// piano di ADM-T03 (9) e della fase test (b) e (c), 17/12/2026): changePlanFromPanel(adminId, shopId, plan, meta) di
// src/server/admin/change-plan.ts, con meta { ip, userAgent } della richiesta. È il nucleo comune con la route del
// titolare POST /n/<slug>/api/billing/plan (che resta com'è e ha le sue prove in billing-subscription.test.ts): la voce
// di piano dell'abbonamento non finale del cliente, riconosciuta dal prodotto del prezzo, passa al prezzo corrente del
// nuovo piano con proration_behavior 'create_prorations' e le voci dei moduli restano; nella stessa withShop
// ({ actor: 'admin' }) la riga plan_changed del registro del negozio con actor_type 'admin', l'amministratore, IP e
// user agent, before/after { plan }, object_type 'subscription' e object_id l'abbonamento; dopo il commit
// billing.sync { customerId, force: true } con singletonKey il cliente. Il pannello non controlla le condizioni del
// titolare (le accetta lui, non l'amministratore). Esiti: { ok: true } oppure { ok: false, code } con INVALID_REQUEST
// (piano fuori listino), SAME_PLAN, NO_SUBSCRIPTION (nessun cliente o nessun abbonamento non finale su Stripe),
// PRICE_NOT_CONFIGURED, BILLING_NOT_CONFIGURED (chiave Stripe assente) e STRIPE_UNAVAILABLE; un rifiuto non scrive su
// Stripe, non scrive righe di registro e non accoda lavori. Stripe è quello finto di tests/fixtures/shop-billing-fake.ts
// al posto di appStripe() (null = chiave non configurata); database e coda sono veri. In fase test il modulo
// src/server/admin/change-plan.ts non esiste: il file fallisce al caricamento.

const stripeState = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('@/server/billing/app-stripe', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/billing/app-stripe')>();
  return {
    ...original,
    appStripe: () => {
      if (stripeState.current === null) throw new original.BillingNotConfiguredError();
      return stripeState.current;
    },
  };
});

const owner = () => rolePool('owner');
const jobs = () => rolePool('jobs');
const users: TestUser[] = [];
const shopIds: string[] = [];
const customers: string[] = [];

const META = {
  ip: '203.0.113.77',
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
};
const WRITES = ['subscriptionItems.create', 'subscriptionItems.update', 'subscriptionItems.del'];

let fake: FakeShopBillingStripe;
let counter = 0;

beforeEach(() => {
  fake = new FakeShopBillingStripe();
  stripeState.current = fake.client();
});

afterAll(async () => {
  await deleteBillingSyncJobs(jobs(), customers);
  await deleteTestShops(owner(), shopIds);
  await deleteTestUsers(
    owner(),
    users.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

async function newAdmin(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  users.push(user);
  await nominateAdmin(owner(), user.id);
  return user;
}

async function newShop(): Promise<TestShop> {
  counter += 1;
  const shop = await createTestShop(owner(), `adm3p-${counter}`);
  shopIds.push(shop.id);
  return shop;
}

interface Subscribed {
  shop: TestShop;
  customer: string;
  subscription: FakeSubscription;
}

/** Un negozio active senza titolari con un abbonamento su Stripe (piano dato e il modulo whatsapp) e la sua riga. */
async function subscribedShop(plan = 'bottega'): Promise<Subscribed> {
  const shop = await newShop();
  await owner().query("UPDATE public.shops SET status = 'active' WHERE id = $1::uuid", [shop.id]);
  const customer = fake.addCustomer(shop.id);
  customers.push(customer);
  const subscription = fake.addSubscription(customer, { plan, modules: ['whatsapp'] });
  await insertSubscriptionRow(owner(), shop.id, {
    customerId: customer,
    subscriptionId: subscription.id,
    stripeStatus: 'active',
    planCode: plan,
  });
  return { shop, customer, subscription };
}

const writes = () => fake.calls.filter((call) => WRITES.includes(call.method));
const itemOf = (subscription: FakeSubscription, code: string) =>
  subscription.items.find((item) => item.price.product === `prod_${code}`);

/** Nessuna scrittura su Stripe, nessuna riga plan_changed e nessun billing.sync per il cliente. */
async function expectNothingDone(shop: TestShop, customer: string | null): Promise<void> {
  expect(writes()).toEqual([]);
  expect(await shopAudit(owner(), shop.id, ['plan_changed'])).toEqual([]);
  if (customer !== null) expect(await billingSyncJobs(jobs(), customer)).toEqual([]);
}

describe('changePlanFromPanel (ADM-005, BIL-003)', () => {
  it('ADM-005 ADM-010 BIL-003: da bottega a professionale: la voce di piano passa al prezzo corrente con create_prorations, la voce del modulo resta, plan_changed con actor_type admin, IP e user agent, e billing.sync { force: true } accodato', async () => {
    const admin = await newAdmin('piano-ok');
    const { shop, customer, subscription } = await subscribedShop();
    const planItem = itemOf(subscription, 'bottega')!;
    const moduleItem = { ...itemOf(subscription, 'whatsapp')! };

    expect(await changePlanFromPanel(admin.id, shop.id, 'professionale', META)).toEqual({ ok: true });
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
      {
        action: 'plan_changed',
        actor_type: 'admin',
        actor_user_id: admin.id,
        object_type: 'subscription',
        object_id: subscription.id,
        before: { plan: 'bottega' },
        after: { plan: 'professionale' },
        ip: META.ip,
        user_agent: META.userAgent,
      },
    ]);
    expect(await billingSyncJobs(jobs(), customer)).toEqual([
      expect.objectContaining({ data: { customerId: customer, force: true }, singleton_key: customer }),
    ]);
  });

  it('ADM-005 OPS-048: il pannello cambia il piano anche se il titolare non ha accettato le condizioni (le accetta lui, non l’amministratore)', async () => {
    const admin = await newAdmin('piano-cond');
    const { shop, customer } = await subscribedShop();
    const titolare = await createTestUser(owner(), 'piano-cond-tit');
    users.push(titolare);
    await addShopOwner(owner(), shop.id, titolare.id);
    await deleteTermsAcceptances(owner(), shop.id);

    expect(await changePlanFromPanel(admin.id, shop.id, 'professionale', META)).toEqual({ ok: true });
    expect(fake.callsOf('subscriptionItems.update')).toHaveLength(1);
    expect(await shopAudit(owner(), shop.id, ['plan_changed'])).toHaveLength(1);
    expect(await billingSyncJobs(jobs(), customer)).toHaveLength(1);
  });

  it.each([
    ['un piano fuori listino', 'oro'],
    ['un modulo al posto del piano', 'whatsapp'],
    ['un piano vuoto', ''],
  ] as const)('ADM-005: %s → INVALID_REQUEST senza modifiche', async (_label, plan) => {
    const admin = await newAdmin('piano-400');
    const { shop, customer } = await subscribedShop();
    expect(await changePlanFromPanel(admin.id, shop.id, plan, META)).toEqual({ ok: false, code: 'INVALID_REQUEST' });
    await expectNothingDone(shop, customer);
  });

  it('ADM-005: il piano già attivo → SAME_PLAN senza modifiche', async () => {
    const admin = await newAdmin('piano-uguale');
    const { shop, customer } = await subscribedShop('professionale');
    expect(await changePlanFromPanel(admin.id, shop.id, 'professionale', META)).toEqual({
      ok: false,
      code: 'SAME_PLAN',
    });
    await expectNothingDone(shop, customer);
  });

  it('ADM-005: senza cliente Stripe (nessuna chiamata a Stripe) o con l’abbonamento annullato su Stripe → NO_SUBSCRIPTION', async () => {
    const admin = await newAdmin('piano-nosub');
    const plain = await newShop();
    expect(await changePlanFromPanel(admin.id, plain.id, 'professionale', META)).toEqual({
      ok: false,
      code: 'NO_SUBSCRIPTION',
    });
    expect(fake.calls).toEqual([]);
    await expectNothingDone(plain, null);

    const { shop, customer, subscription } = await subscribedShop();
    subscription.status = 'canceled';
    expect(await changePlanFromPanel(admin.id, shop.id, 'professionale', META)).toEqual({
      ok: false,
      code: 'NO_SUBSCRIPTION',
    });
    await expectNothingDone(shop, customer);
  });

  it('ADM-005: senza il prezzo corrente del nuovo piano → PRICE_NOT_CONFIGURED; senza la chiave Stripe → BILLING_NOT_CONFIGURED; un errore di Stripe nella modifica → STRIPE_UNAVAILABLE, senza registro né lavori', async () => {
    const admin = await newAdmin('piano-config');
    const price = await subscribedShop();
    fake.removeCurrentPrice('plan', 'professionale');
    expect(await changePlanFromPanel(admin.id, price.shop.id, 'professionale', META)).toEqual({
      ok: false,
      code: 'PRICE_NOT_CONFIGURED',
    });
    await expectNothingDone(price.shop, price.customer);

    fake = new FakeShopBillingStripe();
    const unconfigured = await subscribedShop();
    stripeState.current = null;
    expect(await changePlanFromPanel(admin.id, unconfigured.shop.id, 'professionale', META)).toEqual({
      ok: false,
      code: 'BILLING_NOT_CONFIGURED',
    });
    await expectNothingDone(unconfigured.shop, unconfigured.customer);

    fake = new FakeShopBillingStripe();
    stripeState.current = fake.client();
    const failing = await subscribedShop();
    fake.subscriptionItemsApi.update = async () => {
      throw stripeError('api_connection_error');
    };
    expect(await changePlanFromPanel(admin.id, failing.shop.id, 'professionale', META)).toEqual({
      ok: false,
      code: 'STRIPE_UNAVAILABLE',
    });
    expect(await shopAudit(owner(), failing.shop.id, ['plan_changed'])).toEqual([]);
    expect(await billingSyncJobs(jobs(), failing.customer)).toEqual([]);
  });
});

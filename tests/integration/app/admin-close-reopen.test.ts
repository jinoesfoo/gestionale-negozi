import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeShopFromPanel } from '@/server/admin/close-shop';
import { reopenShopFromPanel } from '@/server/admin/reopen-shop';
import { closeDb } from '@/server/db/client';
import { getAppBoss, stopAppBoss } from '@/server/jobs/app-boss';
import { nominateAdmin } from '../../fixtures/admin';
import { setShopLifecycle, shopLifecycleOf, type ShopLifecycle, sqlStateOf } from '../../fixtures/admin-panel';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { deleteQueuedEmails, queuedEmails } from '../../fixtures/auth-flows';
import { captureConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { romeToday } from '../../fixtures/sdi-invoices';
import { billingSyncJobs, deleteBillingSyncJobs, insertSubscriptionRow } from '../../fixtures/shop-billing';
import { FakeShopBillingStripe, type FakeSession, type FakeSubscription } from '../../fixtures/shop-billing-fake';
import { stripeError } from '../../fixtures/stripe-fake';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  setMembership,
  shopAudit,
  type TestShop,
} from '../../fixtures/shops';

// La chiusura e la riapertura di un negozio dal pannello (07 ADM-012 e ADM-010, §Letture e scritture «Chiusura»; 02,
// righe 148-149; 05 BIL-013; note del piano di ADM-T03 (5) e (6) e della fase test (b), (c) e (d), 17/12/2026; scelta
// dell'utente del 17/12/2026: il motivo della chiusura sta solo nel registro, non nell'email ai titolari):
// closeShopFromPanel(adminId, shopId, reason) di src/server/admin/close-shop.ts e reopenShopFromPanel(adminId, shopId)
// di src/server/admin/reopen-shop.ts, con lo Stripe finto di tests/fixtures/shop-billing-fake.ts al posto di
// appStripe() (null = chiave non configurata) e database e coda veri. Il contratto provato qui:
// - chiusura, nell'ordine, con gli id e stripe_status letti dal database: se subscriptions.open_checkout_session_id è
//   valorizzata, rilettura della sessione e checkout.sessions.expire solo se è `open` (`expired`, `complete` o
//   resource_missing si ignorano; ogni altro errore ferma tutto, senza annullare l'abbonamento); poi, se c'è
//   stripe_subscription_id con uno stato non finale, subscriptions.cancel (una risposta «già annullato», cioè un errore
//   con l'abbonamento riletto in uno stato finale, o resource_missing contano come riuscita; ogni altro errore ferma
//   tutto); poi admin_close_shop in withShop (closed, closed_at, shop_closed_by_admin con after.reason, actor_type
//   'admin' e l'amministratore); dopo il commit billing.sync { customerId, force: true } se il negozio ha un cliente
//   Stripe, e l'email shop-closed a ogni titolare attivo, con i soli dati { shopName, keepUntil, shopUrl } (keepUntil è
//   il giorno di Roma di closed_at + 30 giorni, AAAA-MM-GG; shopUrl è http://app.localhost:3000/n/<sottodominio>) e
//   senza il motivo. Esiti: { ok: true, emailsQueued } oppure { ok: false, code } con INVALID_REASON (meno di 10
//   caratteri dopo aver tolto gli spazi ai lati), ALREADY_CLOSED, SHOP_NOT_FOUND, BILLING_NOT_CONFIGURED,
//   STRIPE_UNAVAILABLE; un rifiuto lascia il negozio com'era, senza righe di registro, email né lavori;
// - riapertura: admin_reopen_shop in withShop (trial, closed_at nullo, reopened_at = now(), grace_started_at,
//   suspended_at, failure_reminder_sent_at, trial_inactivity_warned_at e purge_notice_sent_at nulli, shop_reopened con
//   actor_type 'admin'), poi l'email shop-reopened { shopName, shopUrl } a ogni titolare attivo e billing.sync forzato se
//   c'è un cliente Stripe, senza chiamate a Stripe. Esiti: { ok: true, emailsQueued } oppure NOT_REOPENABLE (oltre i 30
//   giorni di conservazione, con purge_requested_at, negozio non closed) e SHOP_NOT_FOUND;
// - se le email non si accodano l'azione resta fatta, emailsQueued è false e il log non ha gli indirizzi (00 §4.2).
// L'ordine fra Stripe e la chiusura si vede dallo stato del negozio letto dal proprietario nel momento della chiamata a
// Stripe: prima del commit di admin_close_shop è ancora quello di partenza. Il guasto della coda è uno spy su send
// dell'istanza pg-boss dell'app, ripristinato in afterEach. Le date si retrodatano al più di 40 giorni (00 §5). In fase
// test i moduli src/server/admin/close-shop.ts e reopen-shop.ts e le funzioni non esistono: il file fallisce al
// caricamento.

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
const app = () => rolePool('app');
const RUN = randomBytes(4).toString('hex');
const DAY_SECONDS = 86_400;
const RETENTION_DAYS = 30;
const REASON = 'Chiuso su richiesta del titolare per cessata attività';
const APP = 'http://app.localhost:3000';
const CAUSE = 'coda dei lavori non raggiungibile';
const users: TestUser[] = [];
const shopIds: string[] = [];
const customers: string[] = [];

let fake: FakeShopBillingStripe;
let counter = 0;

beforeEach(() => {
  fake = new FakeShopBillingStripe();
  stripeState.current = fake.client();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await deleteBillingSyncJobs(jobs(), customers);
  await deleteQueuedEmails(users.map((user) => user.email));
  await deleteTestShops(owner(), shopIds);
  await deleteTestUsers(
    owner(),
    users.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  users.push(user);
  return user;
}

async function newAdmin(label: string): Promise<TestUser> {
  const user = await newUser(label);
  await nominateAdmin(owner(), user.id);
  return user;
}

async function newShop(status: 'trial' | 'closed' = 'trial'): Promise<TestShop> {
  counter += 1;
  const shop = await createTestShop(owner(), `adm3c-${counter}`, { status });
  shopIds.push(shop.id);
  return shop;
}

interface People {
  /** I titolari attivi: ricevono le email. */
  owners: TestUser[];
  /** Un titolare con la membership disattivata e un gestore: non ricevono nulla. */
  others: TestUser[];
}

/** Due titolari attivi, un titolare disattivato e un gestore del negozio. */
async function people(shop: TestShop): Promise<People> {
  const owners = [await newUser(`tit-${counter}-a`), await newUser(`tit-${counter}-b`)];
  for (const user of owners) await addShopOwner(owner(), shop.id, user.id);
  const former = await newUser(`ex-${counter}`);
  await setMembership(owner(), await addShopOwner(owner(), shop.id, former.id), { active: false });
  const manager = await newUser(`ges-${counter}`);
  await addShopMember(owner(), shop.id, manager.id, 'manager');
  return { owners, others: [former, manager] };
}

interface Billing {
  customer: string;
  subscription: FakeSubscription | null;
  session: FakeSession | null;
}

/**
 * La riga di subscriptions del negozio con un cliente dello Stripe finto: con `subscription` un abbonamento attivo su
 * Stripe (stato del database `stripeStatus`, predefinito active), con `session` una sessione di Checkout salvata nello
 * stato dato (`missing`: un id che Stripe non conosce).
 */
async function billing(
  shop: TestShop,
  options: {
    subscription?: boolean;
    stripeStatus?: string;
    subscriptionId?: string;
    session?: FakeSession['status'] | 'missing';
  } = {},
): Promise<Billing> {
  const customer = fake.addCustomer(shop.id);
  customers.push(customer);
  const subscription = options.subscription === true ? fake.addSubscription(customer) : null;
  const session =
    options.session === undefined || options.session === 'missing' ? null : fake.addSession(customer, options.session);
  await insertSubscriptionRow(owner(), shop.id, {
    customerId: customer,
    subscriptionId: options.subscriptionId ?? subscription?.id ?? null,
    stripeStatus: options.stripeStatus ?? (subscription === null ? null : 'active'),
    planCode: subscription === null ? null : 'bottega',
    openCheckoutSessionId: options.session === 'missing' ? `cs_missing_${RUN}_${counter}` : (session?.id ?? null),
  });
  return { customer, subscription, session };
}

/** Lo stato del negozio letto dal proprietario nel momento di ogni annullamento e di ogni scadenza chiesti a Stripe. */
function observeStatusAtStripeCalls(shop: TestShop): { cancel: string[]; expire: string[] } {
  const seen = { cancel: [] as string[], expire: [] as string[] };
  const cancel = fake.subscriptionsApi.cancel;
  fake.subscriptionsApi.cancel = async (...args: Parameters<typeof cancel>) => {
    seen.cancel.push((await shopLifecycleOf(owner(), shop.id)).status);
    return cancel(...args);
  };
  const expire = fake.checkoutApi.sessions.expire;
  fake.checkoutApi.sessions.expire = async (...args: Parameters<typeof expire>) => {
    seen.expire.push((await shopLifecycleOf(owner(), shop.id)).status);
    return expire(...args);
  };
  return seen;
}

/** I nomi delle chiamate a Stripe, nell'ordine. */
const methods = () => fake.calls.map((call) => call.method);

/** L'ora del database. */
async function databaseNow(): Promise<Date> {
  return (await owner().query<{ now: Date }>('SELECT now() AS now')).rows[0]!.now;
}

const shopUrl = (shop: TestShop) => `${APP}/n/${shop.subdomain}`;
/**
 * Il giorno di keepUntil: il giorno di Roma di closed_at più closedRetentionDays giorni di calendario, come conta la
 * cancellazione (shops_to_purge e romeDayAfter del lavoro notturno). Non 30 × 24 ore: con il cambio dell'ora in mezzo un
 * negozio chiuso a tarda sera cadrebbe sul giorno dopo (correzione della revisione di ADM-T03, punto 2).
 */
function keepUntilOf(closedAt: Date): string {
  const [year, month, day] = romeToday(closedAt).split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + RETENTION_DAYS)).toISOString().slice(0, 10);
}

/** Nessuna email del pannello e nessuna altra email per gli utenti dati. */
async function expectNoEmails(list: readonly TestUser[]): Promise<void> {
  for (const user of list) expect(await queuedEmails(user.email), user.email).toEqual([]);
}

/** Il negozio è rimasto com'era: stesso ciclo di vita, nessuna riga di chiusura o riapertura, nessuna email. */
async function expectUntouched(shop: TestShop, before: ShopLifecycle, who: People | null): Promise<void> {
  expect(await shopLifecycleOf(owner(), shop.id)).toEqual(before);
  expect(await shopAudit(owner(), shop.id, ['shop_closed_by_admin', 'shop_reopened'])).toEqual([]);
  if (who !== null) await expectNoEmails([...who.owners, ...who.others]);
}

describe('closeShopFromPanel (ADM-012)', () => {
  it('ADM-012 ADM-010: un negozio trial senza Stripe passa a closed con closed_at, senza chiamate a Stripe; shop_closed_by_admin con il motivo; email shop-closed a ogni titolare attivo con { shopName, keepUntil, shopUrl } e senza il motivo', async () => {
    const admin = await newAdmin('chiudi-prova');
    const shop = await newShop();
    const who = await people(shop);

    const before = await databaseNow();
    expect(await closeShopFromPanel(admin.id, shop.id, REASON)).toEqual({ ok: true, emailsQueued: true });
    const after = await databaseNow();
    const lifecycle = await shopLifecycleOf(owner(), shop.id);
    expect(lifecycle.status).toBe('closed');
    expect(lifecycle.closed_at!.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(lifecycle.closed_at!.getTime()).toBeLessThanOrEqual(after.getTime());
    expect(lifecycle.status_changed_at.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(fake.calls).toEqual([]);

    expect(await shopAudit(owner(), shop.id, ['shop_closed_by_admin'])).toEqual([
      expect.objectContaining({
        actor_type: 'admin',
        actor_user_id: admin.id,
        object_type: 'shop',
        object_id: shop.id,
        after: expect.objectContaining({ reason: REASON }),
      }),
    ]);

    for (const user of who.owners) {
      const emails = await queuedEmails(user.email);
      expect(emails, user.email).toEqual([
        {
          to: user.email,
          template: 'shop-closed',
          data: { shopName: shop.name, keepUntil: keepUntilOf(lifecycle.closed_at!), shopUrl: shopUrl(shop) },
        },
      ]);
      expect(JSON.stringify(emails), 'il motivo resta solo nel registro').not.toContain(REASON);
    }
    await expectNoEmails(who.others);
  });

  it('ADM-012: un negozio active con abbonamento: subscriptions.cancel con l’id dell’abbonamento mentre il negozio è ancora aperto, poi closed, poi billing.sync { customerId, force: true }', async () => {
    const admin = await newAdmin('chiudi-attivo');
    const shop = await newShop();
    await setShopLifecycle(owner(), shop.id, { status: 'active' });
    const { customer, subscription } = await billing(shop, { subscription: true });
    const seen = observeStatusAtStripeCalls(shop);

    expect(await closeShopFromPanel(admin.id, shop.id, REASON)).toEqual({ ok: true, emailsQueued: true });
    expect(fake.callsOf('subscriptions.cancel').map((args) => args[0])).toEqual([subscription!.id]);
    expect(seen.cancel, 'all’annullamento il negozio non è ancora chiuso').toEqual(['active']);
    expect(subscription!.status).toBe('canceled');
    expect((await shopLifecycleOf(owner(), shop.id)).status).toBe('closed');
    expect(await billingSyncJobs(jobs(), customer)).toEqual([
      expect.objectContaining({ data: { customerId: customer, force: true }, singleton_key: customer }),
    ]);
    expect(await shopAudit(owner(), shop.id, ['shop_closed_by_admin'])).toHaveLength(1);
  });

  it.each([
    ['«già annullato» (annullato su Stripe da un altro processo)', 'already'],
    ['resource_missing (abbonamento che Stripe non conosce)', 'missing'],
  ] as const)(
    'ADM-012: con subscriptions.cancel che risponde %s il negozio viene chiuso comunque',
    async (_label, kind) => {
      const admin = await newAdmin(`chiudi-${kind}`);
      const shop = await newShop();
      await setShopLifecycle(owner(), shop.id, { status: 'active' });
      const { customer, subscription } =
        kind === 'missing'
          ? await billing(shop, { stripeStatus: 'active', subscriptionId: `sub_missing_${RUN}_${counter}` })
          : await billing(shop, { subscription: true });
      if (kind === 'already') subscription!.status = 'canceled';

      expect(await closeShopFromPanel(admin.id, shop.id, REASON)).toEqual({ ok: true, emailsQueued: true });
      expect(fake.callsOf('subscriptions.cancel'), 'l’annullamento è stato chiesto').toHaveLength(1);
      expect((await shopLifecycleOf(owner(), shop.id)).status).toBe('closed');
      expect(await shopAudit(owner(), shop.id, ['shop_closed_by_admin'])).toHaveLength(1);
      expect(await billingSyncJobs(jobs(), customer)).toHaveLength(1);
    },
  );

  it.each(['canceled', 'incomplete_expired'] as const)(
    'ADM-012: con stripe_status %s nel database subscriptions.cancel non si chiama e il negozio viene chiuso',
    async (stripeStatus) => {
      const admin = await newAdmin('chiudi-finale');
      const shop = await newShop();
      const { customer } = await billing(shop, { subscription: true, stripeStatus });

      expect(await closeShopFromPanel(admin.id, shop.id, REASON)).toEqual({ ok: true, emailsQueued: true });
      expect(fake.callsOf('subscriptions.cancel')).toEqual([]);
      expect((await shopLifecycleOf(owner(), shop.id)).status).toBe('closed');
      expect(await billingSyncJobs(jobs(), customer)).toHaveLength(1);
    },
  );

  it('ADM-012: con subscriptions.cancel che fallisce per un altro errore il negozio resta active: STRIPE_UNAVAILABLE, senza riga di registro, email né billing.sync', async () => {
    const admin = await newAdmin('chiudi-errore');
    const shop = await newShop();
    await setShopLifecycle(owner(), shop.id, { status: 'active' });
    const who = await people(shop);
    const { customer, subscription } = await billing(shop, { subscription: true });
    fake.cancelError = stripeError('api_connection_error');
    const before = await shopLifecycleOf(owner(), shop.id);

    expect(await closeShopFromPanel(admin.id, shop.id, REASON)).toEqual({ ok: false, code: 'STRIPE_UNAVAILABLE' });
    expect(fake.callsOf('subscriptions.cancel')).toHaveLength(1);
    expect(subscription!.status).toBe('active');
    await expectUntouched(shop, before, who);
    expect(await billingSyncJobs(jobs(), customer)).toEqual([]);
  });

  it('ADM-012: con una sessione di Checkout ancora open la chiusura la rilegge e la fa scadere prima di annullare l’abbonamento e prima di admin_close_shop', async () => {
    const admin = await newAdmin('chiudi-sessione');
    const shop = await newShop();
    await setShopLifecycle(owner(), shop.id, { status: 'active' });
    const { customer, subscription, session } = await billing(shop, { subscription: true, session: 'open' });
    const seen = observeStatusAtStripeCalls(shop);

    expect(await closeShopFromPanel(admin.id, shop.id, REASON)).toEqual({ ok: true, emailsQueued: true });
    expect(
      methods().filter((method) =>
        ['checkout.sessions.retrieve', 'checkout.sessions.expire', 'subscriptions.cancel'].includes(method),
      ),
    ).toEqual(['checkout.sessions.retrieve', 'checkout.sessions.expire', 'subscriptions.cancel']);
    expect(fake.callsOf('checkout.sessions.expire')).toEqual([[session!.id]]);
    expect(seen.expire, 'alla scadenza il negozio non è ancora chiuso').toEqual(['active']);
    expect(seen.cancel).toEqual(['active']);
    expect(session!.status).toBe('expired');
    expect(subscription!.status).toBe('canceled');
    expect((await shopLifecycleOf(owner(), shop.id)).status).toBe('closed');
    expect(await billingSyncJobs(jobs(), customer)).toHaveLength(1);
  });

  it('ADM-012: un Checkout abbandonato (sessione open senza abbonamento) si fa scadere e il negozio trial si chiude, con billing.sync per il cliente', async () => {
    const admin = await newAdmin('chiudi-abband');
    const shop = await newShop();
    const { customer, session } = await billing(shop, { session: 'open' });
    const seen = observeStatusAtStripeCalls(shop);

    expect(await closeShopFromPanel(admin.id, shop.id, REASON)).toEqual({ ok: true, emailsQueued: true });
    expect(fake.callsOf('checkout.sessions.expire')).toEqual([[session!.id]]);
    expect(seen.expire).toEqual(['trial']);
    expect(fake.callsOf('subscriptions.cancel')).toEqual([]);
    expect((await shopLifecycleOf(owner(), shop.id)).status).toBe('closed');
    expect(await billingSyncJobs(jobs(), customer)).toHaveLength(1);
  });

  it.each(['expired', 'complete', 'missing'] as const)(
    'ADM-012: con una sessione di Checkout %s la chiusura non chiama checkout.sessions.expire e chiude comunque',
    async (status) => {
      const admin = await newAdmin(`chiudi-cs-${status.slice(0, 4)}`);
      const shop = await newShop();
      await billing(shop, { session: status });

      expect(await closeShopFromPanel(admin.id, shop.id, REASON)).toEqual({ ok: true, emailsQueued: true });
      expect(fake.callsOf('checkout.sessions.retrieve')).toHaveLength(1);
      expect(fake.callsOf('checkout.sessions.expire')).toEqual([]);
      expect((await shopLifecycleOf(owner(), shop.id)).status).toBe('closed');
    },
  );

  it('ADM-012: un errore nella rilettura della sessione (diverso da resource_missing) lascia il negozio com’era e non annulla l’abbonamento: STRIPE_UNAVAILABLE', async () => {
    const admin = await newAdmin('chiudi-cs-err');
    const shop = await newShop();
    await setShopLifecycle(owner(), shop.id, { status: 'active' });
    const who = await people(shop);
    const { customer, subscription } = await billing(shop, { subscription: true, session: 'open' });
    fake.sessionRetrieveError = stripeError('api_connection_error');
    const before = await shopLifecycleOf(owner(), shop.id);

    expect(await closeShopFromPanel(admin.id, shop.id, REASON)).toEqual({ ok: false, code: 'STRIPE_UNAVAILABLE' });
    expect(fake.callsOf('subscriptions.cancel'), 'l’abbonamento non si annulla').toEqual([]);
    expect(fake.callsOf('checkout.sessions.expire')).toEqual([]);
    expect(subscription!.status).toBe('active');
    await expectUntouched(shop, before, who);
    expect(await billingSyncJobs(jobs(), customer)).toEqual([]);
  });

  it.each([
    ['vuoto', ''],
    ['di 5 caratteri', 'breve'],
    ['di 9 caratteri', 'Nove car.'],
    ['di 5 caratteri con spazi ai lati', '      corto      '],
    ['di 501 caratteri', 'x'.repeat(501)],
  ] as const)(
    'ADM-012: un motivo %s (fuori da 10–500 caratteri) → INVALID_REASON senza toccare nulla',
    async (_label, reason) => {
      const admin = await newAdmin('chiudi-motivo');
      const shop = await newShop();
      await setShopLifecycle(owner(), shop.id, { status: 'active' });
      const { customer } = await billing(shop, { subscription: true });
      const before = await shopLifecycleOf(owner(), shop.id);

      expect(await closeShopFromPanel(admin.id, shop.id, reason)).toEqual({ ok: false, code: 'INVALID_REASON' });
      expect(fake.calls).toEqual([]);
      await expectUntouched(shop, before, null);
      expect(await billingSyncJobs(jobs(), customer)).toEqual([]);
    },
  );

  it('ADM-012: un negozio già closed → ALREADY_CLOSED senza cambiare closed_at; un negozio sconosciuto → SHOP_NOT_FOUND', async () => {
    const admin = await newAdmin('chiudi-gia');
    const shop = await newShop('closed');
    await setShopLifecycle(owner(), shop.id, { closed_at: 2 * DAY_SECONDS });
    const who = await people(shop);
    const before = await shopLifecycleOf(owner(), shop.id);

    expect(await closeShopFromPanel(admin.id, shop.id, REASON)).toEqual({ ok: false, code: 'ALREADY_CLOSED' });
    await expectUntouched(shop, before, who);
    expect(await closeShopFromPanel(admin.id, randomUUID(), REASON)).toEqual({ ok: false, code: 'SHOP_NOT_FOUND' });
  });

  it('ADM-012: senza la chiave Stripe un negozio con un abbonamento da annullare non si chiude: BILLING_NOT_CONFIGURED', async () => {
    const admin = await newAdmin('chiudi-nokey');
    const shop = await newShop();
    await setShopLifecycle(owner(), shop.id, { status: 'active' });
    const { customer } = await billing(shop, { subscription: true });
    stripeState.current = null;
    const before = await shopLifecycleOf(owner(), shop.id);

    expect(await closeShopFromPanel(admin.id, shop.id, REASON)).toEqual({ ok: false, code: 'BILLING_NOT_CONFIGURED' });
    await expectUntouched(shop, before, null);
    expect(await billingSyncJobs(jobs(), customer)).toEqual([]);
  });

  it('ADM-012 00§4.2: se le email non si accodano il negozio resta chiuso con la sua riga di registro, emailsQueued è false e il log non ha gli indirizzi', async () => {
    const admin = await newAdmin('chiudi-coda');
    const shop = await newShop();
    const who = await people(shop);
    vi.spyOn(await getAppBoss(), 'send').mockRejectedValue(new Error(`${CAUSE} (${who.owners[0]!.email})`));

    const { result, logged } = await captureConsole(() => closeShopFromPanel(admin.id, shop.id, REASON));
    expect(result).toEqual({ ok: true, emailsQueued: false });
    vi.restoreAllMocks();
    expect((await shopLifecycleOf(owner(), shop.id)).status).toBe('closed');
    expect(await shopAudit(owner(), shop.id, ['shop_closed_by_admin'])).toHaveLength(1);
    await expectNoEmails(who.owners);
    const log = logged.all.join('\n').toLowerCase();
    for (const user of [...who.owners, ...who.others]) {
      expect(log, 'nessuna riga con un indirizzo').not.toContain(user.email);
    }
  });
});

describe('admin_close_shop e admin_reopen_shop da app_user (ADM-012, NEG-006)', () => {
  it('ADM-012 NEG-006: con l’amministratore nel contesto del negozio: motivo sotto i 10 caratteri dopo btrim → 22023, negozio già closed o non riapribile → 55000, negozio sconosciuto → P0002', async () => {
    const admin = await newAdmin('fn-codici');
    const open = await newShop();
    const closed = await newShop('closed');
    const old = await newShop('closed');
    await setShopLifecycle(owner(), old.id, { closed_at: 31 * DAY_SECONDS });
    const unknown = randomUUID();
    const close = 'SELECT public.admin_close_shop($1::uuid, $2::text)';
    const reopen = 'SELECT public.admin_reopen_shop($1::uuid)';
    const as = (shopId: string) => ({ userId: admin.id, shopId });

    expect(await sqlStateOf(app(), as(open.id), close, [open.id, '   nove car   ']), 'motivo corto').toBe('22023');
    expect(await sqlStateOf(app(), as(open.id), close, [open.id, REASON]), 'chiusura ammessa').toBeNull();
    expect(await sqlStateOf(app(), as(closed.id), close, [closed.id, REASON]), 'già closed').toBe('55000');
    expect(await sqlStateOf(app(), as(open.id), reopen, [open.id]), 'riapertura di un negozio aperto').toBe('55000');
    expect(await sqlStateOf(app(), as(old.id), reopen, [old.id]), 'oltre la conservazione').toBe('55000');
    expect(await sqlStateOf(app(), as(closed.id), reopen, [closed.id]), 'riapertura ammessa').toBeNull();
    expect(await sqlStateOf(app(), as(unknown), close, [unknown, REASON]), 'chiusura, sconosciuto').toBe('P0002');
    expect(await sqlStateOf(app(), as(unknown), reopen, [unknown]), 'riapertura, sconosciuto').toBe('P0002');
    // Le prove girano in transazioni annullate: nulla è cambiato.
    expect((await shopLifecycleOf(owner(), open.id)).status).toBe('trial');
    expect((await shopLifecycleOf(owner(), closed.id)).status).toBe('closed');
  });
});

describe('reopenShopFromPanel (ADM-012)', () => {
  it('ADM-012 ADM-013 ADM-010: un negozio chiuso da suspended, entro la conservazione, torna trial con closed_at nullo e reopened_at = now(); tolleranza, sospensione e avvisi azzerati; shop_reopened; email shop-reopened ai titolari attivi; billing.sync forzato, senza chiamate a Stripe', async () => {
    const admin = await newAdmin('riapri');
    const shop = await newShop();
    const who = await people(shop);
    const customer = `cus_adm3_${RUN}_riapri`;
    customers.push(customer);
    await insertSubscriptionRow(owner(), shop.id, {
      customerId: customer,
      subscriptionId: `sub_adm3_${RUN}_riapri`,
      stripeStatus: 'canceled',
      planCode: 'bottega',
    });
    await setShopLifecycle(owner(), shop.id, {
      status: 'closed',
      closed_at: 5 * DAY_SECONDS,
      status_changed_at: 5 * DAY_SECONDS,
      grace_started_at: 30 * DAY_SECONDS,
      suspended_at: 20 * DAY_SECONDS,
      failure_reminder_sent_at: 25 * DAY_SECONDS,
      trial_inactivity_warned_at: 6 * DAY_SECONDS,
      purge_notice_sent_at: DAY_SECONDS,
    });

    const before = await databaseNow();
    expect(await reopenShopFromPanel(admin.id, shop.id)).toEqual({ ok: true, emailsQueued: true });
    const after = await databaseNow();
    const lifecycle = await shopLifecycleOf(owner(), shop.id);
    expect(lifecycle).toMatchObject({
      status: 'trial',
      closed_at: null,
      grace_started_at: null,
      suspended_at: null,
      failure_reminder_sent_at: null,
      trial_inactivity_warned_at: null,
      purge_notice_sent_at: null,
    });
    expect(lifecycle.reopened_at!.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(lifecycle.reopened_at!.getTime()).toBeLessThanOrEqual(after.getTime());
    expect(lifecycle.status_changed_at.getTime()).toBeGreaterThanOrEqual(before.getTime());

    expect(await shopAudit(owner(), shop.id, ['shop_reopened'])).toEqual([
      expect.objectContaining({
        actor_type: 'admin',
        actor_user_id: admin.id,
        object_type: 'shop',
        object_id: shop.id,
      }),
    ]);
    for (const user of who.owners) {
      expect(await queuedEmails(user.email), user.email).toEqual([
        { to: user.email, template: 'shop-reopened', data: { shopName: shop.name, shopUrl: shopUrl(shop) } },
      ]);
    }
    await expectNoEmails(who.others);
    expect(await billingSyncJobs(jobs(), customer)).toEqual([
      expect.objectContaining({ data: { customerId: customer, force: true }, singleton_key: customer }),
    ]);
    expect(fake.calls).toEqual([]);
  });

  it('ADM-012: chiuso dal pannello e poi riaperto, il negozio torna trial; una nuova chiusura riscrive closed_at', async () => {
    const admin = await newAdmin('riapri-giro');
    const shop = await newShop();
    expect(await closeShopFromPanel(admin.id, shop.id, REASON)).toMatchObject({ ok: true });
    const firstClosedAt = (await shopLifecycleOf(owner(), shop.id)).closed_at!;
    expect(await reopenShopFromPanel(admin.id, shop.id)).toMatchObject({ ok: true });
    expect(await shopLifecycleOf(owner(), shop.id)).toMatchObject({ status: 'trial', closed_at: null });
    expect(await closeShopFromPanel(admin.id, shop.id, REASON)).toMatchObject({ ok: true });
    const second = await shopLifecycleOf(owner(), shop.id);
    expect(second.status).toBe('closed');
    expect(second.closed_at!.getTime()).toBeGreaterThanOrEqual(firstClosedAt.getTime());
    expect(second.reopened_at, 'la data della riapertura resta').not.toBeNull();
    expect(
      (await shopAudit(owner(), shop.id, ['shop_closed_by_admin', 'shop_reopened'])).map((row) => row.action),
    ).toEqual(['shop_closed_by_admin', 'shop_reopened', 'shop_closed_by_admin']);
  });

  it.each([
    ['chiuso da 31 giorni, oltre la conservazione', { status: 'closed', closed_at: 31 * DAY_SECONDS }],
    [
      'con purge_requested_at impostato',
      { status: 'closed', closed_at: 5 * DAY_SECONDS, purge_requested_at: DAY_SECONDS },
    ],
    ['non closed (trial)', { status: 'trial' }],
    ['non closed (active)', { status: 'active' }],
  ] as const)(
    'ADM-012: un negozio %s non si riapre: NOT_REOPENABLE, senza cambiamenti né email',
    async (_label, change) => {
      const admin = await newAdmin('riapri-no');
      const shop = await newShop();
      await setShopLifecycle(owner(), shop.id, change);
      const who = await people(shop);
      const before = await shopLifecycleOf(owner(), shop.id);

      expect(await reopenShopFromPanel(admin.id, shop.id)).toEqual({ ok: false, code: 'NOT_REOPENABLE' });
      await expectUntouched(shop, before, who);
      expect(fake.calls).toEqual([]);
    },
  );

  it('ADM-012: un negozio sconosciuto → SHOP_NOT_FOUND', async () => {
    const admin = await newAdmin('riapri-ignoto');
    expect(await reopenShopFromPanel(admin.id, randomUUID())).toEqual({ ok: false, code: 'SHOP_NOT_FOUND' });
  });

  it('ADM-012 00§4.2: se le email non si accodano il negozio resta riaperto, emailsQueued è false e il log non ha gli indirizzi', async () => {
    const admin = await newAdmin('riapri-coda');
    const shop = await newShop('closed');
    const who = await people(shop);
    vi.spyOn(await getAppBoss(), 'send').mockRejectedValue(new Error(`${CAUSE} (${who.owners[0]!.email})`));

    const { result, logged } = await captureConsole(() => reopenShopFromPanel(admin.id, shop.id));
    expect(result).toEqual({ ok: true, emailsQueued: false });
    vi.restoreAllMocks();
    expect((await shopLifecycleOf(owner(), shop.id)).status).toBe('trial');
    expect(await shopAudit(owner(), shop.id, ['shop_reopened'])).toHaveLength(1);
    await expectNoEmails(who.owners);
    const log = logged.all.join('\n').toLowerCase();
    for (const user of [...who.owners, ...who.others]) {
      expect(log, 'nessuna riga con un indirizzo').not.toContain(user.email);
    }
  });
});

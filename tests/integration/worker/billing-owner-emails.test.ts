import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { runBillingSync, type BillingSyncDeps } from '@/server/billing/sync';
import { closeDb } from '@/server/db/client';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { addShopMember, addShopOwner, createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';
import { FakeStripe } from '../../fixtures/stripe-fake';

// Le email ai titolari dalla sincronizzazione (05 BIL-010, BIL-011, BIL-014 e §Lavoro `billing.sync`, passi 4 e 6;
// note del piano di BIL-T07, «Scelte del piano»). runBillingSync gira con il pool del processo, app_worker, sul database
// vero; il client Stripe è quello finto e pg-boss è finta (raccoglie gli invii). Ogni prova prepara lo stato del negozio
// con il proprietario (stato, grace_started_at, date di pagamento: il tempo si sposta retrodatando le righe, 00 §5) e un
// abbonamento finto, poi fa una sincronizzazione forzata, come quelle che accoda billing.sweep ogni ora.
// Il contratto: dopo il commit billing.sync accoda un'email per ciascun titolare attivo (mai a responsabili, contabili o
// titolari disattivati), con i dati { shopName, billingUrl } (il collegamento alla pagina Abbonamento del negozio su
// app, https://app.<dominio>/n/<slug>/abbonamento, o http://app.localhost:3000/… in sviluppo) e, per le due email della
// tolleranza, suspendsAt (ISO, grace_started_at + graceDays):
// - payment-failed entrando in payment_failed, una volta sola;
// - payment-failed-reminder quando il negozio resta in payment_failed, failure_reminder_sent_at è nullo e mancano 2
//   giorni o meno alla sospensione; la sincronizzazione imposta failure_reminder_sent_at, e l'avviso non si ripete;
// - shop-suspended entrando in suspended, sia alla fine della tolleranza sia con l'abbonamento unpaid, una volta sola:
//   le sincronizzazioni forzate che billing.sweep accoda ogni ora per i negozi sospesi non la ripetono;
// - payment-restored tornando ad active da payment_failed o da suspended; mai arrivando ad active da trial (il primo
//   pagamento) o da payment_processing (un addebito SEPA confermato): correzione 1 della quarta revisione.
// Un'email che non si accoda non annulla la sincronizzazione: lo stato resta salvato. Negozi, utenti e clienti portano un
// suffisso casuale di questo file e si cancellano alla fine.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const ADMIN = 'avvisi-bilt07@example.com';
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const OWNER_TEMPLATES = ['payment-failed', 'payment-failed-reminder', 'shop-suspended', 'payment-restored'];
const shops: TestShop[] = [];
const users: TestUser[] = [];
let counter = 0;

afterAll(async () => {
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

interface Sent {
  name: string;
  data: Record<string, unknown>;
}

function fakeBoss(options: { failEmails?: boolean } = {}) {
  const sent: Sent[] = [];
  return {
    sent,
    send: async (name: string, data: object) => {
      if (options.failEmails === true && name === 'email.send') throw new Error('coda non raggiungibile');
      sent.push({ name, data: data as Record<string, unknown> });
      return `job-${sent.length}`;
    },
  };
}

type Boss = ReturnType<typeof fakeBoss>;

/** Le email ai titolari accodate: modello, destinatario e dati. */
function ownerEmails(boss: Boss) {
  return boss.sent
    .filter((job) => job.name === 'email.send' && OWNER_TEMPLATES.includes(String(job.data.template)))
    .map((job) => ({ template: job.data.template, to: job.data.to, data: job.data.data }));
}

interface Setup {
  shop: TestShop;
  titolari: TestUser[];
  customerId: string;
  boss: Boss;
  sync(): ReturnType<typeof runBillingSync>;
}

/**
 * Un negozio con due titolari attivi, un titolare disattivato, un responsabile e un contabile; la riga di subscriptions
 * con le date di pagamento date; lo stato e la tolleranza dati; su Stripe un abbonamento con lo stato dato.
 */
async function setup(options: {
  shopStatus: 'trial' | 'active' | 'payment_processing' | 'payment_failed' | 'suspended';
  graceStartedAt?: Date | null;
  reminderSentAt?: Date | null;
  subscriptionStatus: 'active' | 'past_due' | 'unpaid';
  lastPaidAt?: Date | null;
  lastFailedAt?: Date | null;
  failEmails?: boolean;
}): Promise<Setup> {
  counter += 1;
  const shop = await createTestShop(owner(), `oe-${counter}`, { name: `Negozio email ${counter}` });
  shops.push(shop);
  const titolari: TestUser[] = [];
  for (const label of ['t1', 't2']) {
    const user = await createTestUser(owner(), `oe${counter}-${label}`);
    users.push(user);
    titolari.push(user);
    await addShopOwner(owner(), shop.id, user.id);
  }
  for (const [label, role, active] of [
    ['td', 'owner', false],
    ['re', 'manager', true],
    ['co', 'accountant', true],
  ] as const) {
    const user = await createTestUser(owner(), `oe${counter}-${label}`);
    users.push(user);
    await addShopMember(owner(), shop.id, user.id, role, { active });
  }

  const customerId = `cus_bilt07_mail_${RUN}_${counter}`;
  await owner().query(
    `INSERT INTO public.subscriptions (shop_id, stripe_customer_id, last_paid_at, last_payment_failed_at)
     VALUES ($1::uuid, $2, $3, $4)`,
    [shop.id, customerId, options.lastPaidAt ?? null, options.lastFailedAt ?? null],
  );
  await owner().query(
    `UPDATE public.shops SET status = $2, grace_started_at = $3, failure_reminder_sent_at = $4,
            suspended_at = CASE WHEN $2 = 'suspended' THEN now() ELSE NULL END, status_changed_at = now()
      WHERE id = $1::uuid`,
    [shop.id, options.shopStatus, options.graceStartedAt ?? null, options.reminderSentAt ?? null],
  );

  const stripe = new FakeStripe();
  stripe.addCustomer(customerId, shop.id);
  stripe.addInvoice({
    id: `in_bilt07_${counter}`,
    customer: customerId,
    status: options.subscriptionStatus === 'active' ? 'paid' : 'open',
    amountPaid: options.subscriptionStatus === 'active' ? 4900 : 0,
    ...(options.subscriptionStatus === 'active' ? { paidAt: new Date(Date.now() - HOUR) } : {}),
    paymentIntent: {
      id: `pi_bilt07_${counter}`,
      status: options.subscriptionStatus === 'active' ? 'succeeded' : 'requires_payment_method',
      paymentStatus: options.subscriptionStatus === 'active' ? 'paid' : 'open',
    },
  });
  stripe.addSubscription({
    id: `sub_bilt07_${counter}`,
    customer: customerId,
    status: options.subscriptionStatus,
    created: new Date(Date.now() - 40 * DAY),
    latestInvoice: `in_bilt07_${counter}`,
    items: [
      {
        id: `si_bilt07_${counter}`,
        product: 'prod_bottega',
        metadataCode: 'bottega',
        lookupKey: 'plan_bottega_monthly',
      },
    ],
  });
  const boss = fakeBoss({ failEmails: options.failEmails });
  const deps: BillingSyncDeps = { stripe, boss, adminAlertEmail: ADMIN };
  return { shop, titolari, customerId, boss, sync: () => runBillingSync(deps, { customerId, force: true }) };
}

async function shopRow(shopId: string) {
  const result = await owner().query<{
    status: string;
    grace_started_at: Date | null;
    failure_reminder_sent_at: Date | null;
  }>('SELECT status, grace_started_at, failure_reminder_sent_at FROM public.shops WHERE id = $1::uuid', [shopId]);
  return result.rows[0]!;
}

const billingUrlOf = (shop: TestShop) =>
  expect.stringMatching(new RegExp(`^https?://app\\.[^/]+/n/${shop.subdomain}/abbonamento$`));

/** Le email attese, una per titolare attivo, in ordine di indirizzo. */
function expected(setupResult: Setup, template: string, data: Record<string, unknown>) {
  return [...setupResult.titolari]
    .sort((a, b) => a.email.localeCompare(b.email))
    .map((user) => ({ template, to: user.email, data }));
}

const sortedByTo = <T extends { to: unknown }>(rows: T[]) =>
  [...rows].sort((a, b) => String(a.to).localeCompare(String(b.to)));

describe('email ai titolari da billing.sync (BIL-010, BIL-011, BIL-014)', () => {
  it('BIL-010: entrando in payment_failed ogni titolare attivo riceve l’email con la data di sospensione e il collegamento all’abbonamento, una volta sola', async () => {
    const s = await setup({ shopStatus: 'active', subscriptionStatus: 'past_due' });
    await s.sync();
    const row = await shopRow(s.shop.id);
    expect(row.status).toBe('payment_failed');
    const suspendsAt = new Date(row.grace_started_at!.getTime() + 7 * DAY).toISOString();
    expect(sortedByTo(ownerEmails(s.boss))).toEqual(
      expected(s, 'payment-failed', { shopName: s.shop.name, suspendsAt, billingUrl: billingUrlOf(s.shop) }),
    );

    s.boss.sent.length = 0;
    await s.sync();
    expect((await shopRow(s.shop.id)).status).toBe('payment_failed');
    expect(ownerEmails(s.boss)).toEqual([]);
  });

  it('BIL-010: a 2 giorni o meno dalla sospensione parte il secondo avviso, una volta sola, e failure_reminder_sent_at si imposta', async () => {
    const graceStartedAt = new Date(Date.now() - 5 * DAY - HOUR);
    const s = await setup({
      shopStatus: 'payment_failed',
      graceStartedAt,
      subscriptionStatus: 'past_due',
      lastFailedAt: graceStartedAt,
    });
    await s.sync();
    const row = await shopRow(s.shop.id);
    expect(row.status).toBe('payment_failed');
    expect(row.failure_reminder_sent_at).not.toBeNull();
    const suspendsAt = new Date(graceStartedAt.getTime() + 7 * DAY).toISOString();
    expect(sortedByTo(ownerEmails(s.boss))).toEqual(
      expected(s, 'payment-failed-reminder', { shopName: s.shop.name, suspendsAt, billingUrl: billingUrlOf(s.shop) }),
    );

    s.boss.sent.length = 0;
    await s.sync();
    expect(ownerEmails(s.boss)).toEqual([]);
  });

  it('BIL-010: a più di 2 giorni dalla sospensione il secondo avviso non parte', async () => {
    const graceStartedAt = new Date(Date.now() - 4 * DAY);
    const s = await setup({
      shopStatus: 'payment_failed',
      graceStartedAt,
      subscriptionStatus: 'past_due',
      lastFailedAt: graceStartedAt,
    });
    await s.sync();
    expect((await shopRow(s.shop.id)).failure_reminder_sent_at).toBeNull();
    expect(ownerEmails(s.boss)).toEqual([]);
  });

  it('BIL-011: alla fine della tolleranza il negozio passa a suspended e ogni titolare attivo riceve l’email della sospensione, una volta sola', async () => {
    const graceStartedAt = new Date(Date.now() - 7 * DAY - HOUR);
    const s = await setup({
      shopStatus: 'payment_failed',
      graceStartedAt,
      reminderSentAt: new Date(Date.now() - 2 * DAY),
      subscriptionStatus: 'past_due',
      lastFailedAt: graceStartedAt,
    });
    await s.sync();
    expect((await shopRow(s.shop.id)).status).toBe('suspended');
    expect(sortedByTo(ownerEmails(s.boss))).toEqual(
      expected(s, 'shop-suspended', { shopName: s.shop.name, billingUrl: billingUrlOf(s.shop) }),
    );

    // Correzione 9 della terza revisione: la sincronizzazione forzata del giro orario successivo lascia il negozio
    // suspended e non manda di nuovo l'email.
    s.boss.sent.length = 0;
    await s.sync();
    expect((await shopRow(s.shop.id)).status).toBe('suspended');
    expect(ownerEmails(s.boss)).toEqual([]);
  });

  it('BIL-011: con l’abbonamento unpaid un negozio active passa a suspended e ogni titolare attivo riceve l’email della sospensione, una volta sola (correzione 1 della seconda revisione, 9 della terza)', async () => {
    const s = await setup({
      shopStatus: 'active',
      subscriptionStatus: 'unpaid',
      lastPaidAt: new Date(Date.now() - 40 * DAY),
      lastFailedAt: new Date(Date.now() - 2 * DAY),
    });
    await s.sync();
    expect((await shopRow(s.shop.id)).status).toBe('suspended');
    expect(sortedByTo(ownerEmails(s.boss))).toEqual(
      expected(s, 'shop-suspended', { shopName: s.shop.name, billingUrl: billingUrlOf(s.shop) }),
    );

    s.boss.sent.length = 0;
    await s.sync();
    expect((await shopRow(s.shop.id)).status).toBe('suspended');
    expect(ownerEmails(s.boss)).toEqual([]);
  });

  it.each(['payment_failed', 'suspended'] as const)(
    'BIL-014: tornando ad active da %s ogni titolare attivo riceve l’email del pagamento tornato a posto',
    async (shopStatus) => {
      const s = await setup({
        shopStatus,
        graceStartedAt: new Date(Date.now() - 3 * DAY),
        subscriptionStatus: 'active',
        lastFailedAt: new Date(Date.now() - 3 * DAY),
        lastPaidAt: new Date(Date.now() - HOUR),
      });
      await s.sync();
      expect((await shopRow(s.shop.id)).status).toBe('active');
      expect(sortedByTo(ownerEmails(s.boss))).toEqual(
        expected(s, 'payment-restored', { shopName: s.shop.name, billingUrl: billingUrlOf(s.shop) }),
      );
    },
  );

  // Correzione 1 della quarta revisione: l'email «pagamento ricevuto» vale solo dopo un fallimento. Il primo pagamento
  // (da trial) e un addebito SEPA confermato (da payment_processing) portano il negozio ad active senza email.
  it.each(['trial', 'payment_processing'] as const)(
    'BIL-014: passando ad active da %s nessuna email ai titolari',
    async (shopStatus) => {
      const s = await setup({
        shopStatus,
        subscriptionStatus: 'active',
        lastPaidAt: new Date(Date.now() - HOUR),
      });
      await s.sync();
      expect((await shopRow(s.shop.id)).status).toBe('active');
      expect(ownerEmails(s.boss)).toEqual([]);
    },
  );

  it('BIL-010: un’email che non si accoda non annulla la sincronizzazione: lo stato resta salvato', async () => {
    const s = await setup({ shopStatus: 'active', subscriptionStatus: 'past_due', failEmails: true });
    const result = await s.sync();
    expect(result).toMatchObject({ outcome: 'synced', state: 'payment_failed' });
    expect((await shopRow(s.shop.id)).status).toBe('payment_failed');
  });
});

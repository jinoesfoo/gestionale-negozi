import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { runBillingSync, type BillingSyncDeps } from '@/server/billing/sync';
import { closeDb } from '@/server/db/client';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { createTestShop, deleteTestShops, setShopStatus, shopAudit, type TestShop } from '../../fixtures/shops';
import { FakeStripe, resourceMissing, stripeError } from '../../fixtures/stripe-fake';

// La sincronizzazione con Stripe, passi 0–8 di `billing.sync` (05 §Lavoro `billing.sync`; BIL-006, BIL-007, BIL-008,
// BIL-009, BIL-014, BIL-018, BIL-001 lato sincronizzazione; note del piano di BIL-T05). runBillingSync(deps,
// { customerId, force }) gira con il pool del processo, che in questo progetto è app_worker, sul database vero; il
// client Stripe è quello finto di tests/fixtures/stripe-fake.ts e pg-boss è finta (raccoglie gli invii: gli avvisi ad
// ADMIN_ALERT_EMAIL sono lavori email.send con il modello billing-alert). Il listino è quello di src/config/plans.ts
// (prodotti prod_bottega, prod_professionale, prod_whatsapp, prod_sito). Gli eventi si registrano come li registra il
// webhook (id, tipo e cliente, received_at di adesso): billing.events.retry, che prende solo le righe più vecchie di 5
// minuti, non li tocca. Negozi, eventi e clienti portano un suffisso casuale di questo file e si cancellano alla fine.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const ADMIN = 'avvisi-bilt05@example.com';
const DAY = 24 * 60 * 60 * 1000;
const shops: TestShop[] = [];
/** Gli inserimenti delle righe di stripe_events non ancora attesi (li attende sync()). */
const pendingInserts: Promise<unknown>[] = [];
let shopCounter = 0;
/** Un'etichetta breve per createTestShop (al più 12 caratteri fra a-z, 0-9 e «-»). */
const shopLabel = () => `bs-${(shopCounter += 1)}`;

afterAll(async () => {
  await owner().query('DELETE FROM public.stripe_events WHERE id LIKE $1', [`evt_bilt05_sync_${RUN}_%`]);
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await closeRolePools();
  await closeDb();
});

/** La pg-boss finta: raccoglie gli invii, con le opzioni. */
function fakeBoss() {
  const sent: { name: string; data: Record<string, unknown>; options?: Record<string, unknown> }[] = [];
  return {
    sent,
    send: async (name: string, data: object, options?: object) => {
      sent.push({
        name,
        data: data as Record<string, unknown>,
        ...(options === undefined ? {} : { options: options as Record<string, unknown> }),
      });
      return `job-${sent.length}`;
    },
  };
}

type Boss = ReturnType<typeof fakeBoss>;

/** I dati degli avvisi ad ADMIN_ALERT_EMAIL accodati. */
function alertData(boss: Boss): Record<string, unknown>[] {
  return boss.sent
    .filter((job) => job.name === 'email.send' && job.data.template === 'billing-alert')
    .map((job) => job.data.data as Record<string, unknown>);
}

/** I lavori billing.sync accodati dalla sincronizzazione, con dati e opzioni. */
function syncJobs(boss: Boss) {
  return boss.sent.filter((job) => job.name === 'billing.sync');
}

/** I tipi degli avvisi ad ADMIN_ALERT_EMAIL accodati (email.send con il modello billing-alert). */
function alerts(boss: Boss): string[] {
  return boss.sent
    .filter((job) => job.name === 'email.send' && job.data.template === 'billing-alert')
    .map((job) => {
      expect(job.data.to).toBe(ADMIN);
      return String((job.data.data as { kind: string }).kind);
    });
}

interface Scenario {
  shop: TestShop;
  customerId: string;
  stripe: FakeStripe;
  boss: Boss;
  deps: BillingSyncDeps;
  /** Registra un evento come il webhook (riga di stripe_events) e lo mette nel client finto. */
  event(
    tag: string,
    type: string,
    created: Date,
    object: Record<string, unknown>,
    previous?: Record<string, unknown>,
  ): string;
  sync(force?: boolean): ReturnType<typeof runBillingSync>;
  /** Una sincronizzazione forzata con il numero del nuovo tentativo di annullamento (correzione 5). */
  syncCancelAttempt(cancelAttempt: number): ReturnType<typeof runBillingSync>;
}

/**
 * Un negozio con il suo cliente Stripe (riga di subscriptions) e un abbonamento attivo sul piano bottega, con l'ultima
 * fattura pagata; il cliente su Stripe ha metadata.shop_id del negozio.
 */
async function scenario(tag: string, options: { status?: 'closed'; subscription?: boolean } = {}): Promise<Scenario> {
  const shop = await createTestShop(owner(), shopLabel());
  shops.push(shop);
  const customerId = `cus_bilt05_sync_${RUN}_${tag}`;
  await owner().query('INSERT INTO public.subscriptions (shop_id, stripe_customer_id) VALUES ($1::uuid, $2)', [
    shop.id,
    customerId,
  ]);
  if (options.status !== undefined) await setShopStatus(owner(), shop.id, options.status);
  const stripe = new FakeStripe();
  stripe.addCustomer(customerId, shop.id);
  if (options.subscription !== false) {
    stripe.addInvoice({
      id: `in_${tag}_0`,
      customer: customerId,
      status: 'paid',
      amountPaid: 4900,
      paidAt: new Date(Date.now() - 20 * DAY),
      paymentIntent: { id: `pi_${tag}_0`, status: 'succeeded', paymentStatus: 'paid' },
    });
    stripe.addSubscription({
      id: `sub_${tag}`,
      customer: customerId,
      status: 'active',
      created: new Date(Date.now() - 20 * DAY),
      latestInvoice: `in_${tag}_0`,
      items: [
        { id: `si_${tag}_plan`, product: 'prod_bottega', metadataCode: 'bottega', lookupKey: 'plan_bottega_monthly' },
      ],
    });
  }
  const boss = fakeBoss();
  const deps: BillingSyncDeps = { stripe, boss, adminAlertEmail: ADMIN };
  let counter = 0;
  return {
    shop,
    customerId,
    stripe,
    boss,
    deps,
    event(eventTag, type, created, object, previous) {
      counter += 1;
      const id = `evt_bilt05_sync_${RUN}_${tag}_${counter}_${eventTag}`;
      stripe.addEvent({ id, type, created, object, previousAttributes: previous });
      pendingInserts.push(
        owner().query('INSERT INTO public.stripe_events (id, type, customer_id) VALUES ($1, $2, $3)', [
          id,
          type,
          customerId,
        ]),
      );
      return id;
    },
    async sync(force = false) {
      await Promise.all(pendingInserts.splice(0));
      return runBillingSync(deps, { customerId, force });
    },
    async syncCancelAttempt(cancelAttempt) {
      await Promise.all(pendingInserts.splice(0));
      return runBillingSync(deps, { customerId, force: true, cancelAttempt });
    },
  };
}

async function shopState(shopId: string) {
  const result = await owner().query<{
    status: string;
    grace_started_at: Date | null;
    suspended_at: Date | null;
    closed_at: Date | null;
  }>('SELECT status, grace_started_at, suspended_at, closed_at FROM public.shops WHERE id = $1::uuid', [shopId]);
  return result.rows[0]!;
}

async function subscriptionOf(shopId: string) {
  const result = await owner().query<{
    stripe_subscription_id: string | null;
    stripe_status: string | null;
    plan_code: string | null;
    current_period_end: Date | null;
    cancel_at_period_end: boolean;
    last_paid_at: Date | null;
    last_payment_failed_at: Date | null;
    latest_payment_processing: boolean;
    open_checkout_session_id: string | null;
  }>('SELECT * FROM public.subscriptions WHERE shop_id = $1::uuid', [shopId]);
  return result.rows[0]!;
}

async function eventOf(id: string) {
  const result = await owner().query<{
    processed_at: Date | null;
    attempts: number;
    error: string | null;
    invoice_id: string | null;
    charge_id: string | null;
    created_at_stripe: Date | null;
    paid_at: Date | null;
    failed_at: Date | null;
    dispute_id: string | null;
    amount_cents: number | null;
  }>('SELECT * FROM public.stripe_events WHERE id = $1', [id]);
  return result.rows[0]!;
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

const ago = (ms: number) => new Date(Date.now() - ms);

describe('billing.sync: stato, abbonamento e moduli (BIL-008, BIL-009, BIL-001)', () => {
  it('BIL-008 BIL-009: un checkout completato porta il negozio ad active, salva l’abbonamento (piano dal prodotto, fine del periodo dalla voce di piano, annullamento programmato) e allinea i moduli del piano; il registro ha billing_state_changed', async () => {
    const s = await scenario('first');
    const periodEnd = new Date(Date.now() + 10 * DAY);
    s.stripe.addSubscription({
      id: `sub_first`,
      customer: s.customerId,
      status: 'active',
      created: ago(DAY),
      latestInvoice: 'in_first_0',
      cancelAt: periodEnd,
      items: [
        { id: 'si_first_plan', product: 'prod_professionale', metadataCode: 'professionale', periodEnd },
        { id: 'si_first_wa', product: 'prod_whatsapp', metadataCode: 'whatsapp', periodEnd },
      ],
    });
    s.event('cs', 'checkout.session.completed', ago(1000), { id: 'cs_1', customer: s.customerId });
    const result = await s.sync();
    expect(result).toMatchObject({ outcome: 'synced', shopId: s.shop.id, state: 'active' });
    expect(await shopState(s.shop.id)).toMatchObject({ status: 'active' });
    const sub = await subscriptionOf(s.shop.id);
    expect(sub).toMatchObject({
      stripe_subscription_id: 'sub_first',
      stripe_status: 'active',
      plan_code: 'professionale',
      // Fatturazione flessibile: l'annullamento dal portale imposta cancel_at (nota di §Tabelle, BIL-T02).
      cancel_at_period_end: true,
      latest_payment_processing: false,
    });
    expect(sub.current_period_end?.getTime()).toBe(Math.floor(periodEnd.getTime() / 1000) * 1000);
    expect(await openModules(s.shop.id)).toEqual([
      'cassa/plan',
      'magazzino/plan',
      'report/plan',
      'sospesi/plan',
      'whatsapp/purchase',
    ]);
    expect((await shopAudit(owner(), s.shop.id, ['billing_state_changed'])).length).toBe(1);
    expect(alerts(s.boss)).toEqual([]);
  });

  it('BIL-001: una voce di piano e una di modulo su prezzi vecchi, con lookup_key nulla, si riconoscono dal prodotto', async () => {
    const s = await scenario('oldprice', { subscription: false });
    s.stripe.addSubscription({
      id: 'sub_oldprice',
      customer: s.customerId,
      status: 'active',
      created: ago(DAY),
      items: [
        { id: 'si_old_plan', product: 'prod_bottega', metadataCode: 'bottega', lookupKey: null },
        { id: 'si_old_sito', product: 'prod_sito', metadataCode: 'sito', lookupKey: null },
      ],
    });
    s.event('upd', 'customer.subscription.updated', ago(1000), { id: 'sub_oldprice', customer: s.customerId });
    await s.sync();
    expect((await subscriptionOf(s.shop.id)).plan_code).toBe('bottega');
    expect(await openModules(s.shop.id)).toEqual(['cassa/plan', 'sito/purchase', 'sospesi/plan']);
  });

  it('BIL-001 BIL-009: una voce con un prodotto sconosciuto, o con metadata.code diverso dal prodotto, è un errore registrato sugli eventi, senza nessuna modifica parziale', async () => {
    for (const [tag, item] of [
      ['unknownprod', { id: 'si_x', product: 'prod_sconosciuto', metadataCode: 'sconosciuto' }],
      ['badcode', { id: 'si_y', product: 'prod_whatsapp', metadataCode: 'sito' }],
    ] as const) {
      const s = await scenario(tag);
      s.event('ok', 'customer.subscription.updated', ago(2000), { id: `sub_${tag}`, customer: s.customerId });
      await s.sync();
      const before = {
        state: await shopState(s.shop.id),
        modules: await openModules(s.shop.id),
        sub: await subscriptionOf(s.shop.id),
      };
      const sub = s.stripe.subscriptionsById.get(`sub_${tag}`)!;
      (sub.items.data as unknown[]).push({
        id: item.id,
        object: 'subscription_item',
        current_period_end: Math.floor(Date.now() / 1000) + 1000,
        price: { id: 'price_x', product: item.product, lookup_key: null, metadata: { code: item.metadataCode } },
      });
      const id = s.event('bad', 'customer.subscription.updated', ago(1000), {
        id: `sub_${tag}`,
        customer: s.customerId,
      });
      await expect(s.sync(), tag).rejects.toThrow();
      expect(await shopState(s.shop.id), tag).toEqual(before.state);
      expect(await openModules(s.shop.id), tag).toEqual(before.modules);
      expect(await subscriptionOf(s.shop.id), tag).toEqual(before.sub);
      expect(await eventOf(id), tag).toMatchObject({ processed_at: null, attempts: 1 });
      expect((await eventOf(id)).error, tag).not.toBeNull();
    }
  });

  it('BIL-008: senza abbonamento scelto (nessuno su Stripe) il negozio è trial e le righe plan/purchase si chiudono', async () => {
    const s = await scenario('nosub');
    s.event('cs', 'checkout.session.completed', ago(2000), { id: 'cs_n', customer: s.customerId });
    await s.sync();
    expect(await openModules(s.shop.id)).toEqual(['cassa/plan', 'sospesi/plan']);
    s.stripe.subscriptionsById.clear();
    s.event('del', 'customer.subscription.deleted', ago(1000), { id: 'sub_nosub', customer: s.customerId });
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('trial');
    expect(await openModules(s.shop.id)).toEqual([]);
  });

  it('BIL-008: un lavoro forzato senza eventi ricalcola lo stato dalla sola rilettura di Stripe; senza force e senza eventi non fa nulla', async () => {
    const s = await scenario('force');
    s.event('cs', 'checkout.session.completed', ago(1000), { id: 'cs_f', customer: s.customerId });
    await s.sync();
    const sub = s.stripe.subscriptionsById.get('sub_force')!;
    s.stripe.subscriptionsById.set('sub_force', { ...sub, status: 'unpaid' });
    expect(await s.sync(false)).toMatchObject({ outcome: 'no_events' });
    expect((await shopState(s.shop.id)).status).toBe('active');
    await s.sync(true);
    expect(await shopState(s.shop.id)).toMatchObject({ status: 'suspended' });
    expect((await shopState(s.shop.id)).suspended_at).not.toBeNull();
  });

  it('BIL-001: con items.has_more le voci si leggono tutte con subscriptionItems.list, e si allineano anche i moduli oltre la prima pagina (correzione 9)', async () => {
    const s = await scenario('manyitems', { subscription: false });
    s.stripe.addSubscription({
      id: 'sub_manyitems',
      customer: s.customerId,
      status: 'active',
      created: ago(DAY),
      firstPage: 1,
      items: [
        { id: 'si_many_plan', product: 'prod_bottega', metadataCode: 'bottega' },
        { id: 'si_many_wa', product: 'prod_whatsapp', metadataCode: 'whatsapp' },
        { id: 'si_many_sito', product: 'prod_sito', metadataCode: 'sito' },
      ],
    });
    s.event('upd', 'customer.subscription.updated', ago(1000), { id: 'sub_manyitems', customer: s.customerId });
    await s.sync();
    expect(s.stripe.callsTo('subscriptionItems.list:sub_manyitems')).toHaveLength(1);
    expect((await subscriptionOf(s.shop.id)).plan_code).toBe('bottega');
    expect(await openModules(s.shop.id)).toEqual(['cassa/plan', 'sito/purchase', 'sospesi/plan', 'whatsapp/purchase']);
  });

  it('BIL-002: la sincronizzazione azzera open_checkout_session_id solo con un abbonamento in corso: su un negozio riaperto con l’abbonamento terminato la sessione aperta resta (correzione 6)', async () => {
    const s = await scenario('chkopen', { subscription: false });
    s.stripe.addSubscription({
      id: 'sub_chkopen_old',
      customer: s.customerId,
      status: 'canceled',
      created: ago(40 * DAY),
      endedAt: ago(10 * DAY),
      canceledAt: ago(10 * DAY),
      items: [{ id: 'si_chk_old', product: 'prod_bottega', metadataCode: 'bottega' }],
    });
    // Riaperto dal pannello dopo la fine dell'abbonamento (riga 2b), con un nuovo Checkout aperto.
    await owner().query("UPDATE public.shops SET reopened_at = now() - interval '1 day' WHERE id = $1::uuid", [
      s.shop.id,
    ]);
    await owner().query(
      "UPDATE public.subscriptions SET open_checkout_session_id = 'cs_chkopen_open' WHERE shop_id = $1::uuid",
      [s.shop.id],
    );
    s.event('del', 'customer.subscription.deleted', ago(2000), { id: 'sub_chkopen_old', customer: s.customerId });
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('trial');
    expect((await subscriptionOf(s.shop.id)).open_checkout_session_id).toBe('cs_chkopen_open');
    s.stripe.addSubscription({
      id: 'sub_chkopen_new',
      customer: s.customerId,
      status: 'active',
      created: ago(1500),
      items: [{ id: 'si_chk_new', product: 'prod_bottega', metadataCode: 'bottega' }],
    });
    s.event('cs', 'checkout.session.completed', ago(1000), { id: 'cs_chkopen_open', customer: s.customerId });
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('active');
    expect((await subscriptionOf(s.shop.id)).open_checkout_session_id).toBeNull();
  });

  it('BIL-006: un tipo fuori dall’elenco si chiude con unsupported_type, gli altri eventi si elaborano', async () => {
    const s = await scenario('unsupported');
    const odd = s.event('odd', 'customer.created', ago(2000), { id: s.customerId, object: 'customer' });
    const ok = s.event('ok', 'customer.subscription.updated', ago(1000), {
      id: 'sub_unsupported',
      customer: s.customerId,
    });
    await s.sync();
    expect(await eventOf(odd)).toMatchObject({ error: 'unsupported_type' });
    expect((await eventOf(odd)).processed_at).not.toBeNull();
    expect(await eventOf(ok)).toMatchObject({ error: null });
    expect((await eventOf(ok)).processed_at).not.toBeNull();
  });
});

describe('billing.sync: pagamenti e ordine degli eventi (BIL-007, BIL-006, BIL-014)', () => {
  it('BIL-007: invoice.paid (più recente) elaborato prima di invoice.payment_failed (più vecchio), in due sincronizzazioni, porta ad active', async () => {
    const s = await scenario('order');
    s.stripe.addInvoice({ id: 'in_order_paid', customer: s.customerId, amountPaid: 4900, paidAt: ago(1000) });
    s.stripe.addInvoice({ id: 'in_order_failed', customer: s.customerId, status: 'open' });
    s.event('paid', 'invoice.paid', ago(1000), { id: 'in_order_paid', customer: s.customerId });
    await s.sync();
    s.event('failed', 'invoice.payment_failed', ago(5000), { id: 'in_order_failed', customer: s.customerId });
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('active');
    const sub = await subscriptionOf(s.shop.id);
    expect(sub.last_paid_at!.getTime()).toBeGreaterThan(sub.last_payment_failed_at!.getTime());
  });

  it('BIL-007: gli stessi due eventi nella stessa sincronizzazione, registrati in ordine inverso, si elaborano in ordine di created_at_stripe e portano ad active', async () => {
    const s = await scenario('order2');
    s.stripe.addInvoice({ id: 'in_o2_paid', customer: s.customerId, amountPaid: 4900, paidAt: ago(1000) });
    s.stripe.addInvoice({ id: 'in_o2_failed', customer: s.customerId, status: 'open' });
    const paid = s.event('paid', 'invoice.paid', ago(1000), { id: 'in_o2_paid', customer: s.customerId });
    const failed = s.event('failed', 'invoice.payment_failed', ago(5000), {
      id: 'in_o2_failed',
      customer: s.customerId,
    });
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('active');
    expect((await eventOf(paid)).paid_at).not.toBeNull();
    expect((await eventOf(failed)).failed_at).not.toBeNull();
    expect((await eventOf(failed)).created_at_stripe!.getTime()).toBeLessThan(
      (await eventOf(paid)).created_at_stripe!.getTime(),
    );
  });

  it('BIL-006: lo stesso evento elaborato due volte produce un solo cambio di stato: la seconda sincronizzazione non trova eventi', async () => {
    const s = await scenario('twice');
    s.stripe.addInvoice({ id: 'in_twice', customer: s.customerId, status: 'open' });
    const id = s.event('failed', 'invoice.payment_failed', ago(1000), { id: 'in_twice', customer: s.customerId });
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('payment_failed');
    // Stripe lo reinvia: il webhook non lo riaccoda (stripe_event_record restituisce false), e un lavoro in più trova
    // l'evento già elaborato.
    expect(await s.sync()).toMatchObject({ outcome: 'no_events' });
    expect((await eventOf(id)).processed_at).not.toBeNull();
    expect((await shopAudit(owner(), s.shop.id, ['billing_state_changed'])).length).toBe(1);
  });

  it('BIL-014: da payment_failed un pagamento riuscito più recente riporta ad active e azzera la tolleranza', async () => {
    const s = await scenario('back');
    s.stripe.addInvoice({ id: 'in_back_failed', customer: s.customerId, status: 'open' });
    s.event('failed', 'invoice.payment_failed', ago(3 * DAY), { id: 'in_back_failed', customer: s.customerId });
    await s.sync();
    expect(await shopState(s.shop.id)).toMatchObject({ status: 'payment_failed' });
    expect((await shopState(s.shop.id)).grace_started_at).not.toBeNull();
    s.stripe.addInvoice({ id: 'in_back_paid', customer: s.customerId, amountPaid: 4900, paidAt: ago(1000) });
    s.event('paid', 'invoice.paid', ago(1000), { id: 'in_back_paid', customer: s.customerId });
    await s.sync();
    expect(await shopState(s.shop.id)).toMatchObject({ status: 'active', grace_started_at: null, suspended_at: null });
  });

  it('BIL-008: il negozio passa da payment_processing a payment_failed dopo un payment_intent.payment_failed anche se l’abbonamento resta active', async () => {
    const s = await scenario('sepa', { subscription: false });
    s.stripe.addInvoice({
      id: 'in_sepa',
      customer: s.customerId,
      status: 'open',
      paymentIntent: { id: 'pi_sepa', status: 'processing', paymentStatus: 'open' },
    });
    s.stripe.addSubscription({
      id: 'sub_sepa',
      customer: s.customerId,
      status: 'active',
      created: ago(DAY),
      latestInvoice: 'in_sepa',
      items: [{ id: 'si_sepa', product: 'prod_bottega', metadataCode: 'bottega' }],
    });
    s.event('proc', 'payment_intent.processing', ago(5000), { id: 'pi_sepa', customer: s.customerId });
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('payment_processing');
    expect((await subscriptionOf(s.shop.id)).latest_payment_processing).toBe(true);
    s.stripe.paymentIntentsById.set('pi_sepa', { id: 'pi_sepa', status: 'requires_payment_method' });
    s.event('fail', 'payment_intent.payment_failed', ago(1000), { id: 'pi_sepa', customer: s.customerId });
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('payment_failed');
    expect((await subscriptionOf(s.shop.id)).latest_payment_processing).toBe(false);
  });

  it('BIL-007: un PaymentIntent collegato a più fatture di abbonamento resta da elaborare con multiple_invoices a ogni sincronizzazione, senza campi ricavati salvati, e consuma un tentativo ogni volta (decisione 4, correzione 2)', async () => {
    const s = await scenario('multiinv');
    for (const invoice of ['in_mi_1', 'in_mi_2']) {
      s.stripe.addInvoice({
        id: invoice,
        customer: s.customerId,
        status: 'open',
        paymentIntent: { id: 'pi_mi', status: 'requires_payment_method', paymentStatus: 'open' },
      });
    }
    const id = s.event('fail', 'payment_intent.payment_failed', ago(1000), { id: 'pi_mi', customer: s.customerId });
    await s.sync();
    await s.sync();
    expect(await eventOf(id)).toMatchObject({
      processed_at: null,
      attempts: 2,
      error: 'multiple_invoices',
      invoice_id: null,
      created_at_stripe: null,
      failed_at: null,
    });
    // Ogni giro rilegge l'evento da Stripe: l'errore si ripete finché i tentativi si esauriscono.
    expect(s.stripe.callsTo(`events.retrieve:${id}`)).toHaveLength(2);
    expect((await shopState(s.shop.id)).status).toBe('active');
  });

  it('BIL-008: la riga billing_state_changed si scrive nella transazione di billing_apply_state: un errore forzato al passo 7 annulla stato, riga di registro e segno degli eventi, e incrementa i tentativi (passo 8)', async () => {
    const s = await scenario('rollback');
    s.stripe.addInvoice({ id: 'in_rb', customer: s.customerId, status: 'open' });
    const id = s.event('failed', 'invoice.payment_failed', ago(1000), { id: 'in_rb', customer: s.customerId });
    const deps: BillingSyncDeps = {
      ...s.deps,
      beforeMark: async () => {
        throw new Error('errore forzato al passo 7');
      },
    };
    await Promise.all(pendingInserts.splice(0));
    await expect(runBillingSync(deps, { customerId: s.customerId })).rejects.toThrow('errore forzato al passo 7');
    expect((await shopState(s.shop.id)).status).toBe('trial');
    expect(await shopAudit(owner(), s.shop.id, ['billing_state_changed'])).toEqual([]);
    expect(await eventOf(id)).toMatchObject({ processed_at: null, attempts: 1 });
    expect((await eventOf(id)).error).not.toBeNull();
  });
});

describe('billing.sync: clienti e abbonamenti (BIL-006)', () => {
  it('BIL-006: un cliente senza negozio e senza metadata.shop_id, o con un negozio che non esiste, chiude gli eventi con unknown_customer, senza avvisi', async () => {
    for (const [tag, shopId] of [
      ['nometa', null],
      ['ghost', '00000000-0000-7000-8000-000000000000'],
    ] as const) {
      const stripe = new FakeStripe();
      const customerId = `cus_bilt05_sync_${RUN}_${tag}`;
      stripe.addCustomer(customerId, shopId);
      stripe.addInvoice({ id: 'in_x', customer: customerId, amountPaid: 4900, paidAt: ago(1000) });
      const id = `evt_bilt05_sync_${RUN}_${tag}`;
      stripe.addEvent({ id, type: 'invoice.paid', created: ago(1000), object: { id: 'in_x', customer: customerId } });
      await owner().query('INSERT INTO public.stripe_events (id, type, customer_id) VALUES ($1, $2, $3)', [
        id,
        'invoice.paid',
        customerId,
      ]);
      const boss = fakeBoss();
      expect(await runBillingSync({ stripe, boss, adminAlertEmail: ADMIN }, { customerId })).toMatchObject({
        outcome: 'unknown_customer',
      });
      expect(await eventOf(id), tag).toMatchObject({ error: 'unknown_customer' });
      expect((await eventOf(id)).processed_at, tag).not.toBeNull();
      expect(alerts(boss), tag).toEqual([]);
    }
  });

  it('BIL-006: un cliente senza riga di subscriptions ma con metadata.shop_id di un negozio esistente registra l’errore e un tentativo, e termina', async () => {
    const shop = await createTestShop(owner(), shopLabel());
    shops.push(shop);
    const stripe = new FakeStripe();
    const customerId = `cus_bilt05_sync_${RUN}_noshoprow`;
    stripe.addCustomer(customerId, shop.id);
    stripe.addInvoice({ id: 'in_x', customer: customerId, amountPaid: 4900, paidAt: ago(1000) });
    const id = `evt_bilt05_sync_${RUN}_noshoprow`;
    stripe.addEvent({ id, type: 'invoice.paid', created: ago(1000), object: { id: 'in_x', customer: customerId } });
    await owner().query('INSERT INTO public.stripe_events (id, type, customer_id) VALUES ($1, $2, $3)', [
      id,
      'invoice.paid',
      customerId,
    ]);
    await runBillingSync({ stripe, boss: fakeBoss(), adminAlertEmail: ADMIN }, { customerId }).catch(() => undefined);
    expect(await eventOf(id)).toMatchObject({ processed_at: null, attempts: 1 });
    expect((await eventOf(id)).error).not.toBeNull();
  });

  it('BIL-006: un cliente il cui metadata.shop_id non è il negozio della riga di subscriptions produce un avviso e nessuna modifica', async () => {
    const s = await scenario('meta');
    s.stripe.addCustomer(s.customerId, '00000000-0000-7000-8000-000000000001');
    s.event('upd', 'customer.subscription.updated', ago(1000), { id: 'sub_meta', customer: s.customerId });
    await s.sync().catch(() => undefined);
    expect((await shopState(s.shop.id)).status).toBe('trial');
    expect(alerts(s.boss)).toEqual(['customer_metadata_mismatch']);
  });

  it('BIL-006: un evento il cui oggetto ha un altro cliente è chiuso con customer_mismatch e ignorato; gli altri si elaborano', async () => {
    const s = await scenario('mismatch');
    s.stripe.addInvoice({ id: 'in_other', customer: 'cus_di_un_altro', status: 'open' });
    const other = s.event('other', 'invoice.payment_failed', ago(2000), {
      id: 'in_other',
      customer: 'cus_di_un_altro',
    });
    s.event('ok', 'customer.subscription.updated', ago(1000), { id: 'sub_mismatch', customer: s.customerId });
    await s.sync();
    expect(await eventOf(other)).toMatchObject({ error: 'customer_mismatch' });
    expect((await eventOf(other)).processed_at).not.toBeNull();
    expect((await shopState(s.shop.id)).status).toBe('active');
  });

  it('BIL-006: con due abbonamenti non finali gli eventi restano in attesa con multiple_subscriptions e attempts invariato, lo stato non cambia, l’avviso parte una volta sola anche dopo più esecuzioni, e dopo l’annullamento di quello in più la sincronizzazione li elabora', async () => {
    const s = await scenario('multi');
    s.stripe.addSubscription({
      id: 'sub_multi_2',
      customer: s.customerId,
      status: 'active',
      created: ago(1000),
      items: [{ id: 'si_multi_2', product: 'prod_bottega', metadataCode: 'bottega' }],
    });
    s.stripe.addInvoice({ id: 'in_multi', customer: s.customerId, amountPaid: 4900, paidAt: ago(1000) });
    const id = s.event('paid', 'invoice.paid', ago(1000), { id: 'in_multi', customer: s.customerId });
    expect(await s.sync()).toMatchObject({ outcome: 'multiple_subscriptions' });
    await s.sync();
    expect(await eventOf(id)).toMatchObject({
      processed_at: null,
      attempts: 0,
      error: 'multiple_subscriptions',
      invoice_id: 'in_multi',
    });
    expect((await eventOf(id)).created_at_stripe).not.toBeNull();
    expect((await shopState(s.shop.id)).status).toBe('trial');
    expect(alerts(s.boss)).toEqual(['multiple_subscriptions']);
    const extra = s.stripe.subscriptionsById.get('sub_multi_2')!;
    s.stripe.subscriptionsById.set('sub_multi_2', {
      ...extra,
      status: 'canceled',
      ended_at: Math.floor(Date.now() / 1000),
    });
    await s.sync();
    expect(await eventOf(id)).toMatchObject({ error: null });
    expect((await eventOf(id)).processed_at).not.toBeNull();
    expect((await shopState(s.shop.id)).status).toBe('active');
  });

  it('BIL-006: con due abbonamenti non finali un evento il cui oggetto ha un altro cliente si chiude con customer_mismatch e non resta in attesa; l’avviso nomina solo gli eventi in attesa e, risolta l’attesa, quell’evento non porta il negozio in payment_failed (correzione 1)', async () => {
    const s = await scenario('multimis');
    s.stripe.addSubscription({
      id: 'sub_multimis_2',
      customer: s.customerId,
      status: 'active',
      created: ago(1000),
      items: [{ id: 'si_multimis_2', product: 'prod_bottega', metadataCode: 'bottega' }],
    });
    // Il PaymentIntent fallito di un altro cliente, registrato su questo cliente (per esempio con un inserimento falso).
    s.stripe.addInvoice({
      id: 'in_mm_other',
      customer: 'cus_di_un_altro',
      status: 'open',
      paymentIntent: { id: 'pi_mm_other', status: 'requires_payment_method', paymentStatus: 'open' },
    });
    const other = s.event('other', 'payment_intent.payment_failed', ago(2000), {
      id: 'pi_mm_other',
      customer: 'cus_di_un_altro',
    });
    const ok = s.event('ok', 'customer.subscription.updated', ago(1000), {
      id: 'sub_multimis',
      customer: s.customerId,
    });
    expect(await s.sync()).toMatchObject({ outcome: 'multiple_subscriptions' });
    expect(await eventOf(other)).toMatchObject({ error: 'customer_mismatch' });
    expect((await eventOf(other)).processed_at).not.toBeNull();
    expect(await eventOf(ok)).toMatchObject({ processed_at: null, error: 'multiple_subscriptions' });
    expect(alertData(s.boss)).toEqual([expect.objectContaining({ kind: 'multiple_subscriptions', eventIds: [ok] })]);
    const extra = s.stripe.subscriptionsById.get('sub_multimis_2')!;
    s.stripe.subscriptionsById.set('sub_multimis_2', {
      ...extra,
      status: 'canceled',
      ended_at: Math.floor(Date.now() / 1000),
    });
    await s.sync();
    expect((await eventOf(ok)).processed_at).not.toBeNull();
    expect((await shopState(s.shop.id)).status).toBe('active');
    expect((await subscriptionOf(s.shop.id)).last_payment_failed_at).toBeNull();
  });

  it('BIL-006: un invoice.paid in attesa con multiple_subscriptions e i campi salvati, più vecchio di 30 giorni (events.retrieve risponde resource_missing), si rielabora rileggendo la fattura per id, senza events.retrieve, e si chiude', async () => {
    const s = await scenario('old');
    s.stripe.addInvoice({ id: 'in_old', customer: s.customerId, amountPaid: 4900, paidAt: ago(40 * DAY) });
    const id = `evt_bilt05_sync_${RUN}_old_saved`;
    await owner().query(
      `INSERT INTO public.stripe_events (id, type, customer_id, error, invoice_id, created_at_stripe, received_at)
       VALUES ($1, 'invoice.paid', $2, 'multiple_subscriptions', 'in_old', now() - interval '40 days', now() - interval '40 days')`,
      [id, s.customerId],
    );
    await s.sync();
    expect(s.stripe.callsTo(`events.retrieve:${id}`)).toEqual([]);
    expect(s.stripe.calls.filter((call) => call === 'invoices.retrieve:in_old')).toHaveLength(1);
    expect(await eventOf(id)).toMatchObject({ error: null, amount_cents: 4900 });
    expect((await eventOf(id)).processed_at).not.toBeNull();
  });

  it('BIL-006: lo stesso resource_missing per un evento in attesa con multiple_subscriptions senza campi salvati lo chiude con resource_missing e accoda l’avviso', async () => {
    const s = await scenario('expired');
    const id = `evt_bilt05_sync_${RUN}_expired_nosaved`;
    await owner().query(
      `INSERT INTO public.stripe_events (id, type, customer_id, error) VALUES ($1, 'invoice.paid', $2, 'multiple_subscriptions')`,
      [id, s.customerId],
    );
    await s.sync();
    expect(await eventOf(id)).toMatchObject({ error: 'resource_missing' });
    expect((await eventOf(id)).processed_at).not.toBeNull();
    expect(alerts(s.boss)).toEqual(['event_expired']);
  });

  it('BIL-006: un evento che Stripe non ha più, senza errore in attesa, si chiude con resource_missing senza avviso, e la sincronizzazione prosegue', async () => {
    const s = await scenario('gone');
    const id = `evt_bilt05_sync_${RUN}_gone_plain`;
    await owner().query("INSERT INTO public.stripe_events (id, type, customer_id) VALUES ($1, 'invoice.paid', $2)", [
      id,
      s.customerId,
    ]);
    const ok = s.event('ok', 'customer.subscription.updated', ago(1000), { id: 'sub_gone', customer: s.customerId });
    await s.sync();
    expect(await eventOf(id)).toMatchObject({ error: 'resource_missing' });
    expect((await eventOf(ok)).processed_at).not.toBeNull();
    expect(alerts(s.boss)).toEqual([]);
  });

  it('BIL-006: con Stripe non raggiungibile la transazione non parte, gli eventi ricevono un tentativo e l’errore, e il lavoro fallisce', async () => {
    const s = await scenario('down');
    const id = s.event('upd', 'customer.subscription.updated', ago(1000), { id: 'sub_down', customer: s.customerId });
    s.stripe.failing = { prefix: 'subscriptions.list', error: stripeError('api_connection_error') };
    await expect(s.sync()).rejects.toThrow();
    expect(await eventOf(id)).toMatchObject({ processed_at: null, attempts: 1 });
    expect((await shopState(s.shop.id)).status).toBe('trial');
  });

  it('BIL-006: un evento in attesa con multiple_subscriptions resta in attesa se un giro fallisce per Stripe, al passo 0 o al passo 2: attempts 0, errore e campi salvati invariati, mentre l’evento nuovo consuma un tentativo per errore; il giro dopo, ancora con due abbonamenti, non accoda un secondo avviso (correzione 11 della seconda revisione)', async () => {
    const s = await scenario('waitfail');
    s.stripe.addSubscription({
      id: 'sub_waitfail_2',
      customer: s.customerId,
      status: 'active',
      created: ago(1000),
      items: [{ id: 'si_waitfail_2', product: 'prod_bottega', metadataCode: 'bottega' }],
    });
    s.stripe.addInvoice({ id: 'in_waitfail', customer: s.customerId, amountPaid: 4900, paidAt: ago(2000) });
    const paid = s.event('paid', 'invoice.paid', ago(2000), { id: 'in_waitfail', customer: s.customerId });
    expect(await s.sync()).toMatchObject({ outcome: 'multiple_subscriptions' });
    expect(alerts(s.boss)).toEqual(['multiple_subscriptions']);
    const upd = s.event('upd', 'customer.subscription.updated', ago(1000), {
      id: 'sub_waitfail',
      customer: s.customerId,
    });

    // Passo 0: la rilettura dell'evento nuovo fallisce.
    s.stripe.failing = { prefix: 'events.retrieve', error: stripeError('api_connection_error') };
    await expect(s.sync()).rejects.toThrow();
    expect(await eventOf(paid)).toMatchObject({
      processed_at: null,
      attempts: 0,
      error: 'multiple_subscriptions',
      invoice_id: 'in_waitfail',
    });
    expect((await eventOf(paid)).created_at_stripe).not.toBeNull();
    expect(await eventOf(upd)).toMatchObject({
      processed_at: null,
      attempts: 1,
      error: 'sync_error:api_connection_error',
    });

    // Passo 2: la rilettura degli abbonamenti fallisce.
    s.stripe.failing = { prefix: 'subscriptions.list', error: stripeError('api_connection_error') };
    await expect(s.sync()).rejects.toThrow();
    expect(await eventOf(paid)).toMatchObject({
      processed_at: null,
      attempts: 0,
      error: 'multiple_subscriptions',
      invoice_id: 'in_waitfail',
    });
    expect(await eventOf(upd)).toMatchObject({ processed_at: null, attempts: 2 });

    s.stripe.failing = null;
    expect(await s.sync()).toMatchObject({ outcome: 'multiple_subscriptions' });
    expect(await eventOf(paid)).toMatchObject({ attempts: 0, error: 'multiple_subscriptions' });
    expect(alerts(s.boss)).toEqual(['multiple_subscriptions']);
    expect((await shopState(s.shop.id)).status).toBe('trial');
  });

  it('BIL-006: risolta l’attesa (annullato l’abbonamento in più), un errore nella transazione dei passi 3–7 lascia l’evento in attesa con multiple_subscriptions e attempts 0, e il negozio com’era; la sincronizzazione dopo lo elabora (correzione 11 della seconda revisione)', async () => {
    const s = await scenario('waitmark');
    s.stripe.addSubscription({
      id: 'sub_waitmark_2',
      customer: s.customerId,
      status: 'active',
      created: ago(1000),
      items: [{ id: 'si_waitmark_2', product: 'prod_bottega', metadataCode: 'bottega' }],
    });
    s.stripe.addInvoice({ id: 'in_waitmark', customer: s.customerId, amountPaid: 4900, paidAt: ago(1000) });
    const paid = s.event('paid', 'invoice.paid', ago(1000), { id: 'in_waitmark', customer: s.customerId });
    expect(await s.sync()).toMatchObject({ outcome: 'multiple_subscriptions' });
    const extra = s.stripe.subscriptionsById.get('sub_waitmark_2')!;
    s.stripe.subscriptionsById.set('sub_waitmark_2', {
      ...extra,
      status: 'canceled',
      ended_at: Math.floor(Date.now() / 1000),
    });
    const deps: BillingSyncDeps = {
      ...s.deps,
      beforeMark: async () => {
        throw new Error('errore forzato al passo 7');
      },
    };
    await expect(runBillingSync(deps, { customerId: s.customerId })).rejects.toThrow('errore forzato al passo 7');
    expect(await eventOf(paid)).toMatchObject({ processed_at: null, attempts: 0, error: 'multiple_subscriptions' });
    expect((await shopState(s.shop.id)).status).toBe('trial');
    await s.sync();
    expect(await eventOf(paid)).toMatchObject({ error: null, attempts: 0 });
    expect((await eventOf(paid)).processed_at).not.toBeNull();
    expect((await shopState(s.shop.id)).status).toBe('active');
    expect(alerts(s.boss)).toEqual(['multiple_subscriptions']);
  });

  it('BIL-006: con metadata.shop_id diverso gli eventi restano in attesa con customer_metadata_mismatch, senza consumare tentativi e senza campi ricavati, con un solo avviso anche dopo più esecuzioni; corretto il cliente su Stripe, la sincronizzazione li elabora (correzione 13 della seconda revisione)', async () => {
    const s = await scenario('metawait');
    s.stripe.addCustomer(s.customerId, '00000000-0000-7000-8000-000000000001');
    const id = s.event('upd', 'customer.subscription.updated', ago(1000), {
      id: 'sub_metawait',
      customer: s.customerId,
    });
    for (let run = 0; run < 3; run += 1) {
      expect(await s.sync(), String(run)).toMatchObject({ outcome: 'customer_metadata_mismatch' });
    }
    expect(await eventOf(id)).toMatchObject({
      processed_at: null,
      attempts: 0,
      error: 'customer_metadata_mismatch',
      created_at_stripe: null,
    });
    expect(alerts(s.boss)).toEqual(['customer_metadata_mismatch']);
    expect((await shopState(s.shop.id)).status).toBe('trial');
    s.stripe.addCustomer(s.customerId, s.shop.id);
    expect(await s.sync()).toMatchObject({ outcome: 'synced' });
    expect(await eventOf(id)).toMatchObject({ error: null, attempts: 0 });
    expect((await eventOf(id)).processed_at).not.toBeNull();
    expect((await shopState(s.shop.id)).status).toBe('active');
    expect(alerts(s.boss)).toEqual(['customer_metadata_mismatch']);
  });

  it('BIL-006: un evento in attesa con customer_metadata_mismatch, senza campi salvati, che Stripe non ha più si chiude con resource_missing e accoda l’avviso event_expired (correzione 13 della seconda revisione)', async () => {
    const s = await scenario('metaexp');
    const id = `evt_bilt05_sync_${RUN}_metaexp_nosaved`;
    await owner().query(
      `INSERT INTO public.stripe_events (id, type, customer_id, error) VALUES ($1, 'invoice.paid', $2, 'customer_metadata_mismatch')`,
      [id, s.customerId],
    );
    await s.sync();
    expect(await eventOf(id)).toMatchObject({ error: 'resource_missing' });
    expect((await eventOf(id)).processed_at).not.toBeNull();
    expect(alerts(s.boss)).toEqual(['event_expired']);
  });

  it('BIL-006: un lavoro forzato senza eventi non avvisa: con due abbonamenti non finali termina con multiple_subscriptions, con metadata.shop_id diverso con customer_metadata_mismatch, in tutti e due i casi senza cambiare lo stato (correzione 13 della seconda revisione)', async () => {
    const multi = await scenario('forcemulti');
    multi.stripe.addSubscription({
      id: 'sub_forcemulti_2',
      customer: multi.customerId,
      status: 'active',
      created: ago(1000),
      items: [{ id: 'si_forcemulti_2', product: 'prod_bottega', metadataCode: 'bottega' }],
    });
    expect(await multi.sync(true)).toMatchObject({ outcome: 'multiple_subscriptions' });
    expect(await multi.sync(true)).toMatchObject({ outcome: 'multiple_subscriptions' });
    expect(alerts(multi.boss)).toEqual([]);
    expect((await shopState(multi.shop.id)).status).toBe('trial');

    const meta = await scenario('forcemeta');
    meta.stripe.addCustomer(meta.customerId, '00000000-0000-7000-8000-000000000001');
    expect(await meta.sync(true)).toMatchObject({ outcome: 'customer_metadata_mismatch' });
    expect(await meta.sync(true)).toMatchObject({ outcome: 'customer_metadata_mismatch' });
    expect(alerts(meta.boss)).toEqual([]);
    expect((await shopState(meta.shop.id)).status).toBe('trial');
  });
});

describe('billing.sync: negozio chiuso con abbonamento non finale (BIL-008)', () => {
  for (const [tag, cancelError] of [
    ['closed-ok', null],
    ['closed-missing', 'missing'],
    ['closed-already', 'already'],
  ] as const) {
    it(`BIL-008: dopo il commit chiama subscriptions.cancel e accoda l’avviso; lo stato resta closed (${tag})`, async () => {
      const s = await scenario(tag, { status: 'closed' });
      if (cancelError === 'missing') s.stripe.cancelError = resourceMissing(`sub_${tag}`);
      if (cancelError === 'already') {
        // Un altro processo l'ha già annullato: Stripe rifiuta l'annullamento, e la rilettura lo trova canceled.
        s.stripe.cancelError = stripeError('resource_already_canceled');
        const sub = s.stripe.subscriptionsById.get(`sub_${tag}`)!;
        const original = s.stripe.subscriptions.retrieve;
        s.stripe.subscriptions.retrieve = async (id: string) =>
          id === `sub_${tag}` ? { ...sub, status: 'canceled' } : original(id);
      }
      s.event('cs', 'checkout.session.completed', ago(1000), { id: `cs_${tag}`, customer: s.customerId });
      await s.sync();
      expect(s.stripe.callsTo(`subscriptions.cancel:sub_${tag}`)).toHaveLength(1);
      expect(alerts(s.boss)).toEqual(['closed_shop_canceled']);
      expect((await shopState(s.shop.id)).status).toBe('closed');
      expect((await subscriptionOf(s.shop.id)).stripe_subscription_id).toBe(`sub_${tag}`);
    });
  }

  it('BIL-008: un errore di Stripe nell’annullamento, con l’abbonamento ancora non finale, fa fallire il lavoro dopo il commit e accoda prima un nuovo tentativo forzato fra 15 minuti (cancelAttempt 1, correzione 5)', async () => {
    const s = await scenario('closed-err', { status: 'closed' });
    s.stripe.cancelError = stripeError('api_connection_error');
    const id = s.event('cs', 'checkout.session.completed', ago(1000), { id: 'cs_err', customer: s.customerId });
    await expect(s.sync()).rejects.toThrow();
    // Il commit dei passi 3–7 è già avvenuto: l'evento è elaborato e lo stato resta closed.
    expect((await eventOf(id)).processed_at).not.toBeNull();
    expect((await shopState(s.shop.id)).status).toBe('closed');
    expect(syncJobs(s.boss)).toEqual([
      {
        name: 'billing.sync',
        data: { customerId: s.customerId, force: true, cancelAttempt: 1 },
        options: { singletonKey: s.customerId, retryLimit: 0, startAfter: 900 },
      },
    ]);
    expect(alerts(s.boss)).toEqual([]);
  });

  it('BIL-008: ogni nuovo tentativo che fallisce accoda il successivo fino al terzo; il terzo che fallisce non accoda più e avvisa di annullare a mano (closed_shop_cancel_failed); un tentativo che riesce avvisa closed_shop_canceled (correzione 5)', async () => {
    const s = await scenario('closed-retry', { status: 'closed' });
    s.event('cs', 'checkout.session.completed', ago(1000), { id: 'cs_retry', customer: s.customerId });
    s.stripe.cancelError = stripeError('api_connection_error');
    await expect(s.sync()).rejects.toThrow();
    for (const attempt of [1, 2]) {
      s.stripe.cancelError = stripeError('api_connection_error');
      await expect(s.syncCancelAttempt(attempt)).rejects.toThrow();
    }
    expect(syncJobs(s.boss).map((job) => job.data)).toEqual(
      [1, 2, 3].map((cancelAttempt) => ({
        customerId: s.customerId,
        force: true,
        cancelAttempt,
      })),
    );
    expect(alerts(s.boss)).toEqual([]);
    s.stripe.cancelError = stripeError('api_connection_error');
    await expect(s.syncCancelAttempt(3)).rejects.toThrow();
    expect(syncJobs(s.boss)).toHaveLength(3);
    expect(alertData(s.boss)).toEqual([
      expect.objectContaining({
        kind: 'closed_shop_cancel_failed',
        customerId: s.customerId,
        subscriptionId: 'sub_closed-retry',
      }),
    ]);
    expect((await shopState(s.shop.id)).status).toBe('closed');
    await s.syncCancelAttempt(3);
    expect(alerts(s.boss)).toEqual(['closed_shop_cancel_failed', 'closed_shop_canceled']);
    expect(s.stripe.callsTo('subscriptions.cancel:sub_closed-retry')).toHaveLength(5);
  });
});

describe('billing.sync: contestazioni (BIL-018)', () => {
  /** Una charge contestata del cliente, con la sua fattura pagata. */
  function charge(s: Scenario, tag: string): string {
    s.stripe.addCharge({ id: `ch_${tag}`, customer: s.customerId, paymentIntent: `pi_${tag}` });
    s.stripe.addInvoice({
      id: `in_${tag}`,
      customer: s.customerId,
      amountPaid: 4900,
      paidAt: ago(30 * DAY),
      paymentIntent: { id: `pi_${tag}`, status: 'succeeded', paymentStatus: 'paid' },
    });
    return `ch_${tag}`;
  }

  const dispute = (id: string, chargeId: string, status: string) =>
    FakeStripe.dispute({ id, charge: chargeId, status, created: ago(10 * DAY) });

  it('BIL-018: una contestazione creata porta il negozio in payment_failed e accoda l’avviso; la chiusura won lo riporta ad active con paid_at = data dell’evento di chiusura, con lo stesso dispute_id', async () => {
    const s = await scenario('dwon');
    const ch = charge(s, 'dwon');
    const created = s.event('dc', 'charge.dispute.created', ago(5 * DAY), dispute('dp_won', ch, 'needs_response'));
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('payment_failed');
    expect(alerts(s.boss)).toEqual(['dispute_opened']);
    const closedAt = ago(1000);
    const closed = s.event('dclose', 'charge.dispute.closed', closedAt, dispute('dp_won', ch, 'won'));
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('active');
    expect((await eventOf(created)).dispute_id).toBe('dp_won');
    expect((await eventOf(closed)).dispute_id).toBe('dp_won');
    expect((await eventOf(closed)).paid_at?.getTime()).toBe(Math.floor(closedAt.getTime() / 1000) * 1000);
    expect(alerts(s.boss)).toEqual(['dispute_opened']);
  });

  it('BIL-018: chiusa lost lascia il negozio in payment_failed, senza un secondo avviso', async () => {
    const s = await scenario('dlost');
    const ch = charge(s, 'dlost');
    s.event('dc', 'charge.dispute.created', ago(2 * DAY), dispute('dp_lost', ch, 'needs_response'));
    await s.sync();
    s.event('dclose', 'charge.dispute.closed', ago(1000), dispute('dp_lost', ch, 'lost'));
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('payment_failed');
    expect(alerts(s.boss)).toEqual(['dispute_opened']);
  });

  it('BIL-018: una richiesta di informazioni lascia il negozio active, senza avvisi né dispute_id, e la sua chiusura warning_closed non imposta paid_at', async () => {
    const s = await scenario('inquiry');
    const ch = charge(s, 'inquiry');
    const created = s.event(
      'dc',
      'charge.dispute.created',
      ago(2 * DAY),
      dispute('dp_inq', ch, 'warning_needs_response'),
    );
    const closed = s.event('dclose', 'charge.dispute.closed', ago(1000), dispute('dp_inq', ch, 'warning_closed'));
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('active');
    expect(alerts(s.boss)).toEqual([]);
    expect(await eventOf(created)).toMatchObject({ dispute_id: null, failed_at: null });
    expect(await eventOf(closed)).toMatchObject({ dispute_id: null, paid_at: null });
  });

  it('BIL-018: la richiesta che diventa contestazione (charge.dispute.updated da warning_needs_response a needs_response) porta a payment_failed, con failed_at = created dell’aggiornamento e un solo avviso anche con un aggiornamento successivo', async () => {
    const s = await scenario('escalate');
    const ch = charge(s, 'escalate');
    s.event('dc', 'charge.dispute.created', ago(3 * DAY), dispute('dp_esc', ch, 'warning_needs_response'));
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('active');
    const escalatedAt = ago(DAY);
    const esc = s.event('upd', 'charge.dispute.updated', escalatedAt, dispute('dp_esc', ch, 'needs_response'), {
      status: 'warning_needs_response',
    });
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('payment_failed');
    expect((await eventOf(esc)).failed_at?.getTime()).toBe(Math.floor(escalatedAt.getTime() / 1000) * 1000);
    expect((await eventOf(esc)).dispute_id).toBe('dp_esc');
    const review = s.event('upd2', 'charge.dispute.updated', ago(1000), dispute('dp_esc', ch, 'under_review'), {
      status: 'needs_response',
    });
    await s.sync();
    expect(await eventOf(review)).toMatchObject({ failed_at: null, dispute_id: null });
    expect(alerts(s.boss)).toEqual(['dispute_opened']);
  });

  it('BIL-018: un charge.dispute.closed lost senza creazione registrata (richiesta Discover chiusa subito) vale come creazione: payment_failed e avviso (decisione 2)', async () => {
    const s = await scenario('discover');
    const ch = charge(s, 'discover');
    const closedAt = ago(1000);
    const id = s.event('dclose', 'charge.dispute.closed', closedAt, dispute('dp_disc', ch, 'lost'));
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('payment_failed');
    expect((await eventOf(id)).failed_at?.getTime()).toBe(Math.floor(closedAt.getTime() / 1000) * 1000);
    expect(alerts(s.boss)).toEqual(['dispute_opened']);
  });

  it('BIL-018: un charge.dispute.closed lost senza creazione registrata, lasciato in attesa con multiple_subscriptions, si salva senza created_at_stripe né date; risolta l’attesa, riletto, vale come creazione: payment_failed e avviso (correzione 8)', async () => {
    const s = await scenario('dmulti');
    const ch = charge(s, 'dmulti');
    s.stripe.addSubscription({
      id: 'sub_dmulti_2',
      customer: s.customerId,
      status: 'active',
      created: ago(1000),
      items: [{ id: 'si_dmulti_2', product: 'prod_bottega', metadataCode: 'bottega' }],
    });
    const closedAt = ago(1000);
    const id = s.event('dclose', 'charge.dispute.closed', closedAt, dispute('dp_dmulti', ch, 'lost'));
    expect(await s.sync()).toMatchObject({ outcome: 'multiple_subscriptions' });
    expect(await eventOf(id)).toMatchObject({
      processed_at: null,
      error: 'multiple_subscriptions',
      created_at_stripe: null,
      failed_at: null,
      paid_at: null,
      charge_id: ch,
      dispute_id: 'dp_dmulti',
    });
    const extra = s.stripe.subscriptionsById.get('sub_dmulti_2')!;
    s.stripe.subscriptionsById.set('sub_dmulti_2', {
      ...extra,
      status: 'canceled',
      ended_at: Math.floor(Date.now() / 1000),
    });
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('payment_failed');
    expect((await eventOf(id)).failed_at?.getTime()).toBe(Math.floor(closedAt.getTime() / 1000) * 1000);
    expect(alerts(s.boss)).toEqual(['multiple_subscriptions', 'dispute_opened']);
  });

  it('BIL-018: la vittoria tardiva (charge.dispute.updated da lost a won) riporta ad active e accoda un avviso (decisione 3)', async () => {
    const s = await scenario('latewin');
    const ch = charge(s, 'latewin');
    s.event('dc', 'charge.dispute.created', ago(20 * DAY), dispute('dp_late', ch, 'needs_response'));
    s.event('dclose', 'charge.dispute.closed', ago(5 * DAY), dispute('dp_late', ch, 'lost'));
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('payment_failed');
    s.event('upd', 'charge.dispute.updated', ago(1000), dispute('dp_late', ch, 'won'), { status: 'lost' });
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('active');
    expect(alerts(s.boss)).toEqual(['dispute_opened', 'dispute_late_win']);
  });

  it('BIL-018: una contestazione prevented non cambia lo stato e accoda l’avviso «stato inatteso» (decisione 1)', async () => {
    const s = await scenario('prevented');
    const ch = charge(s, 'prevented');
    const id = s.event('dc', 'charge.dispute.created', ago(1000), dispute('dp_prev', ch, 'prevented'));
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('active');
    expect(await eventOf(id)).toMatchObject({ dispute_id: null, failed_at: null });
    expect((await eventOf(id)).processed_at).not.toBeNull();
    expect(alerts(s.boss)).toEqual(['dispute_unexpected_status']);
  });
});

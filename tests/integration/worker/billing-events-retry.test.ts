import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { runBillingEventsRetry } from '@/server/billing/events-retry';
import { runBillingSync } from '@/server/billing/sync';
import { closeDb } from '@/server/db/client';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { insertSdiInvoice } from '../../fixtures/sdi-invoices';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';
import { FakeStripe, stripeError } from '../../fixtures/stripe-fake';

// Il controllo periodico billing.events.retry (05 §Lavori periodici e §Endpoint «Eventi senza cliente»; BIL-006,
// BIL-018; 02 stripe_events_pending_customers, stripe_events_set_customer, stripe_events_exhausted; note del piano di
// BIL-T05, decisione 7 e nota «Funzioni»). runBillingEventsRetry(deps) gira con il pool del processo (app_worker):
// - accoda billing.sync { customerId } (singletonKey = cliente) per ogni cliente con eventi non elaborati ricevuti da più
//   di 5 minuti e attempts < 10;
// - per gli eventi senza cliente, con la stessa attesa, rilegge l'evento e la charge (contestazioni: dispute.charge;
//   charge.refunded: la charge stessa; refund.*: refund.charge) e ne prende il cliente, lo salva con
//   stripe_events_set_customer e accoda billing.sync; chiude con no_customer solo quelli che restano senza; un errore
//   di Stripe nella rilettura incrementa attempts e scrive error; un evento che Stripe non ha più si chiude con
//   resource_missing;
// - per gli eventi con attempts >= 10, stripe_events_exhausted() li restituisce una volta sola e il lavoro accoda un
//   avviso ad ADMIN_ALERT_EMAIL.
// Il lavoro guarda le righe di tutti i clienti: per questo le prove di stripe_events_pending_customers e di
// stripe_events_exhausted stanno solo qui, i test di questo file girano in fila e ognuno controlla solo le proprie righe
// e i propri clienti. Il tempo si sposta retrodatando received_at (00 §5), mai con un orologio finto. pg-boss e il client
// Stripe sono finti; gli eventi e i clienti portano un suffisso casuale di questo file e si cancellano alla fine.
// Da BIL-T11 (05 §Lavori periodici; BIL-016; note del piano, decisione 19): una volta al giorno, solo nell'esecuzione
// che parte in [8:00, 8:05) di Roma, il lavoro legge sdi_invoices_stale(1) e, se ci sono righe, accoda un solo avviso
// stale_daily (modello invoicing-alert) con i loro id; l'esito ha staleReported, il numero delle righe segnalate (0
// fuori dalla finestra). La finestra si valuta in JavaScript: qui, e solo qui, con l'orologio iniettato nel gestore
// (deps.now, 00 §5); l'età delle righe si sposta retrodatando created_at. Dal piano rivisto di BIL-T11 (R4) lo stesso
// avviso porta anche filesMissingIds, le righe sent o accepted senza i file salvati nell'archivio emesse da più di un
// giorno (sdi_invoices_without_files(1), negozi non is_test); l'avviso parte se almeno una delle due liste non è vuota,
// e l'esito ha filesMissingReported (0 fuori dalla finestra).

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const ADMIN = 'avvisi-bilt05-retry@example.com';
const PREFIX = `evt_bilt05_retry_${RUN}_`;
const eventId = (tag: string) => `${PREFIX}${tag}`;
const customer = (tag: string) => `cus_bilt05_retry_${RUN}_${tag}`;
const shops: TestShop[] = [];

afterAll(async () => {
  await owner().query('DELETE FROM public.stripe_events WHERE id LIKE $1', [`${PREFIX}%`]);
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await closeRolePools();
  await closeDb();
});

function fakeBoss() {
  const sent: { name: string; data: Record<string, unknown>; options: Record<string, unknown> }[] = [];
  return {
    sent,
    send: async (name: string, data: object, options: object) => {
      sent.push({ name, data: data as Record<string, unknown>, options: options as Record<string, unknown> });
      return `job-${sent.length}`;
    },
  };
}

type Boss = ReturnType<typeof fakeBoss>;

/** I clienti per cui il lavoro ha accodato billing.sync, fra quelli di questo file. */
function syncedCustomers(boss: Boss): string[] {
  return boss.sent
    .filter((job) => job.name === 'billing.sync')
    .map((job) => {
      // retryLimit 0: i nuovi tentativi li fa solo questo lavoro (correzione 4 della revisione, 05 passo 8).
      expect(job.options).toEqual({ singletonKey: job.data.customerId, retryLimit: 0 });
      return String(job.data.customerId);
    })
    .filter((id) => id.startsWith(`cus_bilt05_retry_${RUN}_`));
}

function alertsOf(boss: Boss): { kind: string; eventIds?: string[] }[] {
  return boss.sent
    .filter((job) => job.name === 'email.send' && job.data.template === 'billing-alert')
    .map((job) => job.data.data as { kind: string; eventIds?: string[] });
}

/** Una riga di stripe_events come la scrive il webhook, con received_at retrodatato di `minutes` minuti. */
async function recordEvent(
  id: string,
  type: string,
  customerId: string | null,
  minutes: number,
  extra: Record<string, unknown> = {},
) {
  const columns = ['id', 'type', 'customer_id', ...Object.keys(extra)];
  const values = [id, type, customerId, ...Object.values(extra)];
  await owner().query(
    `INSERT INTO public.stripe_events (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
    values,
  );
  await owner().query(`UPDATE public.stripe_events SET received_at = now() - make_interval(mins => $2) WHERE id = $1`, [
    id,
    minutes,
  ]);
}

async function eventOf(id: string) {
  const result = await owner().query<{
    customer_id: string | null;
    processed_at: Date | null;
    attempts: number;
    error: string | null;
    alerted_at: Date | null;
  }>('SELECT customer_id, processed_at, attempts, error, alerted_at FROM public.stripe_events WHERE id = $1', [id]);
  return result.rows[0]!;
}

const run = (stripe: FakeStripe, boss: Boss) => runBillingEventsRetry({ stripe, boss, adminAlertEmail: ADMIN });

describe('stripe_events_pending_customers (BIL-006, BIL-018)', () => {
  it('BIL-006 BIL-018: raggruppa per cliente gli eventi non elaborati più vecchi dell’attesa, con attempts < 10, più una riga senza cliente con la stessa attesa', async () => {
    const cus = customer('groups');
    await recordEvent(eventId('g-old-1'), 'invoice.paid', cus, 10);
    await recordEvent(eventId('g-old-2'), 'invoice.paid', cus, 10);
    await recordEvent(eventId('g-new'), 'invoice.paid', cus, 0);
    await recordEvent(eventId('g-tired'), 'invoice.paid', cus, 10, { attempts: 10 });
    await recordEvent(eventId('g-done'), 'invoice.paid', cus, 10, { processed_at: new Date() });
    await recordEvent(eventId('g-null-old'), 'charge.dispute.created', null, 10);
    await recordEvent(eventId('g-null-new'), 'charge.dispute.created', null, 0);
    const result = await rolePool('worker').query<{ customer_id: string | null; event_ids: string[] }>(
      "SELECT * FROM public.stripe_events_pending_customers(interval '5 minutes')",
    );
    const mine = (ids: readonly string[]) => ids.filter((id) => id.startsWith(`${PREFIX}g-`)).sort();
    expect(mine(result.rows.find((row) => row.customer_id === cus)?.event_ids ?? [])).toEqual(
      [eventId('g-old-1'), eventId('g-old-2')].sort(),
    );
    expect(result.rows.filter((row) => row.customer_id === null)).toHaveLength(1);
    expect(mine(result.rows.find((row) => row.customer_id === null)?.event_ids ?? [])).toEqual([eventId('g-null-old')]);
    // Le righe di questo test non servono più: chiuse, non disturbano i test che seguono.
    await owner().query('UPDATE public.stripe_events SET processed_at = now() WHERE id LIKE $1', [`${PREFIX}g-%`]);
  });
});

describe('billing.events.retry: riprese (BIL-006)', () => {
  it('BIL-006: un evento registrato senza lavoro accodato (arresto simulato), con received_at retrodatato di oltre 5 minuti, viene accodato con billing.sync e la sincronizzazione lo elabora', async () => {
    const shop = await createTestShop(owner(), 'retry-crash');
    shops.push(shop);
    const cus = customer('crash');
    await owner().query('INSERT INTO public.subscriptions (shop_id, stripe_customer_id) VALUES ($1::uuid, $2)', [
      shop.id,
      cus,
    ]);
    const stripe = new FakeStripe();
    stripe.addCustomer(cus, shop.id);
    stripe.addSubscription({
      id: 'sub_retry_crash',
      customer: cus,
      status: 'active',
      created: new Date(Date.now() - 20 * 86_400_000),
      items: [{ id: 'si_retry_crash', product: 'prod_bottega', metadataCode: 'bottega' }],
    });
    stripe.addInvoice({ id: 'in_crash', customer: cus, status: 'open' });
    stripe.addEvent({
      id: eventId('crash'),
      type: 'invoice.payment_failed',
      created: new Date(Date.now() - 600_000),
      object: { id: 'in_crash', customer: cus },
    });
    await recordEvent(eventId('crash'), 'invoice.payment_failed', cus, 6);
    const boss = fakeBoss();
    await run(stripe, boss);
    expect(syncedCustomers(boss)).toEqual([cus]);
    await runBillingSync({ stripe, boss, adminAlertEmail: ADMIN }, { customerId: cus });
    expect((await eventOf(eventId('crash'))).processed_at).not.toBeNull();
    const status = await owner().query<{ status: string }>('SELECT status FROM public.shops WHERE id = $1::uuid', [
      shop.id,
    ]);
    expect(status.rows[0]?.status).toBe('payment_failed');
  });

  it('BIL-006: un evento ricevuto da meno di 5 minuti (lo sta già elaborando il lavoro del webhook) e uno esaurito non si accodano', async () => {
    const fresh = customer('fresh');
    const tired = customer('tired');
    await recordEvent(eventId('fresh'), 'invoice.paid', fresh, 1);
    await recordEvent(eventId('tired'), 'invoice.paid', tired, 30, { attempts: 10, alerted_at: new Date() });
    const boss = fakeBoss();
    await run(new FakeStripe(), boss);
    expect(syncedCustomers(boss).filter((id) => id === fresh || id === tired)).toEqual([]);
    await owner().query('UPDATE public.stripe_events SET processed_at = now() WHERE id = ANY($1::text[])', [
      [eventId('fresh'), eventId('tired')],
    ]);
  });
});

describe('billing.events.retry: eventi senza cliente (BIL-018)', () => {
  it('BIL-018: una contestazione registrata dal webhook con cliente nullo riceve il cliente dalla charge contestata (stripe_events_set_customer), viene accodata, e la sincronizzazione porta il negozio in payment_failed con l’avviso all’amministratore', async () => {
    const shop = await createTestShop(owner(), 'retry-disp');
    shops.push(shop);
    const cus = customer('dispute');
    await owner().query('INSERT INTO public.subscriptions (shop_id, stripe_customer_id) VALUES ($1::uuid, $2)', [
      shop.id,
      cus,
    ]);
    const stripe = new FakeStripe();
    stripe.addCustomer(cus, shop.id);
    stripe.addSubscription({
      id: 'sub_retry_dispute',
      customer: cus,
      status: 'active',
      created: new Date(Date.now() - 40 * 86_400_000),
      items: [{ id: 'si_retry_dispute', product: 'prod_bottega', metadataCode: 'bottega' }],
    });
    stripe.addCharge({ id: 'ch_retry_dispute', customer: cus, paymentIntent: 'pi_retry_dispute' });
    stripe.addInvoice({
      id: 'in_retry_dispute',
      customer: cus,
      amountPaid: 4900,
      paidAt: new Date(Date.now() - 30 * 86_400_000),
      paymentIntent: { id: 'pi_retry_dispute', status: 'succeeded', paymentStatus: 'paid' },
    });
    stripe.addEvent({
      id: eventId('dispute'),
      type: 'charge.dispute.created',
      created: new Date(Date.now() - 600_000),
      // L'oggetto Dispute non ha customer.
      object: FakeStripe.dispute({
        id: 'dp_retry',
        charge: 'ch_retry_dispute',
        status: 'needs_response',
        created: new Date(Date.now() - 600_000),
      }),
    });
    await recordEvent(eventId('dispute'), 'charge.dispute.created', null, 6);
    const boss = fakeBoss();
    await run(stripe, boss);
    expect((await eventOf(eventId('dispute'))).customer_id).toBe(cus);
    expect(syncedCustomers(boss)).toEqual([cus]);
    expect(stripe.callsTo('charges.retrieve:ch_retry_dispute')).toHaveLength(1);
    await runBillingSync({ stripe, boss, adminAlertEmail: ADMIN }, { customerId: cus });
    const status = await owner().query<{ status: string }>('SELECT status FROM public.shops WHERE id = $1::uuid', [
      shop.id,
    ]);
    expect(status.rows[0]?.status).toBe('payment_failed');
    expect(alertsOf(boss).map((alert) => alert.kind)).toEqual(['dispute_opened']);
  });

  it('BIL-018 BIL-016: charge.refunded senza cliente lo prende dalla charge, refund.updated senza cliente dalla charge del rimborso (decisione 7)', async () => {
    const cus = customer('refund');
    const stripe = new FakeStripe();
    stripe.addCharge({ id: 'ch_retry_refund', customer: cus, paymentIntent: null });
    stripe.addRefund({ id: 're_retry', charge: 'ch_retry_refund', customer: null });
    stripe.addEvent({
      id: eventId('refunded'),
      type: 'charge.refunded',
      created: new Date(),
      object: { id: 'ch_retry_refund', object: 'charge', customer: null },
    });
    stripe.addEvent({
      id: eventId('refund-upd'),
      type: 'refund.updated',
      created: new Date(),
      object: { id: 're_retry', object: 'refund', charge: 'ch_retry_refund', customer: null },
    });
    await recordEvent(eventId('refunded'), 'charge.refunded', null, 6);
    await recordEvent(eventId('refund-upd'), 'refund.updated', null, 6);
    const boss = fakeBoss();
    await run(stripe, boss);
    expect((await eventOf(eventId('refunded'))).customer_id).toBe(cus);
    expect((await eventOf(eventId('refund-upd'))).customer_id).toBe(cus);
    expect(syncedCustomers(boss)).toEqual([cus]);
    await owner().query('UPDATE public.stripe_events SET processed_at = now() WHERE id = ANY($1::text[])', [
      [eventId('refunded'), eventId('refund-upd')],
    ]);
  });

  it('BIL-018: un evento che resta senza cliente anche dopo la rilettura si chiude con no_customer, senza accodare nulla', async () => {
    const stripe = new FakeStripe();
    stripe.addCharge({ id: 'ch_retry_anon', customer: null, paymentIntent: null });
    stripe.addEvent({
      id: eventId('anon'),
      type: 'charge.dispute.created',
      created: new Date(),
      object: FakeStripe.dispute({
        id: 'dp_anon',
        charge: 'ch_retry_anon',
        status: 'needs_response',
        created: new Date(),
      }),
    });
    await recordEvent(eventId('anon'), 'charge.dispute.created', null, 6);
    const boss = fakeBoss();
    await run(stripe, boss);
    const row = await eventOf(eventId('anon'));
    expect(row).toMatchObject({ customer_id: null, error: 'no_customer' });
    expect(row.processed_at).not.toBeNull();
  });

  it('BIL-018: un errore di Stripe nella rilettura incrementa attempts e scrive error, e l’evento resta da elaborare; un evento che Stripe non ha più si chiude con resource_missing', async () => {
    const stripe = new FakeStripe();
    stripe.addEvent({
      id: eventId('flaky'),
      type: 'charge.dispute.created',
      created: new Date(),
      object: FakeStripe.dispute({ id: 'dp_flaky', charge: 'ch_flaky', status: 'needs_response', created: new Date() }),
    });
    stripe.failing = { prefix: 'charges.retrieve:ch_flaky', error: stripeError('api_connection_error') };
    await recordEvent(eventId('flaky'), 'charge.dispute.created', null, 6);
    await recordEvent(eventId('missing'), 'charge.dispute.created', null, 6);
    await run(stripe, fakeBoss());
    const flaky = await eventOf(eventId('flaky'));
    expect(flaky).toMatchObject({ customer_id: null, processed_at: null, attempts: 1 });
    expect(flaky.error).not.toBeNull();
    const missing = await eventOf(eventId('missing'));
    expect(missing).toMatchObject({ error: 'resource_missing' });
    expect(missing.processed_at).not.toBeNull();
    await owner().query('UPDATE public.stripe_events SET processed_at = now() WHERE id = $1', [eventId('flaky')]);
  });
});

describe('billing.events.retry: eventi esauriti (BIL-006)', () => {
  it('BIL-006: stripe_events_exhausted restituisce gli eventi non elaborati con attempts >= 10 non ancora segnalati e li segna (alerted_at) in modo atomico: una seconda chiamata non li restituisce', async () => {
    const cus = customer('exhausted-fn');
    await recordEvent(eventId('x-fn'), 'invoice.paid', cus, 60, { attempts: 10, error: 'stripe_unreachable' });
    const first = await rolePool('worker').query<{ id: string; customer_id: string; attempts: number; error: string }>(
      'SELECT * FROM public.stripe_events_exhausted()',
    );
    expect(first.rows.find((row) => row.id === eventId('x-fn'))).toEqual({
      id: eventId('x-fn'),
      customer_id: cus,
      attempts: 10,
      error: 'stripe_unreachable',
    });
    expect((await eventOf(eventId('x-fn'))).alerted_at).not.toBeNull();
    const second = await rolePool('worker').query<{ id: string }>('SELECT * FROM public.stripe_events_exhausted()');
    expect(second.rows.map((row) => row.id)).not.toContain(eventId('x-fn'));
  });

  it('BIL-006: il lavoro accoda un avviso ad ADMIN_ALERT_EMAIL per gli eventi esauriti, una volta sola: all’esecuzione successiva non ripete l’avviso', async () => {
    const cus = customer('exhausted-job');
    await recordEvent(eventId('x-job'), 'invoice.paid', cus, 60, { attempts: 10, error: 'stripe_unreachable' });
    const boss = fakeBoss();
    await run(new FakeStripe(), boss);
    const exhausted = alertsOf(boss).filter((alert) => alert.kind === 'events_exhausted');
    expect(exhausted).toHaveLength(1);
    expect(exhausted[0]?.eventIds).toContain(eventId('x-job'));
    const again = fakeBoss();
    await run(new FakeStripe(), again);
    expect(alertsOf(again).flatMap((alert) => alert.eventIds ?? [])).not.toContain(eventId('x-job'));
    expect(syncedCustomers(boss).filter((id) => id === cus)).toEqual([]);
  });
});

describe('billing.events.retry: la segnalazione giornaliera delle fatture elettroniche (BIL-016)', () => {
  /** Righe di questo file: una error e una rejected di più di un giorno, una rejected riemessa, una error recente. */
  async function staleRows() {
    const shop = await createTestShop(owner(), `retry-sdi-${shops.length + 1}`);
    shops.push(shop);
    const tag = randomBytes(4).toString('hex');
    const errorOld = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${tag}_e`,
      status: 'error',
      error: 'http_503',
      createdMinutesAgo: 1500,
    });
    const rejectedOld = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${tag}_r`,
      status: 'rejected',
      createdMinutesAgo: 1500,
    });
    const reissued = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${tag}_rr`,
      status: 'rejected',
      createdMinutesAgo: 1500,
    });
    await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${tag}_rr`,
      status: 'sent',
      providerId: `fake-${tag}`,
    });
    const errorNew = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${tag}_en`,
      status: 'error',
      createdMinutesAgo: 60,
    });
    return { errorOld, rejectedOld, reissued, errorNew };
  }

  const staleAlerts = (boss: Boss) =>
    boss.sent
      .filter((job) => job.name === 'email.send' && job.data.template === 'invoicing-alert')
      .map((job) => job.data.data as { kind: string; sdiInvoiceIds?: string[] });

  // Dicembre: Roma è UTC+1, quindi le 8:02 di Roma sono le 7:02 UTC; luglio: UTC+2.
  it.each([
    ['8:02 di dicembre', '2026-12-15T07:02:00Z'],
    ['8:00 in punto', '2026-12-15T07:00:00Z'],
    ['8:04 di luglio (ora legale)', '2026-07-15T06:04:00Z'],
  ])(
    'BIL-016: alle %s di Roma accoda un solo avviso stale_daily con le righe error e rejected di più di un giorno, senza la rejected già riemessa né quella recente',
    async (_label, iso) => {
      const rows = await staleRows();
      const boss = fakeBoss();
      const result = await runBillingEventsRetry({
        stripe: new FakeStripe(),
        boss,
        adminAlertEmail: ADMIN,
        now: () => new Date(iso),
      });
      const alerts = staleAlerts(boss);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]?.kind).toBe('stale_daily');
      const ids = alerts[0]?.sdiInvoiceIds ?? [];
      expect(ids).toEqual(expect.arrayContaining([rows.errorOld.id, rows.rejectedOld.id]));
      expect(ids).not.toContain(rows.reissued.id);
      expect(ids).not.toContain(rows.errorNew.id);
      expect(result.staleReported).toBe(ids.length);
      const email = boss.sent.find((job) => job.data.template === 'invoicing-alert');
      expect(email?.data.to).toBe(ADMIN);
    },
  );

  it.each([
    ['8:05 (fuori dall’intervallo semiaperto)', '2026-12-15T07:05:00Z'],
    ['7:55', '2026-12-15T06:55:00Z'],
    ['20:02', '2026-12-15T19:02:00Z'],
  ])('BIL-016: alle %s di Roma non accoda la segnalazione giornaliera', async (_label, iso) => {
    await staleRows();
    const boss = fakeBoss();
    const result = await runBillingEventsRetry({
      stripe: new FakeStripe(),
      boss,
      adminAlertEmail: ADMIN,
      now: () => new Date(iso),
    });
    expect(staleAlerts(boss)).toEqual([]);
    expect(result.staleReported).toBe(0);
  });
});

describe('billing.events.retry: i documenti rimasti senza file nella segnalazione giornaliera (BIL-016, piano rivisto R4)', () => {
  it('BIL-016: alle 8:02 di Roma l’avviso stale_daily elenca in filesMissingIds le righe accepted senza file emesse da più di un giorno, non quelle con i file né quelle di un’ora fa', async () => {
    const shop = await createTestShop(owner(), `rfiles-${shops.length + 1}`);
    shops.push(shop);
    const tag = randomBytes(4).toString('hex');
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const missing = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${tag}_fm1`,
      status: 'accepted',
      providerId: `fake-${tag}-fm1`,
      issuedAt: twoDaysAgo,
    });
    const saved = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${tag}_fm2`,
      status: 'accepted',
      providerId: `fake-${tag}-fm2`,
      issuedAt: twoDaysAgo,
      filesSavedAt: new Date(),
    });
    const recent = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${tag}_fm3`,
      status: 'sent',
      providerId: `fake-${tag}-fm3`,
      issuedAt: new Date(),
    });
    const boss = fakeBoss();
    const result = await runBillingEventsRetry({
      stripe: new FakeStripe(),
      boss,
      adminAlertEmail: ADMIN,
      now: () => new Date('2026-12-15T07:02:00Z'),
    });
    const alerts = boss.sent
      .filter((job) => job.name === 'email.send' && job.data.template === 'invoicing-alert')
      .map((job) => job.data.data as { kind: string; filesMissingIds?: string[] });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.kind).toBe('stale_daily');
    const ids = alerts[0]?.filesMissingIds ?? [];
    expect(ids).toContain(missing.id);
    expect(ids).not.toContain(saved.id);
    expect(ids).not.toContain(recent.id);
    expect(result.filesMissingReported).toBe(ids.length);
  });

  it('BIL-016: fuori dalla finestra delle 8:00 filesMissingReported è 0 e non parte nessun avviso stale_daily', async () => {
    const boss = fakeBoss();
    const result = await runBillingEventsRetry({
      stripe: new FakeStripe(),
      boss,
      adminAlertEmail: ADMIN,
      now: () => new Date('2026-12-15T10:02:00Z'),
    });
    expect(result.filesMissingReported).toBe(0);
    expect(boss.sent.filter((job) => job.data.template === 'invoicing-alert')).toEqual([]);
  });
});

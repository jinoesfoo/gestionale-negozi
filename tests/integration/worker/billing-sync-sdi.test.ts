import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { runBillingSync, type BillingSyncDeps } from '@/server/billing/sync';
import { closeDb } from '@/server/db/client';
import { runInvoicingSdi } from '@/server/invoicing/issue';
import { createFakeInvoicingProvider } from '@/server/invoicing/providers/fake';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { romeToday, sdiInvoicesOf, setSdiStatus, type SdiRow } from '../../fixtures/sdi-invoices';
import { COMPLETE_FISCAL_DATA, setFiscalData } from '../../fixtures/shop-billing';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';
import { FakeStripe } from '../../fixtures/stripe-fake';

// La fattura elettronica dal lato di `billing.sync` (05 BIL-016; §Lavoro `billing.sync`, passi 0, 6 e 7; §Fattura
// elettronica, «Chi inserisce e accoda»; note del piano di BIL-T11, decisioni 2, 3, 7, 10, 11, 12 e 13), sul database
// vero con lo Stripe finto (tests/fixtures/stripe-fake.ts) e una pg-boss finta che raccoglie gli invii. Il contratto:
// - per ogni invoice.paid con totale positivo billing.sync inserisce, nella transazione dei passi 3–7, la riga queued di
//   sdi_invoices (kind invoice) con amount_cents (il totale, bollo compreso), bollo_cents, le righe del documento
//   (src/server/invoicing/document.ts), il numero del contatore annuo (solo cifre) e la data di oggi a Roma, e il numero
//   della fattura Stripe; dopo il commit accoda invoicing.sdi { shopId, stripeInvoiceId, kind, sdiInvoiceId } con
//   singletonKey la fattura Stripe; un documento che ha già una riga non rejected non ne riceve un'altra; un totale ≤ 0
//   non produce nulla; con le righe oltre la prima pagina le legge tutte (invoices.listLineItems);
// - per ogni charge.refunded con fattura collegata elenca i rimborsi della charge (refunds.list) e per ogni rimborso
//   succeeded inserisce una nota di credito (kind credit_note, refund_id, importo del rimborso) e accoda invoicing.sdi
//   { …, kind: 'credit_note', refundId } con singletonKey il rimborso; i rimborsi già fatturati non si duplicano;
//   pending e failed non producono nulla; refund.updated con il rimborso succeeded vale come un charge.refunded
//   limitato a quel rimborso; refund.failed non produce nulla e si chiude elaborato;
// - una nota di credito si inserisce solo se la fattura della piattaforma per quella fattura Stripe è sent o accepted:
//   altrimenti l'evento resta non elaborato con error invoice_not_issued, attempts invariato e i campi salvati, e
//   l'avviso invoice_not_issued ad ADMIN_ALERT_EMAIL parte una sola volta; quando la fattura è emessa, la sincronizzazione
//   successiva inserisce una sola nota di credito, rileggendo la charge per id;
// - un invoice.paid di un documento con sole righe rejected non inserisce nulla e accoda l'avviso document_rejected_only;
// - un rimborso fallito (refund.failed, o refund.updated canceled) di un rimborso già in sdi_invoices accoda l'avviso
//   refund_failed_after_credit_note (decisione 12); amount_paid diverso dal totale l'avviso invoice_amount_mismatch
//   (decisione 10);
// - un errore forzato al passo 7 annulla anche la riga; un accodamento di invoicing.sdi che fallisce dopo il commit non
//   fa fallire la sincronizzazione (la riga la riaccoda invoicing.pollStatus dopo 15 minuti).
// Gli avvisi sono email.send con il modello billing-alert. Eventi, clienti e negozi portano un suffisso casuale di
// questo file; i negozi con righe si cancellano con purge_shop (decisione 14).

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const ADMIN = 'avvisi-bilt11@example.com';
const DAY = 24 * 60 * 60 * 1000;
const shops: TestShop[] = [];
const pendingInserts: Promise<unknown>[] = [];
let shopCounter = 0;

afterAll(async () => {
  await owner().query('DELETE FROM public.stripe_events WHERE id LIKE $1', [`evt_bilt11_sync_${RUN}_%`]);
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await closeRolePools();
  await closeDb();
});

interface Sent {
  name: string;
  data: Record<string, unknown>;
  options?: Record<string, unknown>;
}

function fakeBoss(options: { failOn?: string } = {}) {
  const sent: Sent[] = [];
  return {
    sent,
    send: async (name: string, data: object, sendOptions?: object) => {
      if (options.failOn === name) throw new Error(`accodamento di ${name} non riuscito (prova)`);
      sent.push({
        name,
        data: data as Record<string, unknown>,
        ...(sendOptions === undefined ? {} : { options: sendOptions as Record<string, unknown> }),
      });
      return `job-${sent.length}`;
    },
  };
}

type Boss = ReturnType<typeof fakeBoss>;

const sdiJobs = (boss: Boss) => boss.sent.filter((job) => job.name === 'invoicing.sdi');

function alerts(boss: Boss): Record<string, unknown>[] {
  return boss.sent
    .filter((job) => job.name === 'email.send' && job.data.template === 'billing-alert')
    .map((job) => {
      expect(job.data.to).toBe(ADMIN);
      return job.data.data as Record<string, unknown>;
    });
}

const alertKinds = (boss: Boss) => alerts(boss).map((alert) => String(alert.kind));

interface Scenario {
  shop: TestShop;
  customerId: string;
  stripe: FakeStripe;
  boss: Boss;
  deps: BillingSyncDeps;
  /** Registra l'evento come il webhook e lo mette nello Stripe finto; restituisce l'id. */
  event(tag: string, type: string, object: Record<string, unknown>, created?: Date): string;
  sync(): ReturnType<typeof runBillingSync>;
  /** Una fattura di abbonamento pagata, con il suo PaymentIntent e la sua charge. */
  paidInvoice(
    tag: string,
    options: {
      total: number;
      amountPaid?: number;
      number?: string | null;
      lines?: readonly { description: string | null; amount: number }[];
      firstLines?: number;
    },
  ): { invoiceId: string; chargeId: string; paymentIntentId: string };
  rows(): Promise<SdiRow[]>;
}

async function scenario(tag: string, bossOptions: { failOn?: string } = {}): Promise<Scenario> {
  shopCounter += 1;
  const shop = await createTestShop(owner(), `sdis-${shopCounter}`);
  shops.push(shop);
  await setFiscalData(owner(), shop.id, COMPLETE_FISCAL_DATA);
  const customerId = `cus_bilt11_sync_${RUN}_${tag}`;
  await owner().query('INSERT INTO public.subscriptions (shop_id, stripe_customer_id) VALUES ($1::uuid, $2)', [
    shop.id,
    customerId,
  ]);
  const stripe = new FakeStripe();
  stripe.addCustomer(customerId, shop.id);
  stripe.addSubscription({
    id: `sub_${RUN}_${tag}`,
    customer: customerId,
    status: 'active',
    created: new Date(Date.now() - 20 * DAY),
    items: [
      { id: `si_${RUN}_${tag}`, product: 'prod_bottega', metadataCode: 'bottega', lookupKey: 'plan_bottega_monthly' },
    ],
  });
  const boss = fakeBoss(bossOptions);
  const deps: BillingSyncDeps = { stripe, boss, adminAlertEmail: ADMIN };
  let counter = 0;
  return {
    shop,
    customerId,
    stripe,
    boss,
    deps,
    event(eventTag, type, object, created = new Date()) {
      counter += 1;
      const id = `evt_bilt11_sync_${RUN}_${tag}_${counter}_${eventTag}`;
      stripe.addEvent({ id, type, created, object });
      pendingInserts.push(
        owner().query('INSERT INTO public.stripe_events (id, type, customer_id) VALUES ($1, $2, $3)', [
          id,
          type,
          customerId,
        ]),
      );
      return id;
    },
    async sync() {
      await Promise.all(pendingInserts.splice(0));
      return runBillingSync(deps, { customerId });
    },
    paidInvoice(invoiceTag, options) {
      const invoiceId = `in_${RUN}_${tag}_${invoiceTag}`;
      const paymentIntentId = `pi_${RUN}_${tag}_${invoiceTag}`;
      const chargeId = `ch_${RUN}_${tag}_${invoiceTag}`;
      stripe.addInvoice({
        id: invoiceId,
        customer: customerId,
        status: 'paid',
        total: options.total,
        amountPaid: options.amountPaid ?? options.total,
        paidAt: new Date(Date.now() - 60_000),
        number: options.number === undefined ? `BT-${invoiceTag}` : options.number,
        subscription: `sub_${RUN}_${tag}`,
        ...(options.lines === undefined ? {} : { lines: options.lines }),
        ...(options.firstLines === undefined ? {} : { firstLines: options.firstLines }),
        paymentIntent: { id: paymentIntentId, status: 'succeeded', paymentStatus: 'paid' },
      });
      stripe.addCharge({ id: chargeId, customer: customerId, paymentIntent: paymentIntentId });
      return { invoiceId, chargeId, paymentIntentId };
    },
    rows: () => sdiInvoicesOf(owner(), shop.id),
  };
}

async function eventOf(id: string) {
  const result = await owner().query<{
    processed_at: Date | null;
    attempts: number;
    error: string | null;
    invoice_id: string | null;
    charge_id: string | null;
    refund_id: string | null;
  }>('SELECT processed_at, attempts, error, invoice_id, charge_id, refund_id FROM public.stripe_events WHERE id = $1', [
    id,
  ]);
  return result.rows[0]!;
}

const THIS_YEAR = romeToday().slice(0, 4);

describe('billing.sync: la fattura elettronica di un invoice.paid (BIL-016)', () => {
  it('BIL-016: un invoice.paid da 80 € inserisce nella stessa transazione una riga queued con importo 8000, bollo 200, le righe del documento, un numero del contatore e la data di oggi, e dopo il commit accoda invoicing.sdi con la fattura Stripe come singletonKey', async () => {
    const s = await scenario('pagata80');
    const { invoiceId } = s.paidInvoice('a', {
      total: 8000,
      lines: [{ description: 'Piano Professionale', amount: 8000 }],
    });
    const eventId = s.event('paid', 'invoice.paid', { id: invoiceId, customer: s.customerId });

    expect((await s.sync()).outcome).toBe('synced');

    const rows = await s.rows();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({
      stripeInvoiceId: invoiceId,
      kind: 'invoice',
      refundId: null,
      providerId: null,
      status: 'queued',
      amountCents: 8000,
      bolloCents: 200,
      stripeInvoiceNumber: 'BT-a',
      documentDate: romeToday(),
      lines: [
        { description: 'Piano Professionale', amountCents: 7800 },
        { description: 'Bollo in fattura', amountCents: 200 },
      ],
      issuedAt: null,
      error: null,
    });
    expect(row?.documentNumber).toMatch(/^[1-9]\d*$/);
    expect(row?.documentDate.slice(0, 4)).toBe(THIS_YEAR);
    expect(sdiJobs(s.boss)).toEqual([
      {
        name: 'invoicing.sdi',
        data: { shopId: s.shop.id, stripeInvoiceId: invoiceId, kind: 'invoice', sdiInvoiceId: row?.id },
        options: expect.objectContaining({ singletonKey: invoiceId }),
      },
    ]);
    expect(await eventOf(eventId)).toMatchObject({ error: null, processed_at: expect.any(Date) });
  });

  it('BIL-016: un invoice.paid da 50 € ha una sola riga e bollo 0', async () => {
    const s = await scenario('pagata50');
    const { invoiceId } = s.paidInvoice('a', { total: 5000, lines: [{ description: 'Piano Bottega', amount: 5000 }] });
    s.event('paid', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    await s.sync();
    const [row] = await s.rows();
    expect(row).toMatchObject({
      amountCents: 5000,
      bolloCents: 0,
      lines: [{ description: 'Piano Bottega', amountCents: 5000 }],
    });
  });

  it('BIL-016: con le righe oltre la prima pagina della fattura le legge tutte (invoices.listLineItems)', async () => {
    const s = await scenario('pagine');
    const lines = Array.from({ length: 12 }, (_, index) => ({ description: `Voce ${index + 1}`, amount: 500 }));
    const { invoiceId } = s.paidInvoice('a', { total: 6000, lines, firstLines: 10 });
    s.event('paid', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    await s.sync();
    const [row] = await s.rows();
    expect(row?.lines).toHaveLength(12);
    expect(s.stripe.callsTo(`invoices.listLineItems:${invoiceId}`).length).toBeGreaterThan(0);
  });

  it('BIL-016: un secondo invoice.paid della stessa fattura non inserisce una seconda riga', async () => {
    const s = await scenario('doppia');
    const { invoiceId } = s.paidInvoice('a', { total: 4900 });
    s.event('paid1', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    await s.sync();
    s.event('paid2', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    await s.sync();
    expect(await s.rows()).toHaveLength(1);
  });

  it('BIL-016: un invoice.paid con totale 0 non inserisce nulla e non accoda invoicing.sdi', async () => {
    const s = await scenario('zero');
    const { invoiceId } = s.paidInvoice('a', { total: 0 });
    s.event('paid', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    await s.sync();
    expect(await s.rows()).toEqual([]);
    expect(sdiJobs(s.boss)).toEqual([]);
  });

  it('BIL-016: un errore forzato al passo 7 annulla anche la riga di sdi_invoices: nessuna riga, nessun lavoro, l’evento resta da elaborare', async () => {
    const s = await scenario('errore7');
    const { invoiceId } = s.paidInvoice('a', { total: 4900 });
    const eventId = s.event('paid', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    s.deps.beforeMark = async () => {
      throw new Error('errore forzato al passo 7');
    };
    await expect(s.sync()).rejects.toThrow('errore forzato al passo 7');
    expect(await s.rows()).toEqual([]);
    expect(sdiJobs(s.boss)).toEqual([]);
    expect(await eventOf(eventId)).toMatchObject({ processed_at: null, attempts: 1 });
  });

  it('BIL-016: un documento con sole righe rejected non riceve righe nuove da un invoice.paid e accoda l’avviso document_rejected_only', async () => {
    const s = await scenario('scartata');
    const { invoiceId } = s.paidInvoice('a', { total: 4900 });
    s.event('paid1', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    await s.sync();
    const [row] = await s.rows();
    await setSdiStatus(owner(), row!.id, 'rejected', { providerId: `fake-${RUN}-scartata` });
    const eventId = s.event('paid2', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    await s.sync();
    expect((await s.rows()).map((item) => item.status)).toEqual(['rejected']);
    expect(alertKinds(s.boss)).toContain('document_rejected_only');
    expect(alerts(s.boss).find((alert) => alert.kind === 'document_rejected_only')).toMatchObject({ invoiceId });
    expect(await eventOf(eventId)).toMatchObject({ error: null, processed_at: expect.any(Date) });
  });

  it('BIL-016: con amount_paid diverso dal totale (saldo del cliente applicato) fattura il totale e accoda l’avviso invoice_amount_mismatch (decisione 10)', async () => {
    const s = await scenario('saldo');
    const { invoiceId } = s.paidInvoice('a', { total: 4900, amountPaid: 2900 });
    s.event('paid', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    await s.sync();
    expect((await s.rows())[0]?.amountCents).toBe(4900);
    expect(alerts(s.boss).find((alert) => alert.kind === 'invoice_amount_mismatch')).toMatchObject({ invoiceId });
  });

  it('BIL-016: se l’accodamento di invoicing.sdi fallisce dopo il commit la sincronizzazione riesce lo stesso e la riga resta queued (la riaccoda invoicing.pollStatus)', async () => {
    const s = await scenario('noaccoda', { failOn: 'invoicing.sdi' });
    const { invoiceId } = s.paidInvoice('a', { total: 4900 });
    const eventId = s.event('paid', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    expect((await s.sync()).outcome).toBe('synced');
    expect((await s.rows()).map((row) => row.status)).toEqual(['queued']);
    expect(await eventOf(eventId)).toMatchObject({ error: null, processed_at: expect.any(Date) });
  });
});

describe('billing.sync: un documento che non si compone (BIL-016, piano rivisto R14)', () => {
  it('BIL-016: un invoice.paid con righe che non fanno il totale non ferma la sincronizzazione: l’evento è elaborato e il pagamento registrato, nessuna riga né lavoro invoicing.sdi, e parte l’avviso document_not_composed con fattura, motivo ed evento', async () => {
    const s = await scenario('noncomposto');
    const { invoiceId } = s.paidInvoice('a', {
      total: 8000,
      lines: [{ description: 'Piano Professionale', amount: 5000 }],
    });
    const eventId = s.event('paid', 'invoice.paid', { id: invoiceId, customer: s.customerId });

    expect((await s.sync()).outcome).toBe('synced');

    expect(await eventOf(eventId)).toMatchObject({
      processed_at: expect.any(Date),
      error: null,
      attempts: 0,
      invoice_id: invoiceId,
    });
    const paid = await owner().query<{ last_paid_at: Date | null }>(
      'SELECT last_paid_at FROM public.subscriptions WHERE shop_id = $1::uuid',
      [s.shop.id],
    );
    expect(paid.rows[0]?.last_paid_at, 'il pagamento è registrato').toBeInstanceOf(Date);
    expect(await s.rows()).toEqual([]);
    expect(sdiJobs(s.boss)).toEqual([]);
    expect(alerts(s.boss).filter((alert) => alert.kind === 'document_not_composed')).toEqual([
      expect.objectContaining({
        customerId: s.customerId,
        invoiceId,
        reason: 'lines_total_mismatch',
        eventIds: [eventId],
      }),
    ]);
  });
});

describe('billing.sync: le note di credito dei rimborsi (BIL-016)', () => {
  /** Una fattura già emessa (riga sent) e la sua charge. */
  async function issuedInvoice(s: Scenario, tag: string, total = 8000) {
    const paid = s.paidInvoice(tag, { total });
    s.event(`paid-${tag}`, 'invoice.paid', { id: paid.invoiceId, customer: s.customerId });
    await s.sync();
    const invoiceRow = (await s.rows()).find((row) => row.stripeInvoiceId === paid.invoiceId)!;
    await setSdiStatus(owner(), invoiceRow.id, 'sent', { providerId: `fake-${RUN}-${tag}`, issuedAt: new Date() });
    return { ...paid, invoiceRow };
  }

  const creditNotes = async (s: Scenario) => (await s.rows()).filter((row) => row.kind === 'credit_note');

  it('BIL-016: due rimborsi parziali della stessa charge producono due note di credito con gli importi dei rimborsi, e un secondo charge.refunded della stessa charge non produce duplicati', async () => {
    const s = await scenario('due-rimborsi');
    const { chargeId } = await issuedInvoice(s, 'a');
    s.stripe.addRefund({ id: `re_${RUN}_dr_1`, charge: chargeId, customer: s.customerId, amount: 3000 });
    s.stripe.addRefund({ id: `re_${RUN}_dr_2`, charge: chargeId, customer: s.customerId, amount: 2000 });
    const first = s.event('ref1', 'charge.refunded', { id: chargeId, customer: s.customerId });
    await s.sync();
    s.event('ref2', 'charge.refunded', { id: chargeId, customer: s.customerId });
    await s.sync();

    const notes = await creditNotes(s);
    expect(notes.map((row) => [row.refundId, row.amountCents, row.bolloCents, row.status]).sort()).toEqual(
      [
        [`re_${RUN}_dr_1`, 3000, 0, 'queued'],
        [`re_${RUN}_dr_2`, 2000, 0, 'queued'],
      ].sort(),
    );
    expect(notes.every((row) => row.documentDate === romeToday() && /^[1-9]\d*$/.test(row.documentNumber))).toBe(true);
    const jobs = sdiJobs(s.boss).filter((job) => job.data.kind === 'credit_note');
    expect(jobs.map((job) => job.options?.singletonKey).sort()).toEqual(
      expect.arrayContaining([`re_${RUN}_dr_1`, `re_${RUN}_dr_2`]),
    );
    expect(jobs[0]?.data).toMatchObject({ shopId: s.shop.id, kind: 'credit_note', sdiInvoiceId: expect.any(String) });
    expect(await eventOf(first)).toMatchObject({ error: null, processed_at: expect.any(Date) });
  });

  it('BIL-016: un rimborso pending non produce nessuna nota di credito; quando diventa succeeded, refund.updated ne produce esattamente una, anche se segue un altro charge.refunded', async () => {
    const s = await scenario('pending');
    const { chargeId } = await issuedInvoice(s, 'a');
    const refundId = `re_${RUN}_pend`;
    s.stripe.addRefund({ id: refundId, charge: chargeId, customer: s.customerId, amount: 1500, status: 'pending' });
    s.event('ref', 'charge.refunded', { id: chargeId, customer: s.customerId });
    await s.sync();
    expect(await creditNotes(s)).toEqual([]);

    s.stripe.setRefundStatus(refundId, 'succeeded');
    const updated = s.event('upd', 'refund.updated', { id: refundId, object: 'refund', charge: chargeId });
    await s.sync();
    s.event('ref2', 'charge.refunded', { id: chargeId, customer: s.customerId });
    await s.sync();
    const notes = await creditNotes(s);
    expect(notes.map((row) => [row.refundId, row.amountCents])).toEqual([[refundId, 1500]]);
    expect(await eventOf(updated)).toMatchObject({ error: null, refund_id: refundId, processed_at: expect.any(Date) });
  });

  it('BIL-016: refund.failed non produce nessuna nota di credito e chiude l’evento elaborato', async () => {
    const s = await scenario('fallito');
    const { chargeId } = await issuedInvoice(s, 'a');
    const refundId = `re_${RUN}_fail`;
    s.stripe.addRefund({ id: refundId, charge: chargeId, customer: s.customerId, amount: 1000, status: 'failed' });
    const failed = s.event('fail', 'refund.failed', { id: refundId, object: 'refund', charge: chargeId });
    await s.sync();
    expect(await creditNotes(s)).toEqual([]);
    expect(await eventOf(failed)).toMatchObject({ error: null, processed_at: expect.any(Date) });
    expect(alertKinds(s.boss)).not.toContain('refund_failed_after_credit_note');
  });

  it('BIL-016: un rimborso già fatturato che poi fallisce (refund.failed) o viene annullato (refund.updated canceled) accoda l’avviso refund_failed_after_credit_note, e l’evento si chiude (decisione 12)', async () => {
    const s = await scenario('fallito-dopo');
    const { chargeId } = await issuedInvoice(s, 'a');
    const failingId = `re_${RUN}_fd_1`;
    const canceledId = `re_${RUN}_fd_2`;
    s.stripe.addRefund({ id: failingId, charge: chargeId, customer: s.customerId, amount: 1000 });
    s.stripe.addRefund({ id: canceledId, charge: chargeId, customer: s.customerId, amount: 500 });
    s.event('ref', 'charge.refunded', { id: chargeId, customer: s.customerId });
    await s.sync();
    expect(await creditNotes(s)).toHaveLength(2);

    s.stripe.setRefundStatus(failingId, 'failed');
    s.stripe.setRefundStatus(canceledId, 'canceled');
    const failed = s.event('fail', 'refund.failed', { id: failingId, object: 'refund', charge: chargeId });
    const canceled = s.event('canc', 'refund.updated', { id: canceledId, object: 'refund', charge: chargeId });
    await s.sync();
    const refundAlerts = alerts(s.boss).filter((alert) => alert.kind === 'refund_failed_after_credit_note');
    expect(refundAlerts.map((alert) => alert.refundId).sort()).toEqual([canceledId, failingId].sort());
    expect(await eventOf(failed)).toMatchObject({ error: null, processed_at: expect.any(Date) });
    expect(await eventOf(canceled)).toMatchObject({ error: null, processed_at: expect.any(Date) });
    expect(await creditNotes(s)).toHaveLength(2);
  });

  it('BIL-016: con la fattura della piattaforma ancora queued il rimborso non produce la nota di credito: l’evento resta in attesa con invoice_not_issued, attempts invariato e i campi salvati, e l’avviso parte una volta sola; quando la fattura è sent, una sola nota di credito', async () => {
    const s = await scenario('in-attesa');
    const { invoiceId, chargeId } = s.paidInvoice('a', { total: 8000 });
    s.event('paid', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    await s.sync();
    const invoiceRow = (await s.rows())[0]!;
    expect(invoiceRow.status).toBe('queued');
    s.stripe.addRefund({ id: `re_${RUN}_att`, charge: chargeId, customer: s.customerId, amount: 2500 });
    const refunded = s.event('ref', 'charge.refunded', { id: chargeId, customer: s.customerId });

    await s.sync();
    expect(await creditNotes(s)).toEqual([]);
    expect(await eventOf(refunded)).toMatchObject({
      processed_at: null,
      attempts: 0,
      error: 'invoice_not_issued',
      invoice_id: invoiceId,
      charge_id: chargeId,
    });
    expect(alerts(s.boss).filter((alert) => alert.kind === 'invoice_not_issued')).toEqual([
      expect.objectContaining({ invoiceId, eventIds: [refunded] }),
    ]);

    // Un secondo giro con la fattura ancora queued: nessun nuovo avviso, l'evento non consuma tentativi.
    await s.sync();
    expect(alerts(s.boss).filter((alert) => alert.kind === 'invoice_not_issued')).toHaveLength(1);
    expect(await eventOf(refunded)).toMatchObject({ attempts: 0, error: 'invoice_not_issued' });

    await setSdiStatus(owner(), invoiceRow.id, 'sent', { providerId: `fake-${RUN}-att`, issuedAt: new Date() });
    await s.sync();
    expect((await creditNotes(s)).map((row) => [row.refundId, row.amountCents])).toEqual([[`re_${RUN}_att`, 2500]]);
    expect(await eventOf(refunded)).toMatchObject({ error: null, processed_at: expect.any(Date) });
    // L'evento in attesa si rilegge per id (charge e rimborsi), senza events.retrieve dopo la prima lettura.
    expect(s.stripe.callsTo(`events.retrieve:${refunded}`)).toHaveLength(1);
  });

  it('BIL-016: con sole righe rejected della fattura il rimborso resta in attesa con invoice_not_issued', async () => {
    const s = await scenario('att-scartata');
    const { invoiceId, chargeId } = s.paidInvoice('a', { total: 8000 });
    s.event('paid', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    await s.sync();
    await setSdiStatus(owner(), (await s.rows())[0]!.id, 'rejected', { providerId: `fake-${RUN}-attsc` });
    s.stripe.addRefund({ id: `re_${RUN}_attsc`, charge: chargeId, customer: s.customerId, amount: 1000 });
    const refunded = s.event('ref', 'charge.refunded', { id: chargeId, customer: s.customerId });
    await s.sync();
    expect(await creditNotes(s)).toEqual([]);
    expect(await eventOf(refunded)).toMatchObject({ processed_at: null, error: 'invoice_not_issued' });
  });

  it('BIL-016: un charge.refunded in attesa più vecchio di 30 giorni (Stripe non ha più l’evento) produce, dopo l’emissione della fattura, esattamente una nota di credito rileggendo charge e rimborsi per id', async () => {
    const s = await scenario('vecchio');
    const { invoiceId, chargeId } = s.paidInvoice('a', { total: 8000 });
    s.event('paid', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    await s.sync();
    s.stripe.addRefund({ id: `re_${RUN}_vec`, charge: chargeId, customer: s.customerId, amount: 4000 });
    const refunded = s.event('ref', 'charge.refunded', { id: chargeId, customer: s.customerId });
    await s.sync();
    expect(await eventOf(refunded)).toMatchObject({ error: 'invoice_not_issued', charge_id: chargeId });

    s.stripe.eventsById.delete(refunded);
    await setSdiStatus(owner(), (await s.rows())[0]!.id, 'sent', {
      providerId: `fake-${RUN}-vec`,
      issuedAt: new Date(),
    });
    await s.sync();
    expect((await creditNotes(s)).map((row) => [row.refundId, row.amountCents])).toEqual([[`re_${RUN}_vec`, 4000]]);
    expect(await eventOf(refunded)).toMatchObject({ error: null, processed_at: expect.any(Date) });
  });

  it('BIL-016: un evento invoice_not_issued senza campi salvati che Stripe non ha più si chiude con resource_missing e accoda l’avviso con il suo id', async () => {
    const s = await scenario('senza-campi');
    const id = `evt_bilt11_sync_${RUN}_senzacampi`;
    await owner().query(
      `INSERT INTO public.stripe_events (id, type, customer_id, error, attempts) VALUES ($1, 'charge.refunded', $2, 'invoice_not_issued', 0)`,
      [id, s.customerId],
    );
    await s.sync();
    expect(await eventOf(id)).toMatchObject({ error: 'resource_missing', processed_at: expect.any(Date) });
    expect(alerts(s.boss).some((alert) => Array.isArray(alert.eventIds) && alert.eventIds.includes(id))).toBe(true);
  });
});

describe('billing.sync: le note di credito di una fattura non di abbonamento (BIL-016, piano rivisto R15)', () => {
  /** Una fattura senza abbonamento (come quella di recupero creata a mano), pagata con il suo PaymentIntent e la charge. */
  function manualInvoice(s: Scenario, tag: string, paymentIntentId = `pi_${RUN}_${tag}`) {
    const invoiceId = `in_${RUN}_${tag}`;
    const chargeId = `ch_${RUN}_${tag}`;
    s.stripe.addInvoice({
      id: invoiceId,
      customer: s.customerId,
      status: 'paid',
      total: 4900,
      amountPaid: 4900,
      paidAt: new Date(Date.now() - 60_000),
      number: `REC-${tag}`,
      subscription: null,
      paymentIntent: { id: paymentIntentId, status: 'succeeded', paymentStatus: 'paid' },
    });
    s.stripe.addCharge({ id: chargeId, customer: s.customerId, paymentIntent: paymentIntentId });
    return { invoiceId, chargeId, paymentIntentId };
  }

  const creditNotes = async (s: Scenario) => (await s.rows()).filter((row) => row.kind === 'credit_note');

  it('BIL-016: il rimborso di una fattura senza abbonamento, già emessa, produce la sua nota di credito, legata a quella fattura Stripe', async () => {
    const s = await scenario('recupero');
    const { invoiceId, chargeId } = manualInvoice(s, 'rec');
    s.event('paid', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    await s.sync();
    const invoiceRow = (await s.rows()).find((row) => row.kind === 'invoice' && row.stripeInvoiceId === invoiceId);
    expect(invoiceRow, 'la fattura elettronica della fattura di recupero').toBeDefined();
    await setSdiStatus(owner(), invoiceRow!.id, 'sent', { providerId: `fake-${RUN}-rec`, issuedAt: new Date() });

    s.stripe.addRefund({ id: `re_${RUN}_rec`, charge: chargeId, customer: s.customerId, amount: 1900 });
    const refunded = s.event('ref', 'charge.refunded', { id: chargeId, customer: s.customerId });
    await s.sync();

    expect((await creditNotes(s)).map((row) => [row.stripeInvoiceId, row.refundId, row.amountCents])).toEqual([
      [invoiceId, `re_${RUN}_rec`, 1900],
    ]);
    expect(sdiJobs(s.boss).filter((job) => job.data.kind === 'credit_note')).toHaveLength(1);
    expect(await eventOf(refunded)).toMatchObject({ error: null, processed_at: expect.any(Date) });
  });

  it('BIL-016: con la fattura della piattaforma ancora queued, il rimborso di una fattura senza abbonamento resta in attesa con invoice_not_issued', async () => {
    const s = await scenario('recupero-att');
    const { invoiceId, chargeId } = manualInvoice(s, 'reca');
    s.event('paid', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    await s.sync();
    s.stripe.addRefund({ id: `re_${RUN}_reca`, charge: chargeId, customer: s.customerId, amount: 1000 });
    const refunded = s.event('ref', 'charge.refunded', { id: chargeId, customer: s.customerId });
    await s.sync();
    expect(await creditNotes(s)).toEqual([]);
    expect(await eventOf(refunded)).toMatchObject({ processed_at: null, attempts: 0, error: 'invoice_not_issued' });
    expect(alerts(s.boss).filter((alert) => alert.kind === 'invoice_not_issued')).toEqual([
      expect.objectContaining({ invoiceId, eventIds: [refunded] }),
    ]);
  });

  it('BIL-016: se il PaymentIntent della charge rimborsata ha più fatture pagate, nessuna nota di credito e l’avviso document_not_composed con multiple_invoices; l’evento si chiude', async () => {
    const s = await scenario('recupero-due');
    const paymentIntentId = `pi_${RUN}_due`;
    const first = manualInvoice(s, 'due1', paymentIntentId);
    manualInvoice(s, 'due2', paymentIntentId);
    s.stripe.addRefund({ id: `re_${RUN}_due`, charge: first.chargeId, customer: s.customerId, amount: 500 });
    const refunded = s.event('ref', 'charge.refunded', { id: first.chargeId, customer: s.customerId });
    await s.sync();
    expect(await creditNotes(s)).toEqual([]);
    expect(alerts(s.boss).filter((alert) => alert.kind === 'document_not_composed')).toEqual([
      expect.objectContaining({ reason: 'multiple_invoices', eventIds: [refunded] }),
    ]);
    expect(await eventOf(refunded)).toMatchObject({ error: null, processed_at: expect.any(Date) });
  });
});

describe('billing.sync e invoicing.sdi: un invoice.paid in attesa con multiple_subscriptions (BIL-016)', () => {
  it('BIL-016: un invoice.paid lasciato in attesa con multiple_subscriptions e l’invoice_id salvato produce, dopo l’annullamento dell’abbonamento in più e oltre i 30 giorni dell’evento, una sola riga e una sola emissione presso il fornitore finto', async () => {
    const s = await scenario('multipli');
    s.stripe.addSubscription({
      id: `sub_${RUN}_multipli_2`,
      customer: s.customerId,
      status: 'active',
      created: new Date(Date.now() - 2 * DAY),
      items: [{ id: `si_${RUN}_multipli_2`, product: 'prod_bottega', metadataCode: 'bottega' }],
    });
    const { invoiceId } = s.paidInvoice('a', { total: 4900 });
    const paid = s.event('paid', 'invoice.paid', { id: invoiceId, customer: s.customerId });
    expect((await s.sync()).outcome).toBe('multiple_subscriptions');
    expect(await s.rows()).toEqual([]);
    expect(await eventOf(paid)).toMatchObject({ error: 'multiple_subscriptions', invoice_id: invoiceId });

    await s.stripe.subscriptions.cancel(`sub_${RUN}_multipli_2`);
    s.stripe.eventsById.delete(paid);
    await s.sync();
    await s.sync();
    const rows = await s.rows();
    expect(rows.map((row) => [row.stripeInvoiceId, row.status])).toEqual([[invoiceId, 'queued']]);
    expect(s.stripe.callsTo(`events.retrieve:${paid}`)).toHaveLength(1);

    const provider = createFakeInvoicingProvider();
    for (const job of sdiJobs(s.boss)) {
      await runInvoicingSdi(
        { provider, stripe: s.stripe, boss: s.boss, adminAlertEmail: ADMIN },
        job.data as Parameters<typeof runInvoicingSdi>[1],
      );
    }
    expect(provider.issued).toHaveLength(1);
    expect((await s.rows()).map((row) => row.status)).toEqual(['sent']);
  });
});

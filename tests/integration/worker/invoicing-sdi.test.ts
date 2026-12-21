import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@/server/db/client';
import { runInvoicingSdi, type InvoicingSdiDeps } from '@/server/invoicing/issue';
import { InvoicingProviderError } from '@/server/invoicing/provider';
import { createFakeInvoicingProvider } from '@/server/invoicing/providers/fake';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { insertSdiInvoice, sdiInvoicesOf, type SdiRow } from '../../fixtures/sdi-invoices';
import { COMPLETE_FISCAL_DATA, setFiscalData } from '../../fixtures/shop-billing';
import { createTestShop, deleteTestShops, shopAudit, type TestShop } from '../../fixtures/shops';
import { FakeStripe } from '../../fixtures/stripe-fake';

// Il lavoro `invoicing.sdi` sul database vero con il fornitore finto (05 BIL-016 e §Fattura elettronica, passi 1–5;
// 08 OPS-020; note del piano di BIL-T11, decisioni 2, 3, 6 e 13), runInvoicingSdi(deps, dati) di
// src/server/invoicing/issue.ts, con il pool del processo (app_worker). Il contratto:
// - dati { shopId, stripeInvoiceId, kind, refundId?, sdiInvoiceId?, reissue? }; nessuna chiamata esterna dentro una
//   transazione; le transazioni sono withShop di sistema;
// - passo 2 (decideIssue): una riga non rejected sent o accepted → esito already_issued; queued o error → si emette con
//   quella riga; sole righe rejected senza reissue → rejected_only con l'avviso; nessuna riga senza reissue →
//   row_missing con l'avviso; reissue senza righe rejected → reissue_refused; reissue con righe rejected → una riga
//   nuova (id nuovo, cioè una chiave nuova) con numero e data della rejected più recente (decisione 6) e importi
//   ricalcolati dalla rilettura di Stripe (passo 1: fattura, o rimborso che deve essere succeeded, altrimenti
//   refund_not_succeeded; il cliente della fattura deve essere quello del negozio, altrimenti customer_mismatch);
// - passo 3: per una riga che esisteva già senza provider_id prima findByIdempotencyKey(id della riga, numero e data):
//   trovato → esito found, senza una seconda emissione; altrimenti issueInvoice o issueCreditNote con chiave l'id della
//   riga e i dati del negozio letti da shops (ragione sociale, P.IVA, codice fiscale, codice SDI, PEC, indirizzo), le
//   righe, il bollo, numero e data della riga, la dicitura del regime da platform_config e, per la nota di credito, numero
//   e data della fattura collegata;
// - passo 4: provider_id, status sent, issued_at, error nullo e la riga di registro del negozio sdi_invoice_issued
//   (object_type sdi_invoice, object_id l'id della riga), nella stessa transazione; se il commit fallisce (gancio di
//   prova beforeIssuedCommit) il lavoro fallisce e il tentativo dopo ritrova il documento: una sola emissione;
// - passo 5: un errore del fornitore salva status error e il codice dell'errore (mai il messaggio), provider_id nullo,
//   e il lavoro fallisce (pg-boss ritenta); il tentativo dopo emette e azzera error.
// Gli avvisi sono email.send con il modello invoicing-alert.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const ADMIN = 'avvisi-bilt11-sdi@example.com';
const shops: TestShop[] = [];
let counter = 0;

afterAll(async () => {
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await closeRolePools();
  await closeDb();
});

function fakeBoss() {
  const sent: { name: string; data: Record<string, unknown> }[] = [];
  return {
    sent,
    send: async (name: string, data: object) => {
      sent.push({ name, data: data as Record<string, unknown> });
      return `job-${sent.length}`;
    },
  };
}

type Boss = ReturnType<typeof fakeBoss>;

function invoicingAlerts(boss: Boss): Record<string, unknown>[] {
  return boss.sent
    .filter((job) => job.name === 'email.send' && job.data.template === 'invoicing-alert')
    .map((job) => {
      expect(job.data.to).toBe(ADMIN);
      return job.data.data as Record<string, unknown>;
    });
}

interface Setup {
  shop: TestShop;
  customerId: string;
  stripe: FakeStripe;
  boss: Boss;
  provider: ReturnType<typeof createFakeInvoicingProvider>;
  deps: InvoicingSdiDeps;
  rows(): Promise<SdiRow[]>;
}

async function setup(): Promise<Setup> {
  counter += 1;
  const shop = await createTestShop(owner(), `isdi-${counter}`);
  shops.push(shop);
  await setFiscalData(owner(), shop.id, COMPLETE_FISCAL_DATA);
  const customerId = `cus_bilt11_isdi_${RUN}_${counter}`;
  await owner().query('INSERT INTO public.subscriptions (shop_id, stripe_customer_id) VALUES ($1::uuid, $2)', [
    shop.id,
    customerId,
  ]);
  const stripe = new FakeStripe();
  stripe.addCustomer(customerId, shop.id);
  const boss = fakeBoss();
  const provider = createFakeInvoicingProvider();
  return {
    shop,
    customerId,
    stripe,
    boss,
    provider,
    deps: { provider, stripe, boss, adminAlertEmail: ADMIN },
    rows: () => sdiInvoicesOf(owner(), shop.id),
  };
}

async function regime(): Promise<string> {
  const result = await owner().query<{ value: string }>(
    "SELECT value #>> '{}' AS value FROM public.platform_config WHERE key = 'invoicing.regime'",
  );
  return result.rows[0]!.value;
}

const CUSTOMER = {
  legalName: 'Bottega Prova S.r.l.',
  vatNumber: '01234567890',
  taxCode: null,
  sdiCode: 'ABC1234',
  pec: null,
  street: 'Via Roma 1',
  zip: '10121',
  city: 'Torino',
  province: 'TO',
};

describe('invoicing.sdi: emissione di una riga queued (BIL-016, OPS-020)', () => {
  it('BIL-016 OPS-020: emette la riga con chiave il suo id e i dati del negozio, poi scrive provider_id, sent, issued_at e la riga di registro sdi_invoice_issued; un secondo lavoro non emette di nuovo', async () => {
    const s = await setup();
    const row = await insertSdiInvoice(owner(), {
      shopId: s.shop.id,
      stripeInvoiceId: `in_${RUN}_a`,
      amountCents: 8000,
      bolloCents: 200,
      stripeInvoiceNumber: 'BT-0001',
      lines: [
        { description: 'Piano Professionale', amountCents: 7800 },
        { description: 'Bollo in fattura', amountCents: 200 },
      ],
    });
    const job = { shopId: s.shop.id, stripeInvoiceId: `in_${RUN}_a`, kind: 'invoice' as const, sdiInvoiceId: row.id };

    expect(await runInvoicingSdi(s.deps, job)).toMatchObject({ outcome: 'issued', sdiInvoiceId: row.id });
    expect(s.provider.issued).toHaveLength(1);
    const [issued] = s.provider.issued;
    expect(issued?.idempotencyKey).toBe(row.id);
    expect(issued?.kind).toBe('invoice');
    expect(issued?.input).toEqual({
      kind: 'invoice',
      rowId: row.id,
      documentNumber: row.documentNumber,
      documentDate: row.documentDate,
      customer: CUSTOMER,
      lines: row.lines,
      bolloCents: 200,
      regime: await regime(),
      stripeInvoiceNumber: 'BT-0001',
      linkedInvoice: null,
    });
    const [after] = await s.rows();
    expect(after).toMatchObject({ status: 'sent', providerId: issued?.providerId, error: null });
    expect(after?.issuedAt).toBeInstanceOf(Date);
    const audit = await shopAudit(owner(), s.shop.id, ['sdi_invoice_issued']);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'sdi_invoice_issued',
      actor_type: 'system',
      object_type: 'sdi_invoice',
      object_id: row.id,
    });

    expect(await runInvoicingSdi(s.deps, job)).toMatchObject({ outcome: 'already_issued' });
    expect(s.provider.issued).toHaveLength(1);
  });

  it('BIL-016: se il commit del passo 4 fallisce il lavoro fallisce, la riga resta queued senza provider_id, e il nuovo tentativo ritrova il documento con findByIdempotencyKey: una sola emissione', async () => {
    const s = await setup();
    const row = await insertSdiInvoice(owner(), { shopId: s.shop.id, stripeInvoiceId: `in_${RUN}_b` });
    const job = { shopId: s.shop.id, stripeInvoiceId: `in_${RUN}_b`, kind: 'invoice' as const, sdiInvoiceId: row.id };
    await expect(
      runInvoicingSdi(
        {
          ...s.deps,
          beforeIssuedCommit: async () => {
            throw new Error('commit fallito (prova)');
          },
        },
        job,
      ),
    ).rejects.toThrow('commit fallito (prova)');
    expect(await s.rows()).toEqual([expect.objectContaining({ status: 'queued', providerId: null })]);
    expect(s.provider.issued).toHaveLength(1);

    expect(await runInvoicingSdi(s.deps, job)).toMatchObject({ outcome: 'found' });
    expect(s.provider.issued).toHaveLength(1);
    expect(await s.rows()).toEqual([
      expect.objectContaining({ status: 'sent', providerId: s.provider.issued[0]?.providerId }),
    ]);
  });

  it('BIL-016: un errore del fornitore lascia la riga in error con il codice dell’errore e fa fallire il lavoro; il nuovo tentativo emette e azzera l’errore', async () => {
    const s = await setup();
    const row = await insertSdiInvoice(owner(), { shopId: s.shop.id, stripeInvoiceId: `in_${RUN}_c` });
    const job = { shopId: s.shop.id, stripeInvoiceId: `in_${RUN}_c`, kind: 'invoice' as const, sdiInvoiceId: row.id };
    s.provider.failNext('http_503');
    await expect(runInvoicingSdi(s.deps, job)).rejects.toBeInstanceOf(InvoicingProviderError);
    expect(await s.rows()).toEqual([expect.objectContaining({ status: 'error', error: 'http_503', providerId: null })]);

    expect(await runInvoicingSdi(s.deps, job)).toMatchObject({ outcome: 'issued' });
    expect(await s.rows()).toEqual([expect.objectContaining({ status: 'sent', error: null })]);
    expect(s.provider.issued).toHaveLength(1);
  });

  it('BIL-016: la nota di credito si emette con issueCreditNote e porta numero e data della fattura emessa per la stessa fattura Stripe', async () => {
    const s = await setup();
    const invoice = await insertSdiInvoice(owner(), {
      shopId: s.shop.id,
      stripeInvoiceId: `in_${RUN}_d`,
      status: 'sent',
      providerId: `fake-${RUN}-d`,
      documentDate: '2026-12-01',
    });
    const note = await insertSdiInvoice(owner(), {
      shopId: s.shop.id,
      stripeInvoiceId: `in_${RUN}_d`,
      kind: 'credit_note',
      refundId: `re_${RUN}_d`,
      amountCents: 2000,
      lines: [{ description: 'Rimborso della fattura BT-0002', amountCents: 2000 }],
    });
    await runInvoicingSdi(s.deps, {
      shopId: s.shop.id,
      stripeInvoiceId: `in_${RUN}_d`,
      kind: 'credit_note',
      refundId: `re_${RUN}_d`,
      sdiInvoiceId: note.id,
    });
    expect(s.provider.issued.map((item) => item.kind)).toEqual(['credit_note']);
    expect(s.provider.issued[0]?.input).toMatchObject({
      kind: 'credit_note',
      rowId: note.id,
      linkedInvoice: { documentNumber: invoice.documentNumber, documentDate: '2026-12-01' },
    });
  });
});

describe('invoicing.sdi: i rami del passo 2 senza sdiInvoiceId, per fatture e note di credito (BIL-016; decisione 6)', () => {
  const KINDS = [
    { kind: 'invoice' as const, refund: false },
    { kind: 'credit_note' as const, refund: true },
  ];

  it.each(KINDS)(
    'BIL-016: ($kind) (a) una riga error esistente si riusa senza inserire righe',
    async ({ kind, refund }) => {
      const s = await setup();
      const refundId = refund ? `re_${RUN}_a_${counter}` : undefined;
      const stripeInvoiceId = `in_${RUN}_ra_${counter}`;
      if (refund) {
        await insertSdiInvoice(owner(), {
          shopId: s.shop.id,
          stripeInvoiceId,
          status: 'sent',
          providerId: `fake-${RUN}-ra-${counter}`,
        });
      }
      await insertSdiInvoice(owner(), {
        shopId: s.shop.id,
        stripeInvoiceId,
        kind,
        refundId,
        status: 'error',
        error: 'http_500',
      });
      expect(await runInvoicingSdi(s.deps, { shopId: s.shop.id, stripeInvoiceId, kind, refundId })).toMatchObject({
        outcome: 'issued',
      });
      expect((await s.rows()).filter((row) => row.kind === kind)).toHaveLength(1);
      expect(s.provider.issued).toHaveLength(1);
    },
  );

  it.each(KINDS)(
    'BIL-016: ($kind) (b) con sole righe rejected e senza reissue il lavoro termina senza righe nuove né chiamate al fornitore, e accoda l’avviso rejected_only',
    async ({ kind, refund }) => {
      const s = await setup();
      const refundId = refund ? `re_${RUN}_b_${counter}` : undefined;
      const stripeInvoiceId = `in_${RUN}_rb_${counter}`;
      await insertSdiInvoice(owner(), {
        shopId: s.shop.id,
        stripeInvoiceId,
        kind,
        refundId,
        status: 'rejected',
        providerId: `fake-${RUN}-rb-${counter}`,
      });
      expect(await runInvoicingSdi(s.deps, { shopId: s.shop.id, stripeInvoiceId, kind, refundId })).toMatchObject({
        outcome: 'rejected_only',
      });
      expect(await s.rows()).toHaveLength(1);
      expect(s.provider.issued).toEqual([]);
      expect(invoicingAlerts(s.boss)).toEqual([expect.objectContaining({ kind: 'rejected_only', stripeInvoiceId })]);
    },
  );

  it.each(KINDS)(
    'BIL-016: ($kind) (b2) senza righe e senza reissue il lavoro termina con row_missing, senza righe né chiamate al fornitore, e accoda l’avviso',
    async ({ kind, refund }) => {
      const s = await setup();
      const refundId = refund ? `re_${RUN}_b2_${counter}` : undefined;
      const stripeInvoiceId = `in_${RUN}_rb2_${counter}`;
      expect(await runInvoicingSdi(s.deps, { shopId: s.shop.id, stripeInvoiceId, kind, refundId })).toMatchObject({
        outcome: 'row_missing',
      });
      expect(await s.rows()).toEqual([]);
      expect(s.provider.issued).toEqual([]);
      expect(invoicingAlerts(s.boss)).toEqual([expect.objectContaining({ kind: 'row_missing', stripeInvoiceId })]);
    },
  );

  it.each(KINDS)(
    'BIL-016: ($kind) (c) reissue su un documento senza righe rejected è rifiutato: nessuna riga e nessuna chiamata al fornitore',
    async ({ kind, refund }) => {
      const s = await setup();
      const refundId = refund ? `re_${RUN}_c_${counter}` : undefined;
      const stripeInvoiceId = `in_${RUN}_rc_${counter}`;
      expect(
        await runInvoicingSdi(s.deps, { shopId: s.shop.id, stripeInvoiceId, kind, refundId, reissue: true }),
      ).toMatchObject({ outcome: 'reissue_refused' });
      expect(await s.rows()).toEqual([]);
      expect(s.provider.issued).toEqual([]);
    },
  );

  it('BIL-016: (d) la riemissione di una fattura rejected rilegge la fattura Stripe, inserisce una riga nuova con id nuovo, numero e data della rejected e importi ricalcolati, la emette con la chiave nuova, e lascia la rejected com’era; un secondo «riemetti» ritrova la riga riemessa', async () => {
    const s = await setup();
    const stripeInvoiceId = `in_${RUN}_rd`;
    s.stripe.addInvoice({
      id: stripeInvoiceId,
      customer: s.customerId,
      status: 'paid',
      total: 8000,
      amountPaid: 8000,
      number: 'BT-0009',
      lines: [{ description: 'Piano Professionale', amount: 8000 }],
    });
    const rejected = await insertSdiInvoice(owner(), {
      shopId: s.shop.id,
      stripeInvoiceId,
      status: 'rejected',
      providerId: `fake-${RUN}-rd`,
      error: 'rejected',
      amountCents: 8000,
      bolloCents: 200,
      documentDate: '2026-12-10',
    });
    const job = { shopId: s.shop.id, stripeInvoiceId, kind: 'invoice' as const, reissue: true };

    expect(await runInvoicingSdi(s.deps, job)).toMatchObject({ outcome: 'issued' });
    const rows = await s.rows();
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === rejected.id)).toEqual(rejected);
    const reissued = rows.find((row) => row.id !== rejected.id)!;
    expect(reissued).toMatchObject({
      status: 'sent',
      documentNumber: rejected.documentNumber,
      documentDate: '2026-12-10',
      amountCents: 8000,
      bolloCents: 200,
      stripeInvoiceNumber: 'BT-0009',
      lines: [
        { description: 'Piano Professionale', amountCents: 7800 },
        { description: 'Bollo in fattura', amountCents: 200 },
      ],
    });
    expect(s.provider.issued.map((item) => item.idempotencyKey)).toEqual([reissued.id]);

    expect(await runInvoicingSdi(s.deps, job)).toMatchObject({ outcome: 'already_issued' });
    expect(await s.rows()).toHaveLength(2);
    expect(s.provider.issued).toHaveLength(1);
  });

  it('BIL-016: (d) la riemissione di una nota di credito rejected rilegge il rimborso; un rimborso non succeeded non produce righe (refund_not_succeeded)', async () => {
    const s = await setup();
    const stripeInvoiceId = `in_${RUN}_rdn`;
    s.stripe.addCharge({ id: `ch_${RUN}_rdn`, customer: s.customerId, paymentIntent: null });
    s.stripe.addRefund({
      id: `re_${RUN}_rdn`,
      charge: `ch_${RUN}_rdn`,
      customer: s.customerId,
      amount: 2000,
      status: 'pending',
    });
    await insertSdiInvoice(owner(), {
      shopId: s.shop.id,
      stripeInvoiceId,
      status: 'sent',
      providerId: `fake-${RUN}-rdn-f`,
    });
    await insertSdiInvoice(owner(), {
      shopId: s.shop.id,
      stripeInvoiceId,
      kind: 'credit_note',
      refundId: `re_${RUN}_rdn`,
      status: 'rejected',
      providerId: `fake-${RUN}-rdn`,
      amountCents: 2000,
    });
    const job = {
      shopId: s.shop.id,
      stripeInvoiceId,
      kind: 'credit_note' as const,
      refundId: `re_${RUN}_rdn`,
      reissue: true,
    };
    expect(await runInvoicingSdi(s.deps, job)).toMatchObject({ outcome: 'refund_not_succeeded' });
    expect(await s.rows()).toHaveLength(2);

    s.stripe.setRefundStatus(`re_${RUN}_rdn`, 'succeeded');
    expect(await runInvoicingSdi(s.deps, job)).toMatchObject({ outcome: 'issued' });
    const notes = (await s.rows()).filter((row) => row.kind === 'credit_note');
    expect(notes.map((row) => [row.status, row.amountCents])).toEqual([
      ['rejected', 2000],
      ['sent', 2000],
    ]);
  });

  it('BIL-016: (d) la riemissione di una nota di credito rejected inserisce una riga nuova con numero e data della rejected, la emette con la chiave nuova e lascia la rejected com’era; un secondo «riemetti» ritrova la riga riemessa (already_issued), senza una terza nota né una seconda emissione (piano rivisto di BIL-T11, R13)', async () => {
    const s = await setup();
    const stripeInvoiceId = `in_${RUN}_rdn2`;
    const refundId = `re_${RUN}_rdn2`;
    s.stripe.addCharge({ id: `ch_${RUN}_rdn2`, customer: s.customerId, paymentIntent: null });
    s.stripe.addRefund({ id: refundId, charge: `ch_${RUN}_rdn2`, customer: s.customerId, amount: 1500 });
    await insertSdiInvoice(owner(), {
      shopId: s.shop.id,
      stripeInvoiceId,
      status: 'sent',
      providerId: `fake-${RUN}-rdn2-f`,
      documentDate: '2026-12-05',
    });
    const rejected = await insertSdiInvoice(owner(), {
      shopId: s.shop.id,
      stripeInvoiceId,
      kind: 'credit_note',
      refundId,
      status: 'rejected',
      providerId: `fake-${RUN}-rdn2`,
      error: 'rejected',
      amountCents: 1500,
      documentDate: '2026-12-11',
    });
    const job = { shopId: s.shop.id, stripeInvoiceId, kind: 'credit_note' as const, refundId, reissue: true };

    expect(await runInvoicingSdi(s.deps, job)).toMatchObject({ outcome: 'issued' });
    const notes = (await s.rows()).filter((row) => row.kind === 'credit_note');
    expect(notes).toHaveLength(2);
    expect(notes.find((row) => row.id === rejected.id)).toEqual(rejected);
    const reissued = notes.find((row) => row.id !== rejected.id)!;
    expect(reissued).toMatchObject({
      status: 'sent',
      refundId,
      documentNumber: rejected.documentNumber,
      documentDate: '2026-12-11',
      amountCents: 1500,
    });
    expect(s.provider.issued.map((item) => [item.kind, item.idempotencyKey])).toEqual([['credit_note', reissued.id]]);

    expect(await runInvoicingSdi(s.deps, job)).toMatchObject({ outcome: 'already_issued' });
    expect((await s.rows()).filter((row) => row.kind === 'credit_note')).toHaveLength(2);
    expect(s.provider.issued).toHaveLength(1);
  });

  it('BIL-016: la riemissione di una fattura di un altro cliente Stripe è rifiutata (customer_mismatch), senza righe', async () => {
    const s = await setup();
    const stripeInvoiceId = `in_${RUN}_rcm`;
    s.stripe.addInvoice({
      id: stripeInvoiceId,
      customer: 'cus_di_un_altro',
      status: 'paid',
      total: 4900,
      amountPaid: 4900,
    });
    await insertSdiInvoice(owner(), {
      shopId: s.shop.id,
      stripeInvoiceId,
      status: 'rejected',
      providerId: `fake-${RUN}-rcm`,
    });
    expect(
      await runInvoicingSdi(s.deps, { shopId: s.shop.id, stripeInvoiceId, kind: 'invoice', reissue: true }),
    ).toMatchObject({ outcome: 'customer_mismatch' });
    expect(await s.rows()).toHaveLength(1);
    expect(s.provider.issued).toEqual([]);
  });

  it('BIL-016: la riga riemessa di un documento rejected da poco resta l’unica non rejected anche con due «riemetti» accodati insieme', async () => {
    const s = await setup();
    const stripeInvoiceId = `in_${RUN}_rdd`;
    s.stripe.addInvoice({ id: stripeInvoiceId, customer: s.customerId, status: 'paid', total: 4900, amountPaid: 4900 });
    await insertSdiInvoice(owner(), {
      shopId: s.shop.id,
      stripeInvoiceId,
      status: 'rejected',
      providerId: `fake-${RUN}-rdd`,
    });
    const job = { shopId: s.shop.id, stripeInvoiceId, kind: 'invoice' as const, reissue: true };
    await Promise.all([runInvoicingSdi(s.deps, job), runInvoicingSdi(s.deps, job)]);
    const rows = await s.rows();
    expect(rows.filter((row) => row.status !== 'rejected')).toHaveLength(1);
    expect(s.provider.issued).toHaveLength(1);
  });
});

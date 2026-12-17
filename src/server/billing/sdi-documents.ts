// I documenti della fattura elettronica che un evento Stripe riletto chiede (05 BIL-016, §Lavoro `billing.sync`, passo
// 0; note del piano di BIL-T11, decisioni 7, 10, 11 e 12): calcolati prima della transazione dei passi 3–7, così la
// transazione non chiama Stripe.
// - invoice.paid: la fattura riletta, con tutte le righe (invoices.listLineItems oltre la prima pagina), il totale, gli
//   sconti e l'importo pagato → la fattura della piattaforma (invoiceDocument; nessuna con totale ≤ 0);
// - charge.refunded con fattura collegata: tutti i rimborsi della charge (refunds.list con for await, decisione 11), una
//   nota di credito per ogni rimborso succeeded; refund.updated: lo stesso, limitato al rimborso dell'evento se è
//   succeeded;
// - refund.failed, o refund.updated con il rimborso failed o canceled: il rimborso fallito, per l'avviso se ha già una
//   nota di credito (decisione 12).
import type Stripe from 'stripe';
import {
  creditNoteDocument,
  type DocumentAmounts,
  DocumentError,
  invoiceDocument,
  type InvoicingConfig,
} from '@/server/invoicing/document';
import { type BillingStripe, idOf } from './billing-stripe';
import type { EventFacts } from './event-facts';

/** Un documento da inserire al passo 6. */
export interface DocumentIntent {
  kind: 'invoice' | 'credit_note';
  stripeInvoiceId: string;
  refundId: string | null;
  stripeInvoiceNumber: string | null;
  amounts: DocumentAmounts;
}

export interface EventDocuments {
  invoices: DocumentIntent[];
  creditNotes: DocumentIntent[];
  /** I rimborsi falliti o annullati dell'evento (decisione 12). */
  failedRefundIds: string[];
}

export const NO_DOCUMENTS: EventDocuments = { invoices: [], creditNotes: [], failedRefundIds: [] };

/** Gli eventi che possono chiedere documenti. */
export const DOCUMENT_EVENT_TYPES: ReadonlySet<string> = new Set([
  'invoice.paid',
  'charge.refunded',
  'refund.updated',
  'refund.failed',
]);

/** Tutte le righe della fattura: la prima pagina di `lines`, e con has_more l'elenco completo. */
async function invoiceLines(stripe: BillingStripe, invoice: Stripe.Invoice): Promise<Stripe.InvoiceLineItem[]> {
  const first = invoice.lines?.data ?? [];
  if (invoice.lines?.has_more !== true || typeof invoice.id !== 'string') return [...first];
  const all: Stripe.InvoiceLineItem[] = [];
  for await (const line of stripe.invoices.listLineItems(invoice.id, { limit: 100 })) all.push(line);
  return all;
}

const discountOf = (invoice: Stripe.Invoice) =>
  (invoice.total_discount_amounts ?? []).reduce((sum, item) => sum + (item.amount ?? 0), 0);

async function invoiceIntent(
  stripe: BillingStripe,
  invoiceId: string,
  config: InvoicingConfig,
  reread: Stripe.Invoice | undefined,
): Promise<DocumentIntent | null> {
  // La fattura già riletta al passo 0 (event-facts.ts), altrimenti una rilettura per id.
  const invoice = reread !== undefined && reread.id === invoiceId ? reread : await stripe.invoices.retrieve(invoiceId);
  const lines = await invoiceLines(stripe, invoice);
  const amounts = invoiceDocument(
    {
      totalCents: invoice.total ?? 0,
      amountPaidCents: invoice.amount_paid ?? 0,
      discountCents: discountOf(invoice),
      lines: lines.map((line) => ({ description: line.description ?? null, amountCents: line.amount })),
    },
    config,
  );
  if (amounts === null) return null;
  return {
    kind: 'invoice',
    stripeInvoiceId: invoiceId,
    refundId: null,
    stripeInvoiceNumber: invoice.number ?? null,
    amounts,
  };
}

function creditNoteIntent(
  refund: Stripe.Refund,
  invoiceId: string,
  stripeInvoiceNumber: string | null,
  config: InvoicingConfig,
): DocumentIntent | null {
  const amounts = creditNoteDocument({ refundCents: refund.amount ?? 0, stripeInvoiceNumber }, config);
  if (amounts === null) return null;
  return { kind: 'credit_note', stripeInvoiceId: invoiceId, refundId: refund.id, stripeInvoiceNumber, amounts };
}

/**
 * La fattura pagata del PaymentIntent della charge, senza il filtro su `parent.type` (piano rivisto di BIL-T11, R15): per
 * il rimborso di una fattura non di abbonamento, come quella di recupero creata a mano. null senza charge, senza
 * PaymentIntent o senza fatture pagate; più di una è un documento che non si compone (multiple_invoices, R14).
 */
async function paidInvoiceOfCharge(stripe: BillingStripe, chargeId: string | null): Promise<string | null> {
  if (chargeId === null) return null;
  const charge = await stripe.charges.retrieve(chargeId);
  const paymentIntentId = idOf(charge.payment_intent);
  if (paymentIntentId === null) return null;
  const found = new Set<string>();
  const payments = stripe.invoicePayments.list({
    payment: { type: 'payment_intent', payment_intent: paymentIntentId },
    status: 'paid',
    expand: ['data.invoice'],
    limit: 100,
  });
  for await (const payment of payments) {
    const invoice =
      typeof payment.invoice === 'string' ? await stripe.invoices.retrieve(payment.invoice) : payment.invoice;
    if ((invoice as Stripe.DeletedInvoice | null)?.deleted === true) continue;
    const id = idOf((invoice as Stripe.Invoice | null)?.id);
    if (id !== null) found.add(id);
  }
  if (found.size > 1) {
    throw new DocumentError('multiple_invoices', 'Il pagamento della charge rimborsata ha più fatture pagate.');
  }
  return [...found][0] ?? null;
}

/** I documenti che l'evento riletto chiede (nessuno per gli altri tipi o per un evento con un errore di rilettura). */
export async function readEventDocuments(
  stripe: BillingStripe,
  type: string,
  facts: EventFacts,
  config: InvoicingConfig,
): Promise<EventDocuments> {
  if (facts.error !== null || !DOCUMENT_EVENT_TYPES.has(type)) return NO_DOCUMENTS;

  if (type === 'invoice.paid') {
    if (facts.invoiceId === null) return NO_DOCUMENTS;
    const intent = await invoiceIntent(stripe, facts.invoiceId, config, facts.invoice);
    return { ...NO_DOCUMENTS, invoices: intent === null ? [] : [intent] };
  }

  if (type === 'refund.failed') {
    return { ...NO_DOCUMENTS, failedRefundIds: facts.refundId === null ? [] : [facts.refundId] };
  }

  // charge.refunded e refund.updated: la fattura di abbonamento della charge o, se non c'è, la fattura pagata del suo
  // PaymentIntent (R15); senza fattura collegata nessuna nota di credito.
  const invoiceId = facts.invoiceId ?? (await paidInvoiceOfCharge(stripe, facts.chargeId));
  if (invoiceId === null) return NO_DOCUMENTS;
  const refunds: Stripe.Refund[] = [];
  if (type === 'charge.refunded') {
    if (facts.chargeId === null) return NO_DOCUMENTS;
    for await (const refund of stripe.refunds.list({ charge: facts.chargeId, limit: 100 })) refunds.push(refund);
  } else {
    if (facts.refundId === null) return NO_DOCUMENTS;
    const refund = await stripe.refunds.retrieve(facts.refundId);
    if (refund.status === 'failed' || refund.status === 'canceled') {
      return { ...NO_DOCUMENTS, failedRefundIds: [refund.id] };
    }
    refunds.push(refund);
  }
  const succeeded = refunds.filter((refund) => refund.status === 'succeeded');
  if (succeeded.length === 0) return NO_DOCUMENTS;
  const invoice = await stripe.invoices.retrieve(invoiceId);
  const number = invoice.number ?? null;
  const creditNotes = succeeded.flatMap((refund) => {
    const intent = creditNoteIntent(refund, idOf(invoice.id) ?? invoiceId, number, config);
    return intent === null ? [] : [intent];
  });
  return { ...NO_DOCUMENTS, creditNotes };
}

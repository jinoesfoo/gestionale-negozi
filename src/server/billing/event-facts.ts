// La rilettura di un evento da Stripe, passo 0 di `billing.sync` (05 §Lavoro `billing.sync`; BIL-007, BIL-018; note
// del piano di BIL-T05: esiti [VERIFICA] 1, 3, 4 e 5, decisioni 1, 2, 3, 4 e 6). Nessun dato viene da ciò che ha
// scritto il webhook: l'evento si rilegge con events.retrieve e gli oggetti importanti per id (fattura, charge,
// rimborso). Un evento in attesa con i campi salvati (created_at_stripe non nullo) non si rilegge con events.retrieve,
// che lo conserva solo 30 giorni: si rileggono per id gli oggetti, che non scadono, e per gli altri tipi valgono i campi
// salvati. Le contestazioni si leggono dall'istantanea dell'evento (data.object.status e
// data.previous_attributes.status), non dalla Dispute di oggi; la loro charge si rilegge per avere il cliente, perché la
// Dispute non ha `customer`. La fattura di un PaymentIntent si trova con invoicePayments.list (esito 1): tutte le
// pagine, la fattura con parent.type subscription_details; più di una è l'errore multiple_invoices (decisione 4).
import type Stripe from 'stripe';
import { type BillingStripe, fromStripeTime, idOf, isResourceMissing } from './billing-stripe';

/** Un evento non elaborato, come lo restituisce stripe_events_pending. */
export interface PendingEvent {
  id: string;
  type: string;
  attempts: number;
  error: string | null;
  invoiceId: string | null;
  chargeId: string | null;
  refundId: string | null;
  createdAtStripe: Date | null;
  paidAt: Date | null;
  failedAt: Date | null;
  disputeId: string | null;
  amountCents: number | null;
}

/**
 * Che cosa fa la contestazione di un evento charge.dispute.*: open, una creazione di contestazione vera (failed_at,
 * avviso unico); open_if_new, un charge.dispute.closed lost che vale come creazione solo se la contestazione non ne ha
 * già una (decisione 2); close_won, chiusa a favore (paid_at); late_win, vittoria tardiva lost → won (paid_at e
 * avviso, decisione 3); none, nessun dato; unexpected, stato non previsto (nessun dato, avviso «stato inatteso»).
 */
export type DisputeAction = 'open' | 'open_if_new' | 'close_won' | 'late_win' | 'none' | 'unexpected';

export interface DisputeFact {
  id: string;
  status: string;
  action: DisputeAction;
  /** Per open_if_new: la data del fallimento se la contestazione non ha già una creazione. */
  failedAtIfNew?: Date;
  /** Letta dai campi salvati di un evento in attesa: l'avviso unico non si controlla sul database (vedi sync.ts). */
  saved?: true;
}

export interface EventFacts {
  createdAtStripe: Date;
  /** Il cliente dell'oggetto riletto, da confrontare con quello del lavoro (customer_mismatch); null: nessun confronto. */
  customerId: string | null;
  invoiceId: string | null;
  chargeId: string | null;
  refundId: string | null;
  paidAt: Date | null;
  failedAt: Date | null;
  disputeId: string | null;
  amountCents: number | null;
  dispute: DisputeFact | null;
  /** unsupported_type o multiple_invoices; null se l'evento si elabora normalmente. */
  error: string | null;
  /**
   * La fattura riletta di un invoice.paid (BIL-T11): il documento della fattura elettronica si calcola da questa, senza
   * una seconda rilettura (sdi-documents.ts).
   */
  invoice?: Stripe.Invoice;
}

export type EventReading = { kind: 'missing' } | { kind: 'read'; facts: EventFacts };

/** Gli eventi abbonati (05 §Endpoint, «Eventi da abbonare»). */
export const SUBSCRIBED_EVENT_TYPES: ReadonlySet<string> = new Set([
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'invoice.paid',
  'invoice.payment_failed',
  'invoice.payment_action_required',
  'payment_intent.processing',
  'payment_intent.payment_failed',
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.dispute.closed',
  'charge.refunded',
  'refund.updated',
  'refund.failed',
]);

/** Gli stati di contestazione vera, elenco chiuso (decisione 1). */
const TRUE_DISPUTE_STATUSES: ReadonlySet<string> = new Set(['needs_response', 'under_review', 'won', 'lost']);

/**
 * Gli errori salvati degli eventi lasciati in attesa, che non consumano tentativi (05 passi 1, 2 e 6;
 * customer_metadata_mismatch dalla correzione 13 della seconda revisione di BIL-T05).
 */
export const WAITING_ERRORS: ReadonlySet<string> = new Set([
  'multiple_subscriptions',
  'invoice_not_issued',
  'customer_metadata_mismatch',
]);

function emptyFacts(createdAtStripe: Date, customerId: string | null): EventFacts {
  return {
    createdAtStripe,
    customerId,
    invoiceId: null,
    chargeId: null,
    refundId: null,
    paidAt: null,
    failedAt: null,
    disputeId: null,
    amountCents: null,
    dispute: null,
    error: null,
  };
}

/** La fattura di abbonamento del PaymentIntent, o null; più di una è un errore (decisione 4). */
async function subscriptionInvoiceOf(
  stripe: BillingStripe,
  paymentIntentId: string | null,
  paidOnly: boolean,
): Promise<{ invoiceId: string | null; error: string | null }> {
  if (paymentIntentId === null) return { invoiceId: null, error: null };
  const found = new Set<string>();
  const payments = stripe.invoicePayments.list({
    payment: { type: 'payment_intent', payment_intent: paymentIntentId },
    ...(paidOnly ? { status: 'paid' as const } : {}),
    expand: ['data.invoice'],
    limit: 100,
  });
  for await (const payment of payments) {
    const invoice =
      typeof payment.invoice === 'string' ? await stripe.invoices.retrieve(payment.invoice) : payment.invoice;
    if ((invoice as Stripe.DeletedInvoice).deleted === true) continue;
    const full = invoice as Stripe.Invoice;
    if (full.parent?.type === 'subscription_details' && typeof full.id === 'string') found.add(full.id);
  }
  if (found.size > 1) return { invoiceId: null, error: 'multiple_invoices' };
  return { invoiceId: [...found][0] ?? null, error: null };
}

/** I dati di una fattura riletta per id. */
async function invoiceFacts(
  stripe: BillingStripe,
  type: string,
  invoiceId: string,
  createdAtStripe: Date,
): Promise<EventFacts> {
  const invoice = await stripe.invoices.retrieve(invoiceId);
  const facts = emptyFacts(createdAtStripe, idOf(invoice.customer));
  facts.invoiceId = invoice.id ?? invoiceId;
  if (type === 'invoice.paid') {
    facts.paidAt = fromStripeTime(invoice.status_transitions?.paid_at) ?? createdAtStripe;
    facts.amountCents = invoice.amount_paid;
    facts.invoice = invoice;
  } else if (type === 'invoice.payment_failed') {
    facts.failedAt = createdAtStripe;
  }
  return facts;
}

/** Che cosa fa una contestazione, dall'istantanea dell'evento (decisioni 1, 2 e 3). */
function disputeFact(type: string, dispute: Stripe.Dispute, previousStatus: string | null, created: Date): DisputeFact {
  const status = dispute.status as string;
  const fact = (action: DisputeAction): DisputeFact => ({ id: dispute.id, status, action });
  const isTrue = TRUE_DISPUTE_STATUSES.has(status);
  const isInquiry = status.startsWith('warning_');
  if (type === 'charge.dispute.created') {
    if (isTrue) return fact('open');
    return fact(isInquiry ? 'none' : 'unexpected');
  }
  if (type === 'charge.dispute.updated') {
    if (previousStatus !== null && previousStatus.startsWith('warning_') && isTrue) return fact('open');
    if (previousStatus === 'lost' && status === 'won') return fact('late_win');
    return fact(isTrue || isInquiry ? 'none' : 'unexpected');
  }
  // charge.dispute.closed
  if (status === 'won') return fact('close_won');
  if (status === 'lost') return { ...fact('open_if_new'), failedAtIfNew: created };
  return fact(status === 'warning_closed' ? 'none' : 'unexpected');
}

/** I dati di un evento riletto con events.retrieve. */
async function factsFromEvent(stripe: BillingStripe, event: Stripe.Event): Promise<EventFacts> {
  const created = new Date(event.created * 1000);
  const object = event.data.object as unknown as Record<string, unknown>;
  const type = event.type as string;
  const base = emptyFacts(created, idOf(object.customer));
  if (!SUBSCRIBED_EVENT_TYPES.has(type)) return { ...base, error: 'unsupported_type' };

  if (type.startsWith('invoice.')) {
    const invoiceId = idOf(object.id);
    return invoiceId === null ? base : invoiceFacts(stripe, type, invoiceId, created);
  }

  if (type.startsWith('payment_intent.')) {
    const paymentIntentId = idOf(object.id);
    const { invoiceId, error } = await subscriptionInvoiceOf(stripe, paymentIntentId, false);
    if (error !== null) return { ...base, error };
    const facts = { ...base, invoiceId };
    if (type === 'payment_intent.payment_failed' && invoiceId !== null) facts.failedAt = created;
    return facts;
  }

  if (type.startsWith('charge.dispute.')) {
    const dispute = event.data.object as Stripe.Dispute;
    const chargeId = idOf(dispute.charge);
    const charge = chargeId === null ? null : await stripe.charges.retrieve(chargeId);
    const paymentIntentId = idOf(dispute.payment_intent) ?? idOf(charge?.payment_intent);
    const { invoiceId, error } = await subscriptionInvoiceOf(stripe, paymentIntentId, true);
    const previous = (event.data as { previous_attributes?: { status?: unknown } }).previous_attributes?.status;
    const fact = disputeFact(type, dispute, typeof previous === 'string' ? previous : null, created);
    const facts: EventFacts = {
      ...base,
      customerId: idOf(charge?.customer),
      chargeId,
      invoiceId,
      dispute: fact,
      error,
    };
    if (fact.action === 'open') {
      facts.failedAt = created;
      facts.disputeId = fact.id;
    } else if (fact.action === 'close_won' || fact.action === 'late_win') {
      facts.paidAt = created;
      facts.disputeId = fact.id;
    } else if (fact.action === 'open_if_new') {
      facts.disputeId = fact.id;
    }
    return facts;
  }

  if (type === 'charge.refunded') {
    const chargeId = idOf(object.id);
    if (chargeId === null) return base;
    const charge = await stripe.charges.retrieve(chargeId);
    const { invoiceId, error } = await subscriptionInvoiceOf(stripe, idOf(charge.payment_intent), true);
    return {
      ...base,
      customerId: idOf(charge.customer),
      chargeId,
      invoiceId,
      amountCents: charge.amount_refunded ?? null,
      error,
    };
  }

  if (type.startsWith('refund.')) {
    const refundId = idOf(object.id);
    if (refundId === null) return base;
    const refund = await stripe.refunds.retrieve(refundId);
    const chargeId = idOf(refund.charge);
    const charge = chargeId === null ? null : await stripe.charges.retrieve(chargeId);
    const paymentIntentId = idOf(refund.payment_intent) ?? idOf(charge?.payment_intent);
    const { invoiceId, error } = await subscriptionInvoiceOf(stripe, paymentIntentId, true);
    return {
      ...base,
      customerId: idOf(refund.customer) ?? idOf(charge?.customer),
      chargeId,
      refundId,
      invoiceId,
      amountCents: refund.amount ?? null,
      error,
    };
  }

  // checkout.session.completed e customer.subscription.*: nessuna data, solo il ricalcolo (decisione 6).
  return base;
}

/** I dati di un evento in attesa con i campi salvati, senza events.retrieve (05 passo 0, «Eventi in attesa»). */
async function factsFromSaved(stripe: BillingStripe, event: PendingEvent, created: Date): Promise<EventFacts> {
  if (event.type.startsWith('invoice.') && event.invoiceId !== null) {
    return invoiceFacts(stripe, event.type, event.invoiceId, created);
  }
  if (event.type === 'charge.refunded' && event.chargeId !== null) {
    const charge = await stripe.charges.retrieve(event.chargeId);
    return {
      ...emptyFacts(created, idOf(charge.customer)),
      chargeId: event.chargeId,
      invoiceId: event.invoiceId,
      amountCents: charge.amount_refunded ?? event.amountCents,
    };
  }
  if (event.type.startsWith('refund.') && event.refundId !== null) {
    const refund = await stripe.refunds.retrieve(event.refundId);
    const chargeId = idOf(refund.charge) ?? event.chargeId;
    const charge = chargeId === null ? null : await stripe.charges.retrieve(chargeId);
    return {
      ...emptyFacts(created, idOf(refund.customer) ?? idOf(charge?.customer)),
      chargeId,
      refundId: event.refundId,
      invoiceId: event.invoiceId,
      amountCents: refund.amount ?? event.amountCents,
    };
  }
  // Abbonamenti e PaymentIntent: valgono i campi salvati. Il cliente l'ha già controllato la prima rilevazione: un evento
  // di un altro cliente si chiude con customer_mismatch prima di restare in attesa (correzione 1 della revisione di
  // BIL-T05), e lo stato si ricalcola comunque dalla rilettura del passo 2. Le contestazioni in attesa non hanno
  // created_at_stripe e si rileggono con events.retrieve (correzione 8); qui arriva solo una riga salvata da prima.
  const facts: EventFacts = {
    ...emptyFacts(created, null),
    invoiceId: event.invoiceId,
    chargeId: event.chargeId,
    refundId: event.refundId,
    paidAt: event.paidAt,
    failedAt: event.failedAt,
    disputeId: event.disputeId,
    amountCents: event.amountCents,
  };
  if (event.disputeId !== null) {
    const action: DisputeAction = event.failedAt !== null ? 'open' : event.paidAt !== null ? 'close_won' : 'none';
    facts.dispute = { id: event.disputeId, status: 'saved', action, saved: true };
  }
  return facts;
}

/** Rilegge l'evento e ne ricava i dati; `missing` se Stripe non ha più l'evento (resource_missing). */
export async function readEventFacts(stripe: BillingStripe, event: PendingEvent): Promise<EventReading> {
  if (event.createdAtStripe !== null) {
    return { kind: 'read', facts: await factsFromSaved(stripe, event, event.createdAtStripe) };
  }
  let stripeEvent: Stripe.Event;
  try {
    stripeEvent = await stripe.events.retrieve(event.id);
  } catch (error) {
    if (isResourceMissing(error)) return { kind: 'missing' };
    throw error;
  }
  return { kind: 'read', facts: await factsFromEvent(stripe, stripeEvent) };
}

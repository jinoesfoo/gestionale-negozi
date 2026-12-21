// La sincronizzazione con Stripe, lavoro `billing.sync` (05 §Lavoro `billing.sync`, passi 0–8; BIL-006, BIL-007,
// BIL-008, BIL-009, BIL-014, BIL-018, BIL-001 lato sincronizzazione; note del piano di BIL-T05). runBillingSync
// elabora tutti gli eventi non elaborati del cliente, in ordine di created_at_stripe, e ricalcola lo stato del negozio
// dalla rilettura di Stripe; con { force: true } lo ricalcola anche senza eventi. Le chiamate a Stripe stanno tutte
// prima della transazione dei passi 3–7 (withShop di sistema) o dopo il suo commit (avvisi, annullamento). Un errore
// annulla la transazione e, in una transazione separata, incrementa i tentativi degli eventi letti, tranne quelli in
// attesa (passo 8); il lavoro fallisce e billing.events.retry lo ripropone. Da BIL-T07, dopo il commit, anche le email
// ai titolari (BIL-010 entrando in payment_failed, BIL-011 entrando in suspended, BIL-014 tornando ad active da
// payment_failed o suspended) e il secondo avviso, 2 giorni o meno prima della sospensione, riservato nella transizione
// del passo 4 con failure_reminder_sent_at (passi 4 e 6), scelti dalla funzione pura ownerBillingEmailFor di notice.ts;
// da BIL-T11 la fattura elettronica (BIL-016): al passo 0 i documenti che gli eventi chiedono (sdi-documents.ts), al
// passo 6 le righe queued di sdi_invoices e gli eventi di rimborso lasciati in attesa con invoice_not_issued, dopo il
// commit i lavori invoicing.sdi. Nei log solo conteggi e codici, mai id dei clienti o valori (00 §4.2).
import type Stripe from 'stripe';
import { plans, purchasableModules, stripeProductId } from '@/config/plans';
import { errorMessage } from '@/lib/errors';
import { audit } from '@/server/audit';
import {
  applyBillingState,
  disputesWithFailure,
  graceDaysTx,
  markStripeEvents,
  markStripeEventsTx,
  type ModuleItem,
  pendingStripeEvents,
  readShopBilling,
  shopExists,
  shopIdForStripeCustomer,
  type StripeEventMark,
  syncShopModules,
} from '@/server/db/billing-sync';
import { withShop } from '@/server/db/context';
import { hasCreditNoteTx, insertSdiDocumentTx, invoicingConfig, issuedInvoiceTx } from '@/server/db/sdi-invoices';
import { enqueueEmail } from '@/server/email/enqueue';
import type { BillingAlertData } from '@/server/email/templates/billing-alert';
import { type BillingStripe, fromStripeTime, idOf, isResourceMissing } from './billing-stripe';
import { type EventFacts, type PendingEvent, readEventFacts, WAITING_ERRORS } from './event-facts';
import { type OwnerBillingEmail, ownerBillingEmailFor } from './notice';
import { sendOwnerBillingEmail } from './owner-emails';
import { DOCUMENT_EVENT_TYPES, type DocumentIntent, type EventDocuments, readEventDocuments } from './sdi-documents';
import { computeBillingState, type BillingTransition, type ShopBillingStatus } from './state';
import { CANCEL_RETRY_SECONDS, enqueueBillingSync, MAX_CANCEL_ATTEMPTS } from './sync-queue';
import { DocumentError } from '@/server/invoicing/document';
import { enqueueInvoicingSdi, type InvoicingSdiJobData, sdiJobDataOf } from '@/server/invoicing/queue';

/** La sola operazione di pg-boss che serve: accodare gli avvisi (email.send) e le sincronizzazioni. */
export interface BillingJobSender {
  send(name: string, data: object, options: object): Promise<string | null>;
}

/** Il listino con cui si riconoscono le voci dell'abbonamento (predefinito: src/config/plans.ts). */
export interface SyncListino {
  plans: readonly { code: string; modules: readonly string[] }[];
  purchasableModules: readonly { code: string }[];
}

export interface BillingSyncDeps {
  stripe: BillingStripe;
  boss: BillingJobSender;
  adminAlertEmail: string;
  /** L'orologio di computeBillingState (00 §5); predefinito l'ora attuale. */
  now?: () => Date;
  listino?: SyncListino;
  /** Solo per i test: chiamata nella transazione subito prima di stripe_events_mark (passo 7). */
  beforeMark?: () => Promise<void>;
}

export type BillingSyncOutcome =
  | 'no_events'
  | 'synced'
  | 'unknown_customer'
  | 'shop_not_found'
  | 'customer_metadata_mismatch'
  | 'multiple_subscriptions';

export interface BillingSyncResult {
  outcome: BillingSyncOutcome;
  shopId?: string;
  state?: ShopBillingStatus;
}

/** Gli stati finali di un abbonamento (05 passo 2). */
const FINAL_STATUSES: ReadonlySet<string> = new Set(['canceled', 'incomplete_expired']);
/** Gli stati in cui le voci non danno moduli (05 passo 5). */
const NO_MODULE_STATUSES: ReadonlySet<string> = new Set(['incomplete', 'incomplete_expired', 'canceled']);
/** L'espansione dell'ultima fattura: quattro livelli, il massimo che Stripe ammette (esito [VERIFICA] 3). */
const LATEST_INVOICE_EXPAND = ['payments.data.payment.payment_intent'];

/** Una voce dell'abbonamento che non si riconosce dal listino (BIL-001): errore registrato, nessuna modifica. */
export class UnknownItemError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnknownItemError';
  }
}

/** Il codice dell'errore da scrivere sugli eventi (passo 8): mai il messaggio, che può contenere valori. */
function failureCode(error: unknown): string {
  if (error instanceof UnknownItemError) return 'unknown_item';
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_]+$/.test(code) ? `sync_error:${code}` : 'sync_error';
}

const iso = (date: Date | null | undefined): string | null => (date == null ? null : date.toISOString());

/** I campi ricavati di un evento, come li scrive stripe_events_mark. */
function derivedFields(facts: EventFacts): Omit<StripeEventMark, 'processed' | 'error'> {
  return {
    invoice_id: facts.invoiceId,
    charge_id: facts.chargeId,
    refund_id: facts.refundId,
    created_at_stripe: iso(facts.createdAtStripe),
    paid_at: iso(facts.paidAt),
    failed_at: iso(facts.failedAt),
    dispute_id: facts.disputeId,
    amount_cents: facts.amountCents,
  };
}

/**
 * I campi salvati di un evento lasciato in attesa con multiple_subscriptions (05 passo 2; correzioni 2 e 8 della
 * revisione di BIL-T05): un evento con un errore della rilettura (multiple_invoices) nessuno, così la ripresa lo
 * rilegge e l'errore si ripete; una contestazione solo charge_id e dispute_id, così la ripresa rilegge evento e
 * contestazione e decide di nuovo; gli altri tutti i campi ricavati, che permettono di rielaborarli per id anche dopo i
 * 30 giorni in cui Stripe conserva l'evento.
 */
function waitingFields(facts: EventFacts): Omit<StripeEventMark, 'processed' | 'error'> {
  if (facts.error !== null) return {};
  if (facts.dispute !== null) return { charge_id: facts.chargeId, dispute_id: facts.disputeId };
  return derivedFields(facts);
}

/** Accoda gli avvisi ad ADMIN_ALERT_EMAIL; un avviso non accodato si scrive nel log e non ferma il lavoro. */
async function sendAlerts(deps: BillingSyncDeps, alerts: readonly BillingAlertData[]): Promise<void> {
  for (const data of alerts) {
    try {
      await enqueueEmail(deps.boss, { to: deps.adminAlertEmail, template: 'billing-alert', data });
    } catch (error) {
      console.error(`billing.sync: avviso ${data.kind} non accodato (${errorMessage(error)}).`);
    }
  }
}

/**
 * Passo 8: un tentativo in più e l'errore sugli eventi, in una transazione separata. Gli eventi già in attesa
 * (WAITING_ERRORS) restano in attesa con il loro errore, senza consumare tentativi: l'errore di questo giro va solo nel
 * log (correzione 11 della seconda revisione di BIL-T05).
 */
async function failEvents(events: readonly PendingEvent[], error: unknown): Promise<void> {
  const code = failureCode(error);
  console.error(`billing.sync: sincronizzazione non riuscita (${code}), ${events.length} eventi da riprendere.`);
  const mark = (event: PendingEvent): StripeEventMark =>
    event.error !== null && WAITING_ERRORS.has(event.error)
      ? { processed: false, error: event.error }
      : { processed: false, error: code };
  try {
    await markStripeEvents(Object.fromEntries(events.map((event) => [event.id, mark(event)])));
  } catch (markError) {
    console.error(`billing.sync: tentativi non registrati (${errorMessage(markError)}).`);
  }
}

/** Il negozio scritto in metadata.shop_id del cliente Stripe, o null. */
function metadataShopId(customer: Stripe.Customer | Stripe.DeletedCustomer): string | null {
  if ((customer as Stripe.DeletedCustomer).deleted === true) return null;
  const value = (customer as Stripe.Customer).metadata?.shop_id;
  return typeof value === 'string' && value !== '' ? value : null;
}

/** L'abbonamento scelto, letto per la transazione (passo 2). */
interface SubscriptionSnapshot {
  id: string;
  status: string;
  endedAt: Date | null;
  planCode: string | null;
  currentPeriodEnd: Date | null;
  cancelScheduled: boolean;
  processing: boolean;
  moduleItems: ModuleItem[];
}

/** Le voci riconosciute dal prodotto (BIL-001), il piano, la fine del periodo e il pagamento in elaborazione. */
async function readSubscription(
  stripe: BillingStripe,
  sub: Stripe.Subscription,
  listino: SyncListino,
): Promise<SubscriptionSnapshot> {
  const items: ModuleItem[] = [];
  let planCode: string | null = null;
  let currentPeriodEnd: Date | null = null;
  // La lista items dell'abbonamento ha solo la prima pagina: con has_more si leggono tutte le voci (correzione 9).
  const subscriptionItems: Stripe.SubscriptionItem[] = [];
  if (sub.items.has_more) {
    for await (const item of stripe.subscriptionItems.list({ subscription: sub.id, limit: 100 })) {
      subscriptionItems.push(item);
    }
  } else {
    subscriptionItems.push(...sub.items.data);
  }
  for (const item of subscriptionItems) {
    const product = idOf(item.price.product);
    const plan = listino.plans.find((entry) => stripeProductId(entry.code) === product);
    const purchasable = listino.purchasableModules.find((entry) => stripeProductId(entry.code) === product);
    const code = plan?.code ?? purchasable?.code;
    const metadataCode = item.price.metadata?.code;
    if (code === undefined) throw new UnknownItemError('Voce dell’abbonamento con un prodotto fuori dal listino.');
    if (typeof metadataCode === 'string' && metadataCode !== '' && metadataCode !== code) {
      throw new UnknownItemError('Voce dell’abbonamento con metadata.code diverso dal prodotto.');
    }
    if (plan !== undefined) {
      if (planCode !== null) throw new UnknownItemError('Abbonamento con più di una voce di piano.');
      planCode = plan.code;
      currentPeriodEnd = fromStripeTime(item.current_period_end);
      for (const moduleCode of plan.modules) items.push({ module_code: moduleCode, source: 'plan', item_id: item.id });
    } else {
      items.push({ module_code: code, source: 'purchase', item_id: item.id });
    }
  }

  let processing = false;
  const latestInvoice = idOf(sub.latest_invoice);
  if (latestInvoice !== null && !FINAL_STATUSES.has(sub.status)) {
    const invoice = await stripe.invoices.retrieve(latestInvoice, { expand: LATEST_INVOICE_EXPAND });
    processing =
      invoice.status === 'open' &&
      (invoice.payments?.data ?? []).some((payment) => {
        const intent = payment.payment?.payment_intent;
        return (
          payment.status === 'open' &&
          payment.payment?.type === 'payment_intent' &&
          intent !== null &&
          typeof intent === 'object' &&
          intent.status === 'processing'
        );
      });
  }

  return {
    id: sub.id,
    status: sub.status,
    endedAt: fromStripeTime(sub.ended_at),
    planCode,
    currentPeriodEnd,
    // Fatturazione flessibile: l'annullamento dal portale imposta cancel_at (nota di §Tabelle, BIL-T02).
    cancelScheduled: sub.cancel_at_period_end || sub.cancel_at !== null,
    processing,
    moduleItems: NO_MODULE_STATUSES.has(sub.status) ? [] : items,
  };
}

/**
 * Le due chiamate dell'annullamento: le hanno il client della sincronizzazione (BillingStripe) e, da ADM-T03, quello
 * dell'app (ShopBillingStripe), con cui il pannello annulla l'abbonamento prima di chiudere il negozio.
 */
export interface SubscriptionCanceller {
  subscriptions: {
    cancel(id: string): PromiseLike<unknown>;
    retrieve(id: string): PromiseLike<{ status: string }>;
  };
}

/**
 * Annulla un abbonamento su Stripe (un negozio closed, da BIL-T07 un sospeso oltre il limite in billing.sweep e da
 * ADM-T03 la chiusura dal pannello); «già annullato» e resource_missing contano come riuscita.
 */
export async function cancelSubscription(stripe: SubscriptionCanceller, subscriptionId: string): Promise<void> {
  try {
    await stripe.subscriptions.cancel(subscriptionId);
  } catch (error) {
    if (isResourceMissing(error)) return;
    const current = await Promise.resolve(stripe.subscriptions.retrieve(subscriptionId)).catch(() => null);
    if (current !== null && FINAL_STATUSES.has(current.status)) return;
    throw error;
  }
}

function subscriptionInput(
  snapshot: SubscriptionSnapshot | null,
  lastPaidAt: Date | null,
  lastFailedAt: Date | null,
): Record<string, unknown> {
  return {
    stripe_subscription_id: snapshot?.id ?? null,
    stripe_status: snapshot?.status ?? null,
    plan_code: snapshot?.planCode ?? null,
    current_period_end: iso(snapshot?.currentPeriodEnd),
    cancel_at_period_end: snapshot?.cancelScheduled ?? false,
    last_paid_at: iso(lastPaidAt),
    last_payment_failed_at: iso(lastFailedAt),
    latest_payment_processing: snapshot?.processing ?? false,
    // Con un abbonamento in corso il Checkout è concluso: la sessione aperta non serve più. Con uno terminato la sessione
    // resta: può essere il Checkout di un negozio riaperto (protezione «due schede» di BIL-002; correzione 6).
    ...(snapshot !== null && !FINAL_STATUSES.has(snapshot.status) ? { open_checkout_session_id: null } : {}),
  };
}

/** Gli effetti di transizione come colonne di billing_apply_state (date in ISO); li usa anche billing:reset-customer. */
export function transitionInput(transition: BillingTransition): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  if ('graceStartedAt' in transition) out.grace_started_at = iso(transition.graceStartedAt);
  if ('suspendedAt' in transition) out.suspended_at = iso(transition.suspendedAt);
  if ('closedAt' in transition) out.closed_at = iso(transition.closedAt);
  if ('failureReminderSentAt' in transition) out.failure_reminder_sent_at = iso(transition.failureReminderSentAt);
  return out;
}

const later = (a: Date | null, b: Date | null): Date | null => (a === null ? b : b === null || a > b ? a : b);

/** La sincronizzazione del cliente (passi 0–8). */
export async function runBillingSync(
  deps: BillingSyncDeps,
  job: { customerId: string; force?: boolean; cancelAttempt?: number },
): Promise<BillingSyncResult> {
  const { stripe } = deps;
  const listino = deps.listino ?? { plans, purchasableModules };
  const customerId = job.customerId;

  // Passo 0: gli eventi non elaborati, riletti da Stripe.
  const pending = await pendingStripeEvents(customerId);
  if (pending.length === 0 && job.force !== true) return { outcome: 'no_events' };
  const read: { event: PendingEvent; facts: EventFacts }[] = [];
  const closed = new Set<string>();
  try {
    const missing: Record<string, StripeEventMark> = {};
    const expired: string[] = [];
    for (const event of pending) {
      const reading = await readEventFacts(stripe, event);
      if (reading.kind === 'missing') {
        missing[event.id] = { processed: true, error: 'resource_missing' };
        closed.add(event.id);
        if (event.error !== null && WAITING_ERRORS.has(event.error)) expired.push(event.id);
      } else {
        read.push({ event, facts: reading.facts });
      }
    }
    await markStripeEvents(missing);
    if (expired.length > 0) await sendAlerts(deps, [{ kind: 'event_expired', customerId, eventIds: expired }]);
  } catch (error) {
    await failEvents(
      pending.filter((event) => !closed.has(event.id)),
      error,
    );
    throw error;
  }
  read.sort((a, b) => a.facts.createdAtStripe.getTime() - b.facts.createdAtStripe.getTime());
  const readEvents = read.map(({ event }) => event);
  // Il controllo del cliente del passo 1: un evento il cui oggetto ha un altro cliente si chiude con customer_mismatch.
  const isMismatch = (facts: EventFacts) => facts.customerId !== null && facts.customerId !== customerId;
  const markAll = (fields: (facts: EventFacts) => StripeEventMark) =>
    markStripeEvents(Object.fromEntries(read.map(({ event, facts }) => [event.id, fields(facts)])));

  // Passi 1 e 2: il negozio, il cliente e l'abbonamento scelto; poi i documenti della fattura elettronica (passo 0).
  let shopId: string | null;
  let snapshot: SubscriptionSnapshot | null;
  const documents = new Map<string, EventDocuments>();
  // I documenti che non si compongono (DocumentError): l'evento si elabora senza documenti, e dopo il commit parte
  // l'avviso document_not_composed (piano rivisto di BIL-T11, R14).
  const notComposed: BillingAlertData[] = [];
  try {
    shopId = await shopIdForStripeCustomer(customerId);
    if (shopId === null) {
      const customer = await stripe.customers.retrieve(customerId).catch((error: unknown) => {
        if (isResourceMissing(error)) return null;
        throw error;
      });
      const metaShop = customer === null ? null : metadataShopId(customer);
      if (metaShop === null || !(await shopExists(metaShop))) {
        await markAll((facts) => ({ ...derivedFields(facts), processed: true, error: 'unknown_customer' }));
        return { outcome: 'unknown_customer' };
      }
      await markAll(() => ({ processed: false, error: 'shop_not_found' }));
      return { outcome: 'shop_not_found' };
    }
    const customer = await stripe.customers.retrieve(customerId);
    if (metadataShopId(customer) !== shopId) {
      // Gli eventi restano in attesa senza consumare tentativi e senza campi ricavati, così la ripresa li rilegge e
      // rifà il controllo del cliente (correzione 13 della seconda revisione). L'avviso alla prima rilevazione, solo
      // con almeno un evento: un lavoro forzato senza eventi lo ripeterebbe a ogni esecuzione.
      const alerted = readEvents.some((event) => event.error === 'customer_metadata_mismatch');
      await markAll(() => ({ processed: false, error: 'customer_metadata_mismatch' }));
      if (readEvents.length === 0) {
        console.error('billing.sync: metadata.shop_id del cliente diverso dal negozio, lavoro senza eventi.');
      } else if (!alerted) {
        await sendAlerts(deps, [{ kind: 'customer_metadata_mismatch', customerId }]);
      }
      return { outcome: 'customer_metadata_mismatch', shopId };
    }

    const subs: Stripe.Subscription[] = [];
    for await (const sub of stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 })) {
      subs.push(sub);
    }
    subs.sort((a, b) => b.created - a.created);
    const open = subs.filter((sub) => !FINAL_STATUSES.has(sub.status));
    if (open.length > 1) {
      // Gli eventi di un altro cliente si chiudono subito (passo 1, correzione 1): i campi salvati di un evento in
      // attesa hanno sempre passato il controllo del cliente.
      const waiting = read.filter(({ facts }) => !isMismatch(facts)).map(({ event }) => event);
      const alerted = waiting.some((event) => event.error === 'multiple_subscriptions');
      await markAll((facts) =>
        isMismatch(facts)
          ? { ...derivedFields(facts), processed: true, error: 'customer_mismatch' }
          : { ...waitingFields(facts), processed: false, error: 'multiple_subscriptions' },
      );
      // L'avviso alla prima rilevazione, solo con almeno un evento in attesa (correzione 13 della seconda revisione).
      if (waiting.length === 0) {
        console.error('billing.sync: più abbonamenti non finali, lavoro senza eventi in attesa.');
      } else if (!alerted) {
        await sendAlerts(deps, [
          { kind: 'multiple_subscriptions', customerId, eventIds: waiting.map((event) => event.id) },
        ]);
      }
      return { outcome: 'multiple_subscriptions', shopId };
    }
    const chosen = open[0] ?? subs[0] ?? null;
    snapshot = chosen === null ? null : await readSubscription(stripe, chosen, listino);

    // I documenti che gli eventi chiedono (fatture, note di credito, rimborsi falliti), letti prima della transazione;
    // i valori invoicing.* di platform_config una volta sola, e solo se servono.
    const withDocuments = read.filter(
      ({ event, facts }) => !isMismatch(facts) && facts.error === null && DOCUMENT_EVENT_TYPES.has(event.type),
    );
    if (withDocuments.length > 0) {
      const config = await invoicingConfig();
      for (const { event, facts } of withDocuments) {
        try {
          documents.set(event.id, await readEventDocuments(stripe, event.type, facts, config));
        } catch (error) {
          // Solo un documento che non si compone si lascia passare; gli errori di Stripe fanno fallire il giro (passo 8).
          if (!(error instanceof DocumentError)) throw error;
          console.error(`billing.sync: documento della fattura elettronica non composto (${error.code}).`);
          notComposed.push({
            kind: 'document_not_composed',
            customerId,
            ...(facts.invoiceId === null ? {} : { invoiceId: facts.invoiceId }),
            ...(facts.refundId === null ? {} : { refundId: facts.refundId }),
            reason: error.code,
            eventIds: [event.id],
          });
        }
      }
    }
  } catch (error) {
    await failEvents(readEvents, error);
    throw error;
  }

  // Passi 3–7: una sola transazione, senza chiamate a Stripe.
  const now = (deps.now ?? (() => new Date()))();
  const alerts: BillingAlertData[] = [...notComposed];
  const after: { cancelId: string | null; ownerEmail: OwnerBillingEmail | null; sdiJobs: InvoicingSdiJobData[] } = {
    cancelId: null,
    ownerEmail: null,
    sdiJobs: [],
  };
  let state: ShopBillingStatus;
  const shop = shopId;
  try {
    state = await withShop({ shopId: shop, userId: null, actor: 'system' }, async (tx) => {
      const saved = await readShopBilling(tx, shop);
      const graceDays = await graceDaysTx(tx);

      // Le contestazioni: la creazione registrata si legge una volta per tutte (decisioni 1 e 2).
      const candidates = read.flatMap(({ facts }) =>
        facts.dispute !== null &&
        !isMismatch(facts) &&
        facts.dispute.saved !== true &&
        (facts.dispute.action === 'open' || facts.dispute.action === 'open_if_new')
          ? [facts.dispute.id]
          : [],
      );
      const opened = await disputesWithFailure(tx, candidates);
      const alertedDisputes = new Set<string>();

      const marks: Record<string, StripeEventMark> = {};
      const intents: DocumentIntent[] = [];
      const failedRefundIds: string[] = [];
      let lastPaidAt: Date | null = null;
      let lastFailedAt: Date | null = null;
      for (const { event, facts } of read) {
        if (isMismatch(facts)) {
          marks[event.id] = { ...derivedFields(facts), processed: true, error: 'customer_mismatch' };
          continue;
        }
        if (facts.error === 'unsupported_type') {
          marks[event.id] = { processed: true, error: 'unsupported_type' };
          continue;
        }
        if (facts.error !== null) {
          // multiple_invoices (decisione 4): consuma un tentativo e resta da elaborare, senza campi ricavati, così il
          // giro dopo rilegge l'evento e l'errore si ripete fino all'esaurimento (correzione 2).
          marks[event.id] = { processed: false, error: facts.error };
          continue;
        }
        // Le note di credito si inseriscono solo se la fattura della piattaforma è già emessa (sent o accepted):
        // altrimenti l'evento resta in attesa con invoice_not_issued, senza consumare tentativi e con i campi salvati,
        // così la ripresa lo rilegge per id; l'avviso alla prima rilevazione (05 passo 6; decisione 13).
        const eventDocuments = documents.get(event.id);
        const firstNote = eventDocuments?.creditNotes[0];
        if (firstNote !== undefined && (await issuedInvoiceTx(tx, firstNote.stripeInvoiceId)) === null) {
          marks[event.id] = { ...derivedFields(facts), processed: false, error: 'invoice_not_issued' };
          if (event.error !== 'invoice_not_issued') {
            alerts.push({
              kind: 'invoice_not_issued',
              customerId,
              invoiceId: firstNote.stripeInvoiceId,
              eventIds: [event.id],
            });
          }
          continue;
        }
        if (eventDocuments !== undefined) {
          intents.push(...eventDocuments.invoices, ...eventDocuments.creditNotes);
          failedRefundIds.push(...eventDocuments.failedRefundIds);
        }
        let failedAt = facts.failedAt;
        const dispute = facts.dispute;
        if (dispute !== null) {
          const base = { customerId, disputeId: dispute.id, eventIds: [event.id] };
          if (dispute.action === 'open') {
            const known = dispute.saved === true ? alertedDisputes.has(dispute.id) : opened.has(dispute.id);
            if (!known && !alertedDisputes.has(dispute.id)) {
              alerts.push({ kind: 'dispute_opened', ...base });
              alertedDisputes.add(dispute.id);
            }
            opened.add(dispute.id);
          } else if (dispute.action === 'open_if_new') {
            if (!opened.has(dispute.id)) {
              failedAt = dispute.failedAtIfNew ?? null;
              alerts.push({ kind: 'dispute_opened', ...base });
              alertedDisputes.add(dispute.id);
              opened.add(dispute.id);
            }
          } else if (dispute.action === 'late_win') {
            alerts.push({ kind: 'dispute_late_win', ...base });
          } else if (dispute.action === 'unexpected') {
            alerts.push({ kind: 'dispute_unexpected_status', ...base, disputeStatus: dispute.status });
          }
        }
        lastPaidAt = later(lastPaidAt, facts.paidAt);
        lastFailedAt = later(lastFailedAt, failedAt);
        marks[event.id] = { ...derivedFields({ ...facts, failedAt }), processed: true, error: null };
      }

      // Passo 4: lo stato, con le date salvate più recenti (BIL-007).
      const result = computeBillingState({
        sub: snapshot === null ? null : { status: snapshot.status, endedAt: snapshot.endedAt },
        lastPaidAt: later(saved.lastPaidAt, lastPaidAt),
        lastFailedAt: later(saved.lastFailedAt, lastFailedAt),
        processing: snapshot?.processing ?? false,
        graceStartedAt: saved.graceStartedAt,
        suspendedAt: saved.suspendedAt,
        reopenedAt: saved.reopenedAt,
        currentStatus: saved.status,
        now,
        graceDays,
      });
      if (saved.status === 'closed' && snapshot !== null && !FINAL_STATUSES.has(snapshot.status)) {
        after.cancelId = snapshot.id;
      }
      // Lo stato finale: un negozio closed non cambia stato (passi 4 e 6).
      const finalState: ShopBillingStatus = saved.status === 'closed' ? 'closed' : result.state;
      // Passi 4 e 6 (BIL-T07): l'email ai titolari e il secondo avviso, prenotato nella transizione; la scelta è la
      // funzione pura ownerBillingEmailFor (correzione 2 della quinta revisione).
      const choice = ownerBillingEmailFor({
        from: saved.status,
        to: finalState,
        graceStartedAt:
          result.transition.graceStartedAt === undefined ? saved.graceStartedAt : result.transition.graceStartedAt,
        graceDays,
        reminderSentAt: saved.failureReminderSentAt,
        now,
      });
      after.ownerEmail = choice.email;
      const transition: BillingTransition = choice.reserveReminder
        ? { ...result.transition, failureReminderSentAt: now }
        : result.transition;
      await applyBillingState(
        tx,
        shop,
        subscriptionInput(snapshot, lastPaidAt, lastFailedAt),
        result.state,
        transitionInput(transition),
      );

      // Passo 5: i moduli dalle voci.
      await syncShopModules(tx, shop, snapshot?.moduleItems ?? []);

      // Passo 6: la riga di registro del cambio di stato.
      if (finalState !== saved.status) {
        await audit(tx, {
          actorType: 'system',
          action: 'billing_state_changed',
          objectType: 'shop',
          objectId: shop,
          before: { status: saved.status },
          after: { status: finalState, row: result.row },
        });
      }

      // Passo 6 (BIL-016): le righe queued dei documenti, una per documento che non ha già una riga non rejected; un
      // documento con sole righe rejected non ne riceve (lo riemette il pannello) e avvisa; i lavori dopo il commit.
      for (const intent of intents) {
        const inserted = await insertSdiDocumentTx(tx, {
          shopId: shop,
          kind: intent.kind,
          stripeInvoiceId: intent.stripeInvoiceId,
          refundId: intent.refundId,
          amountCents: intent.amounts.amountCents,
          bolloCents: intent.amounts.bolloCents,
          lines: intent.amounts.lines,
          stripeInvoiceNumber: intent.stripeInvoiceNumber,
        });
        if (inserted.outcome === 'inserted') {
          after.sdiJobs.push(sdiJobDataOf(inserted.row));
          // Il saldo del cliente applicato: si fattura il totale, e lo decide il commercialista (decisione 10).
          if (intent.kind === 'invoice' && intent.amounts.amountMismatch) {
            alerts.push({ kind: 'invoice_amount_mismatch', customerId, invoiceId: intent.stripeInvoiceId });
          }
        } else if (inserted.outcome === 'exists') {
          // Una riga già presente ancora queued o error si riaccoda (05, passo 6): la coda singleton e
          // findByIdempotencyKey garantiscono una sola emissione (correzione 4 della revisione di BIL-T11).
          if (inserted.row.status === 'queued' || inserted.row.status === 'error') {
            after.sdiJobs.push(sdiJobDataOf(inserted.row));
          }
        } else if (inserted.outcome === 'rejected_only') {
          alerts.push({
            kind: 'document_rejected_only',
            customerId,
            invoiceId: intent.stripeInvoiceId,
            ...(intent.refundId === null ? {} : { refundId: intent.refundId }),
          });
        }
      }
      // Un rimborso fallito o annullato che ha già una nota di credito (decisione 12).
      for (const refundId of new Set(failedRefundIds)) {
        if (await hasCreditNoteTx(tx, refundId)) {
          alerts.push({ kind: 'refund_failed_after_credit_note', customerId, refundId });
        }
      }

      // Passo 7.
      if (deps.beforeMark !== undefined) await deps.beforeMark();
      await markStripeEventsTx(tx, marks);
      return finalState;
    });
  } catch (error) {
    await failEvents(readEvents, error);
    throw error;
  }

  // Dopo il commit: i lavori invoicing.sdi, gli avvisi, le email ai titolari e l'annullamento dell'abbonamento di un
  // negozio closed. Un lavoro invoicing.sdi non accodato non ferma la sincronizzazione: la riga resta queued e la
  // riaccoda invoicing.pollStatus.
  for (const data of after.sdiJobs) {
    try {
      await enqueueInvoicingSdi(deps.boss, data);
    } catch (error) {
      console.error(
        `billing.sync: invoicing.sdi non accodato, lo riaccoda invoicing.pollStatus (${errorMessage(error)}).`,
      );
    }
  }
  await sendAlerts(deps, alerts);
  if (after.ownerEmail !== null) await sendOwnerBillingEmail(deps.boss, shop, after.ownerEmail);
  if (after.cancelId !== null) {
    try {
      await cancelSubscription(stripe, after.cancelId);
    } catch (error) {
      await afterCancelFailure(deps, customerId, after.cancelId, job.cancelAttempt ?? 0);
      throw error;
    }
    await sendAlerts(deps, [{ kind: 'closed_shop_canceled', customerId, subscriptionId: after.cancelId }]);
  }
  return { outcome: 'synced', shopId: shop, state };
}

/**
 * Dopo un errore nell'annullamento (05 passo 6; correzione 5 della revisione di BIL-T05): senza eventi nuovi nessuna
 * sincronizzazione ripartirebbe prima del rinnovo, quindi accoda una sincronizzazione forzata fra 15 minuti, fino a
 * MAX_CANCEL_ATTEMPTS volte; dopo l'ultima avvisa ADMIN_ALERT_EMAIL di terminarlo a mano. Il lavoro poi fallisce.
 */
async function afterCancelFailure(
  deps: BillingSyncDeps,
  customerId: string,
  subscriptionId: string,
  attempt: number,
): Promise<void> {
  const next = attempt + 1;
  if (next > MAX_CANCEL_ATTEMPTS) {
    console.error('billing.sync: annullamento non riuscito dopo l’ultimo tentativo.');
    await sendAlerts(deps, [{ kind: 'closed_shop_cancel_failed', customerId, subscriptionId }]);
    return;
  }
  console.error(
    `billing.sync: annullamento non riuscito, nuovo tentativo ${next} fra ${CANCEL_RETRY_SECONDS} secondi.`,
  );
  try {
    await enqueueBillingSync(deps.boss, customerId, {
      force: true,
      cancelAttempt: next,
      startAfterSeconds: CANCEL_RETRY_SECONDS,
    });
  } catch (error) {
    console.error(`billing.sync: nuovo tentativo di annullamento non accodato (${errorMessage(error)}).`);
  }
}

// Il controllo periodico billing.events.retry, ogni 5 minuti (05 §Lavori periodici e §Endpoint «Eventi senza
// cliente»; BIL-006, BIL-018; note del piano di BIL-T05, decisione 7 e nota «Funzioni»). Riprende gli eventi rimasti
// non elaborati da più di 5 minuti (un arresto dopo la registrazione, un lavoro fallito):
// - per ogni cliente con eventi da riprendere accoda billing.sync { customerId } (singletonKey = cliente);
// - per gli eventi senza cliente rilegge l'evento e ne ricava il cliente dalla charge (contestazioni: dispute.charge;
//   charge.refunded: la charge stessa; refund.*: il rimborso, poi la sua charge), lo salva con
//   stripe_events_set_customer e accoda billing.sync; chiude con no_customer solo quelli che restano senza, e con
//   resource_missing quelli che Stripe non ha più; un errore di Stripe nella rilettura vale un tentativo, con l'errore;
// - accoda un avviso ad ADMIN_ALERT_EMAIL per gli eventi esauriti (attempts >= 10), una volta sola per evento
//   (stripe_events_exhausted li segna). Il worker non legge platform_admins.
// - (BIL-T11, BIL-016) nel giro che parte in [8:00, 8:05) di Roma, la segnalazione giornaliera delle fatture
//   elettroniche: le righe error e rejected di più di un giorno (sdi_invoices_stale(1)) in un solo avviso stale_daily
//   (modello invoicing-alert), se ce ne sono; il giro delle 8:00 è uno solo al giorno, perché il lavoro gira ogni 5
//   minuti (note del piano di BIL-T11, decisione 13). Dal piano rivisto (R4) lo stesso avviso elenca anche, in
//   filesMissingIds, i documenti emessi da più di un giorno senza PDF e XML nell'archivio (sdi_invoices_without_files(1)),
//   e parte se almeno una delle due liste non è vuota.
// Nei log solo conteggi e codici (00 §4.2).
import { errorMessage } from '@/lib/errors';
import {
  markStripeEvents,
  pendingStripeCustomers,
  setStripeEventCustomer,
  takeExhaustedStripeEvents,
} from '@/server/db/billing-sync';
import { sdiRowsWithoutFiles, staleSdiRowIds } from '@/server/db/sdi-invoices';
import { enqueueEmail } from '@/server/email/enqueue';
import { type BillingStripe, idOf, isResourceMissing } from './billing-stripe';
import type { BillingJobSender } from './sync';
import { enqueueBillingSync } from './sync-queue';

/** L'attesa prima di riprendere un evento: il lavoro accodato dal webhook ha avuto il tempo di elaborarlo. */
export const RETRY_AFTER_MINUTES = 5;

export interface BillingEventsRetryDeps {
  stripe: BillingStripe;
  boss: BillingJobSender;
  adminAlertEmail: string;
  /** L'orologio della segnalazione giornaliera (00 §5); predefinito l'ora attuale. */
  now?: () => Date;
}

export interface BillingEventsRetryResult {
  /** Sincronizzazioni accodate. */
  enqueued: number;
  /** Eventi senza cliente a cui il cliente è stato ricavato. */
  resolved: number;
  /** Eventi chiusi con no_customer. */
  noCustomer: number;
  /** Eventi esauriti segnalati. */
  exhausted: number;
  /** Documenti della fattura elettronica segnalati dalla segnalazione giornaliera (0 fuori dal giro delle 8:00). */
  staleReported: number;
  /** Documenti emessi senza i file salvati segnalati dalla segnalazione giornaliera (piano rivisto di BIL-T11, R4). */
  filesMissingReported: number;
}

const ROME_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Rome',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Vero nel giro della segnalazione giornaliera: dalle 8:00 alle 8:05 escluse, ora di Roma. */
export function isDailyReportRun(date: Date): boolean {
  const parts = ROME_TIME.formatToParts(date);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value);
  return hour === 8 && minute < 5;
}

/** Il cliente di un evento senza cliente, dalla charge riletta; `missing` se Stripe non ha più l'evento. */
async function customerOfEvent(stripe: BillingStripe, id: string): Promise<string | null | 'missing'> {
  let event;
  try {
    event = await stripe.events.retrieve(id);
  } catch (error) {
    if (isResourceMissing(error)) return 'missing';
    throw error;
  }
  const object = event.data.object as unknown as Record<string, unknown>;
  const type = event.type as string;
  const direct = idOf(object.customer);
  if (type.startsWith('charge.dispute.')) {
    // La Dispute non ha customer: si rilegge la charge contestata.
    const chargeId = idOf(object.charge);
    return chargeId === null ? null : idOf((await stripe.charges.retrieve(chargeId)).customer);
  }
  if (direct !== null) return direct;
  if (type === 'charge.refunded') {
    const chargeId = idOf(object.id);
    return chargeId === null ? null : idOf((await stripe.charges.retrieve(chargeId)).customer);
  }
  if (type.startsWith('refund.')) {
    const chargeId = idOf(object.charge);
    return chargeId === null ? null : idOf((await stripe.charges.retrieve(chargeId)).customer);
  }
  return null;
}

/** Il codice dell'errore da scrivere sull'evento: mai il messaggio. */
function failureCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_]+$/.test(code) ? `retry_error:${code}` : 'retry_error';
}

/** Un giro del controllo. */
export async function runBillingEventsRetry(deps: BillingEventsRetryDeps): Promise<BillingEventsRetryResult> {
  // L'ora di partenza del giro: la segnalazione giornaliera vale per il giro che *parte* in [8:00, 8:05), anche se il
  // giro degli eventi la porta oltre (correzione 2 della terza revisione di BIL-T11).
  const startedAt = (deps.now ?? (() => new Date()))();
  const result: BillingEventsRetryResult = {
    enqueued: 0,
    resolved: 0,
    noCustomer: 0,
    exhausted: 0,
    staleReported: 0,
    filesMissingReported: 0,
  };
  const customers = new Set<string>();
  for (const group of await pendingStripeCustomers(RETRY_AFTER_MINUTES)) {
    if (group.customerId !== null) {
      customers.add(group.customerId);
      continue;
    }
    for (const id of group.eventIds) {
      try {
        const customer = await customerOfEvent(deps.stripe, id);
        if (customer === 'missing') {
          await markStripeEvents({ [id]: { processed: true, error: 'resource_missing' } });
        } else if (customer === null) {
          await markStripeEvents({ [id]: { processed: true, error: 'no_customer' } });
          result.noCustomer += 1;
        } else {
          await setStripeEventCustomer(id, customer);
          customers.add(customer);
          result.resolved += 1;
        }
      } catch (error) {
        const code = failureCode(error);
        console.error(`billing.events.retry: cliente di un evento non ricavato (${code}).`);
        await markStripeEvents({ [id]: { processed: false, error: code } }).catch((markError: unknown) => {
          console.error(`billing.events.retry: tentativo non registrato (${errorMessage(markError)}).`);
        });
      }
    }
  }

  for (const customerId of customers) {
    await enqueueBillingSync(deps.boss, customerId);
    result.enqueued += 1;
  }

  const exhausted = await takeExhaustedStripeEvents();
  if (exhausted.length > 0) {
    result.exhausted = exhausted.length;
    try {
      await enqueueEmail(deps.boss, {
        to: deps.adminAlertEmail,
        template: 'billing-alert',
        data: { kind: 'events_exhausted', eventIds: exhausted.map((event) => event.id) },
      });
    } catch (error) {
      // Gli eventi sono già segnati: l'avviso perso si vede nel log e negli eventi esauriti del database.
      console.error(`billing.events.retry: avviso degli eventi esauriti non accodato (${errorMessage(error)}).`);
    }
  }

  if (isDailyReportRun(startedAt)) {
    const stale = await staleSdiRowIds(1);
    const filesMissing = (await sdiRowsWithoutFiles(1)).map((row) => row.id);
    if (stale.length > 0 || filesMissing.length > 0) {
      await enqueueEmail(deps.boss, {
        to: deps.adminAlertEmail,
        template: 'invoicing-alert',
        data: {
          kind: 'stale_daily',
          ...(stale.length > 0 ? { sdiInvoiceIds: stale } : {}),
          ...(filesMissing.length > 0 ? { filesMissingIds: filesMissing } : {}),
        },
      });
      result.staleReported = stale.length;
      result.filesMissingReported = filesMissing.length;
    }
  }
  return result;
}

// Il lavoro `billing.sync` (05 §Lavoro `billing.sync`; BIL-T05): un lavoro per cliente, accodato dal webhook, da
// billing.events.retry e dalle azioni che cambiano l'abbonamento, con singletonKey = cliente (politica singleton della
// coda: un solo lavoro attivo per cliente). La sincronizzazione sta in src/server/billing/sync.ts; qui il collegamento
// con il client Stripe e l'indirizzo degli avvisi del processo. Il gestore lo registra registry.ts, con i predefiniti
// di work() (un lavoro alla volta, decisione 5 del piano). Un errore di Stripe esce ripulito (passo 8; correzione 12
// della seconda revisione): pg-boss salva l'errore del lavoro fallito in pgboss.job.output con tutti i suoi campi, e
// quello di Stripe porta la risposta, le intestazioni, l'id della richiesta e un messaggio con gli id (00 §4.2).
import { runBillingSync, type BillingJobSender, type BillingSyncResult } from '@/server/billing/sync';
import { BILLING_SYNC_QUEUE, MAX_CANCEL_ATTEMPTS, type BillingSyncJobData } from '@/server/billing/sync-queue';
import { adminAlertEmail, workerStripe } from './billing-env';

export { BILLING_SYNC_QUEUE };

export interface BillingJobDeps {
  /** L'istanza pg-boss del worker, per accodare avvisi e sincronizzazioni. */
  boss: BillingJobSender;
}

/** Il numero del nuovo tentativo di annullamento, solo se è un intero fra 1 e 3 (05 passo 6). */
function cancelAttemptOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_CANCEL_ATTEMPTS
    ? value
    : undefined;
}

/** Un identificativo che si può scrivere: solo lettere, cifre e «_». */
const SAFE_NAME = /^[A-Za-z0-9_]+$/;

/**
 * L'errore da lasciare a pg-boss: uno di Stripe (`type` che comincia con «Stripe», il nome della classe dell'errore
 * in stripe-node) diventa un errore nuovo con il solo tipo e il codice; gli altri restano come sono.
 */
function publicError(error: unknown): unknown {
  const { type, code } = (error ?? {}) as { type?: unknown; code?: unknown };
  if (typeof type !== 'string' || !type.startsWith('Stripe')) return error;
  const detail = [type, code].filter((part) => typeof part === 'string' && SAFE_NAME.test(part)).join(', ');
  return new Error(`${BILLING_SYNC_QUEUE}: errore di Stripe${detail === '' ? '' : ` (${detail})`}`);
}

/** Esegue la sincronizzazione del cliente del lavoro. */
export async function billingSyncJob(data: BillingSyncJobData, deps: BillingJobDeps): Promise<BillingSyncResult> {
  if (typeof data?.customerId !== 'string' || data.customerId === '') {
    throw new Error(`Lavoro ${BILLING_SYNC_QUEUE} senza cliente.`);
  }
  const cancelAttempt = cancelAttemptOf(data.cancelAttempt);
  try {
    return await runBillingSync(
      { stripe: workerStripe(), boss: deps.boss, adminAlertEmail: adminAlertEmail() },
      {
        customerId: data.customerId,
        force: data.force === true,
        ...(cancelAttempt === undefined ? {} : { cancelAttempt }),
      },
    );
  } catch (error) {
    throw publicError(error);
  }
}

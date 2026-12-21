// Accodamento della sincronizzazione con Stripe (05 §Endpoint e §Lavoro `billing.sync`, BIL-006; BIL-T02, nota del
// piano «Accodamento»). Il lavoro porta solo il cliente Stripe; singletonKey = customerId, così la politica singleton
// della coda (src/server/jobs/queues.ts) tiene attiva una sola sincronizzazione per cliente senza scartare gli invii:
// un evento che arriva mentre la sincronizzazione del suo cliente gira resta in coda e viene ripreso dopo. BIL-T05 e
// BIL-T06 lo estendono con `force`. Ogni invio porta retryLimit 0, per lavoro, perché la coda esiste già sui server con
// il predefinito di pg-boss (2 ripetizioni subito): i nuovi tentativi li fa solo billing.events.retry, uno ogni 5
// minuti (05 passo 8; correzione 4 della revisione di BIL-T05). Il nuovo tentativo di annullare l'abbonamento di un
// negozio closed porta cancelAttempt nei dati e parte dopo startAfterSeconds (05 passo 6; correzione 5).

export const BILLING_SYNC_QUEUE = 'billing.sync';

/** I nuovi tentativi di annullare l'abbonamento di un negozio closed, 15 minuti l'uno dall'altro (05 passo 6). */
export const MAX_CANCEL_ATTEMPTS = 3;
export const CANCEL_RETRY_SECONDS = 15 * 60;

/** I dati del lavoro billing.sync, come stanno in pgboss.job. */
export interface BillingSyncJobData {
  customerId: string;
  /** Ricalcola lo stato dalla sola rilettura di Stripe anche senza eventi (05 passo 0; BIL-T05). */
  force?: true;
  /** Il numero del nuovo tentativo di annullare l'abbonamento di un negozio closed, da 1 a 3 (05 passo 6). */
  cancelAttempt?: number;
}

/** Le opzioni di send() che usa l'accodamento. */
export interface BillingSyncSendOptions {
  singletonKey: string;
  retryLimit: number;
  startAfter?: number;
}

/** La sola operazione di pg-boss che serve (la ha l'istanza PgBoss). */
export interface BillingSyncSender {
  send(name: string, data: object, options: BillingSyncSendOptions): Promise<string | null>;
}

/**
 * Accoda billing.sync per il cliente; restituisce l'id del lavoro, o null se pg-boss non l'ha creato. Con
 * { force: true } i dati sono { customerId, force: true }, con cancelAttempt se dato; la chiave è sempre il cliente e
 * retryLimit è sempre 0; startAfterSeconds diventa startAfter (secondi). Mai upsert(), singletonSeconds o un id fisso,
 * che farebbero scartare o fondere gli invii (esito [VERIFICA] 6 del piano di BIL-T05).
 */
export async function enqueueBillingSync(
  boss: BillingSyncSender,
  customerId: string,
  options: { force?: boolean; cancelAttempt?: number; startAfterSeconds?: number } = {},
): Promise<string | null> {
  const data: BillingSyncJobData = options.force === true ? { customerId, force: true } : { customerId };
  if (options.cancelAttempt !== undefined) data.cancelAttempt = options.cancelAttempt;
  const sendOptions: BillingSyncSendOptions = { singletonKey: customerId, retryLimit: 0 };
  if (options.startAfterSeconds !== undefined) sendOptions.startAfter = options.startAfterSeconds;
  return boss.send(BILLING_SYNC_QUEUE, data, sendOptions);
}

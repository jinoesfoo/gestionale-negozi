// Il lavoro periodico `billing.events.retry`, ogni 5 minuti nel fuso di Roma (05 §Lavori periodici; BIL-T05): gestore
// e pianificazione li registra insieme registry.ts. Il controllo sta in src/server/billing/events-retry.ts; qui il
// collegamento con il client Stripe e l'indirizzo degli avvisi del processo.
import { runBillingEventsRetry, type BillingEventsRetryResult } from '@/server/billing/events-retry';
import { adminAlertEmail, workerStripe } from './billing-env';
import type { BillingJobDeps } from './billing-sync';

/** La coda del lavoro (la crea ensureQueues). */
export const BILLING_EVENTS_RETRY_QUEUE = 'billing.events.retry';
/** Ogni 5 minuti, nel fuso delle pianificazioni (Europe/Rome). */
export const BILLING_EVENTS_RETRY_CRON = '*/5 * * * *';

/** Un giro del controllo degli eventi Stripe non elaborati. */
export async function billingEventsRetryJob(deps: BillingJobDeps): Promise<BillingEventsRetryResult> {
  return runBillingEventsRetry({ stripe: workerStripe(), boss: deps.boss, adminAlertEmail: adminAlertEmail() });
}

// Il lavoro periodico `billing.sweep`, ogni ora al minuto 0 nel fuso di Roma (05 §Lavori periodici; BIL-T07): gestore e
// pianificazione li registra insieme registry.ts. Il controllo sta in src/server/billing/sweep.ts; qui il collegamento
// con il client Stripe del processo. Accoda le sincronizzazioni con send() della stessa istanza pg-boss.
import { type BillingSweepResult, runBillingSweep } from '@/server/billing/sweep';
import { workerStripe } from './billing-env';
import type { BillingJobDeps } from './billing-sync';

/** La coda del lavoro (la crea ensureQueues). */
export const BILLING_SWEEP_QUEUE = 'billing.sweep';
/** Ogni ora al minuto 0, nel fuso delle pianificazioni (Europe/Rome). */
export const BILLING_SWEEP_CRON = '0 * * * *';

/** Un giro del controllo orario dei negozi in tolleranza o sospesi. */
export async function billingSweepJob(deps: BillingJobDeps): Promise<BillingSweepResult> {
  return runBillingSweep({ stripe: workerStripe(), boss: deps.boss });
}

// Il lavoro periodico `invoicing.pollStatus`, ogni ora al minuto 20 nel fuso di Roma (05 §Lavori periodici; note del
// piano di BIL-T11, decisione 18): gestore e pianificazione li registra insieme registry.ts, senza nuovi tentativi (il
// giro dell'ora dopo riprova). La logica sta in src/server/invoicing/poll-status.ts; dal piano rivisto (R4) il giro
// salva anche PDF e XML dei documenti nell'archivio del processo.
import { runInvoicingPollStatus, type InvoicingPollStatusResult } from '@/server/invoicing/poll-status';
import { processInvoicingProvider } from '@/server/invoicing/provider-env';
import type { InvoicingJobSender } from '@/server/invoicing/queue';
import { processStorage } from '@/server/storage/process-storage';
import { adminAlertEmail } from './billing-env';

/** La coda del lavoro (la crea ensureQueues). */
export const INVOICING_POLL_STATUS_QUEUE = 'invoicing.pollStatus';
/** Ogni ora al minuto 20, nel fuso delle pianificazioni (Europe/Rome). */
export const INVOICING_POLL_STATUS_CRON = '20 * * * *';

/** Un giro del controllo degli stati delle fatture elettroniche. */
export async function invoicingPollStatusJob(deps: { boss: InvoicingJobSender }): Promise<InvoicingPollStatusResult> {
  return runInvoicingPollStatus({
    provider: processInvoicingProvider(),
    boss: deps.boss,
    adminAlertEmail: adminAlertEmail(),
    storage: processStorage(),
  });
}

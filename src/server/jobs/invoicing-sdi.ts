// Il lavoro `invoicing.sdi` (05 BIL-016 e §Fattura elettronica; note del piano di BIL-T11, decisione 18): gestore senza
// pianificazione, registrato in registry.ts, un lavoro alla volta con i predefiniti di work(). La logica sta in
// src/server/invoicing/issue.ts; qui il collegamento con il fornitore del processo (uno solo, così quello finto
// conserva i documenti fra un lavoro e l'altro), il client Stripe del worker e l'indirizzo degli avvisi.
import { runInvoicingSdi, type InvoicingSdiResult } from '@/server/invoicing/issue';
import { processInvoicingProvider } from '@/server/invoicing/provider-env';
import type { InvoicingJobSender, InvoicingSdiJobData } from '@/server/invoicing/queue';
import { adminAlertEmail, workerStripe } from './billing-env';

export { INVOICING_SDI_QUEUE } from '@/server/invoicing/queue';

/** Un documento da emettere: il lavoro fallisce con un errore del fornitore, e pg-boss lo ritenta. */
export async function invoicingSdiJob(
  data: InvoicingSdiJobData,
  deps: { boss: InvoicingJobSender },
): Promise<InvoicingSdiResult> {
  return runInvoicingSdi(
    {
      provider: processInvoicingProvider(),
      stripe: workerStripe(),
      boss: deps.boss,
      adminAlertEmail: adminAlertEmail(),
    },
    data,
  );
}

// Il lavoro `invoicing.sdi` (05 BIL-016 e §Fattura elettronica; note del piano di BIL-T11, decisione 18): gestore senza
// pianificazione, registrato in registry.ts, un lavoro alla volta con i predefiniti di work(). La logica sta in
// src/server/invoicing/issue.ts; qui il collegamento con il fornitore del processo (uno solo, così quello finto
// conserva i documenti fra un lavoro e l'altro), il client Stripe del worker e l'indirizzo degli avvisi. Un errore di
// Stripe (per esempio nella rilettura di una riemissione) esce ripulito, come in billing.sync (stripe-error.ts; punto 2
// della quarta revisione di BIL-T11); gli errori del fornitore SDI escono identici, e pg-boss ritenta il lavoro.
import { runInvoicingSdi, type InvoicingSdiResult } from '@/server/invoicing/issue';
import { processInvoicingProvider } from '@/server/invoicing/provider-env';
import { INVOICING_SDI_QUEUE, type InvoicingJobSender, type InvoicingSdiJobData } from '@/server/invoicing/queue';
import { adminAlertEmail, workerStripe } from './billing-env';
import { publicStripeError } from './stripe-error';

export { INVOICING_SDI_QUEUE } from '@/server/invoicing/queue';

/** Un documento da emettere: il lavoro fallisce con un errore del fornitore, e pg-boss lo ritenta. */
export async function invoicingSdiJob(
  data: InvoicingSdiJobData,
  deps: { boss: InvoicingJobSender },
): Promise<InvoicingSdiResult> {
  try {
    return await runInvoicingSdi(
      {
        provider: processInvoicingProvider(),
        stripe: workerStripe(),
        boss: deps.boss,
        adminAlertEmail: adminAlertEmail(),
      },
      data,
    );
  } catch (error) {
    throw publicStripeError(INVOICING_SDI_QUEUE, error);
  }
}

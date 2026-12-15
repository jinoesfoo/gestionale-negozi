// La coda `invoicing.sdi` (05 §Fattura elettronica; note del piano di BIL-T11, decisione 18): politica singleton con
// singletonKey la fattura Stripe (fatture) o il rimborso (note di credito), 5 tentativi con attesa crescente dichiarati
// sulla coda (src/server/jobs/queues.ts). La accodano billing.sync dopo il commit, invoicing.pollStatus per le righe
// queued rimaste senza lavoro e il pannello (ritenta, riemetti).

export const INVOICING_SDI_QUEUE = 'invoicing.sdi';

/**
 * I dati di un lavoro invoicing.sdi (refundId obbligatorio per le note di credito). Un tipo letterale, non
 * un'interfaccia: i dati di pg-boss arrivano come Record<string, unknown>, e così si possono convertire.
 */
export type InvoicingSdiJobData = {
  shopId: string;
  stripeInvoiceId: string;
  kind: 'invoice' | 'credit_note';
  refundId?: string;
  sdiInvoiceId?: string;
  reissue?: boolean;
};

/** La sola operazione di pg-boss che serve: accodare. */
export interface InvoicingJobSender {
  send(name: string, data: object, options: object): Promise<string | null>;
}

/** I dati del lavoro per una riga di sdi_invoices. */
export function sdiJobDataOf(row: {
  id: string;
  shopId: string;
  stripeInvoiceId: string;
  kind: 'invoice' | 'credit_note';
  refundId: string | null;
}): InvoicingSdiJobData {
  return row.kind === 'credit_note' && row.refundId !== null
    ? {
        shopId: row.shopId,
        stripeInvoiceId: row.stripeInvoiceId,
        kind: 'credit_note',
        refundId: row.refundId,
        sdiInvoiceId: row.id,
      }
    : { shopId: row.shopId, stripeInvoiceId: row.stripeInvoiceId, kind: 'invoice', sdiInvoiceId: row.id };
}

/** Accoda invoicing.sdi con la singletonKey del documento. */
export async function enqueueInvoicingSdi(boss: InvoicingJobSender, data: InvoicingSdiJobData): Promise<void> {
  const singletonKey = data.kind === 'credit_note' ? (data.refundId ?? data.stripeInvoiceId) : data.stripeInvoiceId;
  await boss.send(INVOICING_SDI_QUEUE, data, { singletonKey });
}

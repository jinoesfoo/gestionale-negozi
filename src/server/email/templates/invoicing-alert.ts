// Avvisi della fattura elettronica ad ADMIN_ALERT_EMAIL (05 BIL-016 e §Fattura elettronica; note del piano di BIL-T11,
// decisioni 5, 6 e 13): li accodano invoicing.sdi (rejected_only, row_missing), invoicing.pollStatus (sdi_rejected) e
// la segnalazione giornaliera di billing.events.retry (stale_daily). Solo id, numeri e stati dei documenti, mai importi
// né dati dei negozi (00 §4.2).
import { composeEmail, type Paragraph } from './compose';

export const INVOICING_ALERT_KINDS = ['sdi_rejected', 'rejected_only', 'row_missing', 'stale_daily'] as const;

export type InvoicingAlertKind = (typeof INVOICING_ALERT_KINDS)[number];

// Un tipo letterale, non un'interfaccia: i dati dei modelli devono valere come Record<string, unknown> (enqueue.ts).
export type InvoicingAlertData = {
  kind: InvoicingAlertKind;
  shopId?: string;
  sdiInvoiceId?: string;
  sdiInvoiceIds?: readonly string[];
  /** Le righe emesse senza i file salvati nell'archivio da più di un giorno (stale_daily; piano rivisto, R4). */
  filesMissingIds?: readonly string[];
  documentNumber?: string;
  stripeInvoiceId?: string;
  refundId?: string;
  reason?: string;
};

export interface InvoicingAlertInput {
  data: InvoicingAlertData;
  secrets?: undefined;
}

const MESSAGES: Record<InvoicingAlertKind, { subject: string; body: string; action: string }> = {
  sdi_rejected: {
    subject: 'Fattura elettronica: documento scartato',
    body:
      'Un documento della fattura elettronica è stato scartato dallo SDI, oppure non vi è mai arrivato dopo i ' +
      'tentativi dell’intermediario: per il fisco non è emesso.',
    action:
      'Correggi la causa (per esempio i dati fiscali del negozio) e usa «riemetti» nel pannello entro 5 giorni dallo ' +
      'scarto: così il documento tiene numero e data dell’originale (Circolare AdE 13/E/2018).',
  },
  rejected_only: {
    subject: 'Fattura elettronica: lavoro su un documento solo scartato',
    body:
      'Il lavoro di emissione ha trovato per il documento solo righe scartate e non l’ha emesso: un documento ' +
      'scartato si riemette solo a mano.',
    action: 'Correggi la causa dello scarto, poi usa «riemetti» nel pannello.',
  },
  row_missing: {
    subject: 'Fattura elettronica: riga del documento mancante',
    body:
      'Il lavoro di emissione non ha trovato nessuna riga per il documento: non dovrebbe succedere, perché la prima ' +
      'emissione la prepara la sincronizzazione con Stripe.',
    action: 'Controlla nel pannello e nel Dashboard di Stripe se la fattura elettronica del documento manca davvero.',
  },
  stale_daily: {
    subject: 'Fattura elettronica: documenti da controllare',
    body:
      'Ci sono documenti della fattura elettronica da controllare: in errore o scartati da più di un giorno, oppure ' +
      'emessi senza i file salvati nell’archivio.',
    action: 'Controllali nel pannello: «ritenta» per quelli in errore, «riemetti» per quelli scartati.',
  },
};

export function invoicingAlert({ data }: InvoicingAlertInput) {
  const message = MESSAGES[data.kind];
  const parts: Paragraph[] = [message.body];
  if (data.sdiInvoiceId !== undefined) {
    parts.push(
      data.documentNumber === undefined
        ? `Riga del documento: ${data.sdiInvoiceId}.`
        : `Riga del documento: ${data.sdiInvoiceId}, numero ${data.documentNumber}.`,
    );
  }
  if (data.reason !== undefined) parts.push(`Motivo indicato dal fornitore: ${data.reason}.`);
  if (data.shopId !== undefined) parts.push(`Negozio: ${data.shopId}.`);
  if (data.stripeInvoiceId !== undefined) parts.push(`Fattura Stripe: ${data.stripeInvoiceId}.`);
  if (data.refundId !== undefined) parts.push(`Rimborso Stripe: ${data.refundId}.`);
  if (data.sdiInvoiceIds !== undefined && data.sdiInvoiceIds.length > 0) {
    parts.push(`Righe: ${data.sdiInvoiceIds.join(', ')}.`);
  }
  if (data.filesMissingIds !== undefined && data.filesMissingIds.length > 0) {
    parts.push(
      `Documenti emessi da più di un giorno senza PDF e XML nell’archivio della piattaforma: ` +
        `${data.filesMissingIds.join(', ')}. Controlla che l’archivio dei file risponda e il registro del lavoro ` +
        `invoicing.pollStatus: il fornitore tiene i documenti solo per un tempo limitato.`,
    );
  }
  parts.push(message.action);
  return composeEmail(message.subject, parts);
}

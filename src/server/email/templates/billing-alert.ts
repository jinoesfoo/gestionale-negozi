// Avviso di fatturazione ad ADMIN_ALERT_EMAIL (05 BIL-018, §Lavoro `billing.sync` e §Lavori periodici; nota «Codice»
// del piano di BIL-T05): lo accodano billing.sync e billing.events.retry, dopo il commit. Un modello per tutti i tipi di
// avviso: dice che cosa è successo e che cosa controllare, con gli id di eventi, cliente, abbonamento e contestazione,
// e per una contestazione o un abbonamento il link nel Dashboard di Stripe. Mai importi né dati personali (00 §4.2):
// gli id di Stripe non lo sono, e il dettaglio si legge nel Dashboard. Da BIL-T11 (05 BIL-016; note del piano, decisioni
// 10, 12 e 13) anche gli avvisi della fattura elettronica che nascono in billing.sync, con gli id della fattura e del
// rimborso di Stripe e i loro collegamenti al Dashboard.
import { composeEmail, type Paragraph } from './compose';

/** I tipi di avviso di fatturazione. */
export const BILLING_ALERT_KINDS = [
  'dispute_opened',
  'dispute_unexpected_status',
  'dispute_late_win',
  'multiple_subscriptions',
  'event_expired',
  'customer_metadata_mismatch',
  'closed_shop_canceled',
  'closed_shop_cancel_failed',
  'events_exhausted',
  'invoice_not_issued',
  'document_rejected_only',
  'invoice_amount_mismatch',
  'refund_failed_after_credit_note',
  // Piano rivisto di BIL-T11, R14: un documento che non si compone (DocumentError) non ferma billing.sync.
  'document_not_composed',
] as const;

export type BillingAlertKind = (typeof BILLING_ALERT_KINDS)[number];

// Un tipo letterale, non un'interfaccia: i dati dei modelli devono valere come Record<string, unknown> (enqueue.ts).
export type BillingAlertData = {
  kind: BillingAlertKind;
  customerId?: string;
  subscriptionId?: string;
  disputeId?: string;
  disputeStatus?: string;
  eventIds?: readonly string[];
  /** BIL-T11: la fattura Stripe del documento. */
  invoiceId?: string;
  /** BIL-T11: il rimborso Stripe della nota di credito. */
  refundId?: string;
  /** BIL-T11, R14: il codice dell'errore di composizione del documento (lines_total_mismatch, bollo_split). */
  reason?: string;
};

export interface BillingAlertInput {
  data: BillingAlertData;
  secrets?: undefined;
}

const MESSAGES: Record<BillingAlertKind, { subject: string; body: string; action: string }> = {
  dispute_opened: {
    subject: 'Stripe: nuova contestazione di un pagamento',
    body: 'Un cliente ha contestato un pagamento: il negozio è passato in pagamento non riuscito, con la tolleranza.',
    action: 'Rispondi alla contestazione dal Dashboard di Stripe entro la scadenza indicata lì.',
  },
  dispute_unexpected_status: {
    subject: 'Stripe: contestazione in uno stato inatteso',
    body:
      'Una contestazione è in uno stato che la piattaforma non tratta (per esempio prevenzione o appello, che ' +
      'dovrebbero essere spenti nelle impostazioni delle contestazioni): lo stato del negozio non è cambiato.',
    action: 'Controlla la contestazione e le impostazioni delle contestazioni nel Dashboard di Stripe.',
  },
  dispute_late_win: {
    subject: 'Stripe: contestazione vinta dopo la chiusura',
    body: 'Una contestazione chiusa come persa risulta ora vinta: il pagamento conta come riuscito.',
    action: 'Controlla nel Dashboard di Stripe che i fondi siano tornati e che lo stato del negozio sia giusto.',
  },
  multiple_subscriptions: {
    subject: 'Stripe: un cliente ha più abbonamenti attivi',
    body:
      'Il cliente ha più di un abbonamento non terminato: gli eventi restano in attesa e lo stato del negozio non ' +
      'cambia finché ne resta uno solo.',
    action: 'Termina nel Dashboard di Stripe l’abbonamento in più: la sincronizzazione successiva riprende gli eventi.',
  },
  event_expired: {
    subject: 'Stripe: evento in attesa non più disponibile',
    body:
      'Un evento rimasto in attesa non si può più rileggere da Stripe (gli eventi restano disponibili 30 giorni) e ' +
      'non aveva gli id salvati: è stato chiuso senza effetti.',
    action: 'Controlla a mano nel Dashboard di Stripe che fatture e note di credito di quel cliente siano a posto.',
  },
  customer_metadata_mismatch: {
    subject: 'Stripe: cliente collegato a un altro negozio',
    body:
      'Il cliente Stripe di un negozio ha nei metadati (shop_id) un negozio diverso: la sincronizzazione non ha ' +
      'cambiato niente.',
    action: 'Controlla il cliente nel Dashboard di Stripe e il negozio a cui appartiene davvero.',
  },
  closed_shop_canceled: {
    subject: 'Stripe: abbonamento terminato per un negozio chiuso',
    body:
      'Un negozio chiuso aveva su Stripe un abbonamento ancora in corso (per esempio un Checkout completato dopo la ' +
      'chiusura): l’abbonamento è stato terminato su Stripe.',
    action: 'Controlla nel Dashboard di Stripe se serve un rimborso.',
  },
  // Dopo l'ultimo nuovo tentativo di terminarlo (05 passo 6; correzione 5 della revisione di BIL-T05).
  closed_shop_cancel_failed: {
    subject: 'Stripe: abbonamento di un negozio chiuso ancora in corso',
    body:
      'Un negozio chiuso ha su Stripe un abbonamento ancora in corso e la piattaforma non è riuscita a terminarlo, ' +
      'nemmeno con i nuovi tentativi dei 45 minuti successivi: senza un intervento Stripe lo rinnoverà.',
    action: 'Termina a mano l’abbonamento dal Dashboard di Stripe e controlla se serve un rimborso.',
  },
  events_exhausted: {
    subject: 'Stripe: eventi non elaborati dopo 10 tentativi',
    body: 'Alcuni eventi di Stripe non sono stati elaborati dopo 10 tentativi e non verranno più ripresi da soli.',
    action: 'Controlla l’errore degli eventi e lo stato dei clienti nel Dashboard di Stripe.',
  },
  invoice_not_issued: {
    subject: 'Fattura elettronica: nota di credito in attesa della fattura',
    body:
      'Stripe ha registrato un rimborso di una fattura per cui la fattura elettronica della piattaforma non è ancora ' +
      'emessa (in coda, in errore o scartata): la nota di credito si emette appena la fattura lo è, e l’evento resta ' +
      'in attesa senza consumare tentativi.',
    action:
      'Controlla nel pannello lo stato della fattura elettronica di quella fattura Stripe e, se serve, ritentala.',
  },
  document_rejected_only: {
    subject: 'Fattura elettronica: documento scartato non riemesso',
    body:
      'Stripe ha riletto un pagamento o un rimborso il cui documento elettronico ha solo righe scartate dallo SDI: ' +
      'la piattaforma non ne emette uno nuovo da sola.',
    action: 'Correggi la causa dello scarto (per esempio i dati fiscali del negozio), poi usa «riemetti» nel pannello.',
  },
  invoice_amount_mismatch: {
    subject: 'Fattura elettronica: importo pagato diverso dal totale',
    body:
      'Stripe ha incassato per una fattura un importo diverso dal suo totale (per esempio con il saldo del cliente ' +
      'applicato): la fattura elettronica riporta il totale della fattura Stripe.',
    action:
      'Senti il commercialista su come trattare il saldo del cliente, e controlla la fattura nel Dashboard di Stripe.',
  },
  refund_failed_after_credit_note: {
    subject: 'Fattura elettronica: rimborso fallito dopo la nota di credito',
    body:
      'Un rimborso per cui la nota di credito è già stata emessa risulta ora fallito o revocato su Stripe: il ' +
      'negozio non ha ricevuto i soldi, ma la nota di credito resta.',
    action:
      'Controlla il rimborso nel Dashboard di Stripe e decidi con il commercialista se emettere una fattura di storno.',
  },
  document_not_composed: {
    subject: 'Fattura elettronica: documento non composto',
    body:
      'Un pagamento o un rimborso registrato su Stripe non ha prodotto il suo documento della fattura elettronica: le ' +
      'righe della fattura Stripe non si possono comporre in un documento valido. Il pagamento è stato registrato lo ' +
      'stesso.',
    action:
      'Controlla la fattura nel Dashboard di Stripe ed emetti il documento a mano presso il fornitore SDI, con un ' +
      'numero preso dal contatore (infra/README.md, «Dashboard Stripe», BIL-T11, punto 5); chiedi una correzione del ' +
      'codice se il motivo non è un caso isolato.',
  },
};

export function billingAlert({ data }: BillingAlertInput) {
  const message = MESSAGES[data.kind];
  const parts: Paragraph[] = [message.body];
  if (data.customerId !== undefined) parts.push(`Cliente Stripe: ${data.customerId}.`);
  if (data.subscriptionId !== undefined) {
    parts.push(`Abbonamento Stripe: ${data.subscriptionId}.`);
    parts.push({
      text: 'L’abbonamento nel Dashboard di Stripe:',
      url: `https://dashboard.stripe.com/subscriptions/${encodeURIComponent(data.subscriptionId)}`,
    });
  }
  if (data.disputeId !== undefined) {
    parts.push(
      data.disputeStatus === undefined
        ? `Contestazione: ${data.disputeId}.`
        : `Contestazione: ${data.disputeId}, stato ${data.disputeStatus}.`,
    );
    parts.push({
      text: 'La contestazione nel Dashboard di Stripe:',
      url: `https://dashboard.stripe.com/disputes/${encodeURIComponent(data.disputeId)}`,
    });
  }
  if (data.invoiceId !== undefined) {
    parts.push(`Fattura Stripe: ${data.invoiceId}.`);
    parts.push({
      text: 'La fattura nel Dashboard di Stripe:',
      url: `https://dashboard.stripe.com/invoices/${encodeURIComponent(data.invoiceId)}`,
    });
  }
  if (data.refundId !== undefined) {
    parts.push(`Rimborso Stripe: ${data.refundId}.`);
    parts.push({
      text: 'Il rimborso nel Dashboard di Stripe:',
      url: `https://dashboard.stripe.com/refunds/${encodeURIComponent(data.refundId)}`,
    });
  }
  if (data.reason !== undefined) parts.push(`Motivo: ${data.reason}.`);
  if (data.eventIds !== undefined && data.eventIds.length > 0) {
    parts.push(`Eventi: ${data.eventIds.join(', ')}.`);
  }
  parts.push(message.action);
  return composeEmail(message.subject, parts);
}

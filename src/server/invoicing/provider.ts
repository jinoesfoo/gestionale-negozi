// L'interfaccia del fornitore SDI della fattura elettronica (05 §Fattura elettronica, BIL-016; 00 §1; note del piano di
// BIL-T11, decisioni 1, 4, 5 e 8, e correzione di dettaglio 2 della fase test). Due implementazioni: il fornitore finto
// (providers/fake.ts, sviluppo e CI) e l'adattatore di Openapi (providers/openapi.ts); provider-env.ts sceglie fra i due
// con SDI_PROVIDER. La chiave di idempotenza è sempre l'id della riga di sdi_invoices; nessun fornitore ha chiavi di
// idempotenza, quindi findByIdempotencyKey cerca per numero e data del documento e conferma l'id della riga scritto nel
// documento. Gli errori portano un codice senza valori, mai il messaggio o il corpo della risposta del fornitore
// (00 §4.2).

/** Gli stati di un documento presso il fornitore che la piattaforma distingue. */
export type ProviderStatus = 'sent' | 'accepted' | 'rejected';

/** Una riga del documento: descrizione e importo in centesimi, anche negativo (ripartizioni), bollo compreso. */
export interface DocumentLine {
  description: string;
  amountCents: number;
}

/** La piattaforma come cedente (invoicing.issuer di src/config/platform.ts, decisione 8). */
export interface InvoicingIssuer {
  /** La denominazione; nulla per una persona fisica, che ha nome e cognome. */
  companyName: string | null;
  firstName: string | null;
  lastName: string | null;
  vatNumber: string;
  taxCode: string;
  street: string;
  zip: string;
  city: string;
  province: string;
  regime: 'RF19';
}

/** Il negozio come cessionario, dai dati fiscali di shops (BIL-017). */
export interface DocumentCustomer {
  legalName: string;
  vatNumber: string | null;
  taxCode: string | null;
  sdiCode: string | null;
  pec: string | null;
  street: string;
  zip: string;
  city: string;
  province: string;
}

/** Il documento da emettere, come lo costruisce invoicing.sdi dalla riga di sdi_invoices e dai dati del negozio. */
export interface DocumentInput {
  kind: 'invoice' | 'credit_note';
  /** L'id della riga di sdi_invoices: è anche la chiave di idempotenza, scritta nel documento (ID-RIGA). */
  rowId: string;
  documentNumber: string;
  /** AAAA-MM-GG. */
  documentDate: string;
  customer: DocumentCustomer;
  lines: readonly DocumentLine[];
  bolloCents: number;
  /** La dicitura del regime fiscale (platform_config invoicing.regime). */
  regime: string;
  stripeInvoiceNumber: string | null;
  /** Per una nota di credito, la fattura collegata. */
  linkedInvoice: { documentNumber: string; documentDate: string } | null;
}

/** Il documento scaricato dal fornitore, così come lo conserva. */
export interface DownloadedDocument {
  contentType: string;
  filename: string;
  body: Uint8Array;
}

export interface InvoicingProvider {
  issueInvoice(input: DocumentInput, idempotencyKey: string): Promise<{ providerId: string }>;
  issueCreditNote(input: DocumentInput, idempotencyKey: string): Promise<{ providerId: string }>;
  findByIdempotencyKey(
    idempotencyKey: string,
    document: { documentNumber: string; documentDate: string },
  ): Promise<{ providerId: string } | null>;
  getStatus(providerId: string): Promise<{ status: ProviderStatus; reason: string | null }>;
  /**
   * Il documento nel formato chiesto: il PDF di cortesia (predefinito) o l'XML FatturaPA, per il salvataggio
   * nell'archivio e per la pagina /fatture (piano rivisto di BIL-T11, R4).
   */
  downloadDocument(providerId: string, format?: 'pdf' | 'xml'): Promise<DownloadedDocument>;
}

/**
 * Un errore del fornitore, con un codice senza valori: http_<stato>, network, not_configured, issuer_placeholder,
 * unknown_state, bad_response, timeout, not_found. Il messaggio dice che cosa fare, senza i dati della risposta.
 */
export class InvoicingProviderError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'InvoicingProviderError';
    this.code = code;
  }
}

/** Il fornitore non ha (più) il documento chiesto. */
export class DocumentNotFoundError extends InvoicingProviderError {
  constructor(message = 'Il fornitore SDI non ha il documento chiesto.') {
    super('not_found', message);
    this.name = 'DocumentNotFoundError';
  }
}

/** Il codice di un errore da salvare in sdi_invoices.error o da scrivere nel log: mai il messaggio. */
export function providerErrorCode(error: unknown): string {
  if (error instanceof InvoicingProviderError) return error.code;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : 'unknown';
}

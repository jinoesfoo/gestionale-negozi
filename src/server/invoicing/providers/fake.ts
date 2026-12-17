// Il fornitore SDI finto (05 §Fattura elettronica; note del piano di BIL-T11, decisioni 4 e 5), in sviluppo, in CI e
// nei test dei lavori: tiene in memoria i documenti per chiave di idempotenza (un'emissione con una chiave già usata
// restituisce lo stesso documento), risponde sent alla prima interrogazione e accepted alla seconda, può simulare uno
// scarto (rejectNext, setStatus) e un errore (failNext). downloadDocument non ha stato, perché la usa anche l'app, che
// non ha la memoria del worker: un PDF fittizio con l'id del documento o, con il formato xml (piano rivisto di BIL-T11,
// R4), un XML fittizio; un id che comincia con «fake-missing» non c'è più, uno con «fake-error» dà un errore del
// fornitore (per le prove della route di download e del salvataggio).
import { randomInt } from 'node:crypto';
import {
  type DocumentInput,
  DocumentNotFoundError,
  type DownloadedDocument,
  type InvoicingProvider,
  InvoicingProviderError,
  type ProviderStatus,
} from '../provider';

interface IssuedDocument {
  providerId: string;
  idempotencyKey: string;
  kind: DocumentInput['kind'];
  input: DocumentInput;
}

interface StoredStatus {
  queries: number;
  rejectOnSecond: boolean;
  fixed: { status: ProviderStatus; reason: string | null } | null;
}

export interface FakeInvoicingProvider extends InvoicingProvider {
  /** I documenti emessi, in ordine (una sola volta per chiave). */
  readonly issued: readonly IssuedDocument[];
  /** La prossima emissione fallisce con InvoicingProviderError del codice dato (predefinito http_500). */
  failNext(code?: string): void;
  /** Il prossimo documento emesso, alla seconda interrogazione, è rejected. */
  rejectNext(): void;
  /** Fissa la risposta di getStatus per il documento. */
  setStatus(providerId: string, status: ProviderStatus, reason?: string | null): void;
}

/** Un PDF minimo, leggibile, che contiene il testo dato. */
function fakePdf(content: string): Uint8Array {
  const stream = `BT /F1 12 Tf 72 720 Td (${content}) Tj ET`;
  const pdf = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj',
    `4 0 obj << /Length ${stream.length} >> stream`,
    stream,
    'endstream endobj',
    'trailer << /Root 1 0 R >>',
    '%%EOF',
  ].join('\n');
  return new TextEncoder().encode(pdf);
}

/** Un XML minimo che contiene il testo dato (il FatturaPA fittizio del fornitore finto). */
function fakeXml(content: string): Uint8Array {
  return new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>\n<FatturaFinta>${content}</FatturaFinta>\n`);
}

export function createFakeInvoicingProvider(): FakeInvoicingProvider {
  // Gli id partono da una base casuale (da un miliardo in su): due fornitori finti, anche in file di test che girano
  // insieme sullo stesso database, non danno lo stesso id a documenti diversi (punto 1 della seconda revisione di
  // BIL-T11). Restano nella forma fake-<cifre>.
  const idBase = randomInt(1_000_000_000, 1_000_000_000_000);
  const issued: IssuedDocument[] = [];
  const byKey = new Map<string, IssuedDocument>();
  const statuses = new Map<string, StoredStatus>();
  let failure: string | null = null;
  let rejectNextDocument = false;

  const issue = async (kind: DocumentInput['kind'], input: DocumentInput, idempotencyKey: string) => {
    const existing = byKey.get(idempotencyKey);
    if (existing !== undefined) return { providerId: existing.providerId };
    if (failure !== null) {
      const code = failure;
      failure = null;
      throw new InvoicingProviderError(code, 'Errore simulato dal fornitore SDI finto.');
    }
    const providerId = `fake-${idBase + issued.length + 1}`;
    const document = { providerId, idempotencyKey, kind, input };
    issued.push(document);
    byKey.set(idempotencyKey, document);
    statuses.set(providerId, { queries: 0, rejectOnSecond: rejectNextDocument, fixed: null });
    rejectNextDocument = false;
    return { providerId };
  };

  return {
    issued,
    failNext(code = 'http_500') {
      failure = code;
    },
    rejectNext() {
      rejectNextDocument = true;
    },
    setStatus(providerId, status, reason = null) {
      const stored = statuses.get(providerId) ?? { queries: 0, rejectOnSecond: false, fixed: null };
      statuses.set(providerId, { ...stored, fixed: { status, reason } });
    },
    issueInvoice: (input, key) => issue('invoice', input, key),
    issueCreditNote: (input, key) => issue('credit_note', input, key),
    async findByIdempotencyKey(idempotencyKey) {
      const document = byKey.get(idempotencyKey);
      return document === undefined ? null : { providerId: document.providerId };
    },
    async getStatus(providerId) {
      const stored = statuses.get(providerId);
      if (stored === undefined) throw new DocumentNotFoundError();
      if (stored.fixed !== null) return stored.fixed;
      stored.queries += 1;
      if (stored.queries < 2) return { status: 'sent', reason: null };
      return stored.rejectOnSecond ? { status: 'rejected', reason: 'rejected' } : { status: 'accepted', reason: null };
    },
    async downloadDocument(providerId, format = 'pdf'): Promise<DownloadedDocument> {
      if (providerId.startsWith('fake-missing')) throw new DocumentNotFoundError();
      if (providerId.startsWith('fake-error')) {
        throw new InvoicingProviderError('http_500', 'Errore simulato dal fornitore SDI finto.');
      }
      if (format === 'xml') {
        return { contentType: 'application/xml', filename: `${providerId}.xml`, body: fakeXml(providerId) };
      }
      return { contentType: 'application/pdf', filename: `${providerId}.pdf`, body: fakePdf(providerId) };
    },
  };
}

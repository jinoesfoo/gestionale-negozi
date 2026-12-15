// L'adattatore di Openapi, API «SDI» (05 §Fattura elettronica; note del piano di BIL-T11, decisioni 1, 4, 5, 8, 9 e 15;
// OAS 1.2.1, ricontrollata il 15/12/2026), con il fetch di Node e senza SDK. Ogni richiesta porta il token Bearer
// (SDI_API_KEY) e va all'indirizzo base (SDI_API_URL). Il corpo di POST /invoices è il FatturaPA (buildFatturaPA);
// Openapi non numera e non ha chiavi di idempotenza: il documento già emesso si ritrova per numero e anno, con l'id
// della riga scritto nel documento. Gli errori sono InvoicingProviderError con un codice senza valori: né il messaggio
// né il corpo della risposta del fornitore finiscono nell'errore o nel log (00 §4.2).
import { buildFatturaPA } from '../fatturapa';
import {
  type DocumentInput,
  DocumentNotFoundError,
  type DownloadedDocument,
  type InvoicingIssuer,
  type InvoicingProvider,
  InvoicingProviderError,
  type ProviderStatus,
} from '../provider';

export interface OpenapiProviderOptions {
  apiUrl: string;
  apiKey: string;
  issuer: InvoicingIssuer;
  fetch?: typeof fetch;
}

/** I marking che Openapi (e A-Cube, che trasmette) restituiscono, e il loro stato per la piattaforma (decisione 5). */
const MARKINGS: Readonly<Record<string, { status: ProviderStatus; reason: string | null }>> = {
  waiting: { status: 'sent', reason: null },
  quarantena: { status: 'sent', reason: null },
  sent: { status: 'sent', reason: null },
  delivered: { status: 'accepted', reason: null },
  'not-delivered': { status: 'accepted', reason: null },
  rejected: { status: 'rejected', reason: 'rejected' },
  'invoice-error': { status: 'rejected', reason: 'invoice-error' },
  'delivered-pa': { status: 'accepted', reason: null },
  'accepted-pa': { status: 'accepted', reason: null },
  'deadline-terms': { status: 'accepted', reason: null },
  'rejected-pa': { status: 'rejected', reason: 'rejected-pa' },
};

/** Lo stato di un marking; uno sconosciuto è un errore, non uno stato tradotto in silenzio. */
export function statusFromMarking(marking: string): { status: ProviderStatus; reason: string | null } {
  const known = MARKINGS[marking];
  if (known === undefined) {
    throw new InvoicingProviderError('unknown_marking', `Stato del documento sconosciuto presso Openapi: ${marking}.`);
  }
  return known;
}

/** I marking dei documenti scartati o mai arrivati allo SDI: non contano come documento emesso. */
const DISCARDED: ReadonlySet<string> = new Set(['rejected', 'invoice-error', 'rejected-pa']);

const hasPlaceholder = (issuer: InvoicingIssuer) =>
  Object.values(issuer).some((value) => typeof value === 'string' && value.includes('CAMBIA'));

export function createOpenapiProvider(options: OpenapiProviderOptions): InvoicingProvider {
  const base = options.apiUrl.replace(/\/+$/, '');
  const fetchFn = options.fetch ?? fetch;

  async function request(
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ) {
    let response: Response;
    try {
      response = await fetchFn(`${base}${path}`, {
        method: init.method ?? 'GET',
        headers: { Authorization: `Bearer ${options.apiKey}`, ...init.headers },
        ...(init.body === undefined ? {} : { body: init.body }),
      });
    } catch {
      throw new InvoicingProviderError('network', 'Openapi non raggiungibile: si riprova più tardi.');
    }
    if (response.status === 404) throw new DocumentNotFoundError('Openapi non ha il documento chiesto.');
    if (!response.ok) {
      const message =
        response.status === 402
          ? 'Openapi: credito del wallet esaurito, ricaricare il credito e riattivare la configurazione.'
          : `Openapi ha rifiutato la richiesta (HTTP ${response.status}).`;
      throw new InvoicingProviderError(`http_${response.status}`, message);
    }
    return response;
  }

  async function json(path: string): Promise<Record<string, unknown>> {
    const response = await request(path, { headers: { Accept: 'application/json' } });
    try {
      return (await response.json()) as Record<string, unknown>;
    } catch {
      throw new InvoicingProviderError('bad_response', 'Openapi ha risposto con un contenuto non leggibile.');
    }
  }

  async function issue(input: DocumentInput): Promise<{ providerId: string }> {
    if (hasPlaceholder(options.issuer)) {
      throw new InvoicingProviderError(
        'issuer_placeholder',
        'I dati della piattaforma come emittente (invoicing.issuer di src/config/platform.ts) hanno ancora CAMBIA.',
      );
    }
    const response = await request('/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/xml', Accept: 'application/json' },
      body: buildFatturaPA(input, options.issuer),
    });
    const body = (await response.json().catch(() => null)) as { data?: { uuid?: unknown } } | null;
    const uuid = body?.data?.uuid;
    if (typeof uuid !== 'string' || uuid === '') {
      throw new InvoicingProviderError('bad_response', 'Openapi non ha restituito l’id del documento.');
    }
    return { providerId: uuid };
  }

  async function documentOf(providerId: string): Promise<Record<string, unknown>> {
    const body = await json(`/invoices/${encodeURIComponent(providerId)}`);
    const data = body.data;
    if (data === null || typeof data !== 'object') {
      throw new InvoicingProviderError('bad_response', 'Openapi non ha restituito il documento.');
    }
    return data as Record<string, unknown>;
  }

  return {
    issueInvoice: (input) => issue(input),
    issueCreditNote: (input) => issue(input),

    async findByIdempotencyKey(idempotencyKey, document) {
      const year = document.documentDate.slice(0, 4);
      for (let page = 1; page <= 100; page += 1) {
        const query = new URLSearchParams({
          invoiceNumber: document.documentNumber,
          type: '0',
          'invoiceDate[after]': `${year}-01-01`,
          'invoiceDate[before]': `${year}-12-31`,
          page: String(page),
        });
        const body = await json(`/invoices?${query.toString()}`);
        const items = Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : [];
        for (const item of items) {
          const marking = typeof item.marking === 'string' ? item.marking : '';
          const payload = typeof item.payload === 'string' ? item.payload : JSON.stringify(item.payload ?? '');
          if (!DISCARDED.has(marking) && payload.includes(idempotencyKey) && typeof item.uuid === 'string') {
            return { providerId: item.uuid };
          }
        }
        if (body.hasMore !== true) return null;
      }
      return null;
    },

    async getStatus(providerId) {
      const document = await documentOf(providerId);
      return statusFromMarking(typeof document.marking === 'string' ? document.marking : '');
    },

    async downloadDocument(providerId): Promise<DownloadedDocument> {
      const document = await documentOf(providerId);
      const sdiName = typeof document.sdi_file_name === 'string' ? document.sdi_file_name : providerId;
      const response = await request(`/invoices_download/${encodeURIComponent(providerId)}`, {
        headers: { Accept: 'application/pdf' },
      });
      return {
        contentType: 'application/pdf',
        filename: `${sdiName.replace(/\.[^.]*$/, '')}.pdf`,
        body: new Uint8Array(await response.arrayBuffer()),
      };
    },
  };
}

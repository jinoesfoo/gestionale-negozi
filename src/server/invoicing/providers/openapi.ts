// L'adattatore di Openapi, API «Invoice» (05 §Fattura elettronica; piano rivisto di BIL-T11, decisioni R1, R2, R3 e R4;
// OAS «Invoice» 1.9.1, letta il 16/12/2026), con il fetch di Node e senza SDK. Ogni richiesta porta il token Bearer
// (SDI_API_KEY) e va all'indirizzo base (SDI_API_URL: https://invoice.openapi.com, sandbox
// https://test.invoice.openapi.com). Il corpo di POST /IT-invoices è il FatturaPA (buildFatturaPA), di cui Openapi
// riscrive da sé DatiTrasmissione. Invoice non numera, non controlla i numeri doppi e non ha chiavi di idempotenza: il
// documento già emesso si ritrova per partita IVA dell'emittente, numero e data, con l'id della riga scritto nel
// documento (ID-RIGA). Le letture in PDF o XML mandano sia Accept sia Content-Type, perché la OAS nomina Content-Type
// ([VERIFICA nel sandbox], passo 6 della prova manuale). Gli errori sono InvoicingProviderError con un codice senza
// valori: né il messaggio né il corpo della risposta del fornitore finiscono nell'errore o nel log (00 §4.2).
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
  /** Il tempo massimo di ogni chiamata, in millisecondi (predefinito 30 secondi; piano rivisto di BIL-T11, R16). */
  timeoutMs?: number;
}

/** Il tempo massimo predefinito di una chiamata a Openapi, come il client Stripe. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** I dettagli SDI di un documento letto, come li dà Invoice (details). */
export interface InvoiceDetails {
  sdi_status?: unknown;
  sdi_message?: unknown;
}

/** Un valore di stato che si può scrivere in un messaggio: lettere maiuscole e trattini bassi, corto. */
const PRINTABLE_STATE = /^[A-Z_]{1,24}$/;

/**
 * Lo stato di un documento letto da Invoice (state, con i dettagli SDI): NEW e SENT → sent; DONE (consegnato, o messo nel
 * cassetto fiscale, o accettato dalla PA) → accepted; ERROR (scarto dello SDI o rifiuto della PA) → rejected, con il
 * motivo details.sdi_status in minuscolo e, se details.sdi_message ha un codice SDI di cinque cifre, quel codice (mai il
 * testo). Uno stato sconosciuto, o RECEIVED (fatture ricevute), è un errore, non uno stato tradotto in silenzio.
 */
export function statusFromState(
  state: string,
  details: InvoiceDetails | undefined,
): { status: ProviderStatus; reason: string | null } {
  if (state === 'NEW' || state === 'SENT') return { status: 'sent', reason: null };
  if (state === 'DONE') return { status: 'accepted', reason: null };
  if (state === 'ERROR') {
    const sdiStatus = typeof details?.sdi_status === 'string' ? details.sdi_status.toLowerCase() : '';
    const base = /^[a-z_]{1,24}$/.test(sdiStatus) ? sdiStatus : 'error';
    const code = typeof details?.sdi_message === 'string' ? /\b(\d{5})\b/.exec(details.sdi_message)?.[1] : undefined;
    return { status: 'rejected', reason: code === undefined ? base : `${base}:${code}` };
  }
  const shown = PRINTABLE_STATE.test(state) ? state : 'non leggibile';
  throw new InvoicingProviderError('unknown_state', `Stato del documento sconosciuto presso Openapi: ${shown}.`);
}

const hasPlaceholder = (issuer: InvoicingIssuer) =>
  Object.values(issuer).some((value) => typeof value === 'string' && value.includes('CAMBIA'));

/** L'indirizzo del sandbox di Invoice: l'unico dove valgono i dati provvisori dell'emittente. */
const SANDBOX_URL = 'https://test.invoice.openapi.com';

/** Partita IVA o codice fiscale provvisori (soli zeri), finché la piattaforma non ha la partita IVA. */
const isProvisional = (issuer: InvoicingIssuer) => /^0+$/.test(issuer.vatNumber) || /^0+$/.test(issuer.taxCode);

/** I documenti di una pagina dell'elenco (limit massimo della OAS). */
const PAGE_SIZE = 100;
/** Al più tante pagine per una ricerca: un numero e una data hanno pochi documenti. */
const MAX_PAGES = 50;

const MIME = { pdf: 'application/pdf', xml: 'application/xml' } as const;

/** Il messaggio di un rifiuto, senza nulla della risposta. */
function refusalMessage(status: number): string {
  if (status === 402) return 'Openapi: credito esaurito, ricaricare il credito del portafoglio nella console.';
  if (status === 403) {
    return (
      'Openapi ha rifiutato la richiesta (HTTP 403): controllare la configurazione dell’azienda presso Openapi ' +
      '(fiscal_id uguale alla partita IVA dell’emittente, customer_invoice attivo) e i permessi del token.'
    );
  }
  return `Openapi ha rifiutato la richiesta (HTTP ${status}).`;
}

export function createOpenapiProvider(options: OpenapiProviderOptions): InvoicingProvider {
  const base = options.apiUrl.replace(/\/+$/, '');
  const fetchFn = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function request(
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ): Promise<Response> {
    let response: Response;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      response = await fetchFn(`${base}${path}`, {
        method: init.method ?? 'GET',
        headers: { Authorization: `Bearer ${options.apiKey}`, ...init.headers },
        ...(init.body === undefined ? {} : { body: init.body }),
        signal,
      });
    } catch {
      if (signal.aborted) {
        throw new InvoicingProviderError(
          'timeout',
          'Openapi non ha risposto entro il tempo massimo: si riprova più tardi.',
        );
      }
      throw new InvoicingProviderError('network', 'Openapi non raggiungibile: si riprova più tardi.');
    }
    if (response.status === 404) throw new DocumentNotFoundError('Openapi non ha il documento chiesto.');
    if (!response.ok) throw new InvoicingProviderError(`http_${response.status}`, refusalMessage(response.status));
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

  /** Il documento in PDF o XML (GET /IT-invoices/<id> con Accept e Content-Type). */
  async function download(providerId: string, format: 'pdf' | 'xml'): Promise<DownloadedDocument> {
    const mime = MIME[format];
    const response = await request(`/IT-invoices/${encodeURIComponent(providerId)}`, {
      headers: { Accept: mime, 'Content-Type': mime },
    });
    return {
      contentType: mime,
      filename: `${providerId}.${format}`,
      body: new Uint8Array(await response.arrayBuffer()),
    };
  }

  async function issue(input: DocumentInput): Promise<{ providerId: string }> {
    if (hasPlaceholder(options.issuer)) {
      throw new InvoicingProviderError(
        'issuer_placeholder',
        'I dati della piattaforma come emittente (invoicing.issuer di src/config/platform.ts) hanno ancora CAMBIA.',
      );
    }
    if (isProvisional(options.issuer) && base !== SANDBOX_URL) {
      throw new InvoicingProviderError(
        'issuer_placeholder',
        'Partita IVA o codice fiscale dell’emittente (invoicing.issuer di src/config/platform.ts) sono ancora ' +
          'provvisori: valgono solo nel sandbox di Openapi.',
      );
    }
    const response = await request('/IT-invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/xml', Accept: 'application/json' },
      body: buildFatturaPA(input, options.issuer),
    });
    const body = (await response.json().catch(() => null)) as { data?: { id?: unknown } } | null;
    const id = body?.data?.id;
    if (typeof id !== 'string' || id === '') {
      throw new InvoicingProviderError('bad_response', 'Openapi non ha restituito l’id del documento.');
    }
    return { providerId: id };
  }

  return {
    issueInvoice: (input) => issue(input),
    issueCreditNote: (input) => issue(input),

    async findByIdempotencyKey(idempotencyKey, document) {
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const query = new URLSearchParams({
          fiscal_id: options.issuer.vatNumber,
          document_number: document.documentNumber,
          issue_date: document.documentDate,
          direction: 'outgoing',
          limit: String(PAGE_SIZE),
          skip: String(page * PAGE_SIZE),
        });
        const body = await json(`/IT-invoices?${query.toString()}`);
        const items = Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : [];
        for (const item of items) {
          if (item.state === 'ERROR' || typeof item.id !== 'string' || item.id === '') continue;
          const xml = await download(item.id, 'xml');
          if (new TextDecoder().decode(xml.body).includes(idempotencyKey)) return { providerId: item.id };
        }
        if (items.length < PAGE_SIZE) return null;
      }
      return null;
    },

    async getStatus(providerId) {
      const body = await json(`/IT-invoices/${encodeURIComponent(providerId)}`);
      const data = body.data;
      if (data === null || typeof data !== 'object') {
        throw new InvoicingProviderError('bad_response', 'Openapi non ha restituito il documento.');
      }
      const document = data as { state?: unknown; details?: unknown };
      const details =
        document.details !== null && typeof document.details === 'object'
          ? (document.details as InvoiceDetails)
          : undefined;
      return statusFromState(typeof document.state === 'string' ? document.state : '', details);
    },

    downloadDocument: (providerId, format = 'pdf') => download(providerId, format),
  };
}

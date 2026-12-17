import { describe, expect, it } from 'vitest';
import {
  DocumentNotFoundError,
  type DocumentInput,
  type InvoicingIssuer,
  InvoicingProviderError,
} from '@/server/invoicing/provider';
import { createOpenapiProvider, statusFromState } from '@/server/invoicing/providers/openapi';

// L'adattatore di Openapi, API «Invoice» (05 §Fattura elettronica; piano rivisto di BIL-T11, decisioni R1, R2, R3 e
// R4; OAS «Invoice» 1.9.1, letta il 16/12/2026), src/server/invoicing/providers/openapi.ts, con il fetch di Node e
// senza SDK. Qui il fetch è finto e registra le richieste. Ogni richiesta porta `Authorization: Bearer <SDI_API_KEY>` e
// va all'indirizzo base dato (SDI_API_URL, con o senza «/» finale). Gli errori sono InvoicingProviderError con un codice
// senza valori: http_<stato> (402 credito, 403 configurazione dell'azienda mancante), network per un errore di rete,
// issuer_placeholder se i dati dell'emittente hanno ancora CAMBIA, o sono provvisori (partita IVA o codice fiscale di
// soli zeri) fuori dal sandbox `https://test.invoice.openapi.com` (nessuna richiesta), unknown_state per uno stato che
// l'adattatore non conosce. Né il messaggio né il corpo della risposta del fornitore finiscono nell'errore (00 §4.2).
// - issueInvoice / issueCreditNote: POST <base>/IT-invoices, Content-Type application/xml, corpo il FatturaPA
//   (buildFatturaPA con l'emittente dato), risposta { data: { id } } → { providerId: id }.
// - findByIdempotencyKey(chiave, { documentNumber, documentDate }): GET <base>/IT-invoices con fiscal_id (partita IVA
//   dell'emittente), document_number, issue_date, direction=outgoing, limit=100 e skip, a pagine finché una pagina ne
//   ha 100; esclusi i documenti in stato ERROR, per ciascuno scarica l'XML (GET <base>/IT-invoices/<id> con Accept e
//   Content-Type application/xml, come dice la OAS) e restituisce il primo che contiene la chiave (l'id della riga,
//   scritto in AltriDatiGestionali, ID-RIGA); nessuno → null.
// - getStatus: GET <base>/IT-invoices/<id> in JSON, state e details → statusFromState.
// - downloadDocument(id, formato): GET <base>/IT-invoices/<id> con Accept e Content-Type application/pdf (predefinito) o
//   application/xml; filename <id>.pdf o <id>.xml; 404 → DocumentNotFoundError.

const ISSUER: InvoicingIssuer = {
  companyName: 'Piattaforma Prova S.r.l.',
  firstName: null,
  lastName: null,
  vatNumber: '01234567890',
  taxCode: '01234567890',
  street: 'Via Garibaldi 3',
  zip: '10122',
  city: 'Torino',
  province: 'TO',
  regime: 'RF19',
};

const PROVISIONAL: InvoicingIssuer = { ...ISSUER, vatNumber: '00000000000', taxCode: '00000000000' };

const ROW_ID = '019b2c3d-4e5f-7a8b-9c0d-1e2f3a4b5c6d';
const SANDBOX = 'https://test.invoice.openapi.com';
const PRODUCTION = 'https://invoice.openapi.com';
const TOKEN = 'VALORE-PROVA-TOKEN-OPENAPI';

const INPUT: DocumentInput = {
  kind: 'invoice',
  rowId: ROW_ID,
  documentNumber: '12',
  documentDate: '2026-12-15',
  customer: {
    legalName: 'Bottega Rossi S.n.c.',
    vatNumber: '09876543210',
    taxCode: null,
    sdiCode: 'ABC1234',
    pec: null,
    street: 'Corso Italia 10',
    zip: '20122',
    city: 'Milano',
    province: 'MI',
  },
  lines: [{ description: 'Piano Bottega', amountCents: 4900 }],
  bolloCents: 0,
  regime: 'Regime forfettario',
  stripeInvoiceNumber: 'ABCD-0007',
  linkedInvoice: null,
};

interface Call {
  method: string;
  url: URL;
  headers: Headers;
  body: string | null;
}

type Responder = (call: Call) => Response | Promise<Response>;

/** Un fetch finto: registra ogni richiesta e risponde con responder. */
function fakeFetch(responder: Responder) {
  const calls: Call[] = [];
  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const call: Call = {
      method: request.method,
      url: new URL(request.url),
      headers: request.headers,
      body: request.method === 'GET' ? null : await request.text(),
    };
    calls.push(call);
    return responder(call);
  };
  return { calls, fetch: fetchFn as typeof fetch };
}

const json = (status: number, value: unknown) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

const xml = (text: string) => new Response(text, { status: 200, headers: { 'content-type': 'application/xml' } });

const provider = (responder: Responder, options: { apiUrl?: string; issuer?: InvoicingIssuer } = {}) => {
  const fake = fakeFetch(responder);
  return {
    calls: fake.calls,
    openapi: createOpenapiProvider({
      apiUrl: options.apiUrl ?? SANDBOX,
      apiKey: TOKEN,
      issuer: options.issuer ?? ISSUER,
      fetch: fake.fetch,
    }),
  };
};

const created = (id: string) => json(200, { success: true, message: '', error: null, data: { id, state: 'NEW' } });

describe('adattatore Openapi Invoice: emissione (BIL-016, R1)', () => {
  it('BIL-016: issueInvoice invia il FatturaPA TD01 con POST /IT-invoices, Bearer e application/xml, e restituisce l’id come providerId', async () => {
    const { calls, openapi } = provider(() => created('inv-1'));
    expect(await openapi.issueInvoice(INPUT, ROW_ID)).toEqual({ providerId: 'inv-1' });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.method).toBe('POST');
    expect(call?.url.href).toBe(`${SANDBOX}/IT-invoices`);
    expect(call?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(call?.headers.get('content-type')).toMatch(/^application\/xml/);
    expect(call?.body).toContain('<TipoDocumento>TD01</TipoDocumento>');
    expect(call?.body).toContain(`<RiferimentoTesto>${ROW_ID}</RiferimentoTesto>`);
    expect(call?.body).toContain('<Denominazione>Piattaforma Prova S.r.l.</Denominazione>');
  });

  it('BIL-016: issueCreditNote invia il TD04 allo stesso indirizzo; un indirizzo base con «/» finale non raddoppia la barra', async () => {
    const { calls, openapi } = provider(() => created('inv-2'), { apiUrl: `${SANDBOX}/` });
    const note: DocumentInput = {
      ...INPUT,
      kind: 'credit_note',
      linkedInvoice: { documentNumber: '11', documentDate: '2026-12-01' },
    };
    expect(await openapi.issueCreditNote(note, ROW_ID)).toEqual({ providerId: 'inv-2' });
    expect(calls[0]?.url.href).toBe(`${SANDBOX}/IT-invoices`);
    expect(calls[0]?.body).toContain('<TipoDocumento>TD04</TipoDocumento>');
  });

  it('BIL-016: una risposta 200 senza data.id è un errore del fornitore (bad_response), non un documento emesso', async () => {
    const { openapi } = provider(() => json(200, { success: true, data: {} }));
    const error = await openapi.issueInvoice(INPUT, ROW_ID).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InvoicingProviderError);
    expect((error as InvoicingProviderError).code).toBe('bad_response');
  });

  it.each([
    [402, { success: false, message: 'Insufficient credit', error: 701, data: null }, 'http_402'],
    [400, { data: 'null', success: false, message: 'Invalid XML structure', error: 400 }, 'http_400'],
    [403, { data: 'null', success: false, message: 'Permission denied for this fiscal_id', error: 403 }, 'http_403'],
    [
      422,
      { data: 'null', success: false, message: 'Validation Error: Missing required field', error: 422 },
      'http_422',
    ],
    [500, { success: false }, 'http_500'],
  ])(
    'BIL-016 00§4.2: una risposta %i diventa InvoicingProviderError %s, senza il messaggio né il corpo del fornitore',
    async (status, body, code) => {
      const { openapi } = provider(() => json(status, body));
      const error = await openapi.issueInvoice(INPUT, ROW_ID).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(InvoicingProviderError);
      expect((error as InvoicingProviderError).code).toBe(code);
      const message = (error as Error).message;
      if ('message' in body && typeof body.message === 'string') expect(message).not.toContain(body.message);
      expect(message).not.toContain(TOKEN);
    },
  );

  it('BIL-016: il 402 parla del credito del fornitore e il 403 della configurazione dell’azienda presso Openapi', async () => {
    const credit = provider(() => json(402, { success: false, error: 701, data: null }));
    const creditError = (await credit.openapi.issueInvoice(INPUT, ROW_ID).catch((caught: unknown) => caught)) as Error;
    expect(creditError.message).toMatch(/credito/i);
    const denied = provider(() => json(403, { success: false, error: 403, data: null }));
    const deniedError = (await denied.openapi.issueInvoice(INPUT, ROW_ID).catch((caught: unknown) => caught)) as Error;
    expect(deniedError.message).toMatch(/configurazione/i);
  });

  it('BIL-016: un errore di rete diventa InvoicingProviderError network', async () => {
    const { openapi } = provider(() => {
      throw new TypeError('fetch failed');
    });
    const error = await openapi.issueInvoice(INPUT, ROW_ID).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InvoicingProviderError);
    expect((error as InvoicingProviderError).code).toBe('network');
  });

  it('BIL-016: con un segnaposto CAMBIA nei dati dell’emittente non invia nulla e rifiuta con issuer_placeholder (decisione 8)', async () => {
    const { calls, openapi } = provider(() => created('inv-1'), { issuer: { ...ISSUER, vatNumber: 'CAMBIA' } });
    const error = await openapi.issueInvoice(INPUT, ROW_ID).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InvoicingProviderError);
    expect((error as InvoicingProviderError).code).toBe('issuer_placeholder');
    expect(calls).toEqual([]);
  });

  it('BIL-016: con partita IVA e codice fiscale provvisori (soli zeri) emette solo nel sandbox; con l’indirizzo di produzione rifiuta con issuer_placeholder senza richieste', async () => {
    const sandbox = provider(() => created('inv-3'), { issuer: PROVISIONAL });
    expect(await sandbox.openapi.issueInvoice(INPUT, ROW_ID)).toEqual({ providerId: 'inv-3' });
    const production = provider(() => created('inv-4'), { issuer: PROVISIONAL, apiUrl: PRODUCTION });
    const error = await production.openapi.issueInvoice(INPUT, ROW_ID).catch((caught: unknown) => caught);
    expect((error as InvoicingProviderError).code).toBe('issuer_placeholder');
    expect(production.calls).toEqual([]);
  });
});

describe('adattatore Openapi Invoice: ricerca del documento già emesso (BIL-016, R2)', () => {
  const item = (id: string, state: string) => ({ id, state, direction: 'outgoing', document_number: '12' });
  const withKey = `<p:FatturaElettronica><RiferimentoTesto>${ROW_ID}</RiferimentoTesto></p:FatturaElettronica>`;
  const withoutKey = '<p:FatturaElettronica><RiferimentoTesto>altra-riga</RiferimentoTesto></p:FatturaElettronica>';

  it('BIL-016: cerca per partita IVA dell’emittente, numero, data e direzione, salta gli ERROR e restituisce il documento il cui XML contiene la chiave', async () => {
    const xmlOf: Record<string, string> = { 'inv-altro': withoutKey, 'inv-giusto': withKey, 'inv-errore': withKey };
    const { calls, openapi } = provider(({ url }) => {
      if (url.pathname === '/IT-invoices') {
        return json(200, {
          success: true,
          data: [item('inv-errore', 'ERROR'), item('inv-altro', 'DONE'), item('inv-giusto', 'SENT')],
        });
      }
      return xml(xmlOf[url.pathname.replace('/IT-invoices/', '')] ?? '');
    });
    expect(await openapi.findByIdempotencyKey(ROW_ID, { documentNumber: '12', documentDate: '2026-12-15' })).toEqual({
      providerId: 'inv-giusto',
    });
    const list = calls[0];
    expect(list?.method).toBe('GET');
    expect(list?.url.pathname).toBe('/IT-invoices');
    expect(list?.url.searchParams.get('fiscal_id')).toBe('01234567890');
    expect(list?.url.searchParams.get('document_number')).toBe('12');
    expect(list?.url.searchParams.get('issue_date')).toBe('2026-12-15');
    expect(list?.url.searchParams.get('direction')).toBe('outgoing');
    expect(list?.url.searchParams.get('limit')).toBe('100');
    expect(list?.url.searchParams.get('skip')).toBe('0');
    expect(list?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    const downloads = calls.slice(1);
    expect(downloads.map((call) => call.url.pathname)).not.toContain('/IT-invoices/inv-errore');
    for (const call of downloads) {
      expect(call.headers.get('accept')).toBe('application/xml');
      expect(call.headers.get('content-type')).toBe('application/xml');
    }
  });

  it('BIL-016: legge la pagina dopo (skip=100) quando una pagina ha 100 documenti', async () => {
    const full = Array.from({ length: 100 }, (_, index) => item(`inv-${index}`, 'DONE'));
    const { calls, openapi } = provider(({ url }) => {
      if (url.pathname === '/IT-invoices') {
        return url.searchParams.get('skip') === '0'
          ? json(200, { success: true, data: full })
          : json(200, { success: true, data: [item('inv-ultimo', 'SENT')] });
      }
      return xml(url.pathname === '/IT-invoices/inv-ultimo' ? withKey : withoutKey);
    });
    expect(await openapi.findByIdempotencyKey(ROW_ID, { documentNumber: '12', documentDate: '2026-12-15' })).toEqual({
      providerId: 'inv-ultimo',
    });
    const pages = calls.filter((call) => call.url.pathname === '/IT-invoices');
    expect(pages.map((call) => call.url.searchParams.get('skip'))).toEqual(['0', '100']);
  });

  it('BIL-016: senza un documento con la chiave restituisce null', async () => {
    const { openapi } = provider(() => json(200, { success: true, data: [] }));
    expect(await openapi.findByIdempotencyKey(ROW_ID, { documentNumber: '12', documentDate: '2026-12-15' })).toBeNull();
  });
});

describe('adattatore Openapi Invoice: stato e download (BIL-016, R3 e R4)', () => {
  it.each([
    ['NEW', undefined, 'sent', null],
    ['SENT', { sdi_status: 'BOOKED' }, 'sent', null],
    ['SENT', { sdi_status: 'SENT' }, 'sent', null],
    ['DONE', { sdi_status: 'DELIVERED' }, 'accepted', null],
    ['DONE', { sdi_status: 'NOT_DELIVERED' }, 'accepted', null],
    ['DONE', { sdi_status: 'ACCEPTED' }, 'accepted', null],
    ['ERROR', { sdi_status: 'ERROR', sdi_message: 'Errore 00404: Fattura duplicata' }, 'rejected', 'error:00404'],
    ['ERROR', { sdi_status: 'ERROR' }, 'rejected', 'error'],
    ['ERROR', { sdi_status: 'REJECTED', sdi_message: 'Rifiutata dalla PA' }, 'rejected', 'rejected'],
    ['ERROR', undefined, 'rejected', 'error'],
  ])('BIL-016: lo stato %s con %j vale %s (motivo %s)', (state, details, status, reason) => {
    expect(statusFromState(state, details)).toEqual({ status, reason });
  });

  it.each(['RECEIVED', 'NUOVO'])(
    'BIL-016: lo stato %s è un errore unknown_state, non uno stato tradotto in silenzio',
    (state) => {
      let error: unknown;
      try {
        statusFromState(state, undefined);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(InvoicingProviderError);
      expect((error as InvoicingProviderError).code).toBe('unknown_state');
    },
  );

  it('BIL-016: getStatus legge state e details con GET /IT-invoices/<id> in JSON', async () => {
    const { calls, openapi } = provider(() =>
      json(200, { success: true, data: { id: 'inv-1', state: 'DONE', details: { sdi_status: 'DELIVERED' } } }),
    );
    expect(await openapi.getStatus('inv-1')).toEqual({ status: 'accepted', reason: null });
    expect(calls[0]?.url.href).toBe(`${SANDBOX}/IT-invoices/inv-1`);
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.headers.get('accept')).toBe('application/json');
  });

  it('BIL-016: downloadDocument chiede il PDF con Accept e Content-Type application/pdf e lo chiama <id>.pdf', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.4 documento finto');
    const { calls, openapi } = provider(
      () => new Response(pdf, { status: 200, headers: { 'content-type': 'application/pdf' } }),
    );
    const document = await openapi.downloadDocument('inv-1');
    expect(document.contentType).toBe('application/pdf');
    expect(document.filename).toBe('inv-1.pdf');
    expect(Buffer.from(document.body).toString('latin1')).toBe('%PDF-1.4 documento finto');
    expect(calls[0]?.url.href).toBe(`${SANDBOX}/IT-invoices/inv-1`);
    expect(calls[0]?.headers.get('accept')).toBe('application/pdf');
    expect(calls[0]?.headers.get('content-type')).toBe('application/pdf');
    expect(calls[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('BIL-016: downloadDocument con il formato xml chiede l’XML e lo chiama <id>.xml', async () => {
    const { calls, openapi } = provider(() => xml('<p:FatturaElettronica/>'));
    const document = await openapi.downloadDocument('inv-1', 'xml');
    expect(document.contentType).toBe('application/xml');
    expect(document.filename).toBe('inv-1.xml');
    expect(Buffer.from(document.body).toString('utf8')).toBe('<p:FatturaElettronica/>');
    expect(calls[0]?.headers.get('accept')).toBe('application/xml');
    expect(calls[0]?.headers.get('content-type')).toBe('application/xml');
  });

  it('BIL-016: un documento che il fornitore non ha più (404) rifiuta con DocumentNotFoundError', async () => {
    const { openapi } = provider(() => json(404, { success: false, message: 'Invoice not found.' }));
    await expect(openapi.downloadDocument('inv-sparito')).rejects.toBeInstanceOf(DocumentNotFoundError);
  });
});

describe('adattatore Openapi Invoice: tempo massimo delle chiamate (BIL-016, piano rivisto R16)', () => {
  /** Un fetch che non risponde mai: rifiuta solo quando il signal viene interrotto (o subito, se non c'è un signal). */
  function hangingFetch(signals: (AbortSignal | undefined)[]) {
    return (async (_input: string | URL | Request, init?: RequestInit) => {
      const signal = init?.signal ?? undefined;
      signals.push(signal);
      if (signal === undefined) throw new TypeError('richiesta senza signal');
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    }) as typeof fetch;
  }

  it('BIL-016: una risposta che non arriva entro il tempo massimo (timeoutMs) diventa InvoicingProviderError timeout, senza aspettare oltre', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const openapi = createOpenapiProvider({
      apiUrl: SANDBOX,
      apiKey: TOKEN,
      issuer: ISSUER,
      fetch: hangingFetch(signals),
      timeoutMs: 50,
    });
    const started = Date.now();
    const error = await openapi.getStatus('inv-1').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InvoicingProviderError);
    expect((error as InvoicingProviderError).code).toBe('timeout');
    expect((error as Error).message).not.toContain(TOKEN);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });

  it('BIL-016: senza timeoutMs ogni richiesta porta comunque un signal (30 secondi), che una risposta pronta non interrompe', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const fetchFn = (async (_input: string | URL | Request, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined);
      return json(200, { success: true, data: { id: 'inv-1', state: 'SENT' } });
    }) as typeof fetch;
    const openapi = createOpenapiProvider({ apiUrl: SANDBOX, apiKey: TOKEN, issuer: ISSUER, fetch: fetchFn });
    expect(await openapi.getStatus('inv-1')).toEqual({ status: 'sent', reason: null });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0]?.aborted).toBe(false);
  });
});

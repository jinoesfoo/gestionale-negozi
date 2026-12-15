import { describe, expect, it } from 'vitest';
import {
  DocumentNotFoundError,
  type DocumentInput,
  type InvoicingIssuer,
  InvoicingProviderError,
} from '@/server/invoicing/provider';
import { createOpenapiProvider, statusFromMarking } from '@/server/invoicing/providers/openapi';

// L'adattatore di Openapi, API «SDI» (05 §Fattura elettronica; note del piano di BIL-T11, decisioni 1, 4, 5, 8, 9 e 15;
// esiti del 24/11/2026 in docs/verifiche-anticipate/bil-t11.md, forme delle risposte ricontrollate il 15/12/2026 sulla
// OAS 1.2.1), src/server/invoicing/providers/openapi.ts, con il fetch di Node e senza SDK. Qui il fetch è finto e
// registra le richieste. Ogni richiesta porta `Authorization: Bearer <SDI_API_KEY>` e va all'indirizzo base dato
// (SDI_API_URL, con o senza «/» finale). Gli errori sono InvoicingProviderError con un codice senza valori: http_<stato>
// (402 è il credito del wallet esaurito, errore 611), network per un errore di rete, issuer_placeholder se i dati
// dell'emittente hanno ancora un segnaposto CAMBIA (nessuna richiesta), unknown_marking per uno stato che l'adattatore
// non conosce. Né il messaggio né il corpo della risposta del fornitore finiscono nell'errore (00 §4.2).
// - issueInvoice / issueCreditNote: POST <base>/invoices, Content-Type application/xml, corpo il FatturaPA
//   (buildFatturaPA con l'emittente dato), risposta { data: { uuid } } → { providerId: uuid }.
// - findByIdempotencyKey(chiave, { documentNumber, documentDate }): GET <base>/invoices con invoiceNumber, type=0
//   (documenti emessi), invoiceDate[after] e invoiceDate[before] dell'anno della data e page; pagine finché hasMore;
//   il documento è quello il cui payload contiene la chiave (l'id della riga, scritto in AltriDatiGestionali) e il cui
//   marking non è rejected né invoice-error; nessuno → null.
// - getStatus: GET <base>/invoices/<uuid>, marking → statusFromMarking.
// - downloadDocument: GET <base>/invoices/<uuid> per sdi_file_name, poi GET <base>/invoices_download/<uuid> con
//   Accept application/pdf; filename sdi_file_name con l'estensione .pdf; 404 → DocumentNotFoundError.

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

const ROW_ID = '019b2c3d-4e5f-7a8b-9c0d-1e2f3a4b5c6d';
const BASE = 'https://test.sdi.openapi.it';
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

const provider = (responder: Responder, options: { apiUrl?: string; issuer?: InvoicingIssuer } = {}) => {
  const fake = fakeFetch(responder);
  return {
    calls: fake.calls,
    openapi: createOpenapiProvider({
      apiUrl: options.apiUrl ?? BASE,
      apiKey: TOKEN,
      issuer: options.issuer ?? ISSUER,
      fetch: fake.fetch,
    }),
  };
};

describe('adattatore Openapi: emissione (BIL-016)', () => {
  it('BIL-016: issueInvoice invia il FatturaPA TD01 con POST /invoices, Bearer e application/xml, e restituisce l’uuid come providerId', async () => {
    const { calls, openapi } = provider(() =>
      json(200, { success: true, message: '', error: null, data: { uuid: 'u-1' } }),
    );
    expect(await openapi.issueInvoice(INPUT, ROW_ID)).toEqual({ providerId: 'u-1' });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.method).toBe('POST');
    expect(call?.url.href).toBe(`${BASE}/invoices`);
    expect(call?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(call?.headers.get('content-type')).toMatch(/^application\/xml/);
    expect(call?.body).toContain('<TipoDocumento>TD01</TipoDocumento>');
    expect(call?.body).toContain(`<RiferimentoTesto>${ROW_ID}</RiferimentoTesto>`);
    expect(call?.body).toContain('<Denominazione>Piattaforma Prova S.r.l.</Denominazione>');
  });

  it('BIL-016: issueCreditNote invia il TD04 allo stesso indirizzo; un indirizzo base con «/» finale non raddoppia la barra', async () => {
    const { calls, openapi } = provider(() => json(200, { success: true, data: { uuid: 'u-2' } }), {
      apiUrl: `${BASE}/`,
    });
    const note: DocumentInput = {
      ...INPUT,
      kind: 'credit_note',
      linkedInvoice: { documentNumber: '11', documentDate: '2026-12-01' },
    };
    expect(await openapi.issueCreditNote(note, ROW_ID)).toEqual({ providerId: 'u-2' });
    expect(calls[0]?.url.href).toBe(`${BASE}/invoices`);
    expect(calls[0]?.body).toContain('<TipoDocumento>TD04</TipoDocumento>');
  });

  it.each([
    [
      402,
      { success: false, message: 'Billing error message: Insufficient Credit in Wallet', error: 611, data: null },
      'http_402',
    ],
    [
      400,
      {
        success: false,
        message: 'An error occurred: codice_destinatario: This value should not be blank.',
        error: 230,
      },
      'http_400',
    ],
    [422, { success: false, message: 'Parsing error: malformed XML', error: '802' }, 'http_422'],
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

  it('BIL-016: il 402 (credito esaurito) ha un messaggio leggibile che parla del credito del fornitore', async () => {
    const { openapi } = provider(() => json(402, { success: false, error: 611, data: null }));
    const error = (await openapi.issueInvoice(INPUT, ROW_ID).catch((caught: unknown) => caught)) as Error;
    expect(error.message).toMatch(/credito/i);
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
    const { calls, openapi } = provider(() => json(200, { data: { uuid: 'u-1' } }), {
      issuer: { ...ISSUER, vatNumber: 'CAMBIA' },
    });
    const error = await openapi.issueInvoice(INPUT, ROW_ID).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InvoicingProviderError);
    expect((error as InvoicingProviderError).code).toBe('issuer_placeholder');
    expect(calls).toEqual([]);
  });
});

describe('adattatore Openapi: ricerca del documento già emesso (BIL-016, decisione 4)', () => {
  const item = (uuid: string, marking: string, payload: string) => ({ uuid, marking, payload });

  it('BIL-016: cerca per numero, tipo emesso e anno della data, e restituisce il documento non scartato il cui payload contiene la chiave', async () => {
    const { calls, openapi } = provider(() =>
      json(200, {
        success: true,
        page: 1,
        itemsPerPage: 30,
        hasMore: false,
        data: [
          item('u-scartato', 'rejected', `<RiferimentoTesto>${ROW_ID}</RiferimentoTesto>`),
          item('u-mai-arrivato', 'invoice-error', `<RiferimentoTesto>${ROW_ID}</RiferimentoTesto>`),
          item('u-altro', 'delivered', '<RiferimentoTesto>altra-riga</RiferimentoTesto>'),
          item('u-giusto', 'sent', `{"riferimento_testo":"${ROW_ID}"}`),
        ],
      }),
    );
    expect(await openapi.findByIdempotencyKey(ROW_ID, { documentNumber: '12', documentDate: '2026-12-15' })).toEqual({
      providerId: 'u-giusto',
    });
    const params = calls[0]?.url.searchParams;
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.url.pathname).toBe('/invoices');
    expect(params?.get('invoiceNumber')).toBe('12');
    expect(params?.get('type')).toBe('0');
    expect(params?.get('invoiceDate[after]')).toBe('2026-01-01');
    expect(params?.get('invoiceDate[before]')).toBe('2026-12-31');
    expect(params?.get('page')).toBe('1');
    expect(calls[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('BIL-016: scorre le pagine finché hasMore è vero', async () => {
    const { calls, openapi } = provider(({ url }) =>
      url.searchParams.get('page') === '1'
        ? json(200, { page: 1, hasMore: true, data: [item('u-1', 'delivered', 'altra')] })
        : json(200, { page: 2, hasMore: false, data: [item('u-2', 'delivered', ROW_ID)] }),
    );
    expect(await openapi.findByIdempotencyKey(ROW_ID, { documentNumber: '12', documentDate: '2026-12-15' })).toEqual({
      providerId: 'u-2',
    });
    expect(calls.map((call) => call.url.searchParams.get('page'))).toEqual(['1', '2']);
  });

  it('BIL-016: senza un documento con la chiave restituisce null', async () => {
    const { openapi } = provider(() => json(200, { page: 1, hasMore: false, data: [] }));
    expect(await openapi.findByIdempotencyKey(ROW_ID, { documentNumber: '12', documentDate: '2026-12-15' })).toBeNull();
  });
});

describe('adattatore Openapi: stato e download (BIL-016, decisioni 5 e 15)', () => {
  it.each([
    ['waiting', 'sent', null],
    ['quarantena', 'sent', null],
    ['sent', 'sent', null],
    ['delivered', 'accepted', null],
    ['not-delivered', 'accepted', null],
    ['rejected', 'rejected', 'rejected'],
    ['invoice-error', 'rejected', 'invoice-error'],
    ['delivered-pa', 'accepted', null],
    ['accepted-pa', 'accepted', null],
    ['deadline-terms', 'accepted', null],
    ['rejected-pa', 'rejected', 'rejected-pa'],
  ])('BIL-016: il marking %s vale %s (motivo %s)', (marking, status, reason) => {
    expect(statusFromMarking(marking)).toEqual({ status, reason });
  });

  it('BIL-016: un marking sconosciuto è un errore unknown_marking, non uno stato tradotto in silenzio', () => {
    let error: unknown;
    try {
      statusFromMarking('nuovo-stato');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(InvoicingProviderError);
    expect((error as InvoicingProviderError).code).toBe('unknown_marking');
  });

  it('BIL-016: getStatus legge il marking con GET /invoices/<uuid>', async () => {
    const { calls, openapi } = provider(() =>
      json(200, { success: true, data: { uuid: 'u-1', marking: 'delivered' } }),
    );
    expect(await openapi.getStatus('u-1')).toEqual({ status: 'accepted', reason: null });
    expect(calls[0]?.url.href).toBe(`${BASE}/invoices/u-1`);
    expect(calls[0]?.method).toBe('GET');
  });

  it('BIL-016: downloadDocument chiede il PDF di cortesia con Accept application/pdf e lo chiama come il file SDI, con .pdf', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.4 documento finto');
    const { calls, openapi } = provider(({ url }) =>
      url.pathname === '/invoices/u-1'
        ? json(200, { data: { uuid: 'u-1', marking: 'delivered', sdi_file_name: 'IT10442360961ACB26_00001.xml' } })
        : new Response(pdf, { status: 200, headers: { 'content-type': 'application/pdf' } }),
    );
    const document = await openapi.downloadDocument('u-1');
    expect(document.contentType).toBe('application/pdf');
    expect(document.filename).toBe('IT10442360961ACB26_00001.pdf');
    expect(Buffer.from(document.body).toString('latin1')).toBe('%PDF-1.4 documento finto');
    const download = calls.find((call) => call.url.pathname === '/invoices_download/u-1');
    expect(download?.headers.get('accept')).toBe('application/pdf');
    expect(download?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('BIL-016: un documento che il fornitore non ha più (404) rifiuta con DocumentNotFoundError', async () => {
    const { openapi } = provider(() => json(404, { success: false, message: 'Not Found wrong uuid' }));
    await expect(openapi.downloadDocument('u-sparito')).rejects.toBeInstanceOf(DocumentNotFoundError);
  });
});

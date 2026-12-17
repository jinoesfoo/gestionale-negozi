import { describe, expect, it } from 'vitest';
import { platform } from '@/config/platform';
import { invoicingProviderFromEnv } from '@/server/invoicing/provider-env';
import { InvoicingProviderError, type InvoicingIssuer } from '@/server/invoicing/provider';

// La scelta del fornitore SDI dalle variabili (05 §Fattura elettronica; note del piano di BIL-T11, decisioni 1, 8 e 16;
// 01 §Variabili d'ambiente), invoicingProviderFromEnv(env, { issuer, fetch }) di src/server/invoicing/provider-env.ts,
// usata dal worker (invoicing.sdi, invoicing.pollStatus) e dall'app (route di download):
// - SDI_PROVIDER=fake → il fornitore finto;
// - SDI_PROVIDER=openapi con SDI_API_URL e SDI_API_KEY → l'adattatore di Openapi su quell'indirizzo, con quel token;
// - un segnaposto (01: SDI_PROVIDER, SDI_API_KEY o SDI_API_URL che cominciano con «placeholder», scritti all'avvio
//   iniziale dei server) o un fornitore sconosciuto → un fornitore che a ogni chiamata rifiuta con
//   InvoicingProviderError not_configured, con un messaggio che nomina la variabile e non il valore: così app e worker
//   partono, e l'errore è chiaro quando il fornitore serve.
// L'emittente predefinito è invoicing.issuer di src/config/platform.ts (decisione 8).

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

describe('invoicingProviderFromEnv (BIL-016)', () => {
  it('BIL-016: SDI_PROVIDER=fake dà il fornitore finto, che emette senza rete e scarica il PDF fittizio', async () => {
    const provider = invoicingProviderFromEnv({ SDI_PROVIDER: 'fake' });
    const document = await provider.downloadDocument('fake-7');
    expect(document.contentType).toBe('application/pdf');
    expect(Buffer.from(document.body).toString('latin1')).toContain('fake-7');
  });

  it('BIL-016: SDI_PROVIDER=openapi dà l’adattatore di Openapi sull’indirizzo e con il token delle variabili', async () => {
    const urls: string[] = [];
    const authorizations: (string | null)[] = [];
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      urls.push(request.url);
      authorizations.push(request.headers.get('authorization'));
      return new Response(JSON.stringify({ data: { id: 'inv-1', state: 'SENT' } }), { status: 200 });
    }) as typeof fetch;
    const provider = invoicingProviderFromEnv(
      { SDI_PROVIDER: 'openapi', SDI_API_URL: 'https://test.invoice.openapi.com', SDI_API_KEY: 'VALORE-PROVA-TOKEN' },
      { issuer: ISSUER, fetch: fetchFn },
    );
    expect(await provider.getStatus('inv-1')).toEqual({ status: 'sent', reason: null });
    expect(urls).toEqual(['https://test.invoice.openapi.com/IT-invoices/inv-1']);
    expect(authorizations).toEqual(['Bearer VALORE-PROVA-TOKEN']);
  });

  it.each([
    [
      { SDI_PROVIDER: 'placeholder-sdi', SDI_API_KEY: 'placeholder-sdi-key', SDI_API_URL: 'placeholder-sdi-url' },
      'SDI_PROVIDER',
    ],
    [
      { SDI_PROVIDER: 'openapi', SDI_API_KEY: 'placeholder-sdi-key', SDI_API_URL: 'https://test.invoice.openapi.com' },
      'SDI_API_KEY',
    ],
    [{ SDI_PROVIDER: 'openapi', SDI_API_KEY: 'VALORE-PROVA-TOKEN', SDI_API_URL: 'placeholder-sdi-url' }, 'SDI_API_URL'],
    [
      { SDI_PROVIDER: 'fornitore-sconosciuto', SDI_API_KEY: 'VALORE-PROVA-TOKEN', SDI_API_URL: 'https://x.example' },
      'SDI_PROVIDER',
    ],
  ])(
    'BIL-016 00§4.2: con %j il fornitore rifiuta ogni chiamata con not_configured, nominando %s senza valori',
    async (env, variable) => {
      const calls: string[] = [];
      const fetchFn = (async (input: string | URL | Request) => {
        calls.push(String(input));
        return new Response('{}', { status: 200 });
      }) as typeof fetch;
      const provider = invoicingProviderFromEnv(env, { issuer: ISSUER, fetch: fetchFn });
      const error = await provider.getStatus('u-1').catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(InvoicingProviderError);
      expect((error as InvoicingProviderError).code).toBe('not_configured');
      expect((error as Error).message).toContain(variable);
      for (const value of Object.values(env)) {
        if (value.startsWith('placeholder') || value.startsWith('VALORE'))
          expect((error as Error).message).not.toContain(value);
      }
      await expect(provider.downloadDocument('u-1')).rejects.toBeInstanceOf(InvoicingProviderError);
      expect(calls).toEqual([]);
    },
  );

  it('BIL-016: l’emittente predefinito è invoicing.issuer di src/config/platform.ts, con le chiavi del cedente e il regime RF19 (decisione 8)', () => {
    const issuer: InvoicingIssuer = platform.invoicing.issuer;
    expect(Object.keys(issuer).sort()).toEqual(
      [
        'city',
        'companyName',
        'firstName',
        'lastName',
        'province',
        'regime',
        'street',
        'taxCode',
        'vatNumber',
        'zip',
      ].sort(),
    );
    expect(issuer.regime).toBe('RF19');
  });
});

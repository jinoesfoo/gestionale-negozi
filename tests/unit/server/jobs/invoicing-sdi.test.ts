import Stripe from 'stripe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InvoicingProviderError } from '@/server/invoicing/provider';
import { invoicingSdiJob } from '@/server/jobs/invoicing-sdi';

// Il gestore del lavoro invoicing.sdi (05 §Fattura elettronica; note del piano di BIL-T11, decisione 18; punto 2 della
// quarta revisione, 17/12/2026): invoicingSdiJob(data, { boss }) passa a runInvoicingSdi il fornitore del processo, il
// client Stripe del worker, l'accodamento e l'indirizzo degli avvisi, con i dati del lavoro. Un errore di Stripe (per
// esempio nella rilettura di una riemissione) esce dal gestore ripulito, come in billing.sync (correzione 12 della
// seconda revisione di BIL-T05; 00 §4.2): pg-boss salva l'errore del lavoro fallito con tutti i suoi campi, e quello di
// Stripe porta la risposta, le intestazioni, l'id della richiesta e un messaggio con gli id. Gli altri errori, compresi
// quelli del fornitore SDI, escono identici.

const mocks = vi.hoisted(() => ({
  runInvoicingSdi: vi.fn<(deps: unknown, job: unknown) => Promise<{ outcome: string }>>(async () => ({
    outcome: 'issued',
  })),
  stripe: { finto: 'stripe' },
  provider: { finto: 'fornitore' },
}));

vi.mock('@/server/invoicing/issue', () => ({ runInvoicingSdi: mocks.runInvoicingSdi }));
vi.mock('@/server/invoicing/provider-env', () => ({ processInvoicingProvider: () => mocks.provider }));
vi.mock('@/server/jobs/billing-env', () => ({
  workerStripe: () => mocks.stripe,
  adminAlertEmail: () => 'avvisi@example.com',
}));

const boss = { send: vi.fn(async () => 'id') };
const DATA = { shopId: 'negozio-1', stripeInvoiceId: 'in_prova', kind: 'invoice' as const, reissue: true };

beforeEach(() => {
  mocks.runInvoicingSdi.mockClear();
});

/** L'errore con cui il gestore fallisce. */
async function rejection(): Promise<unknown> {
  return invoicingSdiJob(DATA, { boss }).then(
    () => {
      throw new Error('Il gestore doveva fallire.');
    },
    (reason: unknown) => reason,
  );
}

/** Nessun campo proprio dell'errore (messaggio, pila, causa e gli altri) contiene il testo. */
function expectNoTrace(error: unknown, text: string): void {
  for (const name of Object.getOwnPropertyNames(error)) {
    expect(String((error as Record<string, unknown>)[name]), name).not.toContain(text);
  }
}

describe('invoicingSdiJob', () => {
  it('BIL-016: passa a runInvoicingSdi il fornitore e il client Stripe del processo, l’accodamento, l’indirizzo degli avvisi e i dati del lavoro, e ne restituisce l’esito', async () => {
    expect(await invoicingSdiJob(DATA, { boss })).toEqual({ outcome: 'issued' });
    expect(mocks.runInvoicingSdi).toHaveBeenCalledExactlyOnceWith(
      { provider: mocks.provider, stripe: mocks.stripe, boss, adminAlertEmail: 'avvisi@example.com' },
      DATA,
    );
  });
});

describe('invoicingSdiJob: errori di Stripe ripuliti (punto 2 della quarta revisione di BIL-T11)', () => {
  it('BIL-016 00§4.2: un errore di Stripe esce come errore nuovo con il solo tipo e il codice, senza risposta, intestazioni, id della richiesta né messaggio di Stripe', async () => {
    const original = new Stripe.errors.StripeInvalidRequestError({
      type: 'invalid_request_error',
      code: 'resource_missing',
      message: 'No such invoice: in_SEGRETO123',
      requestId: 'req_SEGRETO456',
      statusCode: 404,
      headers: { 'request-id': 'req_SEGRETO456' },
      request_log_url: 'https://dashboard.stripe.com/test/logs/req_SEGRETO456',
    });
    mocks.runInvoicingSdi.mockRejectedValueOnce(original);
    const error = await rejection();
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBe(original);
    expect((error as Error).message).toBe(
      'invoicing.sdi: errore di Stripe (StripeInvalidRequestError, resource_missing)',
    );
    for (const field of ['raw', 'headers', 'requestId', 'statusCode', 'cause']) {
      expect(Object.hasOwn(error as object, field), field).toBe(false);
    }
    expectNoTrace(error, 'SEGRETO');
  });

  it('BIL-016: senza codice, o con un codice fatto di caratteri fuori elenco, il messaggio porta solo il tipo', async () => {
    mocks.runInvoicingSdi.mockRejectedValueOnce(
      new Stripe.errors.StripeAPIError({ code: 'codice strano: in_SEGRETO789', message: 'Errore interno.' }),
    );
    const error = await rejection();
    expect((error as Error).message).toBe('invoicing.sdi: errore di Stripe (StripeAPIError)');
    expectNoTrace(error, 'SEGRETO');
  });

  it('BIL-016: un errore del fornitore SDI, o un altro errore, esce identico', async () => {
    const providerError = new InvoicingProviderError('http_503', 'Openapi ha rifiutato la richiesta (HTTP 503).');
    mocks.runInvoicingSdi.mockRejectedValueOnce(providerError);
    expect(await rejection()).toBe(providerError);
    const other = new Error('errore qualsiasi');
    mocks.runInvoicingSdi.mockRejectedValueOnce(other);
    expect(await rejection()).toBe(other);
  });
});

// La scelta del fornitore SDI dalle variabili (05 §Fattura elettronica; note del piano di BIL-T11, decisioni 1, 8 e 16;
// 01 §Variabili d'ambiente). SDI_PROVIDER=fake → il fornitore finto; openapi → l'adattatore di Openapi con SDI_API_URL e
// SDI_API_KEY. Un segnaposto dell'avvio iniziale (placeholder…), una variabile mancante o un fornitore sconosciuto danno
// un fornitore che rifiuta ogni chiamata con not_configured, nominando la variabile e mai il valore: app e worker
// partono comunque (gli schemi controllano già le variabili), e l'errore è chiaro quando il fornitore serve.
import { platform } from '@/config/platform';
import { isPlaceholder } from '@/config/env';
import { type InvoicingIssuer, type InvoicingProvider, InvoicingProviderError } from './provider';
import { createFakeInvoicingProvider } from './providers/fake';
import { createOpenapiProvider } from './providers/openapi';

export interface SdiEnv {
  readonly SDI_PROVIDER?: string | undefined;
  readonly SDI_API_KEY?: string | undefined;
  readonly SDI_API_URL?: string | undefined;
}

/** Un fornitore non configurato: ogni chiamata rifiuta con not_configured, nominando la variabile. */
function notConfigured(variable: string): InvoicingProvider {
  const fail = async (): Promise<never> => {
    throw new InvoicingProviderError(
      'not_configured',
      `Fornitore SDI non configurato: controllare ${variable} nel file di ambiente.`,
    );
  };
  return {
    issueInvoice: fail,
    issueCreditNote: fail,
    findByIdempotencyKey: fail,
    getStatus: fail,
    downloadDocument: fail,
  };
}

const missing = (value: string | undefined) => value === undefined || value === '' || isPlaceholder(value);

/** Il fornitore delle variabili date, con l'emittente di src/config/platform.ts se non è indicato. */
export function invoicingProviderFromEnv(
  env: SdiEnv,
  options: { issuer?: InvoicingIssuer; fetch?: typeof fetch } = {},
): InvoicingProvider {
  const provider = env.SDI_PROVIDER;
  if (provider === 'fake') return createFakeInvoicingProvider();
  if (provider !== 'openapi') return notConfigured('SDI_PROVIDER');
  if (missing(env.SDI_API_KEY)) return notConfigured('SDI_API_KEY');
  if (missing(env.SDI_API_URL)) return notConfigured('SDI_API_URL');
  return createOpenapiProvider({
    apiUrl: env.SDI_API_URL as string,
    apiKey: env.SDI_API_KEY as string,
    issuer: options.issuer ?? platform.invoicing.issuer,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
}

let processProvider: InvoicingProvider | undefined;

/**
 * Il fornitore del processo (worker o app), dalle variabili d'ambiente, creato una volta sola: così il fornitore finto
 * tiene in memoria i documenti fra un lavoro e l'altro (decisione 18).
 */
export function processInvoicingProvider(): InvoicingProvider {
  processProvider ??= invoicingProviderFromEnv({
    SDI_PROVIDER: process.env.SDI_PROVIDER,
    SDI_API_KEY: process.env.SDI_API_KEY,
    SDI_API_URL: process.env.SDI_API_URL,
  });
  return processProvider;
}

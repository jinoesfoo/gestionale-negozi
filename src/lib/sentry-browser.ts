// Sentry nel browser (08 OPS-012 e §Sentry; 01, SENTRY_DSN; OPS-T04, note del piano del 17/12/2026, «Scelte su
// Sentry», Browser). Il pacchetto del browser non contiene nessun DSN: readBrowserSentryConfig legge i meta
// sentry-dsn, sentry-environment e sentry-release che il layout radice scrive all'ora della richiesta; senza uno di
// questi Sentry nel browser non parte. browserSentryOptions: le opzioni comuni senza browserTracingIntegration (niente
// transazioni di pagina) e senza browserSessionIntegration (revisione di OPS-T04, 19/12/2026: manderebbe a Sentry una
// sessione per ogni pagina aperta, anche senza errori, dall'indirizzo IP del visitatore; OPS-012 chiede solo gli
// errori). Nessun import dell'SDK: lo usa src/instrumentation-client.ts.
import { commonSentryOptions, type SentryRuntimeConfig } from './sentry-options';

/** Le integrazioni predefinite del browser che non si usano. */
const DROPPED_INTEGRATIONS = new Set(['BrowserTracing', 'BrowserSession']);

type MetaDocument = Pick<Document, 'querySelector'>;

function readMeta(doc: MetaDocument, name: string): string | null {
  const content = doc.querySelector(`meta[name="${name}"]`)?.getAttribute('content');
  return content ? content : null;
}

export function readBrowserSentryConfig(doc: MetaDocument): SentryRuntimeConfig | null {
  const dsn = readMeta(doc, 'sentry-dsn');
  const environment = readMeta(doc, 'sentry-environment');
  const release = readMeta(doc, 'sentry-release');
  if (dsn === null || environment === null || release === null) return null;
  return { dsn, environment, release };
}

export function browserSentryOptions(config: SentryRuntimeConfig) {
  return {
    ...commonSentryOptions(config),
    integrations: <T extends { name: string }>(defaults: T[]): T[] =>
      defaults.filter((integration) => !DROPPED_INTEGRATIONS.has(integration.name)),
  };
}

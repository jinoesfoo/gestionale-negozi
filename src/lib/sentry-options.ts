// Le opzioni di Sentry comuni a server, worker e browser (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026,
// «Esito delle verifiche su Sentry» e «Scelte su Sentry»). Nessun import dell'SDK: le usa anche il browser.
// - In Sentry 11 `sendDefaultPii` non esiste più: lo sostituisce `dataCollection`, che di base raccoglie tutto (corpi,
//   header, cookie, IP, query, variabili). Qui ogni categoria è spenta.
// - Tracce spente: nessun tracesSampleRate né tracesSampler. Il ciclo di vita 'static' fa valere
//   beforeSendTransaction (con quello predefinito, 'stream', verrebbe ignorata) se un giorno si accendessero.
// - tracePropagationTargets vuoto: nessun header sentry-trace né baggage verso nessuno.
// - beforeSend, beforeSendTransaction e beforeBreadcrumb sono i filtri di src/lib/sentry-scrub.ts.
import type { NodeOptions } from '@sentry/node';
import { scrubBreadcrumb, scrubEvent } from './sentry-scrub';

export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  databaseQueryData: false,
  stackFrameVariables: false,
  queues: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
} satisfies NonNullable<NodeOptions['dataCollection']>;

/** DSN, ambiente (APP_ENV) e versione del rilascio (APP_VERSION) con cui parte Sentry. */
export interface SentryRuntimeConfig {
  dsn: string;
  environment: string;
  release: string;
}

export function commonSentryOptions(config: SentryRuntimeConfig) {
  return {
    dsn: config.dsn,
    environment: config.environment,
    release: config.release,
    dataCollection: SENTRY_DATA_COLLECTION,
    traceLifecycle: 'static' as const,
    tracePropagationTargets: [] as string[],
    beforeSend: scrubEvent,
    beforeSendTransaction: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
  };
}

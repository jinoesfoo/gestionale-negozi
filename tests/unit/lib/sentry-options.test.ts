import { describe, expect, it } from 'vitest';
import { appVersion } from '@/config/env';
import { nodeSentryOptions, sentryRuntimeConfig } from '@/lib/sentry-node';
import { SENTRY_DATA_COLLECTION, commonSentryOptions } from '@/lib/sentry-options';
import { scrubBreadcrumb, scrubEvent } from '@/lib/sentry-scrub';

// Le opzioni di Sentry (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026, «Esito delle verifiche su Sentry»
// e «Scelte su Sentry»). In Sentry 11 `sendDefaultPii` non esiste più: lo sostituisce `dataCollection`, che di base
// raccoglie tutto (corpi, header, cookie, IP, query, variabili). Le opzioni comuni (src/lib/sentry-options.ts, senza
// import di Node: le usa anche il browser) spengono ogni categoria, tengono le tracce spente (nessun tracesSampleRate né
// tracesSampler), usano il ciclo di vita 'static' (così vale beforeSendTransaction, che se lancia scarta l'evento) e
// non mandano sentry-trace né baggage a nessuno (tracePropagationTargets vuoto). Quelle di Node (src/lib/sentry-node.ts,
// app e worker) aggiungono includeServerName: false, beforeSendSpan (avvolta in withStaticSpan) e tolgono l'integrazione
// Console (Next.js scrive gli errori di drizzle con console.error). sentryRuntimeConfig legge DSN, ambiente e versione:
// senza DSN, o con il segnaposto dell'avvio iniziale, Sentry non parte.

const DSN = 'https://chiavepubblica@o123.ingest.de.sentry.io/456';
const CONFIG = { dsn: DSN, environment: 'prod', release: 'v1.2.3' };

describe('opzioni comuni (src/lib/sentry-options.ts)', () => {
  it('OPS-012: dataCollection spegne ogni categoria di dati', () => {
    expect(SENTRY_DATA_COLLECTION).toEqual({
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
    });
  });

  it('OPS-012: DSN, ambiente e versione del rilascio; tracce spente; ciclo di vita static; nessuna propagazione', () => {
    const options = commonSentryOptions(CONFIG);
    expect(options.dsn).toBe(DSN);
    expect(options.environment).toBe('prod');
    expect(options.release).toBe('v1.2.3');
    expect(options.dataCollection).toEqual(SENTRY_DATA_COLLECTION);
    expect(options.traceLifecycle).toBe('static');
    expect(options.tracePropagationTargets).toEqual([]);
    expect('tracesSampleRate' in options).toBe(false);
    expect('tracesSampler' in options).toBe(false);
    expect('sendDefaultPii' in options).toBe(false);
  });

  it('OPS-012: beforeSend, beforeSendTransaction e beforeBreadcrumb sono i filtri di sentry-scrub', () => {
    const options = commonSentryOptions(CONFIG);
    expect(options.beforeSend).toBe(scrubEvent);
    expect(options.beforeSendTransaction).toBe(scrubEvent);
    expect(options.beforeBreadcrumb).toBe(scrubBreadcrumb);
  });
});

describe('opzioni di Node (src/lib/sentry-node.ts)', () => {
  it('OPS-012: tengono le opzioni comuni e aggiungono includeServerName: false e beforeSendSpan', () => {
    const options = nodeSentryOptions(CONFIG);
    expect(options).toMatchObject({
      dsn: DSN,
      environment: 'prod',
      release: 'v1.2.3',
      dataCollection: SENTRY_DATA_COLLECTION,
      traceLifecycle: 'static',
      tracePropagationTargets: [],
      includeServerName: false,
    });
    expect(options.beforeSend).toBe(scrubEvent);
    expect(typeof options.beforeSendSpan).toBe('function');
    expect('tracesSampleRate' in options).toBe(false);
    expect('tracesSampler' in options).toBe(false);
  });

  it('OPS-012: tolgono l’integrazione Console e tengono le altre', () => {
    const options = nodeSentryOptions(CONFIG);
    expect(typeof options.integrations).toBe('function');
    const defaults = ['Console', 'OnUncaughtException', 'OnUnhandledRejection', 'LinkedErrors', 'RequestData'].map(
      (name) => ({ name, setupOnce: () => undefined }),
    );
    const integrations = options.integrations as (list: typeof defaults) => typeof defaults;
    expect(integrations(defaults).map((integration) => integration.name)).toEqual([
      'OnUncaughtException',
      'OnUnhandledRejection',
      'LinkedErrors',
      'RequestData',
    ]);
  });
});

describe('sentryRuntimeConfig (src/lib/sentry-node.ts)', () => {
  it('OPS-012: senza SENTRY_DSN, con un valore vuoto o con il segnaposto dell’avvio iniziale restituisce null', () => {
    for (const dsn of [undefined, '', 'placeholder-sentry-dsn']) {
      expect(sentryRuntimeConfig({ APP_ENV: 'prod', APP_VERSION: 'v1.2.3', SENTRY_DSN: dsn })).toBeNull();
    }
  });

  it('OPS-012: con un DSN vero dà il DSN, APP_ENV come ambiente e la versione del rilascio (APP_VERSION)', () => {
    expect(sentryRuntimeConfig({ APP_ENV: 'prod', APP_VERSION: 'v1.2.3', SENTRY_DSN: DSN })).toEqual(CONFIG);
    expect(sentryRuntimeConfig({ APP_ENV: 'test', SENTRY_DSN: DSN })).toEqual({
      dsn: DSN,
      environment: 'test',
      release: appVersion({ APP_ENV: 'test' }),
    });
  });
});

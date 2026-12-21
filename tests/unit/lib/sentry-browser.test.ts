import { describe, expect, it } from 'vitest';
import { browserSentryOptions, readBrowserSentryConfig } from '@/lib/sentry-browser';
import { SENTRY_DATA_COLLECTION } from '@/lib/sentry-options';
import { scrubBreadcrumb, scrubEvent } from '@/lib/sentry-scrub';

// Sentry nel browser (08 OPS-012 e §Sentry; 01, SENTRY_DSN; OPS-T04, note del piano del 17/12/2026, «Scelte su
// Sentry», Browser). Il pacchetto del browser non contiene nessun DSN: readBrowserSentryConfig legge i meta sentry-dsn,
// sentry-environment e sentry-release scritti dal layout radice all'ora della richiesta; senza uno di questi Sentry nel
// browser non parte. browserSentryOptions: le opzioni comuni (dati spenti, tracce spente, nessuna propagazione, i
// filtri), senza browserTracingIntegration (niente transazioni di pagina). src/lib/sentry-browser.ts non importa l'SDK:
// lo usa src/instrumentation-client.ts.

/** Un documento finto che risponde a querySelector('meta[name="…"]') con i meta dati. */
function fakeDocument(metas: Record<string, string>) {
  return {
    querySelector(selector: string) {
      const name = /name=["']?([\w-]+)["']?/.exec(selector)?.[1];
      if (name === undefined || !(name in metas)) return null;
      const content = metas[name] ?? '';
      return { content, getAttribute: (attribute: string) => (attribute === 'content' ? content : null) };
    },
  } as unknown as Parameters<typeof readBrowserSentryConfig>[0];
}

const DSN = 'https://chiavepubblica@o123.ingest.de.sentry.io/456';
const ALL = { 'sentry-dsn': DSN, 'sentry-environment': 'prod', 'sentry-release': 'v1.2.3' };

describe('readBrowserSentryConfig', () => {
  it('OPS-012: legge DSN, ambiente e versione dai meta del layout', () => {
    expect(readBrowserSentryConfig(fakeDocument(ALL))).toEqual({ dsn: DSN, environment: 'prod', release: 'v1.2.3' });
  });

  it('OPS-012: senza uno dei meta, o con un meta vuoto, restituisce null', () => {
    expect(readBrowserSentryConfig(fakeDocument({}))).toBeNull();
    for (const name of Object.keys(ALL)) {
      const missing: Record<string, string> = { ...ALL };
      delete missing[name];
      expect(readBrowserSentryConfig(fakeDocument(missing)), name).toBeNull();
      expect(readBrowserSentryConfig(fakeDocument({ ...ALL, [name]: '' })), name).toBeNull();
    }
  });
});

describe('browserSentryOptions', () => {
  it('OPS-012: le opzioni comuni (dati spenti, tracce spente, nessuna propagazione, filtri) con DSN, ambiente e versione', () => {
    const options = browserSentryOptions({ dsn: DSN, environment: 'prod', release: 'v1.2.3' });
    expect(options).toMatchObject({
      dsn: DSN,
      environment: 'prod',
      release: 'v1.2.3',
      dataCollection: SENTRY_DATA_COLLECTION,
      traceLifecycle: 'static',
      tracePropagationTargets: [],
    });
    expect(options.beforeSend).toBe(scrubEvent);
    expect(options.beforeBreadcrumb).toBe(scrubBreadcrumb);
    expect('tracesSampleRate' in options).toBe(false);
    expect('tracesSampler' in options).toBe(false);
  });

  // Revisione di OPS-T04 (19/12/2026): anche browserSessionIntegration si toglie. Manderebbe a Sentry una sessione per
  // ogni pagina aperta, anche senza errori, dall'indirizzo IP del visitatore; OPS-012 chiede solo gli errori.
  it('OPS-012: tolgono browserTracingIntegration e browserSessionIntegration e tengono le altre integrazioni', () => {
    const options = browserSentryOptions({ dsn: DSN, environment: 'prod', release: 'v1.2.3' });
    expect(typeof options.integrations).toBe('function');
    const defaults = [
      'BrowserTracing',
      'GlobalHandlers',
      'BrowserSession',
      'Breadcrumbs',
      'LinkedErrors',
      'HttpContext',
    ].map((name) => ({
      name,
    }));
    const integrations = options.integrations as (list: typeof defaults) => typeof defaults;
    expect(integrations(defaults).map((integration) => integration.name)).toEqual([
      'GlobalHandlers',
      'Breadcrumbs',
      'LinkedErrors',
      'HttpContext',
    ]);
  });
});

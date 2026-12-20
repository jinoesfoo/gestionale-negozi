import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { frameLinesStackParser } from '@/lib/sentry-node';
import { browserSentryMeta, initServerSentry } from '@/lib/sentry-server';
import { SENTRY_DATA_COLLECTION } from '@/lib/sentry-options';
import { scrubDsc } from '@/lib/sentry-scrub';

// Avvio di Sentry nel server dell'app (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026, «Scelte su
// Sentry»): initServerSentry, chiamata da register() di src/instrumentation.ts dopo startApp(), avvia @sentry/nextjs con
// le opzioni di Node solo se SENTRY_DSN non è un segnaposto, e registra la pulizia del contesto della traccia
// (createDsc). browserSentryMeta dà i meta che il layout radice scrive per il browser (DSN, ambiente, versione), letti
// all'ora della richiesta: il pacchetto del browser non contiene nessun DSN, e un'unica immagine serve test e prod.

const sdk = vi.hoisted(() => {
  const client = { on: vi.fn() };
  return { client, init: vi.fn(), getClient: vi.fn(() => client) };
});
vi.mock('@sentry/nextjs', () => ({ init: sdk.init, getClient: sdk.getClient }));

const DSN = 'https://chiavepubblica@o123.ingest.de.sentry.io/456';

beforeEach(() => {
  sdk.init.mockClear();
  sdk.getClient.mockClear();
  sdk.client.on.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('initServerSentry', () => {
  it('OPS-012: con il segnaposto di SENTRY_DSN (sviluppo, CI, avvio iniziale) non avvia Sentry', () => {
    expect(initServerSentry({ APP_ENV: 'dev', SENTRY_DSN: 'placeholder-sentry-dsn' })).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();
  });

  it('OPS-012: con un DSN vero avvia Sentry una volta con DSN, ambiente, versione e i filtri, e pulisce il contesto della traccia', () => {
    expect(initServerSentry({ APP_ENV: 'prod', APP_VERSION: 'v1.2.3', SENTRY_DSN: DSN })).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.init.mock.calls[0]?.[0]).toMatchObject({
      dsn: DSN,
      environment: 'prod',
      release: 'v1.2.3',
      dataCollection: SENTRY_DATA_COLLECTION,
      includeServerName: false,
      traceLifecycle: 'static',
      tracePropagationTargets: [],
      // Revisione di OPS-T04 (19/12/2026): niente riscrittura delle librerie a runtime, che serve solo alle tracce.
      enableRuntimeChannelInjection: false,
      // Seconda revisione (20/12/2026): solo le righe dei frame di V8 diventano frame (tests/unit/lib/sentry-node.test.ts).
      stackParser: frameLinesStackParser,
    });
    expect(sdk.client.on).toHaveBeenCalledWith('createDsc', scrubDsc);
  });
});

describe('browserSentryMeta', () => {
  it('OPS-012: con un DSN vero dà i meta sentry-dsn, sentry-environment e sentry-release', () => {
    expect(browserSentryMeta({ APP_ENV: 'prod', APP_VERSION: 'v1.2.3', SENTRY_DSN: DSN })).toEqual([
      { name: 'sentry-dsn', content: DSN },
      { name: 'sentry-environment', content: 'prod' },
      { name: 'sentry-release', content: 'v1.2.3' },
    ]);
  });

  it('OPS-012: senza DSN o con il segnaposto non dà nessun meta (il browser non avvia Sentry)', () => {
    expect(browserSentryMeta({ APP_ENV: 'dev', SENTRY_DSN: 'placeholder-sentry-dsn' })).toEqual([]);
    expect(browserSentryMeta({ APP_ENV: 'dev' })).toEqual([]);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SENTRY_DATA_COLLECTION } from '@/lib/sentry-options';
import { scrubDsc } from '@/lib/sentry-scrub';
import { sentryTestError } from '@/lib/sentry-test-error';
import { captureWorkerError, closeWorkerSentry, initWorkerSentry, sendWorkerTestError } from '@/lib/sentry-worker';

// Sentry nel worker (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry», Worker):
// @sentry/node con le opzioni di Node, avviato da src/worker.ts dopo la validazione dell'ambiente, solo se SENTRY_DSN
// non è un segnaposto. captureWorkerError manda a Sentry gli errori di pg-boss (boss.on('error')); sendWorkerTestError
// manda l'errore di prova (segnale SIGUSR2, prova dal vivo e C15); closeWorkerSentry svuota le code allo spegnimento,
// aspettando al più 2 secondi (dentro i 10 di `docker stop`).

const sdk = vi.hoisted(() => {
  const client = { on: vi.fn() };
  return {
    client,
    init: vi.fn(),
    getClient: vi.fn(() => client),
    captureException: vi.fn(),
    close: vi.fn<(timeout?: number) => Promise<boolean>>(async () => true),
  };
});
vi.mock('@sentry/node', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@sentry/node')>();
  return {
    ...actual,
    init: sdk.init,
    getClient: sdk.getClient,
    captureException: sdk.captureException,
    close: sdk.close,
  };
});

const DSN = 'https://chiavepubblica@o123.ingest.de.sentry.io/456';

beforeEach(() => {
  for (const fn of [sdk.init, sdk.getClient, sdk.captureException, sdk.close, sdk.client.on]) fn.mockClear();
});

describe('Sentry nel worker (src/lib/sentry-worker.ts)', () => {
  it('OPS-012: con il segnaposto di SENTRY_DSN non avvia Sentry', () => {
    expect(initWorkerSentry({ APP_ENV: 'dev', SENTRY_DSN: 'placeholder-sentry-dsn' })).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();
  });

  it('OPS-012: con un DSN vero avvia @sentry/node con DSN, ambiente, versione e filtri, e pulisce il contesto della traccia', () => {
    expect(initWorkerSentry({ APP_ENV: 'test', APP_VERSION: 'v1.2.3', SENTRY_DSN: DSN })).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.init.mock.calls[0]?.[0]).toMatchObject({
      dsn: DSN,
      environment: 'test',
      release: 'v1.2.3',
      dataCollection: SENTRY_DATA_COLLECTION,
      includeServerName: false,
      traceLifecycle: 'static',
      tracePropagationTargets: [],
    });
    expect(sdk.client.on).toHaveBeenCalledWith('createDsc', scrubDsc);
  });

  it('OPS-012: captureWorkerError manda a Sentry l’errore ricevuto', () => {
    const error = new Error('la coda dei lavori non risponde');
    captureWorkerError(error);
    expect(sdk.captureException).toHaveBeenCalledWith(error);
  });

  it('OPS-012: sendWorkerTestError manda l’errore di prova del worker', () => {
    sendWorkerTestError();
    expect(sdk.captureException).toHaveBeenCalledTimes(1);
    const sentError = sdk.captureException.mock.calls[0]?.[0] as Error;
    expect(sentError).toBeInstanceOf(Error);
    expect(sentError.message).toBe(sentryTestError('worker').message);
  });

  it('OPS-012: closeWorkerSentry svuota le code aspettando al più 2 secondi', async () => {
    await closeWorkerSentry();
    expect(sdk.close).toHaveBeenCalledWith(2000);
  });
});

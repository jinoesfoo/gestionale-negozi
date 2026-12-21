import { beforeEach, describe, expect, it, vi } from 'vitest';
import { frameLinesStackParser } from '@/lib/sentry-node';
import { SENTRY_DATA_COLLECTION } from '@/lib/sentry-options';
import { scrubDsc } from '@/lib/sentry-scrub';
import { sentryTestError } from '@/lib/sentry-test-error';
import {
  PG_BOSS_ERROR_INTERVAL_MS,
  capturePgBossError,
  captureWorkerError,
  closeWorkerSentry,
  createPgBossErrorReporter,
  handleWorkerUnhandledRejection,
  initWorkerSentry,
  sendWorkerTestError,
} from '@/lib/sentry-worker';
import { QUEUES } from '@/server/jobs/queues';

// Sentry nel worker (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry», Worker):
// @sentry/node con le opzioni di Node, avviato da src/worker.ts dopo la validazione dell'ambiente, solo se SENTRY_DSN
// non è un segnaposto. captureWorkerError manda a Sentry gli errori che fermano il worker; sendWorkerTestError manda
// l'errore di prova (segnale SIGUSR2, prova dal vivo e C15); closeWorkerSentry svuota le code allo spegnimento con
// close(2000) dell'SDK, che aspetta fino a 2 secondi l'elaborazione degli eventi e poi fino a 2 secondi l'invio: circa
// 4 secondi al più (seconda revisione, 20/12/2026), dentro i 20 secondi di stop_grace_period del worker in
// infra/compose.yml.
// Revisione di OPS-T04 (19/12/2026):
// - gli errori di pg-boss passano da un limite (capturePgBossError): con il database fermo ogni coda ne emette uno ogni
//   2 secondi, e senza limite la quota di Sentry finirebbe in poche ore. Lo stesso errore (messaggio senza il suffisso
//   « (Queue: …, Worker: …)» che pg-boss aggiunge) va a Sentry al più una volta ogni 10 minuti, con il numero di quelli
//   saltati. pg-boss 12.38.2 emette lo stesso errore in quattro forme (ciclo del worker, cache delle code, failWip,
//   Error veri del pool e della manutenzione): tutte tornano un Error PgBossError con il loro stack, senza gli altri
//   campi copiati (come detail di PostgreSQL, che può contenere valori);
// - una promessa rifiutata senza gestione ferma il worker come senza Sentry (Node 24 esce con 1), dopo averla mandata a
//   Sentry: l'integrazione OnUnhandledRejection dell'SDK (modalità warn) la scriverebbe soltanto, lasciando il worker
//   acceso, e ignorerebbe gli AbortError; al suo posto c'è il gestore del worker, registrato da initWorkerSentry;
// - nel worker si toglie anche l'integrazione Dedupe: scarterebbe senza limite di tempo l'invio dopo 10 minuti, uguale
//   al precedente (provato con l'SDK vero in sentry-worker-envelopes.test.ts);
// - niente riscrittura delle librerie a runtime (enableRuntimeChannelInjection: false), che serve solo alle tracce.
// Gli ascoltatori di process si fingono sempre (vi.spyOn(process, 'on')): uno vero resterebbe nel processo di Vitest,
// che con più di un ascoltatore non segnala più le promesse rifiutate, e il cui process.exit lancia.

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

/** process.on finto: registra le chiamate senza aggiungere ascoltatori al processo di Vitest. */
function fakeProcessOn() {
  return vi.spyOn(process, 'on').mockImplementation((() => process) as unknown as typeof process.on);
}

describe('Sentry nel worker (src/lib/sentry-worker.ts)', () => {
  it('OPS-012: con il segnaposto di SENTRY_DSN non avvia Sentry', () => {
    expect(initWorkerSentry({ APP_ENV: 'dev', SENTRY_DSN: 'placeholder-sentry-dsn' })).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();
  });

  it('OPS-012: con un DSN vero avvia @sentry/node con DSN, ambiente, versione e filtri, e pulisce il contesto della traccia', () => {
    const on = fakeProcessOn();
    try {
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
        enableRuntimeChannelInjection: false,
        // Seconda revisione (20/12/2026): solo le righe dei frame di V8 diventano frame (sentry-node.test.ts).
        stackParser: frameLinesStackParser,
      });
      expect(sdk.client.on).toHaveBeenCalledWith('createDsc', scrubDsc);
    } finally {
      on.mockRestore();
    }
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

/** I nomi veri delle code (con punti e maiuscole, come shops.closeInactiveTrials) e un id di worker come quelli veri. */
const QUEUE_NAMES = QUEUES.map((queue) => queue.name);
const WORKER_ID = '3f6c2b1e-8d4a-4c2b-9e1f-0a7b5c3d2e1f';
const REFUSED = 'connect ECONNREFUSED 172.18.0.2:5432';
const FRAMES = '\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1637:16)';

/**
 * Un errore come lo emette pg-boss 12.38.2 dal ciclo di un worker: worker.js aggiunge il suffisso al messaggio
 * (r. 84-89), manager.js copia { ...error, message, stack, queue, worker } (r. 1267-1269). Node compone lo stack alla
 * prima lettura, dopo il suffisso: anche la prima riga dello stack lo contiene.
 */
function workerLoopError(message: string, queue: string) {
  const suffixed = `${message} (Queue: ${queue}, Worker: ${WORKER_ID})`;
  return { message: suffixed, stack: `Error: ${suffixed}${FRAMES}`, queue, worker: WORKER_ID, code: 'ECONNREFUSED' };
}

/**
 * Lo stesso errore nelle quattro forme di pg-boss 12.38.2: ciclo del worker; cache delle code (manager.js r. 1041,
 * { ...error, message, stack } senza coda, qui con un detail di PostgreSQL che contiene un'email); failWip (r. 1146,
 * con coda e worker, senza suffisso); Error vero (pool, db.js r. 54, e manutenzione, boss.js r. 213).
 */
function pgBossForms(message: string, queue: string) {
  return {
    'ciclo del worker': workerLoopError(message, queue),
    'cache delle code': {
      message,
      stack: `Error: ${message}${FRAMES}`,
      code: '23505',
      detail: 'Key (email)=(mario.rossi@example.com) already exists.',
    },
    failWip: { message, stack: `Error: ${message}${FRAMES}`, queue, worker: WORKER_ID },
    'Error vero': new Error(message),
  };
}

describe('errori di pg-boss con il limite (revisione di OPS-T04)', () => {
  it('OPS-012: lo stesso errore nelle quattro forme di pg-boss va a Sentry una volta sola', () => {
    const report = createPgBossErrorReporter(() => 0);
    for (const form of Object.values(pgBossForms(REFUSED, 'email.send'))) report(form);
    expect(sdk.captureException).toHaveBeenCalledTimes(1);
  });

  it.each(['ciclo del worker', 'cache delle code', 'failWip', 'Error vero'] as const)(
    'OPS-012: dalla forma «%s» arriva a Sentry un PgBossError con il messaggio senza suffisso, il suo stack e nessun altro campo copiato',
    (form) => {
      const report = createPgBossErrorReporter(() => 0);
      const emitted = pgBossForms(REFUSED, 'shops.closeInactiveTrials')[form];
      report(emitted);
      expect(sdk.captureException).toHaveBeenCalledTimes(1);
      const [sent, context] = sdk.captureException.mock.calls[0] as unknown as [Error, unknown];
      expect(sent).toBeInstanceOf(Error);
      expect(sent.name).toBe('PgBossError');
      expect(sent.message).toBe(REFUSED);
      expect(sent.stack).toBe(emitted.stack);
      expect(Object.keys(sent)).not.toContain('detail');
      expect(JSON.stringify(context ?? {})).not.toContain('mario.rossi');
      if ('queue' in emitted) expect(context).toMatchObject({ tags: { queue: 'shops.closeInactiveTrials' } });
    },
  );

  it('OPS-012: lo stesso errore da tutte le code va a Sentry una volta ogni 10 minuti, con il numero di quelli saltati, e la finestra ricomincia a ogni invio', () => {
    expect(PG_BOSS_ERROR_INTERVAL_MS).toBe(10 * 60 * 1000);
    expect(QUEUE_NAMES.length).toBeGreaterThan(1);
    let now = 1_000;
    const report = createPgBossErrorReporter(() => now);
    for (const queue of QUEUE_NAMES) report(workerLoopError(REFUSED, queue));
    expect(sdk.captureException).toHaveBeenCalledTimes(1);
    const skippedAtFirst = QUEUE_NAMES.length - 1;

    now += PG_BOSS_ERROR_INTERVAL_MS - 1;
    report(workerLoopError(REFUSED, 'email.send'));
    expect(sdk.captureException).toHaveBeenCalledTimes(1);

    now += 1;
    report(workerLoopError(REFUSED, 'billing.events.retry'));
    expect(sdk.captureException).toHaveBeenCalledTimes(2);
    expect(sdk.captureException.mock.calls[1]?.[1]).toMatchObject({
      tags: { queue: 'billing.events.retry' },
      extra: { similarErrorsSkipped: skippedAtFirst + 1 },
    });

    // La finestra riparte dal secondo invio, e il conteggio dei saltati ricomincia da zero.
    report(workerLoopError(REFUSED, 'email.send'));
    now += PG_BOSS_ERROR_INTERVAL_MS - 1;
    report(workerLoopError(REFUSED, 'email.send'));
    expect(sdk.captureException).toHaveBeenCalledTimes(2);
    now += 1;
    report(workerLoopError(REFUSED, 'email.send'));
    expect(sdk.captureException).toHaveBeenCalledTimes(3);
    expect(sdk.captureException.mock.calls[2]?.[1]).toMatchObject({ extra: { similarErrorsSkipped: 2 } });
  });

  it('OPS-012: un errore diverso di pg-boss va subito a Sentry, anche dentro i 10 minuti', () => {
    const report = createPgBossErrorReporter(() => 0);
    report(workerLoopError(REFUSED, 'email.send'));
    report(workerLoopError('permission denied for table job', 'email.send'));
    expect(sdk.captureException).toHaveBeenCalledTimes(2);
    expect((sdk.captureException.mock.calls[1]?.[0] as unknown as Error).message).toBe(
      'permission denied for table job',
    );
  });

  it.each([
    ['undefined', undefined],
    ['un testo', 'la coda non risponde'],
    ['un message che non è testo', { message: 42 }],
  ])('OPS-012: con %s il limite non lancia e a Sentry arriva comunque un Error', (_name, value) => {
    const report = createPgBossErrorReporter(() => 0);
    expect(() => report(value)).not.toThrow();
    expect(sdk.captureException).toHaveBeenCalledTimes(1);
    expect(sdk.captureException.mock.calls[0]?.[0]).toBeInstanceOf(Error);
  });

  it('OPS-012: capturePgBossError, quello che usa il worker, ha il limite', () => {
    capturePgBossError(workerLoopError('getaddrinfo ENOTFOUND postgres-prova-del-limite', 'email.send'));
    capturePgBossError(workerLoopError('getaddrinfo ENOTFOUND postgres-prova-del-limite', 'billing.sync'));
    expect(sdk.captureException).toHaveBeenCalledTimes(1);
  });
});

describe('promesse rifiutate senza gestione nel worker (revisione di OPS-T04)', () => {
  it('OPS-012: con un DSN vero si tolgono le integrazioni Console, OnUnhandledRejection e Dedupe e si registra una volta il gestore del worker, che manda a Sentry e chiude; con il segnaposto no', async () => {
    vi.resetModules();
    const fresh = await import('@/lib/sentry-worker');
    const on = fakeProcessOn();
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const registered = () => on.mock.calls.filter(([event]) => event === 'unhandledRejection');
    try {
      expect(fresh.initWorkerSentry({ APP_ENV: 'dev', SENTRY_DSN: 'placeholder-sentry-dsn' })).toBe(false);
      expect(registered()).toHaveLength(0);

      expect(fresh.initWorkerSentry({ APP_ENV: 'test', APP_VERSION: 'v1.2.3', SENTRY_DSN: DSN })).toBe(true);
      const options = sdk.init.mock.calls[0]?.[0] as { integrations?: unknown } | undefined;
      expect(typeof options?.integrations).toBe('function');
      const defaults = ['Console', 'OnUncaughtException', 'OnUnhandledRejection', 'Dedupe', 'Http', 'LinkedErrors'].map(
        (name) => ({ name }),
      );
      const integrations = options?.integrations as (list: typeof defaults) => typeof defaults;
      expect(integrations(defaults).map((integration) => integration.name)).toEqual([
        'OnUncaughtException',
        'Http',
        'LinkedErrors',
      ]);
      expect(registered()).toHaveLength(1);

      // Un secondo avvio non registra un secondo gestore.
      expect(fresh.initWorkerSentry({ APP_ENV: 'test', APP_VERSION: 'v1.2.3', SENTRY_DSN: DSN })).toBe(true);
      expect(registered()).toHaveLength(1);

      // Il gestore registrato fa davvero il suo lavoro: Sentry, svuotamento delle code, uscita con 1.
      const listener = registered()[0]?.[1] as ((reason: unknown) => void) | undefined;
      expect(listener).toBeTypeOf('function');
      const reason = new Error('promessa senza catch nel worker');
      listener?.(reason);
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
      expect(sdk.captureException).toHaveBeenCalledWith(
        reason,
        expect.objectContaining({
          captureContext: expect.objectContaining({ level: 'fatal' }),
          mechanism: expect.objectContaining({ handled: false }),
        }),
      );
      expect(sdk.close).toHaveBeenCalledWith(2000);
    } finally {
      on.mockRestore();
      exit.mockRestore();
      logged.mockRestore();
    }
  });

  // Seconda revisione di OPS-T04 (20/12/2026): nel registro va una riga fissa, senza il motivo (che può contenere dati
  // personali, 00 §4.2, e può non essere un Error): il motivo va solo a Sentry, filtrato.
  it.each([
    ['un Error', new Error('promessa senza catch nel worker')],
    ['un AbortError, che l’SDK ignorerebbe', Object.assign(new Error('richiesta annullata'), { name: 'AbortError' })],
    ['undefined', undefined],
    ['un testo', 'promessa rifiutata'],
    ['un oggetto senza prototipo', Object.assign(Object.create(null) as object, { motivo: 'prova' })],
    ['un Error con un’email nel messaggio', new Error('Invio a mario.rossi@example.com non riuscito')],
  ])(
    'OPS-012: %s va nel registro (riga fissa, senza il motivo) e a Sentry come errore fatale non gestito, poi si svuotano le code e il worker esce con 1',
    async (_name, reason) => {
      const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        await handleWorkerUnhandledRejection(reason);
        expect(logged.mock.calls).toEqual([
          ['Worker: promessa rifiutata senza gestione, arresto (dettagli in Sentry).'],
        ]);
        expect(sdk.captureException).toHaveBeenCalledWith(
          reason,
          expect.objectContaining({
            captureContext: expect.objectContaining({ level: 'fatal' }),
            mechanism: expect.objectContaining({ handled: false }),
          }),
        );
        expect(sdk.close).toHaveBeenCalledWith(2000);
        expect(exit).toHaveBeenCalledWith(1);
        const captured = sdk.captureException.mock.invocationCallOrder[0] ?? Number.NaN;
        const closed = sdk.close.mock.invocationCallOrder[0] ?? Number.NaN;
        const exited = exit.mock.invocationCallOrder[0] ?? Number.NaN;
        expect(captured).toBeLessThan(closed);
        expect(closed).toBeLessThan(exited);
      } finally {
        exit.mockRestore();
        logged.mockRestore();
      }
    },
  );

  it('OPS-012: se lo svuotamento delle code di Sentry fallisce, il worker esce lo stesso con 1', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    sdk.close.mockRejectedValueOnce(new Error('chiusura non riuscita'));
    try {
      await handleWorkerUnhandledRejection(new Error('promessa senza catch nel worker'));
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      exit.mockRestore();
      logged.mockRestore();
    }
  });
});

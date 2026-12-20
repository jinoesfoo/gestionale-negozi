import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QUEUES } from '@/server/jobs/queues';
import { main, type WorkerProcess } from '@/worker';
import { validWorkerEnv, without } from '../fixtures/env';

// Sentry nel worker (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry», Worker, e «Prove
// dal vivo»). main() di src/worker.ts avvia Sentry (initWorkerSentry) dopo la validazione dell'ambiente e prima di
// pg-boss; con un ambiente non valido non lo avvia. Gli errori di pg-boss (boss.on('error')) vanno a Sentry passando
// dal limite capturePgBossError (provato in tests/unit/lib/sentry-worker.test.ts), oltre che nel registro; gli errori
// che fermano il worker passano da captureWorkerError. Il segnale SIGUSR2 manda l'errore di prova (sendWorkerTestError) senza
// fermare il worker. All'arresto, dopo pg-boss e prima dell'uscita, closeWorkerSentry svuota le code di Sentry. Il resto
// dell'avvio lo prova tests/unit/worker.test.ts.

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  initWorkerSentry: vi.fn<(env: Record<string, string | undefined>) => boolean>(() => true),
  captureWorkerError: vi.fn<(error: unknown) => void>(),
  capturePgBossError: vi.fn<(error: unknown) => void>(),
  sendWorkerTestError: vi.fn(() => undefined),
  closeWorkerSentry: vi.fn(async () => undefined),
}));
vi.mock('@/lib/sentry-worker', () => ({
  initWorkerSentry: (env: Record<string, string | undefined>) => {
    mocks.order.push('initWorkerSentry');
    return mocks.initWorkerSentry(env);
  },
  captureWorkerError: mocks.captureWorkerError,
  capturePgBossError: mocks.capturePgBossError,
  sendWorkerTestError: mocks.sendWorkerTestError,
  closeWorkerSentry: async () => {
    mocks.order.push('closeWorkerSentry');
    await mocks.closeWorkerSentry();
  },
}));

const state = vi.hoisted(() => ({ queues: new Map<string, unknown>() }));
const boss = vi.hoisted(() => ({
  on: vi.fn(),
  start: vi.fn(async (): Promise<unknown> => undefined),
  stop: vi.fn<(options?: unknown) => Promise<undefined>>(async () => undefined),
  createQueue: vi.fn<(name: string, options?: unknown) => Promise<undefined>>(async () => undefined),
  getQueue: vi.fn(async (name: string) => state.queues.get(name) ?? null),
  work: vi.fn<(name: string, ...rest: unknown[]) => Promise<string>>(async () => 'id-del-gestore'),
  schedule: vi.fn(),
}));
const createWorkerBoss = vi.hoisted(() => vi.fn<(url: string) => typeof boss>(() => boss));
vi.mock('@/server/jobs/boss', () => ({ createWorkerBoss }));

/** Un processo finto: segnali registrati e uscite chieste, nell'ordine degli eventi. */
function fakeProcess() {
  const listeners = new Map<string, (signal: NodeJS.Signals) => void>();
  const exits: number[] = [];
  const proc: WorkerProcess = {
    on: (signal, listener) => {
      listeners.set(signal, listener);
    },
    exit: (code) => {
      mocks.order.push(`exit(${code})`);
      exits.push(code);
    },
  };
  return { proc, listeners, exits };
}

beforeEach(() => {
  mocks.order.length = 0;
  for (const fn of Object.values(mocks)) if (typeof fn === 'function') fn.mockClear();
  for (const fn of Object.values(boss)) fn.mockClear();
  // Le code già create come le vuole ensureQueues: nessuna differenza di politica.
  state.queues = new Map(
    QUEUES.map((queue) => [
      queue.name,
      {
        name: queue.name,
        policy: queue.policy,
        retryLimit: queue.retryLimit ?? 2,
        retryBackoff: queue.retryBackoff ?? false,
      },
    ]),
  );
  boss.start.mockImplementation(async () => {
    mocks.order.push('boss.start');
  });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('Sentry nel processo del worker (main)', () => {
  it('OPS-012: avvia Sentry con l’ambiente dopo la validazione e prima di pg-boss', async () => {
    const env = validWorkerEnv();
    await main(env, fakeProcess().proc);
    expect(mocks.initWorkerSentry).toHaveBeenCalledWith(env);
    expect(mocks.order.indexOf('initWorkerSentry')).toBeLessThan(mocks.order.indexOf('boss.start'));
  });

  it('OPS-012: con un ambiente non valido non avvia Sentry', async () => {
    const { proc, exits } = fakeProcess();
    await main(without(validWorkerEnv(), 'DATABASE_URL'), proc);
    expect(exits).toEqual([1]);
    expect(mocks.initWorkerSentry).not.toHaveBeenCalled();
  });

  // Revisione di OPS-T04 (19/12/2026): l'ascoltatore passa dal limite di capturePgBossError (provato in
  // tests/unit/lib/sentry-worker.test.ts), non da captureWorkerError. pg-boss emette una copia semplice dell'errore.
  it('OPS-012: un errore di pg-boss va a Sentry passando dal limite degli errori di pg-boss', async () => {
    await main(validWorkerEnv(), fakeProcess().proc);
    const onError = boss.on.mock.calls.find(([event]) => event === 'error')?.[1] as
      ((error: unknown) => void) | undefined;
    expect(onError).toBeTypeOf('function');
    const error = {
      message: 'connessione al database persa (Queue: email.send, Worker: w-1)',
      stack: 'Error: connessione al database persa',
      queue: 'email.send',
      worker: 'w-1',
    };
    onError?.(error);
    expect(mocks.capturePgBossError).toHaveBeenCalledWith(error);
    expect(mocks.captureWorkerError).not.toHaveBeenCalled();
  });

  it('OPS-012: SIGUSR2 manda l’errore di prova a Sentry senza fermare il worker', async () => {
    const { proc, listeners, exits } = fakeProcess();
    await main(validWorkerEnv(), proc);
    const onUsr2 = listeners.get('SIGUSR2');
    expect(onUsr2).toBeTypeOf('function');
    onUsr2?.('SIGUSR2');
    expect(mocks.sendWorkerTestError).toHaveBeenCalledTimes(1);
    expect(boss.stop).not.toHaveBeenCalled();
    expect(exits).toEqual([]);
  });

  it('OPS-012: all’arresto svuota le code di Sentry dopo aver fermato pg-boss e prima di uscire', async () => {
    const { proc, listeners, exits } = fakeProcess();
    boss.stop.mockImplementation(async () => {
      mocks.order.push('boss.stop');
      return undefined;
    });
    await main(validWorkerEnv(), proc);
    listeners.get('SIGTERM')?.('SIGTERM');
    await vi.waitFor(() => expect(exits).toEqual([0]));
    const stopAt = mocks.order.indexOf('boss.stop');
    const closeAt = mocks.order.indexOf('closeWorkerSentry');
    expect(stopAt).toBeGreaterThanOrEqual(0);
    expect(closeAt).toBeGreaterThan(stopAt);
    expect(mocks.order.indexOf('exit(0)')).toBeGreaterThan(closeAt);
  });

  // Rilettura anticipata di OPS-T04 (19/12/2026, M1): un errore che ferma il worker all'avvio arrivava solo nel
  // registro, e un worker che riparte in ciclo non lasciava traccia in Sentry. L'errore lanciato da registerJobs esce da
  // main() e lo raccoglie il gestore del punto d'ingresso, che qui non si prova (chiama process.exit).
  it('OPS-012: pg-boss che non parte all’avvio va a Sentry, con le code svuotate prima dell’uscita', async () => {
    const error = new Error('connessione rifiutata');
    boss.start.mockImplementation(async () => {
      mocks.order.push('boss.start');
      throw error;
    });
    const { proc, exits } = fakeProcess();
    await main(validWorkerEnv(), proc);
    expect(exits).toEqual([1]);
    expect(mocks.captureWorkerError).toHaveBeenCalledWith(error);
    const closeAt = mocks.order.indexOf('closeWorkerSentry');
    expect(closeAt).toBeGreaterThan(mocks.order.indexOf('boss.start'));
    expect(mocks.order.indexOf('exit(1)')).toBeGreaterThan(closeAt);
  });

  it('OPS-012: le code non pronte all’avvio vanno a Sentry, con le code svuotate prima dell’uscita', async () => {
    const error = new Error('lettura delle code non riuscita');
    boss.getQueue.mockImplementationOnce(async () => {
      throw error;
    });
    const { proc, exits } = fakeProcess();
    await main(validWorkerEnv(), proc);
    expect(exits).toEqual([1]);
    expect(mocks.captureWorkerError).toHaveBeenCalledWith(error);
    const closeAt = mocks.order.indexOf('closeWorkerSentry');
    expect(closeAt).toBeGreaterThanOrEqual(0);
    expect(mocks.order.indexOf('exit(1)')).toBeGreaterThan(closeAt);
  });
});

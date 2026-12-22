import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUEUES } from '@/server/jobs/queues';
import { WORKER_STOP_TIMEOUT_MS, main, startWorker, type WorkerProcess } from '@/worker';
import { recognizableValues, validWorkerEnv, without } from '../fixtures/env';

// L'avvio del worker (01 FON-T06 e FON-T10). src/worker.ts valida lo schema del worker come prima istruzione; senza
// una variabile obbligatoria, o con DATABASE_OWNER_URL presente (anche vuota), termina con 1 e ne scrive il nome, senza
// valori e senza avviare pg-boss (FON-002). Con un ambiente valido si collega alla coda come app_jobs
// (DATABASE_JOBS_URL), crea e controlla le code con ensureQueues() e registra i gestori dei lavori; se una coda
// esistente ha un'altra politica non parte. I gestori di SIGTERM e SIGINT ci sono già mentre pg-boss si avvia (nota
// (20) di FON-T06: nel container Node è il processo 1 e ignora i segnali senza gestore), e l'arresto è ordinato
// (`stop` con graceful), entro i 10 secondi di `docker stop`. Da ACC-T04 il registro aggiunge il lavoro periodico
// auth.cleanupLoginFailures con la sua pianificazione (03 ACC-004 e ACC-008, 05 §Lavori periodici): ogni giorno alle
// 4:30 di Roma, registrata dopo le code (pg-boss pianifica solo su una coda che esiste) e mai durante un arresto. Da
// BIL-T09 il registro aggiunge shops.purge (05 BIL-013), ogni giorno alle 3:00 di Roma, senza nuovi tentativi. Da BIL-T11
// aggiunge per ultimi invoicing.sdi, senza pianificazione, e invoicing.pollStatus, ogni ora al minuto 20 di Roma, senza
// nuovi tentativi (05 BIL-016 e §Lavori periodici). Da ADM-T03 aggiunge shops.closeInactiveTrials (07 ADM-013), subito
// dopo shops.purge, ogni giorno alle 8:00 di Roma, senza nuovi tentativi (note (7) del piano e (e) della fase test).

type StoredQueue = { name: string; policy: string; retryLimit: number; retryBackoff: boolean };

/** Le code come le salverebbe pg-boss, create con l'elenco giusto. */
const correctQueues = (): Map<string, StoredQueue> =>
  new Map(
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
// vi.mock sale in cima al file, prima degli import: src/worker.ts riceve il pg-boss finto.
vi.mock('@/server/jobs/boss', () => ({ createWorkerBoss }));

class ExitCalled extends Error {
  constructor(readonly code: number | string | null | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

let exitSpy: ReturnType<typeof vi.spyOn>;
let output: string[];

/** Avvia il worker con l'ambiente dato; restituisce l'uscita chiesta con process.exit, se c'è stata. */
async function start(env: Record<string, string | undefined>) {
  try {
    const worker = await startWorker(env);
    return { worker, exit: undefined };
  } catch (error) {
    if (error instanceof ExitCalled) return { worker: undefined, exit: error };
    throw error;
  }
}

/** Un processo finto per main(): segnali registrati e uscite chieste, senza uscire davvero. */
function fakeProcess() {
  const listeners = new Map<string, (signal: NodeJS.Signals) => void>();
  const exits: number[] = [];
  const proc: WorkerProcess = {
    on: (signal, listener) => {
      listeners.set(signal, listener);
    },
    exit: (code) => {
      exits.push(code);
    },
  };
  return { proc, listeners, exits };
}

beforeEach(() => {
  output = [];
  state.queues = correctQueues();
  for (const fn of Object.values(boss)) fn.mockClear();
  boss.start.mockImplementation(async () => undefined);
  createWorkerBoss.mockClear();
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new ExitCalled(code);
  });
  const capture = (...args: unknown[]) => {
    output.push(args.map(String).join(' '));
  };
  vi.spyOn(console, 'error').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    output.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('avvio del worker (src/worker.ts)', () => {
  it('FON-002: senza DATABASE_URL termina con codice 1 e scrive il nome della variabile, senza valori', async () => {
    const env = without(validWorkerEnv(), 'DATABASE_URL');
    const { exit } = await start(env);
    expect(exit?.code).toBe(1);
    const text = output.join('\n');
    expect(text).toContain('DATABASE_URL');
    for (const value of recognizableValues(env)) expect(text).not.toContain(value);
    expect(createWorkerBoss).not.toHaveBeenCalled();
  });

  it('FON-002: con DATABASE_OWNER_URL presente termina con errore, senza scriverne il valore', async () => {
    const owner = 'postgres://app_owner:VALORE-PROVA-PW-OWNER@localhost:5432/app';
    const { exit } = await start({ ...validWorkerEnv(), DATABASE_OWNER_URL: owner });
    expect(exit?.code).toBe(1);
    const text = output.join('\n');
    expect(text).toContain('DATABASE_OWNER_URL');
    expect(text).not.toContain(owner);
    expect(createWorkerBoss).not.toHaveBeenCalled();
  });

  it('FON-002: con DATABASE_OWNER_URL vuota termina comunque con errore', async () => {
    const { exit } = await start({ ...validWorkerEnv(), DATABASE_OWNER_URL: '' });
    expect(exit?.code).toBe(1);
    expect(output.join('\n')).toContain('DATABASE_OWNER_URL');
    expect(createWorkerBoss).not.toHaveBeenCalled();
  });

  it('FON-002: senza EMAIL_PROVIDER termina con 1 e nomina la variabile', async () => {
    const { exit } = await start(without(validWorkerEnv(), 'EMAIL_PROVIDER'));
    expect(exit?.code).toBe(1);
    expect(output.join('\n')).toContain('EMAIL_PROVIDER');
    expect(createWorkerBoss).not.toHaveBeenCalled();
  });

  it('FON-003 ACC-004 MOD-008 BIL-006 BIL-011 BIL-013 ADM-013 BIL-016 OPS-030 OPS-031 OPS-023: con un ambiente valido si collega come app_jobs, crea le code, registra email.send, auth.cleanupLoginFailures, modules.trialReminders, billing.sync, billing.events.retry, billing.sweep, shops.purge, shops.closeInactiveTrials, invoicing.sdi e invoicing.pollStatus, pianifica la pulizia alle 4:30, i promemoria delle prove alle 9:00 di Roma, il controllo degli eventi Stripe ogni 5 minuti, il controllo orario dei pagamenti al minuto 0 di ogni ora, la cancellazione dei negozi alle 3:00, la chiusura dei negozi in prova inattivi alle 8:00 e il controllo degli stati delle fatture elettroniche al minuto 20 di ogni ora, e non termina', async () => {
    const env = validWorkerEnv();
    const { worker, exit } = await start(env);
    expect(exit).toBeUndefined();
    expect(exitSpy).not.toHaveBeenCalled();
    expect(createWorkerBoss).toHaveBeenCalledWith(env.DATABASE_JOBS_URL);
    expect(boss.start).toHaveBeenCalledTimes(1);

    // ensureQueues dopo l'avvio di pg-boss: ogni coda dell'elenco creata e riletta.
    const created = boss.createQueue.mock.calls.map(([name]) => name).sort();
    expect(created).toEqual(QUEUES.map((queue) => queue.name).sort());
    expect(boss.start.mock.invocationCallOrder[0]).toBeLessThan(boss.createQueue.mock.invocationCallOrder[0]!);

    // I gestori dei lavori dopo le code; le pianificazioni sono quella della pulizia degli accessi (ACC-T04) e quella
    // dei promemoria delle prove (MOD-T02, 04 MOD-008), anche loro dopo le code.
    expect(boss.work.mock.calls.map(([name]) => name)).toEqual([
      'email.send',
      'auth.cleanupLoginFailures',
      'modules.trialReminders',
      'billing.sync',
      'billing.events.retry',
      'billing.sweep',
      'shops.purge',
      'shops.closeInactiveTrials',
      'invoicing.sdi',
      'invoicing.pollStatus',
      'exports.build',
      'exports.cleanup',
      'audit.redactIps',
    ]);
    expect(boss.createQueue.mock.invocationCallOrder.at(-1)!).toBeLessThan(boss.work.mock.invocationCallOrder[0]!);
    expect(boss.schedule.mock.calls).toEqual([
      ['auth.cleanupLoginFailures', '30 4 * * *', null, { tz: 'Europe/Rome' }],
      // Senza nuovi tentativi (revisione di MOD-T02): un lavoro fallito resta fallito.
      ['modules.trialReminders', '0 9 * * *', null, { tz: 'Europe/Rome', retryLimit: 0 }],
      // BIL-T05: il controllo degli eventi Stripe non elaborati (05 §Lavori periodici).
      ['billing.events.retry', '*/5 * * * *', null, { tz: 'Europe/Rome' }],
      // BIL-T07: il controllo orario dei negozi in tolleranza o sospesi (05 §Lavori periodici), senza nuovi tentativi
      // (correzione 3 della revisione): la prossima ora lo ripete.
      ['billing.sweep', '0 * * * *', null, { tz: 'Europe/Rome', retryLimit: 0 }],
      // BIL-T09: la cancellazione dei negozi chiusi dopo la conservazione e gli avvisi 3 giorni prima (05 BIL-013), senza
      // nuovi tentativi: un giro non riuscito lo ripete la notte dopo.
      ['shops.purge', '0 3 * * *', null, { tz: 'Europe/Rome', retryLimit: 0 }],
      // ADM-T03: la chiusura dei negozi in prova inattivi, con l'avviso 7 giorni prima (07 ADM-013), senza nuovi
      // tentativi: un secondo tentativo non ritroverebbe gli avvisi già prenotati.
      ['shops.closeInactiveTrials', '0 8 * * *', null, { tz: 'Europe/Rome', retryLimit: 0 }],
      // BIL-T11: il controllo degli stati delle fatture elettroniche e la ripresa delle righe queued (05 BIL-016), senza
      // nuovi tentativi: il giro dell'ora dopo riprova.
      ['invoicing.pollStatus', '20 * * * *', null, { tz: 'Europe/Rome', retryLimit: 0 }],
      // OPS-T08: la pulizia delle esportazioni scadute o bloccate (08 OPS-031) alle 4:10 e l'azzeramento degli IP del
      // registro più vecchi di 90 giorni (08 OPS-023) alle 4:20, con i tentativi della coda: ripetere è innocuo.
      ['exports.cleanup', '10 4 * * *', null, { tz: 'Europe/Rome' }],
      ['audit.redactIps', '20 4 * * *', null, { tz: 'Europe/Rome' }],
    ]);
    expect(boss.createQueue.mock.invocationCallOrder.at(-1)!).toBeLessThan(boss.schedule.mock.invocationCallOrder[0]!);

    // Un errore di pg-boss non fa cadere il processo: c'è un ascoltatore, che scrive senza valori.
    const listener = boss.on.mock.calls.find(([event]) => event === 'error')?.[1] as
      ((error: Error) => void) | undefined;
    expect(listener).toBeTypeOf('function');
    listener?.(new Error('errore di prova della coda'));
    for (const value of recognizableValues(env)) expect(output.join('\n')).not.toContain(value);

    // Arresto ordinato: ferma pg-boss aspettando i lavori in corso, entro i 10 secondi di docker stop.
    await worker?.stop();
    expect(boss.stop).toHaveBeenCalledExactlyOnceWith({ graceful: true, timeout: WORKER_STOP_TIMEOUT_MS });
    expect(WORKER_STOP_TIMEOUT_MS).toBe(8000);
  });

  it('BIL-006: con una coda billing.sync esistente standard termina con 1, nomina la coda e non registra i gestori', async () => {
    state.queues.set('billing.sync', { name: 'billing.sync', policy: 'standard', retryLimit: 2, retryBackoff: false });
    const { exit } = await start(validWorkerEnv());
    expect(exit?.code).toBe(1);
    const text = output.join('\n');
    expect(text).toContain('billing.sync');
    expect(text).toContain('singleton');
    expect(boss.work).not.toHaveBeenCalled();
    expect(boss.schedule).not.toHaveBeenCalled();
    // pg-boss si ferma prima dell'uscita.
    expect(boss.stop).toHaveBeenCalled();
  });

  it('FON-003: se pg-boss non si avvia (database che non risponde) termina con 1, senza valori', async () => {
    const env = validWorkerEnv();
    boss.start.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:5432'));
    const { exit } = await start(env);
    expect(exit?.code).toBe(1);
    for (const value of recognizableValues(env)) expect(output.join('\n')).not.toContain(value);
  });
});

describe('processo del worker (main)', () => {
  it('FON-003: i gestori di SIGTERM e SIGINT ci sono già mentre pg-boss si avvia; un SIGTERM arrivato allora ferma pg-boss appena avviato ed esce con 0', async () => {
    let finishStart: () => void = () => {};
    boss.start.mockImplementation(
      () =>
        new Promise<undefined>((resolve) => {
          finishStart = () => resolve(undefined);
        }),
    );
    const { proc, listeners, exits } = fakeProcess();
    const running = main(validWorkerEnv(), proc);

    // pg-boss si sta avviando: i gestori ci sono già.
    await vi.waitFor(() => expect(boss.start).toHaveBeenCalledTimes(1));
    expect(listeners.has('SIGTERM')).toBe(true);
    expect(listeners.has('SIGINT')).toBe(true);

    listeners.get('SIGTERM')?.('SIGTERM');
    expect(exits).toEqual([]);
    finishStart();
    await running;

    await vi.waitFor(() => expect(exits).toEqual([0]));
    expect(boss.stop).toHaveBeenCalledWith({ graceful: true, timeout: WORKER_STOP_TIMEOUT_MS });
    // Fermato prima di registrare i gestori dei lavori: nessun lavoro preso durante l'arresto e nessuna pianificazione.
    expect(boss.work).not.toHaveBeenCalled();
    expect(boss.schedule).not.toHaveBeenCalled();
  });

  it('FON-003: un SIGTERM a worker avviato ferma pg-boss ed esce con 0; un secondo segnale non lo ripete', async () => {
    const { proc, listeners, exits } = fakeProcess();
    await main(validWorkerEnv(), proc);
    expect(boss.work).toHaveBeenCalled();

    listeners.get('SIGTERM')?.('SIGTERM');
    listeners.get('SIGINT')?.('SIGINT');
    await vi.waitFor(() => expect(exits).toEqual([0]));
    expect(boss.stop).toHaveBeenCalledTimes(1);
  });

  it('FON-002: con un ambiente non valido esce con 1 senza avviare pg-boss', async () => {
    const { proc, exits } = fakeProcess();
    await main(without(validWorkerEnv(), 'DATABASE_URL'), proc);
    expect(exits).toEqual([1]);
    expect(createWorkerBoss).not.toHaveBeenCalled();
  });
});

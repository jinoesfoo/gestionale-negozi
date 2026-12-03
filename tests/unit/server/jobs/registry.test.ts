import { describe, expect, it, vi } from 'vitest';
import { FakeEmailSender } from '@/server/email/fake';
import { QUEUES } from '@/server/jobs/queues';
import { registerJobs } from '@/server/jobs/registry';

// Registro dei lavori (01 FON-T10, specs/README.md): i gestori si registrano in src/server/jobs/ (un file per lavoro e
// un registro), non in src/worker.ts. Ogni compito che scrive il gestore di un lavoro periodico ne registra la
// pianificazione insieme a work() (05 §Lavori periodici), così non esiste mai una pianificazione senza gestore né un
// gestore senza pianificazione. FON-T10 registra `email.send`, senza pianificazioni; ACC-T04 aggiunge, dopo,
// `auth.cleanupLoginFailures` (03 ACC-004 e ACC-008; note (7) del piano e (a) della fase test di ACC-T04), pianificato
// ogni giorno alle 4:30 di Roma, dopo il backup delle 3:30: schedule('auth.cleanupLoginFailures', '30 4 * * *', null,
// { tz: 'Europe/Rome' }). Il gestore della pulizia qui è finto (vi.mock con importOriginal: le altre esportazioni del
// modulo restano vere): conta che il lavoro registrato lo chiami; le cancellazioni le prova
// tests/integration/worker/cleanup-login-failures.test.ts.

const CLEANUP_QUEUE = 'auth.cleanupLoginFailures';

const cleanupLoginFailures = vi.hoisted(() => vi.fn(async () => ({})));
// vi.mock sale in cima al file, prima degli import: il registro riceve il gestore finto.
vi.mock('@/server/jobs/cleanup-login-failures', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  cleanupLoginFailures,
}));

function fakeBoss() {
  return {
    work: vi.fn<(name: string, ...rest: unknown[]) => Promise<string>>(async () => 'id-del-gestore'),
    schedule: vi.fn<(name: string, ...rest: unknown[]) => Promise<void>>(async () => undefined),
  };
}

const deps = { sender: new FakeEmailSender(), isSuppressed: async () => false };

describe('registro dei lavori', () => {
  it('FON-011 ACC-004: registra il gestore di email.send, con un esito per lavoro (perJobResults), e dopo quello di auth.cleanupLoginFailures', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    expect(boss.work.mock.calls.map(([name]) => name)).toEqual(['email.send', CLEANUP_QUEUE]);
    expect(boss.work).toHaveBeenCalledWith(
      'email.send',
      expect.objectContaining({ perJobResults: true }),
      expect.any(Function),
    );
  });

  it('FON-003: ogni gestore registrato lavora su una coda dell’elenco di ensureQueues', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const names = new Set(QUEUES.map((queue) => queue.name));
    for (const [name] of boss.work.mock.calls) expect(names.has(name), name).toBe(true);
  });

  it('ACC-004: pianifica una sola volta auth.cleanupLoginFailures, ogni giorno alle 4:30 di Roma (cron 30 4 * * *, tz Europe/Rome)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    expect(boss.schedule).toHaveBeenCalledExactlyOnceWith(CLEANUP_QUEUE, '30 4 * * *', null, { tz: 'Europe/Rome' });
  });

  it('FON-003 ACC-004: ogni coda pianificata ha il suo gestore registrato (nessuna pianificazione senza gestore)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const workers = new Set(boss.work.mock.calls.map(([name]) => name));
    expect(boss.schedule.mock.calls.length, 'pianificazioni registrate').toBeGreaterThan(0);
    for (const [name] of boss.schedule.mock.calls) expect(workers.has(name), name).toBe(true);
  });

  it('ACC-004 ACC-008: il gestore registrato per auth.cleanupLoginFailures esegue la pulizia (cleanupLoginFailures), una volta per il lavoro pianificato', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = boss.work.mock.calls.find(([name]) => name === CLEANUP_QUEUE)?.at(-1);
    expect(handler, `gestore di ${CLEANUP_QUEUE}`).toBeTypeOf('function');
    cleanupLoginFailures.mockClear();
    // pg-boss 12 passa al gestore l'elenco dei lavori presi dalla coda; il lavoro pianificato non ha dati.
    await (handler as (jobs: unknown[]) => Promise<unknown>)([
      { id: 'lavoro-di-prova', name: CLEANUP_QUEUE, data: null },
    ]);
    expect(cleanupLoginFailures).toHaveBeenCalledTimes(1);
  });
});

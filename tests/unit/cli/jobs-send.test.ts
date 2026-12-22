import { beforeEach, describe, expect, it, vi } from 'vitest';
import { command } from '@/cli/commands/jobs-send';
import { runCli, type CliIo } from '@/cli/run';
import { recognizableValues, validCliEnv, without } from '../../fixtures/env';

// Il comando jobs:send <coda> (07 ADM-013; 05 §Lavori periodici; ADM-T03, note (8) del piano e (f) della fase test,
// 17/12/2026), che sostituisce il segnaposto di FON-T06 senza cambiare l'elenco di src/cli.ts. Accoda a mano un lavoro
// in una coda pianificata (per esempio per il collaudo, senza aspettare l'orario), senza dati e con le opzioni della
// sua pianificazione (manualSendOptions di src/server/jobs/schedules.ts: retryLimit 0 dove c'è). Ammesse solo le code
// pianificate tranne shops.purge: auth.cleanupLoginFailures, modules.trialReminders, billing.events.retry,
// billing.sweep, shops.closeInactiveTrials, invoicing.pollStatus e, da OPS-T08 (note del piano, decisioni 7 e 8, e
// riga di ADM-T03), exports.cleanup e audit.redactIps. Codici di uscita:
// - 2: uso sbagliato (nessun argomento o più di uno) con la riga «Uso: jobs:send <coda>» su stderr, oppure coda
//   sconosciuta, non pianificata (billing.sync, email.send, invoicing.sdi, exports.build) o shops.purge: prima di
//   aprire connessioni, quindi senza creare l'istanza pg-boss;
// - 1: DATABASE_JOBS_URL mancante (senza creare l'istanza), oppure avvio o accodamento non riuscito, o send() che
//   restituisce null; in ogni caso nessun indirizzo né altro valore dell'ambiente nell'uscita, nemmeno quando il
//   messaggio dell'errore lo contiene (il comando non stampa i messaggi degli errori di pg-boss);
// - 0: accodato, con la coda e l'id del lavoro sullo standard output.
// L'istanza è createAppBoss(env.DATABASE_JOBS_URL) di src/server/jobs/boss.ts (quella dell'app: supervise e schedule
// spenti), poi start(), send(coda, null, opzioni) e stop(), chiamato anche dopo un errore. Qui createAppBoss è
// sostituita da vi.mock con un'istanza finta. In fase test il comando è ancora il segnaposto di FON-T06: esce con 64.

const JOBS_URL = 'postgres://app_jobs:VALORE-PROVA-PW-JOBS@localhost:5432/app';
const JOB_ID = 'id-lavoro-0001';

const mocks = vi.hoisted(() => {
  const boss = {
    on: vi.fn(),
    start: vi.fn<() => Promise<unknown>>(async () => undefined),
    send: vi.fn<(name: string, data?: unknown, options?: unknown) => Promise<string | null>>(async () => null),
    stop: vi.fn<(options?: unknown) => Promise<void>>(async () => undefined),
  };
  return { boss, createAppBoss: vi.fn<(url?: string) => typeof boss>(() => boss) };
});

// vi.mock sale in cima al file, prima degli import: il comando riceve l'istanza finta.
vi.mock('@/server/jobs/boss', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createAppBoss: mocks.createAppBoss,
}));

/** L'ambiente del CLI con l'indirizzo della coda dei lavori. */
function envWithJobs(): Record<string, string> {
  return { ...validCliEnv(), DATABASE_JOBS_URL: JOBS_URL };
}

/** Esegue `jobs:send <argomenti>` con runCli, come node dist/cli.js; restituisce codice e uscite. */
async function jobsSend(args: string[], env: Record<string, string> = envWithJobs()) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const code = await runCli(['jobs:send', ...args], env, { 'jobs:send': command }, io);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** Nessun valore riconoscibile dell'ambiente (indirizzi, password) nelle uscite. */
function expectNoValues(env: Record<string, string>, ...outputs: string[]) {
  for (const value of recognizableValues(env)) {
    for (const output of outputs) expect(output).not.toContain(value);
  }
  for (const output of outputs) expect(output).not.toContain('postgres://');
}

beforeEach(() => {
  mocks.createAppBoss.mockClear();
  for (const fn of Object.values(mocks.boss)) fn.mockReset();
  mocks.boss.start.mockImplementation(async () => undefined);
  mocks.boss.send.mockImplementation(async () => JOB_ID);
  mocks.boss.stop.mockImplementation(async () => undefined);
});

describe('jobs:send', () => {
  it.each([
    ['senza argomenti', []],
    ['con due code', ['billing.sweep', 'invoicing.pollStatus']],
    ['con una coda e un’opzione', ['billing.sweep', '--force']],
  ])(
    'ADM-013: %s è un uso sbagliato: esce con 2, con la riga Uso su stderr, senza creare l’istanza pg-boss',
    async (_label, args) => {
      const { code, out, err } = await jobsSend(args);
      expect(code).toBe(2);
      expect(err).toContain('Uso: jobs:send <coda>');
      expect(out).toBe('');
      expect(mocks.createAppBoss).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['shops.purge', 'la cancellazione dei negozi non si lancia a mano'],
    ['billing.sync', 'non pianificata'],
    ['email.send', 'non pianificata'],
    ['invoicing.sdi', 'non pianificata'],
    ['exports.build', 'non pianificata'],
    ['nome-sconosciuto', 'non è una coda'],
    ['--help', 'un’opzione non è una coda'],
  ])('ADM-013: la coda %s è rifiutata (%s): esce con 2, con un messaggio, senza creare l’istanza', async (queue) => {
    const { code, out, err } = await jobsSend([queue]);
    expect(code).toBe(2);
    expect(err).toMatch(/\S/);
    expect(out).toBe('');
    expect(mocks.createAppBoss).not.toHaveBeenCalled();
  });

  it('ADM-013 FON-002: senza DATABASE_JOBS_URL esce con 1 senza creare l’istanza e senza scrivere valori dell’ambiente', async () => {
    const env = without(envWithJobs(), 'DATABASE_JOBS_URL');
    const { code, out, err } = await jobsSend(['billing.sweep'], env);
    expect(code).toBe(1);
    expect(err).toContain('DATABASE_JOBS_URL');
    expect(mocks.createAppBoss).not.toHaveBeenCalled();
    expectNoValues(envWithJobs(), out, err);
  });

  it('ADM-013: con billing.sweep crea l’istanza dell’app con DATABASE_JOBS_URL, la avvia, accoda il lavoro senza dati con retryLimit 0, la ferma ed esce con 0, scrivendo la coda e l’id del lavoro', async () => {
    const env = envWithJobs();
    const { code, out, err } = await jobsSend(['billing.sweep'], env);
    expect(code).toBe(0);
    expect(mocks.createAppBoss).toHaveBeenCalledExactlyOnceWith(JOBS_URL);
    expect(mocks.boss.start).toHaveBeenCalledTimes(1);
    expect(mocks.boss.send).toHaveBeenCalledExactlyOnceWith('billing.sweep', null, { retryLimit: 0 });
    expect(mocks.boss.stop).toHaveBeenCalledTimes(1);
    const [started] = mocks.boss.start.mock.invocationCallOrder;
    const [sent] = mocks.boss.send.mock.invocationCallOrder;
    const [stopped] = mocks.boss.stop.mock.invocationCallOrder;
    expect(started!).toBeLessThan(sent!);
    expect(sent!).toBeLessThan(stopped!);
    expect(out).toContain('billing.sweep');
    expect(out).toContain(JOB_ID);
    expectNoValues(env, out, err);
  });

  it.each([
    ['auth.cleanupLoginFailures', {}],
    ['modules.trialReminders', { retryLimit: 0 }],
    ['billing.events.retry', {}],
    ['billing.sweep', { retryLimit: 0 }],
    ['shops.closeInactiveTrials', { retryLimit: 0 }],
    ['invoicing.pollStatus', { retryLimit: 0 }],
    ['exports.cleanup', {}],
    ['audit.redactIps', {}],
  ])(
    'ADM-013 OPS-031 OPS-023: la coda pianificata %s si accoda senza dati, con le opzioni della sua pianificazione (%j), ed esce con 0',
    async (queue, options) => {
      const { code, out } = await jobsSend([queue]);
      expect(code).toBe(0);
      expect(mocks.boss.send).toHaveBeenCalledExactlyOnceWith(queue, null, options);
      expect(mocks.boss.stop).toHaveBeenCalledTimes(1);
      expect(out).toContain(queue);
      expect(out).toContain(JOB_ID);
    },
  );

  it('ADM-013: se l’accodamento non riesce esce con 1, ferma comunque l’istanza e non scrive l’indirizzo, nemmeno quando il messaggio dell’errore lo contiene', async () => {
    const env = envWithJobs();
    mocks.boss.send.mockRejectedValueOnce(new Error(`connessione non riuscita a ${JOBS_URL}`));
    const { code, out, err } = await jobsSend(['shops.closeInactiveTrials'], env);
    expect(code).toBe(1);
    expect(mocks.boss.stop).toHaveBeenCalledTimes(1);
    expect(err).toMatch(/\S/);
    expectNoValues(env, out, err);
  });

  it('ADM-013: se l’avvio di pg-boss non riesce esce con 1 senza accodare, ferma comunque l’istanza e non scrive l’indirizzo', async () => {
    const env = envWithJobs();
    mocks.boss.start.mockRejectedValueOnce(new Error(`connect ECONNREFUSED ${JOBS_URL}`));
    const { code, out, err } = await jobsSend(['billing.sweep'], env);
    expect(code).toBe(1);
    expect(mocks.boss.send).not.toHaveBeenCalled();
    expect(mocks.boss.stop).toHaveBeenCalledTimes(1);
    expectNoValues(env, out, err);
  });

  it('ADM-013: se send() non restituisce l’id del lavoro (null) esce con 1 e ferma l’istanza', async () => {
    mocks.boss.send.mockResolvedValueOnce(null);
    const { code, err } = await jobsSend(['billing.sweep']);
    expect(code).toBe(1);
    expect(err).toMatch(/\S/);
    expect(mocks.boss.stop).toHaveBeenCalledTimes(1);
  });
});

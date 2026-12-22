import { afterAll, describe, expect, it } from 'vitest';
import { command } from '@/cli/commands/jobs-send';
import { type CliIo, runCli } from '@/cli/run';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import { validCliEnv } from '../../fixtures/env';

// Il comando jobs:send <coda> sul database dei test (07, riga di ADM-T03: serve al collaudo C26 per lanciare a mano
// shops.closeInactiveTrials, ADM-013; nota di BIL-T09 su shops.purge, BIL-013; note del piano di ADM-T03 (8) e della
// fase test (e) e (f), 17/12/2026). Il comando si esegue nello stesso processo con runCli e l'ambiente del CLI dei test
// (DATABASE_OWNER_URL del proprietario e DATABASE_JOBS_URL di app_jobs): crea un'istanza pg-boss come quella dell'app
// (createAppBoss, supervise e schedule spenti), la avvia, accoda un lavoro senza dati con le opzioni della
// pianificazione della coda (billing.sweep ha retryLimit 0) e la ferma, stampando la coda e l'id del lavoro; esce con
// 0. Una coda sconosciuta, una coda che esiste ma non è pianificata (billing.sync ed exports.build, che hanno bisogno
// di dati) e shops.purge sono rifiutate con l'uscita 2 senza scrivere nulla (exports.cleanup è pianificata da OPS-T08:
// si accoda a mano, prova unitaria). Le
// prove senza connessioni (uso, codici, opzioni) stanno nei test unitari. Le righe create si cancellano alla fine; gli
// altri file accodano in parallelo lavori con dati sulle stesse code, quindi un invio rifiutato si riconosce da una riga
// senza dati creata dopo l'inizio della prova. In fase test il comando è ancora il segnaposto di FON-T06 (uscita 64): le
// prove falliscono sul codice di uscita.

const NAME = 'jobs:send';
const jobs = () => rolePool('jobs');
const createdJobs: string[] = [];

afterAll(async () => {
  if (createdJobs.length > 0) {
    await jobs().query('DELETE FROM pgboss.job WHERE id = ANY($1::uuid[])', [createdJobs]);
  }
  await closeRolePools();
});

/** Esegue `jobs:send <argomenti>` con runCli e l'ambiente del CLI dei test. */
async function run(args: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const env = {
    ...validCliEnv(),
    DATABASE_OWNER_URL: testDatabaseUrl('owner'),
    DATABASE_JOBS_URL: testDatabaseUrl('jobs'),
  };
  const code = await runCli([NAME, ...args], env, { [NAME]: command }, io);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

interface JobRow {
  id: string;
  state: string;
  data: unknown;
  retry_limit: number;
}

/** I lavori della coda in pgboss.job (connessione di app_jobs). */
async function jobsOf(name: string): Promise<JobRow[]> {
  const result = await jobs().query<JobRow>(
    'SELECT id::text AS id, state::text AS state, data, retry_limit FROM pgboss.job WHERE name = $1',
    [name],
  );
  return result.rows;
}

/** I lavori senza dati della coda creati dall'istante dato. */
async function emptyJobsSince(name: string, since: Date): Promise<string[]> {
  const result = await jobs().query<{ id: string }>(
    `SELECT id::text AS id FROM pgboss.job
      WHERE name = $1 AND created_on >= $2 AND (data IS NULL OR data = 'null'::jsonb OR data = '{}'::jsonb)`,
    [name, since],
  );
  return result.rows.map((row) => row.id);
}

async function databaseNow(): Promise<Date> {
  return (await jobs().query<{ now: Date }>('SELECT now() AS now')).rows[0]!.now;
}

describe('jobs:send (ADM-013, BIL-013)', () => {
  it('ADM-013: jobs:send billing.sweep accoda un lavoro senza dati: uscita 0, una riga created in pgboss.job per quella coda con retry_limit 0, e coda e id del lavoro sullo standard output', async () => {
    const before = new Set((await jobsOf('billing.sweep')).map((row) => row.id));
    const result = await run(['billing.sweep']);
    const fresh = (await jobsOf('billing.sweep')).filter((row) => !before.has(row.id));
    createdJobs.push(...fresh.map((row) => row.id));

    expect(result.code, result.err).toBe(0);
    expect(fresh).toEqual([{ id: expect.any(String), state: 'created', data: null, retry_limit: 0 }]);
    expect(result.out).toContain('billing.sweep');
    expect(result.out).toContain(fresh[0]!.id);
  });

  it.each([
    ['una coda sconosciuta', 'nome-sconosciuto'],
    ['shops.purge (nota di BIL-T09)', 'shops.purge'],
    ['una coda non pianificata che vuole dati', 'billing.sync'],
    ['una coda non pianificata che vuole dati (exports.build)', 'exports.build'],
  ] as const)('ADM-013 BIL-013: jobs:send con %s esce con 2 senza scrivere nulla', async (_label, queue) => {
    const since = await databaseNow();
    const result = await run([queue]);
    const written = await emptyJobsSince(queue, since);
    createdJobs.push(...written);

    expect(result.code).toBe(2);
    expect(result.err).not.toBe('');
    expect(written, 'nessun lavoro senza dati nella coda').toEqual([]);
  });
});

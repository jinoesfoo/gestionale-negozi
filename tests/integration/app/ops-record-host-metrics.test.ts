import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { command as recordHostMetricsCommand, insertHostMetric } from '@/cli/commands/ops-record-host-metrics';
import { type CliCommand, type CliIo, runCli } from '@/cli/run';
import { createOwnerConnection } from '@/server/db/owner-client';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import { type TestEnv, validCliEnv } from '../../fixtures/env';

// ops:record-host-metrics <disk_pct> <mem_pct> sul database (08, riga di OPS-T04 e note del piano, «Metriche
// dell'host»; OPS-010, il controllo del disco), sul modello di ops-cli.test.ts. Lo chiama ogni 5 minuti
// infra/scripts/host-metrics.sh, dal timer host-metrics, con `dc run … migrate node dist/cli.js`. Si esegue in due modi:
// - nello stesso processo, con il `command` del file eseguito da runCli come fa il CLI;
// - come processo figlio, come il CLI vero: `node --import tsx src/cli.ts ops:record-host-metrics …` con il solo
//   ambiente del CLI (validCliEnv() con l'indirizzo del proprietario dei test).
// Con un uso giusto scrive con il proprietario una riga di ops_host_metrics, recorded_at = now() della transazione,
// stampa «Registrato: disco <d>%, memoria <m>%.» ed esce con 0; insertHostMetric(db, { diskPct, memPct }), esportata
// dal file del comando, scrive la riga con la connessione ricevuta. Un uso sbagliato (un valore fuori da 0–100, un
// argomento che manca) esce con 2 e non scrive niente.
// La tabella è condivisa con le altre prove, che girano in parallelo (ops-status.test.ts vi scrive righe dal 2999 e
// righe con now(); le prove del controllo approfondito ne scrivono altre): le righe di questo file si riconoscono
// dall'intervallo di tempo della prova e dai valori, e si cancellano alla fine. In fase test il comando è ancora il
// segnaposto di FON-T06 (codice 64) e insertHostMetric non esiste.

const owner = () => rolePool('owner');
const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const NAME = 'ops:record-host-metrics';
const CHILD_TIMEOUT_MS = 40_000;
const CHILD_TEST_TIMEOUT_MS = 90_000;
const NOT_EXPECTED = ['rifiutato', 'Comando sconosciuto', 'non ancora disponibile'];

/** Gli intervalli di tempo delle prove, con i valori scritti: le righe dentro si cancellano alla fine. */
const windows: { from: Date; to: Date; disk: number; mem: number }[] = [];

afterAll(async () => {
  for (const window of windows) {
    await owner().query(
      `DELETE FROM public.ops_host_metrics
        WHERE recorded_at BETWEEN $1 AND $2 AND disk_used_pct = $3 AND mem_used_pct = $4`,
      [window.from, window.to, window.disk, window.mem],
    );
  }
  await closeRolePools();
});

function cliEnv(): TestEnv {
  return { ...validCliEnv(), DATABASE_OWNER_URL: testDatabaseUrl('owner') };
}

interface Run {
  code: number | null;
  out: string;
  err: string;
}

/** `node --import tsx src/cli.ts ops:record-host-metrics <argomenti>` dalla cartella del progetto. */
function runChild(args: readonly string[]): Run {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', NAME, ...args], {
    cwd: ROOT,
    env: cliEnv() as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: CHILD_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  expect(result.signal, `il comando è stato interrotto; stderr: ${result.stderr}`).toBeNull();
  return { code: result.status, out: result.stdout, err: result.stderr };
}

/** Il comando nello stesso processo, con runCli e le uscite in memoria. */
async function runInProcess(command: CliCommand, args: readonly string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const code = await runCli([NAME, ...args], cliEnv(), { [NAME]: command }, io);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** Il codice d'uscita atteso, e nessun testo dei rifiuti di runCli o dei segnaposto. */
function expectExit(run: Run, code: number): void {
  expect(run.code, `stdout: ${run.out}\nstderr: ${run.err}`).toBe(code);
  for (const text of NOT_EXPECTED) expect(`${run.out}\n${run.err}`).not.toContain(text);
}

/** L'ora del database. */
async function dbNow(): Promise<Date> {
  const result = await owner().query<{ now: Date }>('SELECT clock_timestamp() AS now');
  return result.rows[0]!.now;
}

interface MetricRow {
  recorded_at: Date;
  disk_used_pct: number;
  mem_used_pct: number;
}

/** Le righe con quei valori scritte fra `from` e `to`. */
async function rowsBetween(from: Date, to: Date, disk: number, mem: number): Promise<MetricRow[]> {
  const result = await owner().query<MetricRow>(
    `SELECT recorded_at, disk_used_pct, mem_used_pct
       FROM public.ops_host_metrics
      WHERE recorded_at BETWEEN $1 AND $2 AND disk_used_pct = $3 AND mem_used_pct = $4`,
    [from, to, disk, mem],
  );
  return result.rows;
}

/** Esegue `run` e restituisce le righe con quei valori scritte nel frattempo (l'intervallo si cancella alla fine). */
async function rowsWrittenBy(
  disk: number,
  mem: number,
  run: () => Run | Promise<Run>,
): Promise<{ run: Run; rows: MetricRow[] }> {
  const from = await dbNow();
  const result = await run();
  const to = await dbNow();
  windows.push({ from, to, disk, mem });
  return { run: result, rows: await rowsBetween(from, to, disk, mem) };
}

describe('ops:record-host-metrics sul database', () => {
  it('OPS-010: `ops:record-host-metrics 85 40` scrive una riga di ops_host_metrics con disk_used_pct = 85 e mem_used_pct = 40, all’ora della scrittura; stampa «Registrato: disco 85%, memoria 40%.» ed esce con 0', async () => {
    const { run, rows } = await rowsWrittenBy(85, 40, () => runInProcess(recordHostMetricsCommand, ['85', '40']));
    expectExit(run, 0);
    expect(run.out).toBe('Registrato: disco 85%, memoria 40%.');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ disk_used_pct: 85, mem_used_pct: 40 });
  });

  it(
    'OPS-010: come processo figlio, come lo lancia host-metrics.sh, `ops:record-host-metrics 85 40` scrive la riga ed esce con 0',
    async () => {
      const { run, rows } = await rowsWrittenBy(85, 40, () => runChild(['85', '40']));
      expectExit(run, 0);
      expect(run.out.trim()).toBe('Registrato: disco 85%, memoria 40%.');
      expect(rows).toHaveLength(1);
    },
    CHILD_TEST_TIMEOUT_MS,
  );

  it.each<[label: string, args: string[], disk: number, mem: number]>([
    ['101 40 (il disco oltre 100)', ['101', '40'], 101, 40],
    ['85 101 (la memoria oltre 100)', ['85', '101'], 85, 101],
    ['85 (un argomento solo)', ['85'], 85, 40],
  ])(
    'OPS-010: `ops:record-host-metrics %s` è rifiutato: esce con 2 e non scrive nessuna riga',
    async (_label, args, disk, mem) => {
      const from = await dbNow();
      const run = await runInProcess(recordHostMetricsCommand, args);
      const to = await dbNow();
      expect(run.code, `stdout: ${run.out}\nstderr: ${run.err}`).toBe(2);
      expect(run.err).toContain(`Uso: ${NAME}`);
      const written = await owner().query<{ n: number }>(
        'SELECT count(*)::int AS n FROM public.ops_host_metrics WHERE recorded_at BETWEEN $1 AND $2 AND disk_used_pct = $3 AND mem_used_pct = $4',
        [from, to, Math.min(disk, 100), Math.min(mem, 100)],
      );
      expect(written.rows[0]!.n).toBe(0);
    },
  );

  it('OPS-010: insertHostMetric scrive la riga con la connessione ricevuta, con recorded_at = now() della transazione', async () => {
    const connection = createOwnerConnection(testDatabaseUrl('owner'));
    try {
      const { rows } = await rowsWrittenBy(81, 7, async () => {
        await insertHostMetric(connection.db, { diskPct: 81, memPct: 7 });
        return { code: 0, out: '', err: '' };
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ disk_used_pct: 81, mem_used_pct: 7 });
    } finally {
      await connection.close();
    }
  });
});

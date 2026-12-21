import { spawnSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { command as recordBackupCommand } from '@/cli/commands/ops-record-backup';
import { command as recordRestoreTestCommand } from '@/cli/commands/ops-record-restore-test';
import { command as rowCountsCommand, readRowCounts } from '@/cli/commands/ops-row-counts';
import { type CliCommand, type CliIo, runCli } from '@/cli/run';
import { createOwnerConnection } from '@/server/db/owner-client';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import { type TestEnv, validCliEnv } from '../../fixtures/env';

// I comandi ops:record-backup, ops:record-restore-test e ops:row-counts sul database (08 OPS-003, OPS-004, OPS-008;
// §pgBackRest, «Pianificazione», «Copia specchio» e «Prova di ripristino mensile»; OPS-T01b, note del piano), sul
// modello di admin-cli.test.ts. Si eseguono in due modi:
// - come processo figlio, come il CLI vero: `node --import tsx src/cli.ts <comando> …` con spawnSync e il solo ambiente
//   del CLI (validCliEnv() con l'indirizzo del proprietario dei test), più SSH_ORIGINAL_COMMAND per la forma
//   --args-from-env, come la passa `docker compose run -e SSH_ORIGINAL_COMMAND` del comando forzato;
// - nello stesso processo, con il `command` del file eseguito da runCli come fa il CLI.
// ops:record-backup e ops:record-restore-test scrivono una riga di ops_backup_runs con il proprietario: kind, ok,
// size_bytes e message come dagli argomenti, finished_at = now() della transazione e started_at = finished_at meno
// --duration-s (senza durata le due ore coincidono); stampano «Registrato: <kind> riuscito.» o «… fallito.» ed escono
// con 0. Un uso sbagliato esce con 2 e non scrive niente. ops:row-counts legge in una transazione del proprietario in
// sola lettura e REPEATABLE READ l'ora (now()) e i conteggi di shops, "user", memberships, subscriptions e audit_log, e
// stampa sei righe: «ora: <ISO 8601 in UTC>» e «<tabella>: <n>» nell'ordine delle cinque tabelle. readRowCounts(tx),
// esportata dal file del comando, dà { at, counts } dalla transazione ricevuta.
// La tabella è condivisa con le altre prove, che girano in parallelo (ops-status.test.ts vi scrive righe dal 2999): le
// righe di questo file si riconoscono da valori unici (size_bytes, message) e si cancellano alla fine; per lo stesso
// motivo i conteggi si confrontano dentro una sola transazione. In fase test i comandi sono ancora i segnaposto di
// FON-T06 (codice 64) e readRowCounts non esiste.

const owner = () => rolePool('owner');
const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const CHILD_TIMEOUT_MS = 40_000;
const CHILD_TEST_TIMEOUT_MS = 90_000;
const NOT_EXPECTED = ['rifiutato', 'Comando sconosciuto', 'non ancora disponibile'];
const TABLES = ['shops', 'user', 'memberships', 'subscriptions', 'audit_log'] as const;

/** I valori unici delle righe scritte da questo file: si cancellano alla fine. */
const createdBytes: string[] = [];
const createdMessages: string[] = [];

afterAll(async () => {
  await owner().query(
    'DELETE FROM public.ops_backup_runs WHERE size_bytes = ANY($1::bigint[]) OR message = ANY($2::text[])',
    [createdBytes, createdMessages],
  );
  await closeRolePools();
});

/** Una dimensione unica, che riconosce la riga scritta da una prova. */
function uniqueBytes(): string {
  const bytes = String(randomInt(1_000_000_000_000, 2 ** 47));
  createdBytes.push(bytes);
  return bytes;
}

/** Un messaggio unico, che riconosce la riga scritta da una prova. */
function uniqueMessage(text: string): string {
  const message = `${text} (prova ${randomUUID()})`;
  createdMessages.push(message);
  return message;
}

/** Un numero di oggetti unico: il messaggio «oggetti: <n>» riconosce la riga. */
function uniqueObjects(): string {
  const objects = String(randomInt(1_000_000_000, 2 ** 47));
  createdMessages.push(`oggetti: ${objects}`);
  return objects;
}

function cliEnv(): TestEnv {
  return { ...validCliEnv(), DATABASE_OWNER_URL: testDatabaseUrl('owner') };
}

interface Run {
  code: number | null;
  out: string;
  err: string;
}

/** `node --import tsx src/cli.ts <comando> <argomenti>` dalla cartella del progetto, con le variabili in più. */
function runChild(name: string, args: readonly string[], extraEnv: TestEnv = {}): Run {
  const env = { ...cliEnv(), ...extraEnv };
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', name, ...args], {
    cwd: ROOT,
    env: env as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: CHILD_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  expect(result.signal, `il comando è stato interrotto; stderr: ${result.stderr}`).toBeNull();
  return { code: result.status, out: result.stdout, err: result.stderr };
}

/** Il comando nello stesso processo, con runCli e le uscite in memoria. */
async function runInProcess(name: string, command: CliCommand, args: readonly string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const code = await runCli([name, ...args], cliEnv(), { [name]: command }, io);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** Il codice d'uscita atteso, e nessun testo dei rifiuti di runCli o dei segnaposto. */
function expectExit(run: Run, code: number): void {
  expect(run.code, `stdout: ${run.out}\nstderr: ${run.err}`).toBe(code);
  for (const text of NOT_EXPECTED) expect(`${run.out}\n${run.err}`).not.toContain(text);
}

interface RunRow {
  kind: string;
  ok: boolean;
  size_bytes: string | null;
  message: string | null;
  /** finished_at − started_at, in secondi. */
  duration: number;
  finished_at: Date;
}

/** Le righe di ops_backup_runs con quella dimensione o con quel messaggio. */
async function rowsWith(marker: { bytes?: string; message?: string }): Promise<RunRow[]> {
  const result = await owner().query<RunRow>(
    `SELECT kind, ok, size_bytes::text AS size_bytes, message,
            extract(epoch FROM finished_at - started_at)::float8 AS duration, finished_at
       FROM public.ops_backup_runs
      WHERE size_bytes = $1::bigint OR message = $2`,
    [marker.bytes ?? null, marker.message ?? null],
  );
  return result.rows;
}

/** L'ora del database, per controllare che finished_at sia l'ora della scrittura. */
async function dbNow(): Promise<Date> {
  const result = await owner().query<{ now: Date }>('SELECT clock_timestamp() AS now');
  return result.rows[0]!.now;
}

/** Esegue `run` e controlla che la sola riga col segno sia stata scritta fra prima e dopo; la restituisce. */
async function writtenRow(
  marker: { bytes?: string; message?: string },
  run: () => Run | Promise<Run>,
): Promise<{ run: Run; row: RunRow }> {
  const before = await dbNow();
  const result = await run();
  const after = await dbNow();
  const rows = await rowsWith(marker);
  expect(rows, `stdout: ${result.out}\nstderr: ${result.err}`).toHaveLength(1);
  const row = rows[0]!;
  expect(row.finished_at.getTime()).toBeGreaterThanOrEqual(before.getTime());
  expect(row.finished_at.getTime()).toBeLessThanOrEqual(after.getTime());
  return { run: result, row };
}

// --- ops:record-backup, forma normale ----------------------------------------------------------------------------------

describe('ops:record-backup, forma normale (backup.sh e prova mensile)', () => {
  it('OPS-003: la registrazione di un backup riuscito di backup.sh scrive una riga full riuscita con durata e dimensione; stampa «Registrato: full riuscito.» ed esce con 0', async () => {
    const bytes = uniqueBytes();
    const { run, row } = await writtenRow({ bytes }, () =>
      runInProcess('ops:record-backup', recordBackupCommand, [
        '--kind',
        'full',
        '--ok',
        '--duration-s',
        '1234',
        '--size-bytes',
        bytes,
      ]),
    );
    expectExit(run, 0);
    expect(run.out).toBe('Registrato: full riuscito.');
    expect(row).toMatchObject({ kind: 'full', ok: true, size_bytes: bytes, message: null, duration: 1234 });
  });

  it(
    'OPS-003: la registrazione di un backup fallito di backup.sh, come processo figlio, scrive una riga diff fallita con durata e messaggio, senza dimensione',
    async () => {
      const message = uniqueMessage('pgbackrest backup terminato con codice 55');
      const { run, row } = await writtenRow({ message }, () =>
        runChild('ops:record-backup', ['--kind', 'diff', '--failed', '--duration-s', '7', '--message', message]),
      );
      expectExit(run, 0);
      expect(run.out.trim()).toBe('Registrato: diff fallito.');
      expect(row).toMatchObject({ kind: 'diff', ok: false, size_bytes: null, message, duration: 7 });
    },
    CHILD_TEST_TIMEOUT_MS,
  );

  it('OPS-008: la verifica mensile dello specchio (--kind mirror_check --ok --message) scrive una riga mirror_check senza durata: started_at e finished_at coincidono', async () => {
    const message = uniqueMessage('rclone check --one-way riuscito');
    const { run, row } = await writtenRow({ message }, () =>
      runInProcess('ops:record-backup', recordBackupCommand, ['--kind', 'mirror_check', '--ok', '--message', message]),
    );
    expectExit(run, 0);
    expect(run.out).toBe('Registrato: mirror_check riuscito.');
    expect(row).toMatchObject({ kind: 'mirror_check', ok: true, size_bytes: null, message, duration: 0 });
  });

  it('OPS-003: un uso sbagliato (--size-bytes non numerico) esce con 2 e non scrive niente', async () => {
    const message = uniqueMessage('non deve essere scritto');
    const run = await runInProcess('ops:record-backup', recordBackupCommand, [
      '--kind',
      'full',
      '--ok',
      '--size-bytes',
      'abc',
      '--message',
      message,
    ]);
    expect(run.code, run.err).toBe(2);
    expect(await rowsWith({ message })).toEqual([]);
  });
});

// --- ops:record-backup, forma --args-from-env --------------------------------------------------------------------------

const FROM_ENV = ['--kind', 'mirror', '--args-from-env', 'SSH_ORIGINAL_COMMAND'];

describe('ops:record-backup --kind mirror --args-from-env SSH_ORIGINAL_COMMAND (comando forzato della copia specchio)', () => {
  it(
    'OPS-008: con SSH_ORIGINAL_COMMAND «--ok true --duration-s 95 --bytes <n> --objects 42» scrive una riga mirror riuscita con durata 95, size_bytes <n> e messaggio «oggetti: 42»',
    async () => {
      const bytes = uniqueBytes();
      const { run, row } = await writtenRow({ bytes }, () =>
        runChild('ops:record-backup', FROM_ENV, {
          SSH_ORIGINAL_COMMAND: `--ok true --duration-s 95 --bytes ${bytes} --objects 42`,
        }),
      );
      expectExit(run, 0);
      expect(run.out.trim()).toBe('Registrato: mirror riuscito.');
      expect(row).toMatchObject({ kind: 'mirror', ok: true, size_bytes: bytes, message: 'oggetti: 42', duration: 95 });
    },
    CHILD_TEST_TIMEOUT_MS,
  );

  it(
    'OPS-008: con SSH_ORIGINAL_COMMAND «--ok false --duration-s 30 --objects <n>» scrive una riga mirror fallita',
    async () => {
      const objects = uniqueObjects();
      const { run, row } = await writtenRow({ message: `oggetti: ${objects}` }, () =>
        runChild('ops:record-backup', FROM_ENV, {
          SSH_ORIGINAL_COMMAND: `--ok false --duration-s 30 --objects ${objects}`,
        }),
      );
      expectExit(run, 0);
      expect(run.out.trim()).toBe('Registrato: mirror fallito.');
      expect(row).toMatchObject({ kind: 'mirror', ok: false, size_bytes: null, duration: 30 });
    },
    CHILD_TEST_TIMEOUT_MS,
  );

  it.each<[label: string, value: (bytes: string, objects: string) => string]>([
    ['--kind full', (bytes) => `--kind full --ok true --bytes ${bytes}`],
    ['--message', (bytes) => `--ok true --message prova --bytes ${bytes}`],
    ['un’opzione sconosciuta', (bytes) => `--ok true --sconosciuta 1 --bytes ${bytes}`],
    ['un valore non numerico in --bytes', (_bytes, objects) => `--ok true --objects ${objects} --bytes abc`],
  ])(
    'OPS-008: con %s nella variabile esce con 2, con la riga Uso su stderr, e non scrive niente',
    async (_label, value) => {
      const bytes = uniqueBytes();
      const objects = uniqueObjects();
      const run = runChild('ops:record-backup', FROM_ENV, { SSH_ORIGINAL_COMMAND: value(bytes, objects) });
      expect(run.code, run.err).toBe(2);
      expect(run.err).toMatch(/^Uso: ops:record-backup /m);
      expect(await rowsWith({ bytes, message: `oggetti: ${objects}` })).toEqual([]);
    },
    CHILD_TEST_TIMEOUT_MS,
  );

  it(
    'OPS-008: senza SSH_ORIGINAL_COMMAND (collegamento senza comando) esce con 2',
    () => {
      const run = runChild('ops:record-backup', FROM_ENV);
      expect(run.code, run.err).toBe(2);
      expect(run.err).toMatch(/^Uso: ops:record-backup /m);
    },
    CHILD_TEST_TIMEOUT_MS,
  );
});

// --- ops:record-restore-test -----------------------------------------------------------------------------------------

describe('ops:record-restore-test', () => {
  it('OPS-004: --ok --note scrive una riga restore_test riuscita con la nota nel messaggio, senza durata né dimensione; stampa «Registrato: restore_test riuscito.»', async () => {
    const note = uniqueMessage('Prova di ripristino: conteggi uguali, durata 40 minuti');
    const { run, row } = await writtenRow({ message: note }, () =>
      runInProcess('ops:record-restore-test', recordRestoreTestCommand, ['--ok', '--note', note]),
    );
    expectExit(run, 0);
    expect(run.out).toBe('Registrato: restore_test riuscito.');
    expect(row).toMatchObject({ kind: 'restore_test', ok: true, size_bytes: null, message: note, duration: 0 });
  });

  it(
    'OPS-004: --failed --note, come processo figlio, scrive una riga restore_test fallita',
    async () => {
      const note = uniqueMessage('Prova di ripristino fallita: conteggi diversi');
      const { run, row } = await writtenRow({ message: note }, () =>
        runChild('ops:record-restore-test', ['--failed', '--note', note]),
      );
      expectExit(run, 0);
      expect(run.out.trim()).toBe('Registrato: restore_test fallito.');
      expect(row).toMatchObject({ kind: 'restore_test', ok: false, message: note });
    },
    CHILD_TEST_TIMEOUT_MS,
  );
});

// --- ops:row-counts ----------------------------------------------------------------------------------------------------

/** Le sei righe di ops:row-counts: l'ora in UTC, poi le cinque tabelle nell'ordine, con numeri interi. */
function expectCountsOutput(out: string): void {
  const lines = out.trim().split('\n');
  expect(lines, out).toHaveLength(6);
  const time = /^ora: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)$/.exec(lines[0] ?? '');
  expect(time, `prima riga: ${lines[0]}`).not.toBeNull();
  const at = Date.parse(time?.[1] ?? '');
  expect(Math.abs(at - Date.now()), 'l’ora stampata è quella della lettura').toBeLessThan(120_000);
  TABLES.forEach((table, index) => {
    expect(lines[index + 1], `riga di ${table}`).toMatch(new RegExp(`^${table}: \\d+$`));
  });
}

describe('ops:row-counts', () => {
  it('OPS-004: readRowCounts legge, nella transazione ricevuta, now() e i conteggi delle cinque tabelle: uguali a quelli letti nella stessa transazione REPEATABLE READ', async () => {
    const connection = createOwnerConnection(testDatabaseUrl('owner'));
    try {
      await connection.db.transaction(
        async (tx) => {
          const result = await readRowCounts(tx);
          const raw = await tx.execute<Record<string, unknown>>(sql`
            SELECT now() AS at,
                   (SELECT count(*) FROM public.shops)::int AS shops,
                   (SELECT count(*) FROM public."user")::int AS "user",
                   (SELECT count(*) FROM public.memberships)::int AS memberships,
                   (SELECT count(*) FROM public.subscriptions)::int AS subscriptions,
                   (SELECT count(*) FROM public.audit_log)::int AS audit_log`);
          const expected = raw.rows[0]!;
          // La sessione node-postgres di drizzle restituisce timestamptz come testo anche con execute: lo si converte.
          expect(result.at.getTime()).toBe(new Date(String(expected.at)).getTime());
          expect(result.counts).toEqual({
            shops: expected.shops,
            user: expected.user,
            memberships: expected.memberships,
            subscriptions: expected.subscriptions,
            audit_log: expected.audit_log,
          });
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    } finally {
      await connection.close();
    }
  });

  it('OPS-004: nello stesso processo esce con 0 e stampa l’ora e i cinque conteggi, nell’ordine', async () => {
    const run = await runInProcess('ops:row-counts', rowCountsCommand, []);
    expectExit(run, 0);
    expectCountsOutput(run.out);
  });

  it(
    'OPS-004: come processo figlio (node dist/cli.js ops:row-counts in produzione) esce con 0 e stampa l’ora e i cinque conteggi',
    () => {
      const run = runChild('ops:row-counts', []);
      expectExit(run, 0);
      expectCountsOutput(run.out);
    },
    CHILD_TEST_TIMEOUT_MS,
  );
});

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// infra/scripts/host-metrics.sh, lanciato ogni 5 minuti dal timer host-metrics su tutti e due i server (08, riga di
// OPS-T04 e note del piano, «Metriche dell'host»; OPS-010, il controllo del disco, che legge l'ultima riga di
// ops_host_metrics). Senza argomenti:
// - disco: `df --output=pcent <percorso>` (predefinito /var/lib/docker, dove stanno il database e i volumi; nei test
//   HOST_METRICS_PATH), la seconda riga senza spazi e senza «%»;
// - memoria: (MemTotal − MemAvailable) / MemTotal × 100 dal file meminfo (predefinito /proc/meminfo; nei test
//   HOST_METRICS_MEMINFO), arrotondata all'intero più vicino;
// - un valore che non si legge, o fuori da 0–100, è un errore («host-metrics.sh: errore: …» sugli errori, uscita 1),
//   senza nessuna chiamata a "$DC";
// - il blocco di /srv/app/dc come backup.sh: apre $DC_ROOT/dc.lock (DC_ROOT predefinita /srv/app) sul descrittore 9 e
//   ne aspetta il blocco con flock al più HOST_METRICS_LOCK_WAIT secondi (predefiniti 240, meno dei 5 minuti del
//   timer); se il blocco resta occupato scrive un avviso («host-metrics.sh: avviso: …») e termina con 0 senza chiamare
//   "$DC": la rilevazione si salta e si rifà al giro dopo;
// - con il blocco preso esporta DC_LOCKED=1 e chiama una volta sola, con il descrittore 9 aperto,
//   "$DC" run --rm --no-deps -T migrate node dist/cli.js ops:record-host-metrics <disco> <memoria>
//   (DC predefinita /srv/app/dc); se quella chiamata fallisce, un errore con il suo codice e l'uscita 1.
// Qui gira con `bash`, un dc e un df finti in una cartella temporanea (con uno spazio nel nome), un file meminfo finto e
// DC_ROOT nella cartella temporanea: niente Docker e niente database. Chi tiene il blocco è un processo a parte
// (`flock -o dc.lock sh -c 'echo pronto; …'`), come in backup-sh.test.ts. In fase test lo script non esiste.

const SCRIPT = fileURLToPath(new URL('../../../infra/scripts/host-metrics.sh', import.meta.url));

function firstExisting(...paths: string[]): string {
  const found = paths.find((path) => existsSync(path));
  if (found === undefined) throw new Error(`Nessuno di questi percorsi esiste: ${paths.join(', ')}`);
  return found;
}

const FLOCK = firstExisting('/usr/bin/flock', '/bin/flock');
const SUITE_OPTIONS = { timeout: 30_000 };
const HOLDER_READY_MS = 10_000;

const RECORD_ARGS = ['run', '--rm', '--no-deps', '-T', 'migrate', 'node', 'dist/cli.js', 'ops:record-host-metrics'];
const ERROR_START = 'host-metrics.sh: errore:';
const WARNING_START = 'host-metrics.sh: avviso:';
/** Il segno che chi teneva il blocco scrive prima di lasciarlo, nella cartella temporanea. */
const SIGN_FILE = 'segno-del-rilascio';
/** Che cosa vede il dc finto quando lo script tiene il blocco (i primi tre campi di ogni riga di dc-lock). */
const HELD = ['DC_LOCKED=1', 'fd9 su dc.lock', 'blocco occupato'];

/** Un meminfo come quello di Linux, con MemTotal e MemAvailable in kB. */
const meminfo = (totalKb: number, availableKb: number): string =>
  [
    `MemTotal:       ${totalKb} kB`,
    'MemFree:          123456 kB',
    `MemAvailable:   ${availableKb} kB`,
    'Buffers:           20480 kB',
    'Cached:          1048576 kB',
    'SwapTotal:             0 kB',
  ]
    .map((line) => `${line}\n`)
    .join('');

/** L'uscita di `df --output=pcent <percorso>`: l'intestazione, poi la percentuale allineata a destra. */
const dfOutput = (pcent: string): string => `Use%\n${pcent.padStart(4)}\n`;

/**
 * Il dc finto: aggiunge ogni chiamata a dc-calls (argomenti chiusi da \037, chiamata chiusa da \036) e a dc-lock che
 * cosa vede del blocco (DC_LOCKED, il file del descrittore 9, il blocco provato da un processo nuovo, il segno di chi
 * teneva il blocco), poi termina con record.code.
 */
function fakeDc(dir: string): string {
  return `#!/bin/sh
dir='${dir}'
{
  for arg in "$@"; do printf '%s\\037' "$arg"; done
  printf '\\036'
} >>"$dir/dc-calls"
if [ "\${DC_LOCKED+x}" = x ]; then locked="DC_LOCKED=$DC_LOCKED"; else locked='DC_LOCKED assente'; fi
if [ /dev/fd/9 -ef "$dir/dc.lock" ]; then
  fd9='fd9 su dc.lock'
elif [ -e /dev/fd/9 ]; then
  fd9='fd9 su un altro file'
else
  fd9='fd9 chiuso'
fi
if [ ! -e "$dir/dc.lock" ]; then
  lock='blocco assente'
else
  '${FLOCK}' -n "$dir/dc.lock" true
  case $? in
  0) lock='blocco libero' ;;
  1) lock='blocco occupato' ;;
  *) lock='flock non riuscito' ;;
  esac
fi
if [ -e "$dir/${SIGN_FILE}" ]; then sign='dopo il segno'; else sign='prima del segno'; fi
printf '%s\\037%s\\037%s\\037%s\\037\\036' "$locked" "$fd9" "$lock" "$sign" >>"$dir/dc-lock"
exit "$(cat "$dir/record.code")"
`;
}

/** Il df finto: aggiunge gli argomenti a df-calls, stampa df.out e termina con df.code. */
function fakeDf(dir: string): string {
  return `#!/bin/sh
dir='${dir}'
{
  for arg in "$@"; do printf '%s\\037' "$arg"; done
  printf '\\036'
} >>"$dir/df-calls"
cat "$dir/df.out"
exit "$(cat "$dir/df.code")"
`;
}

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

function readCalls(file: string): string[][] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\x1e')
    .slice(0, -1)
    .map((call) => call.split('\x1f').slice(0, -1));
}

const lines = (text: string): string[] => text.split('\n');

let root: string;
let binDir: string;
let dcPath: string;
let meminfoPath: string;
let holders: ChildProcess[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ops-t04-host-metrics-sh-'));
  if (root.includes("'")) throw new Error(`la cartella temporanea ha un apice nel nome: ${root}`);
  binDir = join(root, 'bin finti');
  mkdirSync(binDir);
  dcPath = join(binDir, 'dc');
  writeExecutable(dcPath, fakeDc(root));
  writeExecutable(join(binDir, 'df'), fakeDf(root));
  meminfoPath = join(root, 'meminfo finto');
});

afterEach(() => {
  for (const holder of holders) {
    if (holder.pid !== undefined && holder.exitCode === null && holder.signalCode === null) {
      try {
        process.kill(-holder.pid, 'SIGKILL');
      } catch {
        // Già terminato.
      }
    }
  }
  holders = [];
  rmSync(root, { recursive: true, force: true });
});

/** Un altro processo prende il blocco di `file` e lo tiene mentre esegue `script` (predefinito: 30 secondi). */
async function holdLock(file: string, script = 'exec /bin/sleep 30'): Promise<void> {
  const holder = spawn(FLOCK, ['-o', file, '/bin/sh', '-c', `echo pronto; ${script}`], {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
    env: { PATH: '/usr/bin:/bin' } as unknown as NodeJS.ProcessEnv,
  });
  holders.push(holder);
  await new Promise<void>((resolve, reject) => {
    let out = '';
    let err = '';
    const timer = setTimeout(
      () => reject(new Error(`chi tiene il blocco non ha scritto «pronto» entro ${HOLDER_READY_MS} ms: ${err}`)),
      HOLDER_READY_MS,
    );
    holder.stdout.setEncoding('utf8');
    holder.stderr.setEncoding('utf8');
    holder.stdout.on('data', (chunk: string) => {
      out += chunk;
      if (out.includes('pronto\n')) {
        clearTimeout(timer);
        resolve();
      }
    });
    holder.stderr.on('data', (chunk: string) => {
      err += chunk;
    });
    holder.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    holder.on('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`chi tiene il blocco è uscito prima di «pronto» (codice ${code}, segnale ${signal}): ${err}`));
    });
  });
}

interface Case {
  /** L'uscita di df (predefinita: 42%) e il suo codice (predefinito 0). */
  df?: { out: string; code?: number };
  /** Il contenuto del meminfo finto (predefinito: 8000000 kB in tutto, 2000000 disponibili, cioè 75%); null: manca. */
  meminfo?: string | null;
  /** Il codice di uscita del dc finto (predefinito 0). */
  recordCode?: number;
  /** Le variabili d'ambiente al posto di quelle predefinite dei test. */
  env?: Record<string, string>;
}

/** Esegue `bash infra/scripts/host-metrics.sh <args>` con il dc e il df finti e il caso dato. */
function runScript(testCase: Case = {}, args: string[] = []) {
  const df = testCase.df ?? { out: dfOutput('42%') };
  writeFileSync(join(root, 'df.out'), df.out);
  writeFileSync(join(root, 'df.code'), String(df.code ?? 0));
  const info = testCase.meminfo === undefined ? meminfo(8_000_000, 2_000_000) : testCase.meminfo;
  if (info !== null) writeFileSync(meminfoPath, info);
  writeFileSync(join(root, 'record.code'), String(testCase.recordCode ?? 0));
  const env: Record<string, string> = {
    PATH: `${binDir}:/usr/bin:/bin`,
    TMPDIR: tmpdir(),
    DC: dcPath,
    DC_ROOT: root,
    HOST_METRICS_PATH: '/srv/percorso di prova',
    HOST_METRICS_MEMINFO: meminfoPath,
    ...testCase.env,
  };
  const result = spawnSync('bash', [SCRIPT, ...args], {
    cwd: root,
    // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
    env: env as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: 25_000,
  });
  if (result.error) throw result.error;
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    dcCalls: readCalls(join(root, 'dc-calls')),
    dfCalls: readCalls(join(root, 'df-calls')),
    lockStates: readCalls(join(root, 'dc-lock')),
  };
}

const recordCall = (disk: number, mem: number): string[] => [...RECORD_ARGS, String(disk), String(mem)];

describe('host-metrics.sh: la rilevazione', SUITE_OPTIONS, () => {
  it('OPS-010: con df al 42% e la memoria al 75% chiama una volta sola `dc run --rm --no-deps -T migrate node dist/cli.js ops:record-host-metrics 42 75` e termina con 0', () => {
    const result = runScript();
    expect(result.status, result.stderr).toBe(0);
    expect(result.dcCalls).toEqual([recordCall(42, 75)]);
  });

  it('OPS-010: il disco si legge con `df --output=pcent <HOST_METRICS_PATH>`', () => {
    const result = runScript();
    expect(result.dfCalls).toEqual([['--output=pcent', '/srv/percorso di prova']]);
  });

  it.each<{ label: string; pcent: string; disk: number }>([
    { label: '0%', pcent: '0%', disk: 0 },
    { label: '81%', pcent: '81%', disk: 81 },
    { label: '100%', pcent: '100%', disk: 100 },
    { label: '7% con gli spazi davanti', pcent: '   7%', disk: 7 },
  ])('OPS-010: con df a $label registra il disco a $disk', ({ pcent, disk }) => {
    const result = runScript({ df: { out: `Use%\n${pcent}\n` } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.dcCalls).toEqual([recordCall(disk, 75)]);
  });

  it.each<{ label: string; total: number; available: number; mem: number }>([
    { label: 'tutta libera', total: 8_000_000, available: 8_000_000, mem: 0 },
    { label: 'tutta usata', total: 8_000_000, available: 0, mem: 100 },
    { label: 'al 64,6% (si arrotonda a 65)', total: 1_000_000, available: 354_000, mem: 65 },
    { label: 'al 64,4% (si arrotonda a 64)', total: 1_000_000, available: 356_000, mem: 64 },
    { label: 'di un server vero', total: 3_919_788, available: 2_822_008, mem: 28 },
  ])('OPS-010: con la memoria $label registra la memoria a $mem', ({ total, available, mem }) => {
    const result = runScript({ meminfo: meminfo(total, available) });
    expect(result.status, result.stderr).toBe(0);
    expect(result.dcCalls).toEqual([recordCall(42, mem)]);
  });

  it('OPS-010: la chiamata a dc ha DC_LOCKED=1 e il descrittore 9 aperto su dc.lock, con il blocco preso', () => {
    const result = runScript();
    expect(result.lockStates.map((state) => state.slice(0, 3))).toEqual([HELD]);
  });

  it('OPS-010: con DC, DC_ROOT, HOST_METRICS_PATH e HOST_METRICS_MEMINFO assenti valgono /srv/app/dc, /srv/app, /var/lib/docker e /proc/meminfo (letti dal testo dello script e, per df e meminfo, dall’esecuzione)', () => {
    const text = readFileSync(SCRIPT, 'utf8');
    expect(text).toMatch(/\$\{DC:-\/srv\/app\/dc\}/);
    expect(text).toMatch(/\$\{DC_ROOT:-\/srv\/app\}/);
    expect(text).toMatch(/\$\{HOST_METRICS_LOCK_WAIT:-240\}/);
    // df e meminfo predefiniti: il df finto riceve /var/lib/docker, e /proc/meminfo del computer dà un valore 0–100.
    const result = runScript({ env: { HOST_METRICS_PATH: '', HOST_METRICS_MEMINFO: '' } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.dfCalls).toEqual([['--output=pcent', '/var/lib/docker']]);
    expect(result.dcCalls).toHaveLength(1);
    const [call] = result.dcCalls;
    expect(call?.slice(0, -1)).toEqual([...RECORD_ARGS, '42']);
    expect(call?.at(-1)).toMatch(/^(?:\d|[1-9]\d|100)$/);
  });
});

describe('host-metrics.sh: valori che non si leggono', SUITE_OPTIONS, () => {
  it.each<[label: string, testCase: Case]>([
    ['df che termina con 1', { df: { out: '', code: 1 } }],
    ['df senza la riga del valore', { df: { out: 'Use%\n' } }],
    ['df con «-» (file system senza dati)', { df: { out: 'Use%\n   -\n' } }],
    ['df oltre 100', { df: { out: 'Use%\n101%\n' } }],
    ['df con un decimale', { df: { out: 'Use%\n42.5%\n' } }],
    ['df con due valori', { df: { out: 'Use%\n 42%\n 43%\n' } }],
    ['il meminfo che manca', { meminfo: null }],
    ['il meminfo senza MemAvailable', { meminfo: 'MemTotal:       8000000 kB\nMemFree:  100 kB\n' }],
    ['il meminfo senza MemTotal', { meminfo: 'MemFree:  100 kB\nMemAvailable:   2000000 kB\n' }],
    ['MemTotal a zero', { meminfo: meminfo(0, 0) }],
    ['MemAvailable più grande di MemTotal', { meminfo: meminfo(1_000_000, 2_000_000) }],
    ['MemTotal non numerico', { meminfo: 'MemTotal:       otto kB\nMemAvailable:   2000000 kB\n' }],
  ])('OPS-010: con %s scrive un errore e termina con 1, senza chiamare dc', (_label, testCase) => {
    const result = runScript(testCase);
    expect(result.status, result.stderr).toBe(1);
    expect(lines(result.stderr).some((line) => line.startsWith(ERROR_START))).toBe(true);
    expect(result.dcCalls).toEqual([]);
  });

  it('OPS-010: se ops:record-host-metrics termina con 1, scrive un errore con il codice e termina con 1', () => {
    const result = runScript({ recordCode: 1 });
    expect(result.status, result.stderr).toBe(1);
    expect(result.dcCalls).toEqual([recordCall(42, 75)]);
    expect(lines(result.stderr).some((line) => line.startsWith(ERROR_START) && line.includes('1'))).toBe(true);
  });

  it('OPS-010: con un argomento termina con 2, senza df né dc', () => {
    const result = runScript({}, ['adesso']);
    expect(result.status, result.stderr).toBe(2);
    expect(result.dfCalls).toEqual([]);
    expect(result.dcCalls).toEqual([]);
  });
});

describe('host-metrics.sh: il blocco di /srv/app/dc', SUITE_OPTIONS, () => {
  it('OPS-010: con il blocco occupato oltre HOST_METRICS_LOCK_WAIT scrive un avviso e termina con 0, senza chiamare dc', async () => {
    await holdLock(join(root, 'dc.lock'));
    const result = runScript({ env: { HOST_METRICS_LOCK_WAIT: '1' } });
    expect(result.status, result.stderr).toBe(0);
    expect(lines(`${result.stdout}\n${result.stderr}`).some((line) => line.startsWith(WARNING_START))).toBe(true);
    expect(result.dcCalls).toEqual([]);
  });

  it('OPS-010: con il blocco lasciato dopo un poco lo aspetta, lo prende e chiama dc dopo il rilascio', async () => {
    await holdLock(join(root, 'dc.lock'), `/bin/sleep 1; : >'${join(root, SIGN_FILE)}'`);
    const result = runScript({ env: { HOST_METRICS_LOCK_WAIT: '20' } });
    expect(result.status, result.stderr).toBe(0);
    expect(result.dcCalls).toEqual([recordCall(42, 75)]);
    expect(result.lockStates).toEqual([[...HELD, 'dopo il segno']]);
  });

  it('OPS-010: se dc.lock non si apre scrive un errore e termina con 1, senza chiamare dc', () => {
    const result = runScript({ env: { DC_ROOT: join(root, 'cartella che non esiste') } });
    expect(result.status, result.stderr).toBe(1);
    expect(lines(result.stderr).some((line) => line.startsWith(ERROR_START))).toBe(true);
    expect(result.dcCalls).toEqual([]);
  });
});

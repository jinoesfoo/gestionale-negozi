import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// infra/scripts/backup.sh full|diff, lanciato dai timer dei backup notturni (08 §pgBackRest, «Pianificazione con timer
// systemd»; 08 OPS-T01a, note del piano, «`backup.sh`»; OPS-002, OPS-003). Parla con Compose solo attraverso "$DC"
// (predefinito /srv/app/dc) e solo con quattro chiamate: `ps` per sapere se postgres è in esecuzione,
// `exec … pgbackrest-summary` per il riassunto del repository (con diff prima del backup, per il ripiego su full, e
// dopo ogni backup riuscito, per tipo e dimensione), `exec … timeout 330m pgbackrest … backup` (5 ore e 30 minuti: il
// timeout di GNU coreutils dell'immagine rifiuta «5h30m», correzione della fase codice del 26/11/2026) e
// `run --rm -T migrate node dist/cli.js ops:record-backup` per la registrazione, saltata con un avviso solo con il
// codice 64, riservato ai comandi del CLI non ancora scritti (01 FON-T06, nota 9). Qui gira con `bash` e un dc finto
// in una cartella temporanea: il dc finto scrive ogni chiamata e risponde come vuole il caso. Niente Docker, niente
// pgBackRest, niente rete; il percorso vero lo prova tests/infra/pgbackrest/run.sh (docs/verifiche/ops-t01a.md).
// Dal FON-T08 backup.sh prende anche il blocco di /srv/app/dc (01 FON-T08, note del piano, «Blocco» e D4;
// docs/due-postazioni.md, «Il server di test condiviso», punto 1): dopo il controllo dell'uso apre $DC_ROOT/dc.lock
// (DC_ROOT predefinita /srv/app; qui la cartella temporanea) sul descrittore 9 e aspetta il blocco con flock al più
// BACKUP_LOCK_WAIT secondi (predefiniti 1200, 20 minuti); allo scadere termina con 1 e un errore, senza chiamare "$DC".
// Ogni chiamata a "$DC" ha DC_LOCKED=1 e il descrittore 9 che tiene il blocco, così il dc vero non aspetta il blocco di
// backup.sh; un rilascio in corso lo fa aspettare. Il dc finto scrive anche che cosa vede del blocco a ogni chiamata;
// chi tiene il blocco è un processo a parte (`flock -o dc.lock sh -c 'echo pronto; …'`, nel suo gruppo di processi,
// fermato dopo ogni prova). Si controlla l'ordine (la prima chiamata a dc dopo il segno di chi lascia il blocco), non
// la durata. Due prove usano il dc vero (infra/scripts/dc, con deploy-env «test» in DC_ROOT) e nel PATH un docker finto
// che controlla e toglie gli undici argomenti globali di dc e passa gli altri al dc finto, che lì sta fuori dal PATH:
// backup.sh arriva in fondo senza fermarsi sul blocco che tiene già (01 FON-T08, note del piano, «Test», aggiunta della
// fase test del 30/11/2026).

const BACKUP_SH = fileURLToPath(new URL('../../../infra/scripts/backup.sh', import.meta.url));
/** Lo script vero di /srv/app/dc (FON-T06), che in fase codice di FON-T08 riceve il blocco. */
const DC_SCRIPT = fileURLToPath(new URL('../../../infra/scripts/dc', import.meta.url));

/** Il primo dei percorsi che esiste: i programmi veri, chiamati con il percorso intero. */
function firstExisting(...paths: string[]): string {
  const found = paths.find((path) => existsSync(path));
  if (found === undefined) throw new Error(`Nessuno di questi percorsi esiste: ${paths.join(', ')}`);
  return found;
}

const BASH = firstExisting('/usr/bin/bash', '/bin/bash');
const FLOCK = firstExisting('/usr/bin/flock', '/bin/flock');

/**
 * Le opzioni dei describe, che le loro prove ereditano: almeno il tempo massimo di un'esecuzione (15 s), perché sotto
 * carico il limite predefinito di Vitest (5 s) non basta.
 */
const SUITE_OPTIONS = { timeout: 30_000 };
/** Il tempo entro cui chi tiene il blocco deve scrivere «pronto». */
const HOLDER_READY_MS = 10_000;

// Le quattro chiamate ammesse: ps e il riassunto esatti, il backup e la registrazione con le parti variabili.
const PS_ARGS = ['ps', '--status', 'running', '--services'];
const SUMMARY_ARGS = ['exec', '-T', '-u', 'postgres', 'postgres', 'pgbackrest-summary'];
const BACKUP_ARGS_START = ['exec', '-T', '-u', 'postgres', 'postgres', 'timeout', '330m', 'pgbackrest'];
const RECORD_ARGS_START = ['run', '--rm', '-T', 'migrate', 'node', 'dist/cli.js', 'ops:record-backup'];

// Le righe di backup.sh.
const USAGE = 'backup.sh: uso: backup.sh full|diff';
const NOT_RUNNING = 'backup.sh: il servizio postgres non è in esecuzione: backup saltato';
const FALLBACK =
  'backup.sh: nessun backup completo nel repository: eseguo un backup completo al posto del differenziale';
const RECORD_SKIPPED = 'backup.sh: avviso: ops:record-backup non ancora disponibile (codice 64): registrazione saltata';
const psErrorLine = (code: number) => `backup.sh: errore: docker compose ps terminato con codice ${code}`;
const recordErrorLine = (code: number) => `backup.sh: errore: ops:record-backup terminato con codice ${code}`;
const RECORD_ERROR_START = 'backup.sh: errore: ops:record-backup';
const ERROR_START = 'backup.sh: errore:';

/**
 * Che cosa vede il dc finto quando backup.sh tiene il blocco: DC_LOCKED=1, il descrittore 9 aperto su dc.lock e il
 * blocco occupato per un processo nuovo (i primi tre campi di ogni riga di dc-lock).
 */
const HELD = ['DC_LOCKED=1', 'fd9 su dc.lock', 'blocco occupato'];
/** Il segno che chi teneva il blocco scrive prima di lasciarlo, nella cartella temporanea. */
const SIGN_FILE = 'segno-del-rilascio';

// Le righe riconoscibili del dc finto, per provare che le uscite di backup e registrazione arrivano al journal. Senza
// apici: stanno anche fra apici singoli nello script del dc finto.
const BACKUP_STDOUT = 'PROVA-BACKUP-STDOUT: riga di pgbackrest backup su stdout';
const BACKUP_STDERR = 'PROVA-BACKUP-STDERR: riga di pgbackrest backup su stderr';
const RECORD_STDOUT = 'PROVA-REGISTRAZIONE-STDOUT: riga di ops:record-backup su stdout';
const RECORD_STDERR = 'PROVA-REGISTRAZIONE-STDERR: riga di ops:record-backup su stderr';
const SUMMARY_STDERR = 'PROVA-RIASSUNTO-STDERR: riga di pgbackrest-summary su stderr, chiamata';
const summaryStderr = (call: number) => `${SUMMARY_STDERR} ${call}`;

/** L'uscita di `ps --status running --services` in esercizio: postgres in esecuzione con gli altri servizi. */
const RUNNING = 'caddy\npostgres\napp\nworker\n';

// Righe `backup <etichetta> <tipo> <byte nel repository>` di pgbackrest-summary, con etichette come quelle di
// pgBackRest. Le dimensioni sono scelte perché l'ultima riga non sia né la prima, né la più grande, né la più piccola.
const FULL_1 = 'backup 20261115-033001F full 4500000';
const DIFF_1 = 'backup 20261115-033001F_20261116-033002D diff 98000';
const FULL_2 = 'backup 20261122-033001F full 4123456';
const DIFF_2 = 'backup 20261122-033001F_20261123-033002D diff 120000';
const DIFF_3 = 'backup 20261122-033001F_20261124-033001D diff 130000';
const FULL_3 = 'backup 20261124-033001F full 4200000';
const INCR = 'backup 20261122-033001F_20261123-120001I incr 2000';

/** Il riassunto di pgbackrest-summary: la riga della stanza, poi una riga per backup, dal più vecchio. */
const summaryOf = (stanza: string, ...backups: string[]): string =>
  [`stanza ${stanza}`, ...backups].map((line) => `${line}\n`).join('');

// --- Chiamate nella forma dei confronti -------------------------------------------------------------------------------

/** Una chiamata al dc finto come la confrontano i test: le parti libere del contratto ridotte a una forma fissa. */
type Step = string[];

const PS_STEP: Step = ['ps'];
const SUMMARY_STEP: Step = ['riassunto'];
const backupStep = (type: 'full' | 'diff'): Step => ['backup', type];
const okRecord = (kind: 'full' | 'diff', bytes: string): Step => [
  'registrazione',
  '--kind',
  kind,
  '--ok',
  '--duration-s',
  '<n>',
  '--size-bytes',
  bytes,
];
const failedRecord = (kind: 'full' | 'diff', message: string): Step => [
  'registrazione',
  '--kind',
  kind,
  '--failed',
  '--duration-s',
  '<n>',
  '--message',
  message,
];

const sameArgs = (call: readonly string[], expected: readonly string[]): boolean =>
  call.length === expected.length && expected.every((arg, index) => call[index] === arg);
const startsWithArgs = (call: readonly string[], start: readonly string[]): boolean =>
  call.length >= start.length && start.every((arg, index) => call[index] === arg);

/**
 * Una chiamata nella forma dei confronti. `ps` e il riassunto valgono solo se esatti. Il backup vale con le opzioni in
 * qualunque ordine, purché fra `pgbackrest` e l'ultimo argomento `backup` ci siano --stanza=main,
 * --log-level-console=info e un solo tipo, --type=full o --type=diff: diventa ['backup', tipo]. Nella registrazione la
 * durata, se è un intero non negativo, diventa <n>. Ogni altra chiamata resta com'è, con un segno davanti, e fa
 * fallire il confronto mostrando gli argomenti.
 */
function stepOf(call: string[]): Step {
  if (sameArgs(call, PS_ARGS)) return PS_STEP;
  if (sameArgs(call, SUMMARY_ARGS)) return SUMMARY_STEP;
  if (startsWithArgs(call, BACKUP_ARGS_START) && call.length > BACKUP_ARGS_START.length && call.at(-1) === 'backup') {
    const options = call.slice(BACKUP_ARGS_START.length, -1);
    const values = (name: string) => [
      ...new Set(
        options.filter((option) => option.startsWith(`${name}=`)).map((option) => option.slice(name.length + 1)),
      ),
    ];
    const types = values('--type');
    const type = types[0];
    if (
      types.length === 1 &&
      (type === 'full' || type === 'diff') &&
      sameArgs(values('--stanza'), ['main']) &&
      sameArgs(values('--log-level-console'), ['info'])
    ) {
      return backupStep(type);
    }
    return ['backup fuori dal contratto', ...options];
  }
  if (startsWithArgs(call, RECORD_ARGS_START)) {
    const rest = call.slice(RECORD_ARGS_START.length);
    if (rest[3] === '--duration-s' && /^\d+$/.test(rest[4] ?? '')) rest[4] = '<n>';
    return ['registrazione', ...rest];
  }
  return ['chiamata fuori dal contratto', ...call];
}

// --- Programmi finti --------------------------------------------------------------------------------------------------

/**
 * Il dc finto: aggiunge ogni chiamata a dc-calls (argomenti chiusi da \037, chiamata chiusa da \036, così restano
 * intatti anche gli argomenti con spazi) e risponde con i file del caso che runBackup scrive nella cartella `dir`:
 * - `ps`: stampa ps.out, termina con ps.code;
 * - `exec … pgbackrest-summary`: alla chiamata n scrive su stderr una riga numerata, stampa summary-<n>.out e termina
 *   con summary-<n>.code (99 se il caso non prevede quella chiamata);
 * - `exec … backup`: una riga su stdout e una su stderr, aspetta backup.seconds secondi se il file c'è, termina con
 *   backup.code;
 * - `run …` (la registrazione): una riga su stdout e una su stderr, termina con record.code.
 * Prima di rispondere aggiunge a dc-lock, con gli stessi separatori, che cosa vede del blocco (FON-T08): DC_LOCKED
 * («DC_LOCKED=<valore>» o «DC_LOCKED assente»), il file del descrittore 9 («fd9 su dc.lock», «fd9 su un altro file» o
 * «fd9 chiuso»), il blocco di dc.lock provato da un processo nuovo con `flock -n` («blocco assente», «blocco libero» o
 * «blocco occupato») e il segno di chi teneva il blocco («dopo il segno» se il file c'è, altrimenti «prima del segno»).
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
last=''
for arg in "$@"; do last=$arg; done
case "$1" in
ps)
  cat "$dir/ps.out"
  exit "$(cat "$dir/ps.code")"
  ;;
exec)
  if [ "$last" = pgbackrest-summary ]; then
    n=$(($(cat "$dir/summary-count") + 1))
    echo "$n" >"$dir/summary-count"
    echo "${SUMMARY_STDERR} $n" >&2
    [ -f "$dir/summary-$n.code" ] || exit 99
    cat "$dir/summary-$n.out"
    exit "$(cat "$dir/summary-$n.code")"
  fi
  if [ "$last" = backup ]; then
    echo '${BACKUP_STDOUT}'
    echo '${BACKUP_STDERR}' >&2
    if [ -f "$dir/backup.seconds" ]; then sleep "$(cat "$dir/backup.seconds")"; fi
    exit "$(cat "$dir/backup.code")"
  fi
  ;;
run)
  echo '${RECORD_STDOUT}'
  echo '${RECORD_STDERR}' >&2
  exit "$(cat "$dir/record.code")"
  ;;
esac
echo 'dc finto: chiamata fuori dal contratto' >&2
exit 99
`;
}

/**
 * Un docker finto nel PATH, per sicurezza: backup.sh non lo deve chiamare, perché passa sempre da "$DC". Le prove con il
 * dc vero lo sostituiscono con fakeDockerBehindDc.
 */
function fakeDocker(dir: string): string {
  return `#!/bin/sh
{
  for arg in "$@"; do printf '%s\\037' "$arg"; done
  printf '\\036'
} >>'${dir}/docker-calls'
echo 'docker finto: backup.sh chiama Compose solo attraverso DC' >&2
exit 99
`;
}

/**
 * Gli undici argomenti globali che il dc vero mette davanti a quelli di backup.sh, con DC_ROOT `dir` e deploy-env
 * «test» (come in dc.test.ts e dc-lock.test.ts).
 */
const dcGlobalArgs = (dir: string): string[] => [
  'compose',
  '-p',
  'app',
  '--project-directory',
  dir,
  '--env-file',
  `${dir}/.env`,
  '-f',
  `${dir}/infra/compose.yml`,
  '-f',
  `${dir}/infra/compose.test.yml`,
];

/** Il segno davanti a una chiamata a docker senza gli argomenti globali di dc, in dc-calls. */
const WITHOUT_DC_GLOBALS = 'docker senza gli argomenti globali di dc';

/**
 * Il docker finto dietro il dc vero: se i primi undici argomenti sono quelli di dc (dcGlobalArgs), li toglie e passa gli
 * altri con exec al dc finto `fakeDcPath`, che gira nello stesso processo, con lo stesso ambiente e lo stesso
 * descrittore 9: stesse risposte e stessa registrazione in dc-calls e dc-lock. Altrimenti aggiunge a dc-calls la
 * chiamata intera con WITHOUT_DC_GLOBALS davanti, così il confronto la mostra, e termina con 99.
 */
function fakeDockerBehindDc(dir: string, fakeDcPath: string): string {
  const globals = dcGlobalArgs(dir);
  const checks = globals.map((arg, index) => `[ "\${${index + 1}}" = '${arg}' ]`).join(' &&\n  ');
  return `#!/bin/sh
if [ "$#" -ge ${globals.length} ] &&
  ${checks}; then
  shift ${globals.length}
  exec '${fakeDcPath}' "$@"
fi
{
  printf '%s\\037' '${WITHOUT_DC_GLOBALS}'
  for arg in "$@"; do printf '%s\\037' "$arg"; done
  printf '\\036'
} >>'${dir}/dc-calls'
echo 'docker finto: i primi argomenti non sono quelli che dc aggiunge con deploy-env test' >&2
exit 99
`;
}

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

/** Le chiamate scritte da un programma finto, ognuna con i suoi argomenti; nessuna se il file non c'è. */
function readCalls(file: string): string[][] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\x1e')
    .slice(0, -1)
    .map((call) => call.split('\x1f').slice(0, -1));
}

const lines = (text: string): string[] => text.split('\n');

// --- Esecuzione -------------------------------------------------------------------------------------------------------

/** Le risposte del dc finto in un caso. */
interface Answers {
  /** Uscita e codice di `ps --status running --services` (predefiniti: RUNNING e 0). */
  ps?: { out: string; code: number };
  /** Le risposte di pgbackrest-summary, nell'ordine delle chiamate (codice predefinito 0). */
  summaries?: { out: string; code?: number }[];
  /** Il codice di uscita del backup (predefinito 0). */
  backupCode?: number;
  /** Quanti secondi dura il backup (predefinito: termina subito). */
  backupSeconds?: number;
  /** Il codice di uscita di ops:record-backup (predefinito 0). */
  recordCode?: number;
}

let root: string;
let binDir: string;
let dcPath: string;
let lockPath: string;
let holders: ChildProcess[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ops-t01a-backup-sh-'));
  if (root.includes("'")) throw new Error(`la cartella temporanea ha un apice nel nome: ${root}`);
  // La cartella dei programmi finti ha uno spazio nel nome: backup.sh chiama il dc finto come "$DC", fra virgolette.
  binDir = join(root, 'bin finti');
  mkdirSync(binDir);
  dcPath = join(binDir, 'dc');
  writeExecutable(dcPath, fakeDc(root));
  writeExecutable(join(binDir, 'docker'), fakeDocker(root));
  // Il blocco di /srv/app/dc, con DC_ROOT nella cartella temporanea.
  lockPath = join(root, 'dc.lock');
});

afterEach(() => {
  // Chi tiene ancora il blocco si ferma con tutto il suo gruppo di processi (flock, sh e sleep).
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

/**
 * Un altro processo prende il blocco di `file` e lo tiene mentre esegue `script` (predefinito: 30 secondi, più di ogni
 * prova), con PATH /usr/bin:/bin più `env`. La promessa si risolve quando ha scritto «pronto», con il blocco già preso.
 */
async function holdLock(file: string, script = 'exec /bin/sleep 30', env: Record<string, string> = {}): Promise<void> {
  const holderEnv: Record<string, string> = { PATH: '/usr/bin:/bin', ...env };
  const holder = spawn(FLOCK, ['-o', file, '/bin/sh', '-c', `echo pronto; ${script}`], {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
    env: holderEnv as NodeJS.ProcessEnv,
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

/** Il blocco di `file` visto da un processo nuovo: «assente» (il file non c'è), «libero» o «occupato». */
function lockState(file: string): string {
  if (!existsSync(file)) return 'assente';
  const result = spawnSync(FLOCK, ['-n', file, 'true'], { encoding: 'utf8', timeout: 15_000 });
  if (result.error) throw result.error;
  if (result.status === 0) return 'libero';
  if (result.status === 1) return 'occupato';
  throw new Error(`flock -n ${file} true terminato con ${result.status}: ${result.stderr}`);
}

/**
 * Esegue `bash infra/scripts/backup.sh <args>` con il dc finto (DC), DC_ROOT nella cartella temporanea e le risposte
 * del caso.
 */
function runBackup(args: string[], answers: Answers = {}, env: Record<string, string> = { DC: dcPath, DC_ROOT: root }) {
  const ps = answers.ps ?? { out: RUNNING, code: 0 };
  writeFileSync(join(root, 'ps.out'), ps.out);
  writeFileSync(join(root, 'ps.code'), String(ps.code));
  writeFileSync(join(root, 'summary-count'), '0');
  (answers.summaries ?? []).forEach((summary, index) => {
    writeFileSync(join(root, `summary-${index + 1}.out`), summary.out);
    writeFileSync(join(root, `summary-${index + 1}.code`), String(summary.code ?? 0));
  });
  writeFileSync(join(root, 'backup.code'), String(answers.backupCode ?? 0));
  if (answers.backupSeconds !== undefined) writeFileSync(join(root, 'backup.seconds'), String(answers.backupSeconds));
  writeFileSync(join(root, 'record.code'), String(answers.recordCode ?? 0));
  const childEnv: Record<string, string> = { PATH: `${binDir}:/usr/bin:/bin`, TMPDIR: tmpdir(), ...env };
  const result = spawnSync('bash', [BACKUP_SH, ...args], {
    cwd: root,
    // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
    env: childEnv as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: 15_000,
  });
  if (result.error) throw result.error;
  expect(readCalls(join(root, 'docker-calls')), 'docker chiamato direttamente, non attraverso "$DC"').toEqual([]);
  const calls = readCalls(join(root, 'dc-calls'));
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    calls,
    steps: calls.map(stepOf),
    /** Che cosa ha visto del blocco il dc finto a ogni chiamata: DC_LOCKED, descrittore 9, blocco, segno. */
    lockStates: readCalls(join(root, 'dc-lock')),
  };
}

/** I primi tre campi di ogni riga di dc-lock: DC_LOCKED, il descrittore 9 e il blocco. */
const lockFields = (states: string[][]): string[][] => states.map((state) => state.slice(0, 3));

/** Lo script di un padre bash: prepara il descrittore 9, lancia il programma come figlio e termina con il suo codice. */
const parentScript = (setup: string) => `${setup}\n"$@"\ncode=$?\nexit "$code"`;

// --- Test -------------------------------------------------------------------------------------------------------------

describe('backup.sh: argomenti', SUITE_OPTIONS, () => {
  it.each<[string[]]>([
    [[]],
    [['incr']],
    [['full', 'diff']],
    [['diff', 'diff']],
    [['']],
    [['FULL']],
    [['--type=full']],
  ])('OPS-002: con gli argomenti %j termina con 2 e scrive l’uso, senza nessuna chiamata a Compose', (args) => {
    const result = runBackup(args);
    expect(result.status, result.stderr).toBe(2);
    expect(lines(result.stderr)).toContain(USAGE);
    expect(result.calls).toEqual([]);
  });
});

describe('backup.sh: il servizio postgres e /srv/app/dc', SUITE_OPTIONS, () => {
  it.each(['full', 'diff'])(
    'OPS-002: se docker compose ps termina con 3, backup.sh %s termina con 1 e scrive l’errore con il codice, senza altre chiamate',
    (type) => {
      const result = runBackup([type], { ps: { out: RUNNING, code: 3 } });
      expect(result.status, result.stderr).toBe(1);
      expect(lines(result.stderr)).toContain(psErrorLine(3));
      expect(result.steps).toEqual([PS_STEP]);
    },
  );

  it.each([
    { type: 'full', label: 'caddy e app', out: 'caddy\napp\n' },
    { type: 'diff', label: 'caddy e app', out: 'caddy\napp\n' },
    { type: 'full', label: 'niente', out: '' },
    { type: 'diff', label: 'niente', out: '' },
    {
      type: 'diff',
      label: 'postgres-exporter ma non postgres',
      out: 'caddy\npostgres-exporter\napp\n',
    },
  ])(
    'OPS-002: se ps scrive $label (postgres non in esecuzione), backup.sh $type termina con 0 e lo scrive nel journal, senza backup né registrazione',
    ({ type, out }) => {
      const result = runBackup([type], { ps: { out, code: 0 } });
      expect(result.status, result.stderr).toBe(0);
      expect(lines(result.stdout)).toContain(NOT_RUNNING);
      expect(result.steps).toEqual([PS_STEP]);
    },
  );

  it.each([
    { label: 'postgres fra gli altri servizi', out: 'caddy\napp\npostgres\nworker\n' },
    { label: 'solo postgres, senza a capo finale', out: 'postgres' },
  ])('OPS-002: se ps scrive $label il servizio è in esecuzione e il backup parte', ({ out }) => {
    const result = runBackup(['full'], { ps: { out, code: 0 }, summaries: [{ out: summaryOf('0', FULL_2) }] });
    expect(result.status, result.stderr).toBe(0);
    expect(lines(result.stdout)).not.toContain(NOT_RUNNING);
    expect(result.steps).toEqual([PS_STEP, backupStep('full'), SUMMARY_STEP, okRecord('full', '4123456')]);
  });

  // Senza DC ma con DC_ROOT: il blocco sta nella cartella temporanea (FON-T08), e il dc resta /srv/app/dc.
  it.skipIf(existsSync('/srv/app/dc'))(
    'OPS-002: senza DC chiama /srv/app/dc; dove non esiste ps fallisce: termina con 1, e l’errore di bash nomina /srv/app/dc',
    () => {
      const result = runBackup(['diff'], {}, { DC_ROOT: root });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('/srv/app/dc');
      expect(
        lines(result.stderr).some((line) =>
          /^backup\.sh: errore: docker compose ps terminato con codice [1-9]\d*$/.test(line),
        ),
        result.stderr,
      ).toBe(true);
      expect(result.calls).toEqual([]);
    },
  );
});

describe('backup.sh full', SUITE_OPTIONS, () => {
  it('OPS-002, OPS-003: ps, backup --type=full con timeout 330m nel container, riassunto, registrazione --ok con tipo e byte dell’ultima riga backup; termina con 0', () => {
    const result = runBackup(['full'], { summaries: [{ out: summaryOf('0', FULL_1, DIFF_1, FULL_2) }] });
    expect(result.status, result.stderr).toBe(0);
    expect(result.steps).toEqual([PS_STEP, backupStep('full'), SUMMARY_STEP, okRecord('full', '4123456')]);
    expect(lines(result.stdout)).not.toContain(FALLBACK);
  });

  it('OPS-002: un backup che termina con 55 si registra --failed --kind full con il codice, senza riassunto dopo; termina con 1', () => {
    const result = runBackup(['full'], { backupCode: 55, summaries: [{ out: summaryOf('0', FULL_2) }] });
    expect(result.status, result.stderr).toBe(1);
    expect(result.steps).toEqual([
      PS_STEP,
      backupStep('full'),
      failedRecord('full', 'pgbackrest backup terminato con codice 55'),
    ]);
  });

  it('OPS-002: un backup interrotto dal timeout (124) si registra --failed --kind full «interrotto dopo 5h30m»; termina con 1', () => {
    const result = runBackup(['full'], { backupCode: 124, summaries: [{ out: summaryOf('0', FULL_2) }] });
    expect(result.status, result.stderr).toBe(1);
    expect(result.steps).toEqual([
      PS_STEP,
      backupStep('full'),
      failedRecord('full', 'pgbackrest backup interrotto dopo 5h30m (codice 124)'),
    ]);
  });

  it.each([1, 2])(
    'OPS-003: se il riassunto dopo un backup riuscito termina con %i, registra --failed --kind full «backup riuscito, dimensione non letta: …»; termina con 1',
    (code) => {
      const result = runBackup(['full'], { summaries: [{ out: '', code }] });
      expect(result.status, result.stderr).toBe(1);
      expect(result.steps).toEqual([
        PS_STEP,
        backupStep('full'),
        SUMMARY_STEP,
        failedRecord('full', `backup riuscito, dimensione non letta: pgbackrest-summary terminato con codice ${code}`),
      ]);
    },
  );

  it('OPS-003: se il riassunto dopo il backup non ha righe backup, registra --failed «backup riuscito, dimensione non letta: nessun backup nel riassunto»; termina con 1', () => {
    const result = runBackup(['full'], { summaries: [{ out: summaryOf('0') }] });
    expect(result.status, result.stderr).toBe(1);
    expect(result.steps).toEqual([
      PS_STEP,
      backupStep('full'),
      SUMMARY_STEP,
      failedRecord('full', 'backup riuscito, dimensione non letta: nessun backup nel riassunto'),
    ]);
  });
});

describe('backup.sh diff', SUITE_OPTIONS, () => {
  it('OPS-002, OPS-003: con un completo nel repository (stanza 0): riassunto, backup --type=diff, riassunto, registrazione --kind diff --ok con i byte dell’ultima riga; termina con 0', () => {
    const result = runBackup(['diff'], {
      summaries: [{ out: summaryOf('0', FULL_2, DIFF_2) }, { out: summaryOf('0', FULL_2, DIFF_2, DIFF_3) }],
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.steps).toEqual([PS_STEP, SUMMARY_STEP, backupStep('diff'), SUMMARY_STEP, okRecord('diff', '130000')]);
    expect(lines(result.stdout)).not.toContain(FALLBACK);
  });

  it('OPS-002: senza nessun backup (stanza 2) esegue un completo al posto del differenziale e lo scrive; termina con 0', () => {
    const result = runBackup(['diff'], { summaries: [{ out: summaryOf('2') }, { out: summaryOf('0', FULL_3) }] });
    expect(result.status, result.stderr).toBe(0);
    expect(lines(result.stdout)).toContain(FALLBACK);
    expect(result.steps).toEqual([
      PS_STEP,
      SUMMARY_STEP,
      backupStep('full'),
      SUMMARY_STEP,
      okRecord('full', '4200000'),
    ]);
  });

  it('OPS-002: con stanza 0 e solo un incrementale, senza completo (caso irrealistico che prova la regola), esegue un completo e lo scrive', () => {
    const result = runBackup(['diff'], {
      summaries: [{ out: summaryOf('0', INCR) }, { out: summaryOf('0', INCR, FULL_3) }],
    });
    expect(result.status, result.stderr).toBe(0);
    expect(lines(result.stdout)).toContain(FALLBACK);
    expect(result.steps).toEqual([
      PS_STEP,
      SUMMARY_STEP,
      backupStep('full'),
      SUMMARY_STEP,
      okRecord('full', '4200000'),
    ]);
  });

  it('OPS-002: con stanza 2 e una riga full (caso irrealistico che prova la regola) resta un differenziale, perché decide la riga full', () => {
    const result = runBackup(['diff'], {
      summaries: [{ out: summaryOf('2', FULL_2) }, { out: summaryOf('0', FULL_2, DIFF_3) }],
    });
    expect(result.status, result.stderr).toBe(0);
    expect(lines(result.stdout)).not.toContain(FALLBACK);
    expect(result.steps).toEqual([PS_STEP, SUMMARY_STEP, backupStep('diff'), SUMMARY_STEP, okRecord('diff', '130000')]);
  });

  it.each([
    { first: 'stanza 1', out: summaryOf('1') },
    { first: 'stanza 3', out: summaryOf('3') },
    { first: 'stanza 4', out: summaryOf('4', FULL_2, DIFF_2) },
    { first: 'stanza 5', out: summaryOf('5', FULL_2) },
    { first: 'stanza 6', out: summaryOf('6') },
    { first: 'stanza 99', out: summaryOf('99') },
    { first: 'stanza 99 [ProtocolError]', out: summaryOf('99 [ProtocolError]') },
  ])(
    'OPS-002: con il riassunto $first prima del backup registra --failed --kind diff «pgbackrest info: <prima riga>», senza backup; termina con 1',
    ({ first, out }) => {
      const result = runBackup(['diff'], { summaries: [{ out }] });
      expect(result.status, result.stderr).toBe(1);
      expect(result.steps).toEqual([PS_STEP, SUMMARY_STEP, failedRecord('diff', `pgbackrest info: ${first}`)]);
      expect(lines(result.stdout)).not.toContain(FALLBACK);
    },
  );

  it.each([1, 2])(
    'OPS-002: se pgbackrest-summary prima del backup termina con %i, registra --failed --kind diff con il codice, senza backup; termina con 1',
    (code) => {
      const result = runBackup(['diff'], { summaries: [{ out: '', code }] });
      expect(result.status, result.stderr).toBe(1);
      expect(result.steps).toEqual([
        PS_STEP,
        SUMMARY_STEP,
        failedRecord('diff', `pgbackrest-summary terminato con codice ${code}`),
      ]);
    },
  );

  it('OPS-002: un differenziale che termina con 55 si registra --failed --kind diff con il codice, senza riassunto dopo; termina con 1', () => {
    const result = runBackup(['diff'], { backupCode: 55, summaries: [{ out: summaryOf('0', FULL_2) }] });
    expect(result.status, result.stderr).toBe(1);
    expect(result.steps).toEqual([
      PS_STEP,
      SUMMARY_STEP,
      backupStep('diff'),
      failedRecord('diff', 'pgbackrest backup terminato con codice 55'),
    ]);
  });

  it('OPS-002: un differenziale interrotto dal timeout (124) si registra --failed --kind diff «interrotto dopo 5h30m»; termina con 1', () => {
    const result = runBackup(['diff'], { backupCode: 124, summaries: [{ out: summaryOf('0', FULL_2) }] });
    expect(result.status, result.stderr).toBe(1);
    expect(result.steps).toEqual([
      PS_STEP,
      SUMMARY_STEP,
      backupStep('diff'),
      failedRecord('diff', 'pgbackrest backup interrotto dopo 5h30m (codice 124)'),
    ]);
  });

  // Dopo il ripiego il tipo è full in ogni ramo che registra un fallimento, non l'argomento diff.
  it.each<{ label: string; answers: Answers; after: Step[] }>([
    {
      label: 'un backup che termina con 55',
      answers: { backupCode: 55, summaries: [{ out: summaryOf('2') }] },
      after: [failedRecord('full', 'pgbackrest backup terminato con codice 55')],
    },
    {
      label: 'un backup interrotto dal timeout (124)',
      answers: { backupCode: 124, summaries: [{ out: summaryOf('2') }] },
      after: [failedRecord('full', 'pgbackrest backup interrotto dopo 5h30m (codice 124)')],
    },
    {
      label: 'un riassunto dopo il backup che termina con 1',
      answers: { summaries: [{ out: summaryOf('2') }, { out: '', code: 1 }] },
      after: [
        SUMMARY_STEP,
        failedRecord('full', 'backup riuscito, dimensione non letta: pgbackrest-summary terminato con codice 1'),
      ],
    },
    {
      label: 'un riassunto dopo il backup senza righe backup',
      answers: { summaries: [{ out: summaryOf('2') }, { out: summaryOf('2') }] },
      after: [SUMMARY_STEP, failedRecord('full', 'backup riuscito, dimensione non letta: nessun backup nel riassunto')],
    },
  ])(
    'OPS-002, OPS-003: dopo il ripiego su full, con $label registra --failed --kind full, il tipo eseguito; termina con 1',
    ({ answers, after }) => {
      const result = runBackup(['diff'], answers);
      expect(result.status, result.stderr).toBe(1);
      expect(lines(result.stdout)).toContain(FALLBACK);
      expect(result.steps).toEqual([PS_STEP, SUMMARY_STEP, backupStep('full'), ...after]);
    },
  );

  it('OPS-003: un differenziale che pgBackRest trasforma in completo si registra --kind full, con i byte dell’ultima riga backup', () => {
    const result = runBackup(['diff'], {
      summaries: [{ out: summaryOf('0', FULL_2, DIFF_2) }, { out: summaryOf('0', FULL_2, DIFF_2, FULL_3) }],
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.steps).toEqual([
      PS_STEP,
      SUMMARY_STEP,
      backupStep('diff'),
      SUMMARY_STEP,
      okRecord('full', '4200000'),
    ]);
  });

  it('OPS-003: se il riassunto dopo un differenziale riuscito termina con 2, registra --failed --kind diff «backup riuscito, dimensione non letta: …»; termina con 1', () => {
    const result = runBackup(['diff'], { summaries: [{ out: summaryOf('0', FULL_2) }, { out: '', code: 2 }] });
    expect(result.status, result.stderr).toBe(1);
    expect(result.steps).toEqual([
      PS_STEP,
      SUMMARY_STEP,
      backupStep('diff'),
      SUMMARY_STEP,
      failedRecord('diff', 'backup riuscito, dimensione non letta: pgbackrest-summary terminato con codice 2'),
    ]);
  });

  it('OPS-003: se il riassunto dopo un differenziale riuscito non ha righe backup (stanza 99 [ProtocolError]), registra --failed «… nessun backup nel riassunto»; termina con 1', () => {
    const result = runBackup(['diff'], {
      summaries: [{ out: summaryOf('0', FULL_2) }, { out: summaryOf('99 [ProtocolError]') }],
    });
    expect(result.status, result.stderr).toBe(1);
    expect(result.steps).toEqual([
      PS_STEP,
      SUMMARY_STEP,
      backupStep('diff'),
      SUMMARY_STEP,
      failedRecord('diff', 'backup riuscito, dimensione non letta: nessun backup nel riassunto'),
    ]);
  });
});

describe('backup.sh: registrazione con ops:record-backup', SUITE_OPTIONS, () => {
  // Il backup finto dura 1,2 secondi: la durata registrata, intera e misurata da prima a dopo il backup, vale almeno 1
  // (anche arrotondata per difetto) e al massimo 15, il limite di spawnSync (non un orario in secondi dal 1970).
  it.each([
    { label: 'riuscito', answers: { summaries: [{ out: summaryOf('0', FULL_2) }] }, status: 0 },
    { label: 'fallito con 55', answers: { backupCode: 55 }, status: 1 },
  ])(
    'OPS-003: --duration-s è un numero intero di secondi che comprende il backup ($label): con un backup di 1,2 secondi vale da 1 a 15',
    ({ answers, status }) => {
      const result = runBackup(['full'], { ...answers, backupSeconds: 1.2 });
      expect(result.status, result.stderr).toBe(status);
      const record = result.calls.at(-1) ?? [];
      expect(record.slice(0, RECORD_ARGS_START.length)).toEqual(RECORD_ARGS_START);
      expect(record[RECORD_ARGS_START.length + 3]).toBe('--duration-s');
      const duration = record[RECORD_ARGS_START.length + 4] ?? '';
      expect(duration).toMatch(/^\d+$/);
      expect(Number(duration)).toBeGreaterThanOrEqual(1);
      expect(Number(duration)).toBeLessThanOrEqual(15);
    },
  );

  it('OPS-003: con la registrazione riuscita (0) non scrive né l’avviso né l’errore della registrazione; termina con 0', () => {
    const result = runBackup(['full'], { summaries: [{ out: summaryOf('0', FULL_2) }] });
    expect(result.status, result.stderr).toBe(0);
    expect(lines(result.stdout)).not.toContain(RECORD_SKIPPED);
    expect(lines(result.stderr).filter((line) => line.startsWith(RECORD_ERROR_START))).toEqual([]);
  });

  it('OPS-003: se ops:record-backup termina con 64 (segnaposto di FON-T06), un backup riuscito termina con 0 e scrive l’avviso su stdout', () => {
    const result = runBackup(['full'], { recordCode: 64, summaries: [{ out: summaryOf('0', FULL_2) }] });
    expect(result.status, result.stderr).toBe(0);
    expect(lines(result.stdout)).toContain(RECORD_SKIPPED);
    expect(lines(result.stderr)).not.toContain(recordErrorLine(64));
    expect(result.steps).toEqual([PS_STEP, backupStep('full'), SUMMARY_STEP, okRecord('full', '4123456')]);
  });

  it.each([1, 2, 65])(
    'OPS-003: se ops:record-backup termina con %i, backup.sh termina con 1 e scrive l’errore con il codice su stderr',
    (code) => {
      const result = runBackup(['full'], { recordCode: code, summaries: [{ out: summaryOf('0', FULL_2) }] });
      expect(result.status, result.stderr).toBe(1);
      expect(lines(result.stderr)).toContain(recordErrorLine(code));
      expect(lines(result.stdout)).not.toContain(RECORD_SKIPPED);
      expect(result.steps).toEqual([PS_STEP, backupStep('full'), SUMMARY_STEP, okRecord('full', '4123456')]);
    },
  );

  it.each([
    { label: 'backup che termina con 55', type: 'full', answers: { backupCode: 55 } },
    { label: 'stanza 1 prima del differenziale', type: 'diff', answers: { summaries: [{ out: summaryOf('1') }] } },
    {
      label: 'riassunto dopo il backup: codice 1',
      type: 'full',
      answers: { summaries: [{ out: '', code: 1 }] },
    },
  ])(
    'OPS-003: con un backup non riuscito ($label) e la registrazione saltata (64) termina comunque con 1 e scrive l’avviso',
    ({ type, answers }) => {
      const result = runBackup([type], { ...answers, recordCode: 64 });
      expect(result.status, result.stderr).toBe(1);
      expect(lines(result.stdout)).toContain(RECORD_SKIPPED);
      expect(result.steps.at(-1)?.slice(0, 4)).toEqual(['registrazione', '--kind', type, '--failed']);
    },
  );

  it('OPS-003: con un backup fallito e la registrazione che termina con 1 termina con 1 e scrive l’errore della registrazione', () => {
    const result = runBackup(['full'], { backupCode: 55, recordCode: 1 });
    expect(result.status, result.stderr).toBe(1);
    expect(lines(result.stderr)).toContain(recordErrorLine(1));
    expect(result.steps).toEqual([
      PS_STEP,
      backupStep('full'),
      failedRecord('full', 'pgbackrest backup terminato con codice 55'),
    ]);
  });
});

describe('backup.sh: uscite nel journal del timer', SUITE_OPTIONS, () => {
  it('OPS-002: stdout e stderr di pgbackrest backup e di ops:record-backup passano a stdout e stderr di backup.sh, e passa lo stderr di pgbackrest-summary', () => {
    const result = runBackup(['diff'], {
      summaries: [{ out: summaryOf('0', FULL_2) }, { out: summaryOf('0', FULL_2, DIFF_3) }],
    });
    expect(result.status, result.stderr).toBe(0);
    expect(lines(result.stdout)).toEqual(expect.arrayContaining([BACKUP_STDOUT, RECORD_STDOUT]));
    expect(lines(result.stderr)).toEqual(
      expect.arrayContaining([BACKUP_STDERR, RECORD_STDERR, summaryStderr(1), summaryStderr(2)]),
    );
  });

  it('OPS-002: anche con un backup fallito le sue righe e quelle della registrazione arrivano al journal', () => {
    const result = runBackup(['full'], { backupCode: 55 });
    expect(result.status, result.stderr).toBe(1);
    expect(lines(result.stdout)).toEqual(expect.arrayContaining([BACKUP_STDOUT, RECORD_STDOUT]));
    expect(lines(result.stderr)).toEqual(expect.arrayContaining([BACKUP_STDERR, RECORD_STDERR]));
  });
});

describe('backup.sh: il blocco di /srv/app/dc (FON-T08)', SUITE_OPTIONS, () => {
  // Il dc finto chiamato da un padre bash che prepara il descrittore 9 (98: il padre stesso non ci è riuscito).
  // Etichette entro 40 caratteri: Vitest accorcia quelle più lunghe nel nome della prova.
  it.each<{ label: string; setup: string; env: Record<string, string>; files: string[]; state: string[] }>([
    {
      label: 'DC_LOCKED=1 e il blocco del padre',
      setup: 'exec 9>>"$DC_ROOT/dc.lock" && flock -n 9 || exit 98',
      env: { DC_LOCKED: '1' },
      files: [],
      state: [...HELD, 'prima del segno'],
    },
    {
      label: 'nessun descrittore 9 e nessun dc.lock',
      setup: 'exec 9>&-',
      env: {},
      files: [],
      state: ['DC_LOCKED assente', 'fd9 chiuso', 'blocco assente', 'prima del segno'],
    },
    {
      label: 'fd 9 su altro file, dc.lock e segno',
      setup: 'exec 9>>"$DC_ROOT/altro.lock" && flock -n 9 || exit 98',
      env: {},
      files: ['dc.lock', SIGN_FILE],
      state: ['DC_LOCKED assente', 'fd9 su un altro file', 'blocco libero', 'dopo il segno'],
    },
  ])(
    'OPS-002, FON-006: (prova dei programmi finti) il dc finto, figlio di un padre bash, registra $label',
    ({ setup, env, files, state }) => {
      for (const file of files) writeFileSync(join(root, file), '');
      writeFileSync(join(root, 'ps.out'), RUNNING);
      writeFileSync(join(root, 'ps.code'), '0');
      const childEnv: Record<string, string> = { PATH: `${binDir}:/usr/bin:/bin`, DC_ROOT: root, ...env };
      const result = spawnSync(BASH, ['-c', parentScript(setup), 'padre', dcPath, ...PS_ARGS], {
        // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
        env: childEnv as NodeJS.ProcessEnv,
        encoding: 'utf8',
        timeout: 15_000,
      });
      if (result.error) throw result.error;
      expect(result.status, result.stderr).toBe(0);
      expect(readCalls(join(root, 'dc-calls'))).toEqual([PS_ARGS]);
      expect(readCalls(join(root, 'dc-lock'))).toEqual([state]);
    },
  );

  it('OPS-002, FON-006: senza BACKUP_LOCK_WAIT aspetta il blocco al più 1200 secondi (20 minuti): il valore predefinito nel testo di backup.sh', () => {
    const text = readFileSync(BACKUP_SH, 'utf8');
    expect(/\$\{BACKUP_LOCK_WAIT:?-1200\}/.test(text), 'manca ${BACKUP_LOCK_WAIT:-1200} in backup.sh').toBe(true);
  });

  it('OPS-002, FON-006: il controllo dell’uso viene prima del blocco: con il blocco preso da un altro, backup.sh incr termina subito con 2, senza chiamate a dc', async () => {
    await holdLock(lockPath);
    const result = runBackup(['incr']);
    expect(result.status, result.stderr).toBe(2);
    expect(lines(result.stderr)).toContain(USAGE);
    expect(result.calls).toEqual([]);
    expect(lockState(lockPath)).toBe('occupato');
  });

  it.each<{ type: string; answers: Answers }>([
    { type: 'full', answers: { summaries: [{ out: summaryOf('0', FULL_2) }] } },
    {
      type: 'diff',
      answers: { summaries: [{ out: summaryOf('0', FULL_2) }, { out: summaryOf('0', FULL_2, DIFF_3) }] },
    },
  ])(
    'OPS-002, FON-006: backup.sh $type con il blocco preso da un altro e BACKUP_LOCK_WAIT=1 termina con 1 e una riga «backup.sh: errore: …» che nomina dc.lock, senza nessuna chiamata a dc',
    async ({ type, answers }) => {
      await holdLock(lockPath);
      const result = runBackup([type], answers, { DC: dcPath, DC_ROOT: root, BACKUP_LOCK_WAIT: '1' });
      expect(result.status, result.stderr).toBe(1);
      expect(
        lines(result.stderr).some((line) => line.startsWith(ERROR_START) && line.includes('dc.lock')),
        result.stderr,
      ).toBe(true);
      expect(result.calls).toEqual([]);
      expect(lockState(lockPath)).toBe('occupato');
    },
  );

  it.each<{ label: string; args: string[]; answers: Answers; status: number; steps: Step[] }>([
    {
      label: 'diff con il ripiego su full',
      args: ['diff'],
      answers: { summaries: [{ out: summaryOf('2') }, { out: summaryOf('0', FULL_3) }] },
      status: 0,
      steps: [PS_STEP, SUMMARY_STEP, backupStep('full'), SUMMARY_STEP, okRecord('full', '4200000')],
    },
    {
      label: 'full con il backup che termina con 55',
      args: ['full'],
      answers: { backupCode: 55 },
      status: 1,
      steps: [PS_STEP, backupStep('full'), failedRecord('full', 'pgbackrest backup terminato con codice 55')],
    },
    {
      label: 'postgres non in esecuzione',
      args: ['diff'],
      answers: { ps: { out: 'caddy\napp\n', code: 0 } },
      status: 0,
      steps: [PS_STEP],
    },
  ])(
    'OPS-002, FON-006: ogni chiamata a dc ($label) ha DC_LOCKED=1 e il descrittore 9 su DC_ROOT/dc.lock, che tiene il blocco; alla fine il blocco è libero',
    ({ args, answers, status, steps }) => {
      const result = runBackup(args, answers);
      expect(result.status, result.stderr).toBe(status);
      expect(result.steps).toEqual(steps);
      expect(lockFields(result.lockStates), 'il blocco visto da ogni chiamata a dc').toEqual(steps.map(() => HELD));
      expect(lockState(lockPath)).toBe('libero');
    },
  );

  // Il dc vero al posto del dc finto, con deploy-env «test» in DC_ROOT e il docker finto dietro di lui nel PATH. Il dc
  // finto qui non sta nel PATH, ma solo dietro il docker finto: ogni chiamata che registra è passata dal dc vero, anche
  // se backup.sh chiamasse `dc` per nome invece di "$DC". La registrazione è `dc run`, un comando che prende il blocco:
  // con DC_LOCKED=1 dc controlla il descrittore 9 di backup.sh senza aspettare. DC_LOCK_WAIT=1: un dc che aspettasse il
  // blocco tenuto da backup.sh uscirebbe con 75 dopo un secondo, e la prova fallirebbe con il suo errore invece che
  // contro il tempo massimo di spawnSync.
  it.each<{ label: string; args: string[]; answers: Answers; steps: Step[] }>([
    {
      label: 'full',
      args: ['full'],
      answers: { summaries: [{ out: summaryOf('0', FULL_2) }] },
      steps: [PS_STEP, backupStep('full'), SUMMARY_STEP, okRecord('full', '4123456')],
    },
    {
      label: 'diff con il ripiego su full',
      args: ['diff'],
      answers: { summaries: [{ out: summaryOf('2') }, { out: summaryOf('0', FULL_3) }] },
      steps: [PS_STEP, SUMMARY_STEP, backupStep('full'), SUMMARY_STEP, okRecord('full', '4200000')],
    },
  ])(
    'OPS-002, FON-006: con il dc vero e un docker finto, backup.sh $label arriva in fondo senza fermarsi sul blocco che tiene già: termina con 0, ogni chiamata a docker ha DC_LOCKED=1 e il descrittore 9 su DC_ROOT/dc.lock, che tiene il blocco; alla fine il blocco è libero',
    ({ args, answers, steps }) => {
      writeFileSync(join(root, 'deploy-env'), 'test\n');
      const fakeDcBehindDocker = join(root, 'dc finto dietro docker');
      writeExecutable(fakeDcBehindDocker, fakeDc(root));
      rmSync(dcPath);
      writeExecutable(join(binDir, 'docker'), fakeDockerBehindDc(root, fakeDcBehindDocker));
      const result = runBackup(args, answers, { DC: DC_SCRIPT, DC_ROOT: root, DC_LOCK_WAIT: '1' });
      expect(result.status, result.stderr).toBe(0);
      expect(result.steps).toEqual(steps);
      expect(lockFields(result.lockStates), 'il blocco visto da ogni chiamata a docker, dietro il dc vero').toEqual(
        steps.map(() => HELD),
      );
      expect(lockState(lockPath)).toBe('libero');
    },
  );

  it('OPS-002, FON-006: con un «rilascio» in corso backup.sh aspetta il blocco: la prima chiamata a dc arriva dopo il segno che chi lo teneva scrive prima di lasciarlo, poi il backup va come sempre', async () => {
    // Chi tiene il blocco lo lascia dopo 2 secondi, subito dopo aver scritto il segno.
    await holdLock(lockPath, '/bin/sleep 2; : >"$SEGNO"', { SEGNO: join(root, SIGN_FILE) });
    const result = runBackup(['full'], { summaries: [{ out: summaryOf('0', FULL_2) }] });
    expect(result.lockStates[0]?.[3], 'la prima chiamata a dc').toBe('dopo il segno');
    expect(result.status, result.stderr).toBe(0);
    expect(result.steps).toEqual([PS_STEP, backupStep('full'), SUMMARY_STEP, okRecord('full', '4123456')]);
    expect(lockFields(result.lockStates)).toEqual(result.steps.map(() => HELD));
  });

  it('OPS-002, FON-006: se DC_ROOT non esiste termina con 1 e un errore che nomina DC_ROOT/dc.lock, senza nessuna chiamata a dc', () => {
    const missing = join(root, 'cartella-che-non-esiste');
    const result = runBackup(
      ['full'],
      { summaries: [{ out: summaryOf('0', FULL_2) }] },
      { DC: dcPath, DC_ROOT: missing },
    );
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(join(missing, 'dc.lock'));
    expect(result.calls).toEqual([]);
  });

  it.skipIf(existsSync('/srv/app'))(
    'OPS-002, FON-006: senza DC_ROOT il blocco è /srv/app/dc.lock; dove /srv/app non esiste termina con 1 e l’errore nomina /srv/app/dc.lock, senza chiamate a dc',
    () => {
      const result = runBackup(['full'], { summaries: [{ out: summaryOf('0', FULL_2) }] }, { DC: dcPath });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('/srv/app/dc.lock');
      expect(result.calls).toEqual([]);
    },
  );
});

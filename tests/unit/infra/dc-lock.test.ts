import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Il blocco di infra/scripts/dc, cioè di /srv/app/dc sui server (01 FON-T08, note del piano, «Blocco» e D4;
// docs/due-postazioni.md, «Il server di test condiviso», punto 1): un'operazione alla volta sul server.
// - I comandi che cambiano i servizi, decisi dal primo argomento (up, down, pull, run, restart, stop, rm, create, start,
//   kill, pause, unpause, scale, e un primo argomento che comincia con «-»), aprono $DC_ROOT/dc.lock sul descrittore 9
//   (il file nasce se manca) e aspettano il blocco con flock al più DC_LOCK_WAIT secondi (predefiniti 600, 10 minuti):
//   allo scadere escono con 75 e un messaggio che nomina dc.lock, senza chiamare docker. Poi docker compose parte con
//   gli argomenti di oggi (dc.test.ts) ed eredita il descrittore 9: il blocco resta preso finché docker gira.
// - logs, ps, exec e config non prendono mai il blocco: un `logs -f` aperto non fa scadere un rilascio in attesa.
// - Chi ha già il blocco (deploy.sh, backup.sh) lo tiene sul descrittore 9 ed esporta DC_LOCKED=1. Allora dc, per i
//   comandi che prendono il blocco, controlla che il descrittore 9 sia aperto proprio su $DC_ROOT/dc.lock e che
//   `flock -n 9` riesca, senza aspettare mai; altrimenti esce con 1, nomina DC_LOCKED e non chiama docker.
// - Il controllo di deploy-env resta il primo, come oggi: con il blocco preso da un altro l'errore arriva subito.
// Qui dc gira in una cartella temporanea (DC_ROOT) con un docker finto che scrive gli argomenti e che cosa vede mentre
// gira: il blocco provato da un processo nuovo con `flock -n`, il file su cui è aperto il suo descrittore 9 e il segno
// che chi teneva il blocco scrive prima di lasciarlo. Chi tiene il blocco è un processo a parte
// (`flock -o dc.lock sh -c 'echo pronto; exec sleep 30'`, nel suo gruppo di processi, fermato dopo ogni prova); per
// DC_LOCKED un padre bash prepara il descrittore 9 e lancia dc come figlio. Si controlla l'ordine (docker chiamato
// mentre l'altro tiene ancora il blocco, oppure dopo il suo segno; un'attesa sbagliata finisce contro il tempo massimo
// di spawnSync), non la durata. Niente Docker, niente rete; dc.test.ts (di joo) resta com'è.

const DC = fileURLToPath(new URL('../../../infra/scripts/dc', import.meta.url));

/** Il primo dei percorsi che esiste: i programmi veri, chiamati con il percorso intero. */
function firstExisting(...paths: string[]): string {
  const found = paths.find((path) => existsSync(path));
  if (found === undefined) throw new Error(`Nessuno di questi percorsi esiste: ${paths.join(', ')}`);
  return found;
}

const BASH = firstExisting('/usr/bin/bash', '/bin/bash');
const FLOCK = firstExisting('/usr/bin/flock', '/bin/flock');

/** Il tempo massimo di un'esecuzione: un dc che aspetta quando non deve si ferma qui, con l'errore ETIMEDOUT. */
const SPAWN_TIMEOUT_MS = 10_000;
/** Il tempo entro cui chi tiene il blocco deve scrivere «pronto». */
const HOLDER_READY_MS = 10_000;
/**
 * Le opzioni del describe esterno, che i describe interni e le loro prove ereditano: sotto carico il limite predefinito
 * di Vitest (5 s) non basta.
 */
const SUITE_OPTIONS = { timeout: 30_000 };

/** I comandi che prendono il blocco, decisi dal primo argomento, con argomenti come quelli dei server. */
const LOCKING: [string[]][] = [
  ['up', '-d'],
  ['down'],
  ['pull'],
  ['run', '--rm', '-T', 'migrate', 'node', 'dist/cli.js', '--help'],
  ['restart', 'worker'],
  ['stop', 'worker'],
  ['rm', '-s', 'worker'],
  ['create', 'worker'],
  ['start', 'worker'],
  ['kill', 'worker'],
  ['pause', 'worker'],
  ['unpause', 'worker'],
  ['scale', 'worker=1'],
  // Un primo argomento che è un'opzione prende il blocco, qualunque sia il comando che segue.
  ['--profile', 'manutenzione', 'up', '-d'],
  ['--ansi', 'never', 'ps'],
].map((args): [string[]] => [args]);

/** I comandi che non prendono mai il blocco. */
const NEVER_LOCKING: [string[]][] = [
  ['logs', '--tail', '20', 'app'],
  ['ps', '--format', 'json'],
  ['exec', '-T', 'postgres', 'pg_isready'],
  ['config', '--no-env-resolution', '--services'],
].map((args): [string[]] => [args]);

// Che cosa vede il docker finto mentre gira: il blocco di dc.lock per un processo nuovo e il suo descrittore 9.
const HELD = 'blocco occupato';
const FD9_ON_LOCK = 'fd9 su dc.lock';
/** Il segno che chi teneva il blocco scrive prima di lasciarlo, nella cartella temporanea. */
const SIGN_FILE = 'segno-di-chi-lascia';

/**
 * Il docker finto: scrive gli argomenti separati da NUL in docker-args (come in dc.test.ts) e in docker-saw due righe:
 * il blocco di dc.lock provato da un processo nuovo con `flock -n` («blocco assente», «blocco libero» o «blocco
 * occupato») e il file su cui è aperto il suo descrittore 9 («fd9 su dc.lock», «fd9 su un altro file» o «fd9 chiuso»).
 * In docker-sign scrive se il segno di chi teneva il blocco c'è già («dopo il segno») o no («prima del segno»).
 */
function fakeDocker(dir: string): string {
  return `#!/bin/sh
dir='${dir}'
printf '%s\\0' "$@" >"$dir/docker-args"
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
if [ /dev/fd/9 -ef "$dir/dc.lock" ]; then
  fd9='fd9 su dc.lock'
elif [ -e /dev/fd/9 ]; then
  fd9='fd9 su un altro file'
else
  fd9='fd9 chiuso'
fi
printf '%s\\n%s\\n' "$lock" "$fd9" >"$dir/docker-saw"
if [ -e "$dir/${SIGN_FILE}" ]; then sign='dopo il segno'; else sign='prima del segno'; fi
printf '%s\\n' "$sign" >"$dir/docker-sign"
exit 0
`;
}

// Come il padre bash prepara il descrittore 9 prima di lanciare dc come figlio (98: il padre stesso non ci è riuscito).
/** Il descrittore 9 chiuso. */
const PARENT_NO_FD9 = 'exec 9>&-';
/** dc.lock aperto sul descrittore 9 e il blocco preso, come fanno deploy.sh e backup.sh. */
const PARENT_HOLDS_LOCK = 'exec 9>>"$DC_ROOT/dc.lock" && flock -n 9 || exit 98';
/** Un altro file aperto sul descrittore 9, con il suo blocco preso. */
const PARENT_OTHER_FILE = 'exec 9>>"$DC_ROOT/altro.lock" && flock -n 9 || exit 98';
/** dc.lock aperto sul descrittore 9, senza il blocco (lo tiene un altro processo). */
const PARENT_FD9_WITHOUT_LOCK = 'exec 9>>"$DC_ROOT/dc.lock" || exit 98';

/** Lo script del padre: prepara il descrittore 9, lancia il programma come figlio e termina con il suo codice. */
const parentScript = (setup: string) => `${setup}\n"$@"\ncode=$?\nexit "$code"`;

let root: string;
let binDir: string;
let lockPath: string;
let holders: ChildProcess[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fon-t08-dc-lock-'));
  if (root.includes("'")) throw new Error(`la cartella temporanea ha un apice nel nome: ${root}`);
  binDir = join(root, 'bin');
  mkdirSync(binDir);
  writeFileSync(join(binDir, 'docker'), fakeDocker(root));
  chmodSync(join(binDir, 'docker'), 0o755);
  writeFileSync(join(root, 'deploy-env'), 'test\n');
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
 * prova), con PATH /usr/bin:/bin più `env`. La promessa si risolve quando ha scritto «pronto», cioè con il blocco già
 * preso.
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
  const result = spawnSync(FLOCK, ['-n', file, 'true'], { encoding: 'utf8', timeout: SPAWN_TIMEOUT_MS });
  if (result.error) throw result.error;
  if (result.status === 0) return 'libero';
  if (result.status === 1) return 'occupato';
  throw new Error(`flock -n ${file} true terminato con ${result.status}: ${result.stderr}`);
}

interface Run {
  status: number | null;
  stderr: string;
  /** Gli argomenti ricevuti dal docker finto; undefined se docker non è stato chiamato. */
  dockerArgs: string[] | undefined;
  /** Le due righe di docker-saw (il blocco, il descrittore 9); undefined se docker non è stato chiamato. */
  dockerSaw: string[] | undefined;
  /** La riga di docker-sign («dopo il segno» o «prima del segno»); undefined se docker non è stato chiamato. */
  dockerSign: string | undefined;
}

/**
 * Esegue `program args` con PATH = <bin>:/usr/bin:/bin e DC_ROOT = la cartella temporanea, più `env`; con `parent`, da
 * figlio di un padre bash che prima prepara il descrittore 9.
 */
function run(
  program: string,
  args: string[],
  { env = {}, parent }: { env?: Record<string, string>; parent?: string } = {},
): Run {
  const childEnv: Record<string, string> = { PATH: `${binDir}:/usr/bin:/bin`, DC_ROOT: root, ...env };
  const command = parent === undefined ? program : BASH;
  const commandArgs = parent === undefined ? args : ['-c', parentScript(parent), 'padre', program, ...args];
  const result = spawnSync(command, commandArgs, {
    // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
    env: childEnv as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: SPAWN_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  const argsFile = join(root, 'docker-args');
  const sawFile = join(root, 'docker-saw');
  const signFile = join(root, 'docker-sign');
  return {
    status: result.status,
    stderr: result.stderr,
    dockerArgs: existsSync(argsFile) ? readFileSync(argsFile, 'utf8').split('\0').slice(0, -1) : undefined,
    dockerSaw: existsSync(sawFile) ? readFileSync(sawFile, 'utf8').split('\n').slice(0, -1) : undefined,
    dockerSign: existsSync(signFile) ? readFileSync(signFile, 'utf8').replace(/\n$/, '') : undefined,
  };
}

const runDc = (args: string[], options?: { env?: Record<string, string>; parent?: string }) => run(DC, args, options);

/** Gli argomenti di docker compose davanti a quelli dati a dc, con deploy-env «test» (dc.test.ts). */
function composeArgs(): string[] {
  return [
    'compose',
    '-p',
    'app',
    '--project-directory',
    root,
    '--env-file',
    `${root}/.env`,
    '-f',
    `${root}/infra/compose.yml`,
    '-f',
    `${root}/infra/compose.test.yml`,
  ];
}

describe('blocco di dc (infra/scripts/dc, FON-T08)', SUITE_OPTIONS, () => {
  describe('programmi finti', () => {
    it.each<{ label: string; lockFile: boolean; holder: boolean; parent: string; saw: string[]; sign?: boolean }>([
      // Etichette entro 40 caratteri: Vitest accorcia quelle più lunghe nel nome della prova.
      {
        label: 'nessun dc.lock, descrittore 9 chiuso',
        lockFile: false,
        holder: false,
        parent: PARENT_NO_FD9,
        saw: ['blocco assente', 'fd9 chiuso'],
      },
      {
        label: 'dc.lock libero, descrittore 9 chiuso',
        lockFile: true,
        holder: false,
        parent: PARENT_NO_FD9,
        saw: ['blocco libero', 'fd9 chiuso'],
      },
      {
        label: 'il blocco del padre sul descrittore 9',
        lockFile: false,
        holder: false,
        parent: PARENT_HOLDS_LOCK,
        saw: [HELD, FD9_ON_LOCK],
      },
      {
        label: 'blocco di un altro, fd 9 su altro file',
        lockFile: true,
        holder: true,
        parent: PARENT_OTHER_FILE,
        saw: [HELD, 'fd9 su un altro file'],
      },
      {
        label: 'dc.lock libero e il segno',
        lockFile: true,
        holder: false,
        parent: PARENT_NO_FD9,
        saw: ['blocco libero', 'fd9 chiuso'],
        sign: true,
      },
    ])(
      'FON-006: (prova dei programmi finti) il docker finto, figlio di un padre bash, riconosce $label',
      async ({ lockFile, holder, parent, saw, sign = false }) => {
        if (lockFile) writeFileSync(lockPath, '');
        if (sign) writeFileSync(join(root, SIGN_FILE), '');
        if (holder) await holdLock(lockPath);
        const result = run(join(binDir, 'docker'), ['compose', 'ps'], { parent });
        expect(result.status, result.stderr).toBe(0);
        expect(result.dockerArgs).toEqual(['compose', 'ps']);
        expect(result.dockerSaw).toEqual(saw);
        expect(result.dockerSign).toBe(sign ? 'dopo il segno' : 'prima del segno');
      },
    );
  });

  describe('senza DC_LOCKED', () => {
    it('FON-006: senza DC_LOCK_WAIT aspetta il blocco al più 600 secondi (10 minuti): il valore predefinito nel testo di dc', () => {
      const text = readFileSync(DC, 'utf8');
      expect(/\$\{DC_LOCK_WAIT:?-600\}/.test(text), 'manca ${DC_LOCK_WAIT:-600} in dc').toBe(true);
    });

    it.each(LOCKING)(
      'FON-006: %j con il blocco libero crea dc.lock, chiama docker compose con gli argomenti di oggi e tiene il blocco sul descrittore 9 mentre docker gira; poi il blocco è libero',
      (args) => {
        expect(existsSync(lockPath)).toBe(false);
        const result = runDc(args);
        expect(result.status, result.stderr).toBe(0);
        expect(result.dockerArgs).toEqual([...composeArgs(), ...args]);
        expect(existsSync(lockPath), 'dc.lock non creato in DC_ROOT').toBe(true);
        expect(result.dockerSaw, 'il blocco mentre docker gira').toEqual([HELD, FD9_ON_LOCK]);
        expect(lockState(lockPath)).toBe('libero');
      },
    );

    it('FON-006: up -d con il blocco preso da un altro aspetta (DC_LOCK_WAIT predefinito) e chiama docker compose solo dopo il segno che l’altro scrive prima di lasciarlo, con il blocco preso sul descrittore 9', async () => {
      // Chi tiene il blocco lo lascia dopo un secondo, subito dopo aver scritto il segno: si controlla l'ordine, e un dc
      // che non aspetta (flock -n) chiamerebbe docker prima del segno, oppure uscirebbe con 75.
      await holdLock(lockPath, '/bin/sleep 1; : >"$SEGNO"', { SEGNO: join(root, SIGN_FILE) });
      const result = runDc(['up', '-d']);
      expect(result.dockerSign, 'docker chiamato prima che l’altro lasciasse il blocco').toBe('dopo il segno');
      expect(result.status, result.stderr).toBe(0);
      expect(result.dockerArgs).toEqual([...composeArgs(), 'up', '-d']);
      expect(result.dockerSaw, 'il blocco mentre docker gira').toEqual([HELD, FD9_ON_LOCK]);
      expect(lockState(lockPath)).toBe('libero');
    });

    it.each(LOCKING)(
      'FON-006: %j con il blocco preso da un altro e DC_LOCK_WAIT=1 esce con 75 e un messaggio che nomina dc.lock, senza chiamare docker',
      async (args) => {
        await holdLock(lockPath);
        const result = runDc(args, { env: { DC_LOCK_WAIT: '1' } });
        expect(result.status, result.stderr).toBe(75);
        expect(result.stderr).toContain('dc.lock');
        expect(result.dockerArgs, 'docker chiamato').toBeUndefined();
        expect(lockState(lockPath)).toBe('occupato');
      },
    );

    it.each(NEVER_LOCKING)(
      'FON-006: %j non prende il blocco: con il blocco preso da un altro chiama subito docker compose con gli argomenti di oggi, mentre l’altro lo tiene ancora',
      async (args) => {
        await holdLock(lockPath);
        const result = runDc(args);
        expect(result.status, result.stderr).toBe(0);
        expect(result.dockerArgs).toEqual([...composeArgs(), ...args]);
        expect(result.dockerSaw?.[0], 'il blocco mentre docker gira').toBe(HELD);
        expect(lockState(lockPath)).toBe('occupato');
      },
    );

    it.each<{ label: string; content: string | undefined }>([
      { label: 'senza deploy-env', content: undefined },
      { label: 'con deploy-env «staging»', content: 'staging\n' },
    ])(
      'FON-006: $label e il blocco preso da un altro, up -d esce subito con l’errore di deploy-env, prima di ogni attesa, senza chiamare docker',
      async ({ content }) => {
        if (content === undefined) rmSync(join(root, 'deploy-env'));
        else writeFileSync(join(root, 'deploy-env'), content);
        await holdLock(lockPath);
        const result = runDc(['up', '-d']);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('deploy-env');
        expect(result.dockerArgs, 'docker chiamato').toBeUndefined();
        expect(lockState(lockPath)).toBe('occupato');
      },
    );
  });

  describe('con DC_LOCKED=1', () => {
    it('FON-006: con il blocco preso dal padre sul descrittore 9, up -d non aspetta: chiama docker compose con gli argomenti di oggi, e docker vede il blocco preso sul descrittore 9', () => {
      const result = runDc(['up', '-d'], { env: { DC_LOCKED: '1' }, parent: PARENT_HOLDS_LOCK });
      expect(result.status, result.stderr).toBe(0);
      expect(result.dockerArgs).toEqual([...composeArgs(), 'up', '-d']);
      expect(result.dockerSaw).toEqual([HELD, FD9_ON_LOCK]);
    });

    it('FON-006: lo stesso padre senza DC_LOCKED: dc apre dc.lock da sé e aspetta il blocco del padre; con DC_LOCK_WAIT=1 esce con 75, senza chiamare docker', () => {
      const result = runDc(['up', '-d'], { env: { DC_LOCK_WAIT: '1' }, parent: PARENT_HOLDS_LOCK });
      expect(result.status, result.stderr).toBe(75);
      expect(result.stderr).toContain('dc.lock');
      expect(result.dockerArgs, 'docker chiamato').toBeUndefined();
    });

    // Etichette entro 40 caratteri: Vitest accorcia quelle più lunghe nel nome della prova. Con un altro file il
    // padre ne tiene il blocco; con dc.lock il blocco lo tiene un altro processo.
    it.each<{ label: string; parent: string; holder: boolean }>([
      { label: 'senza il descrittore 9', parent: PARENT_NO_FD9, holder: false },
      { label: 'con il descrittore 9 su un altro file', parent: PARENT_OTHER_FILE, holder: false },
      { label: 'con fd 9 su dc.lock, preso da un altro', parent: PARENT_FD9_WITHOUT_LOCK, holder: true },
    ])(
      'FON-006: up -d $label esce con 1 e un messaggio che nomina DC_LOCKED, senza aspettare e senza chiamare docker',
      async ({ parent, holder }) => {
        // dc.lock c'è: manca solo il descrittore 9 giusto con il blocco.
        writeFileSync(lockPath, '');
        if (holder) await holdLock(lockPath);
        const result = runDc(['up', '-d'], { env: { DC_LOCKED: '1' }, parent });
        expect(result.status, result.stderr).toBe(1);
        expect(result.stderr).toContain('DC_LOCKED');
        expect(result.dockerArgs, 'docker chiamato').toBeUndefined();
        expect(lockState(lockPath)).toBe(holder ? 'occupato' : 'libero');
      },
    );

    it.each(NEVER_LOCKING)(
      'FON-006: %j con DC_LOCKED=1 e senza descrittore 9 non controlla nulla: chiama docker compose con gli argomenti di oggi',
      (args) => {
        const result = runDc(args, { env: { DC_LOCKED: '1' }, parent: PARENT_NO_FD9 });
        expect(result.status, result.stderr).toBe(0);
        expect(result.dockerArgs).toEqual([...composeArgs(), ...args]);
      },
    );

    it('FON-006: con DC_LOCKED=1, senza descrittore 9 e senza deploy-env, l’errore di up -d è quello di deploy-env, il primo controllo', () => {
      rmSync(join(root, 'deploy-env'));
      const result = runDc(['up', '-d'], { env: { DC_LOCKED: '1' }, parent: PARENT_NO_FD9 });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('deploy-env');
      expect(result.dockerArgs, 'docker chiamato').toBeUndefined();
    });
  });
});

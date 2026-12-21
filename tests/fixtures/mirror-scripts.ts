// Una cartella di prova per gli script della copia specchio (08 OPS-008, §pgBackRest «Copia specchio»; OPS-T01b, note
// del piano): infra/scripts/backup-mirror.sh, check-mirror-sync.sh e check-mirror-record.sh, con il file comune
// infra/scripts/mirror-env.sh. Gli script girano con `bash`, come sui server, e trovano nel PATH (prima di /usr/bin e
// /bin) tre programmi finti, in una cartella con uno spazio nel nome:
// - `rclone`: scrive ogni chiamata in rclone-calls, le variabili RCLONE_CONFIG_* che riceve in rclone-env e che cosa
//   vede del blocco di dc in rclone-lock; `version` stampa rclone-version.out; `sync` scrive sync.stdout e sync.stderr,
//   aspetta sync.seconds secondi se il file c'è e termina con sync.code; `check` scrive due righe riconoscibili e
//   termina con check.code; ogni altra chiamata termina con 99;
// - `ssh`: scrive ogni chiamata in ssh-calls, due righe riconoscibili (REMOTE_STDOUT e REMOTE_STDERR) e termina con il
//   codice della riga di ssh-codes il cui testo è uguale agli argomenti dopo `--` uniti da spazi, oppure con ssh.code;
// - `timeout`: scrive ogni chiamata in timeout-calls, poi toglie la durata ed esegue il resto (così `timeout 3h rclone
//   sync …` arriva al rclone finto).
// Nient'altro: niente rete, niente ssh né rclone veri. Il file di ambiente backup-mirror.env sta nella cartella di
// MIRROR_ENV_DIR (permessi 600), il blocco di dc in DC_ROOT/dc.lock.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCRIPTS_DIR = fileURLToPath(new URL('../../infra/scripts/', import.meta.url));

/** Il primo dei percorsi che esiste: i programmi veri, chiamati con il percorso intero. */
function firstExisting(...paths: string[]): string {
  const found = paths.find((path) => existsSync(path));
  if (found === undefined) throw new Error(`Nessuno di questi percorsi esiste: ${paths.join(', ')}`);
  return found;
}

export const FLOCK = firstExisting('/usr/bin/flock', '/bin/flock');

/** I valori di prova di backup-mirror.env, nell'ordine del file. Le quattro chiavi sono riconoscibili. */
export const MIRROR_ENV: Readonly<Record<string, string>> = {
  MIRROR_SRC_ENDPOINT: 'fsn1.your-objectstorage.com',
  MIRROR_SRC_BUCKET: 'origine-di-prova',
  MIRROR_SRC_REGION: 'fsn1',
  MIRROR_SRC_ACCESS_KEY_ID: 'PROVAsrcACCESSkey0001',
  MIRROR_SRC_SECRET_ACCESS_KEY: 'PROVAsrcSECRET/key+0002=',
  MIRROR_DST_ENDPOINT: 'nbg1.your-objectstorage.com',
  MIRROR_DST_BUCKET: 'specchio-di-prova',
  MIRROR_DST_REGION: 'nbg1',
  MIRROR_DST_ACCESS_KEY_ID: 'PROVAdstACCESSkey0003',
  MIRROR_DST_SECRET_ACCESS_KEY: 'PROVAdstSECRET/key+0004=',
  MIRROR_RECORD_SSH_HOST: '192.0.2.44',
  MIRROR_RECORD_SSH_KEY: '/percorso/di/prova/chiave-specchio',
};

/** Le quattro chiavi S3: non compaiono mai nell'uscita né sulla riga di comando di un programma. */
export const SECRET_VALUES = [
  MIRROR_ENV.MIRROR_SRC_ACCESS_KEY_ID,
  MIRROR_ENV.MIRROR_SRC_SECRET_ACCESS_KEY,
  MIRROR_ENV.MIRROR_DST_ACCESS_KEY_ID,
  MIRROR_ENV.MIRROR_DST_SECRET_ACCESS_KEY,
] as string[];

/** Tutti i valori del file, tranne quelli corti e comuni (le regioni). */
export const ALL_VALUES = Object.values(MIRROR_ENV).filter((value) => value.length >= 8);

/** Il testo del file di ambiente: un commento, una riga vuota, poi una riga per variabile. */
export function mirrorEnvText(env: Readonly<Record<string, string>> = MIRROR_ENV): string {
  return [
    '# backup-mirror.env di prova',
    '',
    ...Object.entries(env).map(([name, value]) => `${name}=${value}`),
    '',
  ].join('\n');
}

/** Le variabili di rclone che gli script devono definire, ordinate per nome (OPS-T01b, nota «Lettura»). */
export const RCLONE_CONFIG: readonly string[] = [
  `RCLONE_CONFIG_MIRRORDST_ACCESS_KEY_ID=${MIRROR_ENV.MIRROR_DST_ACCESS_KEY_ID}`,
  `RCLONE_CONFIG_MIRRORDST_ENDPOINT=${MIRROR_ENV.MIRROR_DST_ENDPOINT}`,
  'RCLONE_CONFIG_MIRRORDST_NO_CHECK_BUCKET=true',
  'RCLONE_CONFIG_MIRRORDST_PROVIDER=Hetzner',
  `RCLONE_CONFIG_MIRRORDST_REGION=${MIRROR_ENV.MIRROR_DST_REGION}`,
  `RCLONE_CONFIG_MIRRORDST_SECRET_ACCESS_KEY=${MIRROR_ENV.MIRROR_DST_SECRET_ACCESS_KEY}`,
  'RCLONE_CONFIG_MIRRORDST_TYPE=s3',
  `RCLONE_CONFIG_MIRRORSRC_ACCESS_KEY_ID=${MIRROR_ENV.MIRROR_SRC_ACCESS_KEY_ID}`,
  `RCLONE_CONFIG_MIRRORSRC_ENDPOINT=${MIRROR_ENV.MIRROR_SRC_ENDPOINT}`,
  'RCLONE_CONFIG_MIRRORSRC_PROVIDER=Hetzner',
  `RCLONE_CONFIG_MIRRORSRC_REGION=${MIRROR_ENV.MIRROR_SRC_REGION}`,
  `RCLONE_CONFIG_MIRRORSRC_SECRET_ACCESS_KEY=${MIRROR_ENV.MIRROR_SRC_SECRET_ACCESS_KEY}`,
  'RCLONE_CONFIG_MIRRORSRC_TYPE=s3',
];

/** Le righe riconoscibili dei programmi finti. Senza apici: stanno fra apici singoli negli script finti. */
export const REMOTE_STDOUT = 'PROVA-REMOTO-STDOUT: riga del comando remoto su stdout';
export const REMOTE_STDERR = 'PROVA-REMOTO-STDERR: riga del comando remoto su stderr';
export const CHECK_STDOUT = 'PROVA-RCLONE-CHECK-STDOUT: 0 differences found';
export const CHECK_STDERR = 'PROVA-RCLONE-CHECK-STDERR: dettagli del controllo';

/** La risposta di `rclone version` del pacchetto ufficiale fissato in infra/README.md. */
export const VERSION_OUT = 'rclone v1.76.0\n- os/version: ubuntu 26.04 (64 bit)\n- go/version: go1.25.4\n';

function fakeRclone(dir: string): string {
  return `#!/bin/sh
dir='${dir}'
{
  for arg in "$@"; do printf '%s\\037' "$arg"; done
  printf '\\036'
} >>"$dir/rclone-calls"
env | grep '^RCLONE_CONFIG_' | LC_ALL=C sort >"$dir/rclone-env"
if [ "\${DC_LOCKED+x}" = x ]; then locked="DC_LOCKED=$DC_LOCKED"; else locked='DC_LOCKED assente'; fi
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
printf '%s\\037%s\\037%s\\037\\036' "$1" "$locked" "$lock" >>"$dir/rclone-lock"
case "$1" in
version)
  cat "$dir/rclone-version.out"
  exit 0
  ;;
sync)
  cat "$dir/sync.stdout"
  cat "$dir/sync.stderr" >&2
  if [ -f "$dir/sync.seconds" ]; then sleep "$(cat "$dir/sync.seconds")"; fi
  exit "$(cat "$dir/sync.code")"
  ;;
check)
  echo '${CHECK_STDOUT}'
  echo '${CHECK_STDERR}' >&2
  exit "$(cat "$dir/check.code")"
  ;;
esac
echo 'rclone finto: chiamata fuori dal contratto' >&2
exit 99
`;
}

function fakeSsh(dir: string): string {
  return `#!/bin/sh
dir='${dir}'
{
  for arg in "$@"; do printf '%s\\037' "$arg"; done
  printf '\\036'
} >>"$dir/ssh-calls"
echo '${REMOTE_STDOUT}'
echo '${REMOTE_STDERR}' >&2
remote=''
seen=''
for arg in "$@"; do
  if [ -n "$seen" ]; then
    if [ -z "$remote" ]; then remote=$arg; else remote="$remote $arg"; fi
  elif [ "$arg" = '--' ]; then
    seen=1
  fi
done
if [ -f "$dir/ssh-codes" ]; then
  code=$(awk -F '\\t' -v remote="$remote" '$1 == remote { print $2; exit }' "$dir/ssh-codes")
  if [ -n "$code" ]; then exit "$code"; fi
fi
exit "$(cat "$dir/ssh.code")"
`;
}

function fakeTimeout(dir: string): string {
  return `#!/bin/sh
{
  for arg in "$@"; do printf '%s\\037' "$arg"; done
  printf '\\036'
} >>'${dir}/timeout-calls'
shift
exec "$@"
`;
}

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

/** Le chiamate scritte da un programma finto, ognuna con i suoi argomenti; nessuna se il file non c'è. */
export function readCalls(file: string): string[][] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\x1e')
    .slice(0, -1)
    .map((call) => call.split('\x1f').slice(0, -1));
}

/** Le risposte dei programmi finti in un caso. */
export interface FakeAnswers {
  /** L'uscita di `rclone version` (predefinita VERSION_OUT). */
  version?: string;
  /** Uscita, errori, durata e codice di `rclone sync` (predefiniti: niente, niente, subito, 0). */
  sync?: { stdout?: string; stderr?: string; seconds?: number; code?: number };
  /** Il codice di `rclone check` (predefinito 0). */
  checkCode?: number;
  /** Il codice di ssh (predefinito 0). */
  sshCode?: number;
  /** I codici di ssh per comando remoto (gli argomenti dopo `--` uniti da spazi). */
  sshCodes?: Readonly<Record<string, number>>;
  /** Il testo di backup-mirror.env (predefinito mirrorEnvText()); null: il file non c'è. */
  envText?: string | null;
  /** I permessi di backup-mirror.env (predefiniti 600). */
  envMode?: number;
}

export interface ScriptRun {
  status: number | null;
  stdout: string;
  stderr: string;
  rcloneCalls: string[][];
  /** Le variabili RCLONE_CONFIG_* viste dall'ultima chiamata a rclone, ordinate. */
  rcloneEnv: string[];
  /** Per ogni chiamata a rclone: il comando, DC_LOCKED e il blocco di dc. */
  rcloneLock: string[][];
  sshCalls: string[][];
  timeoutCalls: string[][];
}

/** La cartella di prova di un test: si crea in beforeEach e si cancella in afterEach con cleanup(). */
export class MirrorSandbox {
  readonly root: string;
  readonly binDir: string;
  readonly envDir: string;
  readonly lockPath: string;
  private holders: ChildProcess[] = [];

  constructor() {
    this.root = mkdtempSync(join(tmpdir(), 'ops-t01b-specchio-'));
    if (this.root.includes("'")) throw new Error(`la cartella temporanea ha un apice nel nome: ${this.root}`);
    this.binDir = join(this.root, 'bin finti');
    mkdirSync(this.binDir);
    writeExecutable(join(this.binDir, 'rclone'), fakeRclone(this.root));
    writeExecutable(join(this.binDir, 'ssh'), fakeSsh(this.root));
    writeExecutable(join(this.binDir, 'timeout'), fakeTimeout(this.root));
    this.envDir = join(this.root, 'env');
    mkdirSync(this.envDir, { mode: 0o700 });
    this.lockPath = join(this.root, 'dc.lock');
  }

  /** Il percorso di backup-mirror.known_hosts che gli script passano a ssh. */
  get knownHostsPath(): string {
    return join(this.envDir, 'backup-mirror.known_hosts');
  }

  /**
   * Esegue `bash infra/scripts/<script> <args>` con i programmi finti, MIRROR_ENV_DIR e DC_ROOT nella cartella di prova
   * e le risposte del caso; `env` aggiunge o sostituisce variabili.
   */
  run(script: string, args: string[] = [], answers: FakeAnswers = {}, env: Record<string, string> = {}): ScriptRun {
    const envFile = join(this.envDir, 'backup-mirror.env');
    rmSync(envFile, { force: true });
    if (answers.envText !== null) {
      writeFileSync(envFile, answers.envText ?? mirrorEnvText());
      chmodSync(envFile, answers.envMode ?? 0o600);
    }
    writeFileSync(join(this.root, 'rclone-version.out'), answers.version ?? VERSION_OUT);
    writeFileSync(join(this.root, 'sync.stdout'), answers.sync?.stdout ?? '');
    writeFileSync(join(this.root, 'sync.stderr'), answers.sync?.stderr ?? '');
    rmSync(join(this.root, 'sync.seconds'), { force: true });
    if (answers.sync?.seconds !== undefined)
      writeFileSync(join(this.root, 'sync.seconds'), String(answers.sync.seconds));
    writeFileSync(join(this.root, 'sync.code'), String(answers.sync?.code ?? 0));
    writeFileSync(join(this.root, 'check.code'), String(answers.checkCode ?? 0));
    writeFileSync(join(this.root, 'ssh.code'), String(answers.sshCode ?? 0));
    rmSync(join(this.root, 'ssh-codes'), { force: true });
    if (answers.sshCodes !== undefined) {
      const lines = Object.entries(answers.sshCodes).map(([remote, code]) => `${remote}\t${code}\n`);
      writeFileSync(join(this.root, 'ssh-codes'), lines.join(''));
    }
    for (const file of ['rclone-calls', 'rclone-env', 'rclone-lock', 'ssh-calls', 'timeout-calls']) {
      rmSync(join(this.root, file), { force: true });
    }
    const childEnv: Record<string, string> = {
      PATH: `${this.binDir}:/usr/bin:/bin`,
      TMPDIR: tmpdir(),
      HOME: this.root,
      MIRROR_ENV_DIR: this.envDir,
      DC_ROOT: this.root,
      ...env,
    };
    const result = spawnSync('bash', [join(SCRIPTS_DIR, script), ...args], {
      cwd: this.root,
      // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
      env: childEnv as NodeJS.ProcessEnv,
      encoding: 'utf8',
      timeout: 20_000,
    });
    if (result.error) throw result.error;
    const rcloneEnvFile = join(this.root, 'rclone-env');
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      rcloneCalls: readCalls(join(this.root, 'rclone-calls')),
      rcloneEnv: existsSync(rcloneEnvFile) ? readFileSync(rcloneEnvFile, 'utf8').split('\n').filter(Boolean) : [],
      rcloneLock: readCalls(join(this.root, 'rclone-lock')),
      sshCalls: readCalls(join(this.root, 'ssh-calls')),
      timeoutCalls: readCalls(join(this.root, 'timeout-calls')),
    };
  }

  /**
   * Un altro processo prende il blocco di dc.lock e lo tiene per 30 secondi, più di ogni prova. La promessa si risolve
   * quando ha scritto «pronto», con il blocco già preso.
   */
  async holdLock(): Promise<void> {
    const holder = spawn(FLOCK, ['-o', this.lockPath, '/bin/sh', '-c', 'echo pronto; exec /bin/sleep 30'], {
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: '/usr/bin:/bin' } as unknown as NodeJS.ProcessEnv,
    });
    this.holders.push(holder);
    await new Promise<void>((resolve, reject) => {
      let out = '';
      const timer = setTimeout(
        () => reject(new Error('chi tiene il blocco non ha scritto «pronto» entro 10 s')),
        10_000,
      );
      holder.stdout?.setEncoding('utf8');
      holder.stdout?.on('data', (chunk: string) => {
        out += chunk;
        if (out.includes('pronto\n')) {
          clearTimeout(timer);
          resolve();
        }
      });
      holder.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  cleanup(): void {
    for (const holder of this.holders) {
      if (holder.pid !== undefined && holder.exitCode === null && holder.signalCode === null) {
        try {
          process.kill(-holder.pid, 'SIGKILL');
        } catch {
          // Già terminato.
        }
      }
    }
    this.holders = [];
    rmSync(this.root, { recursive: true, force: true });
  }
}

/** Il testo di un file di infra/scripts/. */
export function scriptText(script: string): string {
  return readFileSync(join(SCRIPTS_DIR, script), 'utf8');
}

/** Nessuno dei valori compare nel testo. */
export function leakedValues(text: string, values: readonly string[]): string[] {
  return values.filter((value) => text.includes(value));
}

/** Le opzioni di ssh comuni a backup-mirror.sh e check-mirror-record.sh, fino a `--` compreso. */
export function sshPrefix(knownHostsPath: string): string[] {
  return [
    '-i',
    MIRROR_ENV.MIRROR_RECORD_SSH_KEY as string,
    '-o',
    `UserKnownHostsFile=${knownHostsPath}`,
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=30',
    `deploy@${MIRROR_ENV.MIRROR_RECORD_SSH_HOST}`,
    '--',
  ];
}

/** Le varianti del file di ambiente che gli script rifiutano, con il pezzo che l'errore deve nominare. */
export const BAD_ENV_FILES: [label: string, text: string, named: string][] = [
  [
    'senza MIRROR_DST_REGION',
    mirrorEnvText(Object.fromEntries(Object.entries(MIRROR_ENV).filter(([name]) => name !== 'MIRROR_DST_REGION'))),
    'MIRROR_DST_REGION',
  ],
  ['con MIRROR_SRC_BUCKET vuota', mirrorEnvText({ ...MIRROR_ENV, MIRROR_SRC_BUCKET: '' }), 'MIRROR_SRC_BUCKET'],
  [
    'con un segnaposto CAMBIA in MIRROR_DST_SECRET_ACCESS_KEY',
    mirrorEnvText({ ...MIRROR_ENV, MIRROR_DST_SECRET_ACCESS_KEY: 'CAMBIA' }),
    'MIRROR_DST_SECRET_ACCESS_KEY',
  ],
  [
    'con MIRROR_RECORD_SSH_HOST ripetuta',
    `${mirrorEnvText()}MIRROR_RECORD_SSH_HOST=192.0.2.45\n`,
    'MIRROR_RECORD_SSH_HOST',
  ],
  ['con un nome sconosciuto', `${mirrorEnvText()}MIRROR_SRC_REGOIN=fsn1\n`, 'MIRROR_SRC_REGOIN'],
];

/** Righe in una forma non ammessa: l'errore nomina il numero della riga (la riga 15, dopo le quattordici di prima). */
export const BAD_ENV_LINES: [label: string, line: string][] = [
  ['export davanti al nome', 'export MIRROR_EXTRA=valore'],
  ['spazi attorno a =', 'MIRROR_EXTRA = valore'],
  ['il valore fra virgolette', 'MIRROR_EXTRA="valore"'],
  ['un commento in coda', 'MIRROR_EXTRA=valore # nota'],
];

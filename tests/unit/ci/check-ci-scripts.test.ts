import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Gli script con la logica di shell dei passi di .github/workflows/ci.yml (01 §CI/CD e FON-T08, note del piano, «Test»:
// gli script check-*.sh della logica di ci.yml hanno i loro test, con programmi finti):
// - infra/scripts/check-ci-roles.sh (passo «Ruoli del database», FON-003): legge le password dei ruoli dagli indirizzi di
//   .env.test.owner.example e .env.test.example, controlla il ruolo di ogni indirizzo e lancia
//   `bash infra/postgres/init/01-roles.sh` dalla radice, con le quattro password, ROLES_TEMPLATE e le variabili PG* e
//   ROLES_ALLOW_CREATEDB del passo; un errore nomina il file e la variabile, mai la password (00 §4.2);
// - infra/scripts/check-ci-s3.sh <file> (passo «Emulatore S3», FON-005): ripete
//   `curl -sS --max-time 5 --aws-sigv4 aws:amz:<regione>:s3 --user <chiave>:<segreto> <endpoint>/<bucket>?versioning`
//   finché la risposta contiene <Status>Enabled</Status>, al più S3_WAIT_ATTEMPTS volte (30), con `sleep 2` in mezzo;
// - infra/scripts/check-ci-test-int.sh (passo «Test di integrazione», FON-005, R-DATI-7): `NO_COLOR=1 pnpm test:int
//   --reporter=verbose --reporter=github-actions` dalla radice (il secondo reporter tiene le annotazioni dei test rossi,
//   che un reporter scritto sulla riga di comando toglierebbe), con l'annotazione ::notice dei test saltati letta
//   dall'ultima riga di riepilogo di Vitest (::warning:: senza riepilogo) e il codice di pnpm;
// - infra/scripts/check-actionlint.sh (passo «actionlint»): solo il testo, perché scarica dalla rete.
// Gli script girano con `bash`, come in CI, con un PATH che comincia con i programmi finti (psql, curl, sleep, pnpm),
// scritti in una cartella temporanea, e con un ambiente scritto per intero. Dove serve la radice del repository, lo
// script è copiato in un repository finto (<radice>/infra/scripts/), con un 01-roles.sh finto e gli esempi scritti dal
// caso; le prove con gli esempi veri usano gli script del repository. Niente rete, niente Docker, niente database.

const REPO_ROOT = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));
const repoPath = (rel: string) => join(REPO_ROOT, rel);

const ROLES_SCRIPT = 'infra/scripts/check-ci-roles.sh';
const S3_SCRIPT = 'infra/scripts/check-ci-s3.sh';
const TEST_INT_SCRIPT = 'infra/scripts/check-ci-test-int.sh';
const ACTIONLINT_SCRIPT = 'infra/scripts/check-actionlint.sh';

/** Il primo dei percorsi che esiste. */
function firstExisting(...paths: string[]): string {
  const found = paths.find((path) => existsSync(path));
  if (found === undefined) throw new Error(`Nessuno di questi percorsi esiste: ${paths.join(', ')}`);
  return found;
}

const BASH = firstExisting('/usr/bin/bash', '/bin/bash');

/** Il tempo massimo di un'esecuzione di uno script. */
const SPAWN_TIMEOUT_MS = 15_000;
/**
 * Le opzioni del describe esterno, che i describe interni e le loro prove ereditano: sotto carico il limite predefinito
 * di Vitest (5 s) non basta.
 */
const SUITE_OPTIONS = { timeout: 30_000 };

/** Una parola per sh, tra apici singoli. */
const sh = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

// --- infra/compose.dev.yml ----------------------------------------------------------------------------------------------

const COMPOSE_DEV = readFileSync(repoPath('infra/compose.dev.yml'), 'utf8');

/** Il valore dell'unica riga «  NOME: valore» di compose.dev.yml (anche fra apici singoli). */
function composeValue(name: string): string {
  const values = [...COMPOSE_DEV.matchAll(new RegExp(`^[ \\t]+${name}:[ \\t]*'?([^'\\s]+)'?[ \\t]*$`, 'gm'))].map(
    (match) => match[1] ?? '',
  );
  const [value] = values;
  if (values.length !== 1 || !value) {
    throw new Error(`infra/compose.dev.yml: attesa una sola riga «${name}: …», trovate ${values.length}`);
  }
  return value;
}

/** La porta di 127.0.0.1 pubblicata per la porta S3 (8333) del servizio s3 di compose.dev.yml. */
function composeS3Port(): string {
  const port = /'127\.0\.0\.1:(\d+):8333'/.exec(COMPOSE_DEV)?.[1];
  if (port === undefined)
    throw new Error("infra/compose.dev.yml: manca la porta '127.0.0.1:<porta>:8333' del servizio s3");
  return port;
}

/** Il valore dell'ultima riga NOME=… di un file di esempio del repository. */
function exampleValue(file: string, name: string): string {
  const values = readFileSync(repoPath(file), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith(`${name}=`))
    .map((line) => line.slice(name.length + 1));
  const value = values.at(-1);
  if (!value) throw new Error(`${file}: manca ${name}`);
  return value;
}

// --- Cartelle e programmi finti ---------------------------------------------------------------------------------------

let root: string;
/** Il repository finto, con le copie degli script. */
let tree: string;
/** I programmi finti, primi nel PATH. */
let binDir: string;
/** Le registrazioni dei programmi finti. */
let logDir: string;
/** Le risposte dei programmi finti scelte dal caso. */
let answerDir: string;
/** TMPDIR degli script. */
let tmpDir: string;
let homeDir: string;
/** La cartella corrente degli script: vuota, fuori dal repository. */
let workDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fon-t08-ci-scripts-'));
  if (root.includes("'")) throw new Error(`la cartella temporanea ha un apice nel nome: ${root}`);
  tree = join(root, 'repository');
  binDir = join(root, 'bin');
  logDir = join(root, 'registro');
  answerDir = join(root, 'risposte');
  tmpDir = join(root, 'tmp');
  homeDir = join(root, 'home');
  workDir = join(root, 'lavoro');
  for (const dir of [tree, binDir, logDir, answerDir, tmpDir, homeDir, workDir]) mkdirSync(dir, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeExecutable(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** Copia uno script del repository nel repository finto, allo stesso percorso, e ne restituisce il percorso. */
function copyIntoTree(rel: string): string {
  const target = join(tree, rel);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(repoPath(rel), target);
  chmodSync(target, 0o755);
  return target;
}

/**
 * Un programma finto che registra ogni chiamata: il numero in <nome>-conteggio, poi per la chiamata n gli argomenti
 * (<nome>-<n>.argomenti, ognuno chiuso da \x1f), la cartella corrente (<nome>-<n>.cartella) e l'ambiente
 * (<nome>-<n>.ambiente, l'uscita di env). Poi le righe `answer`, che rispondono come vuole il caso.
 */
function recorder(name: string, answer: string[]): string {
  return [
    '#!/bin/sh',
    `log=${sh(logDir)}`,
    `n=$(($(cat "$log/${name}-conteggio" 2>/dev/null || echo 0) + 1))`,
    `echo "$n" > "$log/${name}-conteggio"`,
    `for a in "$@"; do printf '%s\\037' "$a"; done > "$log/${name}-$n.argomenti"`,
    `pwd -P > "$log/${name}-$n.cartella"`,
    `env > "$log/${name}-$n.ambiente"`,
    ...answer,
    '',
  ].join('\n');
}

interface Call {
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const index = line.indexOf('=');
    if (index > 0) env[line.slice(0, index)] = line.slice(index + 1);
  }
  return env;
}

/** Le chiamate registrate dal programma finto `name`, nell'ordine; nessuna se non è mai partito. */
function readCalls(name: string): Call[] {
  const countFile = join(logDir, `${name}-conteggio`);
  if (!existsSync(countFile)) return [];
  const count = Number(readFileSync(countFile, 'utf8').trim());
  return Array.from({ length: count }, (_, index) => {
    const base = join(logDir, `${name}-${index + 1}`);
    return {
      args: readFileSync(`${base}.argomenti`, 'utf8').split('\x1f').slice(0, -1),
      cwd: readFileSync(`${base}.cartella`, 'utf8').replace(/\n$/, ''),
      env: parseEnv(readFileSync(`${base}.ambiente`, 'utf8')),
    };
  });
}

/** Solo le variabili `names` di un ambiente registrato, quelle che ci sono. */
function pick(env: Record<string, string>, names: readonly string[]): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of names) {
    const value = env[name];
    if (value !== undefined) picked[name] = value;
  }
  return picked;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Lancia `bash <script> <argomenti>` con un ambiente scritto per intero, dalla cartella vuota workDir. */
function runScript(script: string, args: string[] = [], env: Record<string, string> = {}): Run {
  const childEnv: Record<string, string> = { PATH: `${binDir}:/usr/bin:/bin`, HOME: homeDir, TMPDIR: tmpDir, ...env };
  const result = spawnSync(BASH, [script, ...args], {
    cwd: workDir,
    // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
    env: childEnv as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: SPAWN_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** 00 §4.2: nessuno dei valori sull'uscita o sugli errori dello script. */
function expectNoValues(run: Run, values: string[]): void {
  for (const value of values) {
    expect(run.stdout.includes(value), `un valore segreto sull'uscita: ${value}`).toBe(false);
    expect(run.stderr.includes(value), `un valore segreto sugli errori: ${value}`).toBe(false);
  }
}

const errorLines = (run: Run) => run.stderr.split('\n').filter((line) => line.startsWith('ERRORE: '));

// --- check-ci-roles.sh ------------------------------------------------------------------------------------------------

type Role = 'app_owner' | 'app_user' | 'app_worker' | 'app_jobs';
const OWNER_FILE = '.env.test.owner.example';
const TEST_FILE = '.env.test.example';
type ExampleFile = typeof OWNER_FILE | typeof TEST_FILE;

/** Le quattro variabili degli esempi dei test, con il loro file, il ruolo e la variabile di 01-roles.sh. */
interface RoleUrl {
  file: ExampleFile;
  name: string;
  role: Role;
  passwordVar: string;
  /** La variabile di psql (-v) con cui 01-roles.sh passa la password al modello. */
  psqlVar: string;
}

const ROLE_URLS: RoleUrl[] = [
  {
    file: OWNER_FILE,
    name: 'TEST_DATABASE_OWNER_URL',
    role: 'app_owner',
    passwordVar: 'APP_OWNER_PASSWORD',
    psqlVar: 'owner_password',
  },
  {
    file: TEST_FILE,
    name: 'TEST_DATABASE_APP_URL',
    role: 'app_user',
    passwordVar: 'APP_USER_PASSWORD',
    psqlVar: 'user_password',
  },
  {
    file: TEST_FILE,
    name: 'TEST_DATABASE_WORKER_URL',
    role: 'app_worker',
    passwordVar: 'APP_WORKER_PASSWORD',
    psqlVar: 'worker_password',
  },
  {
    file: TEST_FILE,
    name: 'TEST_DATABASE_JOBS_URL',
    role: 'app_jobs',
    passwordVar: 'APP_JOBS_PASSWORD',
    psqlVar: 'jobs_password',
  },
];

/** Le password degli esempi del repository finto: non devono mai arrivare all'uscita o agli errori. */
const FAKE_PASSWORDS: Record<Role, string> = {
  app_owner: 'VALORE-PROVA-pw-owner',
  app_user: 'VALORE-PROVA-pw-user',
  app_worker: 'VALORE-PROVA-pw-worker',
  app_jobs: 'VALORE-PROVA-pw-jobs',
};
/** Una password finta per gli indirizzi scritti dal caso. */
const CASE_PASSWORD = 'VALORE-PROVA-pw-del-caso';
const ALL_FAKE_PASSWORDS = [...Object.values(FAKE_PASSWORDS), CASE_PASSWORD];

/** Le variabili PG* del passo «Ruoli del database» (il servizio PostgreSQL del job). */
const PG_ENV: Record<string, string> = {
  PGHOST: '127.0.0.1',
  PGPORT: '5432',
  PGUSER: 'postgres',
  PGPASSWORD: 'VALORE-PROVA-password-postgres',
  PGDATABASE: 'app',
};
const PG_NAMES = Object.keys(PG_ENV);
/** Le variabili che 01-roles.sh legge. */
const ROLES_ENV_NAMES = [
  ...ROLE_URLS.map((url) => url.passwordVar),
  'ROLES_TEMPLATE',
  ...PG_NAMES,
  'ROLES_ALLOW_CREATEDB',
];

const dbUrl = (role: string, password: string) => `postgres://${role}:${password}@127.0.0.1:5432/app`;

/**
 * Scrive i due esempi del repository finto: per ogni variabile la riga valida, oppure quella scelta dal caso in
 * `changes` (null: nessuna riga). Intorno, righe come quelle degli esempi veri.
 */
function writeRoleExamples(changes: Record<string, string | null> = {}): void {
  const linesOf = (file: ExampleFile) =>
    ROLE_URLS.filter((url) => url.file === file).flatMap((url) => {
      const change = changes[url.name];
      if (change === null) return [];
      return [change ?? `${url.name}=${dbUrl(url.role, FAKE_PASSWORDS[url.role])}`];
    });
  writeFileSync(
    join(tree, OWNER_FILE),
    ['# Credenziali del proprietario per i test (esempio finto).', ...linesOf(OWNER_FILE), ''].join('\n'),
  );
  writeFileSync(
    join(tree, TEST_FILE),
    [
      '# Variabili dei test (esempio finto).',
      'NODE_ENV=test',
      '',
      ...linesOf(TEST_FILE),
      `DATABASE_JOBS_URL=${dbUrl('app_jobs', FAKE_PASSWORDS.app_jobs)}`,
      'S3_BUCKET=app-dev',
      '',
    ].join('\n'),
  );
}

/** Gli argomenti di psql dopo -v, come NOME=valore. */
function psqlVariables(args: string[]): Record<string, string> {
  const variables: Record<string, string> = {};
  args.forEach((arg, index) => {
    const next = args[index + 1];
    if (arg !== '-v' || next === undefined) return;
    const equals = next.indexOf('=');
    variables[next.slice(0, equals)] = next.slice(equals + 1);
  });
  return variables;
}

const optionValue = (args: string[], option: string) => {
  const index = args.indexOf(option);
  return index < 0 ? undefined : args[index + 1];
};

// --- check-ci-s3.sh ---------------------------------------------------------------------------------------------------

/** Le variabili S3 del file di prova; chiave e segreto non devono mai arrivare all'uscita o agli errori. */
const S3_VALUES = {
  S3_ENDPOINT: 'http://s3-finto.example:9000',
  S3_REGION: 'regione-di-prova',
  S3_BUCKET: 'bucket-di-prova',
  S3_ACCESS_KEY_ID: 'VALORE-PROVA-chiave-s3',
  S3_SECRET_ACCESS_KEY: 'VALORE-PROVA-segreto-s3',
};
type S3Name = keyof typeof S3_VALUES;
const S3_NAMES = Object.keys(S3_VALUES) as S3Name[];
const S3_SECRETS = [S3_VALUES.S3_ACCESS_KEY_ID, S3_VALUES.S3_SECRET_ACCESS_KEY];

/** Gli argomenti di curl per le variabili date, come li vuole il contratto. */
const curlArgs = (values: Record<S3Name, string>) => [
  '-sS',
  '--max-time',
  '5',
  '--aws-sigv4',
  `aws:amz:${values.S3_REGION}:s3`,
  '--user',
  `${values.S3_ACCESS_KEY_ID}:${values.S3_SECRET_ACCESS_KEY}`,
  `${values.S3_ENDPOINT}/${values.S3_BUCKET}?versioning`,
];

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n';
const S3_NS = 'xmlns="http://s3.amazonaws.com/doc/2006-03-01/"';
/** Le risposte di GetBucketVersioning: attivo, mai impostato, sospeso. */
const ENABLED = `${XML_HEAD}<VersioningConfiguration ${S3_NS}><Status>Enabled</Status></VersioningConfiguration>`;
const NEVER_SET = `${XML_HEAD}<VersioningConfiguration ${S3_NS}></VersioningConfiguration>`;
const SUSPENDED = `${XML_HEAD}<VersioningConfiguration ${S3_NS}><Status>Suspended</Status></VersioningConfiguration>`;
/** Una risposta d'errore di S3, con un segno: le risposte non si stampano. */
const ANSWER_MARK = 'VALORE-PROVA-risposta';
const S3_ERROR = `${XML_HEAD}<Error><Code>NoSuchBucket</Code><Message>${ANSWER_MARK}</Message></Error>`;
const CURL_ERROR = 'curl: (7) Failed to connect to s3-finto.example port 9000 after 0 ms: Could not connect to server';

/** Una risposta del curl finto: uscita, errori, codice. */
interface CurlAnswer {
  out?: string;
  err?: string;
  code?: number;
}

/**
 * Il curl finto: registra la chiamata e risponde con curl-<n>.* (la risposta n del caso), oppure con curl.* (la risposta
 * predefinita del caso): uscita, errori e codice.
 */
function fakeCurl(): string {
  return recorder('curl', [
    `risposte=${sh(answerDir)}`,
    'r="$risposte/curl-$n"; [ -f "$r.codice" ] || r="$risposte/curl"',
    'if [ -f "$r.uscita" ]; then cat "$r.uscita"; fi',
    'if [ -f "$r.errori" ]; then cat "$r.errori" >&2; fi',
    'exit "$(cat "$r.codice")"',
  ]);
}

function writeCurlAnswer(prefix: string, answer: CurlAnswer): void {
  writeFileSync(join(answerDir, `${prefix}.codice`), String(answer.code ?? 0));
  if (answer.out !== undefined) writeFileSync(join(answerDir, `${prefix}.uscita`), answer.out);
  if (answer.err !== undefined) writeFileSync(join(answerDir, `${prefix}.errori`), `${answer.err}\n`);
}

/** Le risposte del curl finto: una per tentativo, nell'ordine, e quella dei tentativi successivi. */
function curlAnswers(sequence: CurlAnswer[], otherwise: CurlAnswer = { out: NEVER_SET }): void {
  sequence.forEach((answer, index) => writeCurlAnswer(`curl-${index + 1}`, answer));
  writeCurlAnswer('curl', otherwise);
}

/** Scrive il file delle variabili S3 (mai chiamato .env*: la sandbox ne nega la lettura) con le righe del caso. */
function writeS3File(values: Partial<Record<S3Name, string | null>> = {}): string {
  const path = join(root, 'variabili-s3');
  const lines = S3_NAMES.flatMap((name) => {
    const value = name in values ? values[name] : S3_VALUES[name];
    return value === null || value === undefined ? [] : [`${name}=${value}`];
  });
  writeFileSync(path, ['# Emulatore S3 (file di prova).', 'NODE_ENV=test', ...lines, ''].join('\n'));
  return path;
}

// --- check-ci-test-int.sh ---------------------------------------------------------------------------------------------

/**
 * Un'uscita di `pnpm test:int --reporter=verbose --reporter=github-actions` con Vitest 5.1.0 e NO_COLOR, con le righe di
 * riepilogo date.
 */
function vitestOutput(summary: string[], extra: string[] = []): string {
  return [
    '',
    '> gestionale-negozi@0.1.0 test:int /percorso/del/repository',
    '> vitest run --project int-app --project int-worker --reporter=verbose --reporter=github-actions',
    '',
    '',
    ' RUN  v5.1.0 /percorso/del/repository',
    '',
    ' ✓  int-app  tests/integration/app/roles.test.ts > FON-003: ogni ruolo ha il search_path fisso 12ms',
    ' ✓  int-app  tests/integration/app/isolation.test.ts > R-DATI-7: separazione dei negozi 840ms',
    ' ↓  int-worker  tests/integration/worker/billing.test.ts > BIL-006: sincronizzazione con Stripe',
    ...extra,
    '',
    ...summary,
    '   Start at  10:15:02',
    '   Duration  48.31s (transform 1.20s, setup 0ms, import 3.40s, tests 41.90s, environment 1ms)',
    '',
  ].join('\n');
}

interface SummaryCase {
  label: string;
  summary: string[];
  extra?: string[];
  skipped: number;
  code: number;
}

const SUMMARY_CASES: SummaryCase[] = [
  {
    label: 'con test saltati',
    summary: [' Test Files  27 passed | 2 skipped (29)', '      Tests  214 passed | 7 skipped (221)'],
    skipped: 7,
    code: 0,
  },
  {
    label: 'senza test saltati (la voce manca)',
    summary: [' Test Files  29 passed (29)', '      Tests  221 passed (221)'],
    skipped: 0,
    code: 0,
  },
  {
    label: 'con test falliti',
    summary: [
      ' Test Files  1 failed | 26 passed | 2 skipped (29)',
      '      Tests  2 failed | 209 passed | 3 skipped (214)',
    ],
    skipped: 3,
    code: 1,
  },
  {
    label: 'con tutte le voci di Vitest',
    summary: [
      ' Test Files  1 failed | 28 passed (29)',
      '      Tests  1 failed | 200 passed | 1 expected fail | 12 skipped | 3 todo (217)',
    ],
    skipped: 12,
    code: 1,
  },
  {
    label: 'con file saltati ma nessun test saltato (conta la riga Tests, non Test Files)',
    summary: [' Test Files  27 passed | 2 skipped (29)', '      Tests  221 passed (221)'],
    skipped: 0,
    code: 0,
  },
  {
    label: 'con una riga simile prima del riepilogo (conta l’ultima)',
    summary: [' Test Files  27 passed | 2 skipped (29)', '      Tests  214 passed | 7 skipped (221)'],
    extra: ['      Tests  5 passed | 99 skipped (104)'],
    skipped: 7,
    code: 0,
  },
];

const notice = (skipped: number) => `::notice title=Test di integrazione::${skipped} test saltati`;

/**
 * Il pnpm finto: registra la chiamata, scrive pnpm.uscita sull'uscita e, se c'è, pnpm.errori sugli errori, e termina
 * con pnpm.codice.
 */
function fakePnpm(): string {
  return recorder('pnpm', [
    `risposte=${sh(answerDir)}`,
    'cat "$risposte/pnpm.uscita"',
    'if [ -f "$risposte/pnpm.errori" ]; then cat "$risposte/pnpm.errori" >&2; fi',
    'exit "$(cat "$risposte/pnpm.codice")"',
  ]);
}

function pnpmAnswer(out: string, code: number, err?: string): void {
  writeFileSync(join(answerDir, 'pnpm.uscita'), out);
  writeFileSync(join(answerDir, 'pnpm.codice'), String(code));
  if (err !== undefined) writeFileSync(join(answerDir, 'pnpm.errori'), `${err}\n`);
}

// --- Prove ------------------------------------------------------------------------------------------------------------

describe('script dei passi di ci.yml', SUITE_OPTIONS, () => {
  describe('check-ci-roles.sh con gli esempi veri e 01-roles.sh vero (psql finto)', () => {
    beforeEach(() => {
      writeExecutable(join(binDir, 'psql'), recorder('psql', ['echo CREATE ROLE', 'exit 0']));
    });

    it('FON-003: psql riceve le password di sviluppo di infra/compose.dev.yml, il modello del repository e, con ROLES_ALLOW_CREATEDB=1, la concessione di CREATEDB ad app_owner', () => {
      const run = runScript(repoPath(ROLES_SCRIPT), [], { ...PG_ENV, ROLES_ALLOW_CREATEDB: '1' });
      expect(run.status, run.stderr).toBe(0);
      const calls = readCalls('psql');
      expect(calls).toHaveLength(2);
      const [roles, createdb] = calls as [Call, Call];
      const passwords = Object.fromEntries(ROLE_URLS.map((url) => [url.psqlVar, composeValue(url.passwordVar)]));
      expect(psqlVariables(roles.args)).toMatchObject(passwords);
      expect(optionValue(roles.args, '-f')).toBe('infra/postgres/roles.sql.tpl');
      expect(roles.cwd).toBe(REPO_ROOT);
      expect(existsSync(join(roles.cwd, 'infra/postgres/roles.sql.tpl'))).toBe(true);
      expect(optionValue(roles.args, '--dbname')).toBe(PG_ENV.PGDATABASE);
      expect(optionValue(createdb.args, '-c')).toBe('ALTER ROLE app_owner CREATEDB');
      for (const call of calls) expect(pick(call.env, PG_NAMES)).toEqual(PG_ENV);
      expect(run.stdout).toMatch(/^OK: /m);
      expectNoValues(run, Object.values(passwords));
    });

    it('FON-003: senza ROLES_ALLOW_CREATEDB nell’ambiente del passo, psql non concede CREATEDB: lo script non la imposta', () => {
      const run = runScript(repoPath(ROLES_SCRIPT), [], PG_ENV);
      expect(run.status, run.stderr).toBe(0);
      const calls = readCalls('psql');
      expect(calls).toHaveLength(1);
      expect(calls[0]?.args).not.toContain('ALTER ROLE app_owner CREATEDB');
      expect(calls[0]?.env.ROLES_ALLOW_CREATEDB).toBeUndefined();
    });
  });

  describe('check-ci-roles.sh in un repository finto (01-roles.sh finto)', () => {
    let script: string;

    beforeEach(() => {
      script = copyIntoTree(ROLES_SCRIPT);
      writeExecutable(
        join(tree, 'infra/postgres/init/01-roles.sh'),
        recorder('ruoli', [
          'echo "CREATE ROLE (01-roles.sh finto)"',
          `exit "$(cat ${sh(join(answerDir, 'ruoli-codice'))})"`,
        ]),
      );
      writeFileSync(join(tree, 'infra/postgres/roles.sql.tpl'), '-- modello finto\n');
      writeFileSync(join(answerDir, 'ruoli-codice'), '0');
    });

    it('FON-003: lancia 01-roles.sh una volta, dalla radice e senza argomenti, con le quattro password degli esempi, ROLES_TEMPLATE e le variabili PG* e ROLES_ALLOW_CREATEDB del passo', () => {
      writeRoleExamples();
      const run = runScript(script, [], { ...PG_ENV, ROLES_ALLOW_CREATEDB: '1' });
      expect(run.status, run.stderr).toBe(0);
      const calls = readCalls('ruoli');
      expect(calls).toHaveLength(1);
      const [call] = calls as [Call];
      expect(call.args).toEqual([]);
      expect(call.cwd).toBe(realpathSync(tree));
      expect(pick(call.env, ROLES_ENV_NAMES)).toEqual({
        APP_OWNER_PASSWORD: FAKE_PASSWORDS.app_owner,
        APP_USER_PASSWORD: FAKE_PASSWORDS.app_user,
        APP_WORKER_PASSWORD: FAKE_PASSWORDS.app_worker,
        APP_JOBS_PASSWORD: FAKE_PASSWORDS.app_jobs,
        ROLES_TEMPLATE: 'infra/postgres/roles.sql.tpl',
        ...PG_ENV,
        ROLES_ALLOW_CREATEDB: '1',
      });
      expect(run.stdout).toMatch(/^OK: /m);
      expect(run.stderr).toBe('');
      expectNoValues(run, ALL_FAKE_PASSWORDS);
    });

    it('FON-003: senza ROLES_ALLOW_CREATEDB nell’ambiente, 01-roles.sh non la riceve e le variabili PG* passano', () => {
      writeRoleExamples();
      const run = runScript(script, [], PG_ENV);
      expect(run.status, run.stderr).toBe(0);
      const [call] = readCalls('ruoli') as [Call];
      expect(call.env.ROLES_ALLOW_CREATEDB).toBeUndefined();
      expect(pick(call.env, PG_NAMES)).toEqual(PG_ENV);
    });

    it('FON-003: se 01-roles.sh termina con 3, lo script termina con 3 e lo dice', () => {
      writeRoleExamples();
      writeFileSync(join(answerDir, 'ruoli-codice'), '3');
      const run = runScript(script, [], PG_ENV);
      expect(run.status).toBe(3);
      expect(errorLines(run).join('\n')).toContain('01-roles.sh');
      expect(run.stdout).not.toMatch(/^OK: /m);
      expectNoValues(run, ALL_FAKE_PASSWORDS);
    });

    const MISSING = ROLE_URLS.flatMap((url) => [
      { ...url, how: 'senza la riga', line: null },
      { ...url, how: 'con la riga commentata', line: `# ${url.name}=${dbUrl(url.role, CASE_PASSWORD)}` },
      { ...url, how: 'con il valore vuoto', line: `${url.name}=` },
    ]);

    it.each(MISSING)(
      'FON-003, 00§4.2: $how di $name in $file termina con 1, nomina file e variabile, e 01-roles.sh non parte',
      ({ file, name, line }) => {
        writeRoleExamples({ [name]: line });
        const run = runScript(script, [], PG_ENV);
        expect(run.status).toBe(1);
        expect(
          errorLines(run).some((error) => error.includes(file) && error.includes(name)),
          run.stderr,
        ).toBe(true);
        expect(readCalls('ruoli')).toEqual([]);
        expectNoValues(run, ALL_FAKE_PASSWORDS);
      },
    );

    it.each(ROLE_URLS)(
      'FON-003, 00§4.2: con un ruolo diverso da $role in $name termina con 1, nomina file e variabile, mai la password',
      ({ file, name, role }) => {
        const other: Role = role === 'app_owner' ? 'app_user' : 'app_owner';
        writeRoleExamples({ [name]: `${name}=${dbUrl(other, CASE_PASSWORD)}` });
        const run = runScript(script, [], PG_ENV);
        expect(run.status).toBe(1);
        expect(
          errorLines(run).some((error) => error.includes(file) && error.includes(name)),
          run.stderr,
        ).toBe(true);
        expect(readCalls('ruoli')).toEqual([]);
        expectNoValues(run, ALL_FAKE_PASSWORDS);
      },
    );

    it.each([
      `postgresql://app_worker:${CASE_PASSWORD}@127.0.0.1:5432/app`,
      `postgres://app_worker@127.0.0.1:5432/app#${CASE_PASSWORD}`,
      `postgres://app_worker:@127.0.0.1:5432/app#${CASE_PASSWORD}`,
      `postgres://app_worker:${CASE_PASSWORD}@127.0.0.1/app`,
      `postgres://app_worker:${CASE_PASSWORD}@127.0.0.1:5432`,
      `"postgres://app_worker:${CASE_PASSWORD}@127.0.0.1:5432/app"`,
      `postgres://app_worker:${CASE_PASSWORD}@127.0.0.1:5432/app # commento`,
    ])(
      'FON-003, 00§4.2: con TEST_DATABASE_WORKER_URL=%s (un’altra forma) termina con 1, nomina file e variabile, mai la password',
      (value) => {
        writeRoleExamples({ TEST_DATABASE_WORKER_URL: `TEST_DATABASE_WORKER_URL=${value}` });
        const run = runScript(script, [], PG_ENV);
        expect(run.status).toBe(1);
        expect(
          errorLines(run).some((error) => error.includes(TEST_FILE) && error.includes('TEST_DATABASE_WORKER_URL')),
          run.stderr,
        ).toBe(true);
        expect(readCalls('ruoli')).toEqual([]);
        expectNoValues(run, ALL_FAKE_PASSWORDS);
      },
    );

    it.each([OWNER_FILE, TEST_FILE])('FON-003: senza %s termina con 1, lo nomina, e 01-roles.sh non parte', (file) => {
      writeRoleExamples();
      rmSync(join(tree, file));
      const run = runScript(script, [], PG_ENV);
      expect(run.status).toBe(1);
      expect(
        errorLines(run).some((error) => error.includes(file)),
        run.stderr,
      ).toBe(true);
      expect(readCalls('ruoli')).toEqual([]);
      expectNoValues(run, ALL_FAKE_PASSWORDS);
    });

    it('FON-003, 00§4.2: segnala insieme tutti i problemi dei due esempi, uno per riga', () => {
      writeRoleExamples({
        TEST_DATABASE_OWNER_URL: null,
        TEST_DATABASE_WORKER_URL: `TEST_DATABASE_WORKER_URL=${dbUrl('app_user', CASE_PASSWORD)}`,
        TEST_DATABASE_JOBS_URL: `TEST_DATABASE_JOBS_URL=mysql://app_jobs:${CASE_PASSWORD}@127.0.0.1:5432/app`,
      });
      const run = runScript(script, [], PG_ENV);
      expect(run.status).toBe(1);
      const errors = errorLines(run);
      for (const [file, name] of [
        [OWNER_FILE, 'TEST_DATABASE_OWNER_URL'],
        [TEST_FILE, 'TEST_DATABASE_WORKER_URL'],
        [TEST_FILE, 'TEST_DATABASE_JOBS_URL'],
      ] as const) {
        expect(
          errors.some((error) => error.includes(file) && error.includes(name)),
          run.stderr,
        ).toBe(true);
      }
      expect(errors.some((error) => error.includes('TEST_DATABASE_APP_URL'))).toBe(false);
      expect(readCalls('ruoli')).toEqual([]);
      expectNoValues(run, ALL_FAKE_PASSWORDS);
    });
  });

  describe('check-ci-s3.sh (curl e sleep finti)', () => {
    const script = repoPath(S3_SCRIPT);

    beforeEach(() => {
      writeExecutable(join(binDir, 'curl'), fakeCurl());
      writeExecutable(join(binDir, 'sleep'), recorder('sleep', ['exit 0']));
    });

    const curlCalls = () => readCalls('curl').map((call) => call.args);
    const sleepCalls = () => readCalls('sleep').map((call) => call.args);

    it('FON-005: con il versioning attivo al primo tentativo termina con 0 e una riga OK con il bucket, dopo una sola chiamata a curl con --aws-sigv4 e ?versioning', () => {
      curlAnswers([{ out: ENABLED }]);
      const run = runScript(script, [writeS3File()]);
      expect(run.status, run.stderr).toBe(0);
      expect(curlCalls()).toEqual([curlArgs(S3_VALUES)]);
      expect(sleepCalls()).toEqual([]);
      expect(run.stdout.split('\n').some((line) => line.startsWith('OK: ') && line.includes('bucket-di-prova'))).toBe(
        true,
      );
      expectNoValues(run, S3_SECRETS);
    });

    it('FON-005, 00§4.2: ripete curl con sleep 2 finché il versioning è attivo (terzo tentativo), senza stampare le risposte né le credenziali', () => {
      curlAnswers([{ err: CURL_ERROR, code: 7 }, { out: S3_ERROR }, { out: ENABLED }]);
      const run = runScript(script, [writeS3File()]);
      expect(run.status, run.stderr).toBe(0);
      expect(curlCalls()).toEqual([curlArgs(S3_VALUES), curlArgs(S3_VALUES), curlArgs(S3_VALUES)]);
      expect(sleepCalls()).toEqual([['2'], ['2']]);
      expect(run.stdout).toMatch(/^OK: .*bucket-di-prova/m);
      expectNoValues(run, [...S3_SECRETS, ANSWER_MARK]);
    });

    it('FON-005: con il versioning mai attivo termina con 1 dopo S3_WAIT_ATTEMPTS tentativi (4), con tre attese', () => {
      curlAnswers([{ out: SUSPENDED }], { out: NEVER_SET });
      const run = runScript(script, [writeS3File()], { S3_WAIT_ATTEMPTS: '4' });
      expect(run.status).toBe(1);
      expect(curlCalls()).toHaveLength(4);
      expect(sleepCalls()).toEqual([['2'], ['2'], ['2']]);
      expect(errorLines(run)).not.toEqual([]);
      expect(run.stdout).not.toMatch(/^OK: /m);
      expectNoValues(run, S3_SECRETS);
    });

    it('FON-005: senza S3_WAIT_ATTEMPTS i tentativi sono 30, con 29 attese', () => {
      curlAnswers([], { err: CURL_ERROR, code: 7 });
      const run = runScript(script, [writeS3File()]);
      expect(run.status).toBe(1);
      expect(curlCalls()).toHaveLength(30);
      expect(sleepCalls()).toHaveLength(29);
      expectNoValues(run, S3_SECRETS);
    });

    it.each(
      S3_NAMES.flatMap((name) => [
        { name, value: null, how: 'senza la riga' },
        { name, value: '', how: 'con il valore vuoto' },
      ]),
    )(
      'FON-005, 00§4.2: $how di $name il file non basta: termina con 1, la nomina, e curl non parte',
      ({ name, value }) => {
        curlAnswers([{ out: ENABLED }]);
        const file = writeS3File({ [name]: value });
        const run = runScript(script, [file]);
        expect(run.status).toBe(1);
        expect(
          errorLines(run).some((error) => error.includes(name)),
          run.stderr,
        ).toBe(true);
        expect(curlCalls()).toEqual([]);
        expectNoValues(run, S3_SECRETS);
      },
    );

    it('FON-005: senza il file termina con 1 e lo nomina, e curl non parte', () => {
      const missing = join(root, 'file-che-non-esiste');
      const run = runScript(script, [missing]);
      expect(run.status).toBe(1);
      expect(
        errorLines(run).some((error) => error.includes(missing)),
        run.stderr,
      ).toBe(true);
      expect(curlCalls()).toEqual([]);
    });

    it.each([[[]], [['uno', 'due']]])('FON-005: con gli argomenti %j termina con 2 (uso), e curl non parte', (args) => {
      curlAnswers([{ out: ENABLED }]);
      const run = runScript(script, args);
      expect(run.status).toBe(2);
      expect(run.stderr).toMatch(/^uso: /m);
      expect(curlCalls()).toEqual([]);
    });

    it.each(['0', 'tre', '-1', '2.5'])(
      'FON-005: con S3_WAIT_ATTEMPTS=%s termina con 2, la nomina, e curl non parte',
      (attempts) => {
        curlAnswers([{ out: ENABLED }]);
        const run = runScript(script, [writeS3File()], { S3_WAIT_ATTEMPTS: attempts });
        expect(run.status).toBe(2);
        expect(run.stderr).toContain('S3_WAIT_ATTEMPTS');
        expect(curlCalls()).toEqual([]);
      },
    );

    it('FON-005: con .env.test.example del repository curl usa le credenziali, il bucket e la porta dell’emulatore di infra/compose.dev.yml', () => {
      curlAnswers([{ out: ENABLED }]);
      const run = runScript(script, [repoPath('.env.test.example')]);
      expect(run.status, run.stderr).toBe(0);
      expect(curlCalls()).toEqual([
        [
          '-sS',
          '--max-time',
          '5',
          '--aws-sigv4',
          `aws:amz:${exampleValue('.env.test.example', 'S3_REGION')}:s3`,
          '--user',
          `${composeValue('AWS_ACCESS_KEY_ID')}:${composeValue('AWS_SECRET_ACCESS_KEY')}`,
          `http://127.0.0.1:${composeS3Port()}/${composeValue('S3_BUCKET')}?versioning`,
        ],
      ]);
    });
  });

  describe('check-ci-test-int.sh (pnpm finto)', () => {
    let script: string;

    beforeEach(() => {
      script = copyIntoTree(TEST_INT_SCRIPT);
      writeExecutable(join(binDir, 'pnpm'), fakePnpm());
    });

    it.each(SUMMARY_CASES)(
      'FON-005: $label, scrive l’annotazione ::notice con $skipped test saltati e termina con $code',
      ({ summary, extra, skipped, code }) => {
        pnpmAnswer(vitestOutput(summary, extra), code);
        const run = runScript(script);
        expect(run.status).toBe(code);
        const lines = run.stdout.split('\n');
        expect(lines.filter((line) => line.startsWith('::'))).toEqual([notice(skipped)]);
      },
    );

    it('FON-005: senza una riga di riepilogo di Vitest scrive una riga ::warning:: e nessuna ::notice, con il codice di pnpm', () => {
      pnpmAnswer(
        [
          '> vitest run --project int-app --project int-worker --reporter=verbose --reporter=github-actions',
          'Error: database non raggiungibile',
          '',
        ].join('\n'),
        1,
        ' ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL  gestionale-negozi@0.1.0 test:int: `vitest run` Exit status 1',
      );
      const run = runScript(script);
      expect(run.status).toBe(1);
      const annotationLines = run.stdout.split('\n').filter((line) => line.startsWith('::'));
      expect(annotationLines).toHaveLength(1);
      expect(annotationLines[0]).toMatch(/^::warning::/);
    });

    it.each([0, 1, 2, 130])(
      'R-DATI-7: termina con il codice di pnpm test:int (%i): un test di integrazione rosso, come quello di separazione dei negozi, rende rosso il passo',
      (code) => {
        pnpmAnswer(vitestOutput(['      Tests  221 passed (221)']), code);
        expect(runScript(script).status).toBe(code);
      },
    );

    it('FON-005, R-DATI-7: lancia pnpm test:int --reporter=verbose --reporter=github-actions una volta, con NO_COLOR=1, dalla radice del repository', () => {
      pnpmAnswer(vitestOutput(['      Tests  221 passed (221)']), 0);
      runScript(script);
      const calls = readCalls('pnpm');
      expect(calls).toHaveLength(1);
      const [call] = calls as [Call];
      // Un reporter sulla riga di comando sostituisce quelli predefiniti, fra cui github-actions sotto GitHub Actions
      // (Vitest 5.1.0): senza il secondo, un test rosso non avrebbe la sua annotazione (01, note di FON-T08, «ci.yml»).
      expect(call.args).toEqual(['test:int', '--reporter=verbose', '--reporter=github-actions']);
      expect(call.env.NO_COLOR).toBe('1');
      expect(call.cwd).toBe(realpathSync(tree));
    });

    it('FON-005, R-DATI-7: l’annotazione ::error di un test rosso, che il reporter github-actions scrive dopo il riepilogo, passa intera sullo standard output, e la ::notice dei test saltati resta una sola', () => {
      // Come la scrive GithubActionsReporter di Vitest 5.1.0: il progetto fra parentesi quadre nel titolo, e nelle
      // proprietà % CR LF : e , scritti come %25 %0D %0A %3A e %2C.
      const error =
        '::error file=/percorso/del/repository/tests/integration/app/roles.test.ts,title=[int-app] tests/integration/app/roles.test.ts > ruoli del database > FON-003%3A ogni ruolo ha il search_path fisso,line=21,column=7::AssertionError: expected 1 to be +0 // Object.is equality%0A%0A- Expected%0A+ Received';
      const summary = [
        ' Test Files  1 failed | 26 passed | 2 skipped (29)',
        '      Tests  1 failed | 210 passed | 3 skipped (214)',
      ];
      pnpmAnswer(`${vitestOutput(summary)}${error}\n`, 1);
      const run = runScript(script);
      expect(run.status).toBe(1);
      const lines = run.stdout.split('\n');
      expect(lines).toContain(error);
      expect(lines.filter((line) => line.startsWith('::notice'))).toEqual([
        '::notice title=Test di integrazione::3 test saltati',
      ]);
    });

    it('FON-005: l’uscita di pnpm arriva intera sullo standard output, gli errori nel registro del passo, e il file temporaneo si toglie', () => {
      const out = vitestOutput([
        ' Test Files  27 passed | 2 skipped (29)',
        '      Tests  214 passed | 7 skipped (221)',
      ]);
      const err = 'avviso di prova sugli errori di pnpm';
      pnpmAnswer(out, 1, err);
      const run = runScript(script);
      expect(run.status).toBe(1);
      for (const line of out.split('\n').filter((text) => text !== '')) expect(run.stdout).toContain(line);
      expect(run.stdout.indexOf(' RUN  v5.1.0')).toBeLessThan(run.stdout.indexOf('      Tests  214 passed'));
      expect(`${run.stdout}${run.stderr}`).toContain(err);
      expect(readdirSync(tmpDir)).toEqual([]);
    });
  });

  describe('testo degli script', () => {
    it('FON-005: check-actionlint.sh scarica actionlint 1.7.12 e ne controlla lo SHA-256 con sha256sum -c prima di estrarlo con tar', () => {
      const lines = readFileSync(repoPath(ACTIONLINT_SCRIPT), 'utf8').split('\n');
      const code = lines.filter((line) => !/^\s*#/.test(line));
      expect(code.join('\n')).toContain(
        'https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz',
      );
      expect(code.join('\n')).toContain('8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8');
      const check = code.findIndex((line) => line.includes('sha256sum -c'));
      const extract = code.findIndex((line) => /(^|[\s;&|(])tar\s/.test(line));
      expect(check).toBeGreaterThanOrEqual(0);
      expect(extract).toBeGreaterThan(check);
    });

    it.each([ROLES_SCRIPT, S3_SCRIPT, TEST_INT_SCRIPT, ACTIONLINT_SCRIPT, 'infra/scripts/check-ssh-options.sh'])(
      'FON-005: %s è uno script bash eseguibile, con set -euo pipefail',
      (rel) => {
        const path = repoPath(rel);
        expect(statSync(path).mode & 0o111).not.toBe(0);
        const lines = readFileSync(path, 'utf8').split('\n');
        expect(lines[0]).toBe('#!/usr/bin/env bash');
        expect(lines).toContain('set -euo pipefail');
      },
    );
  });
});

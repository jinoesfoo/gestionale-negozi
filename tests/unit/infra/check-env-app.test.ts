import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Il controllo dei file di ambiente dei server (01 §Compiti, FON-T07b, note del piano, «infra/scripts/check-env-app.sh»
// e «File di ambiente dei server»). Lo script legge app.env, worker.env e migrate.env, e di postgres.env e caddy.env solo
// le righe che servono; stampa solo righe fisse «fallito: …» e una riga finale, mai un valore, e alla fine prova
// migrate.env con lo schema del CLI (`"$DC" run --rm --no-deps -T migrate node dist/cli.js fon-t07b-comando-inesistente`,
// che finisce con 2 solo se lo schema accetta l'ambiente, src/cli/run.ts).
// Gira con `bash`, come sui server, in una cartella temporanea: CHECK_ENV_ROOT è il finto /srv/app (deploy-env e gli
// esempi veri di infra/env.example/), CHECK_ENV_DIR la cartella dei file (`ambiente`, mai `env`: la sandbox non lascia
// leggere **/env/*.env), DC un dc finto che registra argomenti, ambiente e standard input, scrive righe sull'uscita e
// sugli errori (quelle di Compose, o quelle scelte dal caso, come la riga del rifiuto dello schema) e risponde con il
// codice scelto dal caso. PATH ha solo stat e id veri dietro a involucri che registrano argomenti e ambiente, e un
// docker finto da non chiamare mai: un altro comando esterno non partirebbe. I file finti nascono dagli esempi del
// repository con valori di prova evidenti (VALORE-PROVA, password esadecimali ripetute) e ogni caso ne cambia una cosa.
// Ogni esecuzione controlla anche che nessun valore dei file, e niente di quello che il dc finto scrive, arrivi
// all'uscita, agli errori, agli argomenti o all'ambiente dei comandi esterni, e che lo script non scriva file
// (00 §4.2). Mai docker, ssh o rete veri.

const REPO = new URL('../../../', import.meta.url);
const SCRIPT = fileURLToPath(new URL('infra/scripts/check-env-app.sh', REPO));
const SCRIPT_TEXT = readFileSync(SCRIPT, 'utf8');
const EXAMPLES = fileURLToPath(new URL('infra/env.example/', REPO));

/** Il primo dei percorsi che esiste: i comandi veri dietro agli involucri. */
function firstExisting(...paths: string[]): string {
  const found = paths.find((path) => existsSync(path));
  if (found === undefined) throw new Error(`Nessuno di questi percorsi esiste: ${paths.join(', ')}`);
  return found;
}

const BASH = firstExisting('/usr/bin/bash', '/bin/bash');
const REAL_STAT = firstExisting('/usr/bin/stat', '/bin/stat');
const REAL_ID = firstExisting('/usr/bin/id', '/bin/id');
const REAL_CAT = firstExisting('/usr/bin/cat', '/bin/cat');
const REAL_SLEEP = firstExisting('/usr/bin/sleep', '/bin/sleep');

/** Chi lancia le prove: il proprietario dei file finti, come deploy sui server. */
const ME = userInfo().username;

type Server = 'test' | 'prod';
type EnvFile = 'app.env' | 'worker.env' | 'migrate.env';
type AnyFile = EnvFile | 'postgres.env' | 'caddy.env';
const SERVERS: Server[] = ['test', 'prod'];
const ENV_FILES: EnvFile[] = ['app.env', 'worker.env', 'migrate.env'];
const ALL_FILES: AnyFile[] = [...ENV_FILES, 'postgres.env', 'caddy.env'];

/** Dominio e bucket di ogni server (infra/README.md, OPS-T03). */
const DOMAIN: Record<Server, string> = { test: 'foondaco.it', prod: 'foondaco.com' };
const FILE_BUCKET: Record<Server, string> = { test: 'foondaco-file-test', prod: 'foondaco-file' };
const BACKUP_BUCKET: Record<Server, string> = { test: 'foondaco-backup-test', prod: 'foondaco-backup' };

/** Gli argomenti dell'unica chiamata a "$DC". */
const DC_ARGS = ['run', '--rm', '--no-deps', '-T', 'migrate', 'node', 'dist/cli.js', 'fon-t07b-comando-inesistente'];
const OK = 'riuscito: app.env, worker.env e migrate.env controllati; migrate.env supera lo schema del CLI';
const BAD_DEPLOY_ENV = 'fallito: deploy-env: deve contenere una sola riga, test oppure prod';
const OPTIONAL = '"" # facoltativa';
/** Le righe che il dc finto scrive sull'uscita e sugli errori, se il caso non ne sceglie altre: non si stampano. */
const DC_NOISE_OUT = 'Comando sconosciuto: fon-t07b-comando-inesistente. VALORE-PROVA-uscita-del-cli';
const DC_NOISE_ERR = 'Container app-migrate-run-VALORE-PROVA Creating';
/**
 * La riga che il CLI scrive sugli errori quando lo schema rifiuta l'ambiente (src/cli/run.ts: «Comando <nome>
 * rifiutato. <motivo>»), con un segno di prova nel motivo: lo script la cerca, ma non la stampa.
 */
const CLI_REJECTED =
  'Comando fon-t07b-comando-inesistente rifiutato. ' +
  "Variabili d'ambiente mancanti o non valide: DATABASE_OWNER_URL (non valida) VALORE-PROVA-motivo";
/** Lo standard input dato allo script: non lo legge, e non arriva a "$DC". */
const STDIN_TEXT = 'VALORE-PROVA-standard-input\n';
/** Il tempo massimo di un'esecuzione dello script: oltre, spawnSync lo ferma con SIGTERM e la prova fallisce. */
const SPAWN_TIMEOUT_MS = 20_000;
/**
 * Le opzioni del describe esterno, che i describe interni e le loro prove ereditano: il tempo massimo di una prova,
 * almeno quello di un'esecuzione, perché sotto carico il limite predefinito di Vitest (5 s) non basta. Una prova
 * sincrona che lo supera fallisce alla fine con «Test timed out in 30000ms»; un'esecuzione che supera SPAWN_TIMEOUT_MS
 * fallisce prima, con l'errore ETIMEDOUT di spawnSync (check).
 */
const SUITE_OPTIONS = { timeout: 30_000 };

// --- Valori di prova ---------------------------------------------------------------------------------------------------

/** Password dei ruoli in postgres.env: 64 caratteri esadecimali minuscoli, come openssl rand -hex 32. */
const PASSWORDS = {
  APP_OWNER_PASSWORD: '0a'.repeat(32),
  APP_USER_PASSWORD: '1b'.repeat(32),
  APP_WORKER_PASSWORD: '2c'.repeat(32),
  APP_JOBS_PASSWORD: '3d'.repeat(32),
};
type PasswordName = keyof typeof PASSWORDS;
const POSTGRES_PASSWORD = '4e'.repeat(32);
const EMAIL_WEBHOOK_TOKEN = '5f'.repeat(32);
const HEALTH_TOKEN = '6a'.repeat(32);
const OTHER_HEX = '7b'.repeat(32);
const BETTER_AUTH_SECRET = 'VALORE-PROVA-segreto-di-better-auth-32';
const STRIPE_KEY = 'sk_test_VALORE-PROVA-stripe';
const S3_HOST = 's3-VALORE-PROVA.example';
const S3_REGION = 'VALORE-PROVA-fsn1';
const ADMIN_EMAIL = 'avvisi-VALORE-PROVA@example.com';

/** Una chiave di 32 byte in base64: 42 caratteri con il segno VALOREPROVA, il 43° (`last`) e un =. */
const key32 = (label: string, last = 'A') => `${`VALOREPROVA${label}${'0'.repeat(42)}`.slice(0, 42)}${last}=`;
const JOB_KEY = key32('chiaveJobPayload');
const SHOP_KEY = key32('chiaveShopSecrets');

const dbUrl = (role: string, password: string) => `postgres://${role}:${password}@postgres:5432/app`;

/** I valori validi dei cinque file di un server, per nome. */
function serverValues(server: Server): Record<AnyFile, Record<string, string>> {
  const shared = {
    NODE_ENV: 'production',
    APP_ENV: server,
    PUBLIC_BASE_DOMAIN: DOMAIN[server],
    STRIPE_SECRET_KEY: STRIPE_KEY,
    S3_ENDPOINT: `https://${S3_HOST}`,
    S3_REGION,
    S3_BUCKET: FILE_BUCKET[server],
    S3_ACCESS_KEY_ID: 'VALORE-PROVA-CHIAVE-FILE',
    S3_SECRET_ACCESS_KEY: 'VALORE-PROVA-SEGRETO-FILE',
    ADMIN_ALERT_EMAIL: ADMIN_EMAIL,
  };
  return {
    'app.env': {
      ...shared,
      DATABASE_URL: dbUrl('app_user', PASSWORDS.APP_USER_PASSWORD),
      DATABASE_JOBS_URL: dbUrl('app_jobs', PASSWORDS.APP_JOBS_PASSWORD),
      BETTER_AUTH_SECRET,
      JOB_PAYLOAD_KEY: JOB_KEY,
      SHOP_SECRETS_KEY: SHOP_KEY,
      // I segnaposto dell'avvio iniziale (FON-T07b).
      STRIPE_WEBHOOK_SECRET: 'placeholder-VALORE-PROVA-webhook-stripe',
      EMAIL_WEBHOOK_TOKEN,
      SENTRY_DSN: 'placeholder-VALORE-PROVA-sentry',
      HEALTH_TOKEN,
      // BIL-T11 (joo, eccezione decisa dall'utente il 15/12/2026; 05, note del piano di BIL-T11, decisione 16): l'app
      // riceve le variabili SDI del worker, e l'esempio app.env le elenca.
      SDI_PROVIDER: 'placeholder-VALORE-PROVA-sdi',
      SDI_API_KEY: 'placeholder-VALORE-PROVA-sdi-chiave',
      SDI_API_URL: 'placeholder-VALORE-PROVA-sdi-indirizzo',
    },
    'worker.env': {
      ...shared,
      DATABASE_URL: dbUrl('app_worker', PASSWORDS.APP_WORKER_PASSWORD),
      DATABASE_JOBS_URL: dbUrl('app_jobs', PASSWORDS.APP_JOBS_PASSWORD),
      JOB_PAYLOAD_KEY: JOB_KEY,
      SHOP_SECRETS_KEY: SHOP_KEY,
      SDI_PROVIDER: 'placeholder-VALORE-PROVA-sdi',
      SDI_API_KEY: 'placeholder-VALORE-PROVA-sdi-chiave',
      SDI_API_URL: 'placeholder-VALORE-PROVA-sdi-indirizzo',
      EMAIL_API_KEY: 'VALORE-PROVA-chiave-brevo',
      EMAIL_FROM: `noreply@${DOMAIN[server]}`,
      EMAIL_PROVIDER: 'brevo',
      SENTRY_DSN: 'placeholder-VALORE-PROVA-sentry',
    },
    'migrate.env': {
      ...shared,
      DATABASE_OWNER_URL: dbUrl('app_owner', PASSWORDS.APP_OWNER_PASSWORD),
      DATABASE_JOBS_URL: dbUrl('app_jobs', PASSWORDS.APP_JOBS_PASSWORD),
      ISOLATION_APP_DATABASE_URL: dbUrl('app_user', PASSWORDS.APP_USER_PASSWORD),
    },
    'postgres.env': {
      POSTGRES_DB: 'app',
      POSTGRES_USER: 'postgres',
      POSTGRES_PASSWORD,
      ...PASSWORDS,
      PGBACKREST_REPO1_S3_ENDPOINT: S3_HOST,
      PGBACKREST_REPO1_S3_BUCKET: BACKUP_BUCKET[server],
      PGBACKREST_REPO1_S3_REGION: S3_REGION,
      PGBACKREST_REPO1_S3_KEY: 'VALORE-PROVA-CHIAVE-BACKUP',
      PGBACKREST_REPO1_S3_KEY_SECRET: 'VALORE-PROVA-SEGRETO-BACKUP',
      PGBACKREST_REPO1_CIPHER_PASS: 'VALORE-PROVA-CIFRATURA-BACKUP',
    },
    'caddy.env': {
      BASE_DOMAIN: DOMAIN[server],
      ACME_EMAIL: 'avvisi-VALORE-PROVA@example.com',
      CF_API_TOKEN: 'VALORE-PROVA-token-cloudflare',
    },
  };
}

// --- File finti --------------------------------------------------------------------------------------------------------

const EXAMPLE_TEXT = Object.fromEntries(
  ALL_FILES.map((file) => [file, readFileSync(join(EXAMPLES, file), 'utf8')]),
) as Record<AnyFile, string>;

const exampleLines = (file: AnyFile) => EXAMPLE_TEXT[file].replace(/\n$/, '').split('\n');
/** I nomi di un esempio del repository, nel suo ordine. */
const exampleNames = (file: AnyFile) =>
  exampleLines(file).flatMap((line) => /^([A-Z][A-Z0-9_]*)=/.exec(line)?.[1] ?? []);

interface Fixture {
  /** Il contenuto di deploy-env; null: il file non c'è. */
  deployEnv: string | null;
  /** Le righe dei cinque file, senza ritorni a capo. */
  files: Record<AnyFile, string[]>;
  /** Il testo da scrivere al posto delle righe unite da \n (righe CRLF, ultima riga senza ritorno a capo). */
  raw: Partial<Record<AnyFile, string>>;
}

/**
 * I cinque file validi di un server, riga per riga come gli esempi (commenti, righe vuote, righe facoltative), con i
 * valori di serverValues al posto di quelli con CAMBIA. Un nome dell'esempio senza valore di prova, o un valore di prova
 * senza nome nell'esempio, fermano la prova: gli esempi sono cambiati, e il test va aggiornato con loro.
 */
function fixture(server: Server): Fixture {
  const values = serverValues(server);
  const files = {} as Record<AnyFile, string[]>;
  for (const file of ALL_FILES) {
    const names = exampleNames(file);
    const extra = Object.keys(values[file]).filter((name) => !names.includes(name));
    if (extra.length > 0) throw new Error(`${file}: valori di prova senza nome nell'esempio: ${extra.join(', ')}`);
    files[file] = exampleLines(file).map((line) => {
      const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
      if (match === null || match[2] === OPTIONAL) return line;
      const name = match[1] ?? '';
      const value = values[file][name];
      if (value === undefined) throw new Error(`${file}: manca il valore di prova di ${name}`);
      return `${name}=${value}`;
    });
  }
  return { deployEnv: `${server}\n`, files, raw: {} };
}

function indexOf(fx: Fixture, file: AnyFile, name: string): number {
  const index = fx.files[file].findIndex((line) => line.startsWith(`${name}=`));
  if (index < 0) throw new Error(`${file}: nessuna riga ${name}=`);
  return index;
}

/** Il numero (da 1) della riga di `name` in `file`. */
const lineOf = (fx: Fixture, file: AnyFile, name: string) => indexOf(fx, file, name) + 1;

function setLine(fx: Fixture, file: AnyFile, name: string, line: string): void {
  fx.files[file][indexOf(fx, file, name)] = line;
}

const setValue = (fx: Fixture, file: AnyFile, name: string, value: string) =>
  setLine(fx, file, name, `${name}=${value}`);

function removeLine(fx: Fixture, file: AnyFile, name: string): void {
  fx.files[file].splice(indexOf(fx, file, name), 1);
}

/** Aggiunge una riga in fondo a `file` e ne restituisce il numero. */
const appendLine = (fx: Fixture, file: AnyFile, line: string) => fx.files[file].push(line);

/** Lo stesso valore in tutti i file che hanno il nome. */
function setEverywhere(fx: Fixture, name: string, value: string): void {
  for (const file of ENV_FILES) {
    if (fx.files[file].some((line) => line.startsWith(`${name}=`))) setValue(fx, file, name, value);
  }
}

// --- Esecuzione --------------------------------------------------------------------------------------------------------

let root: string;
/** Il finto /srv/app: CHECK_ENV_ROOT. */
let serverDir: string;
/** La cartella dei file di ambiente: CHECK_ENV_DIR. */
let envDir: string;
let binDir: string;
/** Le registrazioni dei comandi finti di una esecuzione: si svuota prima di ognuna. */
let logDir: string;
/** Le risposte dei comandi finti scelte dal caso: codice del dc, attesa del dc, risposta di id -un. */
let answerDir: string;
let workDir: string;
let tmpDir: string;
let homeDir: string;
let fakeDc: string;
/** Il file con STDIN_TEXT, lo standard input dello script. */
let stdinFile: string;

/** Una parola per sh, tra apici singoli. */
const sh = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * Le righe di un comando finto che registrano la chiamata: il nome in sequence, gli argomenti in <nome>-calls (ognuno
 * chiuso da \x1f, la chiamata da \x1e), l'ambiente ricevuto (export -p) in children-env.
 */
function recordLines(name: string): string[] {
  const calls = sh(join(logDir, `${name}-calls`));
  return [
    `printf '%s\\n' ${sh(name)} >> ${sh(join(logDir, 'sequence'))}`,
    `for a in "$@"; do printf '%s\\037' "$a"; done >> ${calls}`,
    `printf '\\036' >> ${calls}`,
    `export -p >> ${sh(join(logDir, 'children-env'))}`,
  ];
}

/**
 * Il dc finto: registra la chiamata e quello che legge dallo standard input (deve essere /dev/null), aspetta se il caso
 * lo chiede, scrive righe con valori sugli errori e sull'uscita (quelle di dc-stderr e dc-stdout, se il caso le
 * sceglie, altrimenti DC_NOISE_ERR e DC_NOISE_OUT) ed esce con il codice di dc-status.
 */
function fakeDcScript(): string {
  const answer = (name: string) => sh(join(answerDir, name));
  const cat = sh(REAL_CAT);
  /** Il testo della risposta `name`, se il caso l'ha scritta, altrimenti la riga `noise`. */
  const answerOr = (name: string, noise: string) =>
    `if [ -f ${answer(name)} ]; then ${cat} ${answer(name)}; else printf '%s\\n' ${sh(noise)}; fi`;
  return [
    '#!/bin/sh',
    ...recordLines('dc'),
    `{ ${cat}; printf '\\036'; } >> ${sh(join(logDir, 'dc-stdin'))}`,
    `if [ -f ${answer('dc-sleep')} ]; then ${sh(REAL_SLEEP)} "$(${cat} ${answer('dc-sleep')})"; fi`,
    `${answerOr('dc-stderr', DC_NOISE_ERR)} >&2`,
    answerOr('dc-stdout', DC_NOISE_OUT),
    `exit "$(${cat} ${answer('dc-status')})"`,
    '',
  ].join('\n');
}

/** L'involucro di stat: registra la chiamata e lancia lo stat vero. */
const statScript = () => ['#!/bin/sh', ...recordLines('stat'), `exec ${sh(REAL_STAT)} "$@"`, ''].join('\n');

/** L'involucro di id: con id-utente, `id -un` risponde quel nome (i file hanno allora un altro proprietario). */
function idScript(): string {
  const user = sh(join(answerDir, 'id-utente'));
  return [
    '#!/bin/sh',
    ...recordLines('id'),
    `if [ -f ${user} ] && [ "$*" = '-un' ]; then read -r u < ${user}; printf '%s\\n' "$u"; exit 0; fi`,
    `exec ${sh(REAL_ID)} "$@"`,
    '',
  ].join('\n');
}

/** Il docker finto: registra la chiamata ed esce con 99. Lo script non lo deve mai chiamare. */
const dockerScript = () => ['#!/bin/sh', ...recordLines('docker'), 'exit 99', ''].join('\n');

function writeExecutable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** Le righe che il dc finto scrive sugli errori e sull'uscita al posto di DC_NOISE_ERR e DC_NOISE_OUT. */
interface DcOutput {
  stderr?: string;
  stdout?: string;
}

/** Il codice di uscita del dc finto e, se il caso le sceglie, le righe che scrive sugli errori e sull'uscita. */
function dcAnswers(status: number, output: DcOutput = {}): void {
  writeFileSync(join(answerDir, 'dc-status'), String(status));
  for (const stream of ['stderr', 'stdout'] as const) {
    const path = join(answerDir, `dc-${stream}`);
    const text = output[stream];
    if (text === undefined) rmSync(path, { force: true });
    else writeFileSync(path, `${text}\n`);
  }
}

/** Il CLI rifiuta migrate.env: codice 1 e, dopo le righe di Compose, la riga del rifiuto sugli errori. */
const cliRejects = () => dcAnswers(1, { stderr: `${DC_NOISE_ERR}\n${CLI_REJECTED}` });

/** L'esempio di `file` sul finto server (quello che lo script legge), al posto della copia del repository. */
const setServerExample = (file: EnvFile, text: string) =>
  writeFileSync(join(serverDir, 'infra', 'env.example', file), text);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fon-t07b-check-env-'));
  serverDir = join(root, 'server');
  envDir = join(serverDir, 'ambiente');
  binDir = join(root, 'bin');
  logDir = join(root, 'registro');
  answerDir = join(root, 'risposte');
  workDir = join(root, 'lavoro');
  tmpDir = join(root, 'tmp');
  homeDir = join(root, 'home');
  fakeDc = join(root, 'dc');
  stdinFile = join(root, 'standard-input');
  for (const dir of [envDir, join(serverDir, 'infra', 'env.example'), binDir, logDir, answerDir, workDir, tmpDir]) {
    mkdirSync(dir, { recursive: true });
  }
  mkdirSync(homeDir);
  writeFileSync(stdinFile, STDIN_TEXT);
  for (const file of ENV_FILES) setServerExample(file, EXAMPLE_TEXT[file]);
  writeExecutable(fakeDc, fakeDcScript());
  writeExecutable(join(binDir, 'stat'), statScript());
  writeExecutable(join(binDir, 'id'), idScript());
  writeExecutable(join(binDir, 'docker'), dockerScript());
  dcAnswers(2);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeFixture(fx: Fixture): void {
  const deployEnv = join(serverDir, 'deploy-env');
  rmSync(deployEnv, { force: true });
  if (fx.deployEnv !== null) writeFileSync(deployEnv, fx.deployEnv);
  for (const file of ALL_FILES) {
    const path = join(envDir, file);
    rmSync(path, { recursive: true, force: true });
    writeFileSync(path, fx.raw[file] ?? `${fx.files[file].join('\n')}\n`);
    chmodSync(path, 0o600);
  }
}

interface Run {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  /** I comandi esterni chiamati, nell'ordine. */
  sequence: string[];
  dcCalls: string[][];
  /** Quello che il dc finto ha letto dallo standard input, una voce per chiamata. */
  dcStdin: string[];
  statCalls: string[][];
  idCalls: string[][];
  dockerCalls: string[][];
  /** L'ambiente ricevuto dai comandi esterni (export -p di ogni chiamata). */
  childrenEnv: string;
}

interface CheckOptions {
  /** Cambia i file sul disco dopo la scrittura del caso (file tolti, permessi, collegamenti). */
  prepare?: () => void;
  /** Variabili da aggiungere o cambiare nell'ambiente dello script; undefined la toglie. */
  vars?: Record<string, string | undefined>;
  /** Manda SIGTERM allo script dopo questi millisecondi. */
  terminateAfter?: number;
}

function readLog(name: string): string {
  const path = join(logDir, name);
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

function readCalls(name: string): string[][] {
  return readLog(`${name}-calls`)
    .split('\x1e')
    .slice(0, -1)
    .map((record) => record.split('\x1f').slice(0, -1));
}

function listTree(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();
}

/** Le attese fisse che lo script può stampare: dominio, bucket dei file, mittente, valori uguali su ogni server. */
const PRINTABLE = new Set([
  'production',
  'postgres',
  'facoltativa',
  ...SERVERS.flatMap((server) => [DOMAIN[server], FILE_BUCKET[server], `noreply@${DOMAIN[server]}`]),
]);
/** I segni dei valori di prova: chi li stampa stampa un valore. */
const MARKS = ['VALORE-PROVA', 'VALOREPROVA'];

/**
 * I valori dei file del caso (pezzi di almeno 8 caratteri dopo il primo = o, nella forma YAML NOME: valore, dopo il
 * primo :), tranne le attese fisse, più i segni.
 */
function fixtureValues(fx: Fixture): string[] {
  const texts = ALL_FILES.flatMap((file) => [fx.files[file].join('\n'), fx.raw[file] ?? '']);
  const values = new Set(MARKS);
  for (const line of texts.join('\n').split('\n')) {
    const index = line.search(/[=:]/);
    if (line.startsWith('#') || index < 0) continue;
    for (const piece of line.slice(index + 1).match(/[A-Za-z0-9._~:/?@+=,-]{8,}/g) ?? []) {
      if (!PRINTABLE.has(piece)) values.add(piece);
    }
  }
  return [...values];
}

/** 00 §4.2: nessun valore dei file fuori dallo script, in nessun caso. */
function expectNoLeak(run: Run, fx: Fixture): void {
  const places: Record<string, string> = {
    uscita: run.stdout,
    errori: run.stderr,
    'argomenti dei comandi esterni': [...run.idCalls, ...run.statCalls, ...run.dcCalls, ...run.dockerCalls]
      .flat()
      .join('\n'),
    'ambiente dei comandi esterni': run.childrenEnv,
  };
  for (const value of fixtureValues(fx)) {
    for (const [place, text] of Object.entries(places)) {
      expect(text.includes(value), `un valore dei file di prova in «${place}»`).toBe(false);
    }
  }
}

/** Scrive il caso, lancia lo script con `bash` e controlla che nessun valore esca e che nessun file sia scritto. */
function check(fx: Fixture, options: CheckOptions = {}): Run {
  writeFixture(fx);
  options.prepare?.();
  rmSync(logDir, { recursive: true, force: true });
  mkdirSync(logDir);
  const before = listTree(serverDir);
  const base: Record<string, string | undefined> = {
    PATH: binDir,
    HOME: homeDir,
    TMPDIR: tmpDir,
    CHECK_ENV_ROOT: serverDir,
    CHECK_ENV_DIR: envDir,
    DC: fakeDc,
    ...options.vars,
  };
  const env = Object.fromEntries(
    Object.entries(base).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  // Lo standard input da un file e non da una pipe con `input`: lo script non lo legge, e quando esce subito (i casi di
  // deploy-env) spawnSync poteva scrivere nella pipe dopo la sua fine, e fallire con EPIPE.
  const stdin = openSync(stdinFile, 'r');
  let result: SpawnSyncReturns<string>;
  try {
    result = spawnSync(BASH, [SCRIPT], {
      // In una cartella vuota: un file scritto nella cartella corrente si vedrebbe.
      cwd: workDir,
      // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
      env: env as NodeJS.ProcessEnv,
      stdio: [stdin, 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: options.terminateAfter ?? SPAWN_TIMEOUT_MS,
      killSignal: 'SIGTERM',
    });
  } finally {
    closeSync(stdin);
  }
  if (result.error && options.terminateAfter === undefined) {
    // Un errore di spawnSync, con l'uscita stampata fin lì. Oltre SPAWN_TIMEOUT_MS spawnSync manda SIGTERM a bash (la
    // trap lo fa uscire con 130 alla fine del comando in corso) e l'errore è «spawnSync … ETIMEDOUT».
    throw new Error(`${result.error.message}; uscita fin qui: ${JSON.stringify(result.stdout)}`, {
      cause: result.error,
    });
  }
  const run: Run = {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout,
    stderr: result.stderr,
    sequence: readLog('sequence').split('\n').slice(0, -1),
    dcCalls: readCalls('dc'),
    dcStdin: readLog('dc-stdin').split('\x1e').slice(0, -1),
    statCalls: readCalls('stat'),
    idCalls: readCalls('id'),
    dockerCalls: readCalls('docker'),
    childrenEnv: readLog('children-env'),
  };
  expectNoLeak(run, fx);
  expect(listTree(serverDir), 'lo script non scrive file sul server').toEqual(before);
  for (const dir of [workDir, tmpDir, homeDir]) {
    expect(readdirSync(dir), 'lo script non scrive file nella cartella corrente, in TMPDIR o in HOME').toEqual([]);
  }
  return run;
}

/** L'uscita attesa: una riga per problema, poi la riga finale. */
function expectedOutput(problems: string[]): string {
  let last = OK;
  if (problems.length === 1) last = 'fallito: 1 problema';
  if (problems.length > 1) last = `fallito: ${problems.length} problemi`;
  return [...problems.map((problem) => `fallito: ${problem}`), last].map((line) => `${line}\n`).join('');
}

/**
 * L'uscita è esattamente quella dei problemi (senza «fallito: »), gli errori sono vuoti, il codice 0 o 1, docker mai
 * chiamato e "$DC" chiamato una volta con DC_ARGS (dc: true) o mai.
 */
function expectProblems(run: Run, problems: string[], { dc = true }: { dc?: boolean } = {}): void {
  expect(run.stdout).toBe(expectedOutput(problems));
  expect(run.stderr).toBe('');
  expect(run.status).toBe(problems.length === 0 ? 0 : 1);
  expect(run.dcCalls).toEqual(dc ? [DC_ARGS] : []);
  expect(run.dockerCalls).toEqual([]);
}

const expectSuccess = (run: Run) => expectProblems(run, []);

/** Le righe di codice dello script: senza commenti, righe vuote e spazi ai lati. */
const codeLines = () =>
  SCRIPT_TEXT.split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));

const badUrl = (file: EnvFile, name: string, role: string) =>
  `${file} ${name}: non è l'indirizzo di ${role} con la password di postgres.env`;
const badLine = (file: EnvFile, line: number) => `${file} riga ${line}: formato non ammesso`;
const notInExample = (file: EnvFile, name: string) => `${file} ${name}: non è nell'esempio`;

describe('controllo dei file di ambiente dei server (infra/scripts/check-env-app.sh)', SUITE_OPTIONS, () => {
  describe('lo script', () => {
    it('01§Variabili d’ambiente: è uno script bash eseguibile', () => {
      expect(statSync(SCRIPT).mode & 0o111).not.toBe(0);
      expect(['#!/usr/bin/env bash', '#!/bin/bash']).toContain(SCRIPT_TEXT.split('\n')[0]);
    });

    it('00§4.2: comincia come check-pgbackrest-repo.sh: senza traccia, errori buttati, umask 077, LC_ALL=C, 130 se interrotto', () => {
      expect(codeLines().slice(0, 6)).toEqual([
        'set +x +v',
        'set -u -o pipefail',
        'umask 077',
        'exec 2>/dev/null',
        'export LC_ALL=C',
        "trap 'exit 130' INT TERM",
      ]);
    });

    it('00§4.2: non esegue mai i file di ambiente: niente source, «.» o eval, e l’unico export è LC_ALL=C', () => {
      const code = codeLines();
      expect(code.filter((line) => /(^|[\s;&|(])(source|eval)(\s|$)/.test(line))).toEqual([]);
      expect(code.filter((line) => /(^|[;&|(]\s*)\.\s/.test(line))).toEqual([]);
      // Una sola eccezione: la parola export dentro OTHER_NAME_RE, un'assegnazione tra apici singoli (mai eseguita:
      // niente eval), è un pezzo dell'espressione regolare che riconosce le righe con export di postgres.env e
      // caddy.env, non un comando.
      const regex = code.filter((line) => /^OTHER_NAME_RE='[^']*\(export[^']*'$/.test(line));
      expect(regex).toHaveLength(1);
      const commands = code.filter((line) => !regex.includes(line));
      expect(commands.filter((line) => /\b(export|declare\s+-\w*x|typeset\s+-\w*x)\b/.test(line))).toEqual([
        'export LC_ALL=C',
      ]);
    });

    it('01§Variabili d’ambiente: ingressi con i valori dei server: CHECK_ENV_ROOT /srv/app, CHECK_ENV_DIR $CHECK_ENV_ROOT/env, DC /srv/app/dc', () => {
      // Con una variabile vuota anche ${X-…} (senza i due punti) darebbe un percorso vuoto: si legge il testo.
      expect(codeLines()).toEqual(
        expect.arrayContaining([
          'CHECK_ENV_ROOT="${CHECK_ENV_ROOT:-/srv/app}"',
          'CHECK_ENV_DIR="${CHECK_ENV_DIR:-$CHECK_ENV_ROOT/env}"',
          'DC="${DC:-/srv/app/dc}"',
        ]),
      );
    });

    it('01§Variabili d’ambiente: senza CHECK_ENV_ROOT legge /srv/app/deploy-env, che qui non esiste: solo la riga di deploy-env', () => {
      expect(existsSync('/srv/app/deploy-env'), '/srv/app/deploy-env esiste su questo computer').toBe(false);
      const run = check(fixture('test'), { vars: { CHECK_ENV_ROOT: undefined } });
      expect(run.stdout).toBe(`${BAD_DEPLOY_ENV}\n`);
      expect(run.status).toBe(1);
      expect(run.sequence).toEqual([]);
    });

    it('01§Variabili d’ambiente: senza CHECK_ENV_DIR legge i file da $CHECK_ENV_ROOT/env, che qui non esiste', () => {
      const run = check(fixture('test'), { vars: { CHECK_ENV_DIR: undefined } });
      expectProblems(
        run,
        [
          'postgres.env: manca o non è leggibile',
          'caddy.env: manca o non è leggibile',
          ...ENV_FILES.map((file) => `${file}: manca o non è un file normale`),
        ],
        { dc: false },
      );
    });

    it.each<{ label: string; vars: Record<string, string | undefined> }>([
      { label: 'senza DC', vars: { DC: undefined } },
      { label: 'con DC vuota', vars: { DC: '' } },
    ])(
      '01§Variabili d’ambiente: $label usa /srv/app/dc, che qui non esiste: «… terminato con codice 127», nessun messaggio della shell',
      ({ vars }) => {
        expect(
          existsSync('/srv/app/dc'),
          '/srv/app/dc esiste su questo computer: la prova chiamerebbe il dc vero',
        ).toBe(false);
        const run = check(fixture('test'), { vars });
        expectProblems(run, ['migrate.env: docker compose o il CLI terminato con codice 127'], { dc: false });
      },
    );
  });

  describe('file validi', () => {
    it.each(SERVERS.map((server) => ({ server })))(
      '01§Variabili d’ambiente: file validi del server $server: solo «riuscito: …» e codice 0; id -un, uno stat per file e il dc una volta, con lo standard input da /dev/null',
      ({ server }) => {
        const run = check(fixture(server));
        expectSuccess(run);
        expect(run.sequence).toEqual(['id', 'stat', 'stat', 'stat', 'dc']);
        expect(run.idCalls).toEqual([['-un']]);
        expect(run.statCalls.map((call) => call.at(-1))).toEqual(ENV_FILES.map((file) => join(envDir, file)));
        // Le opzioni di stat sono fisse: uguali nelle tre chiamate.
        expect(new Set(run.statCalls.map((call) => JSON.stringify(call.slice(0, -1)))).size).toBe(1);
        expect(run.dcStdin).toEqual(['']);
      },
    );

    it('01§Variabili d’ambiente: i segnaposto dell’avvio iniziale stanno proprio in STRIPE_WEBHOOK_SECRET, SENTRY_DSN e SDI_*', () => {
      const fx = fixture('test');
      const withPlaceholder = ENV_FILES.flatMap((file) =>
        fx.files[file].flatMap((line) =>
          /^[A-Z0-9_]+=placeholder/.test(line) ? [`${file} ${line.split('=')[0]}`] : [],
        ),
      );
      expect(withPlaceholder).toEqual([
        'app.env STRIPE_WEBHOOK_SECRET',
        'app.env SENTRY_DSN',
        // BIL-T11: le variabili SDI dell'app, in fondo all'esempio app.env.
        'app.env SDI_PROVIDER',
        'app.env SDI_API_KEY',
        'app.env SDI_API_URL',
        'worker.env SDI_PROVIDER',
        'worker.env SDI_API_KEY',
        'worker.env SDI_API_URL',
        'worker.env SENTRY_DSN',
      ]);
      expectSuccess(check(fx));
    });

    it.each(SERVERS.map((server) => ({ server })))(
      '01§Variabili d’ambiente: le regole valgono anche dopo ($server): segnaposto sostituiti e facoltative compilate non fanno fallire',
      ({ server }) => {
        const fx = fixture(server);
        setValue(fx, 'app.env', 'STRIPE_WEBHOOK_SECRET', 'whsec_VALORE-PROVA-webhook');
        setValue(fx, 'app.env', 'SENTRY_DSN', 'https://VALORE-PROVA@o1.ingest.sentry.example/42');
        setValue(fx, 'app.env', 'STRIPE_PORTAL_CONFIGURATION_ID', 'bpc_VALORE-PROVA-portale');
        setValue(fx, 'app.env', 'SDI_PROVIDER', 'VALORE-PROVA-fornitore');
        setValue(fx, 'app.env', 'SDI_API_KEY', 'VALORE-PROVA-chiave-sdi');
        setValue(fx, 'app.env', 'SDI_API_URL', 'https://sdi-VALORE-PROVA.example/api/v1');
        setValue(fx, 'worker.env', 'SDI_PROVIDER', 'VALORE-PROVA-fornitore');
        setValue(fx, 'worker.env', 'SDI_API_KEY', 'VALORE-PROVA-chiave-sdi');
        setValue(fx, 'worker.env', 'SDI_API_URL', 'https://sdi-VALORE-PROVA.example/api/v1');
        setValue(fx, 'worker.env', 'SENTRY_DSN', 'https://VALORE-PROVA@o1.ingest.sentry.example/43');
        setValue(fx, 'migrate.env', 'STRIPE_TEST_CLOCK_SETUP', 'true');
        expectSuccess(check(fx));
      },
    );

    it('01§Variabili d’ambiente: righe vuote e commenti sono ammessi ovunque, anche con apici, $, spazi o CR', () => {
      const fx = fixture('test');
      for (const file of ENV_FILES) {
        fx.files[file].unshift('', '#NODE_ENV="VALORE-PROVA $HOME" `x` \\ ; & |', '# commento con CR\r', '');
        appendLine(fx, file, '');
        appendLine(fx, file, '# ultima riga: un commento');
      }
      expectSuccess(check(fx));
    });

    it('01§Variabili d’ambiente: l’ordine delle righe non conta', () => {
      const fx = fixture('test');
      for (const file of ENV_FILES) fx.files[file].reverse();
      expectSuccess(check(fx));
    });

    it('01§Variabili d’ambiente: l’ultima riga senza ritorno a capo si legge', () => {
      const fx = fixture('test');
      for (const file of ALL_FILES) fx.raw[file] = fx.files[file].join('\n');
      expectSuccess(check(fx));
      // Un'ultima riga sbagliata senza ritorno a capo si segnala.
      appendLine(fx, 'migrate.env', 'ADMIN_ALERT_EMAIL="avvisi-VALORE-PROVA@example.com"');
      fx.raw['migrate.env'] = fx.files['migrate.env'].join('\n');
      expectProblems(check(fx), [
        'migrate.env ADMIN_ALERT_EMAIL: ripetuta',
        badLine('migrate.env', fx.files['migrate.env'].length),
      ]);
    });
  });

  describe('deploy-env', () => {
    it.each<{ label: string; content: string | null }>([
      { label: 'che manca', content: null },
      { label: 'vuoto', content: '' },
      { label: 'con un solo ritorno a capo', content: '\n' },
      { label: '«test» e due ritorni a capo', content: 'test\n\n' },
      { label: '«prod» e due ritorni a capo', content: 'prod\n\n' },
      { label: '«test» con CRLF', content: 'test\r\n' },
      { label: 'con uno spazio prima', content: ' test\n' },
      { label: 'con uno spazio dopo', content: 'test \n' },
      { label: 'in maiuscolo', content: 'Test\n' },
      { label: '«dev»', content: 'dev\n' },
      { label: '«production»', content: 'production\n' },
      { label: 'di due righe', content: 'test\nprod\n' },
      { label: 'con una riga vuota prima', content: '\nprod\n' },
      { label: '«testprod»', content: 'testprod' },
      // Un byte nullo è un errore (bash lo salterebbe): read -d '' si ferma lì, e senza il controllo «test» sembrerebbe
      // valido.
      { label: '«test», un byte nullo e «x»', content: 'test\x00x' },
      { label: '«test» e un byte nullo', content: 'test\x00' },
      { label: 'con un byte nullo dentro «test»', content: 'te\x00st\n' },
    ])(
      '01§Variabili d’ambiente: deploy-env $label: solo «fallito: deploy-env: deve contenere una sola riga, test oppure prod», codice 1, nessun altro controllo né comando',
      ({ content }) => {
        const fx = fixture('test');
        fx.deployEnv = content;
        const run = check(fx, { prepare: () => rmSync(join(envDir, 'app.env')) });
        expect(run.stdout).toBe(`${BAD_DEPLOY_ENV}\n`);
        expect(run.stderr).toBe('');
        expect(run.status).toBe(1);
        expect(run.sequence).toEqual([]);
      },
    );

    it.each<{ server: Server; label: string; content: string }>([
      { server: 'test', label: '«test» senza ritorno a capo', content: 'test' },
      { server: 'test', label: '«test» e un ritorno a capo', content: 'test\n' },
      { server: 'prod', label: '«prod» senza ritorno a capo', content: 'prod' },
      { server: 'prod', label: '«prod» e un ritorno a capo', content: 'prod\n' },
    ])('01§Variabili d’ambiente: deploy-env $label, come lo legge dc: valido', ({ server, content }) => {
      const fx = fixture(server);
      fx.deployEnv = content;
      expectSuccess(check(fx));
    });

    it.each<{ files: Server; deployed: Server }>([
      { files: 'test', deployed: 'prod' },
      { files: 'prod', deployed: 'test' },
    ])(
      '01§Variabili d’ambiente: file del server $files con deploy-env $deployed: APP_ENV, dominio, bucket e mittente seguono deploy-env',
      ({ files, deployed }) => {
        const fx = fixture(files);
        fx.deployEnv = `${deployed}\n`;
        const env = `non è ${deployed} (deploy-env)`;
        const domain = `non è ${DOMAIN[deployed]}`;
        const bucket = `non è ${FILE_BUCKET[deployed]}`;
        expectProblems(check(fx), [
          `app.env APP_ENV: ${env}`,
          `app.env PUBLIC_BASE_DOMAIN: ${domain}`,
          `app.env S3_BUCKET: ${bucket}`,
          `worker.env APP_ENV: ${env}`,
          `worker.env PUBLIC_BASE_DOMAIN: ${domain}`,
          `worker.env S3_BUCKET: ${bucket}`,
          `worker.env EMAIL_FROM: non è noreply@${DOMAIN[deployed]}`,
          `migrate.env APP_ENV: ${env}`,
          `migrate.env PUBLIC_BASE_DOMAIN: ${domain}`,
          `migrate.env S3_BUCKET: ${bucket}`,
        ]);
      },
    );
  });

  describe('file, proprietario e permessi', () => {
    it.each(ENV_FILES.map((file) => ({ file })))(
      '01§Variabili d’ambiente: $file che manca: «fallito: $file: manca o non è un file normale»; gli altri file si controllano',
      ({ file }) => {
        const run = check(fixture('test'), { prepare: () => rmSync(join(envDir, file)) });
        expectProblems(run, [`${file}: manca o non è un file normale`], { dc: file !== 'migrate.env' });
      },
    );

    it.each<{ label: string; make: (path: string) => void }>([
      {
        label: 'una cartella',
        make: (path) => {
          rmSync(path);
          mkdirSync(path);
        },
      },
      {
        label: 'un collegamento simbolico al file valido',
        make: (path) => {
          renameSync(path, `${path}.vero`);
          symlinkSync(`${path}.vero`, path);
        },
      },
    ])('01§Variabili d’ambiente: app.env che è $label: «manca o non è un file normale»', ({ make }) => {
      const run = check(fixture('test'), { prepare: () => make(join(envDir, 'app.env')) });
      expectProblems(run, ['app.env: manca o non è un file normale']);
    });

    it.each(['644', '640', '604', '400', '700', '660', '666', '755'].map((mode) => ({ mode })))(
      '01§Variabili d’ambiente: app.env con permessi $mode: «app.env: permessi $mode, attesi 600», e il suo contenuto non si legge',
      ({ mode }) => {
        const fx = fixture('test');
        setValue(fx, 'app.env', 'HEALTH_TOKEN', 'CAMBIA');
        appendLine(fx, 'app.env', 'RIGA NON AMMESSA');
        const run = check(fx, { prepare: () => chmodSync(join(envDir, 'app.env'), parseInt(mode, 8)) });
        expectProblems(run, [`app.env: permessi ${mode}, attesi 600`]);
      },
    );

    it('01§Variabili d’ambiente: migrate.env con permessi 644: nessuna prova del CLI', () => {
      const run = check(fixture('test'), { prepare: () => chmodSync(join(envDir, 'migrate.env'), 0o644) });
      expectProblems(run, ['migrate.env: permessi 644, attesi 600'], { dc: false });
    });

    it('01§Variabili d’ambiente: file di un altro proprietario (id -un risponde deploy): «proprietario <utente>, atteso deploy» per ognuno, contenuto non letto, nessuna prova del CLI', () => {
      const fx = fixture('test');
      setValue(fx, 'worker.env', 'NODE_ENV', 'development');
      const run = check(fx, { prepare: () => writeFileSync(join(answerDir, 'id-utente'), 'deploy\n') });
      expectProblems(
        run,
        ENV_FILES.map((file) => `${file}: proprietario ${ME}, atteso deploy`),
        { dc: false },
      );
      expect(run.idCalls).toEqual([['-un']]);
    });
  });

  describe('grammatica delle righe', () => {
    const value = HEALTH_TOKEN;
    it.each<{ label: string; line: string }>([
      { label: 'uno spazio nel valore', line: `HEALTH_TOKEN=${value.slice(0, 10)} ${value.slice(10)}` },
      { label: 'uno spazio in fondo', line: `HEALTH_TOKEN=${value} ` },
      { label: 'uno spazio dopo =', line: `HEALTH_TOKEN= ${value}` },
      { label: 'virgolette doppie', line: `HEALTH_TOKEN="${value}"` },
      { label: 'apici singoli', line: `HEALTH_TOKEN='${value}'` },
      { label: 'virgolette vuote', line: 'HEALTH_TOKEN=""' },
      { label: 'un $', line: `HEALTH_TOKEN=${value}$HOME` },
      { label: 'una barra rovescia', line: `HEALTH_TOKEN=${value}\\n` },
      { label: 'un CR in fondo (riga CRLF)', line: `HEALTH_TOKEN=${value}\r` },
      { label: 'una tabulazione', line: `HEALTH_TOKEN=${value}\t` },
      { label: 'un commento in coda', line: `HEALTH_TOKEN=${value} # token di /api/health/deep` },
      { label: 'un # attaccato', line: `HEALTH_TOKEN=${value}#x` },
      { label: 'un apice inverso', line: `HEALTH_TOKEN=\`${value}\`` },
      { label: 'un punto e virgola', line: `HEALTH_TOKEN=${value};` },
      { label: 'una &', line: `HEALTH_TOKEN=${value}&` },
      { label: 'una |', line: `HEALTH_TOKEN=${value}|x` },
      { label: 'un <', line: `HEALTH_TOKEN=${value}<x` },
      { label: 'un >', line: `HEALTH_TOKEN=${value}>x` },
      { label: 'parentesi', line: `HEALTH_TOKEN=(${value})` },
      { label: 'graffe', line: `HEALTH_TOKEN={${value}}` },
      { label: 'parentesi quadre', line: `HEALTH_TOKEN=[${value}]` },
      { label: 'un *', line: `HEALTH_TOKEN=${value}*` },
      { label: 'un !', line: `HEALTH_TOKEN=${value}!` },
      { label: 'un %', line: `HEALTH_TOKEN=${value}%` },
      { label: 'un ^', line: `HEALTH_TOKEN=${value}^` },
      { label: 'una lettera accentata', line: `HEALTH_TOKEN=${value}à` },
      { label: 'la riga facoltativa (nome obbligatorio)', line: `HEALTH_TOKEN=${OPTIONAL}` },
    ])(
      '01§Variabili d’ambiente: HEALTH_TOKEN con $label: «app.env riga <n>: formato non ammesso», senza la riga',
      ({ line }) => {
        const fx = fixture('test');
        setLine(fx, 'app.env', 'HEALTH_TOKEN', line);
        expectProblems(check(fx), [badLine('app.env', lineOf(fx, 'app.env', 'HEALTH_TOKEN'))]);
      },
    );

    it.each<{ label: string; line: string }>([
      { label: 'export davanti', line: 'export NODE_ENV=production' },
      { label: 'uno spazio all’inizio', line: ' NODE_ENV=production' },
      { label: 'uno spazio prima di =', line: 'NODE_ENV =production' },
      { label: 'un nome in minuscolo', line: 'node_env=production' },
      { label: 'un nome che inizia con una cifra', line: '1NODE_ENV=production' },
      { label: 'un trattino nel nome', line: 'NODE-ENV=production' },
      { label: 'un nome vuoto', line: '=production' },
      { label: 'nessun =', line: 'NODE_ENV' },
      { label: 'solo spazi', line: '   ' },
      { label: 'solo una tabulazione', line: '\t' },
      { label: 'solo un CR (riga vuota CRLF)', line: '\r' },
      { label: 'un commento dopo uno spazio', line: ' # commento' },
      { label: 'un comando', line: 'set -a' },
      { label: 'un punto (source)', line: '. ./altro.env' },
      { label: 'virgolette intorno alla riga', line: '"NODE_ENV=production"' },
    ])(
      '01§Variabili d’ambiente: una riga in più con $label: «worker.env riga <n>: formato non ammesso»',
      ({ line }) => {
        const fx = fixture('test');
        const n = appendLine(fx, 'worker.env', line);
        expectProblems(check(fx), [badLine('worker.env', n)]);
      },
    );

    it.each<{ file: EnvFile; name: string; label: string; rest: string }>([
      {
        file: 'app.env',
        name: 'STRIPE_PORTAL_CONFIGURATION_ID',
        label: 'NOME= # facoltativa',
        rest: ' # facoltativa',
      },
      { file: 'app.env', name: 'STRIPE_PORTAL_CONFIGURATION_ID', label: 'NOME=""', rest: '""' },
      {
        file: 'app.env',
        name: 'STRIPE_PORTAL_CONFIGURATION_ID',
        label: 'NOME="" #facoltativa',
        rest: '"" #facoltativa',
      },
      {
        file: 'app.env',
        name: 'STRIPE_PORTAL_CONFIGURATION_ID',
        label: 'due spazi prima di #',
        rest: '""  # facoltativa',
      },
      {
        file: 'app.env',
        name: 'STRIPE_PORTAL_CONFIGURATION_ID',
        label: 'uno spazio in fondo',
        rest: '"" # facoltativa ',
      },
      { file: 'app.env', name: 'STRIPE_PORTAL_CONFIGURATION_ID', label: 'Facoltativa', rest: '"" # Facoltativa' },
      {
        file: 'app.env',
        name: 'STRIPE_PORTAL_CONFIGURATION_ID',
        label: 'NOME=""# facoltativa',
        rest: '""# facoltativa',
      },
      { file: 'app.env', name: 'STRIPE_PORTAL_CONFIGURATION_ID', label: 'apici singoli', rest: "'' # facoltativa" },
      {
        file: 'app.env',
        name: 'STRIPE_PORTAL_CONFIGURATION_ID',
        label: 'un valore tra virgolette e il segno',
        rest: '"bpc_VALORE-PROVA" # facoltativa',
      },
      {
        file: 'app.env',
        name: 'STRIPE_PORTAL_CONFIGURATION_ID',
        label: 'un valore e il segno',
        rest: 'bpc_VALORE-PROVA # facoltativa',
      },
      {
        file: 'app.env',
        name: 'STRIPE_PORTAL_CONFIGURATION_ID',
        label: 'un CR in fondo',
        rest: '"" # facoltativa\r',
      },
      { file: 'migrate.env', name: 'STRIPE_TEST_CLOCK_SETUP', label: 'NOME= # facoltativa', rest: ' # facoltativa' },
      {
        file: 'migrate.env',
        name: 'STRIPE_TEST_CLOCK_SETUP',
        label: '"true" e il segno',
        rest: '"true" # facoltativa',
      },
    ])(
      '01§Variabili d’ambiente: la facoltativa $name scritta con $label invece di NOME="" # facoltativa: formato non ammesso',
      ({ file, name, rest }) => {
        const fx = fixture('test');
        setLine(fx, file, name, `${name}=${rest}`);
        expectProblems(check(fx), [badLine(file, lineOf(fx, file, name))]);
      },
    );

    it.each<{ file: EnvFile; name: string }>([
      { file: 'app.env', name: 'HEALTH_TOKEN' },
      { file: 'worker.env', name: 'EMAIL_API_KEY' },
      { file: 'migrate.env', name: 'DATABASE_OWNER_URL' },
    ])(
      '01§Variabili d’ambiente: $file con un byte nullo nel valore di $name: solo «$file: contiene un byte nullo» (bash lo salterebbe, Compose no), e il contenuto non si controlla',
      ({ file, name }) => {
        const fx = fixture('test');
        const value = fx.files[file][indexOf(fx, file, name)]?.slice(name.length + 1) ?? '';
        expect(value.length).toBeGreaterThan(20);
        setValue(fx, file, name, `${value.slice(0, 10)}\x00${value.slice(10)}`);
        // Il contenuto non si controlla: nemmeno una riga sbagliata o un valore sbagliato si segnalano.
        appendLine(fx, file, 'RIGA NON AMMESSA');
        setValue(fx, file, 'NODE_ENV', 'development');
        expectProblems(check(fx), [`${file}: contiene un byte nullo`]);
      },
    );

    it('01§Variabili d’ambiente: un file intero con CRLF: «formato non ammesso» per ogni riga che non è un commento', () => {
      const fx = fixture('test');
      fx.raw['app.env'] = fx.files['app.env'].map((line) => `${line}\r\n`).join('');
      const problems = fx.files['app.env'].flatMap((line, i) =>
        line.startsWith('#') ? [] : [badLine('app.env', i + 1)],
      );
      expect(problems.length).toBeGreaterThan(20);
      expectProblems(check(fx), problems);
    });

    it.each<{ file: EnvFile; name: string }>([
      { file: 'app.env', name: 'HEALTH_TOKEN' },
      { file: 'worker.env', name: 'EMAIL_API_KEY' },
      { file: 'migrate.env', name: 'DATABASE_OWNER_URL' },
    ])(
      'FON-002, 01§Variabili d’ambiente: $file con $name= senza valore: «$file $name: vuota», senza «manca»',
      ({ file, name }) => {
        const fx = fixture('test');
        setLine(fx, file, name, `${name}=`);
        expectProblems(check(fx), [`${file} ${name}: vuota`]);
      },
    );

    it.each<{ file: EnvFile; name: string }>([
      { file: 'app.env', name: 'STRIPE_PORTAL_CONFIGURATION_ID' },
      { file: 'migrate.env', name: 'STRIPE_TEST_CLOCK_SETUP' },
    ])(
      'FON-002, 01§Variabili d’ambiente: la facoltativa $name= senza valore: «vuota (si scrive $name="" # facoltativa)»',
      ({ file, name }) => {
        const fx = fixture('test');
        setLine(fx, file, name, `${name}=`);
        expectProblems(check(fx), [`${file} ${name}: vuota (si scrive ${name}="" # facoltativa)`]);
      },
    );

    it('01§Variabili d’ambiente: un nome ripetuto: «ripetuta» una volta sola, anche se compare tre volte', () => {
      const fx = fixture('test');
      appendLine(fx, 'app.env', 'NODE_ENV=production');
      appendLine(fx, 'app.env', 'NODE_ENV=production');
      appendLine(fx, 'migrate.env', `STRIPE_TEST_CLOCK_SETUP=${OPTIONAL}`);
      expectProblems(check(fx), ['app.env NODE_ENV: ripetuta', 'migrate.env STRIPE_TEST_CLOCK_SETUP: ripetuta']);
    });

    it('01§Variabili d’ambiente: con un nome ripetuto vale l’ultima riga, come in Compose', () => {
      const fx = fixture('test');
      setValue(fx, 'app.env', 'NODE_ENV', 'development');
      appendLine(fx, 'app.env', 'NODE_ENV=production');
      appendLine(fx, 'worker.env', 'NODE_ENV=development');
      expectProblems(check(fx), [
        'app.env NODE_ENV: ripetuta',
        'worker.env NODE_ENV: ripetuta',
        'worker.env NODE_ENV: non è production',
      ]);
    });
  });

  describe('nomi uguali a quelli dell’esempio', () => {
    it.each<{ file: EnvFile; name: string }>([
      { file: 'app.env', name: 'HEALTH_TOKEN' },
      { file: 'app.env', name: 'STRIPE_PORTAL_CONFIGURATION_ID' },
      { file: 'app.env', name: 'STRIPE_WEBHOOK_SECRET' },
      { file: 'worker.env', name: 'EMAIL_PROVIDER' },
      { file: 'worker.env', name: 'SDI_API_URL' },
      { file: 'migrate.env', name: 'DATABASE_OWNER_URL' },
      { file: 'migrate.env', name: 'STRIPE_SECRET_KEY' },
      { file: 'migrate.env', name: 'STRIPE_TEST_CLOCK_SETUP' },
    ])(
      'FON-002, 01§Variabili d’ambiente: $file senza $name: «fallito: $file $name: manca», senza valori',
      ({ file, name }) => {
        const fx = fixture('test');
        removeLine(fx, file, name);
        expectProblems(check(fx), [`${file} ${name}: manca`]);
      },
    );

    it('01§Variabili d’ambiente: infra/env.example/migrate.env contiene DATABASE_JOBS_URL e ISOLATION_APP_DATABASE_URL (prova dei soli nomi)', () => {
      expect(exampleNames('migrate.env')).toEqual(
        expect.arrayContaining(['DATABASE_JOBS_URL', 'ISOLATION_APP_DATABASE_URL']),
      );
    });

    it.each(['DATABASE_JOBS_URL', 'ISOLATION_APP_DATABASE_URL'].map((name) => ({ name })))(
      '01§Variabili d’ambiente: migrate.env senza $name: «fallito: migrate.env $name: manca» (prova dei soli nomi del compito)',
      ({ name }) => {
        const fx = fixture('test');
        removeLine(fx, 'migrate.env', name);
        expectProblems(check(fx), [`migrate.env ${name}: manca`]);
      },
    );

    it('01§Variabili d’ambiente: migrate.env senza tutte e due: due righe «manca», nell’ordine dell’esempio', () => {
      const fx = fixture('test');
      removeLine(fx, 'migrate.env', 'ISOLATION_APP_DATABASE_URL');
      removeLine(fx, 'migrate.env', 'DATABASE_JOBS_URL');
      expectProblems(check(fx), [
        'migrate.env DATABASE_JOBS_URL: manca',
        'migrate.env ISOLATION_APP_DATABASE_URL: manca',
      ]);
    });

    it.each<{ file: EnvFile; line: string; name: string }>([
      {
        file: 'app.env',
        name: 'DATABASE_OWNER_URL',
        line: `DATABASE_OWNER_URL=${dbUrl('app_owner', PASSWORDS.APP_OWNER_PASSWORD)}`,
      },
      {
        file: 'worker.env',
        name: 'DATABASE_OWNER_URL',
        line: `DATABASE_OWNER_URL=${dbUrl('app_owner', PASSWORDS.APP_OWNER_PASSWORD)}`,
      },
    ])(
      'FON-002, 01§Variabili d’ambiente: $name in $file (app e worker la rifiutano): «non è nell’esempio»',
      ({ file, name, line }) => {
        const fx = fixture('test');
        appendLine(fx, file, line);
        expectProblems(check(fx), [notInExample(file, name)]);
      },
    );

    it.each<{ file: EnvFile; name: string; line: string }>([
      { file: 'app.env', name: 'APP_VERSION', line: 'APP_VERSION=VALORE-PROVA-versione' },
      {
        file: 'migrate.env',
        name: 'DATABASE_URL',
        line: `DATABASE_URL=${dbUrl('app_user', PASSWORDS.APP_USER_PASSWORD)}`,
      },
      { file: 'worker.env', name: 'EMAIL_WEBHOOK_TOKEN', line: `EMAIL_WEBHOOK_TOKEN=${EMAIL_WEBHOOK_TOKEN}` },
    ])(
      '01§Variabili d’ambiente: $name in $file, fuori dal suo esempio: «non è nell’esempio»',
      ({ file, name, line }) => {
        const fx = fixture('test');
        appendLine(fx, file, line);
        expectProblems(check(fx), [notInExample(file, name)]);
      },
    );

    it('01§Variabili d’ambiente: un nome fuori dall’esempio senza valore: «non è nell’esempio» e «vuota»', () => {
      const fx = fixture('test');
      appendLine(fx, 'app.env', 'NOME_NUOVO=');
      expectProblems(check(fx), [notInExample('app.env', 'NOME_NUOVO'), 'app.env NOME_NUOVO: vuota']);
    });

    it('01§Variabili d’ambiente: i nomi vengono dall’esempio sul server: una variabile nuova manca finché il file non la ha', () => {
      const fx = fixture('test');
      setServerExample('app.env', `${EXAMPLE_TEXT['app.env']}NUOVA_VARIABILE=CAMBIA\n`);
      expectProblems(check(fx), ['app.env NUOVA_VARIABILE: manca']);
      appendLine(fx, 'app.env', 'NUOVA_VARIABILE=VALORE-PROVA-nuova');
      expectSuccess(check(fx));
    });

    it('01§Variabili d’ambiente: una facoltativa nuova dell’esempio sul server si scrive NOME="" # facoltativa o con un valore', () => {
      const fx = fixture('test');
      setServerExample('worker.env', `${EXAMPLE_TEXT['worker.env']}NUOVA_FACOLTATIVA=${OPTIONAL}\n`);
      appendLine(fx, 'worker.env', `NUOVA_FACOLTATIVA=${OPTIONAL}`);
      expectSuccess(check(fx));
      setValue(fx, 'worker.env', 'NUOVA_FACOLTATIVA', 'VALORE-PROVA-compilata');
      expectSuccess(check(fx));
      setLine(fx, 'worker.env', 'NUOVA_FACOLTATIVA', 'NUOVA_FACOLTATIVA=');
      expectProblems(check(fx), ['worker.env NUOVA_FACOLTATIVA: vuota (si scrive NUOVA_FACOLTATIVA="" # facoltativa)']);
    });

    it.each(ENV_FILES.map((file) => ({ file })))(
      '01§Variabili d’ambiente: l’esempio di $file che manca sul server: «infra/env.example/$file: manca o non è leggibile», e il file non si controlla',
      ({ file }) => {
        const fx = fixture('test');
        setValue(fx, file, 'NODE_ENV', 'development');
        const run = check(fx, { prepare: () => rmSync(join(serverDir, 'infra', 'env.example', file)) });
        expectProblems(run, [`infra/env.example/${file}: manca o non è leggibile`]);
      },
    );
  });

  describe('CAMBIA e segnaposto', () => {
    it.each<{ file: EnvFile; name: string; value: string }>([
      { file: 'app.env', name: 'HEALTH_TOKEN', value: 'CAMBIA' },
      { file: 'app.env', name: 'PUBLIC_BASE_DOMAIN', value: 'CAMBIA.example' },
      { file: 'app.env', name: 'STRIPE_WEBHOOK_SECRET', value: 'whsec_CAMBIA' },
      { file: 'app.env', name: 'SENTRY_DSN', value: 'placeholder-CAMBIA' },
      { file: 'worker.env', name: 'EMAIL_API_KEY', value: 'VALORE-PROVA-CAMBIA-chiave' },
      { file: 'worker.env', name: 'SDI_PROVIDER', value: 'CAMBIA' },
      { file: 'migrate.env', name: 'STRIPE_SECRET_KEY', value: 'sk_test_CAMBIA' },
      { file: 'migrate.env', name: 'DATABASE_OWNER_URL', value: dbUrl('app_owner', 'CAMBIA-password-app-owner') },
    ])(
      '01§Variabili d’ambiente: $file $name con CAMBIA nel valore: «contiene CAMBIA», una riga sola',
      ({ file, name, value }) => {
        const fx = fixture('test');
        setValue(fx, file, name, value);
        expectProblems(check(fx), [`${file} ${name}: contiene CAMBIA`]);
      },
    );

    it('01§Variabili d’ambiente: i tre esempi copiati senza sostituzioni: una riga «contiene CAMBIA» per ogni valore con CAMBIA, nell’ordine dell’esempio', () => {
      const fx = fixture('test');
      const problems: string[] = [];
      for (const file of ENV_FILES) {
        fx.files[file] = exampleLines(file);
        for (const line of fx.files[file]) {
          const match = /^([A-Z][A-Z0-9_]*)=(.*CAMBIA.*)$/.exec(line);
          if (match !== null) problems.push(`${file} ${match[1] ?? ''}: contiene CAMBIA`);
        }
      }
      expect(problems.length).toBeGreaterThan(30);
      expectProblems(check(fx), problems);
    });

    it('01§Variabili d’ambiente: «cambia» in minuscolo non è un valore da sostituire', () => {
      const fx = fixture('test');
      setValue(fx, 'app.env', 'HEALTH_TOKEN', 'cambia-VALORE-PROVA-cambia');
      expectSuccess(check(fx));
    });

    const placeholderAllowed = new Set([
      'STRIPE_WEBHOOK_SECRET',
      'SENTRY_DSN',
      'SDI_PROVIDER',
      'SDI_API_KEY',
      'SDI_API_URL',
    ]);
    it.each(
      ENV_FILES.flatMap((file) =>
        exampleNames(file)
          .filter((name) => !placeholderAllowed.has(name))
          .map((name) => ({ file, name })),
      ),
    )('01§Variabili d’ambiente: un segnaposto in $file $name: «segnaposto non ammesso»', ({ file, name }) => {
      const fx = fixture('test');
      setValue(fx, file, name, 'placeholder-VALORE-PROVA');
      expectProblems(check(fx), [`${file} ${name}: segnaposto non ammesso`]);
    });

    it('01§Variabili d’ambiente: un valore che contiene placeholder senza iniziare così, o con la P maiuscola, non è un segnaposto', () => {
      const fx = fixture('test');
      setValue(fx, 'app.env', 'HEALTH_TOKEN', 'VALORE-PROVA-placeholder');
      expectSuccess(check(fx));
      setValue(fx, 'app.env', 'STRIPE_WEBHOOK_SECRET', 'Placeholder-VALORE-PROVA');
      expectProblems(check(fx), ['app.env STRIPE_WEBHOOK_SECRET: non inizia con whsec_ e non è un segnaposto']);
    });
  });

  describe('ambiente, dominio e caddy.env', () => {
    it.each(ENV_FILES.map((file) => ({ file })))(
      '01§Variabili d’ambiente: $file con NODE_ENV=development: «non è production»',
      ({ file }) => {
        const fx = fixture('prod');
        setValue(fx, file, 'NODE_ENV', 'development');
        expectProblems(check(fx), [`${file} NODE_ENV: non è production`]);
      },
    );

    it.each<{ server: Server; value: string }>([
      { server: 'test', value: 'prod' },
      { server: 'test', value: 'dev' },
      { server: 'test', value: 'TEST' },
      { server: 'prod', value: 'test' },
    ])(
      '01§Variabili d’ambiente: server $server con APP_ENV=$value: «non è $server (deploy-env)»',
      ({ server, value }) => {
        const fx = fixture(server);
        setValue(fx, 'worker.env', 'APP_ENV', value);
        expectProblems(check(fx), [`worker.env APP_ENV: non è ${server} (deploy-env)`]);
      },
    );

    it.each<{ server: Server; value: string }>([
      { server: 'test', value: 'foondaco.com' },
      { server: 'test', value: 'FOONDACO.IT' },
      { server: 'test', value: 'https://foondaco.it' },
      { server: 'test', value: 'foondaco.it.' },
      { server: 'test', value: 'app.foondaco.it' },
      { server: 'test', value: 'localhost' },
      { server: 'prod', value: 'foondaco.it' },
    ])(
      '01§Variabili d’ambiente: server $server con PUBLIC_BASE_DOMAIN=$value: «non è <dominio del server>»',
      ({ server, value }) => {
        const fx = fixture(server);
        setValue(fx, 'app.env', 'PUBLIC_BASE_DOMAIN', value);
        expectProblems(check(fx), [`app.env PUBLIC_BASE_DOMAIN: non è ${DOMAIN[server]}`]);
      },
    );

    it('01§Variabili d’ambiente: BASE_DOMAIN di caddy.env diverso dal dominio: «diversa da BASE_DOMAIN di caddy.env» nei tre file', () => {
      const fx = fixture('test');
      setValue(fx, 'caddy.env', 'BASE_DOMAIN', 'foondaco.com');
      expectProblems(
        check(fx),
        ENV_FILES.map((file) => `${file} PUBLIC_BASE_DOMAIN: diversa da BASE_DOMAIN di caddy.env`),
      );
    });

    it.each<{ label: string; edit: (fx: Fixture) => void; problem: string }>([
      {
        label: 'senza BASE_DOMAIN',
        edit: (fx) => removeLine(fx, 'caddy.env', 'BASE_DOMAIN'),
        problem: 'caddy.env BASE_DOMAIN: manca',
      },
      {
        label: 'con BASE_DOMAIN= senza valore',
        edit: (fx) => setLine(fx, 'caddy.env', 'BASE_DOMAIN', 'BASE_DOMAIN='),
        problem: 'caddy.env BASE_DOMAIN: manca',
      },
    ])('FON-002: caddy.env $label: «$problem», e il dominio si controlla lo stesso', ({ edit, problem }) => {
      const fx = fixture('test');
      edit(fx);
      setValue(fx, 'migrate.env', 'PUBLIC_BASE_DOMAIN', 'foondaco.com');
      expectProblems(check(fx), [problem, 'migrate.env PUBLIC_BASE_DOMAIN: non è foondaco.it']);
    });

    it('FON-002: caddy.env che manca: «caddy.env: manca o non è leggibile»', () => {
      const run = check(fixture('test'), { prepare: () => rmSync(join(envDir, 'caddy.env')) });
      expectProblems(run, ['caddy.env: manca o non è leggibile']);
    });

    it('01§Variabili d’ambiente: di caddy.env contano tutte le righe che Compose legge come BASE_DOMAIN: con «export BASE_DOMAIN=…» in più, «caddy.env BASE_DOMAIN: ripetuta» e il dominio non si confronta; le altre righe non si controllano', () => {
      const fx = fixture('test');
      setLine(fx, 'caddy.env', 'CF_API_TOKEN', 'CF_API_TOKEN="VALORE-PROVA token $HOME" # Cloudflare');
      appendLine(fx, 'caddy.env', 'export BASE_DOMAIN=VALORE-PROVA.example');
      appendLine(fx, 'caddy.env', 'BASE_DOMAIN_VECCHIO=VALORE-PROVA-vecchio.example');
      expectProblems(check(fx), ['caddy.env BASE_DOMAIN: ripetuta']);
    });

    it('01§Variabili d’ambiente: caddy.env con BASE_DOMAIN="foondaco.it" tra virgolette: «caddy.env BASE_DOMAIN: formato non ammesso»', () => {
      const fx = fixture('test');
      setLine(fx, 'caddy.env', 'BASE_DOMAIN', 'BASE_DOMAIN="foondaco.it"');
      expectProblems(check(fx), ['caddy.env BASE_DOMAIN: formato non ammesso']);
    });
  });

  describe('indirizzi del database', () => {
    const URLS: { file: EnvFile; name: string; role: string; password: PasswordName }[] = [
      { file: 'app.env', name: 'DATABASE_URL', role: 'app_user', password: 'APP_USER_PASSWORD' },
      { file: 'app.env', name: 'DATABASE_JOBS_URL', role: 'app_jobs', password: 'APP_JOBS_PASSWORD' },
      { file: 'worker.env', name: 'DATABASE_URL', role: 'app_worker', password: 'APP_WORKER_PASSWORD' },
      { file: 'worker.env', name: 'DATABASE_JOBS_URL', role: 'app_jobs', password: 'APP_JOBS_PASSWORD' },
      { file: 'migrate.env', name: 'DATABASE_OWNER_URL', role: 'app_owner', password: 'APP_OWNER_PASSWORD' },
      { file: 'migrate.env', name: 'DATABASE_JOBS_URL', role: 'app_jobs', password: 'APP_JOBS_PASSWORD' },
      { file: 'migrate.env', name: 'ISOLATION_APP_DATABASE_URL', role: 'app_user', password: 'APP_USER_PASSWORD' },
    ];
    /** Un altro ruolo, con la sua password: per ogni ruolo, quello con cui lo si confonderebbe. */
    const OTHER: Record<string, { role: string; password: PasswordName }> = {
      app_user: { role: 'app_owner', password: 'APP_OWNER_PASSWORD' },
      app_worker: { role: 'app_user', password: 'APP_USER_PASSWORD' },
      app_jobs: { role: 'app_worker', password: 'APP_WORKER_PASSWORD' },
      app_owner: { role: 'app_user', password: 'APP_USER_PASSWORD' },
    };
    const MUTATIONS: { mutation: string; make: (role: string, password: PasswordName) => string }[] = [
      {
        mutation: 'un altro ruolo con la sua password',
        make: (role) => dbUrl(OTHER[role]?.role ?? '', PASSWORDS[OTHER[role]?.password ?? 'APP_USER_PASSWORD']),
      },
      {
        mutation: 'la password di un altro ruolo',
        make: (role) => dbUrl(role, PASSWORDS[OTHER[role]?.password ?? 'APP_USER_PASSWORD']),
      },
      { mutation: 'l’host localhost', make: (role, pw) => `postgres://${role}:${PASSWORDS[pw]}@localhost:5432/app` },
      { mutation: 'la porta 5433', make: (role, pw) => `postgres://${role}:${PASSWORDS[pw]}@postgres:5433/app` },
      {
        mutation: 'il database app_test',
        make: (role, pw) => `postgres://${role}:${PASSWORDS[pw]}@postgres:5432/app_test`,
      },
      { mutation: 'postgresql://', make: (role, pw) => `postgresql://${role}:${PASSWORDS[pw]}@postgres:5432/app` },
      { mutation: '?sslmode=disable', make: (role, pw) => `${dbUrl(role, PASSWORDS[pw])}?sslmode=disable` },
    ];

    it.each(URLS.flatMap((url) => MUTATIONS.map((mutation) => ({ ...url, ...mutation }))))(
      'FON-003: $file $name con $mutation: «non è l’indirizzo di $role con la password di postgres.env», senza il valore',
      ({ file, name, role, password, make }) => {
        const fx = fixture('test');
        setValue(fx, file, name, make(role, password));
        expectProblems(check(fx), [badUrl(file, name, role)]);
      },
    );

    it('FON-003: DATABASE_URL di app e worker scambiate: app come app_user e worker come app_worker', () => {
      const fx = fixture('prod');
      setValue(fx, 'app.env', 'DATABASE_URL', dbUrl('app_worker', PASSWORDS.APP_WORKER_PASSWORD));
      setValue(fx, 'worker.env', 'DATABASE_URL', dbUrl('app_user', PASSWORDS.APP_USER_PASSWORD));
      expectProblems(check(fx), [
        badUrl('app.env', 'DATABASE_URL', 'app_user'),
        badUrl('worker.env', 'DATABASE_URL', 'app_worker'),
      ]);
    });

    it('FON-003: postgres.env che manca: «postgres.env: manca o non è leggibile», e gli indirizzi non si controllano', () => {
      const fx = fixture('test');
      setValue(fx, 'app.env', 'DATABASE_URL', dbUrl('app_owner', OTHER_HEX));
      const run = check(fx, { prepare: () => rmSync(join(envDir, 'postgres.env')) });
      expectProblems(run, ['postgres.env: manca o non è leggibile']);
    });

    it('FON-003: postgres.env senza APP_USER_PASSWORD: «manca», e si saltano solo gli indirizzi di app_user', () => {
      const fx = fixture('test');
      removeLine(fx, 'postgres.env', 'APP_USER_PASSWORD');
      setValue(fx, 'app.env', 'DATABASE_URL', dbUrl('app_user', OTHER_HEX));
      setValue(fx, 'migrate.env', 'ISOLATION_APP_DATABASE_URL', dbUrl('app_user', OTHER_HEX));
      setValue(fx, 'worker.env', 'DATABASE_URL', dbUrl('app_worker', OTHER_HEX));
      expectProblems(check(fx), [
        'postgres.env APP_USER_PASSWORD: manca',
        badUrl('worker.env', 'DATABASE_URL', 'app_worker'),
      ]);
    });

    /** I nomi di postgres.env che lo script legge. */
    const POSTGRES_NAMES = [
      'APP_OWNER_PASSWORD',
      'APP_USER_PASSWORD',
      'APP_WORKER_PASSWORD',
      'APP_JOBS_PASSWORD',
      'PGBACKREST_REPO1_S3_ENDPOINT',
      'PGBACKREST_REPO1_S3_REGION',
      'PGBACKREST_REPO1_S3_BUCKET',
      'PGBACKREST_REPO1_S3_KEY',
    ].map((name) => ({ name }));

    it.each(POSTGRES_NAMES)(
      'FON-002: postgres.env senza la riga $name: «fallito: postgres.env $name: manca»',
      ({ name }) => {
        const fx = fixture('test');
        removeLine(fx, 'postgres.env', name);
        expectProblems(check(fx), [`postgres.env ${name}: manca`]);
      },
    );

    // Decisione della revisione della fase test: in postgres.env e caddy.env la riga esatta NOME= senza valore dà
    // «manca», come la riga che non c'è (in app.env, worker.env e migrate.env darebbe «vuota»).
    it.each(POSTGRES_NAMES)(
      'FON-002: postgres.env con $name= senza valore: «fallito: postgres.env $name: manca», come senza la riga',
      ({ name }) => {
        const fx = fixture('test');
        setLine(fx, 'postgres.env', name, `${name}=`);
        expectProblems(check(fx), [`postgres.env ${name}: manca`]);
      },
    );

    /** Password sbagliate, fatte dalla password giusta di un ruolo. */
    const BAD_PASSWORDS: { label: string; make: (password: string) => string }[] = [
      { label: 'in maiuscolo', make: (password) => password.toUpperCase() },
      { label: 'di 63 caratteri', make: (password) => password.slice(1) },
      { label: 'di 65 caratteri', make: (password) => `${password}a` },
      { label: 'con una g', make: (password) => `${password.slice(0, 63)}g` },
      { label: 'in base64', make: () => key32('passwordRuolo') },
    ];
    it.each(
      (Object.keys(PASSWORDS) as PasswordName[]).flatMap((name) => BAD_PASSWORDS.map((bad) => ({ name, ...bad }))),
    )(
      'FON-003: $name $label, con gli indirizzi che la usano: solo «postgres.env $name: non è di 64 caratteri esadecimali»',
      ({ name, make }) => {
        const password = make(PASSWORDS[name]);
        expect(password).not.toMatch(/^[0-9a-f]{64}$/);
        const fx = fixture('test');
        setValue(fx, 'postgres.env', name, password);
        const users = URLS.filter((url) => url.password === name);
        expect(users.length).toBeGreaterThan(0);
        for (const url of users) setValue(fx, url.file, url.name, dbUrl(url.role, password));
        expectProblems(check(fx), [`postgres.env ${name}: non è di 64 caratteri esadecimali`]);
      },
    );

    it('FON-003: di postgres.env contano tutte le righe che Compose legge come APP_USER_PASSWORD: con «export APP_USER_PASSWORD=…» e « APP_USER_PASSWORD=…» in più, «postgres.env APP_USER_PASSWORD: ripetuta»; le altre righe non si controllano', () => {
      const fx = fixture('test');
      setLine(fx, 'postgres.env', 'POSTGRES_PASSWORD', 'POSTGRES_PASSWORD="VALORE-PROVA con spazi $HOME"');
      appendLine(fx, 'postgres.env', 'export APP_USER_PASSWORD=VALORE-PROVA-esportata');
      appendLine(fx, 'postgres.env', ' APP_USER_PASSWORD=VALORE-PROVA-con-spazio');
      appendLine(fx, 'postgres.env', 'APP_USER_PASSWORD_VECCHIA=VALORE-PROVA-vecchia');
      appendLine(fx, 'postgres.env', '# APP_USER_PASSWORD=VALORE-PROVA-commento');
      appendLine(fx, 'postgres.env', 'RIGA NON AMMESSA "VALORE-PROVA"');
      expectProblems(check(fx), ['postgres.env APP_USER_PASSWORD: ripetuta']);
    });

    it('FON-003: in postgres.env APP_USER_PASSWORD ripetuta: «ripetuta» (Compose prende l’ultima riga), e si saltano solo gli indirizzi di app_user', () => {
      const fx = fixture('test');
      appendLine(fx, 'postgres.env', `APP_USER_PASSWORD=${OTHER_HEX}`);
      setValue(fx, 'app.env', 'DATABASE_URL', dbUrl('app_user', OTHER_HEX));
      setValue(fx, 'worker.env', 'DATABASE_URL', dbUrl('app_worker', OTHER_HEX));
      expectProblems(check(fx), [
        'postgres.env APP_USER_PASSWORD: ripetuta',
        badUrl('worker.env', 'DATABASE_URL', 'app_worker'),
      ]);
    });
  });

  describe('righe di postgres.env e caddy.env', () => {
    type OtherFile = 'postgres.env' | 'caddy.env';
    /**
     * Un nome letto da ognuno dei due file, con due valori validi che i controlli che ne dipendono rifiuterebbero (le
     * password degli indirizzi di app_user sono altre, il dominio del server di prova è foondaco.it): se lo script
     * prendesse una delle righe, l'uscita avrebbe anche le righe di quei controlli.
     */
    const TARGETS: { file: OtherFile; name: string; values: [string, string] }[] = [
      { file: 'postgres.env', name: 'APP_USER_PASSWORD', values: [OTHER_HEX, '8c'.repeat(32)] },
      { file: 'caddy.env', name: 'BASE_DOMAIN', values: [DOMAIN.prod, 'altro-VALORE-PROVA.example'] },
    ];
    /** Righe che Compose leggerebbe con il nome, in una forma diversa da NOME=valore. */
    const OTHER_FORMS: { label: string; line: (name: string, value: string) => string }[] = [
      { label: 'il valore tra virgolette', line: (name, value) => `${name}="${value}"` },
      { label: 'uno spazio prima di =', line: (name, value) => `${name} =${value}` },
      { label: 'uno spazio dopo =', line: (name, value) => `${name}= ${value}` },
      { label: 'un commento in coda', line: (name, value) => `${name}=${value} # commento` },
      { label: 'un CR in fondo (riga CRLF)', line: (name, value) => `${name}=${value}\r` },
      { label: 'export davanti', line: (name, value) => `export ${name}=${value}` },
      { label: 'export e una tabulazione davanti', line: (name, value) => `export\t${name}=${value}` },
      { label: 'uno spazio all’inizio', line: (name, value) => ` ${name}=${value}` },
      { label: 'uno spazio non separabile all’inizio', line: (name, value) => `\xa0${name}=${value}` },
      { label: 'la forma YAML NOME: valore', line: (name, value) => `${name}: ${value}` },
      { label: 'il nome da solo (valore dall’ambiente)', line: (name) => name },
    ];

    it.each(TARGETS.flatMap((target) => OTHER_FORMS.map((form) => ({ ...target, ...form }))))(
      'FON-002: $file con $name scritta con $label: «$file $name: formato non ammesso», e i controlli che ne dipendono si saltano',
      ({ file, name, values, line }) => {
        const fx = fixture('test');
        setLine(fx, file, name, line(name, values[0]));
        expectProblems(check(fx), [`${file} ${name}: formato non ammesso`]);
      },
    );

    /** Righe in più che Compose leggerebbe con il nome: con la riga NOME=valore del file, il nome è ripetuto. */
    const EXTRA_FORMS: { label: string; line: (name: string, value: string) => string }[] = [
      { label: 'la stessa forma NOME=valore', line: (name, value) => `${name}=${value}` },
      { label: 'NOME= senza valore', line: (name) => `${name}=` },
      { label: 'export davanti', line: (name, value) => `export ${name}=${value}` },
      { label: 'uno spazio all’inizio', line: (name, value) => ` ${name}=${value}` },
      { label: 'la forma YAML NOME: valore', line: (name, value) => `${name}: ${value}` },
      { label: 'il nome da solo', line: (name) => name },
    ];
    it.each(TARGETS.flatMap((target) => EXTRA_FORMS.map((form) => ({ ...target, ...form }))))(
      'FON-002: $file con $name e una riga in più con $label: «$file $name: ripetuta» (Compose prende l’ultima), e i controlli che ne dipendono si saltano',
      ({ file, name, values, line }) => {
        const fx = fixture('test');
        setValue(fx, file, name, values[0]);
        appendLine(fx, file, line(name, values[1]));
        expectProblems(check(fx), [`${file} ${name}: ripetuta`]);
      },
    );

    it('FON-002: file validi e i nomi che servono anche in righe di commento («# APP_USER_PASSWORD=…» in postgres.env, « # BASE_DOMAIN=…» con uno spazio prima di # in caddy.env): Compose non le legge, lo script nemmeno: «riuscito: …» e codice 0', () => {
      const fx = fixture('test');
      // Valori validi ma diversi da quelli del file: se lo script leggesse le due righe, direbbe «ripetuta».
      appendLine(fx, 'postgres.env', `# APP_USER_PASSWORD=${'8c'.repeat(32)}`);
      appendLine(fx, 'caddy.env', ' # BASE_DOMAIN=altro-VALORE-PROVA.example');
      expectSuccess(check(fx));
    });

    it.skipIf(process.getuid?.() === 0).each((['postgres.env', 'caddy.env'] as const).map((file) => ({ file })))(
      'FON-002: $file che c’è ma non si legge (permessi 000): solo «$file: manca o non è leggibile» e la riga finale (si salta da root, che lo leggerebbe)',
      ({ file }) => {
        const run = check(fixture('test'), { prepare: () => chmodSync(join(envDir, file), 0o000) });
        expectProblems(run, [`${file}: manca o non è leggibile`]);
      },
    );

    it.each<{ file: OtherFile; name: string; wrong: string; problems: string[] }>([
      {
        file: 'postgres.env',
        name: 'APP_JOBS_PASSWORD',
        wrong: OTHER_HEX,
        problems: ENV_FILES.map((file) => badUrl(file, 'DATABASE_JOBS_URL', 'app_jobs')),
      },
      {
        file: 'caddy.env',
        name: 'BASE_DOMAIN',
        wrong: DOMAIN.prod,
        problems: ENV_FILES.map((file) => `${file} PUBLIC_BASE_DOMAIN: diversa da BASE_DOMAIN di caddy.env`),
      },
    ])(
      'FON-002: $file con $name nell’ultima riga, senza ritorno a capo: la riga si legge («riuscito: …»; con un altro valore, i controlli che ne dipendono lo vedono)',
      ({ file, name, wrong, problems }) => {
        const fx = fixture('test');
        const line = fx.files[file][indexOf(fx, file, name)] ?? '';
        removeLine(fx, file, name);
        appendLine(fx, file, line);
        fx.raw[file] = fx.files[file].join('\n');
        expectSuccess(check(fx));
        setValue(fx, file, name, wrong);
        fx.raw[file] = fx.files[file].join('\n');
        expectProblems(check(fx), problems);
      },
    );
  });

  describe('chiavi e token', () => {
    const malformed: { label: string; key: string }[] = [
      { label: '42 caratteri e =', key: `${JOB_KEY.slice(0, 41)}A=` },
      { label: '44 caratteri senza =', key: `${JOB_KEY.slice(0, 43)}A` },
      { label: '31 byte (==)', key: `${JOB_KEY.slice(0, 42)}==` },
      { label: 'base64url (-)', key: `${JOB_KEY.slice(0, 20)}-${JOB_KEY.slice(21)}` },
      { label: 'base64url (_)', key: `${JOB_KEY.slice(0, 20)}_${JOB_KEY.slice(21)}` },
      { label: '45 caratteri', key: `A${JOB_KEY}` },
    ];
    it.each(
      (['app.env', 'worker.env'] as const).flatMap((file) =>
        ['JOB_PAYLOAD_KEY', 'SHOP_SECRETS_KEY'].flatMap((name) => malformed.map((bad) => ({ file, name, ...bad }))),
      ),
    )(
      '01§Variabili d’ambiente: $file $name di $label: «non è una chiave di 32 byte in base64»',
      ({ file, name, key }) => {
        const fx = fixture('test');
        setValue(fx, file, name, key);
        expectProblems(check(fx), [`${file} ${name}: non è una chiave di 32 byte in base64`]);
      },
    );

    it.each(['JOB_PAYLOAD_KEY', 'SHOP_SECRETS_KEY'].map((name) => ({ name })))(
      '01§Variabili d’ambiente: $name di worker.env diversa da quella di app.env: «worker.env $name: diversa da app.env»',
      ({ name }) => {
        const fx = fixture('test');
        setValue(fx, 'worker.env', name, key32('altraChiave'));
        expectProblems(check(fx), [`worker.env ${name}: diversa da app.env`]);
      },
    );

    it('01§Variabili d’ambiente: le chiavi di app.env e worker.env si confrontano come testo: la stessa riga nei due file', () => {
      const fx = fixture('test');
      const sameBytes = `${JOB_KEY.slice(0, 42)}B=`;
      expect(Buffer.from(sameBytes, 'base64').equals(Buffer.from(JOB_KEY, 'base64'))).toBe(true);
      setValue(fx, 'worker.env', 'JOB_PAYLOAD_KEY', sameBytes);
      expectProblems(check(fx), ['worker.env JOB_PAYLOAD_KEY: diversa da app.env']);
    });

    it('01§Variabili d’ambiente: JOB_PAYLOAD_KEY e SHOP_SECRETS_KEY uguali: «SHOP_SECRETS_KEY: stessa chiave di JOB_PAYLOAD_KEY» in app.env e worker.env', () => {
      const fx = fixture('test');
      setEverywhere(fx, 'SHOP_SECRETS_KEY', JOB_KEY);
      expectProblems(check(fx), [
        'app.env SHOP_SECRETS_KEY: stessa chiave di JOB_PAYLOAD_KEY',
        'worker.env SHOP_SECRETS_KEY: stessa chiave di JOB_PAYLOAD_KEY',
      ]);
    });

    it.each<{ job: string; shop: string; same: boolean }>([
      { job: 'A', shop: 'B', same: true },
      { job: 'A', shop: 'C', same: true },
      { job: 'A', shop: 'D', same: true },
      { job: 'A', shop: 'E', same: false },
      { job: '+', shop: '/', same: true },
      { job: '8', shop: '+', same: true },
      { job: 'w', shop: '+', same: false },
      { job: 'Q', shop: 'T', same: true },
      { job: 'P', shop: 'Q', same: false },
    ])(
      '01§Variabili d’ambiente: chiavi con lo stesso inizio e 43° carattere $job e $shop: la stessa chiave come byte = $same (base64 ignora i 2 bit bassi)',
      ({ job, shop, same }) => {
        const jobKey = key32('stessoInizio', job);
        const shopKey = key32('stessoInizio', shop);
        expect(jobKey).not.toBe(shopKey);
        // Come distinctKeys di src/config/env.ts: i byte decodificati.
        expect(Buffer.from(jobKey, 'base64').equals(Buffer.from(shopKey, 'base64'))).toBe(same);
        const fx = fixture('test');
        setEverywhere(fx, 'JOB_PAYLOAD_KEY', jobKey);
        setEverywhere(fx, 'SHOP_SECRETS_KEY', shopKey);
        const problems = same
          ? ENV_FILES.slice(0, 2).map((file) => `${file} SHOP_SECRETS_KEY: stessa chiave di JOB_PAYLOAD_KEY`)
          : [];
        expectProblems(check(fx), problems);
      },
    );

    it('01§Variabili d’ambiente: con JOB_PAYLOAD_KEY non valida SHOP_SECRETS_KEY non si confronta', () => {
      const fx = fixture('test');
      setValue(fx, 'app.env', 'JOB_PAYLOAD_KEY', `${SHOP_KEY.slice(0, 42)}CAMBIA`);
      setValue(fx, 'app.env', 'SHOP_SECRETS_KEY', `${SHOP_KEY.slice(0, 42)}B=`);
      setValue(fx, 'worker.env', 'SHOP_SECRETS_KEY', `${SHOP_KEY.slice(0, 42)}B=`);
      expectProblems(check(fx), ['app.env JOB_PAYLOAD_KEY: contiene CAMBIA']);
    });

    it('01§Variabili d’ambiente: BETTER_AUTH_SECRET di 31 caratteri: «ha meno di 32 caratteri»; di 32 va bene', () => {
      const fx = fixture('test');
      setValue(fx, 'app.env', 'BETTER_AUTH_SECRET', BETTER_AUTH_SECRET.slice(0, 31));
      expectProblems(check(fx), ['app.env BETTER_AUTH_SECRET: ha meno di 32 caratteri']);
      setValue(fx, 'app.env', 'BETTER_AUTH_SECRET', BETTER_AUTH_SECRET.slice(0, 32));
      expectSuccess(check(fx));
    });

    it.each<{ label: string; token: string }>([
      { label: 'in base64 (openssl rand -base64 32)', token: key32('tokenWebhook+/') },
      { label: 'in maiuscolo', token: '5F'.repeat(32) },
      { label: 'di 63 caratteri', token: EMAIL_WEBHOOK_TOKEN.slice(1) },
      { label: 'di 65 caratteri', token: `${EMAIL_WEBHOOK_TOKEN}5` },
      { label: 'di 32 caratteri casuali', token: 'VALORE-PROVA-token-di-32-caratteri' },
    ])(
      '01§Variabili d’ambiente: EMAIL_WEBHOOK_TOKEN $label: «non è di 64 caratteri esadecimali» (va nell’indirizzo del webhook)',
      ({ token }) => {
        const fx = fixture('test');
        setValue(fx, 'app.env', 'EMAIL_WEBHOOK_TOKEN', token);
        expectProblems(check(fx), ['app.env EMAIL_WEBHOOK_TOKEN: non è di 64 caratteri esadecimali']);
      },
    );
  });

  describe('Stripe', () => {
    it.each(
      ENV_FILES.flatMap((file) =>
        ['sk_live_VALORE-PROVA', 'rk_test_VALORE-PROVA', 'pk_test_VALORE-PROVA', 'sk_testVALORE-PROVA'].map(
          (value) => ({
            file,
            value,
          }),
        ),
      ),
    )('01§Variabili d’ambiente: $file STRIPE_SECRET_KEY=$value: «non inizia con sk_test_»', ({ file, value }) => {
      const fx = fixture('prod');
      setValue(fx, file, 'STRIPE_SECRET_KEY', value);
      expectProblems(check(fx), [`${file} STRIPE_SECRET_KEY: non inizia con sk_test_`]);
    });

    it.each<{ files: EnvFile[]; problems: string[] }>([
      { files: ['worker.env'], problems: ['worker.env STRIPE_SECRET_KEY: diversa da app.env'] },
      { files: ['migrate.env'], problems: ['migrate.env STRIPE_SECRET_KEY: diversa da app.env'] },
      {
        files: ['worker.env', 'migrate.env'],
        problems: [
          'worker.env STRIPE_SECRET_KEY: diversa da app.env',
          'migrate.env STRIPE_SECRET_KEY: diversa da app.env',
        ],
      },
    ])('01§Variabili d’ambiente: un’altra chiave sk_test_ in $files: «diversa da app.env»', ({ files, problems }) => {
      const fx = fixture('test');
      for (const file of files) setValue(fx, file, 'STRIPE_SECRET_KEY', 'sk_test_VALORE-PROVA-altra-sandbox');
      expectProblems(check(fx), problems);
    });

    it('01§Variabili d’ambiente: la chiave di riferimento è la prima valida: con app.env sbagliata, migrate.env si confronta con worker.env', () => {
      const fx = fixture('test');
      setValue(fx, 'app.env', 'STRIPE_SECRET_KEY', 'sk_live_VALORE-PROVA');
      setValue(fx, 'migrate.env', 'STRIPE_SECRET_KEY', 'sk_test_VALORE-PROVA-altra-sandbox');
      expectProblems(check(fx), [
        'app.env STRIPE_SECRET_KEY: non inizia con sk_test_',
        'migrate.env STRIPE_SECRET_KEY: diversa da worker.env',
      ]);
    });

    it('01§Variabili d’ambiente: STRIPE_WEBHOOK_SECRET whsec_ va bene; altrimenti «non inizia con whsec_ e non è un segnaposto»', () => {
      const fx = fixture('test');
      setValue(fx, 'app.env', 'STRIPE_WEBHOOK_SECRET', 'whsec_VALORE-PROVA');
      expectSuccess(check(fx));
      for (const value of ['whsecVALORE-PROVA', 'wh_VALORE-PROVA', STRIPE_KEY]) {
        setValue(fx, 'app.env', 'STRIPE_WEBHOOK_SECRET', value);
        expectProblems(check(fx), ['app.env STRIPE_WEBHOOK_SECRET: non inizia con whsec_ e non è un segnaposto']);
      }
    });
  });

  describe('S3', () => {
    it.each<{ file: EnvFile; value: string }>([
      { file: 'app.env', value: `http://${S3_HOST}` },
      { file: 'worker.env', value: `https://${S3_HOST}/` },
      { file: 'migrate.env', value: 'https://altro-VALORE-PROVA.example' },
      { file: 'app.env', value: S3_HOST },
      { file: 'worker.env', value: `https://${S3_HOST}:443` },
    ])(
      '01§Variabili d’ambiente: $file S3_ENDPOINT=$value: «non è https:// seguito da PGBACKREST_REPO1_S3_ENDPOINT di postgres.env»',
      ({ file, value }) => {
        const fx = fixture('test');
        setValue(fx, file, 'S3_ENDPOINT', value);
        expectProblems(check(fx), [
          `${file} S3_ENDPOINT: non è https:// seguito da PGBACKREST_REPO1_S3_ENDPOINT di postgres.env`,
        ]);
      },
    );

    it.each(ENV_FILES.map((file) => ({ file })))(
      '01§Variabili d’ambiente: $file con un’altra S3_REGION: «diversa da PGBACKREST_REPO1_S3_REGION di postgres.env»',
      ({ file }) => {
        const fx = fixture('test');
        setValue(fx, file, 'S3_REGION', 'VALORE-PROVA-nbg1');
        expectProblems(check(fx), [`${file} S3_REGION: diversa da PGBACKREST_REPO1_S3_REGION di postgres.env`]);
      },
    );

    it.each<{ server: Server; value: string }>([
      { server: 'test', value: BACKUP_BUCKET.test },
      { server: 'test', value: FILE_BUCKET.prod },
      { server: 'test', value: 'foondaco-specchio' },
      { server: 'prod', value: FILE_BUCKET.test },
      { server: 'prod', value: BACKUP_BUCKET.prod },
    ])(
      '01§Variabili d’ambiente: server $server con S3_BUCKET=$value: «non è <bucket dei file del server>»',
      ({ server, value }) => {
        const fx = fixture(server);
        setValue(fx, 'migrate.env', 'S3_BUCKET', value);
        expectProblems(check(fx), [`migrate.env S3_BUCKET: non è ${FILE_BUCKET[server]}`]);
      },
    );

    it('01§Variabili d’ambiente: il bucket dei backup di postgres.env uguale a quello dei file: «uguale a PGBACKREST_REPO1_S3_BUCKET di postgres.env»', () => {
      const fx = fixture('prod');
      setValue(fx, 'postgres.env', 'PGBACKREST_REPO1_S3_BUCKET', FILE_BUCKET.prod);
      expectProblems(
        check(fx),
        ENV_FILES.map((file) => `${file} S3_BUCKET: uguale a PGBACKREST_REPO1_S3_BUCKET di postgres.env`),
      );
    });

    it('01§Variabili d’ambiente: S3_ACCESS_KEY_ID uguale alla chiave dei backup: «uguale a PGBACKREST_REPO1_S3_KEY di postgres.env»', () => {
      const fx = fixture('test');
      setEverywhere(fx, 'S3_ACCESS_KEY_ID', 'VALORE-PROVA-CHIAVE-BACKUP');
      expectProblems(
        check(fx),
        ENV_FILES.map((file) => `${file} S3_ACCESS_KEY_ID: uguale a PGBACKREST_REPO1_S3_KEY di postgres.env`),
      );
    });

    it.each(
      ['S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'].flatMap((name) =>
        (['worker.env', 'migrate.env'] as const).map((file) => ({ file, name })),
      ),
    )('01§Variabili d’ambiente: $file con un’altra $name: «diversa da app.env»', ({ file, name }) => {
      const fx = fixture('test');
      setValue(fx, file, name, 'VALORE-PROVA-ALTRA');
      expectProblems(check(fx), [`${file} ${name}: diversa da app.env`]);
    });

    it('01§Variabili d’ambiente: un valore sbagliato non diventa il riferimento: con S3_REGION sbagliata solo in app.env, una riga sola', () => {
      const fx = fixture('test');
      setValue(fx, 'app.env', 'S3_REGION', 'VALORE-PROVA-nbg1');
      expectProblems(check(fx), ['app.env S3_REGION: diversa da PGBACKREST_REPO1_S3_REGION di postgres.env']);
    });

    it('01§Variabili d’ambiente: senza postgres.env S3_ENDPOINT e S3_REGION si confrontano fra i file', () => {
      const fx = fixture('test');
      setValue(fx, 'worker.env', 'S3_ENDPOINT', 'https://altro-VALORE-PROVA.example');
      setValue(fx, 'migrate.env', 'S3_REGION', 'VALORE-PROVA-nbg1');
      const run = check(fx, { prepare: () => rmSync(join(envDir, 'postgres.env')) });
      expectProblems(run, [
        'postgres.env: manca o non è leggibile',
        'worker.env S3_ENDPOINT: diversa da app.env',
        'migrate.env S3_REGION: diversa da app.env',
      ]);
    });
  });

  describe('email', () => {
    it.each(['fake', 'Brevo', 'brevo-VALORE-PROVA'].map((value) => ({ value })))(
      '01§Variabili d’ambiente: EMAIL_PROVIDER=$value: «non è brevo»',
      ({ value }) => {
        const fx = fixture('test');
        setValue(fx, 'worker.env', 'EMAIL_PROVIDER', value);
        expectProblems(check(fx), ['worker.env EMAIL_PROVIDER: non è brevo']);
      },
    );

    it.each<{ server: Server; value: string }>([
      { server: 'test', value: 'noreply@foondaco.com' },
      { server: 'test', value: 'avvisi@foondaco.it' },
      { server: 'test', value: 'noreply@app.foondaco.it' },
      { server: 'prod', value: 'noreply@foondaco.it' },
    ])(
      '01§Variabili d’ambiente: server $server con EMAIL_FROM=$value: «non è noreply@<dominio del server>»',
      ({ server, value }) => {
        const fx = fixture(server);
        setValue(fx, 'worker.env', 'EMAIL_FROM', value);
        expectProblems(check(fx), [`worker.env EMAIL_FROM: non è noreply@${DOMAIN[server]}`]);
      },
    );

    it.each<{ label: string; value: string }>([
      { label: 'senza @', value: 'avvisi-VALORE-PROVA.example.com' },
      { label: 'con due @', value: 'avvisi@VALORE-PROVA@example.com' },
      { label: 'senza nome prima di @', value: '@VALORE-PROVA.example.com' },
      { label: 'senza punto nel dominio', value: 'avvisi-VALORE-PROVA@localhost' },
      { label: 'con il dominio che inizia con un punto', value: 'avvisi-VALORE-PROVA@.example' },
      { label: 'con il dominio che finisce con un punto', value: 'avvisi-VALORE-PROVA@example.' },
    ])('01§Variabili d’ambiente: ADMIN_ALERT_EMAIL $label: «non è un indirizzo email»', ({ value }) => {
      const fx = fixture('test');
      setEverywhere(fx, 'ADMIN_ALERT_EMAIL', value);
      expectProblems(
        check(fx),
        ENV_FILES.map((file) => `${file} ADMIN_ALERT_EMAIL: non è un indirizzo email`),
      );
    });

    it('01§Variabili d’ambiente: ADMIN_ALERT_EMAIL diversa in migrate.env: «diversa da app.env»', () => {
      const fx = fixture('test');
      setValue(fx, 'migrate.env', 'ADMIN_ALERT_EMAIL', 'altro-VALORE-PROVA@example.com');
      expectProblems(check(fx), ['migrate.env ADMIN_ALERT_EMAIL: diversa da app.env']);
    });
  });

  describe('prova del CLI', () => {
    it.each<{ label: string; stderr: string }>([
      { label: 'dopo le righe di Compose', stderr: `${DC_NOISE_ERR}\n${CLI_REJECTED}` },
      { label: 'prima delle righe di Compose', stderr: `${CLI_REJECTED}\n${DC_NOISE_ERR}` },
      { label: 'come unica riga', stderr: CLI_REJECTED },
    ])(
      'FON-002: il CLI rifiuta migrate.env (codice 1 e la riga «Comando fon-t07b-comando-inesistente rifiutato. …» sugli errori, $label): «fallito: migrate.env: il CLI la rifiuta (codice 1: ambiente non valido)», e niente delle righe catturate',
      ({ stderr }) => {
        dcAnswers(1, { stderr });
        const run = check(fixture('test'));
        expectProblems(run, ['migrate.env: il CLI la rifiuta (codice 1: ambiente non valido)']);
        for (const text of ['Comando', 'Variabili', 'DATABASE_OWNER_URL', 'Container']) {
          expect(run.stdout).not.toContain(text);
        }
      },
    );

    it.each<{ label: string; output: DcOutput }>([
      { label: 'solo le righe di Compose', output: {} },
      {
        label: 'un errore di docker',
        output: { stderr: `${DC_NOISE_ERR}\nError response from daemon: VALORE-PROVA-errore-di-docker` },
      },
      { label: 'la riga del rifiuto sull’uscita', output: { stdout: CLI_REJECTED } },
      {
        label: 'la riga del rifiuto di un altro comando',
        output: { stderr: CLI_REJECTED.replace('fon-t07b-comando-inesistente', 'admin:grant') },
      },
      { label: 'la riga del rifiuto a metà riga', output: { stderr: `Errore: ${CLI_REJECTED}` } },
    ])(
      'FON-002: il dc che finisce con 1 senza la riga del rifiuto all’inizio di una riga degli errori ($label): «fallito: migrate.env: docker compose o il CLI terminato con codice 1», e niente delle righe catturate',
      ({ output }) => {
        dcAnswers(1, output);
        const run = check(fixture('test'));
        expectProblems(run, ['migrate.env: docker compose o il CLI terminato con codice 1']);
        for (const text of ['Comando', 'Error', 'Container']) expect(run.stdout).not.toContain(text);
      },
    );

    it.each([0, 3, 64, 125, 126, 127, 130, 137, 255].map((status) => ({ status })))(
      'FON-002: il dc che finisce con $status: «fallito: migrate.env: docker compose o il CLI terminato con codice $status»',
      ({ status }) => {
        dcAnswers(status);
        expectProblems(check(fixture('prod')), [`migrate.env: docker compose o il CLI terminato con codice ${status}`]);
      },
    );

    it('FON-002: la prova del CLI si fa anche quando gli altri file hanno problemi, dopo tutti i controlli dei file', () => {
      const fx = fixture('test');
      setValue(fx, 'app.env', 'HEALTH_TOKEN', 'CAMBIA');
      cliRejects();
      const run = check(fx);
      expectProblems(run, [
        'app.env HEALTH_TOKEN: contiene CAMBIA',
        'migrate.env: il CLI la rifiuta (codice 1: ambiente non valido)',
      ]);
      expect(run.sequence.at(-1)).toBe('dc');
      expect(run.dcStdin).toEqual(['']);
    });

    it('FON-002: CLI_REJECTED dello script è la riga del rifiuto di src/cli/run.ts per fon-t07b-comando-inesistente: se il CLI ne cambia la dicitura, questa prova fallisce, e lo script non perde in silenzio la diagnosi', () => {
      const cliRun = readFileSync(fileURLToPath(new URL('src/cli/run.ts', REPO)), 'utf8');
      // io.err(`Comando ${name} rifiutato. ${error.message}`): spazi e ritorni a capo qualsiasi fuori dal testo fisso, e la
      // virgola finale facoltativa (prettier la aggiunge se la chiamata va su più righe).
      expect(cliRun).toMatch(
        /\bio\s*\.\s*err\s*\(\s*`Comando \$\{\s*name\s*\} rifiutato\. \$\{\s*error\s*\.\s*message\s*\}`\s*,?\s*\)/,
      );
      // Il nome con cui lo script chiama il CLI (le altre prove controllano che "$DC" riceva proprio DC_ARGS).
      const command = 'fon-t07b-comando-inesistente';
      expect(DC_ARGS.at(-1)).toBe(command);
      const constant = codeLines().flatMap((line) => /^CLI_REJECTED='([^']*)'$/.exec(line)?.[1] ?? []);
      expect(constant).toEqual([`Comando ${command} rifiutato.`]);
      // La riga che il dc finto delle altre prove scrive sugli errori comincia proprio così.
      expect(CLI_REJECTED.startsWith(`Comando ${command} rifiutato. `)).toBe(true);
    });
  });

  describe('uscita', () => {
    it('01§Variabili d’ambiente: i problemi nell’ordine dei file (postgres.env, caddy.env, app.env, worker.env, migrate.env, CLI); in un file prima le righe, poi i nomi', () => {
      const fx = fixture('test');
      removeLine(fx, 'postgres.env', 'APP_WORKER_PASSWORD');
      removeLine(fx, 'caddy.env', 'BASE_DOMAIN');
      setValue(fx, 'app.env', 'NODE_ENV', 'development');
      const n = appendLine(fx, 'app.env', 'RIGA NON AMMESSA');
      setValue(fx, 'worker.env', 'EMAIL_PROVIDER', 'fake');
      setValue(fx, 'worker.env', 'DATABASE_URL', dbUrl('app_worker', OTHER_HEX));
      removeLine(fx, 'migrate.env', 'ISOLATION_APP_DATABASE_URL');
      cliRejects();
      expectProblems(check(fx), [
        'postgres.env APP_WORKER_PASSWORD: manca',
        'caddy.env BASE_DOMAIN: manca',
        badLine('app.env', n),
        'app.env NODE_ENV: non è production',
        'worker.env EMAIL_PROVIDER: non è brevo',
        'migrate.env ISOLATION_APP_DATABASE_URL: manca',
        'migrate.env: il CLI la rifiuta (codice 1: ambiente non valido)',
      ]);
    });

    it('01§Variabili d’ambiente: interrotto con SIGTERM durante la prova del CLI: codice 130, nessuna riga', () => {
      // Il dc finto dorme 10 s e il segnale arriva dopo 5 s: anche sotto carico bash è già dentro la chiamata al dc. La trap
      // lo fa uscire con 130 alla fine del dc, dopo circa 10 s, lontano dai 30 s di SUITE_OPTIONS.
      writeFileSync(join(answerDir, 'dc-sleep'), '10');
      const run = check(fixture('test'), { terminateAfter: 5_000 });
      expect(run.signal).toBeNull();
      expect(run.status).toBe(130);
      expect(run.stdout).toBe('');
      expect(run.stderr).toBe('');
      expect(run.dcCalls).toEqual([DC_ARGS]);
    });
  });

  describe('nessun valore fuori dallo script', () => {
    /** Un problema in quasi ogni variabile, con valori che sembrano veri. */
    function brokenFixture(server: Server): Fixture {
      const fx = fixture(server);
      setValue(fx, 'app.env', 'DATABASE_URL', dbUrl('app_owner', PASSWORDS.APP_OWNER_PASSWORD));
      setValue(fx, 'app.env', 'DATABASE_JOBS_URL', dbUrl('app_jobs', OTHER_HEX));
      setValue(fx, 'app.env', 'BETTER_AUTH_SECRET', 'VALORE-PROVA-corto');
      setValue(fx, 'app.env', 'JOB_PAYLOAD_KEY', 'VALOREPROVA-chiave-non-base64');
      setValue(fx, 'app.env', 'STRIPE_SECRET_KEY', 'sk_live_VALORE-PROVA-vera');
      setValue(fx, 'app.env', 'STRIPE_WEBHOOK_SECRET', 'VALORE-PROVA-webhook');
      setValue(fx, 'app.env', 'EMAIL_WEBHOOK_TOKEN', key32('tokenWebhook'));
      setLine(fx, 'app.env', 'HEALTH_TOKEN', `HEALTH_TOKEN="${HEALTH_TOKEN}"`);
      setValue(fx, 'app.env', 'ADMIN_ALERT_EMAIL', 'avvisi-VALORE-PROVA');
      appendLine(fx, 'app.env', `DATABASE_OWNER_URL=${dbUrl('app_owner', PASSWORDS.APP_OWNER_PASSWORD)}`);
      setValue(fx, 'worker.env', 'DATABASE_URL', dbUrl('app_user', PASSWORDS.APP_USER_PASSWORD));
      setValue(fx, 'worker.env', 'JOB_PAYLOAD_KEY', key32('altraChiave'));
      setLine(fx, 'worker.env', 'EMAIL_API_KEY', 'EMAIL_API_KEY=VALORE-PROVA CHIAVE');
      setValue(fx, 'worker.env', 'S3_ACCESS_KEY_ID', 'VALORE-PROVA-CHIAVE-BACKUP');
      setValue(fx, 'worker.env', 'S3_SECRET_ACCESS_KEY', 'VALORE-PROVA-altro-segreto');
      setValue(fx, 'migrate.env', 'DATABASE_OWNER_URL', dbUrl('app_owner', PASSWORDS.APP_USER_PASSWORD));
      setValue(fx, 'migrate.env', 'STRIPE_SECRET_KEY', 'sk_test_VALORE-PROVA-altra');
      setValue(fx, 'migrate.env', 'S3_ENDPOINT', 'https://altro-VALORE-PROVA.example');
      appendLine(fx, 'migrate.env', `DATABASE_URL=${dbUrl('app_user', PASSWORDS.APP_USER_PASSWORD)}`);
      setValue(fx, 'postgres.env', 'APP_JOBS_PASSWORD', 'VALORE-PROVA-password-corta');
      return fx;
    }

    it.each(SERVERS.map((server) => ({ server })))(
      '00§4.2: file pieni di problemi ($server): solo righe «fallito: …», codice 1, nessun valore all’uscita, agli errori, negli argomenti o nell’ambiente dei comandi esterni',
      ({ server }) => {
        cliRejects();
        const run = check(brokenFixture(server));
        expect(run.stdout).toMatch(/^(fallito: [^\n]*\n){20,}$/);
        expect(run.stdout.endsWith(`fallito: ${run.stdout.split('\n').length - 2} problemi\n`)).toBe(true);
        expect(run.stderr).toBe('');
        expect(run.status).toBe(1);
      },
    );

    it('00§4.2: variabili d’ambiente con i nomi delle variabili interne dello script non portano valori ai comandi esterni', () => {
      const names = [
        ...new Set(
          codeLines()
            .join('\n')
            .match(/\b[a-z][a-z0-9_]*\b/g) ?? [],
        ),
      ];
      expect(names).toEqual(expect.arrayContaining(['value', 'line', 'rest', 'password', 'job']));
      const vars = Object.fromEntries(names.map((name) => [name, 'iniettata']));
      for (const fx of [fixture('test'), brokenFixture('prod')]) {
        const clean = check(fx);
        const injected = check(fx, { vars });
        expect(injected.stdout).toBe(clean.stdout);
        expect(injected.status).toBe(clean.status);
      }
    });
  });
});

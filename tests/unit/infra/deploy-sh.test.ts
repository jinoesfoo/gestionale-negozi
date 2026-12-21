import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Il rilascio sul server: infra/scripts/deploy.sh, installato come /srv/app/deploy.sh e lanciato dalle chiavi di
// rilascio con `restrict,command="/srv/app/deploy.sh"` (01 FON-T08, note del piano, «`deploy.sh`», e contratto della
// fase test; FON-006, FON-007, 00 §4.2). Qui gira con `bash` in una cartella temporanea:
// - DC_ROOT è il finto /srv/app: deploy-env, il vecchio .env (APP_TAG=bootstrap), la vecchia infra/ con il segno
//   «vecchia» e una copia del dc vero (infra/scripts/dc), così si prova anche il blocco con DC_LOCKED;
// - ENV_DIR è la cartella dei file di ambiente finti, `ambiente` (mai `env`: la sandbox non lascia leggere
//   **/env/*.env), con i cinque file nati dagli esempi veri di infra/env.example/ (valori riconoscibili
//   valore-finto-<nome>) e ghcr-token;
// - l'«immagine» è una cartella con il segno «nuova», i file compose, versions.env e gli esempi veri, che il docker
//   finto copia con la semantica di `docker cp`.
// Davanti nel PATH: un docker finto con stato, guidato dai file del caso (registra ogni chiamata con gli argomenti, se il
// blocco era occupato per un processo nuovo, DC_LOCKED, il descrittore 9, lo stato di infra/ e il .env che Compose
// leggerebbe; ogni forma vietata dal contratto va fra le violazioni), un curl finto (le risposte della salute in
// sequenza, oppure nessuna risposta finché un timeout non lo ferma), uno sleep finto (sleep 5 e sleep 30 tornano subito,
// le altre attese sono vere) e involucri che registrano gli argomenti di timeout, flock, mv, rm, rmdir e find (questi
// quattro con l'inode di .env.prec e di .env), sed e degli altri comandi comuni prima di lanciare quelli veri. Le attese
// brevi passano dalle variabili del contratto (DEPLOY_LOCK_WAIT, DEPLOY_LOCK_NOTICE, DEPLOY_STEP_TIMEOUT,
// DEPLOY_HEALTH_ATTEMPTS); l'ordine si controlla con le registrazioni e con i segni, non con le durate.
// Ogni esecuzione controlla anche le regole comuni (commonChecks): righe al client tutte con «deploy.sh: », mai
// l'uscita dei comandi né un valore dei file di ambiente o del token (né al client, né nel registro, né in un file,
// negli argomenti o nell'ambiente dei programmi), ogni docker con il blocco preso, ogni docker (diretto o attraverso dc)
// e ogni curl sotto `timeout`, ogni Compose da dc con DC_LOCKED=1 e il descrittore 9 sul blocco, nessuna forma vietata,
// mai 255, registro che finisce con «deploy.sh: fine, codice <n>».
// Niente rete, Docker, ssh o registro di immagini veri.

const REPO = new URL('../../../', import.meta.url);
const SCRIPT = fileURLToPath(new URL('infra/scripts/deploy.sh', REPO));
const REAL_DC = fileURLToPath(new URL('infra/scripts/dc', REPO));
const EXAMPLES = fileURLToPath(new URL('infra/env.example/', REPO));
const MISSING_SCRIPT = 'manca infra/scripts/deploy.sh (lo scrive la fase codice di FON-T08)';

/** Il primo dei percorsi che esiste, oppure undefined. */
const firstExisting = (...paths: string[]): string | undefined => paths.find((path) => existsSync(path));

function requiredPath(...paths: string[]): string {
  const found = firstExisting(...paths);
  if (found === undefined) throw new Error(`Nessuno di questi percorsi esiste: ${paths.join(', ')}`);
  return found;
}

const BASH = requiredPath('/usr/bin/bash', '/bin/bash');
const FLOCK = requiredPath('/usr/bin/flock', '/bin/flock');
const TRUE = requiredPath('/usr/bin/true', '/bin/true');
/** Lo stat vero, per l'involucro di mv (con il percorso intero: non passa dal suo involucro e non si registra). */
const STAT = requiredPath('/usr/bin/stat', '/bin/stat');

/** Il tempo massimo di un'esecuzione di deploy.sh: oltre, spawnSync la ferma e la prova fallisce con ETIMEDOUT. */
const SPAWN_TIMEOUT_MS = 20_000;
/**
 * Le opzioni del describe esterno, che i describe interni e le loro prove ereditano: sotto carico il limite predefinito
 * di Vitest (5 s) non basta.
 */
const SUITE_OPTIONS = { timeout: 30_000 };

// --- Valori del caso -------------------------------------------------------------------------------------------------

const SHA = '4c1d2e3f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d';
const SHA7 = SHA.slice(0, 7);
/** Il rilascio precedente, quando non è bootstrap. */
const PREV_SHA = '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432';
/** Due rilasci vecchi, le cui immagini la pulizia toglie. */
const OLD_SHA_1 = '0123456789abcdef0123456789abcdef01234567';
const OLD_SHA_2 = 'fedcba9876543210fedcba9876543210fedcba98';

const APP = 'ghcr.io/jinoesfoo/gestionale-negozi-app';
const CADDY = 'ghcr.io/jinoesfoo/gestionale-negozi-caddy';
const POSTGRES = 'ghcr.io/jinoesfoo/gestionale-negozi-postgres';
const appRef = (tag: string) => `${APP}:${tag}`;

const imageId = (pair: string) => `sha256:${pair.repeat(32)}`;
const ID_APP = imageId('a1');
const ID_OTHER = imageId('b2');
const ID_BOOTSTRAP = imageId('c3');
const ID_OLD_1 = imageId('d4');
const ID_OLD_2 = imageId('e5');
const ID_PREV = imageId('f6');
const ID_CADDY = imageId('17');
const ID_POSTGRES = imageId('28');
const ID_DANGLING = imageId('39');

type Server = 'test' | 'prod';
const DOMAIN: Record<Server, string> = { test: 'foondaco.it', prod: 'foondaco.com' };

const OLD_CADDY = '2.11.9-2';
const OLD_POSTGRES = '18.7-1';
const NEW_CADDY = '2.11.9-3';
const NEW_POSTGRES = '18.7-2';
const envText = (app: string, caddy: string, postgres: string) =>
  `APP_TAG=${app}\nCADDY_TAG=${caddy}\nPOSTGRES_TAG=${postgres}\n`;
const OLD_ENV = envText('bootstrap', OLD_CADDY, OLD_POSTGRES);
const NEW_ENV = envText(SHA, NEW_CADDY, NEW_POSTGRES);

/** Un versions.env come quello di infra/, con i commenti. */
const versionsText = (caddy: string, postgres: string) =>
  [
    '# Tag delle immagini costruite da infra/ (copia di prova di deploy-sh.test.ts).',
    `CADDY_TAG=${caddy}`,
    '# POSTGRES_TAG: versione di PostgreSQL e numero di revisione.',
    `POSTGRES_TAG=${postgres}`,
    '',
  ].join('\n');

/** Il JSON compatto di /api/health (src/server/health.ts). */
const healthBody = (version: string, db: 'ok' | 'error' = 'ok') =>
  JSON.stringify({ status: db, version, db, placeholders: false });

interface HealthAnswer {
  /** Il codice HTTP che stampa -w '%{http_code}' ('000' se la connessione non riesce). */
  code: string;
  body: string;
  /** Il codice d'uscita di curl (predefinito 0). */
  exit?: number;
}

interface WorkerState {
  /** L'id del container in esecuzione; vuoto: nessun worker in esecuzione. */
  id: string;
  startedAt: string;
  restarts: string;
}
const WORKER_ID = `f00d${'0'.repeat(56)}0001`;
const OTHER_WORKER_ID = `f00d${'0'.repeat(56)}0002`;
const WORKER_UP: WorkerState = { id: WORKER_ID, startedAt: '2026-11-30T09:15:00.123456789Z', restarts: '0' };
const NO_WORKER: WorkerState = { id: '', startedAt: '', restarts: '' };

// Le righe fisse di deploy.sh.
const LOCK_TAKEN = `deploy.sh: ${SHA7}: blocco preso`;
const SWAP_LINE = `deploy.sh: ${SHA7}: scambio di infra/ e .env`;
const finalLine = (code: number | null) => `deploy.sh: fine, codice ${code}`;
const HIDDEN = '[riga nascosta dal filtro]';

/** Il segno di ogni riga che i programmi finti scrivono come «uscita del comando»: non arriva mai al client. */
const NOISE = 'USCITA-FINTA';
/** Il segno delle righe con un segreto che il docker finto scrive: non arriva mai al client né al registro. */
const SECRET_MARK = 'SEGRETO-FINTO';
/** Il segno dei valori dei file di ambiente e del token: non compare mai fuori da ENV_DIR. */
const VALUE_MARK = /valore-finto/i;
const STDIN_TEXT = 'testo-dello-standard-input-del-client\n';
const TOKEN = 'valore-finto-token-ghcr';

/**
 * I modelli del filtro del registro: una riga che ne contiene uno vi arriva come HIDDEN. Servono a confrontare le righe
 * al client con quelle del registro (una riga al client che nomina CF_API_TOKEN, per esempio, nel registro è nascosta).
 */
const FILTER_PATTERNS = [
  /cfut_/,
  /cfat_/,
  /CF_API_TOKEN/,
  /appears invalid/,
  /sk_live_/,
  /sk_test_/,
  /rk_live_/,
  /rk_test_/,
  /whsec_/,
  /xkeysib-/,
  /ghp_/,
  /github_pat_/,
  /postgres(ql)?:\/\/[^\s:@/]+:[^\s@/]*@/,
];
const filtered = (line: string) => (FILTER_PATTERNS.some((pattern) => pattern.test(line)) ? HIDDEN : line);

/** Una riga per ogni modello del filtro, ognuna con il suo segno numerato. */
const SECRET_LINES = [
  'Error: cfut_SEGRETO-FINTO-01 non valido',
  'riga con cfat_SEGRETO-FINTO-02',
  'CF_API_TOKEN=SEGRETO-FINTO-03',
  'the API token SEGRETO-FINTO-04 appears invalid',
  'chiave sk_live_SEGRETO-FINTO-05',
  'chiave sk_test_SEGRETO-FINTO-06',
  'chiave rk_live_SEGRETO-FINTO-07',
  'chiave rk_test_SEGRETO-FINTO-08',
  'segreto whsec_SEGRETO-FINTO-09',
  'chiave Brevo xkeysib-SEGRETO-FINTO-10',
  'token ghp_SEGRETO-FINTO-11',
  'token github_pat_SEGRETO-FINTO-12',
  'DATABASE_URL=postgres://app_user:SEGRETO-FINTO-13@postgres:5432/app',
  'connessione a postgresql://app_owner:SEGRETO-FINTO-14@postgres:5432/app non riuscita',
];

// --- File di ambiente finti ------------------------------------------------------------------------------------------

type EnvFile = 'app.env' | 'worker.env' | 'migrate.env' | 'postgres.env' | 'caddy.env';
const ENV_FILES: EnvFile[] = ['app.env', 'worker.env', 'migrate.env', 'postgres.env', 'caddy.env'];
const EXAMPLE_TEXT = Object.fromEntries(
  ENV_FILES.map((file) => [file, readFileSync(join(EXAMPLES, file), 'utf8')]),
) as Record<EnvFile, string>;
const NAME_LINE_RE = /^([A-Z][A-Z0-9_]*)=/;
const VALUE_LINE_RE = /^[A-Z][A-Z0-9_]*=[A-Za-z0-9._~:/?@+=,-]+$/;
const OPTIONAL_MARK = '"" # facoltativa';
const NEVER_REQUIRED = new Set(['APP_VERSION', 'STRIPE_LIVE_SECRET_KEY', 'ROLES_ALLOW_CREATEDB']);
const fakeValue = (name: string) => `valore-finto-${name.toLowerCase().replaceAll('_', '-')}`;

/** I nomi obbligatori di un esempio: le righe NOME= senza «# facoltativa», tranne i tre mai chiesti. */
function requiredNames(example: string): string[] {
  return example.split('\n').flatMap((line) => {
    const name = NAME_LINE_RE.exec(line)?.[1];
    return name === undefined || line.includes('# facoltativa') || NEVER_REQUIRED.has(name) ? [] : [name];
  });
}

interface EnvFixture {
  /** Le righe dei cinque file, senza ritorni a capo. */
  lines: Record<EnvFile, string[]>;
  /** Il testo da scrivere al posto delle righe unite da \n (per esempio l'ultima riga senza a capo). */
  raw: Partial<Record<EnvFile, string>>;
  /** I file da non scrivere. */
  missing: EnvFile[];
}

/** I cinque file validi: le righe degli esempi, con valore-finto-<nome> al posto di ogni valore obbligatorio. */
function envFixture(): EnvFixture {
  const lines = {} as Record<EnvFile, string[]>;
  for (const file of ENV_FILES) {
    lines[file] = EXAMPLE_TEXT[file]
      .replace(/\n$/, '')
      .split('\n')
      .map((line) => {
        const name = NAME_LINE_RE.exec(line)?.[1];
        return name === undefined || line.includes('# facoltativa') ? line : `${name}=${fakeValue(name)}`;
      });
  }
  return { lines, raw: {}, missing: [] };
}

function lineIndex(fx: EnvFixture, file: EnvFile, name: string): number {
  const index = fx.lines[file].findIndex((line) => line.startsWith(`${name}=`));
  if (index < 0) throw new Error(`${file}: nessuna riga ${name}=`);
  return index;
}

/** Il numero (da 1) della riga di `name` in `file`. */
const lineNumber = (fx: EnvFixture, file: EnvFile, name: string) => lineIndex(fx, file, name) + 1;

function setLine(fx: EnvFixture, file: EnvFile, name: string, line: string): void {
  fx.lines[file][lineIndex(fx, file, name)] = line;
}

function removeLine(fx: EnvFixture, file: EnvFile, name: string): void {
  fx.lines[file].splice(lineIndex(fx, file, name), 1);
}

// --- Cartelle e stato dei programmi finti ----------------------------------------------------------------------------

let base = '';
/** Il finto /srv/app: DC_ROOT. */
let serverDir = '';
/** La cartella dei file di ambiente: ENV_DIR. */
let envDir = '';
/** La cartella /opt/infra dell'immagine dell'app. */
let imageDir = '';
let binDir = '';
/** Lo stato dei programmi finti: le risposte del caso e le registrazioni. */
let stateDir = '';
let workDir = '';
let tmpDir = '';
let homeDir = '';
/** Il file con STDIN_TEXT, lo standard input di deploy.sh. */
let stdinFile = '';
/** Il server del caso, letto dai confronti (file compose, dominio). */
let server: Server = 'test';
/** I processi lanciati con spawn, da fermare con il loro gruppo dopo ogni prova. */
let processes: ChildProcess[] = [];

const state = (name: string) => join(stateDir, name);
const lockPath = () => join(serverDir, 'dc.lock');
/** Una parola per sh, tra apici singoli. */
const sh = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

// Separatori delle registrazioni: programma GS stato GS argomenti RS, con ogni campo dello stato separato da US e ogni
// argomento chiuso da US.
const US = '\x1f';
const GS = '\x1d';
const RS = '\x1e';

function writeExecutable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

const readOptional = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '');

/** Le righe di un testo, senza l'ultima vuota dopo il ritorno a capo finale. */
const splitLines = (text: string): string[] => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));

// --- Programmi finti -------------------------------------------------------------------------------------------------

/** Le righe di uno script sh che registrano la chiamata: un solo printf, perché due programmi in una pipe non si mescolino. */
const recordLinesSh = (name: string) => [
  `rec=${sh(`${name}${GS}${GS}`)}`,
  `for a in "$@"; do rec="$rec$a${US}"; done`,
  `printf '%s${RS}' "$rec" >> ${sh(state('chiamate'))}`,
];

/** Lo sleep finto: sleep 5 (fra due tentativi della salute) e sleep 30 (il worker) tornano subito; le altre attese sono vere. */
function fakeSleepScript(): string {
  return [
    '#!/bin/sh',
    ...recordLinesSh('sleep'),
    'case "$*" in',
    '  5 | 5s) exit 0 ;;',
    `  30 | 30s) : > ${sh(state('dopo-sleep-30'))}; exit 0 ;;`,
    'esac',
    'exec /bin/sleep "$@"',
    '',
  ].join('\n');
}

/** Un involucro: registra gli argomenti e lancia il comando vero; env e printenv sono anche violazioni. */
function wrapperScript(name: string, real: string, forbidden: boolean): string {
  return [
    '#!/bin/sh',
    ...recordLinesSh(name),
    ...(forbidden ? [`printf '%s\\n' ${sh(`${name} usato come comando`)} >> ${sh(state('violazioni'))}`] : []),
    `exec ${sh(real)} "$@"`,
    '',
  ].join('\n');
}

/**
 * L'involucro di mv, rm, rmdir e find: registra anche, al momento della chiamata, l'inode di $DC_ROOT/.env.prec e di
 * $DC_ROOT/.env («no» se non c'è), nei campi env.prec= ed env= dello stato. Serve all'ordine: .env.prec nasce come
 * collegamento al .env di prima (stesso inode) prima di mv -T infra infra.prec, e alla riuscita si toglie prima di
 * infra.prec.
 */
function stateWrapperScript(name: string, real: string): string {
  const inode = (path: string) => `"$(ino ${sh(path)})"`;
  return [
    '#!/bin/sh',
    `ino() { if [ -e "$1" ]; then ${sh(STAT)} -c %i "$1"; else printf no; fi; }`,
    `rec=${sh(`${name}${GS}env.prec=`)}${inode(join(serverDir, '.env.prec'))}${sh(`${US}env=`)}${inode(join(serverDir, '.env'))}${sh(GS)}`,
    `for a in "$@"; do rec="$rec$a${US}"; done`,
    `printf '%s${RS}' "$rec" >> ${sh(state('chiamate'))}`,
    `exec ${sh(real)} "$@"`,
    '',
  ].join('\n');
}
/** I comandi con l'involucro che registra anche .env.prec e .env. */
const STATE_WRAPPED = new Set(['mv', 'rm', 'rmdir', 'find']);

/** I comandi veri dietro a un involucro che registra gli argomenti (quelli che non ci sono si saltano). */
const WRAPPED = [
  'timeout',
  'flock',
  'mktemp',
  'mv',
  'sed',
  'grep',
  'cat',
  'cp',
  'rm',
  'rmdir',
  'unlink',
  'mkdir',
  'chmod',
  'ln',
  'touch',
  'date',
  'ls',
  'sort',
  'head',
  'tail',
  'tr',
  'cut',
  'awk',
  'wc',
  'find',
  'xargs',
  'stat',
  'readlink',
  'realpath',
  'basename',
  'dirname',
  'tee',
  'install',
  'id',
  'seq',
  'uniq',
  'sha256sum',
];
/** Comandi vietati dal contratto: l'involucro li registra come violazioni. */
const FORBIDDEN_COMMANDS = ['env', 'printenv'];

/**
 * Il curl finto: registra la chiamata e il suo ambiente; con -o scrive il corpo nel file (con -o - sull'uscita),
 * altrimenti sull'uscita; con -w stampa il modello con %{http_code}; con -f e un codice da 400 in su esce con 22 senza il
 * corpo (con --fail-with-body lo scrive). Come curl, le opzioni corte si uniscono (-fsS, -sSo <file>) e una lettera che
 * vuole un argomento prende il resto della parola (-o<file>, -w%{http_code}) oppure la parola seguente. Le risposte sono
 * salute-<n>.{codice,corpo,uscita}, nell'ordine delle chiamate; oltre l'ultima si ripete l'ultima. Con blocca-curl non
 * risponde: diventa un /bin/sleep 60 (exec, così il segnale di timeout lo ferma), più lungo del tempo massimo di
 * un'esecuzione.
 */
function fakeCurlScript(): string {
  return `#!/bin/bash
PATH=/usr/bin:/bin
S=${sh(stateDir)}
US=$'\\037'
GS=$'\\035'
RS=$'\\036'
args=''
for a in "$@"; do args+="$a$US"; done
printf '%s' "curl$GS$GS$args$RS" >>"$S/chiamate"
export -p >"$S/ambienti/curl.$$.$RANDOM"
if [ -e "$S/blocca-curl" ]; then exec /bin/sleep 60; fi
out=''
fmt=''
fail=no
failbody=no
while [ "$#" -gt 0 ]; do
  a="$1"
  shift
  case "$a" in
    --output) out="\${1-}" ;;
    --write-out) fmt="\${1-}" ;;
    --max-time | --connect-timeout | --resolve | --header | --retry | --retry-delay | --retry-max-time | --request | --cacert | --url | --user-agent | --proto | --proto-redir | --noproxy | --dump-header | --stderr | --config | --data | --user) ;;
    --fail) fail=si; continue ;;
    --fail-with-body) fail=si; failbody=si; continue ;;
    --*) continue ;;
    -?*)
      rest="\${a#-}"
      while [ -n "$rest" ]; do
        c="\${rest:0:1}"
        rest="\${rest:1}"
        case "$c" in
          f) fail=si ;;
          o | w | m | H | X | d | e | u | A | b | c | x | r | T | y | Y | z | C | D | E | F | K | P | U | Q | t)
            if [ -n "$rest" ]; then
              val="$rest"
              rest=''
            else
              val="\${1-}"
              if [ "$#" -gt 0 ]; then shift; fi
            fi
            case "$c" in
              o) out="$val" ;;
              w) fmt="$val" ;;
            esac
            ;;
        esac
      done
      continue
      ;;
    *) continue ;;
  esac
  if [ "$#" -gt 0 ]; then shift; fi
done
body_out() { if [ -n "$out" ] && [ "$out" != - ]; then printf '%s' "$body" >"$out"; else printf '%s' "$body"; fi; }
n=0
if [ -f "$S/curl-n" ]; then read -r n <"$S/curl-n"; fi
n=$((n + 1))
printf '%s\\n' "$n" >"$S/curl-n"
read -r last <"$S/salute-quante"
i="$n"
if [ "$i" -gt "$last" ]; then i="$last"; fi
read -r code <"$S/salute-$i.codice"
read -r status <"$S/salute-$i.uscita"
body=''
IFS= read -r -d '' body <"$S/salute-$i.corpo"
fmt="\${fmt//'%{http_code}'/$code}"
fmt="\${fmt//'%{response_code}'/$code}"
if [ "$status" != 0 ]; then
  printf 'curl: (%s) errore finto di connessione ${NOISE}\\n' "$status" >&2
  if [ -n "$fmt" ]; then printf '%b' "$fmt"; fi
  exit "$status"
fi
if [ "$fail" = si ] && [ "$code" -ge 400 ]; then
  if [ "$failbody" = si ]; then body_out; fi
  printf 'curl: (22) The requested URL returned error: %s ${NOISE}\\n' "$code" >&2
  if [ -n "$fmt" ]; then printf '%b' "$fmt"; fi
  exit 22
fi
body_out
if [ -n "$fmt" ]; then printf '%b' "$fmt"; fi
exit 0
`;
}

/**
 * Il docker finto. Registra ogni chiamata in `chiamate` con, nell'ordine: il blocco $DC_ROOT/dc.lock per un processo
 * nuovo (occupato, libero, assente), DC_LOCKED, il file del descrittore 9 e se `flock -n 9` riesce, il segno
 * `rilasciato` del «backup», lo stato delle cartelle (segno di infra/, infra.nuova e infra.prec, .env.nuovo, .env.prec,
 * cartelle annidate), il .env che Compose leggerebbe (--env-file) e il segno della infra/ dei file compose (-f).
 * docker login legge lo standard input e lo salva in stdin-login (fuori dalle registrazioni). Risponde con i file del
 * caso: registro (riferimento id), immagini-locali (repository tag id), codice-<tipo>, blocca-<tipo> (non risponde),
 * cancello-<tipo> (aspetta il file via), worker-*-prima/dopo (prima e dopo lo sleep 30), segreti (stampa le righe di
 * SECRET_LINES), rm-fallisce. Le forme vietate dal contratto vanno in violazioni.
 */
function fakeDockerScript(): string {
  const secrets = SECRET_LINES.map(sh).join(' ');
  return `#!/bin/bash
PATH=/usr/bin:/bin
S=${sh(stateDir)}
R=${sh(serverDir)}
IMG=${sh(imageDir)}
US=$'\\037'
GS=$'\\035'
RS=$'\\036'

violation() { printf '%s\\n' "$*" >>"$S/violazioni"; }
code_of() {
  CODE="$2"
  if [ -f "$S/codice-$1" ]; then read -r CODE <"$S/codice-$1"; fi
}
gate() {
  local i=0
  if [ -e "$S/cancello-$1" ]; then
    while [ ! -e "$S/via" ] && [ "$i" -lt 600 ]; do
      /bin/sleep 0.05
      i=$((i + 1))
    done
  fi
}
hang() { if [ -e "$S/blocca-$1" ]; then exec /bin/sleep 30; fi; }
noise() {
  printf '%s\\n' "${NOISE} $1 stdout"
  printf '%s\\n' "${NOISE} $1 stderr" >&2
  if [ -e "$S/segreti" ]; then
    printf 'x\\n' >>"$S/segreti-stampati"
    printf '%s\\n' ${secrets}
    printf '%s\\n' ${secrets} >&2
  fi
}
mark() {
  local m=''
  if [ ! -d "$1" ]; then printf 'assente'; return; fi
  if [ ! -f "$1/segno-di-prova" ]; then printf 'senza-segno'; return; fi
  IFS= read -r m <"$1/segno-di-prova"
  printf '%s' "$m"
}
yes_no() { if [ -e "$1" ]; then printf 'si'; else printf 'no'; fi; }

# Lo stato al momento della chiamata.
busy=assente
if [ -e "$R/dc.lock" ]; then
  if flock -n "$R/dc.lock" true; then busy=libero; else busy=occupato; fi
fi
fd9='<chiuso>'
fd9held='-'
if [ -e "/proc/$$/fd/9" ]; then
  fd9=$(readlink "/proc/$$/fd/9")
  if flock -n 9; then fd9held=si; else fd9held=no; fi
fi
released=no
if [ -e "$S/rilasciato" ]; then released=si; fi
nested=no
for p in infra/infra infra/infra.nuova infra/infra.prec infra.nuova/infra infra.nuova/infra.nuova infra.prec/infra infra.prec/infra.prec; do
  if [ -e "$R/$p" ]; then nested=si; fi
done
state="infra=$(mark "$R/infra") nuova=$(mark "$R/infra.nuova") prec=$(mark "$R/infra.prec") env.nuovo=$(yes_no "$R/.env.nuovo") env.prec=$(yes_no "$R/.env.prec") annidate=$nested"

# docker compose: le opzioni globali di dc si separano dal comando.
compose=no
envfile="$R/.env"
cdir=''
sub=("$@")
if [ "$1" = compose ]; then
  compose=si
  sub=("\${@:2}")
  while [ "\${#sub[@]}" -ge 2 ]; do
    case "\${sub[0]}" in
      -p | --project-name | --project-directory) ;;
      --env-file) envfile="\${sub[1]}" ;;
      -f | --file) if [ -z "$cdir" ]; then cdir="\${sub[1]%/*}"; fi ;;
      *) break ;;
    esac
    sub=("\${sub[@]:2}")
  done
fi
envtext='<assente>'
if [ -f "$envfile" ]; then
  envtext=''
  IFS= read -r -d '' envtext <"$envfile"
fi
infra_c='-'
if [ "$compose" = si ]; then infra_c=$(mark "$cdir"); fi
args=''
for a in "$@"; do args+="$a$US"; done
record() {
  printf '%s' "docker$GS$busy$US\${DC_LOCKED-<non impostata>}$US$fd9$US$fd9held$US$released$US$state$US$envtext$US$infra_c$GS$args$RS" >>"$S/chiamate"
}
export -p >"$S/ambienti/docker.$$.$RANDOM"

if [ "$1" = login ]; then
  input=''
  IFS= read -r -d '' input
  printf '%s' "$input" >"$S/stdin-login"
  record
  gate login
  hang login
  code_of login 0
  if [ "$CODE" = 0 ]; then
    printf 'Login Succeeded ${NOISE}\\n'
  else
    printf 'Error response from daemon: accesso negato ${NOISE}\\n' >&2
  fi
  exit "$CODE"
fi
record

# --- Controlli delle forme vietate
force() {
  local a
  for a in "$@"; do
    case "$a" in
      --force | --force=*) return 0 ;;
      --*) ;;
      -*f*) return 0 ;;
    esac
  done
  return 1
}
fields() {
  local rest="$1" block f
  local re_block='[{][{]([^}]*)[}][}]'
  local re_field='[.][A-Za-z_][A-Za-z0-9_]*([.][A-Za-z_][A-Za-z0-9_]*)*'
  local re_all='(^|[^A-Za-z0-9_])[.]([^A-Za-z_]|$)'
  while [[ $rest =~ $re_block ]]; do
    block="\${BASH_REMATCH[1]}"
    rest="\${rest#*"\${BASH_REMATCH[0]}"}"
    if [[ $block =~ $re_all ]]; then violation "$3 con un modello che stampa tutto l'oggetto: $1"; fi
    while [[ $block =~ $re_field ]]; do
      f="\${BASH_REMATCH[0]}"
      case " $2 " in
        *" $f "*) ;;
        *) violation "$3 con il campo $f" ;;
      esac
      block="\${block#*"$f"}"
    done
  done
}
parse_fmt() {
  FMT=''
  HAVE_FMT=no
  POS=()
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -f | --format) FMT="\${2-}"; HAVE_FMT=si; shift; if [ "$#" -gt 0 ]; then shift; fi ;;
      --format=*) FMT="\${1#--format=}"; HAVE_FMT=si; shift ;;
      -f=*) FMT="\${1#-f=}"; HAVE_FMT=si; shift ;;
      -f?*) FMT="\${1#-f}"; HAVE_FMT=si; shift ;;
      --type) shift; if [ "$#" -gt 0 ]; then shift; fi ;;
      -*) shift ;;
      *) POS+=("$1"); shift ;;
    esac
  done
}
render() {
  local out="$1"
  out="\${out//'{{.Id}}'/$V_ID}"
  out="\${out//'{{ .Id }}'/$V_ID}"
  out="\${out//'{{.RepoDigests}}'/[$V_DIGEST]}"
  out="\${out//'{{ .RepoDigests }}'/[$V_DIGEST]}"
  out="\${out//'{{.State.StartedAt}}'/$V_STARTED}"
  out="\${out//'{{ .State.StartedAt }}'/$V_STARTED}"
  out="\${out//'{{.RestartCount}}'/$V_RESTARTS}"
  out="\${out//'{{ .RestartCount }}'/$V_RESTARTS}"
  if [[ $out == *'{{'* ]]; then
    printf 'docker finto: modello non supportato: %s ${NOISE}\\n' "$1" >&2
    exit 1
  fi
  printf '%s\\n' "$out"
}
local_id() {
  local r t i
  LID=''
  while read -r r t i; do
    if [ "$r:$t" = "$1" ]; then LID="$i"; fi
  done <"$S/immagini-locali"
}
worker_state() {
  local phase=prima
  if [ -e "$S/dopo-sleep-30" ]; then phase=dopo; fi
  WID=''
  V_STARTED=''
  V_RESTARTS=''
  IFS= read -r WID <"$S/worker-id-$phase"
  IFS= read -r V_STARTED <"$S/worker-avvio-$phase"
  IFS= read -r V_RESTARTS <"$S/worker-riavvii-$phase"
}

# --- Comandi
pull_cmd() {
  local ref="\${!#}" r i found=''
  gate pull
  hang pull
  noise pull
  code_of pull 0
  if [ "$CODE" != 0 ]; then
    printf 'Error response from daemon: errore finto di pull ${NOISE}\\n' >&2
    exit "$CODE"
  fi
  while read -r r i; do
    if [ "$r" = "$ref" ]; then found="$i"; fi
  done <"$S/registro"
  if [ -z "$found" ]; then
    printf 'Error response from daemon: manifest unknown: %s ${NOISE}\\n' "$ref" >&2
    exit 1
  fi
  local_id "$ref"
  if [ -z "$LID" ]; then printf '%s %s %s\\n' "\${ref%:*}" "\${ref##*:}" "$found" >>"$S/immagini-locali"; fi
  printf 'Status: Downloaded newer image for %s ${NOISE}\\n' "$ref"
  exit 0
}
image_inspect() {
  local ref
  parse_fmt "$@"
  if [ "$HAVE_FMT" != si ]; then
    violation "docker image inspect senza -f o --format: $*"
    exit 1
  fi
  fields "$FMT" '.Id .RepoDigests' 'docker image inspect'
  if [ "\${#POS[@]}" -eq 0 ]; then
    printf '"docker image inspect" requires at least 1 argument. ${NOISE}\\n' >&2
    exit 1
  fi
  for ref in "\${POS[@]}"; do
    local_id "$ref"
    if [ -z "$LID" ]; then
      printf 'Error response from daemon: No such image: %s ${NOISE}\\n' "$ref" >&2
      exit 1
    fi
    V_ID="$LID"
    V_DIGEST="\${ref%:*}@sha256:\${LID#sha256:}"
    render "$FMT"
  done
  exit 0
}
container_inspect() {
  local id
  parse_fmt "$@"
  if [ "$HAVE_FMT" != si ]; then
    violation "docker inspect senza -f o --format: $*"
    exit 1
  fi
  fields "$FMT" '.State.StartedAt .RestartCount .Id .RepoDigests' 'docker inspect'
  worker_state
  if [ "\${#POS[@]}" -eq 0 ]; then
    printf '"docker inspect" requires at least 1 argument. ${NOISE}\\n' >&2
    exit 1
  fi
  for id in "\${POS[@]}"; do
    if [ -z "$WID" ] || [ "$id" != "$WID" ]; then
      printf 'Error: No such object: %s ${NOISE}\\n' "$id" >&2
      exit 1
    fi
    V_ID="$WID"
    V_DIGEST='-'
    render "$FMT"
  done
  exit 0
}
create_cmd() {
  local ref="\${!#}" n=0 id
  gate create
  hang create
  code_of create 0
  if [ "$CODE" != 0 ]; then
    printf 'Error response from daemon: errore finto di create ${NOISE}\\n' >&2
    exit "$CODE"
  fi
  local_id "$ref"
  if [ -z "$LID" ]; then
    printf 'Unable to find image %s locally ${NOISE}\\n' "$ref" >&2
    exit 1
  fi
  if [ -f "$S/contenitori-n" ]; then read -r n <"$S/contenitori-n"; fi
  n=$((n + 1))
  printf '%s\\n' "$n" >"$S/contenitori-n"
  printf -v id 'c0de%060x' "$n"
  printf '%s\\n' "$ref" >"$S/contenitori/$id"
  printf '%s\\n' "$id"
  exit 0
}
cp_cmd() {
  local a src='' dest='' cid path into
  for a in "$@"; do
    case "$a" in
      -*) ;;
      *) if [ -z "$src" ]; then src="$a"; else dest="$a"; fi ;;
    esac
  done
  gate cp
  hang cp
  printf '${NOISE} cp stderr\\n' >&2
  code_of cp 0
  if [ "$CODE" != 0 ]; then
    printf 'Error response from daemon: errore finto di cp ${NOISE}\\n' >&2
    exit "$CODE"
  fi
  cid="\${src%%:*}"
  path="\${src#*:}"
  if [ ! -f "$S/contenitori/$cid" ]; then
    printf 'Error response from daemon: No such container: %s ${NOISE}\\n' "$cid" >&2
    exit 1
  fi
  case "$path" in
    /opt/infra/.) into=si ;;
    /opt/infra | /opt/infra/) into=no ;;
    *)
      printf 'Error response from daemon: Could not find the file %s in container %s ${NOISE}\\n' "$path" "$cid" >&2
      exit 1
      ;;
  esac
  if [ -e "$dest" ] && [ ! -d "$dest" ]; then
    printf 'Error: cannot copy a directory to a file ${NOISE}\\n' >&2
    exit 1
  fi
  if [ ! -e "$dest" ]; then
    if [ ! -d "\${dest%/*}" ]; then
      printf 'Error: no such directory ${NOISE}\\n' >&2
      exit 1
    fi
    mkdir -- "$dest" && cp -R -- "$IMG/." "$dest/"
  elif [ "$into" = si ]; then
    cp -R -- "$IMG/." "$dest/"
  else
    mkdir -- "$dest/infra" && cp -R -- "$IMG/." "$dest/infra/"
  fi
  exit "$?"
}
container_rm() {
  local a rc=0
  if force "$@"; then violation "docker rm con -f o --force: $*"; fi
  for a in "$@"; do
    case "$a" in -*) continue ;; esac
    if [ -f "$S/contenitori/$a" ]; then
      rm -f -- "$S/contenitori/$a"
      printf '%s\\n' "$a"
    else
      printf 'Error response from daemon: No such container: %s ${NOISE}\\n' "$a" >&2
      rc=1
    fi
  done
  exit "$rc"
}
image_ls() {
  local fmt='' repo='' r t i f p out
  local -a filters=()
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --format) fmt="\${2-}"; shift; if [ "$#" -gt 0 ]; then shift; fi ;;
      --format=*) fmt="\${1#--format=}"; shift ;;
      -f | --filter) filters+=("\${2-}"); shift; if [ "$#" -gt 0 ]; then shift; fi ;;
      --filter=*) filters+=("\${1#--filter=}"); shift ;;
      -*) shift ;;
      *) repo="$1"; shift ;;
    esac
  done
  if [ -z "$fmt" ]; then printf 'REPOSITORY TAG IMAGE-ID CREATED SIZE\\n'; fi
  while read -r r t i; do
    if [ -n "$repo" ]; then
      case "$repo" in
        *:*) if [ "$r:$t" != "$repo" ]; then continue; fi ;;
        *) if [ "$r" != "$repo" ]; then continue; fi ;;
      esac
    fi
    for f in "\${filters[@]}"; do
      case "$f" in
        reference=*:*) p="\${f#reference=}"; if [[ "$r:$t" != $p ]]; then continue 2; fi ;;
        reference=*) p="\${f#reference=}"; if [[ "$r" != $p ]]; then continue 2; fi ;;
        dangling=true) if [ "$t" != '<none>' ]; then continue 2; fi ;;
        dangling=false) if [ "$t" = '<none>' ]; then continue 2; fi ;;
      esac
    done
    if [ -z "$fmt" ]; then
      printf '%s %s %s 2-days-ago 300MB\\n' "$r" "$t" "\${i:7:12}"
      continue
    fi
    out="$fmt"
    out="\${out//'{{.Repository}}'/$r}"
    out="\${out//'{{ .Repository }}'/$r}"
    out="\${out//'{{.Tag}}'/$t}"
    out="\${out//'{{ .Tag }}'/$t}"
    out="\${out//'{{.ID}}'/\${i:7:12}}"
    out="\${out//'{{ .ID }}'/\${i:7:12}}"
    if [[ $out == *'{{'* ]]; then
      printf 'docker finto: modello di image ls non supportato ${NOISE}\\n' >&2
      exit 1
    fi
    printf '%s\\n' "$out"
  done <"$S/immagini-locali"
  exit 0
}
image_rm() {
  local a rc=0 r t i found
  if force "$@"; then violation "docker image rm con -f o --force: $*"; fi
  for a in "$@"; do
    case "$a" in -*) continue ;; esac
    if [ -f "$S/rm-fallisce" ] && grep -qxF -- "$a" "$S/rm-fallisce"; then
      printf 'Error response from daemon: conflitto finto per %s ${NOISE}\\n' "$a" >&2
      rc=1
      continue
    fi
    found=no
    : >"$S/immagini-locali.nuovo"
    while read -r r t i; do
      if [ "$r:$t" = "$a" ]; then found=si; else printf '%s %s %s\\n' "$r" "$t" "$i" >>"$S/immagini-locali.nuovo"; fi
    done <"$S/immagini-locali"
    mv -f -- "$S/immagini-locali.nuovo" "$S/immagini-locali"
    if [ "$found" = si ]; then
      printf 'Untagged: %s ${NOISE}\\n' "$a"
    else
      printf 'Error response from daemon: No such image: %s ${NOISE}\\n' "$a" >&2
      rc=1
    fi
  done
  exit "$rc"
}

if [ "$compose" = si ]; then
  case "\${sub[*]}" in
    pull) kind=compose-pull ;;
    'run --rm -T migrate') kind=compose-migrate ;;
    # Sempre con --remove-orphans, nel rilascio e nel ripristino; un up -d senza va fra i comandi fuori dal contratto
    # (correzione della fase test, 30/11/2026).
    'up -d --remove-orphans')
      n=0
      if [ -f "$S/up-n" ]; then read -r n <"$S/up-n"; fi
      n=$((n + 1))
      printf '%s\\n' "$n" >"$S/up-n"
      kind="compose-up-$n"
      ;;
    'ps --status running -q worker')
      worker_state
      if [ -n "$WID" ]; then printf '%s\\n' "$WID"; fi
      exit 0
      ;;
    *)
      case "\${sub[0]-}" in
        config)
          if [[ " \${sub[*]} " != *' --no-env-resolution '* ]]; then
            violation "compose config senza --no-env-resolution: \${sub[*]}"
          fi
          exit 0
          ;;
        logs)
          violation "compose logs: \${sub[*]}"
          exit 0
          ;;
      esac
      printf 'docker finto: compose %s fuori dal contratto ${NOISE}\\n' "\${sub[*]}" >&2
      exit 0
      ;;
  esac
  gate "$kind"
  hang "$kind"
  noise "\${kind%-[0-9]*}"
  code_of "$kind" 0
  exit "$CODE"
fi

case "$1" in
  pull) pull_cmd "\${@:2}" ;;
  create) create_cmd "\${@:2}" ;;
  cp) cp_cmd "\${@:2}" ;;
  rm) container_rm "\${@:2}" ;;
  inspect) container_inspect "\${@:2}" ;;
  rmi) image_rm "\${@:2}" ;;
  images) image_ls "\${@:2}" ;;
  container)
    case "$2" in
      inspect) container_inspect "\${@:3}" ;;
      rm | remove) container_rm "\${@:3}" ;;
      prune) violation "docker container prune: $*"; exit 0 ;;
    esac
    ;;
  image)
    case "$2" in
      inspect) image_inspect "\${@:3}" ;;
      ls | list) image_ls "\${@:3}" ;;
      rm | remove) image_rm "\${@:3}" ;;
      prune) violation "docker image prune: $*"; exit 0 ;;
    esac
    ;;
  system | volume | network | builder | buildx)
    if [ "$2" = prune ]; then violation "docker $1 prune: $*"; exit 0; fi
    ;;
esac
printf 'docker finto: comando fuori dal contratto ${NOISE}\\n' >&2
exit 0
`;
}

function writeFakes(): void {
  writeExecutable(join(binDir, 'docker'), fakeDockerScript());
  writeExecutable(join(binDir, 'curl'), fakeCurlScript());
  writeExecutable(join(binDir, 'sleep'), fakeSleepScript());
  for (const name of WRAPPED) {
    const real = firstExisting(`/usr/bin/${name}`, `/bin/${name}`);
    if (real === undefined) continue;
    writeExecutable(
      join(binDir, name),
      STATE_WRAPPED.has(name) ? stateWrapperScript(name, real) : wrapperScript(name, real, false),
    );
  }
  for (const name of FORBIDDEN_COMMANDS) {
    const real = firstExisting(`/usr/bin/${name}`, `/bin/${name}`);
    if (real !== undefined) writeExecutable(join(binDir, name), wrapperScript(name, real, true));
  }
}

// --- Il caso: server, immagine, risposte dei programmi finti ---------------------------------------------------------

/** Una cartella infra/ con il segno, i tre file compose, versions.env e gli esempi veri. */
function writeInfra(dir: string, mark: string, caddy: string, postgres: string): void {
  mkdirSync(join(dir, 'env.example'), { recursive: true });
  writeFileSync(join(dir, 'segno-di-prova'), `${mark}\n`);
  for (const file of ['compose.yml', 'compose.test.yml', 'compose.prod.yml']) {
    writeFileSync(join(dir, file), `# ${file} finto della infra «${mark}»\nservices: {}\n`);
  }
  writeFileSync(join(dir, 'versions.env'), versionsText(caddy, postgres));
  for (const file of ENV_FILES) writeFileSync(join(dir, 'env.example', file), EXAMPLE_TEXT[file]);
}

function writeEnvFiles(fx: EnvFixture): void {
  for (const file of ENV_FILES) {
    const path = join(envDir, file);
    rmSync(path, { force: true });
    if (fx.missing.includes(file)) continue;
    writeFileSync(path, fx.raw[file] ?? `${fx.lines[file].join('\n')}\n`);
    chmodSync(path, 0o600);
  }
  writeFileSync(join(envDir, 'ghcr-token'), `${TOKEN}\n`);
  chmodSync(join(envDir, 'ghcr-token'), 0o600);
}

function setRegistry(entries: Record<string, string>): void {
  writeFileSync(
    state('registro'),
    Object.entries(entries)
      .map(([ref, id]) => `${ref} ${id}\n`)
      .join(''),
  );
}

function setLocalImages(list: Array<[repository: string, tag: string, id: string]>): void {
  writeFileSync(state('immagini-locali'), list.map(([repository, tag, id]) => `${repository} ${tag} ${id}\n`).join(''));
}

/** Le immagini locali, come repository:tag. */
const readLocalImages = () =>
  splitLines(readFileSync(state('immagini-locali'), 'utf8')).map((line) => {
    const [repository = '', tag = ''] = line.split(' ');
    return `${repository}:${tag}`;
  });

function setHealth(answers: HealthAnswer[]): void {
  answers.forEach((answer, index) => {
    writeFileSync(state(`salute-${index + 1}.codice`), `${answer.code}\n`);
    writeFileSync(state(`salute-${index + 1}.corpo`), answer.body);
    writeFileSync(state(`salute-${index + 1}.uscita`), `${answer.exit ?? 0}\n`);
  });
  writeFileSync(state('salute-quante'), `${answers.length}\n`);
}

/** Il worker prima e dopo lo sleep 30. */
function setWorker(before: WorkerState, after: WorkerState): void {
  for (const [phase, worker] of [
    ['prima', before],
    ['dopo', after],
  ] as const) {
    const line = (value: string) => (value === '' ? '' : `${value}\n`);
    writeFileSync(state(`worker-id-${phase}`), line(worker.id));
    writeFileSync(state(`worker-avvio-${phase}`), line(worker.startedAt));
    writeFileSync(state(`worker-riavvii-${phase}`), line(worker.restarts));
  }
}

const setCode = (kind: string, code: number) => writeFileSync(state(`codice-${kind}`), `${code}\n`);
const setHang = (kind: string) => writeFileSync(state(`blocca-${kind}`), '');
const setGate = (kind: string) => writeFileSync(state(`cancello-${kind}`), '');
const openGate = () => writeFileSync(state('via'), '');
const enableSecrets = () => writeFileSync(state('segreti'), '');
const setRmFails = (refs: string[]) => writeFileSync(state('rm-fallisce'), refs.map((ref) => `${ref}\n`).join(''));
const readViolations = () => splitLines(readOptional(state('violazioni')));

/** Il server di produzione: deploy-env prod e, nel registro, tested-<sha> con lo stesso id, un altro o assente. */
function useProd(tested: 'uguale' | 'diversa' | 'assente'): void {
  server = 'prod';
  writeFileSync(join(serverDir, 'deploy-env'), 'prod\n');
  const registry: Record<string, string> = { [appRef(SHA)]: ID_APP };
  if (tested === 'uguale') registry[appRef(`tested-${SHA}`)] = ID_APP;
  if (tested === 'diversa') registry[appRef(`tested-${SHA}`)] = ID_OTHER;
  setRegistry(registry);
}

/** Le immagini locali della pulizia: corrente (dopo il pull), precedente, tested-, due vecchie, <none>, altre immagini. */
function withOldImages(): void {
  setLocalImages([
    [APP, 'bootstrap', ID_BOOTSTRAP],
    [APP, OLD_SHA_1, ID_OLD_1],
    [APP, `tested-${SHA}`, ID_APP],
    [APP, `tested-${OLD_SHA_2}`, ID_OLD_2],
    [APP, '<none>', ID_DANGLING],
    ['<none>', '<none>', imageId('4a')],
    [CADDY, OLD_CADDY, ID_CADDY],
    [POSTGRES, OLD_POSTGRES, ID_POSTGRES],
  ]);
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'fon-t08-deploy-'));
  if (base.includes("'")) throw new Error(`la cartella temporanea ha un apice nel nome: ${base}`);
  serverDir = join(base, 'server');
  envDir = join(serverDir, 'ambiente');
  imageDir = join(base, 'immagine');
  binDir = join(base, 'bin');
  stateDir = join(base, 'stato');
  workDir = join(base, 'lavoro');
  tmpDir = join(base, 'tmp');
  homeDir = join(base, 'home');
  stdinFile = join(base, 'standard-input');
  server = 'test';
  processes = [];
  for (const dir of [envDir, binDir, join(stateDir, 'contenitori'), join(stateDir, 'ambienti'), workDir, tmpDir]) {
    mkdirSync(dir, { recursive: true });
  }
  mkdirSync(homeDir);
  writeFileSync(stdinFile, STDIN_TEXT);
  writeFakes();
  writeFileSync(join(serverDir, 'deploy-env'), 'test\n');
  writeFileSync(join(serverDir, '.env'), OLD_ENV);
  chmodSync(join(serverDir, '.env'), 0o600);
  writeInfra(join(serverDir, 'infra'), 'vecchia', OLD_CADDY, OLD_POSTGRES);
  copyFileSync(REAL_DC, join(serverDir, 'dc'));
  chmodSync(join(serverDir, 'dc'), 0o755);
  writeEnvFiles(envFixture());
  writeInfra(imageDir, 'nuova', NEW_CADDY, NEW_POSTGRES);
  setRegistry({ [appRef(SHA)]: ID_APP });
  setLocalImages([
    [APP, 'bootstrap', ID_BOOTSTRAP],
    [CADDY, OLD_CADDY, ID_CADDY],
    [POSTGRES, OLD_POSTGRES, ID_POSTGRES],
  ]);
  setHealth([{ code: '200', body: healthBody(SHA) }]);
  setWorker(WORKER_UP, WORKER_UP);
});

afterEach(() => {
  for (const child of processes) killGroup(child);
  processes = [];
  const violations = readViolations();
  rmSync(base, { recursive: true, force: true });
  expect(violations, 'forme vietate registrate dal docker finto').toEqual([]);
});

// --- Registrazioni ---------------------------------------------------------------------------------------------------

interface Call {
  prog: string;
  meta: string[];
  args: string[];
}

function readCalls(): Call[] {
  return readOptional(state('chiamate'))
    .split(RS)
    .slice(0, -1)
    .map((record) => {
      const [prog = '', meta = '', args = ''] = record.split(GS);
      return { prog, meta: meta === '' ? [] : meta.split(US), args: args === '' ? [] : args.split(US).slice(0, -1) };
    });
}

/** Una chiamata al docker finto con lo stato registrato. */
interface DockerCall {
  args: string[];
  compose: boolean;
  /** Le opzioni globali di docker compose (quelle che dc aggiunge). */
  globals: string[];
  /** Il comando di Compose dopo le opzioni globali; per gli altri comandi tutti gli argomenti. */
  sub: string[];
  busy: string;
  dcLocked: string;
  fd9: string;
  fd9Held: string;
  released: string;
  state: string;
  envText: string;
  infra: string;
}

const GLOBAL_OPTIONS = new Set(['-p', '--project-name', '--project-directory', '--env-file', '-f', '--file']);

function toDocker(call: Call): DockerCall {
  const [busy = '', dcLocked = '', fd9 = '', fd9Held = '', released = '', st = '', env = '', infra = ''] = call.meta;
  const compose = call.args[0] === 'compose';
  let sub = compose ? call.args.slice(1) : call.args;
  const globals: string[] = [];
  while (compose && sub.length >= 2 && GLOBAL_OPTIONS.has(sub[0] ?? '')) {
    globals.push(sub[0] ?? '', sub[1] ?? '');
    sub = sub.slice(2);
  }
  return {
    args: call.args,
    compose,
    globals,
    sub,
    busy,
    dcLocked,
    fd9,
    fd9Held,
    released,
    state: st,
    envText: env,
    infra,
  };
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** Le opzioni che dc passa a docker compose sul server del caso. */
const composeGlobals = (s: Server) => [
  '-p',
  'app',
  '--project-directory',
  serverDir,
  '--env-file',
  join(serverDir, '.env'),
  '-f',
  join(serverDir, 'infra', 'compose.yml'),
  '-f',
  join(serverDir, 'infra', `compose.${s}.yml`),
];

/** Il modello di -f/--format (inspect) o di --format (image ls), se c'è. */
function templateOf(args: string[], mode: 'inspect' | 'ls'): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (arg === '--format' || (mode === 'inspect' && arg === '-f')) return args[index + 1];
    if (arg.startsWith('--format=')) return arg.slice('--format='.length);
    if (mode === 'inspect' && arg.startsWith('-f=')) return arg.slice(3);
    if (mode === 'inspect' && arg.startsWith('-f') && arg.length > 2) return arg.slice(2);
  }
  return undefined;
}

/** Gli argomenti posizionali di un inspect (senza -f/--format e il loro valore). */
function inspectRefs(args: string[]): string[] {
  const refs: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (arg === '-f' || arg === '--format' || arg === '--type') index += 1;
    else if (!arg.startsWith('-')) refs.push(arg);
  }
  return refs;
}

const normalizeTemplate = (template: string) => template.replace(/\{\{\s*/g, '{{').replace(/\s*\}\}/g, '}}');
const templateFields = (template: string) =>
  (template.match(/\{\{[^}]*\}\}/g) ?? []).flatMap((block) => block.match(/\.[A-Za-z_][A-Za-z0-9_.]*/g) ?? []);

const CONTAINER_RE = /^c0de[0-9a-f]{60}$/;
const CP_SOURCE_RE = /^c0de[0-9a-f]{60}:\/opt\/infra\/\.$/;

/** Una chiamata a docker nella forma dei confronti; ogni forma fuori dal contratto resta con il suo testo. */
function dockerSteps(d: DockerCall): string[] {
  const a = d.args;
  const joined = a.join(' ');
  if (d.compose) {
    if (!sameList(d.globals, composeGlobals(server))) {
      return [`compose con opzioni globali fuori dal contratto: ${d.globals.join(' ')}`];
    }
    // Il passo «compose up -d» è sempre `up -d --remove-orphans`: senza, il ripristino lascerebbe acceso un servizio che
    // c'era solo nella versione nuova, e un rilascio che rinomina un servizio lascerebbe acceso quello vecchio
    // (correzione della fase test, 30/11/2026).
    const known: Record<string, string> = {
      pull: 'compose pull',
      'run --rm -T migrate': 'compose migrate',
      'up -d --remove-orphans': 'compose up -d',
      'ps --status running -q worker': 'compose ps worker',
    };
    const subcommand = d.sub.join(' ');
    return [known[subcommand] ?? `compose fuori dal contratto: ${subcommand}`];
  }
  if (sameList(a, ['login', 'ghcr.io', '-u', 'jinoesfoo', '--password-stdin'])) return ['login'];
  if (a[0] === 'pull' && a.length === 2) return [`pull ${a[1]}`];
  if (a[0] === 'create' && a.length === 2) return [`create ${a[1]}`];
  if (a[0] === 'cp' && a.length === 3 && CP_SOURCE_RE.test(a[1] ?? '') && a[2] === join(serverDir, 'infra.nuova')) {
    return ['cp'];
  }
  if (a[0] === 'rm' && a.length === 2 && CONTAINER_RE.test(a[1] ?? '')) return ['rm contenitore'];
  if (a[0] === 'image' && a[1] === 'inspect') {
    const template = templateOf(a.slice(2), 'inspect');
    const refs = inspectRefs(a.slice(2));
    const ids = template !== undefined && normalizeTemplate(template) === '{{.Id}}';
    const known = refs.length > 0 && refs.every((ref) => ref === appRef(SHA) || ref === appRef(`tested-${SHA}`));
    return [ids && known ? 'id immagini' : `docker fuori dal contratto: ${joined}`];
  }
  if (a[0] === 'inspect' || (a[0] === 'container' && a[1] === 'inspect')) {
    const rest = a[0] === 'inspect' ? a.slice(1) : a.slice(2);
    const template = templateOf(rest, 'inspect');
    const fields = template === undefined ? [] : templateFields(template);
    const refs = inspectRefs(rest);
    // Anche senza id o con un id vuoto (nessun worker in esecuzione): il docker finto lo rifiuta come quello vero.
    const ok =
      fields.length > 0 &&
      fields.every((field) => field === '.State.StartedAt' || field === '.RestartCount') &&
      refs.length <= 1 &&
      [WORKER_ID, OTHER_WORKER_ID, ''].includes(refs[0] ?? '');
    return [ok ? 'inspect worker' : `docker fuori dal contratto: ${joined}`];
  }
  if ((a[0] === 'image' && (a[1] === 'ls' || a[1] === 'list')) || a[0] === 'images') {
    const template = templateOf(a[0] === 'images' ? a.slice(1) : a.slice(2), 'ls');
    const ok = template !== undefined && normalizeTemplate(template).includes('{{.Repository}}:{{.Tag}}');
    return [ok ? 'elenco immagini' : `elenco immagini fuori dal contratto: ${joined}`];
  }
  if (a[0] === 'rmi' || (a[0] === 'image' && (a[1] === 'rm' || a[1] === 'remove'))) {
    const rest = a[0] === 'rmi' ? a.slice(1) : a.slice(2);
    return rest.filter((arg) => !arg.startsWith('-')).map((ref) => `rimozione ${ref}`);
  }
  return [`docker fuori dal contratto: ${joined}`];
}

/** La salute chiesta attraverso Caddy: --resolve <dominio>:443:127.0.0.1 e https://<dominio>/api/health. */
function curlStep(args: string[]): string {
  const index = args.indexOf('--resolve');
  const resolve = index >= 0 ? args[index + 1] : undefined;
  for (const domain of Object.values(DOMAIN)) {
    if (resolve === `${domain}:443:127.0.0.1` && args.includes(`https://${domain}/api/health`))
      return `salute ${domain}`;
  }
  return `curl fuori dal contratto: ${args.join(' ')}`;
}

/**
 * La sequenza dei passi: docker, curl, sleep 5 e sleep 30 (le altre attese e gli involucri non contano). Due letture
 * consecutive degli id delle immagini, o del worker, valgono come una.
 */
function stepsOf(calls: Call[]): string[] {
  const result: string[] = [];
  for (const call of calls) {
    let steps: string[] = [];
    if (call.prog === 'docker') steps = dockerSteps(toDocker(call));
    if (call.prog === 'curl') steps = [curlStep(call.args)];
    if (call.prog === 'sleep') {
      const wait = call.args.join(' ');
      if (wait === '5' || wait === '5s') steps = ['sleep 5'];
      if (wait === '30' || wait === '30s') steps = ['sleep 30'];
    }
    for (const step of steps) {
      const repeated = (step === 'id immagini' || step === 'inspect worker') && result.at(-1) === step;
      if (!repeated) result.push(step);
    }
  }
  return result;
}

const healthStep = (s: Server) => `salute ${DOMAIN[s]}`;
/** I passi prima dello scambio: login, pull (in produzione anche tested- e il confronto degli id), estrazione. */
const preSwapSteps = (s: Server) => [
  'login',
  `pull ${appRef(SHA)}`,
  ...(s === 'prod' ? [`pull ${appRef(`tested-${SHA}`)}`, 'id immagini'] : []),
  `create ${appRef(SHA)}`,
  'cp',
  'rm contenitore',
];
const UPDATE_STEPS = ['compose pull', 'compose migrate', 'compose up -d'];
const WORKER_STEPS = ['compose ps worker', 'inspect worker', 'sleep 30', 'compose ps worker', 'inspect worker'];
const happySteps = (s: Server) => [
  ...preSwapSteps(s),
  ...UPDATE_STEPS,
  healthStep(s),
  ...WORKER_STEPS,
  'elenco immagini',
];
/** n tentativi della salute, con sleep 5 fra l'uno e l'altro. */
function healthTries(n: number, s: Server = 'test'): string[] {
  const steps = [healthStep(s)];
  for (let index = 1; index < n; index += 1) steps.push('sleep 5', healthStep(s));
  return steps;
}

/** La durata di un timeout in secondi e il comando che lancia. */
function parseTimeout(args: string[]): { seconds: number; command: string[] } | undefined {
  let index = 0;
  while (index < args.length && (args[index] ?? '').startsWith('-')) {
    const option = args[index] ?? '';
    index += option === '-k' || option === '-s' || option === '--kill-after' || option === '--signal' ? 2 : 1;
  }
  const match = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(args[index] ?? '');
  if (match === null) return undefined;
  const unit: Record<string, number> = { '': 1, s: 1, m: 60, h: 3600, d: 86400 };
  return { seconds: Number(match[1]) * (unit[match[2] ?? ''] ?? 1), command: args.slice(index + 1) };
}

/**
 * Un percorso relativo a DC_ROOT quando ci sta dentro (anche con i collegamenti risolti), altrimenti com'è; senza «./»
 * davanti né «/» in fondo (mv -T ./infra.prec infra/ è la stessa rinomina).
 */
function relativeToRoot(path: string): string {
  const roots = [...new Set([serverDir, realpathSync(serverDir)])].map((root) => `${root}/`);
  const root = roots.find((prefix) => path.startsWith(prefix));
  const rel = root === undefined ? path : path.slice(root.length);
  return rel.replace(/^(\.\/)+/, '').replace(/(.)\/+$/, '$1');
}

/** Un campo dello stato che l'involucro di mv, rm, rmdir e find ha annotato (env.prec, env). */
const stateField = (call: Call, name: string) =>
  call.meta.find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1) ?? '';

interface Rename {
  /** L'indice della chiamata fra tutte quelle registrate. */
  index: number;
  /** I percorsi, relativi a DC_ROOT quando ci stanno dentro. */
  paths: string[];
  /** Se c'è -T (--no-target-directory). */
  noTarget: boolean;
  /** L'inode di $DC_ROOT/.env.prec al momento della chiamata, «no» se non c'era. */
  envPrec: string;
  /** L'inode di $DC_ROOT/.env al momento della chiamata, «no» se non c'era. */
  env: string;
}

/** Le rinomine con mv, nell'ordine, con lo stato di .env.prec e .env che l'involucro di mv ha annotato. */
function renames(calls: Call[]): Rename[] {
  return calls.flatMap((call, index) => {
    if (call.prog !== 'mv') return [];
    const options = call.args.filter((arg) => arg.startsWith('-') && arg !== '--');
    return [
      {
        index,
        paths: call.args.filter((arg) => !arg.startsWith('-')).map(relativeToRoot),
        noTarget: options.some((option) => option === '--no-target-directory' || /^-[A-Za-z]*T[A-Za-z]*$/.test(option)),
        envPrec: stateField(call, 'env.prec'),
        env: stateField(call, 'env'),
      },
    ];
  });
}

/** Le due rinomine che rimettono a posto le cose di prima (ripristino e recupero all'avvio). */
const INFRA_BACK = 'infra.prec -> infra';
const ENV_BACK = '.env.prec -> .env';

interface PrecRemoval {
  /** L'indice della chiamata fra tutte quelle registrate. */
  index: number;
  /** Il comando e i suoi argomenti. */
  command: string;
  /** L'inode di $DC_ROOT/.env.prec al momento della chiamata, «no» se non c'era. */
  envPrec: string;
  /** Se la stessa chiamata nomina .env.prec prima di infra.prec (rm -rf .env.prec infra.prec li toglie in quell'ordine). */
  envPrecFirst: boolean;
}

/**
 * Le chiamate per nome che tolgono o spostano infra.prec (o un suo file): rm, rmdir e find che la nominano, mv che la
 * sposta. Con lo stato di .env.prec che l'involucro ha annotato.
 */
function precRemovals(calls: Call[]): PrecRemoval[] {
  return calls.flatMap((call, index) => {
    if (!STATE_WRAPPED.has(call.prog)) return [];
    const paths = call.args.filter((arg) => !arg.startsWith('-')).map(relativeToRoot);
    const isPrec = (path: string) => path.replace(/\/+$/, '') === 'infra.prec' || path.startsWith('infra.prec/');
    const precAt = call.prog === 'mv' ? (isPrec(paths[0] ?? '') ? 0 : -1) : paths.findIndex(isPrec);
    if (precAt < 0) return [];
    const envAt = paths.findIndex((path) => path === '.env.prec');
    return [
      {
        index,
        command: [call.prog, ...call.args].join(' '),
        envPrec: stateField(call, 'env.prec'),
        envPrecFirst: envAt >= 0 && envAt < precAt,
      },
    ];
  });
}

/** L'inode di un file, come lo scrive stat -c %i. */
const inodeOf = (path: string) => statSync(path, { bigint: true }).ino.toString();

/**
 * Il limite del timeout sotto cui gira la chiamata a docker in calls[index] (undefined: nessun timeout). Un comando di
 * Compose conta solo se il timeout lancia $DC: deploy.sh non chiama mai docker compose da sé.
 */
function limitOf(calls: Call[], index: number): number | undefined {
  const call = calls[index];
  if (call === undefined) return undefined;
  const d = toDocker(call);
  for (let j = index - 1; j >= 0; j -= 1) {
    const previous = calls[j];
    if (previous === undefined || previous.prog === 'docker') return undefined;
    if (previous.prog !== 'timeout') continue;
    const parsed = parseTimeout(previous.args);
    const [command, ...rest] = parsed?.command ?? [];
    if (parsed === undefined || command === undefined) continue;
    const name = command.split('/').at(-1);
    if (name === 'docker' && !d.compose && sameList(rest, d.args)) return parsed.seconds;
    if (name === 'dc' && d.compose && sameList(rest, d.sub)) return parsed.seconds;
  }
  return undefined;
}

/**
 * Il limite di un tentativo della salute (curl in calls[index]): quello del timeout, chiamato per nome, che lo lancia
 * («timeout 10 curl …»; correzione della fase test del 30/11/2026: un --max-time di curl non basta e non conta).
 * Undefined: nessun timeout, e un curl che non risponde terrebbe il blocco per sempre.
 */
function curlLimitOf(calls: Call[], index: number): number | undefined {
  const call = calls[index];
  if (call === undefined) return undefined;
  for (let j = index - 1; j >= 0; j -= 1) {
    const previous = calls[j];
    if (previous === undefined || previous.prog === 'docker' || previous.prog === 'curl') return undefined;
    if (previous.prog !== 'timeout') continue;
    const parsed = parseTimeout(previous.args);
    const [command, ...rest] = parsed?.command ?? [];
    if (parsed !== undefined && command?.split('/').at(-1) === 'curl' && sameList(rest, call.args)) {
      return parsed.seconds;
    }
  }
  return undefined;
}

/** Per ogni passo docker, il limite del suo timeout. */
function limitsByStep(calls: Call[]): Array<[string, number | undefined]> {
  const result: Array<[string, number | undefined]> = [];
  calls.forEach((call, index) => {
    if (call.prog !== 'docker') return;
    for (const step of dockerSteps(toDocker(call))) result.push([step, limitOf(calls, index)]);
  });
  return result;
}

/** Il limite del timeout di ogni tentativo della salute, nell'ordine (undefined: nessun timeout). */
const curlLimits = (calls: Call[]) =>
  calls.flatMap((call, index) => (call.prog === 'curl' ? [curlLimitOf(calls, index)] : []));

/**
 * Il limite predefinito, in secondi, di un passo docker (01, note del piano di FON-T08, «deploy.sh», Limiti, correzione
 * della fase test del 30/11/2026). Anche il confronto degli id in produzione (image inspect) ha 1 minuto per comando.
 */
function defaultLimit(step: string): number | undefined {
  const fixed: Record<string, number> = {
    login: 60,
    [`pull ${appRef(SHA)}`]: 900,
    [`pull ${appRef(`tested-${SHA}`)}`]: 60,
    'id immagini': 60,
    [`create ${appRef(SHA)}`]: 60,
    cp: 60,
    'rm contenitore': 60,
    'compose pull': 900,
    'compose migrate': 1200,
    'compose up -d': 300,
    'compose ps worker': 60,
    'inspect worker': 60,
    'elenco immagini': 60,
  };
  return fixed[step] ?? (step.startsWith('rimozione ') ? 60 : undefined);
}

// --- Cartelle a confronto --------------------------------------------------------------------------------------------

type Tree = Record<string, string>;

/**
 * Il contenuto di una cartella: per ogni percorso relativo «cartella», «file: <testo>», «collegamento -> <dest>» o «file
 * speciale» (una pipe con nome lasciata da deploy.sh non si legge: la lettura resterebbe ferma).
 */
function tree(dir: string, skip: (rel: string) => boolean = () => false): Tree {
  const result: Tree = {};
  const walk = (rel: string) => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      const path = rel === '' ? name : `${rel}/${name}`;
      if (skip(path)) continue;
      const full = join(dir, path);
      const info = lstatSync(full);
      if (info.isSymbolicLink()) result[path] = `collegamento -> ${readlinkSync(full)}`;
      else if (info.isDirectory()) {
        result[path] = 'cartella';
        walk(path);
      } else if (info.isFile()) result[path] = `file: ${readFileSync(full, 'latin1')}`;
      else result[path] = 'file speciale';
    }
  };
  walk('');
  return result;
}

/** Il blocco e il registro nascono durante il rilascio: i confronti «nulla è cambiato» li lasciano fuori. */
const isRuntime = (rel: string) => rel === 'log' || rel.startsWith('log/') || rel === 'dc.lock';
const serverTree = () => tree(serverDir, isRuntime);

/** DC_ROOT dopo un rilascio riuscito: .env nuovo e infra/ dell'immagine, il resto com'era. */
function successTree(before: Tree, env: string): Tree {
  const expected: Tree = {};
  for (const [path, value] of Object.entries(before)) {
    if (path !== '.env' && path !== 'infra' && !path.startsWith('infra/')) expected[path] = value;
  }
  expected['.env'] = `file: ${env}`;
  expected.infra = 'cartella';
  for (const [path, value] of Object.entries(tree(imageDir))) expected[`infra/${path}`] = value;
  return expected;
}

function filesUnder(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const info = lstatSync(full);
    if (info.isDirectory()) files.push(...filesUnder(full));
    else if (info.isFile()) files.push(full);
  }
  return files;
}

/** L'ambiente dei programmi lanciati dalla prova fuori da deploy.sh (flock, sh -n, chi tiene il blocco). */
const PLAIN_ENV: Record<string, string> = { PATH: '/usr/bin:/bin' };

function lockIsFree(): boolean {
  if (!existsSync(lockPath())) return true;
  return (
    spawnSync(FLOCK, ['-n', lockPath(), TRUE], { env: PLAIN_ENV as NodeJS.ProcessEnv, timeout: 5_000 }).status === 0
  );
}

// --- Esecuzione ------------------------------------------------------------------------------------------------------

interface Run {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  pid: number;
  started: number;
  ended: number;
  calls: Call[];
  docker: DockerCall[];
  steps: string[];
  /** Il registro nuovo di questa esecuzione, se c'è. */
  logName: string | null;
  log: string | null;
}

interface RunOptions {
  /** Gli argomenti di deploy.sh (predefinito: lo SHA). */
  args?: string[];
  /** Variabili da aggiungere o cambiare nell'ambiente di deploy.sh; undefined la toglie. */
  vars?: Record<string, string | undefined>;
  /** Se l'esecuzione crea un registro (predefinito: sì; no per SHA e deploy-env non validi). */
  expectLog?: boolean;
}

function childEnv(vars: Record<string, string | undefined> = {}): Record<string, string> {
  const all: Record<string, string | undefined> = {
    PATH: `${binDir}:/usr/bin:/bin`,
    HOME: homeDir,
    TMPDIR: tmpDir,
    DC_ROOT: serverDir,
    ENV_DIR: envDir,
    // Per il dc vero: se deploy.sh non gli passasse il blocco, l'attesa finirebbe presto con 75, non dopo 10 minuti.
    DC_LOCK_WAIT: '2',
    ...vars,
  };
  return Object.fromEntries(Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

const logDir = () => join(serverDir, 'log');
const logFiles = () =>
  existsSync(logDir())
    ? readdirSync(logDir()).filter((name) => name.startsWith('deploy-') && name.endsWith('.log'))
    : [];

/** Le registrazioni e i contatori di un'esecuzione ripartono da zero; le risposte del caso restano. */
function resetRunState(): void {
  for (const name of ['chiamate', 'curl-n', 'up-n', 'dopo-sleep-30', 'segreti-stampati', 'stdin-login']) {
    rmSync(state(name), { force: true });
  }
  rmSync(state('ambienti'), { recursive: true, force: true });
  mkdirSync(state('ambienti'));
}

interface RawRun {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  pid: number;
  started: number;
  logsBefore: string[];
}

function collect(raw: RawRun): Run {
  const calls = readCalls();
  const newLogs = logFiles().filter((name) => !raw.logsBefore.includes(name));
  expect(newLogs.length, `registri nuovi: ${newLogs.join(', ')}`).toBeLessThanOrEqual(1);
  const logName = newLogs[0] ?? null;
  return {
    ...raw,
    ended: Date.now(),
    calls,
    docker: calls.filter((call) => call.prog === 'docker').map(toDocker),
    steps: stepsOf(calls),
    logName,
    log: logName === null ? null : readFileSync(join(logDir(), logName), 'utf8'),
  };
}

/** Le righe non vuote scritte al client, sull'uscita e sugli errori. */
const clientLines = (run: Run) => [...splitLines(run.stdout), ...splitLines(run.stderr)].filter((line) => line !== '');

const NESTED = ['infra/infra', 'infra/infra.nuova', 'infra/infra.prec', 'infra.nuova/infra', 'infra.prec/infra'];

/**
 * 00 §4.2: nessun valore dei file di ambiente né il token al client o in un file fuori da ENV_DIR (o dalla cartella
 * predefinita $DC_ROOT/env, che una prova usa per il solo token).
 */
function expectNoLeak(run: Run): void {
  expect(VALUE_MARK.test(`${run.stdout}${run.stderr}`), 'un valore dei file di ambiente o il token al client').toBe(
    false,
  );
  const defaultEnvDir = join(serverDir, 'env');
  for (const file of filesUnder(base)) {
    if (file.startsWith(`${envDir}/`) || file.startsWith(`${defaultEnvDir}/`) || file === state('stdin-login')) {
      continue;
    }
    expect(
      VALUE_MARK.test(readFileSync(file, 'latin1')),
      `un valore dei file di ambiente o il token in ${relative(base, file)} (registro, argomenti, ambiente o file)`,
    ).toBe(false);
  }
}

/** Le regole che valgono in ogni esecuzione. */
function commonChecks(run: Run, options: { closedStdout: boolean; expectLog: boolean }): void {
  expect(run.signal, 'deploy.sh terminato da un segnale').toBeNull();
  expect(run.status, 'mai 255: si confonde con gli errori di ssh').not.toBe(255);
  const lines = clientLines(run);
  expect(
    lines.filter((line) => !line.startsWith('deploy.sh: ')),
    'righe al client senza «deploy.sh: »',
  ).toEqual([]);
  expect(`${run.stdout}${run.stderr}`, 'l’uscita dei comandi non arriva mai al client').not.toContain(NOISE);
  expect(`${run.stdout}${run.stderr}`, 'un segreto al client').not.toContain(SECRET_MARK);
  expect(readViolations(), 'forme vietate registrate dal docker finto').toEqual([]);
  expectNoLeak(run);
  for (const d of run.docker) {
    const label = `docker ${d.args.join(' ')}`;
    expect(d.busy, `${label}: il blocco $DC_ROOT/dc.lock deve essere preso`).toBe('occupato');
    expect(d.state, `${label}: cartelle annidate`).toContain('annidate=no');
    if (d.compose) {
      expect(d.dcLocked, `${label}: DC_LOCKED`).toBe('1');
      expect(d.fd9, `${label}: descrittore 9`).toBe(realpathSync(lockPath()));
      expect(d.fd9Held, `${label}: flock -n 9`).toBe('si');
    }
  }
  // Ogni chiamata a docker, anche attraverso dc, e ogni tentativo della salute gira sotto timeout, chiamato per nome.
  expect(
    limitsByStep(run.calls)
      .filter(([, limit]) => limit === undefined)
      .map(([step]) => step),
    'chiamate a docker (dirette o attraverso dc) senza «timeout <n>»',
  ).toEqual([]);
  expect(
    run.calls.flatMap((call, index) =>
      call.prog === 'curl' && curlLimitOf(run.calls, index) === undefined ? [call.args.join(' ')] : [],
    ),
    'curl senza «timeout <n> curl …»',
  ).toEqual([]);
  expect(readdirSync(state('contenitori')), 'ogni container creato si toglie (docker rm)').toEqual([]);
  for (const path of NESTED) expect(existsSync(join(serverDir, path)), `cartella annidata ${path}`).toBe(false);
  if (!options.expectLog) {
    expect(run.logName, 'nessun registro prima che SHA e deploy-env siano validi').toBeNull();
    return;
  }
  expect(run.logName, 'il registro dell’esecuzione').not.toBeNull();
  const log = splitLines(run.log ?? '');
  expect(log.at(-1), 'l’ultima riga del registro').toBe(finalLine(run.status));
  expect(run.log, 'un segreto nel registro').not.toContain(SECRET_MARK);
  for (const line of lines) {
    expect(log, 'ogni riga al client va anche nel registro, attraverso il filtro').toContain(filtered(line));
  }
  if (!options.closedStdout) {
    const final = finalLine(run.status);
    expect([splitLines(run.stdout).at(-1), splitLines(run.stderr).at(-1)], 'l’ultima riga al client').toContain(final);
    expect(lines.filter((line) => line === final)).toHaveLength(1);
  }
}

/** Lancia `bash infra/scripts/deploy.sh <args>` e controlla le regole comuni. */
function runDeploy(options: RunOptions = {}): Run {
  expect(existsSync(SCRIPT), MISSING_SCRIPT).toBe(true);
  resetRunState();
  const logsBefore = logFiles();
  const stdin = openSync(stdinFile, 'r');
  const started = Date.now();
  let result;
  try {
    result = spawnSync(BASH, [SCRIPT, ...(options.args ?? [SHA])], {
      cwd: workDir,
      // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
      env: childEnv(options.vars) as NodeJS.ProcessEnv,
      stdio: [stdin, 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: SPAWN_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    });
  } finally {
    closeSync(stdin);
  }
  if (result.error) {
    throw new Error(`${result.error.message}; uscita fin qui: ${JSON.stringify(result.stdout + result.stderr)}`, {
      cause: result.error,
    });
  }
  const run = collect({
    status: result.status,
    signal: result.signal,
    stdout: result.stdout,
    stderr: result.stderr,
    pid: result.pid,
    started,
    logsBefore,
  });
  commonChecks(run, { closedStdout: false, expectLog: options.expectLog ?? true });
  return run;
}

// --- Esecuzioni con spawn (processi che parlano fra loro) -------------------------------------------------------------

const sleepMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil<T>(check: () => T | undefined, ms: number, label: string): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`tempo scaduto: ${label}`);
    await sleepMs(20);
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`tempo scaduto: ${label}`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // Il gruppo è già finito.
  }
}

interface Holder {
  child: ChildProcess;
  exited: Promise<void>;
}

/**
 * Un altro processo che tiene $DC_ROOT/dc.lock (un «backup» o un altro rilascio): flock -o <file> /bin/sh -c <script>,
 * nel suo gruppo; la prova aspetta «pronto».
 */
async function holdLock(script = 'echo pronto; exec /bin/sleep 30'): Promise<Holder> {
  const child = spawn(FLOCK, ['-o', lockPath(), '/bin/sh', '-c', script], {
    env: PLAIN_ENV as NodeJS.ProcessEnv,
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  processes.push(child);
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  let text = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    text += chunk;
  });
  await waitUntil(() => (text.includes('pronto') ? true : undefined), 10_000, 'il processo che tiene il blocco');
  return { child, exited };
}

interface Started {
  child: ChildProcess;
  out: { text: string };
  err: { text: string };
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  streamsClosed: Promise<unknown>;
  logsBefore: string[];
  started: number;
}

/** Lancia deploy.sh con spawn, nel suo gruppo, con l'uscita e gli errori in due pipe. */
function startDeploy(vars: Record<string, string | undefined> = {}): Started {
  expect(existsSync(SCRIPT), MISSING_SCRIPT).toBe(true);
  resetRunState();
  const logsBefore = logFiles();
  const stdin = openSync(stdinFile, 'r');
  let child: ChildProcess;
  try {
    child = spawn(BASH, [SCRIPT, SHA], {
      cwd: workDir,
      env: childEnv(vars) as NodeJS.ProcessEnv,
      detached: true,
      stdio: [stdin, 'pipe', 'pipe'],
    });
  } finally {
    closeSync(stdin);
  }
  processes.push(child);
  const out = { text: '' };
  const err = { text: '' };
  const closed = (stream: NodeJS.ReadableStream | null, sink: { text: string }) =>
    new Promise<void>((resolve) => {
      if (stream === null) return resolve();
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        sink.text += chunk;
      });
      stream.on('error', () => undefined);
      stream.once('close', () => resolve());
    });
  const streamsClosed = Promise.all([closed(child.stdout, out), closed(child.stderr, err)]);
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once('exit', (code, signal) => resolve({ code, signal })),
  );
  return { child, out, err, exited, streamsClosed, logsBefore, started: Date.now() };
}

/** Il client se ne va: la prova chiude il suo capo della pipe dell'uscita standard. */
async function closeStdout(run: Started): Promise<void> {
  const stdout = run.child.stdout;
  if (stdout === null) throw new Error('deploy.sh senza pipe sull’uscita standard');
  const closed = new Promise<void>((resolve) => stdout.once('close', () => resolve()));
  stdout.destroy();
  await withTimeout(closed, 5_000, 'la chiusura dell’uscita standard');
}

async function finish(run: Started, options: { closedStdout: boolean }): Promise<Run> {
  const exit = await withTimeout(run.exited, 15_000, 'la fine di deploy.sh');
  await Promise.race([run.streamsClosed, sleepMs(3_000)]);
  const result = collect({
    status: exit.code,
    signal: exit.signal,
    stdout: run.out.text,
    stderr: run.err.text,
    pid: run.child.pid ?? -1,
    started: run.started,
    logsBefore: run.logsBefore,
  });
  commonChecks(result, { closedStdout: options.closedStdout, expectLog: true });
  return result;
}

const hasStdoutLine = (run: Started, line: string) => (splitLines(run.out.text).includes(line) ? true : undefined);

// --- Attese dei casi -------------------------------------------------------------------------------------------------

const composeCalls = (run: Run) => run.docker.filter((d) => d.compose);
const cleanupSteps = (run: Run) =>
  run.steps.filter((step) => step.startsWith('elenco immagini') || step.startsWith('rimozione '));

/** Un errore prima dello scambio: codice 1, DC_ROOT com'era (infra.nuova tolta), nessun Compose, nessuna pulizia. */
function expectUntouched(run: Run, before: Tree, code = 1): void {
  expect(run.status, `${run.stdout}${run.stderr}`).toBe(code);
  expect(
    composeCalls(run).map((d) => d.sub.join(' ')),
    'nessun comando di Compose',
  ).toEqual([]);
  expect(cleanupSteps(run), 'nessuna pulizia delle immagini').toEqual([]);
  expect(serverTree(), 'infra/, .env e il resto di DC_ROOT intatti, infra.nuova tolta').toEqual(before);
}

/**
 * Il ripristino dopo lo scambio: infra/ e .env di prima, poi up -d --remove-orphans con quelli; codice 1; nessuna
 * pulizia.
 */
function expectRolledBack(run: Run, before: Tree, code = 1): void {
  expect(run.status, `${run.stdout}${run.stderr}`).toBe(code);
  const ups = composeCalls(run).filter((d) => d.sub.join(' ') === 'up -d --remove-orphans');
  expect(ups.length, 'un up -d dopo il ripristino').toBeGreaterThanOrEqual(1);
  const last = ups.at(-1);
  expect(last?.envText, 'l’ultimo up -d legge il .env di prima').toBe(OLD_ENV);
  expect(last?.infra, 'l’ultimo up -d usa la infra/ di prima').toBe('vecchia');
  expect(run.steps.at(-1), 'il ripristino è l’ultimo passo').toBe('compose up -d');
  expect(cleanupSteps(run), 'nessuna pulizia dopo un ripristino').toEqual([]);
  expect(serverTree(), 'DC_ROOT com’era prima del rilascio').toEqual(before);
}

/** Un errore dei file di ambiente: codice 3, una riga che nomina il file e una delle parole, DC_ROOT intatto. */
function expectEnvProblem(run: Run, before: Tree, file: string, mentions: string[]): void {
  expectUntouched(run, before, 3);
  const whole = (line: string, word: string) =>
    new RegExp(`(^|[^A-Za-z0-9_])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9_]|$)`).test(line);
  const named = clientLines(run).filter(
    (line) => line.includes(file) && (mentions.length === 0 || mentions.some((word) => whole(line, word))),
  );
  expect(named, `una riga che nomina ${file}${mentions.length > 0 ? ` e ${mentions.join(' o ')}` : ''}`).not.toEqual(
    [],
  );
}

/** Una riga senza il commento in coda (un # fuori dagli apici, all'inizio o dopo uno spazio). */
function withoutComment(line: string): string {
  let quote = '';
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index] ?? '';
    if (quote === "'") {
      if (char === "'") quote = '';
    } else if (char === '\\') {
      index += 1;
    } else if (quote === '"') {
      if (char === '"') quote = '';
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === '#' && (index === 0 || /\s/.test(line[index - 1] ?? ''))) {
      return line.slice(0, index).trimEnd();
    }
  }
  return line;
}

/** Le righe di codice dello script: senza commenti (anche in coda), righe vuote e spazi ai lati. */
function codeLines(): string[] {
  expect(existsSync(SCRIPT), MISSING_SCRIPT).toBe(true);
  return readFileSync(SCRIPT, 'utf8')
    .split('\n')
    .map((line) => withoutComment(line.trim()))
    .filter((line) => line !== '');
}

/** Data e ora UTC del nome del registro (AAAAMMGGTHHMMSSZ), in millisecondi. */
function stampOf(text: string): number {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(text);
  if (match === null) return Number.NaN;
  const [, year, month, day, hour, minute, second] = match.map(Number);
  return Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 0, hour ?? 0, minute ?? 0, second ?? 0);
}

// --- Prove -----------------------------------------------------------------------------------------------------------

describe('rilascio sul server (infra/scripts/deploy.sh)', SUITE_OPTIONS, () => {
  describe('controlli dei programmi finti (non provano deploy.sh)', () => {
    const docker = (...args: string[]) =>
      spawnSync(join(binDir, 'docker'), args, {
        env: childEnv() as NodeJS.ProcessEnv,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 10_000,
      });

    it('FON-006: i programmi finti sono script validi per bash e sh; mv e rm (con lo stesso involucro di rmdir e find) registrano con la chiamata l’inode di .env.prec e di .env («no» se non c’è), e chi tocca infra.prec si riconosce', () => {
      for (const [shell, name] of [
        [BASH, 'docker'],
        [BASH, 'curl'],
        ['/bin/sh', 'sleep'],
        ['/bin/sh', 'timeout'],
        ['/bin/sh', 'env'],
        ['/bin/sh', 'mv'],
        ['/bin/sh', 'rm'],
        ['/bin/sh', 'find'],
      ] as const) {
        const result = spawnSync(shell, ['-n', join(binDir, name)], {
          env: PLAIN_ENV as NodeJS.ProcessEnv,
          encoding: 'utf8',
          timeout: 10_000,
        });
        expect(result.status, `${name}: ${result.stderr}`).toBe(0);
      }
      const wrapped = (name: string, ...args: string[]) =>
        spawnSync(join(binDir, name), args, {
          env: childEnv() as NodeJS.ProcessEnv,
          encoding: 'utf8',
          timeout: 10_000,
        });
      const prec = join(serverDir, 'infra.prec');
      linkSync(join(serverDir, '.env'), join(serverDir, '.env.prec'));
      expect(wrapped('mv', '-T', join(serverDir, 'infra'), prec).status).toBe(0);
      writeFileSync(join(prec, 'primo'), 'x\n');
      writeFileSync(join(prec, 'secondo'), 'x\n');
      // Un file di infra.prec tolto con .env.prec ancora lì, poi .env.prec e un altro file con lo stesso rm.
      expect(wrapped('rm', '-f', '--', join(prec, 'primo')).status).toBe(0);
      expect(wrapped('rm', '-f', '--', join(serverDir, '.env.prec'), join(prec, 'secondo')).status).toBe(0);
      expect(wrapped('mv', '-T', prec, join(serverDir, 'infra')).status).toBe(0);
      const env = inodeOf(join(serverDir, '.env'));
      expect(renames(readCalls())).toEqual([
        { index: 0, paths: ['infra', 'infra.prec'], noTarget: true, envPrec: env, env },
        { index: 3, paths: ['infra.prec', 'infra'], noTarget: true, envPrec: 'no', env },
      ]);
      expect(
        precRemovals(readCalls()).map(({ index, envPrec, envPrecFirst }) => ({ index, envPrec, envPrecFirst })),
      ).toEqual([
        { index: 1, envPrec: env, envPrecFirst: false },
        { index: 2, envPrec: env, envPrecFirst: true },
        { index: 3, envPrec: 'no', envPrecFirst: false },
      ]);
      // I comandi veri hanno spostato e tolto davvero: infra/ è tornata al suo posto, con il suo segno e senza i due file.
      expect([
        readFileSync(join(serverDir, 'infra', 'segno-di-prova'), 'utf8'),
        existsSync(prec),
        existsSync(join(serverDir, '.env.prec')),
        readdirSync(join(serverDir, 'infra')).filter((name) => name === 'primo' || name === 'secondo'),
      ]).toEqual(['vecchia\n', false, false, []]);
    });

    it('FON-006: il dc vero passa al docker finto le opzioni globali del progetto, che il docker finto separa dal comando e registra con il .env e la infra/ che Compose leggerebbe', () => {
      const result = spawnSync(join(serverDir, 'dc'), ['ps', '--status', 'running', '-q', 'worker'], {
        env: childEnv() as NodeJS.ProcessEnv,
        encoding: 'utf8',
        timeout: 10_000,
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe(`${WORKER_ID}\n`);
      const [call] = readCalls()
        .filter((c) => c.prog === 'docker')
        .map(toDocker);
      expect(call?.globals).toEqual(composeGlobals('test'));
      expect(call?.sub).toEqual(['ps', '--status', 'running', '-q', 'worker']);
      expect(call?.envText).toBe(OLD_ENV);
      expect(call?.infra).toBe('vecchia');
    });

    it('FON-006: docker create, cp e rm finti come quelli veri: «cp <id>:/opt/infra/. <dest>» crea dest con il contenuto o lo copia dentro una dest che c’è; senza /. copia la cartella dentro', () => {
      setLocalImages([[APP, SHA, ID_APP]]);
      const id = docker('create', appRef(SHA)).stdout.trim();
      expect(id).toMatch(CONTAINER_RE);
      const fresh = join(base, 'destinazione-nuova');
      expect(docker('cp', `${id}:/opt/infra/.`, fresh).status).toBe(0);
      expect(tree(fresh)).toEqual(tree(imageDir));
      const existing = join(base, 'destinazione-esistente');
      mkdirSync(existing);
      expect(docker('cp', `${id}:/opt/infra/.`, existing).status).toBe(0);
      expect(tree(existing)).toEqual(tree(imageDir));
      expect(docker('cp', `${id}:/opt/infra`, existing).status).toBe(0);
      expect(tree(join(existing, 'infra'))).toEqual(tree(imageDir));
      expect(docker('rm', id).status).toBe(0);
      expect(readdirSync(state('contenitori'))).toEqual([]);
      expect(docker('cp', `${id}:/opt/infra/.`, join(base, 'altra')).status).toBe(1);
    });

    it('FON-006: il docker finto registra come violazione ogni forma vietata, una alla volta, e nessuna di quelle ammesse', () => {
      setLocalImages([[APP, SHA, ID_APP]]);
      docker('image', 'inspect', '-f', '{{.Id}}', appRef(SHA));
      docker('image', 'inspect', '--format={{.RepoDigests}}', appRef(SHA));
      docker('inspect', '-f', '{{.State.StartedAt}} {{.RestartCount}}', WORKER_ID);
      docker('compose', 'config', '--no-env-resolution');
      expect(readViolations()).toEqual([]);
      const forbidden = [
        ['inspect', WORKER_ID],
        ['inspect', '-f', '{{.Config.Env}}', WORKER_ID],
        ['container', 'inspect', '--format={{json .}}', WORKER_ID],
        ['image', 'inspect', appRef(SHA)],
        ['image', 'inspect', '-f', '{{.Config.Env}}', appRef(SHA)],
        ['compose', 'config'],
        ['compose', 'logs', 'worker'],
        ['image', 'prune', '-a'],
        ['system', 'prune'],
        ['container', 'prune'],
        ['rm', '-f', 'qualcosa'],
        ['rmi', '--force', appRef(SHA)],
        ['image', 'rm', '-f', appRef(SHA)],
      ];
      for (const args of forbidden) {
        rmSync(state('violazioni'), { force: true });
        docker(...args);
        expect(readViolations(), args.join(' ')).toHaveLength(1);
      }
      rmSync(state('violazioni'), { force: true });
    });

    it('FON-006: il curl finto risponde nell’ordine del caso, con il corpo in -o e il codice di -w, e ripete l’ultima risposta; legge come curl le opzioni corte unite e -f; con blocca-curl non risponde finché timeout non lo ferma', () => {
      setHealth([
        { code: '503', body: 'primo' },
        { code: '200', body: 'secondo' },
      ]);
      const curl = (...args: string[]) =>
        spawnSync(join(binDir, 'curl'), args, {
          env: childEnv() as NodeJS.ProcessEnv,
          encoding: 'utf8',
          timeout: 10_000,
        });
      const body = join(base, 'corpo');
      const url = 'https://foondaco.it/api/health';
      const first = curl('-sS', '-o', body, '-w', '%{http_code}', '--resolve', 'foondaco.it:443:127.0.0.1', url);
      expect([first.status, first.stdout, readFileSync(body, 'utf8')]).toEqual([0, '503', 'primo']);
      expect(curl('-s', '-w', '\\n%{http_code}', url).stdout).toBe('secondo\n200');
      expect(curl('-s', url).stdout).toBe('secondo');
      setHealth([{ code: '000', body: '', exit: 7 }]);
      rmSync(state('curl-n'));
      const refused = curl('-sS', '-o', body, '-w', '%{http_code}', url);
      expect([refused.status, refused.stdout]).toEqual([7, '000']);
      // Come curl: -f in un gruppo di opzioni corte (503: uscita 22, nessun corpo), -sSo <file>, -o<file> e -w<modello>
      // attaccati, --fail-with-body (uscita 22 con il corpo), -o - (il corpo sull'uscita).
      setHealth([{ code: '503', body: 'corpo-503' }]);
      rmSync(state('curl-n'));
      const notSaved = join(base, 'corpo-non-scritto');
      const failed = curl('-fsS', '-o', notSaved, '-w', '%{http_code}', url);
      expect([failed.status, failed.stdout, existsSync(notSaved)]).toEqual([22, '503', false]);
      const grouped = join(base, 'corpo-gruppo');
      expect(curl('-sSo', grouped, url).status).toBe(0);
      expect(readFileSync(grouped, 'utf8')).toBe('corpo-503');
      const attached = join(base, 'corpo-attaccato');
      const withBody = curl('-sS', `-o${attached}`, '-w%{http_code}', '--fail-with-body', url);
      expect([withBody.status, withBody.stdout, readFileSync(attached, 'utf8')]).toEqual([22, '503', 'corpo-503']);
      expect(curl('-so', '-', url).stdout).toBe('corpo-503');
      setHang('curl');
      const started = Date.now();
      const hung = spawnSync(join(binDir, 'timeout'), ['1', 'curl', '-sS', url], {
        env: childEnv() as NodeJS.ProcessEnv,
        encoding: 'utf8',
        timeout: 10_000,
      });
      expect(hung.status, 'il curl che non risponde, fermato da timeout').toBe(124);
      expect(Date.now() - started).toBeLessThan(8_000);
      expect(curlLimits(readCalls()).at(-1), 'il limite letto dalle registrazioni').toBe(1);
    });

    it('FON-006: il docker finto scarica dal registro del caso, legge gli id, elenca e toglie le immagini locali come quello vero', () => {
      setLocalImages([
        [APP, 'bootstrap', ID_BOOTSTRAP],
        [APP, '<none>', ID_DANGLING],
        [CADDY, OLD_CADDY, ID_CADDY],
      ]);
      expect(docker('pull', appRef(SHA)).status).toBe(0);
      expect(docker('pull', appRef(`tested-${SHA}`)).status).toBe(1);
      expect(docker('image', 'inspect', '-f', '{{.Id}}', appRef(SHA)).stdout).toBe(`${ID_APP}\n`);
      expect(docker('image', 'inspect', '-f', '{{.Id}}').status).toBe(1);
      const listed = docker('image', 'ls', '--format', '{{.Repository}}:{{.Tag}}', APP).stdout;
      expect(listed).toBe(`${appRef('bootstrap')}\n${appRef('<none>')}\n${appRef(SHA)}\n`);
      expect(docker('images', '--format', '{{.Repository}}:{{.Tag}}', '--filter', `reference=${APP}`).stdout).toBe(
        listed,
      );
      setRmFails([appRef('bootstrap')]);
      expect(docker('rmi', appRef('bootstrap')).status).toBe(1);
      expect(docker('image', 'rm', appRef(SHA)).status).toBe(0);
      expect(readLocalImages()).toEqual([appRef('bootstrap'), appRef('<none>'), `${CADDY}:${OLD_CADDY}`]);
      setCode('pull', 255);
      expect(docker('pull', appRef(SHA)).status).toBe(255);
    });

    it('FON-006: Compose finto: codici per ogni up -d, righe e segreti su uscita ed errori, worker prima e dopo lo sleep 30 (inspect senza id o con l’id vuoto fallisce, come quello vero), limiti dei timeout letti dalle registrazioni, attesa infinita fermata da timeout', () => {
      const compose = (...args: string[]) => docker('compose', ...composeGlobals('test'), ...args);
      setCode('compose-up-1', 1);
      enableSecrets();
      const first = compose('up', '-d', '--remove-orphans');
      expect(first.status).toBe(1);
      for (const [stream, text] of [
        ['stdout', first.stdout],
        ['stderr', first.stderr],
      ] as const) {
        expect(splitLines(text)).toEqual(expect.arrayContaining([`${NOISE} compose-up ${stream}`, ...SECRET_LINES]));
      }
      expect(compose('up', '-d', '--remove-orphans').status).toBe(0);
      // up -d senza --remove-orphans è fuori dal contratto (correzione della fase test, 30/11/2026).
      expect(compose('up', '-d').stderr).toContain('fuori dal contratto');
      setWorker(WORKER_UP, { ...WORKER_UP, restarts: '1' });
      const template = '{{.State.StartedAt}} {{.RestartCount}}';
      expect(compose('ps', '--status', 'running', '-q', 'worker').stdout).toBe(`${WORKER_ID}\n`);
      expect(docker('inspect', '-f', template, WORKER_ID).stdout).toBe(`${WORKER_UP.startedAt} 0\n`);
      expect([docker('inspect', '-f', template).status, docker('inspect', '-f', template, '').status]).toEqual([1, 1]);
      expect(
        spawnSync(join(binDir, 'sleep'), ['30'], { env: childEnv() as NodeJS.ProcessEnv, timeout: 5_000 }).status,
      ).toBe(0);
      expect(docker('inspect', '-f', template, WORKER_ID).stdout).toBe(`${WORKER_UP.startedAt} 1\n`);
      rmSync(state('chiamate'));
      const env = childEnv() as NodeJS.ProcessEnv;
      expect(
        spawnSync(join(binDir, 'timeout'), ['900', join(serverDir, 'dc'), 'pull'], { env, timeout: 10_000 }).status,
      ).toBe(0);
      expect(limitsByStep(readCalls())).toEqual([['compose pull', 900]]);
      setHang('compose-pull');
      const started = Date.now();
      const hung = spawnSync(join(binDir, 'timeout'), ['1', join(binDir, 'docker'), 'compose', 'pull'], {
        env,
        timeout: 10_000,
      });
      expect(hung.status).toBe(124);
      expect(Date.now() - started).toBeLessThan(8_000);
    });

    it('FON-006: il docker finto vede il blocco occupato finché un altro processo lo tiene, poi libero; vede il descrittore 9 che lo tiene, passato da dc con DC_LOCKED=1; con un cancello aspetta il file via', async () => {
      const holder = await holdLock();
      docker('logout');
      killGroup(holder.child);
      await withTimeout(holder.exited, 5_000, 'la fine del processo che tiene il blocco');
      docker('logout');
      expect(
        readCalls()
          .filter((c) => c.prog === 'docker')
          .map((c) => toDocker(c).busy),
      ).toEqual(['occupato', 'libero']);
      // Come lo chiamerà deploy.sh: il blocco preso sul descrittore 9, poi DC_LOCKED=1 e il dc vero.
      const viaDc = spawnSync(
        BASH,
        ['-c', 'exec 9>>"$1" && flock -n 9 && DC_LOCKED=1 exec "$2" pull', 'prova', lockPath(), join(serverDir, 'dc')],
        { env: childEnv() as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 10_000 },
      );
      expect(viaDc.status, viaDc.stderr).toBe(0);
      const last = toDocker(
        readCalls()
          .filter((c) => c.prog === 'docker')
          .at(-1) ?? { prog: '', meta: [], args: [] },
      );
      expect([last.busy, last.dcLocked, last.fd9, last.fd9Held, last.sub.join(' ')]).toEqual([
        'occupato',
        '1',
        realpathSync(lockPath()),
        'si',
        'pull',
      ]);
      setGate('login');
      const gated = spawn(join(binDir, 'docker'), ['login', 'ghcr.io', '-u', 'jinoesfoo', '--password-stdin'], {
        env: childEnv() as NodeJS.ProcessEnv,
        detached: true,
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      processes.push(gated);
      let exited = false;
      const done = new Promise<number | null>((resolve) =>
        gated.once('exit', (code) => {
          exited = true;
          resolve(code);
        }),
      );
      await sleepMs(500);
      expect(exited, 'docker login esce prima del file via').toBe(false);
      openGate();
      expect(await withTimeout(done, 5_000, 'docker login dopo il file via')).toBe(0);
    });

    it('FON-006: i file di ambiente finti rispettano la forma del contratto e hanno tutti i nomi obbligatori degli esempi', () => {
      const fx = envFixture();
      for (const file of ENV_FILES) {
        const optional = EXAMPLE_TEXT[file].split('\n').filter((line) => line.endsWith(`=${OPTIONAL_MARK}`));
        for (const line of fx.lines[file]) {
          const allowed = line === '' || line.startsWith('#') || optional.includes(line) || VALUE_LINE_RE.test(line);
          expect(allowed, `${file}: ${line}`).toBe(true);
        }
        const present = fx.lines[file].filter((line) => VALUE_LINE_RE.test(line)).map((line) => line.split('=')[0]);
        expect(present).toEqual(expect.arrayContaining(requiredNames(EXAMPLE_TEXT[file])));
        expect(requiredNames(EXAMPLE_TEXT[file]).length).toBeGreaterThan(0);
      }
    });
  });

  describe('il testo dello script', () => {
    it('FON-006: è uno script bash eseguibile', () => {
      expect(existsSync(SCRIPT), MISSING_SCRIPT).toBe(true);
      expect(statSync(SCRIPT).mode & 0o111).not.toBe(0);
      expect(['#!/usr/bin/env bash', '#!/bin/bash', '#!/usr/bin/bash']).toContain(
        readFileSync(SCRIPT, 'utf8').split('\n')[0],
      );
    });

    it('FON-006: senza le variabili delle prove valgono i predefiniti dei server: ${DEPLOY_LOCK_WAIT:-1800}, ${DEPLOY_LOCK_NOTICE:-60} e ${DEPLOY_HEALTH_ATTEMPTS:-36} nel testo di deploy.sh', () => {
      // Le prove passano sempre attese brevi: i predefiniti, 30 minuti di attesa, una riga al minuto e 36 tentativi, si
      // leggono nel testo, come in dc e backup.sh (01, note di FON-T08, «Nomi fissati in fase test»).
      const code = codeLines().join('\n');
      expect(code).toMatch(/\$\{DEPLOY_LOCK_WAIT:?-1800\}/);
      expect(code).toMatch(/\$\{DEPLOY_LOCK_NOTICE:?-60\}/);
      expect(code).toMatch(/\$\{DEPLOY_HEALTH_ATTEMPTS:?-36\}/);
    });

    it('00§4.2: nessuna traccia e nessun testo eseguito: niente set -x, xtrace, bash -x, eval, source o «.» come comando', () => {
      // Il commento in coda si toglie solo fuori dagli apici e dopo uno spazio.
      expect(
        [
          'read -r riga # mai source né eval',
          'say "riga # non è un commento"',
          "say 'e # neanche questo'",
          'n=${#elenco[@]}',
        ].map(withoutComment),
      ).toEqual(['read -r riga', 'say "riga # non è un commento"', "say 'e # neanche questo'", 'n=${#elenco[@]}']);
      const code = codeLines();
      expect(code.filter((line) => /\bset\s+-[A-Za-z]*x/.test(line))).toEqual([]);
      expect(code.filter((line) => line.includes('xtrace'))).toEqual([]);
      expect(code.filter((line) => /\bbash\s+-[A-Za-z]*x/.test(line))).toEqual([]);
      expect(code.filter((line) => /(^|[\s;&|(`])(eval|source)(\s|$)/.test(line))).toEqual([]);
      expect(code.filter((line) => /(^|[;&|({`]|\b(then|do|else))\s*\.\s/.test(line))).toEqual([]);
    });

    it('00§4.2: non stampa mai l’ambiente né lo legge tutto: niente printenv, env come comando, prune o logs di Compose', () => {
      const code = codeLines();
      expect(code.filter((line) => /\bprintenv\b/.test(line))).toEqual([]);
      const envCommand =
        /(^|[;&|(`]|\b(then|do|else|exec|command|nohup|xargs))\s*(\/usr\/bin\/|\/bin\/)?env(\s|$)|\btimeout\s+(-\S+\s+)*\S+\s+(\/usr\/bin\/|\/bin\/)?env(\s|$)/;
      expect(code.filter((line) => envCommand.test(line))).toEqual([]);
      expect(code.filter((line) => /\bprune\b/.test(line))).toEqual([]);
      expect(code.filter((line) => /(\$DC"?|\bcompose)\s+logs\b/.test(line))).toEqual([]);
    });
  });

  describe('lo SHA', () => {
    const expectInvalidSha = (run: Run, before: Tree) => {
      expect(run.status, `${run.stdout}${run.stderr}`).toBe(2);
      expect(clientLines(run).some((line) => line.includes('SHA non valido'))).toBe(true);
      expect(run.calls.filter((call) => ['docker', 'curl', 'sleep'].includes(call.prog))).toEqual([]);
      expect(tree(serverDir), 'nessun file nuovo in DC_ROOT: né blocco né registro').toEqual(before);
    };

    it.each(
      [
        [],
        [''],
        ['prova'],
        [SHA.toUpperCase()],
        [SHA.slice(0, 39)],
        [`${SHA}0`],
        [` ${SHA}`],
        [`${SHA} `],
        [`${SHA} altro`],
        [SHA, 'altro'],
        [`${SHA.slice(0, 39)}g`],
        [`${SHA}\n`],
      ].map((args) => ({ args, label: JSON.stringify(args) })),
    )(
      'FON-006: senza SSH_ORIGINAL_COMMAND, con gli argomenti $label termina con 2 e «SHA non valido», senza docker, curl o sleep e senza file nuovi',
      ({ args }) => {
        const before = tree(serverDir);
        expectInvalidSha(runDeploy({ args, expectLog: false }), before);
      },
    );

    it.each(
      ['', 'prova', SHA.toUpperCase(), SHA.slice(0, 39), `${SHA}0`, `${SHA} altro`, ` ${SHA}`, `${SHA}\n`].map(
        (value) => ({ value, label: JSON.stringify(value) }),
      ),
    )(
      'FON-006: con SSH_ORIGINAL_COMMAND=$label vale quello, anche vuoto, e non l’argomento valido: termina con 2 e «SHA non valido», senza comandi né file nuovi',
      ({ value }) => {
        const before = tree(serverDir);
        expectInvalidSha(runDeploy({ args: [SHA], vars: { SSH_ORIGINAL_COMMAND: value }, expectLog: false }), before);
      },
    );

    it('FON-006: lo SHA si controlla per primo: «prova» senza deploy-env termina con 2', () => {
      rmSync(join(serverDir, 'deploy-env'));
      const before = tree(serverDir);
      expectInvalidSha(runDeploy({ args: ['prova'], expectLog: false }), before);
    });

    it('FON-006: con SSH_ORIGINAL_COMMAND uguale a uno SHA valido e nessun argomento (la chiave di rilascio) rilascia quello SHA', () => {
      const run = runDeploy({ args: [], vars: { SSH_ORIGINAL_COMMAND: SHA } });
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(readFileSync(join(serverDir, '.env'), 'utf8')).toBe(NEW_ENV);
    });
  });

  describe('deploy-env', () => {
    it.each(
      [null, '', '\n', 'staging\n', 'Test\n', ' test\n', 'test \n', 'test\nprod\n', 'prod\r\n', 'test\n\n'].map(
        (content) => ({ content, label: content === null ? 'mancante' : JSON.stringify(content) }),
      ),
    )(
      'FON-006: con deploy-env $label termina con 1 con una riga che nomina il percorso intero <DC_ROOT>/deploy-env, senza docker, senza registro e senza blocco',
      ({ content }) => {
        const file = join(serverDir, 'deploy-env');
        rmSync(file, { force: true });
        if (content !== null) writeFileSync(file, content);
        const run = runDeploy({ expectLog: false });
        expect(run.status, run.stdout + run.stderr).toBe(1);
        // Il percorso com'è in DC_ROOT, o con i collegamenti risolti.
        const paths = [...new Set([serverDir, realpathSync(serverDir)])].map((root) => join(root, 'deploy-env'));
        expect(
          clientLines(run).some((line) => paths.some((path) => line.includes(path))),
          `una riga con ${paths.join(' o ')}: ${run.stdout}${run.stderr}`,
        ).toBe(true);
        expect(run.docker).toEqual([]);
        expect(existsSync(lockPath()), 'dc.lock').toBe(false);
      },
    );

    it.skipIf(existsSync('/srv/app/deploy-env'))(
      'FON-006: senza DC_ROOT usa /srv/app, dove qui deploy-env non c’è: termina con 1 senza docker, con una riga che nomina /srv/app/deploy-env',
      () => {
        const run = runDeploy({ vars: { DC_ROOT: undefined }, expectLog: false });
        expect(run.status, run.stdout + run.stderr).toBe(1);
        expect(
          clientLines(run).some((line) => line.includes('/srv/app/deploy-env')),
          `una riga con /srv/app/deploy-env: ${run.stdout}${run.stderr}`,
        ).toBe(true);
        expect(run.docker).toEqual([]);
      },
    );

    it('FON-006: deploy-env «test» senza ritorno a capo finale vale', () => {
      writeFileSync(join(serverDir, 'deploy-env'), 'test');
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.steps).toEqual(happySteps('test'));
    });
  });

  describe('rilascio riuscito sul server di test', () => {
    it('FON-006: login con il token sullo standard input, pull di app:<sha>, estrazione di infra/ (create, cp …:/opt/infra/. infra.nuova, rm), poi con dc pull, migrate, up -d, salute e worker, infine l’elenco delle immagini; tested- mai scaricata; codice 0', () => {
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.steps).toEqual(happySteps('test'));
      expect(
        readOptional(state('stdin-login')).replace(/\n$/, ''),
        'il token arriva a docker login solo sullo standard input',
      ).toBe(TOKEN);
    });

    it('FON-006: dopo il rilascio .env ha esattamente APP_TAG, CADDY_TAG e POSTGRES_TAG (da versions.env dell’immagine) con permessi 600, infra/ è quella dell’immagine e infra.prec, .env.prec, infra.nuova e .env.nuovo non ci sono più', () => {
      const before = serverTree();
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(readFileSync(join(serverDir, '.env'), 'utf8')).toBe(NEW_ENV);
      expect(statSync(join(serverDir, '.env')).mode & 0o777).toBe(0o600);
      expect(serverTree()).toEqual(successTree(before, NEW_ENV));
      // Lo scambio: mv -T infra infra.prec, poi mv -T infra.nuova infra (un mv semplice annida le cartelle).
      const moves = renames(run.calls);
      const toPrec = moves.findIndex((move) => sameList(move.paths, ['infra', 'infra.prec']));
      const toInfra = moves.findIndex((move) => sameList(move.paths, ['infra.nuova', 'infra']));
      expect(toPrec, 'mv -T infra infra.prec').toBeGreaterThanOrEqual(0);
      expect(toInfra, 'mv -T infra.nuova infra').toBeGreaterThan(toPrec);
      expect([moves[toPrec]?.noTarget, moves[toInfra]?.noTarget]).toEqual([true, true]);
    });

    it('FON-006: alla riuscita toglie per primo .env.prec, il segno di un rilascio non concluso, e poi infra.prec: quando un comando chiamato per nome (rm, rmdir, find o mv) tocca infra.prec dopo lo scambio, .env.prec non c’è più', () => {
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      const swap = renames(run.calls).find((move) => sameList(move.paths, ['infra', 'infra.prec']));
      expect(swap, 'mv -T infra infra.prec').toBeDefined();
      const removals = precRemovals(run.calls).filter((removal) => removal.index > (swap?.index ?? run.calls.length));
      expect(
        removals.length,
        'un comando chiamato per nome (rm, rmdir, find o mv) che toglie infra.prec dopo lo scambio',
      ).toBeGreaterThan(0);
      // Al contrario, un'interruzione lascerebbe infra.prec a metà con .env.prec, e il recupero all'avvio la rimetterebbe
      // al posto di infra/.
      expect(
        removals
          .filter((removal) => removal.envPrec !== 'no' && !removal.envPrecFirst)
          .map((removal) => removal.command),
        'comandi che toccano infra.prec mentre .env.prec c’è ancora',
      ).toEqual([]);
    });

    it('FON-006: ogni comando di Compose passa da dc (progetto app, .env e file compose del server di test) con DC_LOCKED=1 e il descrittore 9 che tiene $DC_ROOT/dc.lock, e legge il .env nuovo e la infra/ nuova', () => {
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      const compose = composeCalls(run);
      expect(compose.map((d) => d.sub.join(' '))).toEqual([
        'pull',
        'run --rm -T migrate',
        'up -d --remove-orphans',
        'ps --status running -q worker',
        'ps --status running -q worker',
      ]);
      for (const d of compose) {
        expect(d.globals).toEqual(composeGlobals('test'));
        expect([d.dcLocked, d.fd9, d.fd9Held]).toEqual(['1', realpathSync(lockPath()), 'si']);
        expect([d.envText, d.infra]).toEqual([NEW_ENV, 'nuova']);
        // Dopo lo scambio e fino alla riuscita: la infra/ di prima in infra.prec, il .env di prima in .env.prec.
        expect(d.state).toBe('infra=nuova nuova=assente prec=vecchia env.nuovo=no env.prec=si annidate=no');
      }
      expect(run.docker[0]?.state, 'prima dello scambio nulla cambia').toBe(
        'infra=vecchia nuova=assente prec=assente env.nuovo=no env.prec=no annidate=no',
      );
      // Con le stesse opzioni, un docker compose lanciato da deploy.sh sarebbe uguale: lo distingue il timeout, che lancia $DC.
      const composeLimits = limitsByStep(run.calls).filter(([step]) => step.startsWith('compose '));
      expect(composeLimits).toHaveLength(5);
      expect(
        composeLimits.filter(([, limit]) => limit === undefined),
        'ogni comando di Compose lanciato come «timeout <n> $DC …», mai docker compose da deploy.sh',
      ).toEqual([]);
    });

    it('FON-006: ogni chiamata a docker avviene con il blocco $DC_ROOT/dc.lock preso; alla fine il blocco è di nuovo libero', () => {
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.docker.length).toBeGreaterThan(0);
      expect(run.docker.filter((d) => d.busy !== 'occupato')).toEqual([]);
      expect(lockIsFree()).toBe(true);
    });

    it('FON-006: al client solo righe «deploy.sh: …»: «<sha7>: blocco preso» e poi «<sha7>: scambio di infra/ e .env» sull’uscita standard, per ultima «deploy.sh: fine, codice 0»', () => {
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      const out = splitLines(run.stdout);
      expect(out).toContain(LOCK_TAKEN);
      expect(out).toContain(SWAP_LINE);
      expect(out.indexOf(LOCK_TAKEN)).toBeLessThan(out.indexOf(SWAP_LINE));
    });

    it('FON-006: registro in $DC_ROOT/log (700): un file 600 deploy-<AAAAMMGGTHHMMSSZ in UTC>-<sha7>-<pid>.log con le righe del client e l’uscita dei comandi (docker pull, compose pull, migrate, up), ultima riga «deploy.sh: fine, codice 0»', () => {
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(statSync(logDir()).mode & 0o777).toBe(0o700);
      const name = run.logName ?? '';
      const match = /^deploy-(\d{8}T\d{6}Z)-([0-9a-f]{7})-(\d+)\.log$/.exec(name);
      expect(match, name).not.toBeNull();
      expect(match?.[2]).toBe(SHA7);
      expect(Number(match?.[3])).toBe(run.pid);
      const when = stampOf(match?.[1] ?? '');
      expect(when).toBeGreaterThanOrEqual(Math.floor(run.started / 1000) * 1000 - 1000);
      expect(when).toBeLessThanOrEqual(run.ended + 1000);
      expect(statSync(join(logDir(), name)).mode & 0o777).toBe(0o600);
      const log = splitLines(run.log ?? '');
      for (const kind of ['pull', 'compose-pull', 'compose-migrate', 'compose-up']) {
        for (const stream of ['stdout', 'stderr']) expect(log).toContain(`${NOISE} ${kind} ${stream}`);
      }
    });

    it('FON-006: ogni passo gira sotto timeout con i limiti predefiniti esatti: docker login 60 s, pull dell’app 900, create, cp e rm dell’estrazione 60 ciascuno, compose pull 900, migrate 1200, up -d 300, ogni ps e ogni inspect del worker 60, ogni comando della pulizia delle immagini 60, ogni tentativo della salute «timeout 10 curl …» (non --max-time)', () => {
      // Con due immagini vecchie da togliere, così la pulizia ha anche le rimozioni.
      withOldImages();
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      const limits = limitsByStep(run.calls);
      const of = (step: string) => limits.filter(([name]) => name === step).map(([, limit]) => limit);
      expect(of('login')).toEqual([60]);
      expect(of(`pull ${appRef(SHA)}`)).toEqual([900]);
      expect([of(`create ${appRef(SHA)}`), of('cp'), of('rm contenitore')]).toEqual([[60], [60], [60]]);
      expect(of('compose pull')).toEqual([900]);
      expect(of('compose migrate')).toEqual([1200]);
      expect(of('compose up -d')).toEqual([300]);
      expect(of('compose ps worker'), 'ogni ps del worker').toEqual([60, 60]);
      const inspects = of('inspect worker');
      expect(inspects.length, 'almeno un inspect prima e uno dopo lo sleep 30').toBeGreaterThanOrEqual(2);
      expect(
        inspects.filter((limit) => limit !== 60),
        'ogni inspect del worker',
      ).toEqual([]);
      const cleanup = limits.filter(([step]) => step === 'elenco immagini' || step.startsWith('rimozione '));
      expect(cleanup.map(([step]) => step)).toEqual(
        expect.arrayContaining([
          'elenco immagini',
          `rimozione ${appRef(OLD_SHA_1)}`,
          `rimozione ${appRef(`tested-${OLD_SHA_2}`)}`,
        ]),
      );
      expect(
        cleanup.filter(([, limit]) => limit !== 60),
        'ogni comando della pulizia',
      ).toEqual([]);
      expect(
        limits.filter(([step, limit]) => limit !== defaultLimit(step)),
        'ogni chiamata a docker con il suo limite',
      ).toEqual([]);
      expect(curlLimits(run.calls), 'il tentativo della salute sotto «timeout 10»').toEqual([10]);
    });

    it('FON-006: la salute si ritenta con sleep 5 fra un tentativo e l’altro: 502 da Caddy, poi la versione vecchia, poi quella giusta', () => {
      setHealth([
        { code: '502', body: '' },
        { code: '200', body: healthBody('bootstrap') },
        { code: '200', body: healthBody(SHA) },
      ]);
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.steps).toEqual([
        ...preSwapSteps('test'),
        ...UPDATE_STEPS,
        ...healthTries(3),
        ...WORKER_STEPS,
        'elenco immagini',
      ]);
    });

    it('FON-006: un versions.env con CADDY_TAG=2.11.9-2-abc1234 (tag di un ramo) vale, e il .env lo riporta', () => {
      writeFileSync(join(imageDir, 'versions.env'), versionsText('2.11.9-2-abc1234', '18.7-1-def5678'));
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(readFileSync(join(serverDir, '.env'), 'utf8')).toBe(envText(SHA, '2.11.9-2-abc1234', '18.7-1-def5678'));
    });

    it.each([
      { label: 'riuscito', code: 0 },
      { label: 'fermato dai file di ambiente', code: 3 },
    ])(
      'FON-006: dopo un rilascio $label restano solo gli ultimi 20 registri deploy-*.log (i più vecchi per nome si tolgono), e gli altri file della cartella restano',
      ({ code }) => {
        mkdirSync(logDir(), { mode: 0o700 });
        chmodSync(logDir(), 0o700);
        const old = Array.from(
          { length: 25 },
          (_, index) => `deploy-202501${String(index + 1).padStart(2, '0')}T030000Z-0123456-${1000 + index}.log`,
        );
        for (const name of old) writeFileSync(join(logDir(), name), `${finalLine(0)}\n`, { mode: 0o600 });
        writeFileSync(join(logDir(), 'nota.txt'), 'nota\n');
        writeFileSync(join(logDir(), 'altro.log'), 'altro\n');
        if (code === 3) {
          const fx = envFixture();
          fx.missing.push('caddy.env');
          writeEnvFiles(fx);
        }
        const run = runDeploy();
        expect(run.status, run.stdout + run.stderr).toBe(code);
        expect(logFiles().sort()).toEqual([...old.slice(6), run.logName ?? ''].sort());
        expect(readdirSync(logDir())).toEqual(expect.arrayContaining(['nota.txt', 'altro.log']));
      },
    );
  });

  describe('produzione', () => {
    it('FON-007: in produzione scarica anche app:tested-<sha>, confronta gli id delle due immagini (image inspect con {{.Id}}) prima dell’estrazione, usa compose.prod.yml e chiede la salute a foondaco.com', () => {
      useProd('uguale');
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.steps).toEqual(happySteps('prod'));
      const inspected = run.docker
        .filter((d) => d.args[0] === 'image' && d.args[1] === 'inspect')
        .flatMap((d) => inspectRefs(d.args.slice(2)));
      expect(new Set(inspected)).toEqual(new Set([appRef(SHA), appRef(`tested-${SHA}`)]));
      expect(readFileSync(join(serverDir, '.env'), 'utf8')).toBe(NEW_ENV);
      expect(readLocalImages()).toEqual(expect.arrayContaining([appRef(SHA), appRef(`tested-${SHA}`)]));
    });

    it.each([
      { label: 'senza app:tested-<sha> nel registro', tested: 'assente' as const },
      { label: 'con app:tested-<sha> di un’altra immagine (id diverso)', tested: 'diversa' as const },
    ])('FON-007: $label termina con 1 senza estrazione, senza Compose e senza cambiare nulla', ({ tested }) => {
      useProd(tested);
      const before = serverTree();
      const run = runDeploy();
      expectUntouched(run, before);
      expect(run.steps.filter((step) => step.startsWith('create'))).toEqual([]);
    });

    it('FON-007: in produzione il docker pull di app:tested-<sha> gira sotto «timeout 60» (stessa immagine, già scaricata) e quello di app:<sha> sotto «timeout 900»; il confronto degli id sotto «timeout 60»; gli altri passi con i limiti predefiniti e la salute sotto «timeout 10»', () => {
      useProd('uguale');
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      const limits = limitsByStep(run.calls);
      const of = (step: string) => limits.filter(([name]) => name === step).map(([, limit]) => limit);
      expect(of(`pull ${appRef(`tested-${SHA}`)}`)).toEqual([60]);
      expect(of(`pull ${appRef(SHA)}`)).toEqual([900]);
      // Uno o due image inspect, ognuno con 1 minuto (01, note di FON-T08, «deploy.sh», Limiti).
      const ids = of('id immagini');
      expect(ids.length).toBeGreaterThanOrEqual(1);
      expect(
        limits.filter(([step, limit]) => limit !== defaultLimit(step)),
        'ogni chiamata a docker con il suo limite, confronto degli id compreso',
      ).toEqual([]);
      expect(curlLimits(run.calls)).toEqual([10]);
    });

    it('FON-007: con DEPLOY_STEP_TIMEOUT=2 ogni limite vale 2 in un rilascio riuscito in produzione con la pulizia: login, i due pull, il confronto degli id, l’estrazione, Compose, la salute, il worker e ogni comando della pulizia', () => {
      useProd('uguale');
      withOldImages();
      const run = runDeploy({ vars: { DEPLOY_STEP_TIMEOUT: '2' } });
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.steps.slice(0, happySteps('prod').length)).toEqual(happySteps('prod'));
      expect(run.steps.filter((step) => step.startsWith('rimozione ')).sort()).toEqual(
        [`rimozione ${appRef(OLD_SHA_1)}`, `rimozione ${appRef(`tested-${OLD_SHA_2}`)}`].sort(),
      );
      expect(
        limitsByStep(run.calls).filter(([, limit]) => limit !== 2),
        'ogni chiamata a docker sotto «timeout 2»',
      ).toEqual([]);
      expect(curlLimits(run.calls), 'la salute sotto «timeout 2»').toEqual([2]);
    });
  });

  describe('errori prima dello scambio (uscita 1, nulla cambia)', () => {
    const failures: Array<{ label: string; prepare: () => void }> = [
      { label: 'docker login che termina con 1', prepare: () => setCode('login', 1) },
      { label: 'ghcr-token mancante', prepare: () => rmSync(join(envDir, 'ghcr-token')) },
      { label: 'app:<sha> che non c’è nel registro', prepare: () => setRegistry({}) },
      { label: 'docker pull che termina con 255', prepare: () => setCode('pull', 255) },
      { label: 'docker create che termina con 1', prepare: () => setCode('create', 1) },
      { label: 'docker cp che termina con 1 (il container si toglie lo stesso)', prepare: () => setCode('cp', 1) },
      ...['compose.yml', 'compose.test.yml', 'compose.prod.yml', 'versions.env', 'env.example'].map((name) => ({
        label: `un’immagine senza ${name}`,
        prepare: () => rmSync(join(imageDir, name), { recursive: true }),
      })),
    ];

    it.each(failures)(
      'FON-006: con $label termina con 1: infra/ e .env intatti, infra.nuova tolta, nessun Compose né pulizia',
      ({ prepare }) => {
        prepare();
        const before = serverTree();
        expectUntouched(runDeploy(), before);
      },
    );

    it.each([
      { label: 'senza CADDY_TAG', text: `POSTGRES_TAG=${NEW_POSTGRES}\n` },
      { label: 'senza POSTGRES_TAG', text: `CADDY_TAG=${NEW_CADDY}\n` },
      {
        label: 'con due righe CADDY_TAG',
        text: `CADDY_TAG=${NEW_CADDY}\nCADDY_TAG=2.11.9-4\nPOSTGRES_TAG=${NEW_POSTGRES}\n`,
      },
      { label: 'con POSTGRES_TAG vuota', text: `CADDY_TAG=${NEW_CADDY}\nPOSTGRES_TAG=\n` },
      { label: 'con uno spazio nel valore', text: `CADDY_TAG=2.11.9 3\nPOSTGRES_TAG=${NEW_POSTGRES}\n` },
      { label: 'con il valore fra apici', text: `CADDY_TAG="${NEW_CADDY}"\nPOSTGRES_TAG=${NEW_POSTGRES}\n` },
      {
        label: 'con un valore che comincia con un trattino',
        text: `CADDY_TAG=-2.11.9\nPOSTGRES_TAG=${NEW_POSTGRES}\n`,
      },
      { label: 'con un valore che comincia con un punto', text: `CADDY_TAG=.2.11.9\nPOSTGRES_TAG=${NEW_POSTGRES}\n` },
      { label: 'con $ nel valore', text: `CADDY_TAG=${NEW_CADDY}$X\nPOSTGRES_TAG=${NEW_POSTGRES}\n` },
      { label: 'con / nel valore', text: `CADDY_TAG=2.11.9/3\nPOSTGRES_TAG=${NEW_POSTGRES}\n` },
      { label: 'con i due punti nel valore', text: `CADDY_TAG=${NEW_CADDY}\nPOSTGRES_TAG=18.7:2\n` },
      { label: 'con ritorni a capo CRLF', text: `CADDY_TAG=${NEW_CADDY}\r\nPOSTGRES_TAG=${NEW_POSTGRES}\r\n` },
    ])('FON-006: con versions.env dell’immagine $label termina con 1 senza cambiare nulla', ({ text }) => {
      writeFileSync(join(imageDir, 'versions.env'), text);
      const before = serverTree();
      expectUntouched(runDeploy(), before);
    });

    it('FON-006: un docker login che non risponde si ferma al limite (DEPLOY_STEP_TIMEOUT=2): uscita 1, nulla cambia, blocco di nuovo libero', () => {
      setHang('login');
      const before = serverTree();
      const run = runDeploy({ vars: { DEPLOY_STEP_TIMEOUT: '2' } });
      expectUntouched(run, before);
      expect(run.steps).toEqual(['login']);
      expect(limitsByStep(run.calls)).toEqual([['login', 2]]);
      expect(lockIsFree()).toBe(true);
    });

    it('FON-006: se docker cp fallisce il container creato si toglie lo stesso', () => {
      setCode('cp', 1);
      const run = runDeploy();
      expect(run.status).toBe(1);
      expect(run.steps).toEqual(['login', `pull ${appRef(SHA)}`, `create ${appRef(SHA)}`, 'cp', 'rm contenitore']);
    });
  });

  describe('file di ambiente del server (uscita 3, nulla cambia)', () => {
    const NAME = 'BETTER_AUTH_SECRET';
    const badLines: Array<{ label: string; line: (name: string, value: string) => string }> = [
      { label: 'spazi attorno a =', line: (name, value) => `${name} = ${value}` },
      { label: 'uno spazio dopo =', line: (name, value) => `${name}= ${value}` },
      { label: 'il valore fra apici doppi', line: (name, value) => `${name}="${value}"` },
      { label: 'il valore fra apici singoli', line: (name, value) => `${name}='${value}'` },
      { label: 'export davanti', line: (name, value) => `export ${name}=${value}` },
      { label: 'un ritorno a capo CR in fondo', line: (name, value) => `${name}=${value}\r` },
      { label: 'una tabulazione nel valore', line: (name, value) => `${name}=${value}\tx` },
      { label: 'un commento dopo il valore', line: (name, value) => `${name}=${value} # commento` },
      { label: 'NOME= senza valore per un nome obbligatorio', line: (name) => `${name}=` },
      { label: 'NOME="" # facoltativa per un nome obbligatorio', line: (name) => `${name}=${OPTIONAL_MARK}` },
      { label: 'un $ nel valore', line: (name, value) => `${name}=${value}$HOME` },
      { label: 'una barra rovescia nel valore', line: (name, value) => `${name}=${value}\\n` },
      { label: 'uno spazio davanti al nome', line: (name, value) => ` ${name}=${value}` },
      { label: 'la forma YAML NOME: valore', line: (name, value) => `${name}: ${value}` },
      { label: 'il nome in minuscolo', line: (name, value) => `${name.toLowerCase()}=${value}` },
    ];

    it.each(badLines)(
      'FON-006: la riga di BETTER_AUTH_SECRET in app.env con $label: uscita 3 con una riga che nomina app.env e la riga o il nome, mai il valore',
      ({ line }) => {
        const fx = envFixture();
        const number = lineNumber(fx, 'app.env', NAME);
        setLine(fx, 'app.env', NAME, line(NAME, fakeValue(NAME)));
        writeEnvFiles(fx);
        const before = serverTree();
        expectEnvProblem(runDeploy(), before, 'app.env', [String(number), NAME]);
      },
    );

    it.each(ENV_FILES)(
      'FON-006: una riga fra apici in %s: uscita 3 con una riga che nomina il file e la riga o il nome',
      (file) => {
        const fx = envFixture();
        const name = requiredNames(EXAMPLE_TEXT[file])[0] ?? '';
        const number = lineNumber(fx, file, name);
        setLine(fx, file, name, `${name}="${fakeValue(name)}"`);
        writeEnvFiles(fx);
        const before = serverTree();
        expectEnvProblem(runDeploy(), before, file, [String(number), name]);
      },
    );

    it.each(ENV_FILES)(
      'FON-006: senza l’ultima variabile obbligatoria dell’esempio in %s: uscita 3 con una riga che nomina il file e la variabile',
      (file) => {
        const fx = envFixture();
        const name = requiredNames(EXAMPLE_TEXT[file]).at(-1) ?? '';
        removeLine(fx, file, name);
        writeEnvFiles(fx);
        const before = serverTree();
        expectEnvProblem(runDeploy(), before, file, [name]);
      },
    );

    it.each(ENV_FILES)('FON-006: senza %s: uscita 3 con una riga che lo nomina', (file) => {
      const fx = envFixture();
      fx.missing.push(file);
      writeEnvFiles(fx);
      const before = serverTree();
      expectEnvProblem(runDeploy(), before, file, []);
    });

    it.each([
      { label: 'nel valore di BETTER_AUTH_SECRET', inComment: false },
      { label: 'in un commento', inComment: true },
    ])('FON-006: un byte nullo $label di app.env: uscita 3 con una riga che nomina app.env', ({ inComment }) => {
      const fx = envFixture();
      if (inComment) fx.lines['app.env'].push('# commento con un byte nullo \0 qui');
      else setLine(fx, 'app.env', NAME, `${NAME}=valore-finto\0-nullo`);
      writeEnvFiles(fx);
      const before = serverTree();
      expectEnvProblem(runDeploy(), before, 'app.env', []);
    });

    it('FON-006: «NOME="" # facoltativa» per un nome che negli esempi non c’è: uscita 3 con la riga o il nome', () => {
      const fx = envFixture();
      const number = fx.lines['app.env'].push(`NOME_SCONOSCIUTO=${OPTIONAL_MARK}`);
      writeEnvFiles(fx);
      const before = serverTree();
      expectEnvProblem(runDeploy(), before, 'app.env', [String(number), 'NOME_SCONOSCIUTO']);
    });

    it('FON-006: i nomi obbligatori vengono dagli esempi dell’immagine: un nome nuovo lì, che il server non ha ancora, dà uscita 3 e lo nomina', () => {
      writeFileSync(
        join(imageDir, 'env.example', 'worker.env'),
        `${EXAMPLE_TEXT['worker.env']}NUOVA_VARIABILE=CAMBIA\n`,
      );
      const before = serverTree();
      expectEnvProblem(runDeploy(), before, 'worker.env', ['NUOVA_VARIABILE']);
    });

    it('FON-006: senza ENV_DIR usa $DC_ROOT/env: il token viene da $DC_ROOT/env/ghcr-token e, senza i cinque file lì, termina con 3 nominandone uno, senza cambiare nulla', () => {
      // Nella cartella predefinita c'è solo il token, nessun file .env (la sandbox non lascia leggere **/env/*.env); il
      // token è diverso da quello di ENV_DIR, così si vede quale file arriva a docker login.
      const token = 'valore-finto-token-della-cartella-predefinita';
      mkdirSync(join(serverDir, 'env'));
      writeFileSync(join(serverDir, 'env', 'ghcr-token'), `${token}\n`, { mode: 0o600 });
      const before = serverTree();
      const run = runDeploy({ vars: { ENV_DIR: undefined } });
      expect(readOptional(state('stdin-login')).replace(/\n$/, ''), 'il token di $DC_ROOT/env/ghcr-token').toBe(token);
      expectUntouched(run, before, 3);
      expect(clientLines(run).filter((line) => ENV_FILES.some((file) => line.includes(file)))).not.toEqual([]);
    });

    const passing: Array<{ label: string; prepare: () => void }> = [
      {
        label: 'backup-mirror.env, altro.env e una nota con righe senza senso nella cartella (non si leggono)',
        prepare: () => {
          const garbage = 'riga senza senso "valore-finto-specchio"\nexport X = y\n\0\n';
          writeFileSync(join(envDir, 'backup-mirror.env'), garbage);
          writeFileSync(join(envDir, 'altro.env'), garbage);
          writeFileSync(join(envDir, 'nota.txt'), garbage);
        },
      },
      {
        label: 'le righe «NOME="" # facoltativa» come negli esempi e una facoltativa con un valore',
        prepare: () => {
          const fx = envFixture();
          setLine(
            fx,
            'app.env',
            'STRIPE_PORTAL_CONFIGURATION_ID',
            'STRIPE_PORTAL_CONFIGURATION_ID=valore-finto-portale',
          );
          writeEnvFiles(fx);
        },
      },
      {
        label: 'un nome che non è più negli esempi, con un valore ammesso',
        prepare: () => {
          const fx = envFixture();
          fx.lines['worker.env'].push('VARIABILE_TOLTA=valore-finto-tolta');
          writeEnvFiles(fx);
        },
      },
      {
        label: 'un valore con tutti i caratteri ammessi',
        prepare: () => {
          const fx = envFixture();
          setLine(fx, 'app.env', NAME, `${NAME}=valore-finto-AZaz09._~:/?@+=,-`);
          writeEnvFiles(fx);
        },
      },
      {
        label: 'l’ultima riga di app.env senza ritorno a capo finale',
        prepare: () => {
          const fx = envFixture();
          fx.raw['app.env'] = fx.lines['app.env'].join('\n');
          writeEnvFiles(fx);
        },
      },
      {
        label: 'righe vuote e commenti in più',
        prepare: () => {
          const fx = envFixture();
          fx.lines['caddy.env'].splice(1, 0, '', '# un commento in più', '');
          writeEnvFiles(fx);
        },
      },
      {
        label: 'un nome in più solo negli esempi della infra/ in servizio (non dell’immagine)',
        prepare: () =>
          writeFileSync(
            join(serverDir, 'infra', 'env.example', 'app.env'),
            `${EXAMPLE_TEXT['app.env']}SOLO_VECCHIA=CAMBIA\n`,
          ),
      },
      {
        label: 'APP_VERSION, STRIPE_LIVE_SECRET_KEY e ROLES_ALLOW_CREATEDB negli esempi dell’immagine (mai chiesti)',
        prepare: () => {
          writeFileSync(join(imageDir, 'env.example', 'app.env'), `${EXAMPLE_TEXT['app.env']}APP_VERSION=CAMBIA\n`);
          writeFileSync(
            join(imageDir, 'env.example', 'migrate.env'),
            `${EXAMPLE_TEXT['migrate.env']}STRIPE_LIVE_SECRET_KEY=sk_live_CAMBIA\n`,
          );
          writeFileSync(
            join(imageDir, 'env.example', 'postgres.env'),
            `${EXAMPLE_TEXT['postgres.env']}ROLES_ALLOW_CREATEDB=CAMBIA\n`,
          );
        },
      },
      {
        label: 'una riga dell’esempio dell’immagine con «# facoltativa» dopo un valore (il nome non si chiede)',
        prepare: () =>
          writeFileSync(
            join(imageDir, 'env.example', 'caddy.env'),
            `${EXAMPLE_TEXT['caddy.env']}NUOVA_FACOLTATIVA=CAMBIA # facoltativa\n`,
          ),
      },
    ];

    it.each(passing)('FON-006: con $label il controllo passa e il rilascio arriva in fondo', ({ prepare }) => {
      prepare();
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(readFileSync(join(serverDir, '.env'), 'utf8')).toBe(NEW_ENV);
    });
  });

  describe('ripristino dopo lo scambio', () => {
    const update = ['compose pull', 'compose migrate', 'compose up -d'];
    const failures: Array<{ label: string; prepare: () => void; after: string[] }> = [
      { label: 'compose pull che termina con 1', prepare: () => setCode('compose-pull', 1), after: ['compose pull'] },
      { label: 'migrate che termina con 1', prepare: () => setCode('compose-migrate', 1), after: update.slice(0, 2) },
      { label: 'up -d che termina con 1', prepare: () => setCode('compose-up-1', 1), after: update },
      { label: 'up -d che termina con 255', prepare: () => setCode('compose-up-1', 255), after: update },
      {
        label: 'la salute con la versione di prima',
        prepare: () => setHealth([{ code: '200', body: healthBody('bootstrap') }]),
        after: [...update, ...healthTries(3)],
      },
      {
        label: 'la salute 503 (con versione e database giusti nel corpo)',
        prepare: () => setHealth([{ code: '503', body: healthBody(SHA) }]),
        after: [...update, ...healthTries(3)],
      },
      {
        label: 'la salute con il database in errore',
        prepare: () => setHealth([{ code: '200', body: healthBody(SHA, 'error') }]),
        after: [...update, ...healthTries(3)],
      },
      {
        label: 'la salute che non risponde (curl termina con 7)',
        prepare: () => setHealth([{ code: '000', body: '', exit: 7 }]),
        after: [...update, ...healthTries(3)],
      },
    ];

    it.each(failures)(
      'FON-006: con $label rimette infra/ e .env di prima e lancia up -d con quelli: uscita 1, nessuna pulizia',
      ({ prepare, after }) => {
        prepare();
        const before = serverTree();
        const run = runDeploy({ vars: { DEPLOY_HEALTH_ATTEMPTS: '3' } });
        expectRolledBack(run, before);
        expect(run.steps).toEqual([...preSwapSteps('test'), ...after, 'compose up -d']);
      },
    );

    it('FON-006: ogni up di Compose, nel rilascio e nel ripristino, è «up -d --remove-orphans»: il ripristino spegne anche un servizio che c’era solo nella versione nuova, e il server torna com’era (correzione della fase test, 30/11/2026)', () => {
      setCode('compose-up-1', 1);
      const before = serverTree();
      const run = runDeploy();
      expect(
        composeCalls(run)
          .filter((d) => d.sub[0] === 'up')
          .map((d) => d.sub.join(' ')),
        'gli up di Compose: quello del rilascio, poi quello del ripristino',
      ).toEqual(['up -d --remove-orphans', 'up -d --remove-orphans']);
      expectRolledBack(run, before);
    });

    it.each([
      {
        label: 'il worker riavviato (RestartCount da 0 a 1)',
        before: WORKER_UP,
        after: { ...WORKER_UP, restarts: '1' },
      },
      {
        label: 'il worker ripartito (StartedAt diverso)',
        before: WORKER_UP,
        after: { ...WORKER_UP, startedAt: '2026-11-30T09:15:31.987654321Z' },
      },
      { label: 'un altro container del worker', before: WORKER_UP, after: { ...WORKER_UP, id: OTHER_WORKER_ID } },
      { label: 'nessun worker in esecuzione dopo 30 secondi', before: WORKER_UP, after: NO_WORKER },
      { label: 'nessun worker in esecuzione', before: NO_WORKER, after: NO_WORKER },
    ])(
      'FON-006: con $label il controllo del worker fallisce: ripristino, uscita 1, nessuna pulizia',
      ({ before: workerBefore, after: workerAfter }) => {
        setWorker(workerBefore, workerAfter);
        const before = serverTree();
        const run = runDeploy();
        expectRolledBack(run, before);
        const prefix = [...preSwapSteps('test'), ...update, healthStep('test'), 'compose ps worker'];
        expect(run.steps.slice(0, prefix.length)).toEqual(prefix);
        const between = run.steps.slice(prefix.length, -1);
        expect(between.filter((step) => !WORKER_STEPS.includes(step))).toEqual([]);
      },
    );

    it('FON-006: senza DEPLOY_HEALTH_ATTEMPTS la salute si chiede 36 volte, con sleep 5 fra l’una e l’altra, poi il ripristino', () => {
      setHealth([{ code: '503', body: healthBody(SHA, 'error') }]);
      const before = serverTree();
      const run = runDeploy();
      expectRolledBack(run, before);
      expect(run.steps).toEqual([...preSwapSteps('test'), ...update, ...healthTries(36), 'compose up -d']);
    });

    it('FON-006: se anche l’up -d del ripristino fallisce termina con 4, con infra/ e .env di prima già al loro posto', () => {
      setHealth([{ code: '503', body: healthBody(SHA, 'error') }]);
      setCode('compose-up-2', 1);
      const before = serverTree();
      const run = runDeploy({ vars: { DEPLOY_HEALTH_ATTEMPTS: '2' } });
      expectRolledBack(run, before, 4);
    });

    it('FON-006: un compose pull che non risponde si ferma al limite (DEPLOY_STEP_TIMEOUT=2 vale per ogni passo): uscita 1 entro il tempo della prova, ripristino fatto, blocco di nuovo libero', () => {
      setHang('compose-pull');
      const before = serverTree();
      const run = runDeploy({ vars: { DEPLOY_STEP_TIMEOUT: '2' } });
      expectRolledBack(run, before);
      expect(run.steps).toEqual([...preSwapSteps('test'), 'compose pull', 'compose up -d']);
      const limits = limitsByStep(run.calls);
      expect(limits.filter(([step]) => ['login', 'compose pull', 'compose up -d'].includes(step))).toEqual([
        ['login', 2],
        ['compose pull', 2],
        ['compose up -d', 2],
      ]);
      // Anche il pull dell'app e l'estrazione: ogni limite vale 2, e nessuna chiamata è senza timeout.
      expect(limits.filter(([, limit]) => limit !== 2)).toEqual([]);
      expect(lockIsFree()).toBe(true);
    });

    it('FON-006: un curl che non risponde si ferma al suo timeout (DEPLOY_STEP_TIMEOUT=2, DEPLOY_HEALTH_ATTEMPTS=2): ogni tentativo fermato da «timeout 2», poi il ripristino con up -d sotto «timeout 2»; uscita 1, server com’era, blocco di nuovo libero', () => {
      // Il curl finto resta fermo 60 s finché un segnale non lo ferma: senza «timeout <n> curl» l'esecuzione finirebbe
      // al tempo massimo dello spawn (errore), e un curl fermato in un altro modo non avrebbe il suo limite. Nessuna durata.
      setHang('curl');
      const before = serverTree();
      const run = runDeploy({ vars: { DEPLOY_STEP_TIMEOUT: '2', DEPLOY_HEALTH_ATTEMPTS: '2' } });
      expectRolledBack(run, before);
      expect(run.steps).toEqual([...preSwapSteps('test'), ...update, ...healthTries(2), 'compose up -d']);
      expect(curlLimits(run.calls), 'ogni tentativo della salute sotto «timeout 2»').toEqual([2, 2]);
      expect(
        limitsByStep(run.calls).filter(([, limit]) => limit !== 2),
        'ogni chiamata a docker sotto «timeout 2», compreso l’up -d del ripristino',
      ).toEqual([]);
      expect(lockIsFree()).toBe(true);
    });

    it('FON-006: anche nel ripristino up -d gira sotto «timeout 300», e ogni tentativo della salute sotto «timeout 10»', () => {
      setHealth([{ code: '503', body: healthBody(SHA, 'error') }]);
      const before = serverTree();
      const run = runDeploy({ vars: { DEPLOY_HEALTH_ATTEMPTS: '2' } });
      expectRolledBack(run, before);
      const limits = limitsByStep(run.calls);
      expect(limits.filter(([step]) => step === 'compose up -d')).toEqual([
        ['compose up -d', 300],
        ['compose up -d', 300],
      ]);
      expect(
        limits.filter(([step, limit]) => limit !== defaultLimit(step)),
        'ogni chiamata a docker con il suo limite',
      ).toEqual([]);
      expect(curlLimits(run.calls)).toEqual([10, 10]);
    });

    it('FON-006: il ripristino rimette prima infra.prec al posto di infra/ e poi .env.prec al posto di .env; allo scambio .env.prec c’è già, collegamento al .env di prima, quando infra/ diventa infra.prec', () => {
      setHealth([{ code: '503', body: healthBody(SHA, 'error') }]);
      const before = serverTree();
      const oldEnv = inodeOf(join(serverDir, '.env'));
      const run = runDeploy({ vars: { DEPLOY_HEALTH_ATTEMPTS: '2' } });
      expectRolledBack(run, before);
      const moves = renames(run.calls);
      const toPrec = moves.findIndex((move) => sameList(move.paths, ['infra', 'infra.prec']));
      const infraBack = moves.findLastIndex((move) => sameList(move.paths, ['infra.prec', 'infra']));
      const envBack = moves.findLastIndex((move) => sameList(move.paths, ['.env.prec', '.env']));
      const listed = moves.map((move) => move.paths.join(' -> ')).join('; ');
      expect(toPrec, `mv -T infra infra.prec nello scambio (${listed})`).toBeGreaterThanOrEqual(0);
      expect(infraBack, `mv infra.prec infra nel ripristino (${listed})`).toBeGreaterThan(toPrec);
      expect(envBack, `mv .env.prec .env dopo infra.prec (${listed})`).toBeGreaterThan(infraBack);
      // Lo stesso inode del .env di prima, letto prima del rilascio: un collegamento, non una copia.
      expect(
        moves[toPrec]?.envPrec,
        'a mv -T infra infra.prec: .env.prec c’è già ed è un collegamento al .env di prima (stesso inode)',
      ).toBe(oldEnv);
    });
  });

  describe('pulizia delle immagini dell’app', () => {
    it('FON-006: dopo un rilascio riuscito toglie con docker image rm o rmi (mai -f) le immagini vecchie dell’app, tenendo <sha>, tested-<sha>, il rilascio precedente (bootstrap) e le altre immagini; salta <none>', () => {
      withOldImages();
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.steps.slice(0, happySteps('test').length)).toEqual(happySteps('test'));
      const removals = run.steps.filter((step) => step.startsWith('rimozione '));
      expect(removals.sort()).toEqual(
        [`rimozione ${appRef(OLD_SHA_1)}`, `rimozione ${appRef(`tested-${OLD_SHA_2}`)}`].sort(),
      );
      expect(readLocalImages().sort()).toEqual(
        [
          appRef(SHA),
          appRef('bootstrap'),
          appRef(`tested-${SHA}`),
          appRef('<none>'),
          '<none>:<none>',
          `${CADDY}:${OLD_CADDY}`,
          `${POSTGRES}:${OLD_POSTGRES}`,
        ].sort(),
      );
    });

    it('FON-006: con un rilascio precedente <sha> tiene quello e il suo tested-, e toglie gli altri (anche bootstrap)', () => {
      writeFileSync(join(serverDir, '.env'), envText(PREV_SHA, OLD_CADDY, OLD_POSTGRES));
      setLocalImages([
        [APP, PREV_SHA, ID_PREV],
        [APP, `tested-${PREV_SHA}`, ID_PREV],
        [APP, OLD_SHA_1, ID_OLD_1],
        [APP, 'bootstrap', ID_BOOTSTRAP],
      ]);
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.steps.filter((step) => step.startsWith('rimozione ')).sort()).toEqual(
        [`rimozione ${appRef(OLD_SHA_1)}`, `rimozione ${appRef('bootstrap')}`].sort(),
      );
      expect(readLocalImages().sort()).toEqual([appRef(PREV_SHA), appRef(`tested-${PREV_SHA}`), appRef(SHA)].sort());
    });

    it('FON-006: una rimozione che non riesce non cambia il codice d’uscita (0)', () => {
      withOldImages();
      setRmFails([appRef(OLD_SHA_1)]);
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.steps).toContain(`rimozione ${appRef(OLD_SHA_1)}`);
    });

    it('FON-006: dopo un ripristino nessuna pulizia: le immagini vecchie restano', () => {
      withOldImages();
      setHealth([{ code: '503', body: healthBody(SHA, 'error') }]);
      const before = serverTree();
      const run = runDeploy({ vars: { DEPLOY_HEALTH_ATTEMPTS: '2' } });
      expectRolledBack(run, before);
      expect(readLocalImages()).toEqual(expect.arrayContaining([appRef(OLD_SHA_1), appRef(`tested-${OLD_SHA_2}`)]));
    });
  });

  describe('registro filtrato', () => {
    it('00§4.2: l’uscita dei comandi va nel registro attraverso il filtro: ogni riga con un modello di segreto (uscita ed errori di docker pull, compose pull, migrate e up) diventa «[riga nascosta dal filtro]», le altre passano, al client niente', () => {
      enableSecrets();
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      const printed = splitLines(readOptional(state('segreti-stampati'))).length;
      expect(printed).toBe(4);
      const log = splitLines(run.log ?? '');
      expect(log.filter((line) => line === HIDDEN).length).toBeGreaterThanOrEqual(printed * 2 * SECRET_LINES.length);
      expect(run.log).not.toContain(SECRET_MARK);
      for (const kind of ['pull', 'compose-pull', 'compose-migrate', 'compose-up']) {
        for (const stream of ['stdout', 'stderr']) expect(log).toContain(`${NOISE} ${kind} ${stream}`);
      }
    });

    it('00§4.2: con il filtro il codice resta quello del comando: un migrate che stampa segreti e termina con 5 porta al ripristino (uscita 1)', () => {
      enableSecrets();
      setCode('compose-migrate', 5);
      const before = serverTree();
      const run = runDeploy();
      expectRolledBack(run, before);
      expect(run.steps).toEqual([...preSwapSteps('test'), 'compose pull', 'compose migrate', 'compose up -d']);
      expect(splitLines(run.log ?? '')).toContain(HIDDEN);
    });

    it('00§4.2: nessun valore dei file di ambiente né il token in uscita, errori, registro, argomenti o ambiente dei programmi, anche con un file di ambiente sbagliato', () => {
      const fx = envFixture();
      setLine(fx, 'migrate.env', 'DATABASE_OWNER_URL', `DATABASE_OWNER_URL="${fakeValue('DATABASE_OWNER_URL')}"`);
      writeEnvFiles(fx);
      const run = runDeploy();
      // runDeploy controlla già che nessun valore esca; qui il caso con la riga sbagliata, che i messaggi nominano.
      expect(run.status, run.stdout + run.stderr).toBe(3);
      expect(readOptional(state('stdin-login')).replace(/\n$/, '')).toBe(TOKEN);
    });
  });

  describe('blocco', () => {
    /** Gli avanzi di un rilascio interrotto fra le due rinomine: infra/ già in infra.prec, infra.nuova e .env.nuovo. */
    const leaveInterruptedSwap = () => {
      renameSync(join(serverDir, 'infra'), join(serverDir, 'infra.prec'));
      writeInfra(join(serverDir, 'infra.nuova'), 'avanzo', NEW_CADDY, NEW_POSTGRES);
      writeFileSync(join(serverDir, '.env.nuovo'), NEW_ENV);
    };

    // I pezzi degli stati che un rilascio interrotto (dello stesso SHA, con la infra/ «avanzo») lascia dietro di sé.
    /** .env.prec come lo crea deploy.sh prima dello scambio: un collegamento al .env di prima. */
    const linkEnvPrec = () => linkSync(join(serverDir, '.env'), join(serverDir, '.env.prec'));
    /** Il .env del rilascio interrotto al posto di quello di prima, con la scrittura atomica (.env.nuovo, poi mv). */
    const replaceEnv = () => {
      writeFileSync(join(serverDir, '.env.nuovo'), NEW_ENV, { mode: 0o600 });
      renameSync(join(serverDir, '.env.nuovo'), join(serverDir, '.env'));
    };
    /** La infra/ del rilascio interrotto al suo posto, con quella di prima in infra.prec. */
    const swapInfra = () => {
      renameSync(join(serverDir, 'infra'), join(serverDir, 'infra.prec'));
      writeInfra(join(serverDir, 'infra'), 'avanzo', NEW_CADDY, NEW_POSTGRES);
    };
    /** Una cartella tolta a metà da un rm -r interrotto: mancano env.example/ e compose.yml, il segno resta. */
    const halfRemove = (name: string) => {
      rmSync(join(serverDir, name, 'env.example'), { recursive: true });
      rmSync(join(serverDir, name, 'compose.yml'));
    };
    /** Un albero di DC_ROOT senza infra.prec. */
    const withoutPrec = (t: Tree): Tree =>
      Object.fromEntries(
        Object.entries(t).filter(([path]) => path !== 'infra.prec' && !path.startsWith('infra.prec/')),
      );
    const CLEAN = 'nuova=assente prec=assente env.nuovo=no env.prec=no annidate=no';

    /**
     * Gli stati lasciati da un rilascio interrotto (correzione della fase test del 30/11/2026: .env.prec è il segno di un
     * rilascio non concluso), in ogni punto dello scambio, della pulizia della riuscita e del ripristino. label e outcome
     * vanno nel nome della prova (Vitest accorcia oltre 40 caratteri), leftovers (gli avanzi per intero) nei messaggi.
     * leave() crea lo stato e restituisce DC_ROOT come deve tornare: infra/ e .env della stessa versione, nessun avanzo;
     * infra e env sono il segno della infra/ e il .env alla prima chiamata a docker; restores sono le sequenze ammesse
     * delle rinomine INFRA_BACK ed ENV_BACK prima di quella chiamata («poi rimette .env.prec»: infra.prec torna per
     * prima; un .env.prec che è lo stesso file di .env si toglie soltanto, mai con mv, perché con due collegamenti allo
     * stesso file mv di uutils 0.10.0 esce con 1 e lascia tutti e due i nomi: 01, note di FON-T08, «deploy.sh»).
     */
    const interrupted: Array<{
      label: string;
      outcome: string;
      leftovers: string;
      leave: () => Tree;
      infra: string;
      env: string;
      restores: string[][];
    }> = [
      {
        label: 'nello scambio, prima di mv -T infra',
        outcome: 'quelle di prima',
        leftovers:
          'dopo ln .env .env.prec e prima di mv -T infra infra.prec: infra/ vecchia, nessuna infra.prec, .env vecchio, .env.prec (collegamento al .env), infra.nuova e .env.nuovo',
        leave: () => {
          const before = serverTree();
          writeInfra(join(serverDir, 'infra.nuova'), 'avanzo', NEW_CADDY, NEW_POSTGRES);
          writeFileSync(join(serverDir, '.env.nuovo'), NEW_ENV, { mode: 0o600 });
          linkEnvPrec();
          return before;
        },
        infra: 'vecchia',
        env: OLD_ENV,
        // .env.prec è lo stesso file di .env: si toglie, senza mv.
        restores: [[]],
      },
      {
        label: 'fra le due rinomine, con .env.prec',
        outcome: 'quelle di prima',
        leftovers:
          'infra/ mancante, infra.prec vecchia, .env vecchio, .env.prec (collegamento al .env di prima), infra.nuova e .env.nuovo',
        leave: () => {
          const before = serverTree();
          linkEnvPrec();
          leaveInterruptedSwap();
          return before;
        },
        infra: 'vecchia',
        env: OLD_ENV,
        // .env.prec è lo stesso file di .env: si toglie, senza mv.
        restores: [[INFRA_BACK]],
      },
      {
        label: 'dopo lo scambio (migrate o salute)',
        outcome: 'quelle di prima',
        leftovers: 'infra/ nuova, infra.prec vecchia, .env nuovo, .env.prec vecchio',
        leave: () => {
          const before = serverTree();
          linkEnvPrec();
          swapInfra();
          replaceEnv();
          return before;
        },
        infra: 'vecchia',
        env: OLD_ENV,
        restores: [[INFRA_BACK, ENV_BACK]],
      },
      {
        label: 'fra mv -T infra.nuova infra e .env',
        outcome: 'quelle di prima',
        leftovers: 'infra/ nuova, infra.prec vecchia, .env vecchio, .env.prec (collegamento al .env) e .env.nuovo',
        leave: () => {
          const before = serverTree();
          linkEnvPrec();
          swapInfra();
          writeFileSync(join(serverDir, '.env.nuovo'), NEW_ENV, { mode: 0o600 });
          return before;
        },
        infra: 'vecchia',
        env: OLD_ENV,
        // .env.prec è lo stesso file di .env: si toglie, senza mv.
        restores: [[INFRA_BACK]],
      },
      {
        label: 'nella pulizia, senza .env.prec',
        outcome: 'quelle nuove',
        leftovers: 'dopo che .env.prec è stato tolto: infra/ nuova, infra.prec vecchia intera, .env nuovo',
        leave: () => {
          swapInfra();
          replaceEnv();
          return withoutPrec(serverTree());
        },
        infra: 'avanzo',
        env: NEW_ENV,
        restores: [[]],
      },
      {
        label: 'nella pulizia, con infra.prec a metà',
        outcome: 'quelle nuove',
        leftovers:
          'mentre si toglieva infra.prec: infra/ nuova, infra.prec vecchia a metà, .env nuovo, nessun .env.prec',
        leave: () => {
          swapInfra();
          replaceEnv();
          halfRemove('infra.prec');
          return withoutPrec(serverTree());
        },
        infra: 'avanzo',
        env: NEW_ENV,
        restores: [[]],
      },
      {
        label: 'nel ripristino, fra infra/ e .env',
        outcome: 'quelle di prima',
        leftovers:
          'dopo che infra/ è tornata e prima di .env: infra/ vecchia, nessuna infra.prec, .env nuovo, .env.prec vecchio',
        leave: () => {
          const before = serverTree();
          linkEnvPrec();
          replaceEnv();
          return before;
        },
        infra: 'vecchia',
        env: OLD_ENV,
        restores: [[ENV_BACK]],
      },
      {
        label: 'nel ripristino, con infra/ nuova a metà',
        outcome: 'quelle di prima',
        leftovers:
          'mentre si toglieva la infra/ nuova: infra/ nuova a metà, infra.prec vecchia, .env nuovo, .env.prec vecchio',
        leave: () => {
          const before = serverTree();
          linkEnvPrec();
          replaceEnv();
          swapInfra();
          halfRemove('infra');
          return before;
        },
        infra: 'vecchia',
        env: OLD_ENV,
        restores: [[INFRA_BACK, ENV_BACK]],
      },
      {
        label: 'nel ripristino, senza infra/',
        outcome: 'quelle di prima',
        leftovers:
          'dopo che la infra/ nuova è stata tolta e prima di infra.prec: nessuna infra/, infra.prec vecchia, .env nuovo, .env.prec vecchio',
        leave: () => {
          const before = serverTree();
          linkEnvPrec();
          replaceEnv();
          renameSync(join(serverDir, 'infra'), join(serverDir, 'infra.prec'));
          return before;
        },
        infra: 'vecchia',
        env: OLD_ENV,
        restores: [[INFRA_BACK, ENV_BACK]],
      },
    ];

    it('FON-006: con il blocco occupato oltre DEPLOY_LOCK_WAIT (3 s) termina con 75, scrive «aspetto il blocco» ogni DEPLOY_LOCK_NOTICE secondi (1) e non chiama docker; aspetta con flock -w, non con un ciclo di sleep; infra/ e .env intatti', async () => {
      await holdLock();
      const before = serverTree();
      const run = runDeploy({ vars: { DEPLOY_LOCK_WAIT: '3', DEPLOY_LOCK_NOTICE: '1' } });
      expect(run.status, run.stdout + run.stderr).toBe(75);
      expect(clientLines(run).filter((line) => line.includes('aspetto il blocco')).length).toBeGreaterThanOrEqual(2);
      expect(run.docker).toEqual([]);
      expect(serverTree()).toEqual(before);
      // 01, «Nomi fissati in fase test»: l'attesa è flock -w (anche --wait o --timeout), mai un ciclo di sleep.
      const waitOption = (arg: string) => /^-[A-Za-z]*w/.test(arg) || /^--(wait|timeout)(=|$)/.test(arg);
      expect(
        run.calls.filter((call) => call.prog === 'flock' && call.args.some(waitOption)).length,
        'flock con -w, --wait o --timeout',
      ).toBeGreaterThan(0);
      expect(
        run.calls.filter((call) => call.prog === 'sleep').map((call) => call.args.join(' ')),
        'nessun sleep durante l’attesa del blocco',
      ).toEqual([]);
    });

    it('FON-006: durante un «backup» che tiene $DC_ROOT/dc.lock il rilascio aspetta, e la sua prima chiamata a docker arriva dopo che il backup ha lasciato il blocco', async () => {
      await holdLock(`echo pronto; /bin/sleep 2; printf rilasciato > ${sh(state('rilasciato'))}`);
      const run = runDeploy({ vars: { DEPLOY_LOCK_NOTICE: '1' } });
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.docker.length).toBeGreaterThan(0);
      expect(run.docker.filter((d) => d.released !== 'si')).toEqual([]);
    });

    it('FON-006: all’avvio, dopo il blocco, rimette infra.prec al posto di una infra/ mancante e toglie infra.nuova e .env.nuovo rimasti da un rilascio interrotto fra le due rinomine', () => {
      const fx = envFixture();
      removeLine(fx, 'caddy.env', 'CF_API_TOKEN');
      writeEnvFiles(fx);
      const before = serverTree();
      leaveInterruptedSwap();
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(3);
      expect(run.docker[0]?.state, 'lo stato alla prima chiamata a docker').toBe(
        'infra=vecchia nuova=assente prec=assente env.nuovo=no env.prec=no annidate=no',
      );
      expect(serverTree()).toEqual(before);
    });

    it.each(interrupted)(
      'FON-006: dopo un rilascio interrotto $label, alla prima chiamata a docker infra/ e .env sono della stessa versione ($outcome), rimessi a posto nell’ordine (infra.prec prima di .env.prec), e non resta nessun avanzo',
      ({ leftovers, leave, infra, env, restores }) => {
        // Il rilascio si ferma con 3 (una riga mancante in caddy.env) prima di Compose: DC_ROOT resta com'è dopo il recupero.
        const fx = envFixture();
        removeLine(fx, 'caddy.env', 'CF_API_TOKEN');
        writeEnvFiles(fx);
        const expected = leave();
        const run = runDeploy();
        expect(run.status, run.stdout + run.stderr).toBe(3);
        expect(
          { state: run.docker[0]?.state, env: run.docker[0]?.envText },
          `la infra/, gli avanzi e il .env alla prima chiamata a docker, dopo gli avanzi «${leftovers}»`,
        ).toEqual({ state: `infra=${infra} ${CLEAN}`, env });
        // Come nel ripristino: infra.prec torna per prima e .env.prec per ultimo, con mv (una rinomina, mai una copia).
        const firstDocker = run.calls.findIndex((call) => call.prog === 'docker');
        const restored = renames(run.calls)
          .filter((move) => move.index < firstDocker)
          .map((move) => move.paths.join(' -> '))
          .filter((move) => move === INFRA_BACK || move === ENV_BACK);
        expect(
          restores,
          `le rinomine del recupero, nell'ordine: ${restored.join('; ') || 'nessuna'}, dopo gli avanzi «${leftovers}»`,
        ).toContainEqual(restored);
        expect(
          composeCalls(run).map((d) => d.sub.join(' ')),
          'il recupero senza comandi di Compose',
        ).toEqual([]);
        expect(serverTree(), `DC_ROOT rimesso a posto, senza avanzi, dopo «${leftovers}»`).toEqual(expected);
      },
    );

    it('FON-006: il recupero all’avvio viene dopo la presa del blocco: finché un altro processo tiene il blocco, gli avanzi di un rilascio interrotto restano come sono', async () => {
      const fx = envFixture();
      removeLine(fx, 'caddy.env', 'CF_API_TOKEN');
      writeEnvFiles(fx);
      const before = serverTree();
      leaveInterruptedSwap();
      // Chi tiene il blocco aspetta che deploy.sh scriva «aspetto il blocco» nel registro (al più 10 s), così guarda gli
      // avanzi mentre deploy.sh aspetta; poi lascia il blocco. Si controlla l'ordine, non la durata.
      const leftovers = [
        `[ ! -e ${sh(join(serverDir, 'infra'))} ]`,
        `[ -d ${sh(join(serverDir, 'infra.prec'))} ]`,
        `[ -d ${sh(join(serverDir, 'infra.nuova'))} ]`,
        `[ -f ${sh(join(serverDir, '.env.nuovo'))} ]`,
      ].join(' && ');
      await holdLock(
        [
          'echo pronto',
          'i=0',
          `while ! grep -qs 'aspetto il blocco' ${sh(logDir())}/deploy-*.log && [ "$i" -lt 200 ]; do /bin/sleep 0.05; i=$((i + 1)); done`,
          `if ${leftovers}; then printf intatti > ${sh(state('avanzi-durante-attesa'))}; fi`,
        ].join('; '),
      );
      const run = runDeploy({ vars: { DEPLOY_LOCK_NOTICE: '1' } });
      expect(run.status, run.stdout + run.stderr).toBe(3);
      expect(readOptional(state('avanzi-durante-attesa')), 'gli avanzi mentre deploy.sh aspetta il blocco').toBe(
        'intatti',
      );
      expect(run.docker[0]?.state, 'lo stato alla prima chiamata a docker').toBe(
        'infra=vecchia nuova=assente prec=assente env.nuovo=no env.prec=no annidate=no',
      );
      expect(serverTree()).toEqual(before);
    });

    it('FON-006: all’avvio toglie una infra.nuova e un .env.nuovo rimasti anche con infra/ al suo posto (un rilascio interrotto durante l’estrazione): la infra/ nuova è solo quella dell’immagine', () => {
      const before = serverTree();
      writeInfra(join(serverDir, 'infra.nuova'), 'avanzo', NEW_CADDY, NEW_POSTGRES);
      writeFileSync(join(serverDir, 'infra.nuova', 'file-rimasto'), 'avanzo\n');
      writeFileSync(join(serverDir, '.env.nuovo'), 'APP_TAG=avanzo\n');
      const run = runDeploy();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.docker[0]?.state, 'lo stato alla prima chiamata a docker').toBe(
        'infra=vecchia nuova=assente prec=assente env.nuovo=no env.prec=no annidate=no',
      );
      expect(serverTree(), 'nessun file rimasto dentro la infra/ nuova').toEqual(successTree(before, NEW_ENV));
    });
  });

  describe('connessione caduta', () => {
    it('FON-006: se il client chiude l’uscita standard durante l’attesa del blocco, alla presa del blocco termina con 1 senza nessuna chiamata a docker e senza cambiare nulla; il registro finisce con «deploy.sh: fine, codice 1»', async () => {
      const holder = await holdLock();
      const before = serverTree();
      const run = startDeploy({ DEPLOY_LOCK_NOTICE: '1' });
      await waitUntil(
        () => (`${run.out.text}${run.err.text}`.includes('\n') ? true : undefined),
        10_000,
        'la prima riga di deploy.sh',
      );
      await closeStdout(run);
      killGroup(holder.child);
      const result = await finish(run, { closedStdout: true });
      expect(result.status).toBe(1);
      expect(result.docker).toEqual([]);
      expect(serverTree()).toEqual(before);
      expect(splitLines(result.log ?? '').at(-1)).toBe(finalLine(1));
    });

    it('FON-006: se il client chiude l’uscita standard dopo «blocco preso» e prima della riga dello scambio, termina con 1 senza Compose e senza cambiare nulla (infra.nuova tolta)', async () => {
      setGate('login');
      const before = serverTree();
      const run = startDeploy();
      await waitUntil(() => hasStdoutLine(run, LOCK_TAKEN), 10_000, 'la riga «blocco preso»');
      await closeStdout(run);
      openGate();
      const result = await finish(run, { closedStdout: true });
      expectUntouched(result, before);
    });

    it('FON-006: se il client chiude l’uscita standard subito dopo la riga dello scambio, il rilascio arriva in fondo (uscita 0, .env nuovo) e il registro finisce con «deploy.sh: fine, codice 0»', async () => {
      setGate('compose-pull');
      const run = startDeploy();
      await waitUntil(() => hasStdoutLine(run, SWAP_LINE), 10_000, 'la riga dello scambio');
      await closeStdout(run);
      openGate();
      const result = await finish(run, { closedStdout: true });
      expect(result.status).toBe(0);
      expect(result.steps).toEqual(happySteps('test'));
      expect(readFileSync(join(serverDir, '.env'), 'utf8')).toBe(NEW_ENV);
      expect(splitLines(result.log ?? '').at(-1)).toBe(finalLine(0));
    });

    it('FON-006: se il client chiude l’uscita standard dopo la riga dello scambio e poi la salute non è quella giusta, il ripristino arriva in fondo (uscita 1)', async () => {
      setGate('compose-pull');
      setHealth([{ code: '503', body: healthBody(SHA, 'error') }]);
      const before = serverTree();
      const run = startDeploy({ DEPLOY_HEALTH_ATTEMPTS: '2' });
      await waitUntil(() => hasStdoutLine(run, SWAP_LINE), 10_000, 'la riga dello scambio');
      await closeStdout(run);
      openGate();
      const result = await finish(run, { closedStdout: true });
      expectRolledBack(result, before);
      expect(splitLines(result.log ?? '').at(-1)).toBe(finalLine(1));
    });

    it('FON-006: ignora HUP e PIPE: con SIGHUP e SIGPIPE mandati a deploy.sh durante il rilascio arriva in fondo con 0', async () => {
      setGate('compose-pull');
      const run = startDeploy();
      await waitUntil(() => hasStdoutLine(run, SWAP_LINE), 10_000, 'la riga dello scambio');
      const pid = run.child.pid ?? 0;
      process.kill(pid, 'SIGHUP');
      process.kill(pid, 'SIGPIPE');
      await sleepMs(300);
      openGate();
      const result = await finish(run, { closedStdout: false });
      expect(result.status).toBe(0);
      expect(readFileSync(join(serverDir, '.env'), 'utf8')).toBe(NEW_ENV);
    });
  });
});

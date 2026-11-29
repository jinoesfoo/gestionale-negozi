import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// La prova della chiave di Brevo dai server (01, FON-T07b, note del piano, «infra/scripts/check-brevo-api.sh» e «File
// di ambiente dei server»; FON-T10, nota (15)): prima che parta il worker, infra/scripts/check-brevo-api.sh esegue una
// volta `"$DC" run --rm --no-deps -T worker node -e "$PROGRAM"` (DC assente o vuota: /srv/app/dc). PROGRAM è un
// programma JavaScript fisso: nel container usa e getta del worker legge EMAIL_API_KEY di worker.env, fa una sola
// richiesta a Brevo che non può inviare niente (POST /v3/smtp/email con il corpo {}: esito del [VERIFICA]
// nell'intestazione dello script) e stampa un token; lo script stampa solo la riga fissa di quel token, «riuscito: …»
// con l'uscita 0 o «fallito: …» con l'uscita 1. Nient'altro arriva all'uscita o agli errori (00 §4.2): né la chiave,
// né la risposta di Brevo, né i messaggi di Compose o di node.
//
// Due livelli:
// - lo script, con un dc finto che registra gli argomenti e lo standard input e risponde con l'uscita, gli errori e il
//   codice scelti dal caso;
// - il programma vero, preso dalla chiamata, che un secondo dc finto esegue con il node locale in una cartella con il
//   package.json di tipo module (come /app nell'immagine) e un modulo precaricato (--import): il modulo sostituisce
//   fetch con un finto che registra la richiesta e risponde come Brevo nel caso (oppure fallisce, non risponde, o
//   perde il corpo dopo le intestazioni), registra il tempo massimo chiesto ad AbortSignal.timeout e fa fallire ogni
//   connessione vera.
// L'ordine dei controlli di Brevo (chiave, IP e permesso prima del corpo) è l'ipotesi scritta nello script: queste
// prove non la possono verificare. Si prova una volta sul server di test (lista di controllo): la prima esecuzione,
// prima che i suoi IP siano autorizzati, deve dire che l'IP non è autorizzato; la seconda, dopo, «riuscito». Mai
// docker, ssh o rete veri; la chiave e le risposte sono finte, con VALORE-PROVA.

const SCRIPT = fileURLToPath(new URL('../../../infra/scripts/check-brevo-api.sh', import.meta.url));
/** Il dc dei server, usato quando DC manca o è vuota: qui non esiste, quindi la chiamata fallisce con 127. */
const DEFAULT_DC = '/srv/app/dc';
/** Gli argomenti dell'unica chiamata a "$DC", prima del programma. */
const DC_PREFIX = ['run', '--rm', '--no-deps', '-T', 'worker', 'node', '-e'];
/** L'invio del worker (src/server/email/brevo.ts): la richiesta scelta nel [VERIFICA]. */
const SEND_URL = 'https://api.brevo.com/v3/smtp/email';
const TIMEOUT_MS = 10_000;

const OK =
  'riuscito: Brevo accetta la chiave di worker.env da questo server (IP autorizzato, permesso delle email transazionali)';
const IP_NOT_AUTHORISED =
  "fallito: Brevo rifiuta l'IP di questo server (401): aggiungere l'IPv4 e l'IPv6 del server in «Security» → «Authorised IPs»";
const KEY_NOT_VALID =
  'fallito: Brevo non riconosce la chiave EMAIL_API_KEY di worker.env (401): ricopiarla intera, oppure crearne una nuova per questo server';
const PERMISSION_MISSING =
  'fallito: la chiave EMAIL_API_KEY di worker.env non può inviare (403): la chiave deve avere il permesso delle email transazionali, non solo la lettura';
const KEY_MISSING = 'fallito: EMAIL_API_KEY manca in worker.env o è un segnaposto: nessuna richiesta a Brevo';
const NETWORK =
  'fallito: Brevo non raggiungibile dal container del worker (rete, DNS o nessuna risposta entro 10 secondi)';
const UNRECOGNISED = 'fallito: risposta non riconosciuta';
const unexpected = (code: string) => `fallito: risposta inattesa di Brevo, codice ${code}`;
const composeFailed = (status: number) => `fallito: docker compose terminato con codice ${status}`;

/** I token del programma, con la riga dello script e il suo codice di uscita. */
const TOKEN_LINES = [
  { token: 'ok', line: OK, status: 0 },
  { token: 'ip-non-autorizzato', line: IP_NOT_AUTHORISED, status: 1 },
  { token: 'chiave-non-valida', line: KEY_NOT_VALID, status: 1 },
  { token: 'permesso-mancante', line: PERMISSION_MISSING, status: 1 },
  { token: 'chiave-assente', line: KEY_MISSING, status: 1 },
  { token: 'rete', line: NETWORK, status: 1 },
];

/** Il segno dei valori che non devono mai arrivare all'uscita: la chiave, i messaggi di Brevo, host e indirizzi. */
const LEAK_MARK = 'VALORE-PROVA';
/** La chiave finta di worker.env (non ha la forma di una chiave di Brevo). */
const API_KEY = 'VALORE-PROVA-chiave-brevo-del-server';
/** Un altro segreto di worker.env, nell'ambiente del container: il programma non lo legge e non lo manda. */
const DATABASE_URL = 'postgres://app_worker:VALORE-PROVA-PASSWORD@postgres:5432/app';
/**
 * Quello che lo script trova sul suo standard input: il container non lo deve ricevere. Arriva da un file, non da una
 * pipe: lo script non lo legge, e una scrittura in una pipe già chiusa (EPIPE) farebbe fallire la prova a caso.
 */
const STDIN_TEXT = 'VALORE-PROVA-STANDARD-INPUT\n';

/** Il rifiuto di Brevo per un IP che l'account non conosce (FON-T10, nota (15)), con un indirizzo di documentazione. */
const IP_REFUSAL =
  'We have detected you are using an unrecognised IP address 203.0.113.7 (VALORE-PROVA-IP). If you performed this ' +
  'action make sure to add the new IP address in this link: https://app.brevo.com/security/authorised_ips';
const brevoError = (code: string, message: string) => JSON.stringify({ code, message });

/** Righe dell'uscita dopo la prima: un segreto, un rifiuto di Brevo, un altro token. */
const STDOUT_NOISE = ['VALORE-PROVA-CHIAVE-BREVO', brevoError('unauthorized', IP_REFUSAL), 'ok']
  .map((line) => `${line}\n`)
  .join('');
/** Errori di Compose e di node. */
const STDERR_NOISE = [
  ' Container app-worker-run-1  Creating',
  'time="2026-11-26T10:00:00Z" level=warning msg="host VALORE-PROVA-HOST non raggiungibile"',
  'TypeError: fetch failed: VALORE-PROVA-CHIAVE-BREVO',
  `Error: ${IP_REFUSAL}`,
]
  .map((line) => `${line}\n`)
  .join('');

/** La risposta del dc finto: uscita, errori e codice di uscita. */
interface Answer {
  stdout?: string;
  stderr?: string;
  status?: number;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  /** Gli argomenti di ogni chiamata ai dc finti. */
  dcCalls: string[][];
  /** Lo standard input ricevuto dal dc finto. */
  dcStdin: string;
  /** Gli argomenti di ogni chiamata al docker finto (nessuna, sempre). */
  dockerCalls: string[][];
}

/** Come risponde il fetch finto del programma. */
type FetchAnswer =
  | { kind: 'response'; status: number; body?: string | null; headers?: Record<string, string> }
  | { kind: 'broken-body'; status: number }
  | { kind: 'body-lost'; status: number; error: 'TimeoutError' | 'AbortError' | 'terminated' }
  | { kind: 'throw' | 'abort' | 'timeout-error' | 'hang' | 'silent' | 'unreadable' };

interface FetchRecord {
  type: 'fetch';
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
  redirect: string | null;
  /** Il segnale passato a fetch è quello restituito da AbortSignal.timeout. */
  timeoutSignal: boolean;
}
type LogEntry = FetchRecord | { type: 'timeout'; ms: number } | { type: 'abort'; reason: string | null };

interface ProgramRun extends Run {
  /** L'uscita e gli errori di node, prima di passare dallo script. */
  nodeStdout: string;
  nodeStderr: string;
  /** Le richieste, i tempi massimi chiesti e le interruzioni registrati dal modulo precaricato. */
  log: LogEntry[];
}

let root: string;
let binDir: string;
let appDir: string;
let fakeDc: string;
let nodeDc: string;
/** La TMPDIR dello script: una cartella nuova e vuota (mkdtemp) a ogni prova, che lo script non deve toccare. */
let checkTmp: string;

/** Una parola per sh, tra apici singoli. */
const sh = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * Il dc finto delle prove dello script: aggiunge in dc-calls una registrazione per chiamata (ogni argomento chiuso da
 * \x1f, la registrazione chiusa da \x1e), salva lo standard input in dc-stdin, annota in tmp-durante cosa c'è in
 * checkTmp mentre gira, scrive dc-stderr sugli errori e poi dc-stdout sull'uscita (come Compose, che scrive le sue
 * righe prima di quelle del container) ed esce con il codice scritto in dc-status.
 */
function fakeDcScript(): string {
  const file = (name: string) => sh(join(root, name));
  return [
    '#!/bin/sh',
    `for a in "$@"; do printf '%s\\037' "$a"; done >> ${file('dc-calls')}`,
    `printf '\\036' >> ${file('dc-calls')}`,
    `cat > ${file('dc-stdin')}`,
    `ls -A ${sh(checkTmp)} > ${file('tmp-durante')}`,
    `cat ${file('dc-stderr')} >&2`,
    `cat ${file('dc-stdout')}`,
    `exit "$(cat ${file('dc-status')})"`,
    '',
  ].join('\n');
}

/**
 * Il dc finto delle prove del programma: registra la chiamata come l'altro, poi, come Compose con il comando dopo il
 * nome del servizio, esegue `node -e <programma>` con il node locale, nella cartella dell'app finta e con il modulo
 * precaricato; salva l'uscita e gli errori di node, li passa allo script ed esce con il codice di node.
 */
function nodeDcScript(): string {
  const file = (name: string) => sh(join(root, name));
  const preloadUrl = pathToFileURL(join(root, 'preload.mjs')).href;
  return [
    '#!/bin/sh',
    `for a in "$@"; do printf '%s\\037' "$a"; done >> ${file('dc-calls')}`,
    `printf '\\036' >> ${file('dc-calls')}`,
    `cat > ${file('dc-stdin')}`,
    'if [ "$#" -ne 8 ] || [ "$6" != node ]; then exit 97; fi',
    'shift 6',
    `cd ${sh(appDir)} || exit 96`,
    `${sh(process.execPath)} --import ${sh(preloadUrl)} "$@" > ${file('node-stdout')} 2> ${file('node-stderr')} < /dev/null`,
    'status=$?',
    `cat ${file('node-stdout')}`,
    `cat ${file('node-stderr')} >&2`,
    'exit "$status"',
    '',
  ].join('\n');
}

/** Il docker finto: registra la chiamata come il dc finto ed esce con 99. Lo script non lo deve mai chiamare. */
function fakeDockerScript(): string {
  const calls = sh(join(root, 'docker-calls'));
  return [
    '#!/bin/sh',
    `for a in "$@"; do printf '%s\\037' "$a"; done >> ${calls}`,
    `printf '\\036' >> ${calls}`,
    'exit 99',
    '',
  ].join('\n');
}

/**
 * Il modulo precaricato nel node delle prove del programma, dopo le due costanti LOG (il file del registro) e ANSWER
 * (la risposta del caso). Registra ogni richiesta, il tempo massimo chiesto ad AbortSignal.timeout e l'interruzione
 * della richiesta; ogni connessione vera fallisce.
 */
const PRELOAD_CODE = String.raw`
import { appendFileSync } from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';

const record = (entry) => appendFileSync(LOG, JSON.stringify(entry) + '\n');

// Mai rete vera: ogni connessione TCP o TLS fallisce, anche fuori da fetch.
net.Socket.prototype.connect = function () {
  throw new Error('connessione vietata nella prova');
};
tls.connect = function () {
  throw new Error('connessione vietata nella prova');
};

// Il tempo massimo chiesto dal programma si registra; senza risposta (hang) scade dopo 100 ms invece che dopo 10 s.
const timeoutSignals = new WeakSet();
const realTimeout = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = (ms) => {
  record({ type: 'timeout', ms });
  const signal = realTimeout(ANSWER.kind === 'hang' ? 100 : ms);
  timeoutSignals.add(signal);
  return signal;
};

globalThis.fetch = async (input, init = {}) => {
  record({
    type: 'fetch',
    url: String(input),
    method: init.method ?? 'GET',
    headers: Object.fromEntries(new Headers(init.headers).entries()),
    body: typeof init.body === 'string' ? init.body : init.body === undefined ? null : '(corpo non testuale)',
    redirect: init.redirect ?? null,
    timeoutSignal: timeoutSignals.has(init.signal),
  });
  switch (ANSWER.kind) {
    case 'response':
      return new Response(ANSWER.body ?? null, { status: ANSWER.status, headers: ANSWER.headers ?? {} });
    case 'broken-body':
      // Le intestazioni arrivano, poi il flusso del corpo si interrompe con un errore qualunque.
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('VALORE-PROVA-CORPO-INTERROTTO'));
          },
        }),
        { status: ANSWER.status },
      );
    case 'body-lost':
      // Le intestazioni arrivano, il corpo no: text(), json() e ogni altra lettura del corpo falliscono con l'errore
      // del caso, come fa fetch quando il tempo massimo scade (TimeoutError) o la richiesta è interrotta (AbortError)
      // mentre il corpo arriva, o quando la connessione si chiude a metà del corpo (TypeError «terminated», con la
      // causa del socket).
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(
              ANSWER.error === 'terminated'
                ? new TypeError('terminated', { cause: new Error('VALORE-PROVA-other side closed') })
                : new DOMException('VALORE-PROVA-CORPO-PERSO', ANSWER.error),
            );
          },
        }),
        { status: ANSWER.status },
      );
    case 'unreadable':
      return {
        get status() {
          throw new Error('VALORE-PROVA-RISPOSTA-ILLEGGIBILE');
        },
        text: async () => '',
      };
    case 'throw':
      throw new TypeError('fetch failed: getaddrinfo ENOTFOUND VALORE-PROVA-HOST', {
        cause: new Error('VALORE-PROVA-CAUSA'),
      });
    case 'abort':
      throw new DOMException('VALORE-PROVA-RICHIESTA-INTERROTTA', 'AbortError');
    case 'timeout-error':
      throw new DOMException('VALORE-PROVA-TEMPO-SCADUTO', 'TimeoutError');
    case 'silent':
      return new Promise(() => {});
    case 'hang':
      return new Promise((resolve, reject) => {
        // Se il programma non passasse il segnale a fetch, dopo 3 secondi arriverebbe un 400: la prova se ne accorge.
        const fallback = setTimeout(
          () => resolve(new Response(JSON.stringify({ code: 'missing_parameter' }), { status: 400 })),
          3000,
        );
        init.signal?.addEventListener('abort', () => {
          clearTimeout(fallback);
          record({ type: 'abort', reason: init.signal.reason?.name ?? null });
          reject(init.signal.reason);
        });
      });
    default:
      throw new Error('caso sconosciuto');
  }
};
`;

function preloadSource(answer: FetchAnswer): string {
  return [
    `const LOG = ${JSON.stringify(join(root, 'fetch-log'))};`,
    `const ANSWER = ${JSON.stringify(answer)};`,
    PRELOAD_CODE,
  ].join('\n');
}

function respond({ stdout = '', stderr = '', status = 0 }: Answer): void {
  writeFileSync(join(root, 'dc-stdout'), stdout);
  writeFileSync(join(root, 'dc-stderr'), stderr);
  writeFileSync(join(root, 'dc-status'), String(status));
}

function readText(name: string): string {
  const file = join(root, name);
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

function readCalls(name: string): string[][] {
  return readText(name)
    .split('\x1e')
    .slice(0, -1)
    .map((record) => record.split('\x1f').slice(0, -1));
}

function readLog(): LogEntry[] {
  return readText('fetch-log')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as LogEntry);
}

const fetchesOf = (log: LogEntry[]) => log.filter((entry): entry is FetchRecord => entry.type === 'fetch');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fon-t07b-check-brevo-'));
  binDir = join(root, 'bin');
  appDir = join(root, 'app');
  checkTmp = mkdtempSync(join(root, 'tmpdir-'));
  fakeDc = join(root, 'dc');
  nodeDc = join(root, 'dc-node');
  mkdirSync(binDir);
  mkdirSync(appDir);
  writeFileSync(join(root, 'stdin'), STDIN_TEXT);
  // Come /app nell'immagine (Dockerfile): il package.json dell'app è di tipo module.
  writeFileSync(join(appDir, 'package.json'), '{ "type": "module" }\n');
  writeFileSync(fakeDc, fakeDcScript());
  chmodSync(fakeDc, 0o755);
  writeFileSync(nodeDc, nodeDcScript());
  chmodSync(nodeDc, 0o755);
  writeFileSync(join(binDir, 'docker'), fakeDockerScript());
  chmodSync(join(binDir, 'docker'), 0o755);
  respond({});
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Esegue lo script con `bash`, come sui server; `vars` sono le variabili del caso (di solito DC, un dc finto). */
function runCheck(vars: Record<string, string> = { DC: fakeDc }): Run {
  const childEnv: Record<string, string> = { PATH: `${binDir}:/usr/bin:/bin`, TMPDIR: checkTmp, ...vars };
  // Lo standard input è il file con STDIN_TEXT, aperto qui (niente input: di spawnSync, che scrive in una pipe).
  const stdin = openSync(join(root, 'stdin'), 'r');
  try {
    const result = spawnSync('bash', [SCRIPT], {
      // Nella cartella temporanea: un file lasciato nella cartella corrente non finisce nel repository.
      cwd: root,
      // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
      env: childEnv as NodeJS.ProcessEnv,
      stdio: [stdin, 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 15_000,
    });
    if (result.error) throw result.error;
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      dcCalls: readCalls('dc-calls'),
      dcStdin: readText('dc-stdin'),
      dockerCalls: readCalls('docker-calls'),
    };
  } finally {
    closeSync(stdin);
  }
}

/**
 * Esegue lo script con il dc finto che esegue il programma: nel container c'è EMAIL_API_KEY (se `key` non è undefined)
 * e un altro segreto di worker.env; fetch risponde come dice `answer`.
 */
function runProgram(answer: FetchAnswer, key: string | undefined): ProgramRun {
  writeFileSync(join(root, 'preload.mjs'), preloadSource(answer));
  const vars: Record<string, string> = { DC: nodeDc, DATABASE_URL };
  if (key !== undefined) vars.EMAIL_API_KEY = key;
  const run = runCheck(vars);
  return { ...run, nodeStdout: readText('node-stdout'), nodeStderr: readText('node-stderr'), log: readLog() };
}

/** "$DC" è chiamato una volta, con DC_PREFIX e il programma, con lo standard input vuoto; docker mai. */
function expectOneCall(run: Run): void {
  expect(run.dcCalls).toHaveLength(1);
  const call = run.dcCalls[0] ?? [];
  expect(call.slice(0, DC_PREFIX.length)).toEqual(DC_PREFIX);
  expect(call).toHaveLength(DC_PREFIX.length + 1);
  expect(call[DC_PREFIX.length]?.trim()).not.toBe('');
  expect(run.dcStdin).toBe('');
  expect(run.dockerCalls).toEqual([]);
}

/** L'uscita è esattamente `lines`, gli errori sono vuoti, il codice è `status` e la chiamata è quella attesa. */
function expectResult(run: Run, status: number, lines: string[]): void {
  expect(run.stdout).toBe(lines.map((line) => `${line}\n`).join(''));
  expect(run.stderr).toBe('');
  expect(run.status).toBe(status);
  expectOneCall(run);
}

/** I campi con cui una richiesta a Brevo avrebbe un destinatario, un mittente o un contenuto da inviare. */
const SENDING_FIELDS = [
  'to',
  'cc',
  'bcc',
  'sender',
  'replyTo',
  'subject',
  'htmlContent',
  'textContent',
  'templateId',
  'messageVersions',
  'params',
  'attachment',
  'headers',
  'batchId',
  'scheduledAt',
];

/** Una sola richiesta, l'invio del worker con la chiave del container e il corpo {}: niente che si possa inviare. */
function expectSendProbe(run: ProgramRun, key: string): void {
  const fetches = fetchesOf(run.log);
  expect(fetches).toHaveLength(1);
  const [request] = fetches;
  expect(request?.url).toBe(SEND_URL);
  expect(request?.method).toBe('POST');
  expect(request?.headers).toEqual({
    'api-key': key,
    accept: 'application/json',
    'content-type': 'application/json',
  });
  // Un rinvio non si segue: la chiave non va a un altro indirizzo.
  expect(request?.redirect).toBe('manual');
  // Il tempo massimo è quello di AbortSignal.timeout(10000), passato a fetch.
  expect(request?.timeoutSignal).toBe(true);
  expect(run.log.filter((entry) => entry.type === 'timeout')).toEqual([{ type: 'timeout', ms: TIMEOUT_MS }]);
  const body = JSON.parse(request?.body ?? 'null') as unknown;
  expect(body).toEqual({});
  for (const field of SENDING_FIELDS) expect(body).not.toHaveProperty(field);
}

/**
 * Né la chiave né un altro valore con VALORE-PROVA (la risposta di Brevo, i messaggi d'errore, l'altro segreto del
 * container) arrivano all'uscita o agli errori, dello script o di node, o agli argomenti di "$DC". Le chiavi segreto
 * hanno VALORE-PROVA; «placeholder» e «CAMBIA» no, perché il programma le nomina.
 */
function expectNoLeak(run: ProgramRun, key: string | undefined): void {
  const secrets = key?.includes(LEAK_MARK) ? [LEAK_MARK, key] : [LEAK_MARK];
  for (const text of [run.stdout, run.stderr, run.nodeStdout, run.nodeStderr, JSON.stringify(run.dcCalls)]) {
    for (const secret of secrets) expect(text).not.toContain(secret);
  }
}

/** Il programma stampa solo `token`, lo script solo `line` con il codice `status`. */
function expectToken(run: ProgramRun, token: string, line: string, status: number): void {
  expect(run.nodeStdout).toBe(`${token}\n`);
  expect(run.nodeStderr).toBe('');
  expectResult(run, status, [line]);
}

function expectNoDefaultDc(): void {
  expect(existsSync(DEFAULT_DC), `${DEFAULT_DC} esiste su questo computer: la prova chiamerebbe il dc vero`).toBe(
    false,
  );
}

/** Vero se `locale -a` elenca la località `name` (per esempio en_US.utf8, scritta anche en_US.UTF-8). */
function localeInstalled(name: string): boolean {
  const result = spawnSync('locale', ['-a'], { encoding: 'utf8' });
  if (result.error !== undefined || result.status !== 0) return false;
  const normalise = (locale: string) => locale.trim().toLowerCase().replace('utf-8', 'utf8');
  return result.stdout.split('\n').some((locale) => normalise(locale) === normalise(name));
}

/** Vero se con LC_ALL=en_US.UTF-8 l'espressione [0-9] di bash vale anche per le cifre arabo-indiane (٥٠٠). */
function bashDigitsNotOnlyAscii(): boolean {
  // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
  const env: Record<string, string | undefined> = { LC_ALL: 'en_US.UTF-8', PATH: process.env.PATH };
  return spawnSync('bash', ['-c', '[[ ٥٠٠ =~ ^[0-9]{3}$ ]]'], { env: env as NodeJS.ProcessEnv }).status === 0;
}

/**
 * Con LC_ALL=en_US.UTF-8 l'espressione [0-9] di bash può valere anche per le cifre arabo-indiane (٥٠٠); con LC_ALL=C
 * vale solo per le cifre ASCII. La prova di export LC_ALL=C gira solo dove la località c'è e lo fa davvero: altrove
 * passerebbe anche senza export LC_ALL=C, quindi si salta.
 */
const EN_US_UTF8_INSTALLED = localeInstalled('en_US.utf8');
const EN_US_UTF8_DIGITS_NOT_ONLY_ASCII = bashDigitsNotOnlyAscii();

describe('prova della chiave di Brevo dai server (infra/scripts/check-brevo-api.sh): lo script', () => {
  it('01§Variabili d’ambiente: è uno script bash eseguibile', () => {
    expect(statSync(SCRIPT).mode & 0o111).not.toBe(0);
    expect(['#!/usr/bin/env bash', '#!/bin/bash']).toContain(readFileSync(SCRIPT, 'utf8').split('\n')[0]);
  });

  it('01§Variabili d’ambiente: chiama una volta sola "$DC" run --rm --no-deps -T worker node -e <programma>, con lo standard input da /dev/null, mai docker', () => {
    respond({ stdout: 'ok\n' });
    const run = runCheck();
    expectOneCall(run);
    expect(run.status).toBe(0);
  });

  it.each(TOKEN_LINES)(
    '01§Variabili d’ambiente: prima riga «$token»: stampa solo la sua riga fissa ed esce con $status, anche con altre righe sull’uscita e con gli errori di Compose',
    ({ token, line, status }) => {
      respond({ stdout: `${token}\n${STDOUT_NOISE}`, stderr: STDERR_NOISE });
      expectResult(runCheck(), status, [line]);
    },
  );

  it.each(TOKEN_LINES)(
    '01§Variabili d’ambiente: «$token» senza a capo finale vale come la riga «$token»',
    ({ token, line, status }) => {
      respond({ stdout: token });
      expectResult(runCheck(), status, [line]);
    },
  );

  it.each(
    ['000', '201', '202', '302', '400', '402', '403', '404', '429', '500', '503', '999'].map((code) => ({ code })),
  )(
    '01§Variabili d’ambiente: prima riga «inattesa-$code»: stampa solo «fallito: risposta inattesa di Brevo, codice $code» ed esce con 1',
    ({ code }) => {
      respond({ stdout: `inattesa-${code}\n${STDOUT_NOISE}`, stderr: STDERR_NOISE });
      expectResult(runCheck(), 1, [unexpected(code)]);
    },
  );

  it.each([
    { label: 'uscita vuota', stdout: '' },
    { label: 'prima riga vuota', stdout: '\nok\n' },
    { label: 'una riga prima del token', stdout: 'avviso di node\nok\n' },
    { label: 'maiuscole', stdout: 'OK\n' },
    { label: 'spazio dopo', stdout: 'ok \n' },
    { label: 'spazio prima', stdout: ' ok\n' },
    { label: 'ritorno a capo di un terminale', stdout: 'ok\r\n' },
    { label: 'parola più lunga', stdout: 'okay\n' },
    { label: 'token seguito da un valore', stdout: 'ok: VALORE-PROVA-CHIAVE\n' },
    { label: 'due token', stdout: 'ok ok\n' },
    { label: 'riga dello script al posto del token', stdout: `${OK}\n` },
    { label: 'ip-non-autorizzato con uno spazio', stdout: 'ip-non-autorizzato \n' },
    { label: 'token in maiuscolo', stdout: 'IP-NON-AUTORIZZATO\n' },
    { label: 'trattino basso', stdout: 'permesso_mancante\n' },
    { label: 'spazio al posto del trattino', stdout: 'chiave assente\n' },
    { label: 'chiave-non-valida seguito dal messaggio', stdout: 'chiave-non-valida: Key not found VALORE-PROVA\n' },
    { label: 'rete con un carattere in più', stdout: 'rete2\n' },
    { label: 'inattesa senza codice', stdout: 'inattesa-\n' },
    { label: 'inattesa con due cifre', stdout: 'inattesa-50\n' },
    { label: 'inattesa con quattro cifre', stdout: 'inattesa-5000\n' },
    { label: 'inattesa con lettere', stdout: 'inattesa-abc\n' },
    { label: 'inattesa con una lettera fra le cifre', stdout: 'inattesa-5x0\n' },
    { label: 'inattesa con il segno meno', stdout: 'inattesa--500\n' },
    { label: 'inattesa con uno spazio dopo', stdout: 'inattesa-500 \n' },
    { label: 'inattesa seguita dal corpo', stdout: 'inattesa-500 VALORE-PROVA-CORPO\n' },
    { label: 'inattesa con lo spazio', stdout: 'inattesa 500\n' },
    { label: 'Inattesa maiuscola', stdout: 'Inattesa-500\n' },
    { label: 'inattesa con cifre non ASCII', stdout: 'inattesa-٥٠٠\n' },
  ])(
    '01§Variabili d’ambiente: prima riga non riconosciuta ($label): stampa solo «fallito: risposta non riconosciuta» ed esce con 1',
    ({ stdout }) => {
      respond({ stdout, stderr: STDERR_NOISE });
      expectResult(runCheck(), 1, [UNRECOGNISED]);
    },
  );

  it.skipIf(!EN_US_UTF8_INSTALLED || !EN_US_UTF8_DIGITS_NOT_ONLY_ASCII)(
    '01§Variabili d’ambiente: prima riga «inattesa-٥٠٠» con LC_ALL=en_US.UTF-8 nell’ambiente, dove [0-9] di bash vale anche per le cifre arabo-indiane: lo script confronta i byte (export LC_ALL=C), stampa solo «fallito: risposta non riconosciuta» ed esce con 1',
    () => {
      respond({ stdout: 'inattesa-٥٠٠\n', stderr: STDERR_NOISE });
      expectResult(runCheck({ DC: fakeDc, LC_ALL: 'en_US.UTF-8' }), 1, [UNRECOGNISED]);
    },
  );

  it.each([1, 2, 64, 96, 97, 125, 126, 127, 130, 137, 255].map((status) => ({ status })))(
    '01§Variabili d’ambiente: uscita $status di Compose: solo «fallito: docker compose terminato con codice $status», anche con «ok» sull’uscita, uscita 1',
    ({ status }) => {
      respond({ stdout: 'ok\n', stderr: STDERR_NOISE, status });
      expectResult(runCheck(), 1, [composeFailed(status)]);
    },
  );

  it.each<{ label: string; vars: Record<string, string> }>([
    { label: 'senza DC', vars: {} },
    { label: 'con DC vuota', vars: { DC: '' } },
  ])(
    '01§Variabili d’ambiente: $label usa /srv/app/dc, che qui non esiste: solo «fallito: docker compose terminato con codice 127», uscita 1, nessun messaggio della shell',
    ({ vars }) => {
      expectNoDefaultDc();
      respond({ stdout: 'ok\n' });
      const run = runCheck(vars);
      expect(run.stdout).toBe(`${composeFailed(127)}\n`);
      expect(run.stderr).toBe('');
      expect(run.status).toBe(1);
      expect(run.dcCalls).toEqual([]);
      expect(run.dockerCalls).toEqual([]);
      expect(readdirSync(checkTmp)).toEqual([]);
    },
  );

  it('01§Variabili d’ambiente: DC assente o vuota vale /srv/app/dc: lo script assegna DC="${DC:-/srv/app/dc}"', () => {
    // Con DC vuota anche `${DC-/srv/app/dc}` (senza i due punti) fallisce con 127, perché esegue un comando vuoto, e lo
    // script non stampa i messaggi della shell: la differenza non si vede dal comportamento, quindi si legge il testo.
    const lines = readFileSync(SCRIPT, 'utf8')
      .split('\n')
      .map((line) => line.trim());
    expect(lines).toContain('DC="${DC:-/srv/app/dc}"');
  });

  it("00§4.2: interrotto con INT o TERM, lo script esce con 130 senza stampare nulla: trap 'exit 130' INT TERM", () => {
    // Un'interruzione dall'esterno non ha un esito da mostrare: la si riconosce dal codice 130, come in
    // check-pgbackrest-repo.sh (senza la trap, con TERM bash uscirebbe con 143). Si legge il testo, come per DC:
    // una prova con un segnale vero dipenderebbe dal momento in cui il segnale arriva.
    const lines = readFileSync(SCRIPT, 'utf8')
      .split('\n')
      .map((line) => line.trim());
    expect(lines).toContain("trap 'exit 130' INT TERM");
  });

  it.each<{ label: string; answer: Answer; status: number; line: string }>([
    { label: 'chiave accettata', answer: { stdout: 'ok\n', stderr: STDERR_NOISE }, status: 0, line: OK },
    {
      label: 'uscita 1 di Compose',
      answer: { stdout: 'ok\n', stderr: STDERR_NOISE, status: 1 },
      status: 1,
      line: composeFailed(1),
    },
  ])(
    '01§Variabili d’ambiente: $label: lo script non crea niente nella sua TMPDIR, una cartella nuova e vuota, né durante la chiamata a Compose né dopo (gli errori di Compose vanno in /dev/null, non in un file)',
    ({ answer, status, line }) => {
      respond(answer);
      const run = runCheck();
      expectResult(run, status, [line]);
      // Il dc finto ha elencato la TMPDIR mentre girava: il file c'è, ed è vuoto.
      expect(readFileSync(join(root, 'tmp-durante'), 'utf8')).toBe('');
      expect(readdirSync(checkTmp)).toEqual([]);
    },
  );

  it.each<{ label: string; answer: Answer; status: number; lines: string[] }>([
    {
      label: 'chiave accettata',
      answer: { stdout: `ok\n${STDOUT_NOISE}`, stderr: STDERR_NOISE },
      status: 0,
      lines: [OK],
    },
    {
      label: 'IP non autorizzato',
      answer: { stdout: `ip-non-autorizzato\n${STDOUT_NOISE}`, stderr: STDERR_NOISE },
      status: 1,
      lines: [IP_NOT_AUTHORISED],
    },
    {
      label: 'permesso mancante',
      answer: { stdout: `permesso-mancante\n${STDOUT_NOISE}`, stderr: STDERR_NOISE },
      status: 1,
      lines: [PERMISSION_MISSING],
    },
    {
      label: 'risposta inattesa',
      answer: { stdout: `inattesa-500\n${STDOUT_NOISE}`, stderr: STDERR_NOISE },
      status: 1,
      lines: [unexpected('500')],
    },
    {
      label: 'chiave come prima riga',
      answer: { stdout: `VALORE-PROVA-CHIAVE-BREVO\nok\n${STDOUT_NOISE}`, stderr: STDERR_NOISE },
      status: 1,
      lines: [UNRECOGNISED],
    },
    {
      label: 'rifiuto di Brevo come prima riga',
      answer: { stdout: `${brevoError('unauthorized', IP_REFUSAL)}\n`, stderr: STDERR_NOISE },
      status: 1,
      lines: [UNRECOGNISED],
    },
    {
      // Un byte nullo nell'uscita catturata: neanche l'avviso della shell arriva agli errori.
      label: 'byte nullo dopo la prima riga',
      answer: { stdout: `ok\n\0VALORE-PROVA-CHIAVE-BREVO\n${STDOUT_NOISE}`, stderr: STDERR_NOISE },
      status: 0,
      lines: [OK],
    },
    {
      label: 'errore di Compose',
      answer: {
        stdout: STDOUT_NOISE,
        stderr: `Error response from daemon: Get "https://VALORE-PROVA-HOST/v2/": dial tcp: lookup VALORE-PROVA-HOST\n${STDERR_NOISE}`,
        status: 125,
      },
      status: 1,
      lines: [composeFailed(125)],
    },
  ])(
    '01§Variabili d’ambiente, 00§4.2: $label: nessuna riga del programma, di Compose o di node arriva all’uscita o agli errori',
    ({ answer, status, lines }) => {
      respond(answer);
      const run = runCheck();
      expect(run.stdout).not.toContain(LEAK_MARK);
      expect(run.stderr).not.toContain(LEAK_MARK);
      expectResult(run, status, lines);
    },
  );
});

describe('prova della chiave di Brevo dai server (infra/scripts/check-brevo-api.sh): il programma nel container del worker', () => {
  // Le etichette restano entro 40 caratteri: Vitest accorcia quelle più lunghe nel nome della prova.
  it.each<{ label: string; answer: FetchAnswer; token: string; line: string; status: number }>([
    {
      // Il corpo vuoto, rifiutato dopo i controlli di chiave, IP e permesso: l'esito atteso.
      label: '400 missing_parameter',
      answer: { kind: 'response', status: 400, body: brevoError('missing_parameter', 'to is missing') },
      token: 'ok',
      line: OK,
      status: 0,
    },
    {
      label: '400 invalid_parameter',
      answer: { kind: 'response', status: 400, body: brevoError('invalid_parameter', 'sender is invalid') },
      token: 'ok',
      line: OK,
      status: 0,
    },
    {
      label: '401 per un IP che l’account non conosce',
      answer: { kind: 'response', status: 401, body: brevoError('unauthorized', IP_REFUSAL) },
      token: 'ip-non-autorizzato',
      line: IP_NOT_AUTHORISED,
      status: 1,
    },
    {
      // Lo stesso rifiuto, scritto all'americana.
      label: '401 per un IP unrecognized',
      answer: {
        kind: 'response',
        status: 401,
        body: brevoError('unauthorized', 'unrecognized IP address 2001:db8::7 VALORE-PROVA-IP'),
      },
      token: 'ip-non-autorizzato',
      line: IP_NOT_AUTHORISED,
      status: 1,
    },
    {
      // Un IP che Brevo ha chiesto al titolare dell'account di confermare.
      label: '401 not verified (IP da confermare)',
      answer: { kind: 'response', status: 401, body: brevoError('unauthorized', 'not verified') },
      token: 'ip-non-autorizzato',
      line: IP_NOT_AUTHORISED,
      status: 1,
    },
    {
      // La dicitura riportata da wpmailsmtp.com (01, note del piano di FON-T07b, «Fonti»).
      label: '401 IP not authorized',
      answer: { kind: 'response', status: 401, body: brevoError('unauthorized', 'IP not authorized') },
      token: 'ip-non-autorizzato',
      line: IP_NOT_AUTHORISED,
      status: 1,
    },
    {
      // Solo «IP address», senza «unrecognised» né «not verified».
      label: '401 IP address',
      answer: { kind: 'response', status: 401, body: brevoError('unauthorized', 'IP address') },
      token: 'ip-non-autorizzato',
      line: IP_NOT_AUTHORISED,
      status: 1,
    },
    {
      // IP come parola, in minuscolo.
      label: '401 ip minuscolo, come parola',
      answer: { kind: 'response', status: 401, body: brevoError('unauthorized', 'unknown ip') },
      token: 'ip-non-autorizzato',
      line: IP_NOT_AUTHORISED,
      status: 1,
    },
    {
      // Il plurale, come parola.
      label: '401 IPs, come parola',
      answer: { kind: 'response', status: 401, body: brevoError('unauthorized', 'Authorised IPs only') },
      token: 'ip-non-autorizzato',
      line: IP_NOT_AUTHORISED,
      status: 1,
    },
    {
      // IPv6 e IPv4 come parole, qui e nel caso dopo.
      label: '401 IPv6 not authorised',
      answer: { kind: 'response', status: 401, body: brevoError('unauthorized', 'IPv6 not authorised') },
      token: 'ip-non-autorizzato',
      line: IP_NOT_AUTHORISED,
      status: 1,
    },
    {
      label: '401 IPv4 address not allowed',
      answer: { kind: 'response', status: 401, body: brevoError('unauthorized', 'IPv4 address not allowed') },
      token: 'ip-non-autorizzato',
      line: IP_NOT_AUTHORISED,
      status: 1,
    },
    {
      label: '401 Key not found',
      answer: { kind: 'response', status: 401, body: brevoError('unauthorized', 'Key not found') },
      token: 'chiave-non-valida',
      line: KEY_NOT_VALID,
      status: 1,
    },
    {
      label: '401 API Key is not enabled',
      answer: { kind: 'response', status: 401, body: brevoError('unauthorized', 'API Key is not enabled') },
      token: 'chiave-non-valida',
      line: KEY_NOT_VALID,
      status: 1,
    },
    {
      // ip solo dentro un'altra parola, qui e nei due casi dopo: non nomina l'IP.
      label: '401 con ip dentro «zip»',
      answer: { kind: 'response', status: 401, body: brevoError('unauthorized', 'zip') },
      token: 'chiave-non-valida',
      line: KEY_NOT_VALID,
      status: 1,
    },
    {
      label: '401 con ip dentro «recipient»',
      answer: { kind: 'response', status: 401, body: brevoError('unauthorized', 'recipient') },
      token: 'chiave-non-valida',
      line: KEY_NOT_VALID,
      status: 1,
    },
    {
      label: '401 con ip dentro «ipsum»',
      answer: { kind: 'response', status: 401, body: brevoError('unauthorized', 'ipsum') },
      token: 'chiave-non-valida',
      line: KEY_NOT_VALID,
      status: 1,
    },
    {
      label: '401 senza corpo',
      answer: { kind: 'response', status: 401 },
      token: 'chiave-non-valida',
      line: KEY_NOT_VALID,
      status: 1,
    },
    {
      label: '401 con un corpo non JSON',
      answer: { kind: 'response', status: 401, body: '<html>VALORE-PROVA-PAGINA</html>' },
      token: 'chiave-non-valida',
      line: KEY_NOT_VALID,
      status: 1,
    },
    {
      // Una chiave senza il permesso di inviare le email transazionali (FON-T10, nota (15)).
      label: '403 permission_denied',
      answer: {
        kind: 'response',
        status: 403,
        body: brevoError('permission_denied', 'api key is not authorized for resource "transactional.email"'),
      },
      token: 'permesso-mancante',
      line: PERMISSION_MISSING,
      status: 1,
    },
    {
      label: '403 con un altro codice',
      answer: { kind: 'response', status: 403, body: brevoError('forbidden', 'VALORE-PROVA-MESSAGGIO') },
      token: 'inattesa-403',
      line: unexpected('403'),
      status: 1,
    },
    {
      label: '403 senza corpo',
      answer: { kind: 'response', status: 403 },
      token: 'inattesa-403',
      line: unexpected('403'),
      status: 1,
    },
    {
      // Il permesso mancante si riconosce solo con il 403.
      label: '400 permission_denied',
      answer: { kind: 'response', status: 400, body: brevoError('permission_denied', 'VALORE-PROVA-MESSAGGIO') },
      token: 'inattesa-400',
      line: unexpected('400'),
      status: 1,
    },
    {
      label: '400 senza codice',
      answer: { kind: 'response', status: 400, body: JSON.stringify({ message: 'VALORE-PROVA-MESSAGGIO' }) },
      token: 'inattesa-400',
      line: unexpected('400'),
      status: 1,
    },
    {
      label: '400 con il corpo null',
      answer: { kind: 'response', status: 400, body: 'null' },
      token: 'inattesa-400',
      line: unexpected('400'),
      status: 1,
    },
    {
      label: '400 con un corpo non JSON',
      answer: { kind: 'response', status: 400, body: 'missing_parameter VALORE-PROVA' },
      token: 'inattesa-400',
      line: unexpected('400'),
      status: 1,
    },
    {
      // Un invio riuscito non è mai l'esito atteso: il corpo {} non ha niente da inviare.
      label: '201 con messageId',
      answer: {
        kind: 'response',
        status: 201,
        body: JSON.stringify({ messageId: '<VALORE-PROVA@smtp-relay.mailin.fr>' }),
      },
      token: 'inattesa-201',
      line: unexpected('201'),
      status: 1,
    },
    {
      label: '202',
      answer: { kind: 'response', status: 202 },
      token: 'inattesa-202',
      line: unexpected('202'),
      status: 1,
    },
    {
      label: '302 verso un altro indirizzo',
      answer: { kind: 'response', status: 302, headers: { location: 'https://VALORE-PROVA-HOST/v3/smtp/email' } },
      token: 'inattesa-302',
      line: unexpected('302'),
      status: 1,
    },
    {
      label: '402 not_enough_credits',
      answer: { kind: 'response', status: 402, body: brevoError('not_enough_credits', 'VALORE-PROVA-MESSAGGIO') },
      token: 'inattesa-402',
      line: unexpected('402'),
      status: 1,
    },
    {
      label: '404',
      answer: { kind: 'response', status: 404 },
      token: 'inattesa-404',
      line: unexpected('404'),
      status: 1,
    },
    {
      label: '429',
      answer: { kind: 'response', status: 429, body: brevoError('too_many_requests', 'VALORE-PROVA-MESSAGGIO') },
      token: 'inattesa-429',
      line: unexpected('429'),
      status: 1,
    },
    {
      label: '500',
      answer: { kind: 'response', status: 500, body: 'VALORE-PROVA-ERRORE-INTERNO' },
      token: 'inattesa-500',
      line: unexpected('500'),
      status: 1,
    },
    {
      label: '503',
      answer: { kind: 'response', status: 503 },
      token: 'inattesa-503',
      line: unexpected('503'),
      status: 1,
    },
  ])(
    '01§Variabili d’ambiente, 00§4.2: Brevo risponde $label: il programma stampa solo «$token» dopo una sola richiesta, l’invio senza destinatario, mittente né contenuto, e lo script la riga del token',
    ({ answer, token, line, status }) => {
      const run = runProgram(answer, API_KEY);
      expectToken(run, token, line, status);
      expectSendProbe(run, API_KEY);
      expectNoLeak(run, API_KEY);
    },
  );

  it.each<{ label: string; answer: FetchAnswer }>([
    { label: 'fetch fallisce (DNS o connessione)', answer: { kind: 'throw' } },
    { label: 'la richiesta è interrotta (AbortError)', answer: { kind: 'abort' } },
    { label: 'tempo scaduto (TimeoutError)', answer: { kind: 'timeout-error' } },
  ])(
    '01§Variabili d’ambiente, 00§4.2: $label: il programma stampa solo «rete», senza il messaggio dell’errore, e lo script «fallito: Brevo non raggiungibile…»',
    ({ answer }) => {
      const run = runProgram(answer, API_KEY);
      expectToken(run, 'rete', NETWORK, 1);
      expectSendProbe(run, API_KEY);
      expectNoLeak(run, API_KEY);
    },
  );

  // text() non interpreta il corpo, lo decodifica soltanto: ogni suo fallimento è del trasporto, quindi «rete»,
  // qualunque sia l'errore.
  it.each<{ label: string; answer: FetchAnswer }>([
    { label: '401, tempo scaduto (TimeoutError)', answer: { kind: 'body-lost', status: 401, error: 'TimeoutError' } },
    {
      label: '401, richiesta interrotta (AbortError)',
      answer: { kind: 'body-lost', status: 401, error: 'AbortError' },
    },
    { label: '400, tempo scaduto (TimeoutError)', answer: { kind: 'body-lost', status: 400, error: 'TimeoutError' } },
    {
      label: '400, richiesta interrotta (AbortError)',
      answer: { kind: 'body-lost', status: 400, error: 'AbortError' },
    },
    // La connessione si chiude a metà del corpo: undici rifiuta text() con TypeError: terminated.
    { label: '401, connessione chiusa (terminated)', answer: { kind: 'body-lost', status: 401, error: 'terminated' } },
    { label: '400, connessione chiusa (terminated)', answer: { kind: 'body-lost', status: 400, error: 'terminated' } },
    // Il flusso del corpo si interrompe con un errore qualunque.
    { label: '401, il corpo si interrompe (Error)', answer: { kind: 'broken-body', status: 401 } },
    { label: '400, il corpo si interrompe (Error)', answer: { kind: 'broken-body', status: 400 } },
  ])(
    '01§Variabili d’ambiente, 00§4.2: arrivano le intestazioni, poi la lettura del corpo fallisce ($label): il programma stampa solo «rete», non l’esito del solo codice, e lo script «fallito: Brevo non raggiungibile…»',
    ({ answer }) => {
      const run = runProgram(answer, API_KEY);
      expectToken(run, 'rete', NETWORK, 1);
      expectSendProbe(run, API_KEY);
      expectNoLeak(run, API_KEY);
    },
  );

  it('01§Variabili d’ambiente: Brevo non risponde: la richiesta si interrompe con il tempo massimo di AbortSignal.timeout(10000), passato a fetch, e il programma stampa solo «rete»', () => {
    const run = runProgram({ kind: 'hang' }, API_KEY);
    expectToken(run, 'rete', NETWORK, 1);
    expectSendProbe(run, API_KEY);
    expect(run.log.filter((entry) => entry.type === 'abort')).toEqual([{ type: 'abort', reason: 'TimeoutError' }]);
    expectNoLeak(run, API_KEY);
  });

  it('01§Variabili d’ambiente: una richiesta che non si chiude e non tiene aperto niente: node esce e il programma stampa comunque una riga, «rete»', () => {
    const run = runProgram({ kind: 'silent' }, API_KEY);
    expectToken(run, 'rete', NETWORK, 1);
    expectSendProbe(run, API_KEY);
    expectNoLeak(run, API_KEY);
  });

  it('01§Variabili d’ambiente, 00§4.2: un errore del programma stesso: node non stampa niente ed esce con 1, lo script stampa solo «fallito: docker compose terminato con codice 1»', () => {
    const run = runProgram({ kind: 'unreadable' }, API_KEY);
    expect(run.nodeStdout).toBe('');
    expect(run.nodeStderr).toBe('');
    expectResult(run, 1, [composeFailed(1)]);
    expectSendProbe(run, API_KEY);
    expectNoLeak(run, API_KEY);
  });

  it.each<{ label: string; key: string | undefined }>([
    { label: 'assente', key: undefined },
    { label: 'vuota', key: '' },
    { label: 'placeholder', key: 'placeholder' },
    { label: 'segnaposto placeholder-…', key: 'placeholder-brevo-VALORE-PROVA' },
    { label: 'CAMBIA dell’esempio', key: 'CAMBIA' },
    { label: 'con CAMBIA in mezzo', key: 'VALORE-PROVA-CAMBIA-chiave' },
  ])(
    '01§Variabili d’ambiente, 00§4.2: EMAIL_API_KEY $label: il programma stampa solo «chiave-assente» senza nessuna richiesta, e lo script «fallito: EMAIL_API_KEY manca in worker.env o è un segnaposto…»',
    ({ key }) => {
      const run = runProgram({ kind: 'response', status: 400, body: brevoError('missing_parameter', 'x') }, key);
      expectToken(run, 'chiave-assente', KEY_MISSING, 1);
      expect(run.log).toEqual([]);
      expectNoLeak(run, key);
    },
  );

  it.each<{ label: string; key: string }>([
    { label: 'con placeholder non all’inizio', key: 'VALORE-PROVA-placeholder' },
    { label: 'con Placeholder maiuscolo', key: 'Placeholder-VALORE-PROVA' },
    { label: 'con cambia minuscolo', key: 'VALORE-PROVA-cambia' },
  ])(
    '01§Variabili d’ambiente: EMAIL_API_KEY $label non è un segnaposto (come per isPlaceholder e CAMBIA di src/config/env.ts): la richiesta parte con quella chiave',
    ({ key }) => {
      const run = runProgram({ kind: 'response', status: 400, body: brevoError('missing_parameter', 'x') }, key);
      expectToken(run, 'ok', OK, 0);
      expectSendProbe(run, key);
      expectNoLeak(run, key);
    },
  );
});

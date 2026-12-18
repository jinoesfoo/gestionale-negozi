import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// infra/scripts/check-health-deep.sh, la prova di /api/health/deep su un server (08 OPS-010; OPS-T04, note del piano,
// «infra/scripts/check-health-deep.sh»), che Claude lancia con `ssh test bash /srv/app/infra/scripts/check-health-deep.sh`
// (oppure con --prova-sentry). Legge da sé HEALTH_TOKEN e PUBLIC_BASE_DOMAIN di app.env (CHECK_ENV_DIR, predefinita
// /srv/app/env) e chiama https://app.<dominio>/api/health/deep con curl:
// 1. senza token, atteso 401; 2. con l'header x-health-token passato dallo standard input (-H @-), atteso 200;
// 3. con il parametro k in una configurazione letta dallo standard input (-K -, riga url = "…?k=<token codificato>"),
// atteso 200; con --prova-sentry, 4. con l'header a …/api/health/deep?sentry=prova, atteso 500 (l'errore di prova che
// deve arrivare a Sentry, OPS-012).
// Il token non compare mai negli argomenti di curl, nel suo ambiente o sull'uscita. L'uscita è una riga per chiamata,
// «<chiamata>: <codice>» (con «(controlli falliti: …)» per un 503, letto dal campo failing, mai il resto della risposta),
// poi «riuscito» (0) o «fallito» (1). Un problema di app.env: una sola riga «fallito: …» e nessuna chiamata. Qui gira
// con un curl finto nel PATH, che scrive argomenti, standard input e ambiente di ogni chiamata e risponde come vuole il
// caso; app.env sta in una cartella temporanea.

const SCRIPT = fileURLToPath(new URL('../../../infra/scripts/check-health-deep.sh', import.meta.url));
const SUITE_OPTIONS = { timeout: 30_000 };

const DOMAIN = 'example.it';
const URL_DEEP = `https://app.${DOMAIN}/api/health/deep`;
/** Un token con tutti i caratteri ammessi nei file di ambiente dei server, anche quelli da codificare nell'URL. */
const TOKEN = 'Prova.Token_~-9:/?@+=,fine';
const ENCODED = 'Prova.Token_~-9%3A%2F%3F%40%2B%3D%2Cfine';
/** Un pezzo della risposta che lo script non deve mai stampare. */
const BODY_MARKER = 'RISPOSTA-DA-NON-STAMPARE';

const LABEL_NONE = 'senza token';
const LABEL_HEADER = "con l'header x-health-token";
const LABEL_PARAM = 'con il parametro k';
const LABEL_SENTRY = 'prova di Sentry (?sentry=prova)';

/** Il curl finto: per la chiamata n scrive argomenti, standard input e ambiente, stampa curl-<n>.out e termina con curl-<n>.code. */
function fakeCurl(dir: string): string {
  return `#!/bin/sh
dir='${dir}'
n=$(($(cat "$dir/curl-count") + 1))
echo "$n" >"$dir/curl-count"
{
  for arg in "$@"; do printf '%s\\037' "$arg"; done
  printf '\\036'
} >>"$dir/curl-calls"
cat >"$dir/curl-stdin-$n"
env >"$dir/curl-env-$n"
[ -f "$dir/curl-$n.out" ] && cat "$dir/curl-$n.out"
if [ -f "$dir/curl-$n.code" ]; then exit "$(cat "$dir/curl-$n.code")"; fi
exit 99
`;
}

/** Una risposta come la stampa curl con --write-out '\\n%{http_code}': il corpo, un ritorno a capo, il codice. */
const answer = (status: number, body = ''): { out: string; code: number } => ({ out: `${body}\n${status}`, code: 0 });
const noAnswer = (code: number): { out: string; code: number } => ({ out: '\n000', code });

const failBody = (failing: string[]) => JSON.stringify({ status: 'fail', failing, nota: BODY_MARKER });

let root: string;
let binDir: string;
let envDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ops-t04-check-health-deep-'));
  if (root.includes("'")) throw new Error(`la cartella temporanea ha un apice nel nome: ${root}`);
  binDir = join(root, 'bin finti');
  mkdirSync(binDir);
  writeFileSync(join(binDir, 'curl'), fakeCurl(root));
  chmodSync(join(binDir, 'curl'), 0o755);
  envDir = join(root, 'env');
  mkdirSync(envDir);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const APP_ENV = [
  'NODE_ENV=production',
  'APP_ENV=test',
  `PUBLIC_BASE_DOMAIN=${DOMAIN}`,
  `HEALTH_TOKEN=${TOKEN}`,
  'SENTRY_DSN=placeholder-sentry-dsn',
].join('\n');

/** Esegue lo script con app.env (null: manca) e le risposte del curl finto, nell'ordine delle chiamate. */
function run(answers: { out: string; code: number }[], appEnv: string | null = `${APP_ENV}\n`, args: string[] = []) {
  if (appEnv !== null) writeFileSync(join(envDir, 'app.env'), appEnv);
  writeFileSync(join(root, 'curl-count'), '0');
  answers.forEach((reply, index) => {
    writeFileSync(join(root, `curl-${index + 1}.out`), reply.out);
    writeFileSync(join(root, `curl-${index + 1}.code`), String(reply.code));
  });
  const result = spawnSync('bash', [SCRIPT, ...args], {
    cwd: root,
    // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
    env: { PATH: `${binDir}:/usr/bin:/bin`, CHECK_ENV_DIR: envDir } as unknown as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: 20_000,
  });
  if (result.error) throw result.error;
  const callsFile = join(root, 'curl-calls');
  const calls = existsSync(callsFile)
    ? readFileSync(callsFile, 'utf8')
        .split('\x1e')
        .slice(0, -1)
        .map((call) => call.split('\x1f').slice(0, -1))
    : [];
  const stdins = calls.map((_, index) => readFileSync(join(root, `curl-stdin-${index + 1}`), 'utf8'));
  const envs = calls.map((_, index) => readFileSync(join(root, `curl-env-${index + 1}`), 'utf8'));
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls, stdins, envs };
}

type Result = ReturnType<typeof run>;

/** Il token, in chiaro o codificato, non sta mai negli argomenti, nell'ambiente di curl o sull'uscita. */
function expectTokenHidden(result: Result): void {
  for (const secret of [TOKEN, ENCODED]) {
    expect(
      result.calls.flat().filter((arg) => arg.includes(secret)),
      'il token negli argomenti di curl',
    ).toEqual([]);
    expect(
      result.envs.filter((env) => env.includes(secret)),
      'il token nell’ambiente di curl',
    ).toEqual([]);
    expect(result.stdout).not.toContain(secret);
    expect(result.stderr).not.toContain(secret);
  }
  expect(`${result.stdout}${result.stderr}`).not.toContain(BODY_MARKER);
}

/** I due argomenti consecutivi `a b` negli argomenti della chiamata. */
const hasPair = (call: string[], first: string, second: string): boolean =>
  call.some((arg, index) => arg === first && call[index + 1] === second);

const OK = [answer(401, '{"status":"unauthorized"}'), answer(200, '{"status":"ok"}'), answer(200, '{"status":"ok"}')];

describe('check-health-deep.sh: le chiamate', SUITE_OPTIONS, () => {
  it('OPS-010: con 401, 200 e 200 stampa una riga per chiamata e «riuscito», e termina con 0', () => {
    const result = run(OK);
    expect(result.status, result.stdout).toBe(0);
    expect(result.stdout).toBe(`${LABEL_NONE}: 401\n${LABEL_HEADER}: 200\n${LABEL_PARAM}: 200\nriuscito\n`);
    expectTokenHidden(result);
  });

  it('OPS-010: la prima chiamata è senza token: l’URL negli argomenti, niente -H, niente -K e niente sullo standard input', () => {
    const [call] = run(OK).calls;
    expect(call).toContain(URL_DEEP);
    expect(call).not.toContain('-H');
    expect(call).not.toContain('-K');
  });

  it('OPS-010: la seconda chiamata ha -H @- e l’URL negli argomenti, e l’header x-health-token solo sullo standard input', () => {
    const result = run(OK);
    const call = result.calls[1] ?? [];
    expect(hasPair(call, '-H', '@-')).toBe(true);
    expect(call).toContain(URL_DEEP);
    expect(result.stdins[1]).toBe(`x-health-token: ${TOKEN}\n`);
    expect(result.stdins[0]).toBe('');
  });

  it('OPS-010: la terza chiamata ha -K - negli argomenti e nessun URL: l’URL con k (il token codificato) è nella configurazione sullo standard input', () => {
    const result = run(OK);
    const call = result.calls[2] ?? [];
    expect(hasPair(call, '-K', '-')).toBe(true);
    expect(call.filter((arg) => arg.includes('api/health'))).toEqual([]);
    expect(result.stdins[2]).toBe(`url = "${URL_DEEP}?k=${ENCODED}"\n`);
  });

  it('OPS-010: senza --prova-sentry le chiamate sono tre', () => {
    expect(run(OK).calls).toHaveLength(3);
  });
});

describe('check-health-deep.sh: i codici', SUITE_OPTIONS, () => {
  it('OPS-010: con un 503 stampa i controlli falliti del campo failing, non il resto della risposta, e termina con 1', () => {
    const result = run([OK[0]!, answer(503, failBody(['backup', 'disk'])), answer(503, failBody(['backup', 'disk']))]);
    expect(result.status, result.stdout).toBe(1);
    expect(result.stdout).toBe(
      `${LABEL_NONE}: 401\n` +
        `${LABEL_HEADER}: 503 (controlli falliti: backup, disk)\n` +
        `${LABEL_PARAM}: 503 (controlli falliti: backup, disk)\n` +
        'fallito\n',
    );
    expectTokenHidden(result);
  });

  it('OPS-010: con un 503 il cui corpo non ha un elenco failing leggibile lo dice, senza stampare il corpo', () => {
    const result = run([OK[0]!, answer(503, `<html>${BODY_MARKER}</html>`), answer(503, failBody(['Disco!']))]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`${LABEL_HEADER}: 503 (controlli falliti: elenco non leggibile)`);
    expect(result.stdout).toContain(`${LABEL_PARAM}: 503 (controlli falliti: elenco non leggibile)`);
    expectTokenHidden(result);
  });

  it.each<[label: string, answers: { out: string; code: number }[]]>([
    ['200 senza token', [answer(200), OK[1]!, OK[2]!]],
    ['401 con l’header', [OK[0]!, answer(401), OK[2]!]],
    ['401 con il parametro k', [OK[0]!, OK[1]!, answer(401)]],
    ['500 con l’header', [OK[0]!, answer(500), OK[2]!]],
  ])('OPS-010: con %s stampa «fallito» e termina con 1', (_label, answers) => {
    const result = run(answers);
    expect(result.status, result.stdout).toBe(1);
    expect(result.stdout.endsWith('fallito\n')).toBe(true);
    expect(result.calls).toHaveLength(3);
    expectTokenHidden(result);
  });

  it('OPS-010: senza risposta (curl termina con 7) lo scrive e stampa «fallito»', () => {
    const result = run([noAnswer(7), OK[1]!, OK[2]!]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`${LABEL_NONE}: nessuna risposta (curl 7)`);
    expect(result.stdout.endsWith('fallito\n')).toBe(true);
  });
});

describe('check-health-deep.sh: --prova-sentry', SUITE_OPTIONS, () => {
  it('OPS-012: con --prova-sentry fa una quarta chiamata con -H @- a …/api/health/deep?sentry=prova e il token solo sullo standard input; con 500 stampa la riga e «riuscito»', () => {
    const result = run([...OK, answer(500, 'Internal Server Error')], undefined, ['--prova-sentry']);
    expect(result.status, result.stdout).toBe(0);
    expect(result.calls).toHaveLength(4);
    const call = result.calls[3] ?? [];
    expect(hasPair(call, '-H', '@-')).toBe(true);
    expect(call).toContain(`${URL_DEEP}?sentry=prova`);
    expect(result.stdins[3]).toBe(`x-health-token: ${TOKEN}\n`);
    expect(result.stdout).toBe(
      `${LABEL_NONE}: 401\n${LABEL_HEADER}: 200\n${LABEL_PARAM}: 200\n${LABEL_SENTRY}: 500\nriuscito\n`,
    );
    expectTokenHidden(result);
  });

  it.each([200, 401, 503])(
    'OPS-012: con --prova-sentry e la quarta chiamata a %d stampa «fallito» e termina con 1',
    (status) => {
      const result = run([...OK, answer(status, failBody(['sdi']))], undefined, ['--prova-sentry']);
      expect(result.status, result.stdout).toBe(1);
      expect(result.stdout.endsWith('fallito\n')).toBe(true);
      expectTokenHidden(result);
    },
  );

  it.each([[['--prova']], [['--prova-sentry', 'altro']], [['adesso']]])(
    'OPS-010: con gli argomenti %j scrive l’uso sugli errori e termina con 2, senza chiamate',
    (args) => {
      const result = run(OK, undefined, args);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('uso: check-health-deep.sh [--prova-sentry]');
      expect(result.calls).toEqual([]);
    },
  );
});

describe('check-health-deep.sh: app.env', SUITE_OPTIONS, () => {
  it.each<[label: string, appEnv: string | null]>([
    ['che manca', null],
    ['senza HEALTH_TOKEN', `PUBLIC_BASE_DOMAIN=${DOMAIN}\n`],
    ['con HEALTH_TOKEN vuota', `PUBLIC_BASE_DOMAIN=${DOMAIN}\nHEALTH_TOKEN=\n`],
    ['con HEALTH_TOKEN ripetuta', `${APP_ENV}\nHEALTH_TOKEN=${TOKEN}\n`],
    ['con HEALTH_TOKEN fra apici', `PUBLIC_BASE_DOMAIN=${DOMAIN}\nHEALTH_TOKEN="${TOKEN}"\n`],
    ['con HEALTH_TOKEN da sostituire (CAMBIA)', `PUBLIC_BASE_DOMAIN=${DOMAIN}\nHEALTH_TOKEN=CAMBIA-${TOKEN}\n`],
    ['senza PUBLIC_BASE_DOMAIN', `HEALTH_TOKEN=${TOKEN}\n`],
    ['con PUBLIC_BASE_DOMAIN non valido', `PUBLIC_BASE_DOMAIN=Example.it/x\nHEALTH_TOKEN=${TOKEN}\n`],
  ])('OPS-010: con app.env %s stampa una sola riga «fallito: …» e termina con 1, senza chiamate', (_label, appEnv) => {
    const result = run(OK, appEnv);
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/^fallito: [^\n]*\n$/);
    expect(result.calls).toEqual([]);
    expectTokenHidden(result);
  });
});

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// infra/scripts/check-sentry-dsn.sh, il controllo di SENTRY_DSN sui server (08 OPS-012, «regione UE»; OPS-T04, note del
// piano, «Controllo del DSN»), che Claude lancia con `ssh test bash /srv/app/infra/scripts/check-sentry-dsn.sh` dopo che
// l'utente ha scritto il DSN vero. Legge la sola riga SENTRY_DSN= di app.env e di worker.env (CHECK_ENV_DIR, predefinita
// /srv/app/env; zero righe o più di una: il valore manca) e stampa sempre tre righe, mai il valore:
//   stesso valore in app.env e worker.env: sì|no
//   valore vero, non un segnaposto: sì|no
//   ingestione UE (o<numero>.ingest.de.sentry.io): sì|no
// Le ultime due valgono «sì» solo se valgono per tutti e due i file. Uscita 0 con tre «sì», altrimenti 1; con un
// argomento 2. Qui i due file stanno in una cartella temporanea.

const SCRIPT = fileURLToPath(new URL('../../../infra/scripts/check-sentry-dsn.sh', import.meta.url));
const SUITE_OPTIONS = { timeout: 30_000 };

/** Un DSN della regione UE nella forma che dà Sentry. */
const EU_DSN = 'https://0123456789abcdef0123456789abcdef@o4508123456789012.ingest.de.sentry.io/4508123456789099';
const OTHER_EU_DSN = 'https://fedcba9876543210fedcba9876543210@o4508123456789012.ingest.de.sentry.io/4508123456789100';
const US_DSN = 'https://0123456789abcdef0123456789abcdef@o4508123456789012.ingest.us.sentry.io/4508123456789099';
const OLD_DSN = 'https://0123456789abcdef0123456789abcdef@o123456.ingest.sentry.io/456';

const SAME = 'stesso valore in app.env e worker.env';
const REAL = 'valore vero, non un segnaposto';
const EU = 'ingestione UE (o<numero>.ingest.de.sentry.io)';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ops-t04-check-sentry-dsn-'));
  mkdirSync(join(root, 'env'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Il contenuto di un file di ambiente con il DSN dato (null: senza la riga), fra altre righe. */
const envWith = (dsn: string | null): string =>
  ['NODE_ENV=production', 'APP_ENV=test', ...(dsn === null ? [] : [`SENTRY_DSN=${dsn}`]), 'HEALTH_TOKEN=abc123'].join(
    '\n',
  ) + '\n';

/** Esegue lo script con app.env e worker.env dati (null: il file manca). */
function run(appEnv: string | null, workerEnv: string | null, args: string[] = []) {
  if (appEnv !== null) writeFileSync(join(root, 'env', 'app.env'), appEnv);
  if (workerEnv !== null) writeFileSync(join(root, 'env', 'worker.env'), workerEnv);
  const result = spawnSync('bash', [SCRIPT, ...args], {
    cwd: root,
    // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
    env: { PATH: '/usr/bin:/bin', CHECK_ENV_DIR: join(root, 'env') } as unknown as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: 15_000,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const answer = (same: boolean, real: boolean, eu: boolean): string =>
  `${SAME}: ${same ? 'sì' : 'no'}\n${REAL}: ${real ? 'sì' : 'no'}\n${EU}: ${eu ? 'sì' : 'no'}\n`;

/** Nessun pezzo dei DSN dati sull'uscita o sugli errori. */
function expectNoValue(result: ReturnType<typeof run>, ...values: string[]): void {
  const output = `${result.stdout}${result.stderr}`;
  for (const value of values) {
    expect(output).not.toContain(value);
    // Anche solo la chiave pubblica o l'host.
    const match = /^https:\/\/([^@]*)@([^/]*)\//.exec(value);
    for (const part of match?.slice(1) ?? []) if (part.length > 0) expect(output).not.toContain(part);
  }
}

describe('check-sentry-dsn.sh', SUITE_OPTIONS, () => {
  it('OPS-012: con lo stesso DSN della regione UE in app.env e worker.env stampa tre «sì» e termina con 0, senza il valore', () => {
    const result = run(envWith(EU_DSN), envWith(EU_DSN));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(answer(true, true, true));
    expectNoValue(result, EU_DSN);
  });

  it.each<[label: string, app: string | null, worker: string | null, same: boolean, real: boolean, eu: boolean]>([
    ['due DSN della regione UE diversi', envWith(EU_DSN), envWith(OTHER_EU_DSN), false, true, true],
    [
      'il segnaposto dell’avvio iniziale in tutti e due',
      envWith('placeholder-sentry-dsn'),
      envWith('placeholder-sentry-dsn'),
      true,
      false,
      false,
    ],
    ['il segnaposto solo nel worker', envWith(EU_DSN), envWith('placeholder-sentry-dsn'), false, false, false],
    [
      'il valore da sostituire dell’esempio (CAMBIA)',
      envWith('https://CAMBIA@sentry.example/1'),
      envWith('https://CAMBIA@sentry.example/1'),
      true,
      false,
      false,
    ],
    ['un DSN della regione USA', envWith(US_DSN), envWith(US_DSN), true, true, false],
    ['un DSN senza regione', envWith(OLD_DSN), envWith(OLD_DSN), true, true, false],
    [
      'un DSN UE con http://',
      envWith(EU_DSN.replace('https://', 'http://')),
      envWith(EU_DSN.replace('https://', 'http://')),
      true,
      true,
      false,
    ],
    [
      'un DSN UE senza l’id del progetto',
      envWith(EU_DSN.replace(/\/\d+$/, '/')),
      envWith(EU_DSN.replace(/\/\d+$/, '/')),
      true,
      true,
      false,
    ],
    ['un DSN UE con uno spazio in coda', envWith(`${EU_DSN} `), envWith(`${EU_DSN} `), true, true, false],
    ['un DSN UE fra apici', envWith(`"${EU_DSN}"`), envWith(`"${EU_DSN}"`), true, true, false],
    ['la riga vuota in tutti e due', envWith(''), envWith(''), true, false, false],
    ['la riga mancante in app.env', envWith(null), envWith(EU_DSN), false, false, false],
    [
      'la riga ripetuta in worker.env',
      envWith(EU_DSN),
      `${envWith(EU_DSN)}SENTRY_DSN=${EU_DSN}\n`,
      false,
      false,
      false,
    ],
    ['worker.env che manca', envWith(EU_DSN), null, false, false, false],
    ['app.env che manca', null, envWith(EU_DSN), false, false, false],
  ])(
    'OPS-012: con %s stampa le tre righe con i «no» giusti e termina con 1, senza il valore',
    (_label, app, worker, same, real, eu) => {
      const result = run(app, worker);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stdout).toBe(answer(same, real, eu));
      expectNoValue(result, EU_DSN, OTHER_EU_DSN, US_DSN, OLD_DSN);
    },
  );

  it('OPS-012: le righe di altre variabili che contengono SENTRY_DSN nel nome non contano', () => {
    const app = `${envWith(EU_DSN)}NEXT_PUBLIC_SENTRY_DSN=${US_DSN}\n# SENTRY_DSN=${US_DSN}\n`;
    const result = run(app, envWith(EU_DSN));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(answer(true, true, true));
  });

  it.each([[['--mostra']], [['app.env']]])(
    'OPS-012: con gli argomenti %j termina con 2, senza le tre righe',
    (args) => {
      const result = run(envWith(EU_DSN), envWith(EU_DSN), args);
      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('uso: check-sentry-dsn.sh');
    },
  );
});

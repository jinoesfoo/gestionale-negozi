import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { defineConfig, devices } from '@playwright/test';

// Configurazione degli end-to-end (01 §Variabili d'ambiente; 02 NEG-T04, note (7) e (10) del piano).
// - Il server: Playwright avvia `next dev -H localhost -p 3000`, mai `pnpm dev` (che legge .env.app, con APP_ENV=dev).
//   Con `-H 127.0.0.1` Next.js 16.4.6 renderebbe esterna ogni riscrittura del proxy (NEG-T04, nota (8)(g)). È pronto
//   quando /api/health risponde; un server già acceso sulla porta ferma il runner, invece di essere riusato.
// - L'ambiente del server: le righe di .env.test, lette in un oggetto senza toccare process.env, più DATABASE_URL uguale a
//   TEST_DATABASE_APP_URL (ruolo app_user) e NODE_ENV=development al posto del NODE_ENV=test di .env.test: con
//   NODE_ENV=test `next dev` di Next.js 16.4.6 aggiunge a tsconfig.json il percorso .next/dev/dev/types/**/*.ts e
//   riscrive il file (lib/typescript/type-paths.js), mentre per lo schema di env.ts e per il codice dell'app i due
//   valori si equivalgono (NEG-T04, nota della fase test). Playwright passa al server anche tutto il process.env del
//   runner: le credenziali del proprietario non devono stare né lì, né in .env.test, né in un file che Next.js carica da
//   sé con NODE_ENV=development (.env.development.local, .env.local, .env.development, .env). Le fixture che scrivono
//   come proprietario girano nel processo dei test e leggono .env.test.owner (tests/e2e/support/fixture-shops.ts).
// - I progetti: `fixture-shops` crea negozio-a e negozio-b una volta per esecuzione, prima delle prove, e
//   `fixture-shops-cleanup` li cancella alla fine. Le prove mandano richieste HTTP e non usano un browser.
// I messaggi d'errore nominano file e variabili, mai i valori.

const root = import.meta.dirname;

/** Le credenziali del proprietario, che il server dell'app non deve mai ricevere. */
const OWNER_VARIABLES = ['TEST_DATABASE_OWNER_URL', 'DATABASE_OWNER_URL'] as const;

/** .env.test, che arriva al server riga per riga, e i file che Next.js carica da sé con NODE_ENV=development (@next/env). */
const SERVER_ENV_FILES = ['.env.test', '.env.development.local', '.env.local', '.env.development', '.env'] as const;

function readEnvFile(name: string): Record<string, string | undefined> | undefined {
  const file = join(root, name);
  return existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : undefined;
}

function appServerEnv(): Record<string, string> {
  for (const name of OWNER_VARIABLES) {
    if (process.env[name] !== undefined) {
      throw new Error(
        `${name} è nell'ambiente di Playwright, che lo passerebbe al server dell'app: toglilo dalla shell ` +
          "(01 §Variabili d'ambiente).",
      );
    }
  }
  for (const file of SERVER_ENV_FILES) {
    const values = readEnvFile(file);
    for (const name of OWNER_VARIABLES) {
      if (values?.[name] !== undefined) {
        throw new Error(
          `${name} è in ${file}, che arriverebbe al server dell'app: tienilo solo in .env.test.owner ` +
            "(01 §Variabili d'ambiente).",
        );
      }
    }
  }
  const testEnv = readEnvFile('.env.test');
  if (testEnv === undefined) {
    throw new Error('Manca .env.test: crealo copiando .env.test.example (AVVIO.md, «Fuori da GitHub»).');
  }
  const appUrl = testEnv.TEST_DATABASE_APP_URL;
  if (appUrl === undefined || appUrl === '') {
    throw new Error('Manca TEST_DATABASE_APP_URL in .env.test: confrontalo con .env.test.example.');
  }
  // Le prove usano gli host *.localhost (tests/e2e/).
  if (testEnv.PUBLIC_BASE_DOMAIN?.toLowerCase() !== 'localhost') {
    throw new Error(
      "Per gli e2e PUBLIC_BASE_DOMAIN in .env.test dev'essere localhost: confrontalo con .env.test.example.",
    );
  }
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(testEnv)) {
    if (value !== undefined) env[name] = value;
  }
  return { ...env, NODE_ENV: 'development', DATABASE_URL: appUrl, NEXT_TELEMETRY_DISABLED: '1' };
}

export default defineConfig({
  testDir: 'tests/e2e',
  // Il collaudo gira solo in produzione, con playwright.config.collaudo.ts (09, introduzione; COL-T01).
  testIgnore: ['**/collaudo/**'],
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  // next dev compila ogni percorso alla prima richiesta.
  timeout: 60_000,
  use: {
    baseURL: 'http://127.0.0.1:3000',
    trace: 'off',
  },
  webServer: {
    command: 'node_modules/.bin/next dev -H localhost -p 3000',
    url: 'http://localhost:3000/api/health',
    reuseExistingServer: false,
    timeout: 180_000,
    env: appServerEnv(),
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
  },
  projects: [
    { name: 'fixture-shops', testMatch: /fixture-shops\.setup\.ts$/, teardown: 'fixture-shops-cleanup' },
    { name: 'fixture-shops-cleanup', testMatch: /fixture-shops\.teardown\.ts$/ },
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, dependencies: ['fixture-shops'] },
  ],
});

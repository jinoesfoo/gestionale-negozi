import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import {
  COLLAUDO_VARIABLES,
  collaudoOrigins,
  hasGrepArgument,
  loadEnvFile,
} from './tests/e2e/collaudo/support/configurazione';

// Configurazione del collaudo della fase 0 (09, introduzione; COL-T01): le prove di tests/e2e/collaudo/ girano sul
// server di produzione, una alla volta e nell'ordine dei file, contro https://app.<dominio> di src/config/platform.ts
// (BASE_URL, se c'è, lo sostituisce). Niente webServer e niente end-to-end locali (che restano in playwright.config.ts,
// con testIgnore del collaudo). Tracce, video e screenshot spenti: salverebbero in test-results/ le richieste con i
// cookie delle sessioni di produzione. Le variabili della casella di prova arrivano da .env.collaudo (mai stampate).
// Le prove «@passo» delle prove semi-automatiche si lanciano solo una alla volta, con -g: senza -g il giro le esclude.
// Il collaudo si lancia solo con `bash .claude/hooks/gabbia.sh test:e2e -c playwright.config.collaudo.ts [-g <prova>]`.

const root = import.meta.dirname;

loadEnvFile(join(root, '.env.collaudo'), COLLAUDO_VARIABLES);

export default defineConfig({
  testDir: 'tests/e2e/collaudo',
  testMatch: /\.spec\.ts$/,
  forbidOnly: true,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  // Email, lavori in background e Stripe: le singole prove allungano il tempo con test.setTimeout.
  timeout: 300_000,
  expect: { timeout: 30_000 },
  grepInvert: hasGrepArgument(process.argv) ? undefined : /@passo/,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: collaudoOrigins().app,
    locale: 'it-IT',
    timezoneId: 'Europe/Rome',
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
});

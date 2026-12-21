// Stripe e la coda per l'e2e del Checkout (05 BIL-T06, decisione 1 del piano; 01 §CI/CD, riga 152). Legge da .env.test,
// in un oggetto di questo modulo, la chiave della sandbox (STRIPE_SECRET_KEY), il segreto dei webhook con cui gira il
// server (STRIPE_WEBHOOK_SECRET), la connessione di app_jobs (TEST_DATABASE_JOBS_URL) e quella di app_worker
// (TEST_DATABASE_WORKER_URL). La regola della chiave è quella di describeStripe (tests/fixtures/stripe-key.ts): con il
// segnaposto la prova si salta, con una chiave sk_test_ gira, con ogni altro valore si ferma.
// Il lavoro billing.sync accodato dal webhook lo esegue il processo dei test (runQueuedBillingSync): nell'e2e non gira
// il worker vero, che consumerebbe le email in coda lette dagli altri e2e. Il lavoro è quello vero
// (src/server/jobs/billing-sync.ts), con i dati del lavoro accodato e l'ambiente di un worker: DATABASE_URL di app_worker,
// la chiave della sandbox e un indirizzo degli avvisi di prova, scritti in process.env del processo dei test, che non
// arriva al server dell'app (Playwright gli passa l'ambiente all'avvio). Gli avvisi che il lavoro accoderebbe si
// scartano. Gli errori nominano file e variabili, mai i valori.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { Pool } from 'pg';
import type Stripe from 'stripe';
import { createStripeClient } from '../../../src/server/billing/stripe-client';
import { stripeTestKeyMode } from '../../fixtures/stripe-key';

const root = join(import.meta.dirname, '..', '..', '..');

type TestEnvName =
  'STRIPE_SECRET_KEY' | 'STRIPE_WEBHOOK_SECRET' | 'TEST_DATABASE_JOBS_URL' | 'TEST_DATABASE_WORKER_URL';

let testEnv: Record<string, string | undefined> | undefined;

function readTestEnv(): Record<string, string | undefined> {
  if (testEnv === undefined) {
    const file = join(root, '.env.test');
    if (!existsSync(file)) {
      throw new Error('Manca .env.test: crealo copiando .env.test.example (AVVIO.md, «Fuori da GitHub»).');
    }
    testEnv = parseEnv(readFileSync(file, 'utf8'));
  }
  return testEnv;
}

function testEnvValue(name: TestEnvName): string {
  const value = readTestEnv()[name];
  if (value === undefined || value === '') {
    throw new Error(`Manca ${name} in .env.test: confrontalo con .env.test.example.`);
  }
  return value;
}

/** «skip» con il segnaposto di STRIPE_SECRET_KEY in .env.test, «run» con una chiave sk_test_. */
export function stripeE2eMode(): 'skip' | 'run' {
  return stripeTestKeyMode(readTestEnv().STRIPE_SECRET_KEY);
}

let client: Stripe | undefined;

/** Il client della sandbox Stripe della postazione. */
export function e2eStripe(): Stripe {
  client ??= createStripeClient(testEnvValue('STRIPE_SECRET_KEY'));
  return client;
}

/** Il segreto dei webhook con cui gira il server dell'e2e. */
export function webhookSecret(): string {
  return testEnvValue('STRIPE_WEBHOOK_SECRET');
}

let jobs: Pool | undefined;

/** La connessione di app_jobs, per leggere e togliere i lavori in coda. */
export function billingJobsPool(): Pool {
  if (jobs === undefined) {
    jobs = new Pool({ connectionString: testEnvValue('TEST_DATABASE_JOBS_URL'), max: 1 });
    jobs.on('error', () => undefined);
  }
  return jobs;
}

/**
 * Esegue nel processo dei test il lavoro billing.sync del cliente con i dati del lavoro accodato (il primo in coda),
 * come lo eseguirebbe il worker, e lo toglie dalla coda. Restituisce l'esito della sincronizzazione.
 */
export async function runQueuedBillingSync(customerId: string): Promise<unknown> {
  const queued = await billingJobsPool().query<{ id: string; data: Record<string, unknown> }>(
    `SELECT id::text AS id, data FROM pgboss.job
      WHERE name = 'billing.sync' AND state = 'created' AND data->>'customerId' = $1
      ORDER BY created_on LIMIT 1`,
    [customerId],
  );
  const job = queued.rows[0];
  if (job === undefined) throw new Error('Nessun lavoro billing.sync in coda per il cliente della prova.');

  process.env.DATABASE_URL = testEnvValue('TEST_DATABASE_WORKER_URL');
  process.env.STRIPE_SECRET_KEY = testEnvValue('STRIPE_SECRET_KEY');
  process.env.ADMIN_ALERT_EMAIL = 'avvisi-e2e-bilt06@example.com';
  const { billingSyncJob } = await import('../../../src/server/jobs/billing-sync');
  const result = await billingSyncJob(job.data as never, { boss: { send: async () => null } as never });
  await billingJobsPool().query('DELETE FROM pgboss.job WHERE id = $1::uuid', [job.id]);
  return result;
}

/** Chiude le connessioni aperte dal modulo (app_jobs e, se la sincronizzazione è girata, quella di app_worker). */
export async function closeStripeBilling(): Promise<void> {
  const open = jobs;
  jobs = undefined;
  await open?.end();
  if (process.env.DATABASE_URL !== undefined) {
    const { closeDb } = await import('../../../src/server/db/client');
    await closeDb();
  }
}

// Le email accodate, per gli e2e di joo (03 ACC-T03): legge pgboss.job con la connessione di app_jobs
// (TEST_DATABASE_JOBS_URL di .env.test) e riapre i segreti dei lavori con JOB_PAYLOAD_KEY di .env.test. Come
// tests/e2e/support/owner-pool.ts legge il file in un oggetto di questo modulo, mai in process.env. Gli errori nominano
// file e variabili, mai i valori.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { Pool } from 'pg';
import { openJobSecret } from '../../../src/server/jobs/seal';

const root = join(import.meta.dirname, '..', '..', '..');

let pool: Pool | undefined;

function testEnvValue(name: 'TEST_DATABASE_JOBS_URL' | 'JOB_PAYLOAD_KEY'): string {
  const file = join(root, '.env.test');
  if (!existsSync(file)) {
    throw new Error('Manca .env.test: crealo copiando .env.test.example (AVVIO.md, «Fuori da GitHub»).');
  }
  const value = parseEnv(readFileSync(file, 'utf8'))[name];
  if (value === undefined || value === '') {
    throw new Error(`Manca ${name} in .env.test: confrontalo con .env.test.example.`);
  }
  return value;
}

function jobsPool(): Pool {
  if (pool === undefined) {
    pool = new Pool({ connectionString: testEnvValue('TEST_DATABASE_JOBS_URL'), max: 1 });
    pool.on('error', () => undefined);
  }
  return pool;
}

export interface QueuedEmail {
  to: string;
  template: string;
  data: Record<string, unknown>;
  secrets?: Record<string, unknown>;
}

/** Le email accodate per l'indirizzo dato, eventualmente di un modello, con i segreti riaperti. */
export async function queuedEmails(to: string, template?: string): Promise<QueuedEmail[]> {
  const result = await jobsPool().query<{
    data: { to: string; template: string; data: Record<string, unknown>; secrets?: string };
  }>(
    `SELECT data FROM pgboss.job
      WHERE name = 'email.send' AND data->>'to' = $1 AND ($2::text IS NULL OR data->>'template' = $2)
      ORDER BY created_on`,
    [to, template ?? null],
  );
  const key = testEnvValue('JOB_PAYLOAD_KEY');
  return result.rows.map(({ data }) => ({
    to: data.to,
    template: data.template,
    data: data.data,
    secrets:
      data.secrets === undefined
        ? undefined
        : (JSON.parse(openJobSecret(data.secrets, key)) as Record<string, unknown>),
  }));
}

/** Cancella le email accodate per gli indirizzi dati. */
export async function deleteQueuedEmails(addresses: readonly string[]): Promise<void> {
  if (addresses.length === 0) return;
  await jobsPool().query("DELETE FROM pgboss.job WHERE name = 'email.send' AND data->>'to' = ANY($1::text[])", [
    addresses,
  ]);
}

/**
 * I dati dei lavori della coda `queue` il cui campo `field` dei dati vale `value`, dal più vecchio (ADM-T03: i lavori
 * invoicing.sdi accodati da «ritenta» e «riemetti» del pannello, cercati per stripeInvoiceId).
 */
export async function queuedJobs(queue: string, field: string, value: string): Promise<Record<string, unknown>[]> {
  const result = await jobsPool().query<{ data: Record<string, unknown> }>(
    'SELECT data FROM pgboss.job WHERE name = $1 AND data->>$2 = $3 ORDER BY created_on',
    [queue, field, value],
  );
  return result.rows.map((row) => row.data);
}

/** Cancella i lavori della coda `queue` il cui campo `field` dei dati è fra i valori dati. */
export async function deleteQueuedJobs(queue: string, field: string, values: readonly string[]): Promise<void> {
  if (values.length === 0) return;
  await jobsPool().query('DELETE FROM pgboss.job WHERE name = $1 AND data->>$2 = ANY($3::text[])', [
    queue,
    field,
    values,
  ]);
}

/** Chiude la connessione, se è aperta. */
export async function closeJobsPool(): Promise<void> {
  const open = pool;
  pool = undefined;
  await open?.end();
}

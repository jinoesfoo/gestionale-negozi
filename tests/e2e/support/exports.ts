// L'esportazione dei dati negli e2e di OPS-T08 (08 OPS-030, OPS-031, OPS-032, §Esportazione; 05 BIL-013; note del
// piano di OPS-T08, decisioni 4, 5 e 6). Come tests/e2e/support/stripe-billing.ts per billing.sync: negli e2e non gira
// il worker vero, che consumerebbe le email in coda lette dagli altri e2e, quindi il lavoro exports.build accodato dalla
// route di richiesta lo toglie dalla coda la prova (deleteExportsBuildJobs di tests/fixtures/exports.ts, con la
// connessione di app_jobs di questo modulo) e lo esegue il processo dei test con runExportsBuild: il lavoro vero
// (exportsBuildJob di src/server/jobs/exports-build.ts), con i dati del lavoro accodato, lastAttempt falso (il primo
// tentativo) e l'ambiente di un worker scritto in process.env del processo dei test, che non arriva al server dell'app
// (Playwright gli passa l'ambiente all'avvio): DATABASE_URL di app_worker (TEST_DATABASE_WORKER_URL) e le cinque
// variabili S3_* dell'emulatore. I valori si leggono da .env.test in un oggetto di questo modulo. L'archivio passato al
// lavoro è testStorage() di tests/fixtures/invoice-files.ts, il dominio dei collegamenti `localhost` (gli host
// *.localhost:3000 degli e2e), e il boss è finto: raccoglie i lavori che il lavoro accoderebbe (le email export-ready ed
// export-failed), che la prova controlla senza lasciarli in pgboss.job. exportsBuildJob si importa quando si esegue,
// non in cima al file: in fase test il modulo manca, e gli e2e che non costruiscono un'esportazione si caricano lo
// stesso. closeExportsSupport chiude le connessioni e rimette process.env com'era. Gli errori nominano file e
// variabili, mai i valori.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { Pool } from 'pg';
import type { JobSender } from '../../../src/server/email/enqueue';
import { closeInvoiceFilesClient, deleteObjectsEverywhere, testStorage } from '../../fixtures/invoice-files';

const root = join(import.meta.dirname, '..', '..', '..');

const S3_VARIABLES = ['S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const;
/** Le variabili del worker che il modulo scrive in process.env del processo dei test. */
const WORKER_VARIABLES = ['DATABASE_URL', ...S3_VARIABLES] as const;

type TestEnvName = 'TEST_DATABASE_JOBS_URL' | 'TEST_DATABASE_WORKER_URL' | (typeof S3_VARIABLES)[number];

let testEnv: Record<string, string | undefined> | undefined;

function testEnvValue(name: TestEnvName): string {
  if (testEnv === undefined) {
    const file = join(root, '.env.test');
    if (!existsSync(file)) {
      throw new Error('Manca .env.test: crealo copiando .env.test.example (AVVIO.md, «Fuori da GitHub»).');
    }
    testEnv = parseEnv(readFileSync(file, 'utf8'));
  }
  const value = testEnv[name];
  if (value === undefined || value === '') {
    throw new Error(`Manca ${name} in .env.test: confrontalo con .env.test.example.`);
  }
  return value;
}

/** I valori di process.env prima di applyWorkerEnvironment, per rimetterli alla fine; undefined finché non si usa. */
let previousEnv: Partial<Record<(typeof WORKER_VARIABLES)[number], string | undefined>> | undefined;

/** Scrive in process.env del processo dei test l'ambiente di un worker (una volta sola). */
function applyWorkerEnvironment(): void {
  if (previousEnv !== undefined) return;
  const previous: Partial<Record<(typeof WORKER_VARIABLES)[number], string | undefined>> = {};
  for (const name of WORKER_VARIABLES) previous[name] = process.env[name];
  previousEnv = previous;
  process.env.DATABASE_URL = testEnvValue('TEST_DATABASE_WORKER_URL');
  for (const name of S3_VARIABLES) process.env[name] = testEnvValue(name);
}

let jobs: Pool | undefined;

/** La connessione di app_jobs, per leggere e togliere i lavori exports.build accodati. */
export function exportsJobsPool(): Pool {
  if (jobs === undefined) {
    jobs = new Pool({ connectionString: testEnvValue('TEST_DATABASE_JOBS_URL'), max: 1 });
    jobs.on('error', () => undefined);
  }
  return jobs;
}

/** L'endpoint e il bucket dell'emulatore S3 con cui gira il server degli e2e (S3_ENDPOINT e S3_BUCKET di .env.test). */
export function testS3Location(): { endpoint: string; bucket: string } {
  return { endpoint: testEnvValue('S3_ENDPOINT'), bucket: testEnvValue('S3_BUCKET') };
}

/** Un lavoro che exportsBuildJob ha accodato sul boss finto. */
export interface SentJob {
  name: string;
  data: Record<string, unknown>;
  options: object;
}

/**
 * Esegue nel processo dei test il lavoro exports.build con i dati dati, come lo eseguirebbe il worker al primo
 * tentativo: restituisce l'esito del lavoro e i lavori (le email) che ha accodato.
 */
export async function runExportsBuild(data: { exportId: string; shopId: string }) {
  applyWorkerEnvironment();
  const { exportsBuildJob } = await import('../../../src/server/jobs/exports-build');
  const sent: SentJob[] = [];
  const boss: JobSender = {
    send: async (name, jobData, options) => {
      sent.push({ name, data: jobData as Record<string, unknown>, options });
      return randomUUID();
    },
  };
  const storage = testStorage();
  try {
    const result = await exportsBuildJob(data, { boss, lastAttempt: false, storage, publicBaseDomain: 'localhost' });
    return { result, sent };
  } finally {
    storage.client.destroy();
  }
}

/** Cancella dall'emulatore tutte le versioni e i delete marker delle chiavi date (pulizia). */
export async function deleteExportObjects(keys: readonly string[]): Promise<void> {
  if (keys.length === 0) return;
  applyWorkerEnvironment();
  await deleteObjectsEverywhere(keys);
}

/**
 * Chiude le connessioni aperte dal modulo (app_jobs, e se l'ambiente del worker è stato usato il pool di app_worker
 * del codice e il client di controllo dell'archivio) e rimette process.env com'era.
 */
export async function closeExportsSupport(): Promise<void> {
  const open = jobs;
  jobs = undefined;
  await open?.end();
  const previous = previousEnv;
  if (previous === undefined) return;
  const { closeDb } = await import('../../../src/server/db/client');
  await closeDb();
  closeInvoiceFilesClient();
  for (const name of WORKER_VARIABLES) {
    const value = previous[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  previousEnv = undefined;
}

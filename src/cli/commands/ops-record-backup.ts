// ops:record-backup (08 OPS-003 e OPS-008; §pgBackRest, «Pianificazione» e «Copia specchio»; OPS-T01b, note del piano).
// Sostituisce il segnaposto di FON-T06: cambia solo questo file, mai l'elenco di src/cli.ts. Due forme, lette in
// src/server/ops/backup-runs.ts:
// - normale, da backup.sh e dalla prova mensile: --kind full|diff|mirror|mirror_check --ok|--failed
//   [--duration-s <n>] [--size-bytes <n>] [--message <testo>];
// - --args-from-env, solo dal comando forzato di produzione della copia specchio (authorized_keys di deploy):
//   --kind mirror --args-from-env SSH_ORIGINAL_COMMAND, con gli altri argomenti, solo numerici, nella variabile.
// Scrive una riga di ops_backup_runs con il proprietario: finished_at = now() e started_at = now() meno la durata (senza
// durata le due ore coincidono). Stampa «Registrato: <kind> riuscito.» o «… fallito.».
// Codici d'uscita: 0 riga scritta; 2 uso sbagliato, prima di aprire connessioni; 1 errore (runCli).
import { sql } from 'drizzle-orm';
import { createOwnerConnection, type OwnerConnection } from '@/server/db/owner-client';
import { opsBackupRuns } from '@/server/db/schema';
import { type BackupRunRecord, parseRecordBackupArgs } from '@/server/ops/backup-runs';
import type { CliCommand, CliCommandContext } from '../run';

const NAME = 'ops:record-backup';
const USAGE =
  `Uso: ${NAME} --kind full|diff|mirror|mirror_check --ok|--failed [--duration-s <n>] [--size-bytes <n>] ` +
  '[--message <testo>]\n' +
  `     ${NAME} --kind mirror --args-from-env SSH_ORIGINAL_COMMAND   (solo il comando forzato della copia specchio)`;
const USAGE_EXIT_CODE = 2;

/** Scrive la riga di ops_backup_runs, con l'ora del database: finished_at = now(), started_at = now() − durata. */
export async function insertBackupRun(db: OwnerConnection['db'], record: BackupRunRecord): Promise<void> {
  await db.insert(opsBackupRuns).values({
    kind: record.kind,
    ok: record.ok,
    sizeBytes: record.sizeBytes,
    message: record.message,
    finishedAt: sql`now()`,
    startedAt: sql`now() - make_interval(secs => ${record.durationS ?? 0}::double precision)`,
  });
}

/** Scrive la riga del record con la connessione del proprietario e stampa l'esito; il codice d'uscita. */
export async function writeBackupRun(
  { env, io }: Pick<CliCommandContext, 'env' | 'io'>,
  record: BackupRunRecord,
): Promise<number> {
  const owner = createOwnerConnection(env.DATABASE_OWNER_URL);
  try {
    await insertBackupRun(owner.db, record);
    io.out(`Registrato: ${record.kind} ${record.ok ? 'riuscito' : 'fallito'}.`);
    return 0;
  } finally {
    await owner.close().catch(() => undefined);
  }
}

export const command: CliCommand = {
  description: '--kind full|diff|mirror|mirror_check --ok|--failed … — registra l’esito di un backup (OPS-003).',
  run,
};

async function run(context: CliCommandContext): Promise<number> {
  const parsed = parseRecordBackupArgs(context.args, (name) => process.env[name]);
  if (parsed.type === 'usage') {
    context.io.err(parsed.message);
    context.io.err(USAGE);
    return USAGE_EXIT_CODE;
  }
  return writeBackupRun(context, parsed.record);
}

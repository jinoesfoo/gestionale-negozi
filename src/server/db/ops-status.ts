// La lettura delle tabelle operative per la pagina Sistema del pannello (07 ADM-009 e §Letture, 08 §Tabelle operative;
// ADM-T07, nota (3) del piano), con il client dell'app (app_user, che ha solo SELECT). Per ciascuno dei quattro
// gruppi di ops_backup_runs (backup full o diff, restore_test, mirror, mirror_check) l'ultima riga per finished_at e la
// data dell'ultima riuscita: così valgono insieme «esito e data dell'ultimo backup» e «data dell'ultima copia specchio
// riuscita». Più l'ultima rilevazione di ops_host_metrics. Le tabelle non hanno shop_id: nessun contesto di negozio.
// Tutte le letture stanno in una transazione di sola lettura REPEATABLE READ (dalla revisione di ADM-T07): vedono la
// stessa fotografia, così una riga registrata da ops:record-backup durante la lettura non dà un'«ultima riuscita»
// più recente dell'ultima esecuzione.
import { and, desc, eq, inArray } from 'drizzle-orm';
import { getDb } from './client';
import { toDbError } from './errors';
import { type BACKUP_RUN_KINDS, opsBackupRuns, opsHostMetrics } from './schema';

/** Il tipo di una riga di ops_backup_runs. */
export type BackupKind = (typeof BACKUP_RUN_KINDS)[number];

/** Una riga di ops_backup_runs. */
export interface BackupRun {
  readonly id: string;
  readonly kind: BackupKind;
  readonly startedAt: Date;
  readonly finishedAt: Date;
  readonly ok: boolean;
  readonly sizeBytes: number | null;
  readonly message: string | null;
}

/**
 * Un gruppo di righe: l'ultima per finished_at (null senza righe) e il finished_at dell'ultima riuscita (null se
 * nessuna è riuscita), uguale a quello dell'ultima quando l'ultima è riuscita.
 */
export interface RunGroup {
  readonly latest: BackupRun | null;
  readonly lastSuccessAt: Date | null;
}

/** L'ultima rilevazione dell'uso del disco e della memoria dell'host. */
export interface HostMetric {
  readonly recordedAt: Date;
  readonly diskUsedPct: number;
  readonly memUsedPct: number;
}

export interface OpsStatus {
  readonly backup: RunGroup;
  readonly restoreTest: RunGroup;
  readonly mirror: RunGroup;
  readonly mirrorCheck: RunGroup;
  readonly hostMetric: HostMetric | null;
}

const RUN_COLUMNS = {
  id: opsBackupRuns.id,
  kind: opsBackupRuns.kind,
  startedAt: opsBackupRuns.startedAt,
  finishedAt: opsBackupRuns.finishedAt,
  ok: opsBackupRuns.ok,
  sizeBytes: opsBackupRuns.sizeBytes,
  message: opsBackupRuns.message,
};

/** La transazione di lettura del client dell'app. */
type ReadTransaction = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

async function readGroup(tx: ReadTransaction, kinds: readonly BackupKind[]): Promise<RunGroup> {
  const [latest] = await tx
    .select(RUN_COLUMNS)
    .from(opsBackupRuns)
    .where(inArray(opsBackupRuns.kind, [...kinds]))
    .orderBy(desc(opsBackupRuns.finishedAt), desc(opsBackupRuns.id))
    .limit(1);
  if (latest === undefined) return { latest: null, lastSuccessAt: null };
  if (latest.ok) return { latest, lastSuccessAt: latest.finishedAt };
  const [success] = await tx
    .select({ finishedAt: opsBackupRuns.finishedAt })
    .from(opsBackupRuns)
    .where(and(inArray(opsBackupRuns.kind, [...kinds]), eq(opsBackupRuns.ok, true)))
    .orderBy(desc(opsBackupRuns.finishedAt))
    .limit(1);
  return { latest, lastSuccessAt: success?.finishedAt ?? null };
}

async function readHostMetric(tx: ReadTransaction): Promise<HostMetric | null> {
  const [metric] = await tx
    .select({
      recordedAt: opsHostMetrics.recordedAt,
      diskUsedPct: opsHostMetrics.diskUsedPct,
      memUsedPct: opsHostMetrics.memUsedPct,
    })
    .from(opsHostMetrics)
    .orderBy(desc(opsHostMetrics.recordedAt))
    .limit(1);
  return metric ?? null;
}

/** Lo stato delle tabelle operative; un errore del database esce come DbError, senza valori. */
export async function readOpsStatus(): Promise<OpsStatus> {
  try {
    return await getDb().transaction(
      async (tx) => ({
        // Una connessione sola: le letture vanno una dopo l'altra.
        backup: await readGroup(tx, ['full', 'diff']),
        restoreTest: await readGroup(tx, ['restore_test']),
        mirror: await readGroup(tx, ['mirror']),
        mirrorCheck: await readGroup(tx, ['mirror_check']),
        hostMetric: await readHostMetric(tx),
      }),
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  } catch (error) {
    throw toDbError(error);
  }
}

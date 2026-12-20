// La lettura del database per GET /api/health/deep (08 OPS-010; OPS-T04, note del piano del 17/12/2026,
// «/api/health/deep»), con il client dell'app (app_user, che sulle tabelle operative ha solo SELECT). In una sola
// transazione di sola lettura REPEATABLE READ, così tutte le letture vedono la stessa fotografia: now() del database,
// da cui si misurano le età (00 §5); il finished_at dell'ultima riuscita dei backup (full o diff), della copia specchio
// (mirror, senza mirror_check) e della prova di ripristino (restore_test) in ops_backup_runs; l'ultima rilevazione del
// disco in ops_host_metrics; last_archived_time e last_failed_time di pg_stat_archiver. Le tabelle non hanno shop_id:
// nessun contesto di negozio. Un errore del database esce come DbError, senza valori (00 §4.2).
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from './client';
import { toDbError } from './errors';
import type { BackupKind } from './ops-status';
import { opsBackupRuns, opsHostMetrics } from './schema';

/** Lo stato letto dal database per i controlli di /api/health/deep. */
export interface DeepHealthSnapshot {
  /** now() del database: l'istante da cui si misurano le età. */
  readonly dbNow: Date;
  /** L'ultimo backup full o diff riuscito, o null. */
  readonly lastBackupOkAt: Date | null;
  /** L'ultima copia specchio riuscita (kind mirror), o null. */
  readonly lastMirrorOkAt: Date | null;
  /** L'ultima prova di ripristino riuscita (kind restore_test), o null. */
  readonly lastRestoreTestOkAt: Date | null;
  /** L'ultima rilevazione di ops_host_metrics, o null senza rilevazioni. */
  readonly hostMetric: { readonly recordedAt: Date; readonly diskUsedPct: number } | null;
  /** last_archived_time e last_failed_time di pg_stat_archiver. */
  readonly walArchive: { readonly lastArchivedAt: Date | null; readonly lastFailedAt: Date | null };
}

/** La transazione di lettura del client dell'app. */
type ReadTransaction = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

/** La riga della lettura senza tabelle del progetto (un tipo letterale, per execute). */
type ClockRow = {
  dbNow: Date | string;
  lastArchivedAt: Date | string | null;
  lastFailedAt: Date | string | null;
};

/** Le query scritte a mano danno i timestamptz come testo (Drizzle sostituisce il parser di pg). */
const toDate = (value: Date | string) => {
  const date = value instanceof Date ? value : new Date(value);
  // Una data che non si legge fa fallire l'istantanea, e con lei i suoi controlli: con NaN ogni confronto di età
  // sarebbe falso, cioè un «ok» per sbaglio (rilettura anticipata di OPS-T04, B1).
  if (Number.isNaN(date.getTime())) throw new Error('Data del database non leggibile.');
  return date;
};
const toDateOrNull = (value: Date | string | null) => (value === null ? null : toDate(value));

async function lastSuccessAt(tx: ReadTransaction, kinds: readonly BackupKind[]): Promise<Date | null> {
  const [success] = await tx
    .select({ finishedAt: opsBackupRuns.finishedAt })
    .from(opsBackupRuns)
    .where(and(inArray(opsBackupRuns.kind, [...kinds]), eq(opsBackupRuns.ok, true)))
    .orderBy(desc(opsBackupRuns.finishedAt))
    .limit(1);
  return success?.finishedAt ?? null;
}

/** Lo stato per /api/health/deep; un errore del database esce come DbError, senza valori. */
export async function readDeepHealthSnapshot(): Promise<DeepHealthSnapshot> {
  try {
    return await getDb().transaction(
      async (tx) => {
        // Il limite di 5 secondi di /api/health/deep abbandona solo la promessa: questo libera anche la connessione del
        // pool, se una lettura aspetta un blocco o è lenta (rilettura anticipata di OPS-T04, B3). Vale 5 secondi per
        // ogni istruzione, e lo applica il server: con un database fermo o irraggiungibile la connessione resta
        // occupata fino all'errore di rete.
        await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
        // Una connessione sola: le letture vanno una dopo l'altra. pg_stat_archiver ha sempre una riga.
        const clock = await tx.execute<ClockRow>(sql`
          SELECT now() AS "dbNow", last_archived_time AS "lastArchivedAt", last_failed_time AS "lastFailedAt"
            FROM pg_stat_archiver`);
        const row = clock.rows[0];
        if (row === undefined) throw new Error('pg_stat_archiver senza righe.');
        const lastBackupOkAt = await lastSuccessAt(tx, ['full', 'diff']);
        const lastMirrorOkAt = await lastSuccessAt(tx, ['mirror']);
        const lastRestoreTestOkAt = await lastSuccessAt(tx, ['restore_test']);
        const [metric] = await tx
          .select({ recordedAt: opsHostMetrics.recordedAt, diskUsedPct: opsHostMetrics.diskUsedPct })
          .from(opsHostMetrics)
          .orderBy(desc(opsHostMetrics.recordedAt))
          .limit(1);
        return {
          dbNow: toDate(row.dbNow),
          lastBackupOkAt,
          lastMirrorOkAt,
          lastRestoreTestOkAt,
          hostMetric: metric ?? null,
          walArchive: {
            lastArchivedAt: toDateOrNull(row.lastArchivedAt),
            lastFailedAt: toDateOrNull(row.lastFailedAt),
          },
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  } catch (error) {
    throw toDbError(error);
  }
}

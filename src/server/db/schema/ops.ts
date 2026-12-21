// Tabelle operative (08 §Tabelle operative; 07 ADM-009; ADM-T07, nota (2) del piano), senza shop_id e senza RLS:
// - ops_backup_runs: una riga per backup (full, diff), prova di ripristino (restore_test), copia specchio (mirror) e
//   verifica dello specchio (mirror_check), con esito, durata (started_at, finished_at), dimensione e messaggio
//   (OPS-003, OPS-004, OPS-008);
// - ops_host_metrics: l'uso del disco e della memoria dell'host, una riga ogni 5 minuti (timer host-metrics, OPS-T04).
// Le scrivono solo i comandi della CLI con le credenziali del proprietario (OPS-T01b e OPS-T04); app_user le legge per
// la pagina Sistema, app_worker no: REVOKE ALL e GRANT SELECT stanno nella migrazione scritta a mano 0023.
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, pgTable, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/** I tipi di riga di ops_backup_runs (08 §Tabelle operative), nell'ordine del CHECK. */
export const BACKUP_RUN_KINDS = ['full', 'diff', 'restore_test', 'mirror', 'mirror_check'] as const;

export const opsBackupRuns = pgTable(
  'ops_backup_runs',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    kind: text('kind', { enum: BACKUP_RUN_KINDS }).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }).notNull().defaultNow(),
    ok: boolean('ok').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    message: text('message'),
  },
  (table) => [
    check('ops_backup_runs_kind_check', sql`kind IN ('full', 'diff', 'restore_test', 'mirror', 'mirror_check')`),
    check('ops_backup_runs_finished_after_started_check', sql`finished_at >= started_at`),
    check('ops_backup_runs_size_bytes_check', sql`size_bytes >= 0`),
    index('ops_backup_runs_kind_finished_at_idx').on(table.kind, table.finishedAt.desc()),
  ],
);

export const opsHostMetrics = pgTable(
  'ops_host_metrics',
  {
    recordedAt: timestamp('recorded_at', { withTimezone: true }).primaryKey().defaultNow(),
    diskUsedPct: smallint('disk_used_pct').notNull(),
    memUsedPct: smallint('mem_used_pct').notNull(),
  },
  () => [
    check('ops_host_metrics_disk_used_pct_check', sql`disk_used_pct BETWEEN 0 AND 100`),
    check('ops_host_metrics_mem_used_pct_check', sql`mem_used_pct BETWEEN 0 AND 100`),
  ],
);

// Il conteggio dei lavori falliti dell'ultima ora (07 ADM-009 e §Letture, 08 OPS-010; ADM-T07, nota (3) del piano):
// pg-boss espone solo il cumulativo failedCount di ogni coda, quindi si contano le righe di pgboss.job con
// state = 'failed' e completed_on nell'ultima ora. Si esegue con boss.getDb() dell'istanza dell'app, cioè con la
// connessione di app_jobs, proprietario dello schema pgboss: lo usano la pagina Sistema e /api/health/deep (OPS-T04).

/** La parte di IDatabase di pg-boss (boss.getDb()) che serve qui. */
export interface SqlExecutor {
  executeSql(text: string, values?: unknown[]): Promise<{ rows: readonly unknown[] }>;
}

const RECENT_FAILED_JOBS_SQL = `SELECT count(*)::int AS failed
  FROM pgboss.job
 WHERE state = 'failed' AND completed_on > now() - interval '1 hour'`;

/** Il numero di lavori falliti nell'ultima ora, in tutte le code. */
export async function countRecentFailedJobs(db: SqlExecutor): Promise<number> {
  const { rows } = await db.executeSql(RECENT_FAILED_JOBS_SQL);
  const failed = (rows[0] as { failed?: unknown } | undefined)?.failed;
  if (typeof failed !== 'number' || !Number.isInteger(failed) || failed < 0) {
    throw new Error('Conteggio dei lavori falliti non leggibile.');
  }
  return failed;
}

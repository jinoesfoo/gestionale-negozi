import { afterAll, describe, expect, it } from 'vitest';
import { getAppBoss, stopAppBoss } from '@/server/jobs/app-boss';
import { countRecentFailedJobs } from '@/server/jobs/failed-jobs';
import { closeRolePools, rolePool } from '../../fixtures/db';

// Il conteggio dei lavori falliti dell'ultima ora, countRecentFailedJobs(db) di src/server/jobs/failed-jobs.ts (07
// ADM-009 e §Letture, 08 OPS-010; ADM-T07, nota (3) del piano): su pgboss.job, state = 'failed' AND completed_on >
// now() - interval '1 hour', eseguito con boss.getDb() (la connessione di app_jobs), perché pg-boss espone solo il
// cumulativo failedCount; OPS-T04 lo riusa in /api/health/deep.
// Le righe di prova si scrivono con app_jobs, proprietario di pgboss, dentro una transazione REPEATABLE READ annullata
// alla fine: il conteggio passa da un `db` con la stessa forma di IDatabase di pg-boss (executeSql) sulla connessione
// della transazione, così vede le righe di prova e non i lavori che i file in parallelo fanno fallire nel frattempo.
// La coda delle righe di prova è exports.cleanup, creata con le altre da ensureQueues nella preparazione (la chiave
// esterna di pgboss.job vuole una coda esistente).

const QUEUE = 'exports.cleanup';

afterAll(async () => {
  await stopAppBoss();
  await closeRolePools();
});

describe('countRecentFailedJobs (src/server/jobs/failed-jobs.ts)', () => {
  it('ADM-009 OPS-010: conta i lavori failed con completed_on nell’ultima ora, non quelli più vecchi né quelli in altri stati', async () => {
    const client = await rolePool('jobs').connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      const db = {
        executeSql: async (text: string, values?: unknown[]) => client.query(text, values),
      };
      const before = await countRecentFailedJobs(db);
      expect(Number.isInteger(before)).toBe(true);
      expect(before).toBeGreaterThanOrEqual(0);
      await client.query(
        `INSERT INTO pgboss.job (name, state, started_on, completed_on) VALUES
           ($1, 'failed', now() - interval '6 minutes', now() - interval '5 minutes'),
           ($1, 'failed', now() - interval '60 minutes', now() - interval '59 minutes'),
           ($1, 'failed', now() - interval '62 minutes', now() - interval '61 minutes'),
           ($1, 'failed', now() - interval '2 days', now() - interval '1 day'),
           ($1, 'completed', now() - interval '6 minutes', now() - interval '5 minutes'),
           ($1, 'cancelled', null, now() - interval '5 minutes'),
           ($1, 'active', now() - interval '5 minutes', null),
           ($1, 'created', null, null)`,
        [QUEUE],
      );
      const after = await countRecentFailedJobs(db);
      expect(after - before).toBe(2);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('ADM-009 OPS-010: con boss.getDb() dell’istanza dell’app restituisce un numero intero non negativo', async () => {
    const count = await countRecentFailedJobs((await getAppBoss()).getDb());
    expect(typeof count).toBe('number');
    expect(Number.isInteger(count)).toBe(true);
    expect(count).toBeGreaterThanOrEqual(0);
  });
});

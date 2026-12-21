import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appVersion } from '@/config/env';
import { loadSystemStatus } from '@/server/admin/system-status';
import { closeDb } from '@/server/db/client';
import { readOpsStatus } from '@/server/db/ops-status';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { QUEUES } from '@/server/jobs/queues';
import { closeRolePools, rolePool } from '../../fixtures/db';

// Le tabelle operative e la loro lettura (07 ADM-009 e §Letture, 08 §Tabelle operative, OPS-003; ADM-T07, note (2),
// (3) e (5) del piano). Le tabelle ops_backup_runs e ops_host_metrics nascono qui; le scrive solo il proprietario (i
// comandi di OPS-T01b e OPS-T04), app_user le legge e basta, app_worker e app_jobs non le vedono.
// readOpsStatus() legge con il client dell'app (app_user): per ciascuno dei quattro gruppi (backup full o diff,
// restore_test, mirror, mirror_check) l'ultima riga per finished_at e la data dell'ultima riuscita (lastSuccessAt:
// finished_at dell'ultima riga con ok, la stessa dell'ultima quando l'ultima è riuscita), più l'ultima riga di
// ops_host_metrics. Le tabelle sono condivise con le altre prove: le righe di questo file stanno in un intervallo del
// futuro (dal 2999), così sono le ultime qualunque cosa ci sia già, e si cancellano prima e dopo; le prove che non
// devono lasciare righe girano in una transazione del proprietario annullata.

const owner = () => rolePool('owner');
const FUTURE = '2999-01-01T00:00:00Z';
const BASE_MS = Date.parse('2999-06-01T00:00:00Z');
const HOUR_MS = 3_600_000;
/** Un istante dell'intervallo delle prove: `hours` ore dopo la base. */
const at = (hours: number) => new Date(BASE_MS + hours * HOUR_MS);

interface RunRow {
  kind: string;
  startedHours: number;
  finishedHours: number;
  ok: boolean;
  sizeBytes?: number;
  message?: string;
}

const RUNS: readonly RunRow[] = [
  // Backup: l'ultimo è un differenziale riuscito, dopo un completo fallito e un completo riuscito. La prova di
  // ripristino più tarda non conta fra i backup.
  { kind: 'full', startedHours: 0, finishedHours: 1, ok: true, sizeBytes: 1_000 },
  { kind: 'full', startedHours: 1.5, finishedHours: 2, ok: false, message: 'prova: completo fallito' },
  { kind: 'diff', startedHours: 2.5, finishedHours: 3, ok: true, sizeBytes: 5_000_000_000 },
  // Prova di ripristino: l'ultima è riuscita, una più vecchia no.
  { kind: 'restore_test', startedHours: 0, finishedHours: 0.25, ok: false, message: 'prova: ripristino fallito' },
  { kind: 'restore_test', startedHours: 3.5, finishedHours: 4, ok: true },
  // Copia specchio: l'ultima è fallita, la riuscita è prima.
  { kind: 'mirror', startedHours: 0.5, finishedHours: 1, ok: true, sizeBytes: 123 },
  { kind: 'mirror', startedHours: 4.5, finishedHours: 5, ok: false, message: 'prova: specchio fallito' },
  // Verifica dello specchio: una fallita, poi una riuscita.
  { kind: 'mirror_check', startedHours: 1.5, finishedHours: 2, ok: false, message: 'prova: verifica fallita' },
  { kind: 'mirror_check', startedHours: 5.5, finishedHours: 6, ok: true },
];

const ids = new Map<string, string>();

async function deleteFutureRows(): Promise<void> {
  await owner().query('DELETE FROM public.ops_backup_runs WHERE finished_at >= $1', [FUTURE]);
  await owner().query('DELETE FROM public.ops_host_metrics WHERE recorded_at >= $1', [FUTURE]);
}

beforeAll(async () => {
  await deleteFutureRows();
  for (const run of RUNS) {
    const result = await owner().query<{ id: string }>(
      `INSERT INTO public.ops_backup_runs (kind, started_at, finished_at, ok, size_bytes, message)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id::text AS id`,
      [run.kind, at(run.startedHours), at(run.finishedHours), run.ok, run.sizeBytes ?? null, run.message ?? null],
    );
    ids.set(`${run.kind}@${run.finishedHours}`, result.rows[0]!.id);
  }
  await owner().query(
    `INSERT INTO public.ops_host_metrics (recorded_at, disk_used_pct, mem_used_pct) VALUES ($1, 42, 63), ($2, 43, 64)`,
    [at(1), at(2)],
  );
});

afterAll(async () => {
  await deleteFutureRows();
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

/** Una transazione del proprietario annullata alla fine: le prove dei vincoli non lasciano righe. */
async function inRolledBack<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await owner().connect();
  try {
    await client.query('BEGIN');
    return await work(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

/** L'errore di PostgreSQL di un'istruzione eseguita in un punto di salvataggio (la transazione resta usabile). */
async function failure(client: PoolClient, text: string, values: unknown[] = []): Promise<{ code?: string }> {
  await client.query('SAVEPOINT prova');
  try {
    await client.query(text, values);
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT prova');
    return error as { code?: string };
  }
  await client.query('RELEASE SAVEPOINT prova');
  return {};
}

describe('readOpsStatus (src/server/db/ops-status.ts)', () => {
  it('ADM-009 OPS-003: per backup (full o diff), prova di ripristino, copia specchio e verifica dà l’ultima riga per finished_at con i suoi campi e la data dell’ultima riuscita', async () => {
    const status = await readOpsStatus();

    expect(status.backup.latest).toEqual({
      id: ids.get('diff@3'),
      kind: 'diff',
      startedAt: at(2.5),
      finishedAt: at(3),
      ok: true,
      sizeBytes: 5_000_000_000,
      message: null,
    });
    expect(status.backup.lastSuccessAt).toEqual(at(3));

    expect(status.restoreTest.latest).toMatchObject({ id: ids.get('restore_test@4'), kind: 'restore_test', ok: true });
    expect(status.restoreTest.latest?.finishedAt).toEqual(at(4));
    expect(status.restoreTest.lastSuccessAt).toEqual(at(4));

    expect(status.mirror.latest).toEqual({
      id: ids.get('mirror@5'),
      kind: 'mirror',
      startedAt: at(4.5),
      finishedAt: at(5),
      ok: false,
      sizeBytes: null,
      message: 'prova: specchio fallito',
    });
    expect(status.mirror.lastSuccessAt).toEqual(at(1));

    expect(status.mirrorCheck.latest).toMatchObject({ id: ids.get('mirror_check@6'), kind: 'mirror_check', ok: true });
    expect(status.mirrorCheck.lastSuccessAt).toEqual(at(6));
  });

  it('ADM-009: dà l’ultima rilevazione di disco e memoria di ops_host_metrics', async () => {
    const status = await readOpsStatus();
    expect(status.hostMetric).toEqual({ recordedAt: at(2), diskUsedPct: 43, memUsedPct: 64 });
  });
});

describe('tabelle operative (08 §Tabelle operative)', () => {
  it('ADM-009 OPS-003: ops_backup_runs ha id uuidv7, started_at e finished_at predefiniti a now(), size_bytes e message facoltativi', async () => {
    const row = await inRolledBack(async (client) => {
      const result = await client.query(
        `INSERT INTO public.ops_backup_runs (kind, ok) VALUES ('full', true)
         RETURNING uuid_extract_version(id) AS version, started_at = now() AS started_now,
                   finished_at = now() AS finished_now, size_bytes, message`,
      );
      return result.rows[0];
    });
    expect(row).toEqual({ version: 7, started_now: true, finished_now: true, size_bytes: null, message: null });
  });

  it('ADM-009 OPS-003: i vincoli di ops_backup_runs rifiutano un kind fuori dai cinque valori, finished_at prima di started_at, size_bytes negativa e kind o ok mancanti; i cinque valori passano', async () => {
    await inRolledBack(async (client) => {
      for (const kind of ['full', 'diff', 'restore_test', 'mirror', 'mirror_check']) {
        expect(
          await failure(client, 'INSERT INTO public.ops_backup_runs (kind, ok) VALUES ($1, true)', [kind]),
          kind,
        ).toEqual({});
      }
      const cases: ReadonlyArray<{ label: string; text: string; values: unknown[]; code: string }> = [
        {
          label: 'kind fuori elenco',
          text: 'INSERT INTO public.ops_backup_runs (kind, ok) VALUES ($1, true)',
          values: ['weekly'],
          code: '23514',
        },
        {
          label: 'finished_at prima di started_at',
          text: `INSERT INTO public.ops_backup_runs (kind, ok, started_at, finished_at)
                 VALUES ('full', true, now(), now() - interval '1 second')`,
          values: [],
          code: '23514',
        },
        {
          label: 'size_bytes negativa',
          text: "INSERT INTO public.ops_backup_runs (kind, ok, size_bytes) VALUES ('full', true, -1)",
          values: [],
          code: '23514',
        },
        {
          label: 'kind mancante',
          text: 'INSERT INTO public.ops_backup_runs (ok) VALUES (true)',
          values: [],
          code: '23502',
        },
        {
          label: 'ok mancante',
          text: "INSERT INTO public.ops_backup_runs (kind) VALUES ('full')",
          values: [],
          code: '23502',
        },
      ];
      for (const { label, text, values, code } of cases) {
        expect(await failure(client, text, values), label).toMatchObject({ code });
      }
    });
  });

  it('ADM-009: ops_host_metrics ha recorded_at predefinito a now() come chiave, e i vincoli rifiutano percentuali fuori da 0–100 o mancanti', async () => {
    await inRolledBack(async (client) => {
      const inserted = await client.query(
        `INSERT INTO public.ops_host_metrics (disk_used_pct, mem_used_pct) VALUES (0, 100)
         RETURNING recorded_at = now() AS recorded_now`,
      );
      expect(inserted.rows).toEqual([{ recorded_now: true }]);
      const cases: ReadonlyArray<{ label: string; text: string; code: string }> = [
        {
          label: 'stesso recorded_at',
          text: 'INSERT INTO public.ops_host_metrics (disk_used_pct, mem_used_pct) VALUES (1, 1)',
          code: '23505',
        },
        {
          label: 'disco oltre 100',
          text: "INSERT INTO public.ops_host_metrics (recorded_at, disk_used_pct, mem_used_pct) VALUES (now() + interval '1 second', 101, 1)",
          code: '23514',
        },
        {
          label: 'memoria negativa',
          text: "INSERT INTO public.ops_host_metrics (recorded_at, disk_used_pct, mem_used_pct) VALUES (now() + interval '2 seconds', 1, -1)",
          code: '23514',
        },
        {
          label: 'disco mancante',
          text: "INSERT INTO public.ops_host_metrics (recorded_at, mem_used_pct) VALUES (now() + interval '3 seconds', 1)",
          code: '23502',
        },
      ];
      for (const { label, text, code } of cases) {
        expect(await failure(client, text), label).toMatchObject({ code });
      }
    });
  });

  it('NEG-012 ADM-009: app_user legge le due tabelle e non le scrive; app_worker e app_jobs non le leggono', async () => {
    for (const table of ['ops_backup_runs', 'ops_host_metrics']) {
      await expect(rolePool('app').query(`SELECT count(*) FROM public.${table}`), table).resolves.toBeDefined();
      for (const statement of [
        table === 'ops_backup_runs'
          ? "INSERT INTO public.ops_backup_runs (kind, ok) VALUES ('full', true)"
          : 'INSERT INTO public.ops_host_metrics (disk_used_pct, mem_used_pct) VALUES (1, 1)',
        `UPDATE public.${table} SET ${table === 'ops_backup_runs' ? 'ok = ok' : 'disk_used_pct = disk_used_pct'} WHERE false`,
        `DELETE FROM public.${table} WHERE false`,
        `TRUNCATE public.${table}`,
      ]) {
        await expect(rolePool('app').query(statement), `app_user: ${statement}`).rejects.toMatchObject({
          code: '42501',
        });
      }
      for (const role of ['worker', 'jobs'] as const) {
        await expect(
          rolePool(role).query(`SELECT count(*) FROM public.${table}`),
          `${role}: ${table}`,
        ).rejects.toMatchObject({ code: '42501' });
      }
    }
  });
});

describe('loadSystemStatus con le fonti vere (src/server/admin/system-status.ts)', () => {
  it('ADM-009: legge versione, righe operative (app_user), code di queues.ts con i conteggi di getQueues() e lavori falliti dell’ultima ora (app_jobs)', async () => {
    const status = await loadSystemStatus({
      // Nelle prove Caddy non c'è: i certificati si provano in tests/unit/server/ops/cert.test.ts.
      certificateExpiry: async () => {
        throw new Error('nessun Caddy nelle prove');
      },
    });
    expect(status.version).toBe(appVersion(process.env));

    expect(status.ops.available).toBe(true);
    if (status.ops.available) {
      expect(status.ops.value.backup.latest?.id).toBe(ids.get('diff@3'));
      expect(status.ops.value.hostMetric).toEqual({ recordedAt: at(2), diskUsedPct: 43, memUsedPct: 64 });
    }

    expect(status.queues.available).toBe(true);
    if (status.queues.available) {
      expect(status.queues.value.map((queue) => queue.name)).toEqual(QUEUES.map((queue) => queue.name));
      for (const queue of status.queues.value) {
        for (const count of [queue.queued, queue.active, queue.failed]) {
          expect(Number.isInteger(count), queue.name).toBe(true);
          expect(count, queue.name).toBeGreaterThanOrEqual(0);
        }
      }
    }

    expect(status.failedJobs.available).toBe(true);
    if (status.failedJobs.available) {
      expect(Number.isInteger(status.failedJobs.value)).toBe(true);
      expect(status.failedJobs.value).toBeGreaterThanOrEqual(0);
    }

    expect(status.certificates.root.expiresAt).toEqual({ available: false });
    expect(status.certificates.wildcard.expiresAt).toEqual({ available: false });
  });
});

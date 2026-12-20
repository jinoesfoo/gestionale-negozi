import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET, dynamic, runtime } from '@/app/api/health/deep/route';
import { closeDb } from '@/server/db/client';
import { readDeepHealthSnapshot } from '@/server/db/health-deep';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { countRecentFailedJobs } from '@/server/jobs/failed-jobs';
import { DEEP_CHECK_NAMES, defaultDeepHealthSources, evaluateDeepHealth } from '@/server/ops/health-deep';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { insertSdiInvoice } from '../../fixtures/sdi-invoices';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';

// GET /api/health/deep con il database vero (08 OPS-010; OPS-T04, note del piano del 17/12/2026, «/api/health/deep»).
// - readDeepHealthSnapshot() di src/server/db/health-deep.ts legge, con il client dell'app (app_user) in una
//   transazione di sola lettura, now() del database, l'ultima riuscita di full/diff, di mirror e di restore_test in
//   ops_backup_runs, l'ultima riga di ops_host_metrics e last_archived_time e last_failed_time di pg_stat_archiver.
//   Le tabelle operative sono condivise con le altre prove, che girano in parallelo: ops-status.test.ts vi scrive righe
//   dal 2999 e le cancella alla fine, ops-cli.test.ts righe con now(). Le righe di questo file stanno nel 2998, così
//   sono le ultime appena ops-status.test.ts ha finito: la lettura si fa quando non ci sono righe dal 2999 (prima e
//   dopo), aspettando al più 50 secondi.
// - evaluateDeepHealth con le fonti predefinite: i lavori falliti si contano dentro una transazione REPEATABLE READ di
//   app_jobs annullata alla fine, come in failed-jobs.test.ts, così i lavori che i file in parallelo fanno fallire non
//   cambiano il conteggio; per le fatture SDI vale la funzione vera, sdi_invoices_stale(3), guardata solo sulle righe
//   di questo file (sdi_invoices è solo in aggiunta: le righe vecchie di altri file restano nel database dei test).
// - La route vera: 401 senza token; con HEALTH_TOKEN di .env.test, 200 o 503 con i soli nomi dei controlli (il
//   certificato servito da Caddy qui non si legge).

const owner = () => rolePool('owner');
const HOUR_MS = 3_600_000;
const MINUTE = 1;
const DAY_MINUTES = 24 * 60;
const RANGE_START = '2998-01-01T00:00:00Z';
const RANGE_END = '2999-01-01T00:00:00Z';
const BASE_MS = Date.parse('2998-06-01T00:00:00Z');
/** Un istante delle righe di questo file: `hours` ore dopo la base, nel 2998. */
const at = (hours: number) => new Date(BASE_MS + hours * HOUR_MS);
const RUN = randomBytes(4).toString('hex');
const shops: TestShop[] = [];

interface RunRow {
  kind: string;
  finishedHours: number;
  ok: boolean;
}

const RUNS: readonly RunRow[] = [
  // Backup: l'ultimo riuscito è il differenziale; un completo fallito più recente non lo nasconde.
  { kind: 'full', finishedHours: 0, ok: true },
  { kind: 'diff', finishedHours: 2, ok: true },
  { kind: 'full', finishedHours: 4, ok: false },
  // Prova di ripristino: la riuscita è prima di una fallita.
  { kind: 'restore_test', finishedHours: 1, ok: true },
  { kind: 'restore_test', finishedHours: 5, ok: false },
  // Copia specchio: la riuscita è prima di una fallita; la verifica dello specchio (mirror_check) non conta.
  { kind: 'mirror', finishedHours: 1.5, ok: true },
  { kind: 'mirror', finishedHours: 3, ok: false },
  { kind: 'mirror_check', finishedHours: 6, ok: true },
];

async function deleteRangeRows(): Promise<void> {
  await owner().query('DELETE FROM public.ops_backup_runs WHERE finished_at >= $1 AND finished_at < $2', [
    RANGE_START,
    RANGE_END,
  ]);
  await owner().query('DELETE FROM public.ops_host_metrics WHERE recorded_at >= $1 AND recorded_at < $2', [
    RANGE_START,
    RANGE_END,
  ]);
}

beforeAll(async () => {
  await deleteRangeRows();
  for (const run of RUNS) {
    await owner().query(
      `INSERT INTO public.ops_backup_runs (kind, started_at, finished_at, ok, message)
       VALUES ($1, $2, $3, $4, $5)`,
      [run.kind, at(run.finishedHours - 0.25), at(run.finishedHours), run.ok, run.ok ? null : 'prova: health-deep'],
    );
  }
  await owner().query(
    `INSERT INTO public.ops_host_metrics (recorded_at, disk_used_pct, mem_used_pct) VALUES ($1, 41, 50), ($2, 77, 51)`,
    [at(1), at(3)],
  );
});

afterAll(async () => {
  await deleteRangeRows();
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

/** Quante righe delle tabelle operative stanno dopo l'intervallo di questo file (quelle di ops-status.test.ts). */
async function laterRows(): Promise<number> {
  const result = await owner().query<{ n: string }>(
    `SELECT ((SELECT count(*) FROM public.ops_backup_runs WHERE finished_at >= $1)
           + (SELECT count(*) FROM public.ops_host_metrics WHERE recorded_at >= $1))::text AS n`,
    [RANGE_END],
  );
  return Number(result.rows[0]?.n ?? '0');
}

interface ArchiverState {
  clock: Date;
  lastArchivedAt: Date | null;
  lastFailedAt: Date | null;
}

/** L'ora del database e lo stato di pg_stat_archiver, letti dal proprietario. */
async function archiverState(): Promise<ArchiverState> {
  const result = await owner().query<{ clock: Date; archived: Date | null; failed: Date | null }>(
    `SELECT clock_timestamp() AS clock, last_archived_time AS archived, last_failed_time AS failed
       FROM pg_stat_archiver`,
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('pg_stat_archiver senza righe.');
  return { clock: row.clock, lastArchivedAt: row.archived, lastFailedAt: row.failed };
}

/** L'istantanea letta quando non ci sono righe dopo il 2998, prima e dopo la lettura; al più 50 secondi. */
async function snapshotWithoutLaterRows() {
  const deadline = Date.now() + 50_000;
  for (;;) {
    if ((await laterRows()) === 0) {
      const before = await archiverState();
      const snapshot = await readDeepHealthSnapshot();
      const after = await archiverState();
      if ((await laterRows()) === 0) return { snapshot, before, after };
    }
    if (Date.now() > deadline) {
      throw new Error('Le righe dal 2999 di un altro file sono rimaste per più di 50 secondi.');
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

describe('readDeepHealthSnapshot (src/server/db/health-deep.ts)', () => {
  it('OPS-010: dà l’ultima riuscita di full o diff, di mirror e di restore_test (le fallite non contano, nemmeno le più recenti) e l’ultima rilevazione del disco', async () => {
    const { snapshot } = await snapshotWithoutLaterRows();
    expect(snapshot.lastBackupOkAt).toEqual(at(2));
    expect(snapshot.lastMirrorOkAt).toEqual(at(1.5));
    expect(snapshot.lastRestoreTestOkAt).toEqual(at(1));
    expect(snapshot.hostMetric).toEqual({ recordedAt: at(3), diskUsedPct: 77 });
  });

  it('OPS-010: dbNow è now() del database e walArchive è quello di pg_stat_archiver', async () => {
    const { snapshot, before, after } = await snapshotWithoutLaterRows();
    expect(snapshot.dbNow.getTime()).toBeGreaterThanOrEqual(before.clock.getTime());
    expect(snapshot.dbNow.getTime()).toBeLessThanOrEqual(after.clock.getTime());
    // Lo stato dell'archiviazione non cambia di norma fra le due letture; se cambia, vale uno dei due.
    const states = [before, after].map(({ lastArchivedAt, lastFailedAt }) => ({ lastArchivedAt, lastFailedAt }));
    expect(states).toContainEqual(snapshot.walArchive);
  });
});

describe('evaluateDeepHealth con le fonti predefinite', () => {
  /** Le fonti predefinite, con il certificato lontano e senza i controlli della sola produzione. */
  const base = () =>
    defaultDeepHealthSources({
      appEnv: () => 'test',
      certificateExpiry: async () => new Date(Date.now() + 365 * 24 * HOUR_MS),
    });

  // Rilettura anticipata di OPS-T04 (19/12/2026, B6): la riga del compito chiede righe di ops_backup_runs retrodatate
  // per i controlli di età. Le righe di questo file stanno nel 2998 (sono le ultime della tabella condivisa): l'istantanea
  // vera si valuta con dbNow spostato dopo di loro, così l'ultimo backup riuscito (il diff di at(2)) ha 25 ore e 59
  // minuti, poi 26 ore e 1 minuto.
  it('OPS-010: con le righe vere di ops_backup_runs, il backup riuscito più vecchio di 26 ore fa fallire `backup`', async () => {
    const { snapshot } = await snapshotWithoutLaterRows();
    expect(snapshot.lastBackupOkAt).toEqual(at(2));
    const evaluateAt = async (dbNow: Date) =>
      (await evaluateDeepHealth({ ...base(), readSnapshot: async () => ({ ...snapshot, dbNow }) })).failing;
    expect(await evaluateAt(at(2 + 25 + 59 / 60))).not.toContain('backup');
    expect(await evaluateAt(at(2 + 26 + 1 / 60))).toContain('backup');
  });

  // Revisione di OPS-T04 (19/12/2026): lo stesso per gli altri due controlli di età su ops_backup_runs, che valgono
  // solo in produzione. La copia specchio riuscita di at(1.5) ha 47 ore, poi 49 (limite 48); la prova di ripristino
  // riuscita di at(1) ha 39 giorni, poi 41 (limite 40).
  const prod = () =>
    defaultDeepHealthSources({
      appEnv: () => 'prod',
      certificateExpiry: async () => new Date(Date.now() + 365 * 24 * HOUR_MS),
    });

  it('OPS-010: con le righe vere di ops_backup_runs, in produzione la copia specchio riuscita più vecchia di 48 ore fa fallire `mirror`', async () => {
    const { snapshot } = await snapshotWithoutLaterRows();
    expect(snapshot.lastMirrorOkAt).toEqual(at(1.5));
    const evaluateAt = async (dbNow: Date) =>
      (await evaluateDeepHealth({ ...prod(), readSnapshot: async () => ({ ...snapshot, dbNow }) })).failing;
    expect(await evaluateAt(at(1.5 + 47))).not.toContain('mirror');
    expect(await evaluateAt(at(1.5 + 49))).toContain('mirror');
  });

  it('OPS-010: con le righe vere di ops_backup_runs, in produzione la prova di ripristino riuscita più vecchia di 40 giorni fa fallire `restore_test`', async () => {
    const { snapshot } = await snapshotWithoutLaterRows();
    expect(snapshot.lastRestoreTestOkAt).toEqual(at(1));
    const evaluateAt = async (dbNow: Date) =>
      (await evaluateDeepHealth({ ...prod(), readSnapshot: async () => ({ ...snapshot, dbNow }) })).failing;
    expect(await evaluateAt(at(1 + 39 * 24))).not.toContain('restore_test');
    expect(await evaluateAt(at(1 + 41 * 24))).toContain('restore_test');
  });

  it('OPS-010: le fonti predefinite contano i lavori falliti con boss.getDb() e leggono sdi_invoices_stale(3)', async () => {
    const count = await base().countFailedJobs();
    expect(Number.isInteger(count)).toBe(true);
    expect(count).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(await base().staleSdiRowIds())).toBe(true);
  });

  it('OPS-010: 6 lavori falliti completati 2 ore fa non contano; 6 completati 30 minuti fa fanno fallire `failed_jobs`', async () => {
    const client = await rolePool('jobs').connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      const db = { executeSql: async (text: string, values?: unknown[]) => client.query(text, values) };
      const countFailedJobs = () => countRecentFailedJobs(db);
      const evaluate = async () => (await evaluateDeepHealth({ ...base(), countFailedJobs })).failing;
      const before = await countFailedJobs();
      const insert = (completedAgo: string) =>
        client.query(
          `INSERT INTO pgboss.job (name, state, started_on, completed_on)
           SELECT 'exports.cleanup', 'failed', now() - $1::interval - interval '1 minute', now() - $1::interval
             FROM generate_series(1, 6)`,
          [completedAgo],
        );

      await insert('2 hours');
      expect(await countFailedJobs()).toBe(before);
      expect((await evaluate()).includes('failed_jobs')).toBe(before > 5);

      await insert('30 minutes');
      expect(await countFailedJobs()).toBe(before + 6);
      expect(await evaluate()).toContain('failed_jobs');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('OPS-010 ADM-014: una fattura rejected di più di 3 giorni fa fallire `sdi`; dopo la riemissione dello stesso documento il controllo passa', async () => {
    const shop = await createTestShop(owner(), 'deep-sdi');
    shops.push(shop);
    const stale = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_deep_stale`,
      status: 'rejected',
      createdMinutesAgo: 3 * DAY_MINUTES + 10 * MINUTE,
    });
    const young = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_deep_young`,
      status: 'rejected',
      createdMinutesAgo: 3 * DAY_MINUTES - 10 * MINUTE,
    });
    const mine = new Set([stale.id, young.id]);
    // sdi_invoices_stale(3) vera, guardata solo sulle righe di questo file.
    const staleSdiRowIds = async () => (await base().staleSdiRowIds()).filter((id: string) => mine.has(id));
    const evaluate = async () => (await evaluateDeepHealth({ ...base(), staleSdiRowIds })).failing;

    expect(await staleSdiRowIds()).toEqual([stale.id]);
    expect(await evaluate()).toContain('sdi');

    // La riemissione: una riga nuova, non rejected, per la stessa fattura Stripe.
    await insertSdiInvoice(owner(), { shopId: shop.id, stripeInvoiceId: stale.stripeInvoiceId, status: 'queued' });
    expect(await staleSdiRowIds()).toEqual([]);
    expect(await evaluate()).not.toContain('sdi');
  });
});

describe('GET /api/health/deep (la route vera)', () => {
  it('OPS-010: la route gira in Node.js e non è mai statica', () => {
    expect(runtime).toBe('nodejs');
    expect(dynamic).toBe('force-dynamic');
  });

  it('OPS-010: senza token risponde 401', async () => {
    const response = await GET(new Request('http://localhost/api/health/deep'));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ status: 'unauthorized' });
  });

  it('OPS-010: con HEALTH_TOKEN nell’header risponde 200 o 503 con i soli nomi dei controlli, senza il token', async () => {
    const token = process.env.HEALTH_TOKEN;
    expect(token, 'HEALTH_TOKEN manca in .env.test').toBeTruthy();
    const response = await GET(
      new Request('http://localhost/api/health/deep', { headers: { 'x-health-token': token ?? '' } }),
    );
    expect([200, 503]).toContain(response.status);
    const text = await response.text();
    expect(text).not.toContain(token ?? '');
    const body = JSON.parse(text) as { status: string; failing?: string[] };
    if (response.status === 200) {
      expect(body).toEqual({ status: 'ok' });
    } else {
      expect(body.status).toBe('fail');
      expect(body.failing?.length).toBeGreaterThan(0);
      for (const name of body.failing ?? []) expect(DEEP_CHECK_NAMES).toContain(name);
    }
  });
});

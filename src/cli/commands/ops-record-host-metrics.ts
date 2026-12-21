// ops:record-host-metrics <disk_pct> <mem_pct> (08, riga di OPS-T04 e note del piano, «Metriche dell'host»; OPS-010, il
// controllo del disco). Sostituisce il segnaposto di FON-T06: cambia solo questo file, mai l'elenco di src/cli.ts.
// Lo chiama ogni 5 minuti infra/scripts/host-metrics.sh, dal timer host-metrics, con `dc run … migrate node dist/cli.js`.
// Scrive con il proprietario una riga di ops_host_metrics, recorded_at = now() della transazione, e stampa
// «Registrato: disco <d>%, memoria <m>%.». Gli argomenti si leggono in src/server/ops/host-metrics.ts.
// Codici d'uscita: 0 riga scritta; 2 uso sbagliato, prima di aprire connessioni; 1 errore (runCli).
import { sql } from 'drizzle-orm';
import { createOwnerConnection, type OwnerConnection } from '@/server/db/owner-client';
import { opsHostMetrics } from '@/server/db/schema';
import { parseHostMetricsArgs } from '@/server/ops/host-metrics';
import type { CliCommand, CliCommandContext } from '../run';

const NAME = 'ops:record-host-metrics';
const USAGE = `Uso: ${NAME} <disk_pct> <mem_pct>   (due interi da 0 a 100)`;
const USAGE_EXIT_CODE = 2;

/** Una rilevazione: l'uso del disco e della memoria, in percentuale intera. */
export interface HostMetric {
  diskPct: number;
  memPct: number;
}

/** Scrive la riga di ops_host_metrics con la connessione ricevuta, con l'ora del database (now()). */
export async function insertHostMetric(db: OwnerConnection['db'], metric: HostMetric): Promise<void> {
  await db.insert(opsHostMetrics).values({
    recordedAt: sql`now()`,
    diskUsedPct: metric.diskPct,
    memUsedPct: metric.memPct,
  });
}

export const command: CliCommand = {
  description: '<disk_pct> <mem_pct> — registra l’uso del disco e della memoria del server (OPS-T04).',
  run,
};

async function run({ args, env, io }: CliCommandContext): Promise<number> {
  const parsed = parseHostMetricsArgs(args);
  if (parsed.type === 'usage') {
    io.err(parsed.message);
    io.err(USAGE);
    return USAGE_EXIT_CODE;
  }
  const owner = createOwnerConnection(env.DATABASE_OWNER_URL);
  try {
    await insertHostMetric(owner.db, parsed);
    io.out(`Registrato: disco ${parsed.diskPct}%, memoria ${parsed.memPct}%.`);
    return 0;
  } finally {
    await owner.close().catch(() => undefined);
  }
}

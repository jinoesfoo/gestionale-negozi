// ops:row-counts (08 OPS-004; §pgBackRest, «Prova di ripristino mensile»; OPS-T01b, note del piano). Sostituisce il
// segnaposto di FON-T06: cambia solo questo file, mai l'elenco di src/cli.ts. Si lancia in produzione il giorno della
// prova mensile (docs/verifiche/ripristino-mensile.md, passo M9), per confrontare i conteggi con quelli del ripristino.
// Nessun argomento. Legge in una transazione del proprietario READ ONLY e REPEATABLE READ, così l'ora e i conteggi
// vengono dalla stessa istantanea: now() e count(*) delle cinque tabelle (il proprietario ha BYPASSRLS: conta tutte le
// righe). Stampa sei righe: «ora: <ISO 8601 in UTC>» e «<tabella>: <n>» nell'ordine di ROW_COUNT_TABLES.
// Codici d'uscita: 0 conteggi stampati; 2 uso sbagliato, prima di aprire connessioni; 1 errore (runCli).
import { sql } from 'drizzle-orm';
import { createOwnerConnection, type OwnerConnection } from '@/server/db/owner-client';
import { parseRowCountsArgs } from '@/server/ops/backup-runs';
import type { CliCommand, CliCommandContext } from '../run';

const NAME = 'ops:row-counts';
const USAGE = `Uso: ${NAME}   (senza argomenti)`;
const USAGE_EXIT_CODE = 2;

/** Le cinque tabelle confrontate nella prova di ripristino, nell'ordine dell'uscita. */
export const ROW_COUNT_TABLES = ['shops', 'user', 'memberships', 'subscriptions', 'audit_log'] as const;
export type RowCountTable = (typeof ROW_COUNT_TABLES)[number];

export interface RowCounts {
  /** now() della transazione. */
  at: Date;
  counts: Record<RowCountTable, number>;
}

/** Il numero di una colonna count(*) (bigint, che il driver dà come testo). */
function toCount(value: unknown, table: RowCountTable): number {
  const count = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(count) || count < 0) throw new Error(`Conteggio di ${table} non leggibile.`);
  return count;
}

/** L'ora e i cinque conteggi, letti nella transazione ricevuta (chi chiama la apre READ ONLY e REPEATABLE READ). */
export async function readRowCounts(tx: Pick<OwnerConnection['db'], 'execute'>): Promise<RowCounts> {
  const result = await tx.execute<Record<string, unknown>>(sql`
    SELECT now() AS at,
           (SELECT count(*) FROM public.shops) AS shops,
           (SELECT count(*) FROM public."user") AS "user",
           (SELECT count(*) FROM public.memberships) AS memberships,
           (SELECT count(*) FROM public.subscriptions) AS subscriptions,
           (SELECT count(*) FROM public.audit_log) AS audit_log`);
  const row = result.rows[0];
  if (row === undefined) throw new Error('La lettura dei conteggi non ha restituito righe.');
  const at = row.at instanceof Date ? row.at : new Date(String(row.at));
  if (Number.isNaN(at.getTime())) throw new Error('Ora del database non leggibile.');
  const counts = Object.fromEntries(ROW_COUNT_TABLES.map((table) => [table, toCount(row[table], table)])) as Record<
    RowCountTable,
    number
  >;
  return { at, counts };
}

export const command: CliCommand = {
  description: 'conta le righe di cinque tabelle, per confrontare un ripristino con l’originale (OPS-004).',
  run,
};

async function run({ args, env, io }: CliCommandContext): Promise<number> {
  const parsed = parseRowCountsArgs(args);
  if (parsed.type === 'usage') {
    io.err(parsed.message);
    io.err(USAGE);
    return USAGE_EXIT_CODE;
  }

  const owner = createOwnerConnection(env.DATABASE_OWNER_URL);
  try {
    const { at, counts } = await owner.db.transaction((tx) => readRowCounts(tx), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
    io.out(`ora: ${at.toISOString()}`);
    for (const table of ROW_COUNT_TABLES) io.out(`${table}: ${counts[table]}`);
    return 0;
  } finally {
    await owner.close().catch(() => undefined);
  }
}

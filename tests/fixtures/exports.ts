// Aiuti dei test per le esportazioni dei negozi (08 OPS-030, OPS-031, OPS-032, §Esportazione; note del piano di
// OPS-T08, decisioni 1, 2, 6 e 7): righe della tabella exports scritte e lette con il proprietario dei test, che scrive
// anche le colonne che i ruoli di runtime non possono scrivere (00 §5: per spostare il tempo si retrodata created_at).
// La tabella ha id, shop_id, requested_by (text, senza chiave esterna), status (queued, running, ready, failed,
// expired), object_key (NULL oppure esattamente shops/<shop_id>/exports/<id>.zip, vincolo CHECK), size_bytes,
// expires_at, created_at; l'indice unico parziale exports_one_active ammette una sola riga queued o running per
// negozio. Qui l'id si sceglie prima dell'inserimento (randomUUID), così la chiave dell'oggetto si scrive insieme.
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

type Client = Pool | PoolClient;

export type ExportStatus = 'queued' | 'running' | 'ready' | 'failed' | 'expired';

export interface ExportInput {
  shopId: string;
  requestedBy: string;
  status?: ExportStatus;
  /** created_at = now() meno tanti minuti (00 §5); senza, now(). */
  createdMinutesAgo?: number;
  /**
   * object_key: vero per la chiave attesa (shops/<shop_id>/exports/<id>.zip), falso per NULL. Senza, la chiave c'è
   * solo per le righe ready ed expired.
   */
  withKey?: boolean;
  sizeBytes?: number | null;
  /** expires_at; senza, per le righe ready created_at + 7 giorni, per le altre NULL. */
  expiresAt?: Date | null;
}

export interface ExportRow {
  id: string;
  shopId: string;
  requestedBy: string;
  status: ExportStatus;
  objectKey: string | null;
  sizeBytes: number | null;
  expiresAt: Date | null;
  createdAt: Date;
}

const EXPORT_COLUMNS = `id::text AS id, shop_id::text AS "shopId", requested_by AS "requestedBy", status,
  object_key AS "objectKey", size_bytes::float8 AS "sizeBytes", expires_at AS "expiresAt", created_at AS "createdAt"`;

/** La chiave dell'oggetto di un'esportazione (08 §Esportazione). */
export function exportKey(shopId: string, exportId: string): string {
  return `shops/${shopId}/exports/${exportId}.zip`;
}

/** Inserisce una riga di exports con il client dato (di norma il proprietario) e la restituisce. */
export async function insertExport(client: Client, input: ExportInput): Promise<ExportRow> {
  const id = randomUUID();
  const status = input.status ?? 'queued';
  const withKey = input.withKey ?? (status === 'ready' || status === 'expired');
  const result = await client.query<ExportRow>(
    `INSERT INTO public.exports (id, shop_id, requested_by, status, object_key, size_bytes, expires_at, created_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, now() - make_interval(mins => $8::int))
     RETURNING ${EXPORT_COLUMNS}`,
    [
      id,
      input.shopId,
      input.requestedBy,
      status,
      withKey ? exportKey(input.shopId, id) : null,
      input.sizeBytes ?? (status === 'ready' ? 1234 : null),
      null,
      input.createdMinutesAgo ?? 0,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('Riga di exports non inserita.');
  const expiresAt =
    input.expiresAt !== undefined
      ? input.expiresAt
      : status === 'ready'
        ? new Date(row.createdAt.getTime() + 7 * 86_400_000)
        : null;
  if (expiresAt === null) return row;
  const updated = await client.query<ExportRow>(
    `UPDATE public.exports SET expires_at = $2 WHERE id = $1::uuid RETURNING ${EXPORT_COLUMNS}`,
    [row.id, expiresAt],
  );
  return updated.rows[0] ?? row;
}

/** Le righe di exports del negozio, dalla più vecchia. */
export async function exportsOf(client: Client, shopId: string): Promise<ExportRow[]> {
  const result = await client.query<ExportRow>(
    `SELECT ${EXPORT_COLUMNS} FROM public.exports WHERE shop_id = $1::uuid ORDER BY created_at, id`,
    [shopId],
  );
  return result.rows;
}

/** La riga di exports con quell'id, o undefined. */
export async function exportOf(client: Client, exportId: string): Promise<ExportRow | undefined> {
  const result = await client.query<ExportRow>(`SELECT ${EXPORT_COLUMNS} FROM public.exports WHERE id = $1::uuid`, [
    exportId,
  ]);
  return result.rows[0];
}

/** I lavori exports.build accodati per i negozi dati (pgboss.job, con app_jobs), dal più vecchio. */
export async function exportsBuildJobs(
  jobs: Client,
  shopIds: readonly string[],
): Promise<{ id: string; data: { exportId: string; shopId: string }; retryLimit: number; expireInSeconds: number }[]> {
  const result = await jobs.query(
    `SELECT id::text AS id, data, retry_limit AS "retryLimit", expire_seconds AS "expireInSeconds"
       FROM pgboss.job
      WHERE name = 'exports.build' AND data->>'shopId' = ANY($1::text[])
      ORDER BY created_on, id`,
    [shopIds],
  );
  return result.rows;
}

/** Cancella i lavori exports.build accodati per i negozi dati (così il worker vero, altrove, non li prende). */
export async function deleteExportsBuildJobs(jobs: Client, shopIds: readonly string[]): Promise<void> {
  if (shopIds.length === 0) return;
  await jobs.query(`DELETE FROM pgboss.job WHERE name = 'exports.build' AND data->>'shopId' = ANY($1::text[])`, [
    shopIds,
  ]);
}

export { randomUUID as newExportId };

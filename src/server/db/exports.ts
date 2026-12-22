// Le esportazioni dei dati di un negozio dal lato dell'app (08 OPS-030, OPS-031, §Esportazione; 00 §6; note del piano
// di OPS-T08, decisioni 1, 4 e 5, e correzioni della fase test (a) e (c)). Le righe di exports si leggono e si
// scrivono dentro withShop, nella transazione che riceve chi chiama: la RLS mostra le sole righe del negozio del
// contesto. app_user inserisce con le sole colonne shop_id e requested_by, in SQL esplicito (la riga nasce queued, con
// id e created_at dai DEFAULT); stato, chiave, dimensione e scadenza le scrive solo il worker. Una sola esportazione
// queued o running per negozio: l'indice unico parziale exports_one_active rifiuta la seconda con 23505, anche con due
// richieste contemporanee (EXPORT_IN_PROGRESS). Le date tornano come Date: tx.execute di Drizzle restituisce i
// timestamptz come testo.
import { sql } from 'drizzle-orm';
import type { Tx } from './context';
import { DbError } from './errors';
import type { ExportStatus } from './schema/exports';
import { purgeStartSql } from './purge-start';

export type { ExportStatus };

/** Il nome dell'indice unico parziale che ammette una sola esportazione queued o running per negozio. */
export const EXPORT_ACTIVE_INDEX = 'exports_one_active';

/** Le esportazioni mostrate dalla pagina /n/<slug>/esporta, dalla più recente. */
export const EXPORTS_LIST_LIMIT = 50;

/** Un'esportazione del negozio, come la mostra la pagina /n/<slug>/esporta. */
export interface ShopExportRow {
  id: string;
  status: ExportStatus;
  createdAt: Date;
  /** La dimensione dello ZIP in byte, solo per le esportazioni costruite. */
  sizeBytes: number | null;
  /** Fin quando si può scaricare: created_at + exportRetentionDays, solo per le esportazioni costruite. */
  expiresAt: Date | null;
}

/** Un'esportazione che si può scaricare adesso: ready, con la chiave e non scaduta. */
export type DownloadableExport = {
  id: string;
  objectKey: string;
  /** Il giorno di Roma della richiesta (AAAA-MM-GG), per il nome del file. */
  romeDay: string;
};

type WireExportRow = Omit<ShopExportRow, 'createdAt' | 'expiresAt'> & {
  createdAt: Date | string;
  expiresAt: Date | string | null;
};

const toDate = (value: Date | string): Date => (value instanceof Date ? value : new Date(value));

/**
 * Le esportazioni del negozio del contesto, dalla più recente, al più EXPORTS_LIST_LIMIT. Quella in corso (queued o
 * running) è sempre fra le prime: finché c'è, non ne nasce un'altra.
 */
export async function shopExportsTx(tx: Tx): Promise<ShopExportRow[]> {
  const result = await tx.execute<WireExportRow>(sql`
    SELECT id::text AS "id", status AS "status", created_at AS "createdAt", size_bytes::float8 AS "sizeBytes",
           expires_at AS "expiresAt"
      FROM public.exports
     ORDER BY created_at DESC, id DESC
     LIMIT ${EXPORTS_LIST_LIMIT}`);
  return result.rows.map((row) => ({
    ...row,
    createdAt: toDate(row.createdAt),
    expiresAt: row.expiresAt === null ? null : toDate(row.expiresAt),
  }));
}

/**
 * Per un negozio chiuso, il primo momento in cui il negozio del contesto può essere cancellato (purgeStartSql: le 3:00
 * di Roma del giorno di shops_to_purge; piano rivisto dopo la prima revisione, R2); null per un negozio aperto o di
 * prova. app_user legge shops e platform_config_get (U); la RLS di shops mostra solo il negozio del contesto, e il
 * filtro su app_shop_id() lo dice comunque.
 */
export async function shopPurgeAtTx(tx: Tx): Promise<Date | null> {
  const result = await tx.execute<{ purgeAt: Date | string | null }>(sql`
    SELECT ${purgeStartSql()} AS "purgeAt"
      FROM public.shops AS s
     WHERE s.id = public.app_shop_id()`);
  const value = result.rows[0]?.purgeAt ?? null;
  return value === null ? null : toDate(value);
}

/** Vero se il negozio del contesto ha un'esportazione queued o running. */
export async function hasActiveExportTx(tx: Tx): Promise<boolean> {
  const result = await tx.execute<{ active: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM public.exports WHERE status IN ('queued', 'running')) AS "active"`);
  return result.rows[0]?.active === true;
}

/**
 * La riga della richiesta, nel negozio del contesto (00 §6: le sole colonne shop_id e requested_by); restituisce l'id.
 * Con un'esportazione già queued o running l'indice exports_one_active la rifiuta (23505, isActiveExportConflict).
 */
export async function insertExportTx(tx: Tx, shopId: string, requestedBy: string): Promise<string> {
  const result = await tx.execute<{ id: string }>(sql`
    INSERT INTO public.exports (shop_id, requested_by) VALUES (${shopId}::uuid, ${requestedBy})
    RETURNING id::text AS "id"`);
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('La riga dell’esportazione non è stata inserita.');
  return id;
}

/** Vero se l'errore è il rifiuto di una seconda esportazione in corso (23505 su exports_one_active). */
export function isActiveExportConflict(error: unknown): boolean {
  return error instanceof DbError && error.code === '23505' && error.constraint === EXPORT_ACTIVE_INDEX;
}

/**
 * L'esportazione del negozio del contesto con quell'id, se si può scaricare: ready, con la chiave e con expires_at
 * dopo now() del database (00 §5); altrimenti null (inesistente, di un altro negozio, non pronta o scaduta). L'id deve
 * essere già un uuid: lo controlla chi chiama.
 */
export async function downloadableExportTx(tx: Tx, id: string): Promise<DownloadableExport | null> {
  const result = await tx.execute<DownloadableExport>(sql`
    SELECT id::text AS "id", object_key AS "objectKey",
           to_char(created_at AT TIME ZONE 'Europe/Rome', 'YYYY-MM-DD') AS "romeDay"
      FROM public.exports
     WHERE id = ${id}::uuid AND status = 'ready' AND object_key IS NOT NULL AND expires_at > now()`);
  return result.rows[0] ?? null;
}

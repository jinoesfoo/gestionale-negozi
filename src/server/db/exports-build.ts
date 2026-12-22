// Le chiamate al database del lavoro exports.build (08 OPS-030, OPS-031, OPS-032 e §Esportazione; 02 §withShop; note
// del piano di OPS-T08, decisione 6). Tutte dentro withShop del negozio, come lavoro di sistema (nessun utente), con il
// pool del processo: nel worker app_worker, che su exports legge e aggiorna solo stato, chiave, dimensione e scadenza,
// su "user" legge solo id, name ed email, e sulle altre tabelle di negozio legge (elenco consentito di
// src/server/db/isolation/). Ogni cambio di stato è una transazione a sé (decisione 6 (a) e (g)):
// - claimExport: la riga passa a running se è queued o running (dal secondo tentativo), altrimenti nulla;
// - withExportSnapshot: la lettura dei dati, in sola lettura e repeatable read (una fotografia unica per catalogo,
//   negozio, membri e tabelle); le righe si leggono a blocchi di FETCH_ROWS con un cursore (DECLARE … NO SCROLL CURSOR,
//   senza WITH HOLD: si chiude con la transazione) e sempre con il filtro esplicito sul negozio, oltre alla RLS;
// - completeExport: in una transazione nuova, fuori dalla fotografia, se il negozio non c'è più lo dice; altrimenti la
//   riga running diventa ready con chiave, dimensione ed expires_at = created_at + exportRetentionDays giorni da 24 ore
//   (platform_config_get, W), cioè un numero fisso di ore anche a cavallo del cambio dell'ora;
// - failExport: all'ultimo tentativo la riga queued o running diventa failed;
// - exportShopExists: se il negozio c'è ancora, quando claimExport non trova la riga (terza revisione, punto 1);
// - exportNotice: nome e sottodominio del negozio, il primo momento in cui un negozio chiuso può essere cancellato
//   (purgeStartSql, piano rivisto dopo la prima revisione, R2) e, se c'è, la membership di chi ha chiesto
//   l'esportazione con la sua email, per le email export-ready ed export-failed.
// drizzle-orm (0.45.4) passa timestamptz, timestamp, date e interval così come li scrive PostgreSQL: nelle righe
// esportate i timestamptz diventano Date con il parser di pg (le date ISO con i millisecondi della nota della fase
// test), date, timestamp e interval restano il testo di PostgreSQL (una date letta da pg diventerebbe la mezzanotte nel
// fuso del processo), come un timestamptz infinito. Gli errori escono come DbError, senza valori (00 §4.2).
import { type SQL, sql } from 'drizzle-orm';
import { types } from 'pg';
import { type Tx, withShop } from './context';
import { toDbError } from './errors';
import { purgeStartSql } from './purge-start';

/** Le righe lette a ogni FETCH del cursore. */
export const FETCH_ROWS = 500;

/** Una riga letta dal database: nomi delle colonne e valori. */
export type SnapshotRow = Record<string, unknown>;

/** La transazione di sola lettura dell'esportazione, con le letture che servono alla costruzione. */
export interface ExportSnapshot {
  /** Un'interrogazione senza parametri nella fotografia (il catalogo di exportTables). */
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
  /** Vero se la riga del negozio c'è nella fotografia. */
  shopExists(): Promise<boolean>;
  /** Le colonne non cancellate di public.shops, in ordine di attnum. */
  shopColumns(): Promise<string[]>;
  /** La riga del negozio in public.shops, con le colonne date nell'ordine dato. */
  shopRows(columns: readonly string[]): AsyncIterable<SnapshotRow>;
  /** Le membership del negozio, anche disattivate: name, email, role e status (active o inactive). */
  members(): AsyncIterable<SnapshotRow>;
  /** Le righe del negozio nella tabella di public, con le colonne date nell'ordine dato (WHERE shop_id = negozio). */
  tableRows(table: string, columns: readonly string[]): AsyncIterable<SnapshotRow>;
}

/** Il parser di pg per i timestamptz: lo stesso che pg userebbe senza drizzle. */
const parseTimestamptz = types.getTypeParser(types.builtins.TIMESTAMPTZ, 'text');

/** Un timestamptz scritto da PostgreSQL come Date; un valore infinito resta il testo. */
function timestamptz(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const parsed: unknown = parseTimestamptz(value);
  return parsed instanceof Date && !Number.isNaN(parsed.getTime()) ? parsed : value;
}

/** La riga con i timestamptz come Date, secondo i tipi delle colonne del risultato. */
function normalized(fields: readonly { name: string; dataTypeID: number }[], row: SnapshotRow): SnapshotRow {
  for (const field of fields) {
    if (field.dataTypeID === types.builtins.TIMESTAMPTZ && Object.hasOwn(row, field.name)) {
      row[field.name] = timestamptz(row[field.name]);
    }
  }
  return row;
}

/** Il contesto del lavoro di sistema sul negozio. */
function systemCtx(shopId: string) {
  return { shopId, userId: null, actor: 'system' as const };
}

/**
 * Prende in carico l'esportazione: la riga del negozio passa a running se è queued o running. Restituisce chi l'ha
 * chiesta, o null se la riga non c'è (anche perché è di un altro negozio, o il negozio è stato cancellato) o è già
 * ready, failed o expired.
 */
export async function claimExport(shopId: string, exportId: string): Promise<{ requestedBy: string } | null> {
  return withShop(systemCtx(shopId), async (tx) => {
    const result = await tx.execute<{ requested_by: string }>(
      sql`UPDATE public.exports
             SET status = 'running'
           WHERE id = ${exportId}::uuid AND shop_id = ${shopId}::uuid AND status IN ('queued', 'running')
       RETURNING requested_by`,
    );
    const row = result.rows[0];
    return row === undefined ? null : { requestedBy: row.requested_by };
  });
}

/** Le colonne di SELECT, ognuna come identificatore. */
function selectList(columns: readonly string[]): SQL {
  if (columns.length === 0) throw new Error('Esportazione: una tabella senza colonne da leggere.');
  return sql.join(
    columns.map((column) => sql.identifier(column)),
    sql`, `,
  );
}

/** Le letture della fotografia sulla transazione `tx`. */
function snapshotOf(tx: Tx, shopId: string): ExportSnapshot {
  let cursors = 0;

  /** Le righe della SELECT, a blocchi di FETCH_ROWS con un cursore aperto alla prima richiesta e chiuso alla fine. */
  async function* cursorRows(select: SQL): AsyncGenerator<SnapshotRow> {
    cursors += 1;
    const cursor = sql.identifier(`export_rows_${cursors}`);
    let open = false;
    try {
      await tx.execute(sql`DECLARE ${cursor} NO SCROLL CURSOR FOR ${select}`);
      open = true;
      for (;;) {
        const page = await tx.execute<SnapshotRow>(sql`FETCH ${sql.raw(String(FETCH_ROWS))} FROM ${cursor}`);
        for (const row of page.rows) yield normalized(page.fields, row);
        if (page.rows.length < FETCH_ROWS) break;
      }
      open = false;
      await tx.execute(sql`CLOSE ${cursor}`);
    } catch (error) {
      // L'errore di drizzle porta nel messaggio la query e i parametri (l'id del negozio): esce come DbError, senza
      // valori (00 §4.2), perché passa dallo ZIP e non da withShop.
      throw toDbError(error);
    } finally {
      // Interrotta prima della fine (lo ZIP si è fermato): si chiude il cursore, se la transazione è ancora utilizzabile;
      // altrimenti lo chiude la fine della transazione.
      if (open) await tx.execute(sql`CLOSE ${cursor}`).catch(() => undefined);
    }
  }

  return {
    async query(text, values) {
      if (values !== undefined && values.length > 0) {
        throw new Error('Esportazione: le interrogazioni del catalogo non hanno parametri.');
      }
      const result = await tx.execute(sql.raw(text));
      return { rows: result.rows };
    },

    async shopExists() {
      const result = await tx.execute<{ present: boolean }>(
        sql`SELECT EXISTS (SELECT 1 FROM public.shops WHERE id = ${shopId}::uuid) AS present`,
      );
      return result.rows[0]?.present === true;
    },

    async shopColumns() {
      const result = await tx.execute<{ name: string }>(
        sql`SELECT a.attname::text AS name
              FROM pg_catalog.pg_attribute AS a
             WHERE a.attrelid = 'public.shops'::regclass AND a.attnum > 0 AND NOT a.attisdropped
             ORDER BY a.attnum`,
      );
      return result.rows.map((row) => row.name);
    },

    shopRows(columns) {
      return cursorRows(sql`SELECT ${selectList(columns)} FROM public.shops WHERE id = ${shopId}::uuid`);
    },

    members() {
      return cursorRows(
        sql`SELECT u."name" AS name, u."email" AS email, m.role AS role,
                   CASE WHEN m.active THEN 'active' ELSE 'inactive' END AS status
              FROM public.memberships AS m
              JOIN public."user" AS u ON u."id" = m.user_id
             WHERE m.shop_id = ${shopId}::uuid
             ORDER BY m.created_at, m.id`,
      );
    },

    tableRows(table, columns) {
      return cursorRows(
        sql`SELECT ${selectList(columns)} FROM ${sql.identifier('public')}.${sql.identifier(table)}
             WHERE shop_id = ${shopId}::uuid`,
      );
    },
  };
}

/**
 * Apre la transazione dell'esportazione sul negozio, in sola lettura e repeatable read, e chiama `fn` con le sue
 * letture: la transazione resta aperta finché `fn` non finisce (lo ZIP si scrive mentre i cursori si leggono).
 */
export async function withExportSnapshot<T>(shopId: string, fn: (snapshot: ExportSnapshot) => Promise<T>): Promise<T> {
  return withShop({ ...systemCtx(shopId), readOnly: true, isolation: 'repeatable read' }, async (tx) =>
    fn(snapshotOf(tx, shopId)),
  );
}

/** L'esito della chiusura dell'esportazione dopo il caricamento. */
export type CompleteExportResult =
  | { status: 'ready'; expiresAt: Date }
  | { status: 'shop_deleted' }
  /** La riga non è più running (per esempio chiusa come bloccata da exports.cleanup). */
  | { status: 'not_running' };

/** exportRetentionDays da platform_config (platform_config_get, W): un intero di almeno un giorno. */
async function retentionDays(tx: Tx): Promise<number> {
  const result = await tx.execute<{ value: unknown }>(
    sql`SELECT value FROM public.platform_config_get() WHERE key = 'exportRetentionDays'`,
  );
  const days = Number(result.rows[0]?.value);
  if (!Number.isInteger(days) || days < 1)
    throw new Error('platform_config: exportRetentionDays mancante o non valido.');
  return days;
}

/** Il timestamptz restituito da PostgreSQL come Date; un valore che non lo è, un errore senza il valore. */
function requiredDate(value: unknown): Date {
  const parsed = timestamptz(value);
  if (!(parsed instanceof Date)) throw new Error('Esportazione: scadenza non leggibile.');
  return parsed;
}

/**
 * Dopo il caricamento, in una transazione nuova: se il negozio non c'è più, shop_deleted (chi chiama cancella
 * l'oggetto); altrimenti la riga running diventa ready con la chiave, la dimensione e la scadenza.
 */
export async function completeExport(
  shopId: string,
  exportId: string,
  file: { objectKey: string; sizeBytes: number },
): Promise<CompleteExportResult> {
  return withShop(systemCtx(shopId), async (tx): Promise<CompleteExportResult> => {
    const shop = await tx.execute<{ present: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM public.shops WHERE id = ${shopId}::uuid) AS present`,
    );
    if (shop.rows[0]?.present !== true) return { status: 'shop_deleted' };
    const days = await retentionDays(tx);
    const result = await tx.execute<{ expires_at: unknown }>(
      sql`UPDATE public.exports
             SET status = 'ready',
                 object_key = ${file.objectKey},
                 size_bytes = ${file.sizeBytes}::bigint,
                 expires_at = created_at + make_interval(hours => ${days}::int * 24)
           WHERE id = ${exportId}::uuid AND shop_id = ${shopId}::uuid AND status = 'running'
       RETURNING expires_at`,
    );
    const row = result.rows[0];
    if (row === undefined) return { status: 'not_running' };
    return { status: 'ready', expiresAt: requiredDate(row.expires_at) };
  });
}

/** All'ultimo tentativo: la riga queued o running diventa failed. Restituisce chi l'ha chiesta, o null se nulla cambia. */
export async function failExport(shopId: string, exportId: string): Promise<{ requestedBy: string } | null> {
  return withShop(systemCtx(shopId), async (tx) => {
    const result = await tx.execute<{ requested_by: string }>(
      sql`UPDATE public.exports
             SET status = 'failed'
           WHERE id = ${exportId}::uuid AND shop_id = ${shopId}::uuid AND status IN ('queued', 'running')
       RETURNING requested_by`,
    );
    const row = result.rows[0];
    return row === undefined ? null : { requestedBy: row.requested_by };
  });
}

/** Il negozio e chi ha chiesto l'esportazione, per le email del lavoro. */
export interface ExportNotice {
  shopName: string;
  subdomain: string;
  /** Per un negozio chiuso, il primo momento in cui può essere cancellato (le 3:00 di Roma); altrimenti null. */
  purgeAt: Date | null;
  /** La membership di chi ha chiesto, nel negozio; null se non è (più) un membro. */
  requester: { email: string; role: string; active: boolean } | null;
}

/** Vero se la riga del negozio c'è ancora (in sola lettura, in una transazione a sé). */
export async function exportShopExists(shopId: string): Promise<boolean> {
  return withShop({ ...systemCtx(shopId), readOnly: true }, async (tx) => {
    const result = await tx.execute<{ exists: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM public.shops WHERE id = ${shopId}::uuid) AS "exists"`,
    );
    return result.rows[0]?.exists === true;
  });
}

/**
 * Nome, sottodominio e momento della cancellazione del negozio e la membership di chi ha chiesto l'esportazione; null
 * se il negozio non c'è più.
 */
export async function exportNotice(shopId: string, requestedBy: string): Promise<ExportNotice | null> {
  return withShop({ ...systemCtx(shopId), readOnly: true }, async (tx) => {
    const result = await tx.execute<{
      name: string;
      subdomain: string;
      purge_at: Date | string | null;
      email: string | null;
      role: string | null;
      active: boolean | null;
    }>(
      sql`SELECT s.name AS name, s.subdomain AS subdomain, ${purgeStartSql()} AS purge_at, u."email" AS email,
                 m.role AS role, m.active AS active
            FROM public.shops AS s
            LEFT JOIN public.memberships AS m ON m.shop_id = s.id AND m.user_id = ${requestedBy}
            LEFT JOIN public."user" AS u ON u."id" = m.user_id
           WHERE s.id = ${shopId}::uuid`,
    );
    const row = result.rows[0];
    if (row === undefined) return null;
    const requester =
      row.email !== null && row.role !== null && row.active !== null
        ? { email: row.email, role: row.role, active: row.active }
        : null;
    const purgeAt = row.purge_at === null ? null : row.purge_at instanceof Date ? row.purge_at : new Date(row.purge_at);
    return { shopName: row.name, subdomain: row.subdomain, purgeAt, requester };
  });
}

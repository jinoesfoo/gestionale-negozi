// Le query del lavoro exports.cleanup (08 OPS-031 e §Esportazione; 02 exports_to_expire; note del piano di OPS-T08,
// decisioni 2 e 7). Il lavoro le chiama con il pool del processo, cioè app_worker, l'unico ruolo che può eseguire
// exports_to_expire (W) e che su exports ha SELECT e UPDATE di status, object_key, size_bytes ed expires_at.
// exports_to_expire è SECURITY DEFINER e vede le righe di tutti i negozi senza contesto; il cambio di stato invece è una
// scrittura nella tabella del negozio, quindi passa da withShop, come lavoro di sistema, una transazione per riga: il
// worker senza contesto non vedrebbe la riga (RLS). Il cambio di stato vale solo se la riga è ancora nello stato letto
// da exports_to_expire, così non sovrascrive un'esportazione che nel frattempo è cambiata. Gli errori escono come
// DbError, senza valori e con il codice SQLSTATE (00 §4.2).
import { sql } from 'drizzle-orm';
import type { ExportStatus } from './schema';
import { getPool } from './client';
import { withShop } from './context';
import { toDbError } from './errors';

/** Una riga di exports_to_expire: un'esportazione scaduta, o bloccata da un lavoro perso. */
export interface ExportToExpire {
  exportId: string;
  shopId: string;
  /** object_key com'è nella riga: NULL per le esportazioni mai arrivate a ready. */
  objectKey: string | null;
  /** Lo stato letto: ready o failed (scadute), queued o running (bloccate, o scadute senza essere finite). */
  status: ExportStatus;
}

/** exports_to_expire(): le esportazioni da chiudere, dalla più vecchia. */
export async function exportsToExpire(): Promise<ExportToExpire[]> {
  try {
    const result = await getPool().query<{
      export_id: string;
      shop_id: string;
      object_key: string | null;
      status: ExportStatus;
    }>(
      `SELECT export_id::text AS export_id, shop_id::text AS shop_id, object_key, status
         FROM public.exports_to_expire()`,
    );
    return result.rows.map((row) => ({
      exportId: row.export_id,
      shopId: row.shop_id,
      objectKey: row.object_key,
      status: row.status,
    }));
  } catch (error) {
    throw toDbError(error);
  }
}

/**
 * Porta l'esportazione da uno stato all'altro nel contesto del suo negozio, solo se è ancora nello stato `from`;
 * restituisce vero se la riga è cambiata.
 */
export async function closeExport(
  row: Pick<ExportToExpire, 'exportId' | 'shopId'>,
  from: ExportStatus,
  to: Extract<ExportStatus, 'expired' | 'failed'>,
): Promise<boolean> {
  return withShop({ shopId: row.shopId, userId: null, actor: 'system' }, async (tx) => {
    const updated = await tx.execute(
      sql`UPDATE public.exports SET status = ${to}
           WHERE id = ${row.exportId}::uuid AND shop_id = ${row.shopId}::uuid AND status = ${from}`,
    );
    return (updated.rowCount ?? 0) > 0;
  });
}

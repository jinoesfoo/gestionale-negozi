// Le chiamate del lavoro shops.purge alla cancellazione dei negozi (05 BIL-013 e §Lavori periodici; 02 §Funzioni di
// piattaforma, righe 150-152; BIL-T09, decisioni 1, 2, 4 e 14 del piano). Il lavoro le chiama con il pool del processo,
// cioè app_worker, l'unico ruolo che può eseguire shops_to_purge, shops_purge_notice_release e purge_shop (W).
// shops_to_purge e shops_purge_notice_release sono un'istruzione a sé, senza una transazione propria: shops_to_purge
// prenota gli avvisi da sé, in modo atomico. purge_shop gira in una transazione che aspetta un blocco al più 30 secondi
// (lock_timeout, come admin:purge-test-shops): un negozio bloccato da un'altra sessione fallisce con 55P03 e il lavoro
// passa al successivo, invece di aspettare senza limite e fermare il resto del giro. Il giorno della cancellazione
// esce come testo AAAA-MM-GG scritto da PostgreSQL: una `date` letta da pg diventerebbe la mezzanotte nel fuso del
// processo, e il giorno potrebbe spostarsi. La riga di subscriptions si legge dentro withShop, in sola lettura, come
// lavoro di sistema: il worker senza contesto non la vedrebbe (RLS). Gli errori escono come DbError, senza valori e con
// il codice SQLSTATE (00 §4.2): purge_shop rifiuta un negozio inesistente con P0002 e uno non cancellabile con 55000.
import { sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { getPool } from './client';
import { withShop } from './context';
import { toDbError } from './errors';

/** Una riga di shops_to_purge: un negozio da avvisare (notify) o da cancellare. */
export interface ShopToPurge {
  shopId: string;
  closedAt: Date;
  /** Il giorno della cancellazione nel calendario di Roma, come testo AAAA-MM-GG. */
  purgeOn: string;
  /** Vero per un avviso appena prenotato da questa chiamata; falso per un negozio da cancellare. */
  notify: boolean;
  /**
   * Vero con un'esportazione queued o running del negozio creata nell'ultimo giorno: la cancellazione slitta alla notte
   * dopo (OPS-T08, decisioni 2 e 9).
   */
  hasActiveExport: boolean;
}

/** La riga di subscriptions del negozio: un abbonamento Stripe non annullato ne ferma la cancellazione (decisione 4). */
export interface PurgeSubscription {
  /** stripe_subscription_id: nullo se il negozio non ha un abbonamento Stripe. */
  subscriptionId: string | null;
  /** stripe_status, l'ultimo stato salvato dalla sincronizzazione. */
  status: string | null;
}

/** shops_to_purge(noticeDays): prenota gli avvisi dovuti e restituisce i negozi da avvisare e quelli da cancellare. */
export async function shopsToPurge(noticeDays: number): Promise<ShopToPurge[]> {
  try {
    const result = await getPool().query<{
      shop_id: string;
      closed_at: Date | string;
      purge_on: string;
      notify: boolean;
      has_active_export: boolean;
    }>(
      `SELECT shop_id::text AS shop_id, closed_at, to_char(purge_on, 'YYYY-MM-DD') AS purge_on, notify,
              has_active_export
         FROM public.shops_to_purge($1::int)`,
      [noticeDays],
    );
    return result.rows.map((row) => ({
      shopId: row.shop_id,
      closedAt: row.closed_at instanceof Date ? row.closed_at : new Date(row.closed_at),
      purgeOn: row.purge_on,
      notify: row.notify,
      hasActiveExport: row.has_active_export,
    }));
  } catch (error) {
    throw toDbError(error);
  }
}

/** shops_purge_notice_release: libera l'avviso prenotato del negozio, che si riprova al giro dopo (decisione 2). */
export async function releasePurgeNotice(shopId: string): Promise<void> {
  try {
    await getPool().query('SELECT public.shops_purge_notice_release($1::uuid)', [shopId]);
  } catch (error) {
    throw toDbError(error);
  }
}

/** Il tempo massimo di attesa di un blocco per purge_shop (55P03 allo scadere). */
const PURGE_LOCK_TIMEOUT = '30s';

/**
 * purge_shop: cancella il negozio con tutte le sue righe e gli utenti rimasti senza negozi (decisione 14), in una
 * transazione con lock_timeout.
 */
export async function purgeShop(shopId: string): Promise<void> {
  let client: PoolClient;
  try {
    client = await getPool().connect();
  } catch (error) {
    throw toDbError(error);
  }
  // Mentre la connessione è fuori dal pool, pg-pool non ne ascolta gli errori: una connessione che cade fra due
  // istruzioni emetterebbe 'error' senza ascoltatori e terminerebbe il processo (come in context.ts).
  let unusable = false;
  const onError = () => {
    unusable = true;
  };
  client.on('error', onError);
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '${PURGE_LOCK_TIMEOUT}'`);
    await client.query('SELECT public.purge_shop($1::uuid)', [shopId]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {
      unusable = true;
    });
    throw toDbError(error);
  } finally {
    client.off('error', onError);
    // Una connessione caduta, o rimasta in una transazione, si distrugge invece di tornare al pool.
    client.release(unusable ? new Error('Connessione scartata dopo un errore.') : undefined);
  }
}

/** La riga di subscriptions del negozio, letta nel suo contesto senza cambiarla; null se non c'è. */
export async function shopSubscriptionForPurge(shopId: string): Promise<PurgeSubscription | null> {
  return withShop({ shopId, userId: null, actor: 'system', readOnly: true }, async (tx) => {
    const result = await tx.execute<{ subscriptionId: string | null; status: string | null }>(
      sql`SELECT stripe_subscription_id AS "subscriptionId", stripe_status AS status
            FROM public.subscriptions WHERE shop_id = ${shopId}::uuid`,
    );
    const row = result.rows[0];
    return row === undefined ? null : { subscriptionId: row.subscriptionId, status: row.status };
  });
}

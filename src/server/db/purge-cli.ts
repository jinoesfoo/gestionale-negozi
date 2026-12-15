// Le query del comando admin:purge-test-shops, con cui pulisce anche isolation-check (05 BIL-013 e riga di BIL-T09;
// note del piano di BIL-T09, decisioni 5, 7 e 14; 02 §Tabella `shops`: purge_requested_at «scritto solo da
// admin:purge-test-shops e da isolation-check, con le credenziali del proprietario»; 00 R-DATI-5). Ricevono la
// connessione del proprietario che il chiamante ha aperto (owner-client.ts, che da qui non si importa: R-DATI-3).
// - testShopTargets: i negozi scelti, in sola lettura: tutti gli is_test oppure quelli esistenti fra gli id dati, con
//   purge_requested_at e l'abbonamento Stripe della loro riga di subscriptions.
// - requestTestShopPurge: in una transazione imposta purge_requested_at solo su un negozio is_test che non l'ha già
//   (UPDATE … WHERE id = … AND is_test AND purge_requested_at IS NULL, decisione 5) e scrive la riga di piattaforma
//   test_shop_purge_requested; dice se l'ha impostato. La transazione finisce prima che il comando cancelli i file:
//   mentre li cancella, il comando non tiene bloccata la riga del negozio.
// - withdrawTestShopPurgeRequest: in una transazione riporta a nullo purge_requested_at di un negozio is_test e scrive
//   la riga test_shop_purge_withdrawn; il comando la chiama solo per un negozio saltato per Stripe a cui l'aveva
//   impostato lui. Senza una richiesta da ritirare non scrive nulla.
// - purgeShopAsOwner: purge_shop come app_owner, il proprietario della funzione, che cancella il negozio e scrive la
//   riga shop_purged (02 §Funzioni di piattaforma); prima, sotto il blocco della riga del negozio, ricontrolla
//   is_test, purge_requested_at e l'abbonamento Stripe che il comando ha controllato prima dei file, e se sono
//   cambiati, o il negozio non c'è più, non cancella nulla.
// Le righe di piattaforma hanno actor_type 'system' senza utente, come quelle di billing-cli.ts: il comando lo lancia
// l'utente dal server, fuori da una sessione; before e after riportano purge_requested_at prima e dopo. Le scritture
// aspettano un blocco al più 30 secondi, come quelle di admin:grant. Gli errori escono come DbError, senza valori
// (00 §4.2).
import { sql } from 'drizzle-orm';
import type { OwnerConnectionLike } from './billing-cli';
import { toDbError } from './errors';

/**
 * Un negozio scelto dal comando, con la richiesta di cancellazione e l'abbonamento Stripe della sua riga di
 * subscriptions.
 */
export interface TestShopTarget {
  id: string;
  isTest: boolean;
  /** shops.purge_requested_at: la richiesta di cancellazione del negozio di prova, se c'è. */
  purgeRequestedAt: Date | null;
  /** subscriptions.stripe_subscription_id: nullo se il negozio non ha un abbonamento Stripe o non ha la riga. */
  subscriptionId: string | null;
}

interface TargetRow {
  id: string;
  is_test: boolean;
  purge_requested_at: Date | string | null;
  stripe_subscription_id: string | null;
}

/** Il negozio e la sua riga di subscriptions, se c'è (una per negozio: shop_id è la chiave primaria). */
const TARGETS = `
  SELECT s.id::text AS id, s.is_test, s.purge_requested_at, sub.stripe_subscription_id
    FROM public.shops AS s
    LEFT JOIN public.subscriptions AS sub ON sub.shop_id = s.id`;

function toDate(value: Date | string | null): Date | null {
  if (value === null) return null;
  return value instanceof Date ? value : new Date(value);
}

/**
 * I negozi da trattare, in ordine di id, senza cambiare nulla: con 'all' tutti i negozi is_test; con un elenco di id i
 * negozi esistenti fra quelli, di prova o no (gli id senza negozio mancano: li segnala il comando).
 */
export async function testShopTargets(
  owner: OwnerConnectionLike,
  ids: readonly string[] | 'all',
): Promise<TestShopTarget[]> {
  try {
    const result =
      ids === 'all'
        ? await owner.pool.query<TargetRow>(`${TARGETS} WHERE s.is_test ORDER BY s.id`)
        : await owner.pool.query<TargetRow>(`${TARGETS} WHERE s.id = ANY($1::uuid[]) ORDER BY s.id`, [ids]);
    return result.rows.map((row) => ({
      id: row.id,
      isTest: row.is_test,
      purgeRequestedAt: toDate(row.purge_requested_at),
      subscriptionId: row.stripe_subscription_id,
    }));
  } catch (error) {
    throw toDbError(error);
  }
}

/**
 * Imposta purge_requested_at del negozio, solo se è is_test e non l'ha già, con la riga di piattaforma
 * test_shop_purge_requested nella stessa transazione; true se l'ha impostato, false altrimenti (negozio inesistente,
 * non di prova o con la richiesta già fatta), senza scrivere nulla.
 */
export async function requestTestShopPurge(owner: OwnerConnectionLike, shopId: string): Promise<boolean> {
  try {
    return await owner.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '30s'`);
      const updated = await tx.execute(sql`
        UPDATE public.shops SET purge_requested_at = now()
         WHERE id = ${shopId}::uuid AND is_test AND purge_requested_at IS NULL`);
      if (updated.rowCount !== 1) return false;
      // now() è quello della transazione: lo stesso valore appena scritto in purge_requested_at.
      await tx.execute(sql`
        SELECT public.audit_platform('system', NULL, 'test_shop_purge_requested', 'shop', (${shopId}::uuid)::text,
                                     jsonb_build_object('purgeRequestedAt', NULL),
                                     jsonb_build_object('purgeRequestedAt', now()), NULL::inet, NULL::text)`);
      return true;
    });
  } catch (error) {
    throw toDbError(error);
  }
}

/**
 * Riporta a nullo purge_requested_at di un negozio is_test, con la riga di piattaforma test_shop_purge_withdrawn nella
 * stessa transazione; un negozio inesistente, non di prova o senza richiesta resta com'è, senza righe.
 */
export async function withdrawTestShopPurgeRequest(owner: OwnerConnectionLike, shopId: string): Promise<void> {
  try {
    await owner.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '30s'`);
      const current = await tx.execute<{ requested_at: string }>(sql`
        SELECT purge_requested_at::text AS requested_at
          FROM public.shops
         WHERE id = ${shopId}::uuid AND is_test AND purge_requested_at IS NOT NULL
           FOR UPDATE`);
      const requestedAt = current.rows[0]?.requested_at;
      if (requestedAt === undefined) return;
      await tx.execute(sql`UPDATE public.shops SET purge_requested_at = NULL WHERE id = ${shopId}::uuid`);
      await tx.execute(sql`
        SELECT public.audit_platform('system', NULL, 'test_shop_purge_withdrawn', 'shop', (${shopId}::uuid)::text,
                                     jsonb_build_object('purgeRequestedAt', ${requestedAt}::timestamptz),
                                     jsonb_build_object('purgeRequestedAt', NULL), NULL::inet, NULL::text)`);
    });
  } catch (error) {
    throw toDbError(error);
  }
}

/**
 * purge_shop con le credenziali del proprietario: cancella il negozio con le sue righe in ogni tabella con shop_id e
 * gli utenti rimasti senza negozi. Prima, nella stessa transazione e sotto il blocco della riga del negozio,
 * ricontrolla quello che il comando ha controllato prima di Stripe e dei file: il negozio è ancora is_test, con
 * purge_requested_at e con lo stesso abbonamento Stripe (`subscriptionId`). Senza, un abbonamento collegato da
 * billing.sync dopo un checkout, o un negozio non più di prova ma chiuso da oltre la conservazione, passerebbero da
 * purge_shop senza i controlli del comando.
 * Il blocco e la lettura sono due istruzioni. Chi scrive stripe_subscription_id blocca prima la stessa riga di shops:
 * billing.sync (billing_state_for_update, poi billing_apply_state) e billing:reset-customer (billing_state_for_update,
 * poi l'UPDATE di subscriptions). Se una di quelle transazioni la tiene, il blocco aspetta la sua fine, e la lettura
 * dopo, con un'istantanea nuova, vede quello che ha scritto. In una sola istruzione (SELECT … LEFT JOIN subscriptions
 * … FOR UPDATE OF s), dopo l'attesa PostgreSQL rileggerebbe solo la riga bloccata: la riga di subscriptions resterebbe
 * quella di prima dell'attesa, senza l'abbonamento appena collegato (READ COMMITTED).
 * true se l'ha cancellato, false se il negozio è cambiato o non c'è più (non tocca nulla): per questo i rifiuti di
 * purge_shop per un negozio inesistente (P0002) o non cancellabile (55000) qui non arrivano. Errori come DbError con
 * il codice: 55P03 blocco atteso troppo a lungo; 22023 closedRetentionDays mancante o minore di 1 in platform_config,
 * che purge_shop controlla per primo, anche per un negozio di prova; 55000 per un ciclo di chiavi esterne fra le
 * tabelle con shop_id.
 */
export async function purgeShopAsOwner(
  owner: OwnerConnectionLike,
  shopId: string,
  subscriptionId: string | null,
): Promise<boolean> {
  try {
    return await owner.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '30s'`);
      const locked = await tx.execute(sql`SELECT 1 FROM public.shops WHERE id = ${shopId}::uuid FOR UPDATE`);
      if (locked.rows.length === 0) return false;
      const current = await tx.execute<{ is_test: boolean; requested: boolean; subscription_id: string | null }>(sql`
        SELECT s.is_test, s.purge_requested_at IS NOT NULL AS requested, sub.stripe_subscription_id AS subscription_id
          FROM public.shops AS s
          LEFT JOIN public.subscriptions AS sub ON sub.shop_id = s.id
         WHERE s.id = ${shopId}::uuid`);
      const row = current.rows[0];
      if (row === undefined || !row.is_test || !row.requested || (row.subscription_id ?? null) !== subscriptionId) {
        return false;
      }
      await tx.execute(sql`SELECT public.purge_shop(${shopId}::uuid)`);
      return true;
    });
  } catch (error) {
    throw toDbError(error);
  }
}

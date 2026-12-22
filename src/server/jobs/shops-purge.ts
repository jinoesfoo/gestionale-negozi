// Il lavoro `shops.purge`, ogni giorno alle 3:00 di Roma (05 BIL-013 e §Lavori periodici; 02 shops_to_purge,
// shops_purge_notice_release e purge_shop; BIL-T09, decisioni 1, 2, 4, 11, 12 e 13 del piano). Tratta le righe di
// shops_to_purge(3) una alla volta, nell'ordine:
// - un negozio da avvisare (notify): legge nome, sottodominio e titolari attivi, accoda a ogni titolare l'email
//   shop-purge-notice (da quando il negozio si cancella, «a partire dalle 3:00 del gg/mm/aaaa», l'ora di questo giro,
//   e link alla pagina del negozio, /n/<sottodominio>) e poi ad ADMIN_ALERT_EMAIL l'avviso shop-purge-alert di tipo
//   purge_notice, con lo stesso limite (correzioni della revisione del 13/12/2026, punto 1). Se una di queste email
//   non si accoda, libera l'avviso con shops_purge_notice_release: si riprova la notte dopo e la cancellazione slitta
//   (decisione 2);
// - un negozio da cancellare: con un'esportazione in corso (has_active_export, un'esportazione queued o running
//   dell'ultimo giorno) quel giorno non si tocca, senza email, e si riprova la notte dopo; non conta né fra i
//   cancellati né fra i non riusciti (OPS-T08, decisione 9). Se la sua riga di subscriptions ha ancora un abbonamento
//   Stripe non annullato (stripe_subscription_id non nullo, stato diverso da canceled e incomplete_expired) non lo
//   tocca (decisione 4); altrimenti cancella tutte le versioni dei file sotto shops/<id>/ e solo dopo chiama
//   purge_shop: se i file non si cancellano, il database resta com'è. Dopo purge_shop cancella i file una seconda
//   volta, per un'esportazione caricata mentre il negozio si cancellava (08 §Esportazione): se questa non riesce, il
//   negozio è già cancellato dal database e conta fra i cancellati, ma finisce anche nell'avviso purge_failed con il
//   passo files. L'archivio delle variabili S3_* si crea al primo negozio da cancellare, una volta per giro.
// Una riga da avvisare si avvisa anche con un'esportazione in corso: il rinvio vale solo per la cancellazione.
// Un negozio non riuscito non ferma gli altri (decisione 13): alla fine, se qualcosa non è riuscito, accoda un solo
// avviso purge_failed con negozio, passo e codice di ogni errore e termina con un errore che dice solo quanti sono; la
// pianificazione è senza nuovi tentativi (retryLimit 0), e il giro della notte dopo riprova. Il codice di un errore è
// la sua proprietà `code`, se è fatta di lettere, cifre, «_», «.» e «-», da 1 a 64 caratteri (SAFE_CODE); altrimenti
// il suo nome, con la stessa regola; altrimenti `unknown`. Lo stato di un abbonamento, che non ha né `code` né nome,
// passa solo se rispetta SAFE_CODE: se manca o non la rispetta è `unknown`. Il log non riporta mai il messaggio di un
// errore né indirizzi, solo passo e codice, e l'id di un negozio solo nella riga di un avviso non accodato e non
// liberato, l'unico caso che senza l'id non si potrebbe rimediare; negli avvisi all'amministratore mai nomi di persone
// né indirizzi (00 §4.2, decisione 12). Usa il pool del processo: nel worker app_worker. Gestore e pianificazione li
// registra registry.ts.
import { loginHosts } from '@/server/auth/host-endpoints';
import { type ShopOwnerContacts, shopOwnerContacts } from '@/server/db/shop-owners';
import { PURGE_NOTICE_DAYS } from '@/server/db/purge-start';
import {
  type PurgeSubscription,
  purgeShop,
  releasePurgeNotice,
  type ShopToPurge,
  shopsToPurge,
  shopSubscriptionForPurge,
} from '@/server/db/shop-purge';
import { enqueueEmail, type JobSender } from '@/server/email/enqueue';
import { deleteAllVersions, shopFilesPrefix } from '@/server/storage/delete-all-versions';
import { createStorage, type StorageEnv, storageConfigFromEnv } from '@/server/storage/s3';
import { adminAlertEmail } from './billing-env';

/** La coda del lavoro (05 §Lavori periodici; la crea ensureQueues). */
export const SHOPS_PURGE_QUEUE = 'shops.purge';
/**
 * Ogni giorno alle 3:00, nel fuso delle pianificazioni (Europe/Rome). Gli avvisi della cancellazione scrivono
 * quest'ora («a partire dalle 3:00 del gg/mm/aaaa», PURGE_HOUR in src/server/email/templates/shop-purge-notice.ts,
 * che non importa da qui): se cambia, cambia anche lì, e finché non cambia fallisce il test dei modelli delle email.
 */
export const SHOPS_PURGE_CRON = '0 3 * * *';
/**
 * L'avviso a titolari e amministratore parte 3 giorni prima della cancellazione (BIL-013). Sta in
 * src/server/db/purge-start.ts accanto a purgeStartSql, che lo usa per la data della cancellazione mostrata
 * dall'esportazione; qui si riesporta per chi lo importa dal lavoro.
 */
export { PURGE_NOTICE_DAYS };

/** Il passo in cui un negozio non è riuscito: avviso, abbonamento, file (prima o dopo purge_shop) o database. */
export type PurgeFailureStep = 'notice' | 'subscription' | 'files' | 'database';

/** Un negozio non riuscito, nell'avviso purge_failed: solo l'id, il passo e il codice dell'errore. */
export interface PurgeFailure {
  shopId: string;
  step: PurgeFailureStep;
  code: string;
}

export interface ShopsPurgeDeps {
  /** L'istanza pg-boss con cui accodare le email. */
  boss: JobSender;
  /** Le righe da trattare; senza, quelle di shops_to_purge(PURGE_NOTICE_DAYS), che prenota gli avvisi. */
  rows?: () => Promise<readonly ShopToPurge[]>;
  /** Nome, sottodominio e titolari attivi del negozio; senza, shopOwnerContacts. */
  contacts?: (shopId: string) => Promise<ShopOwnerContacts>;
  /** Libera l'avviso non accodato; senza, shops_purge_notice_release. */
  release?: (shopId: string) => Promise<void>;
  /** La riga di subscriptions del negozio; senza, quella letta nel suo contesto. */
  subscription?: (shopId: string) => Promise<PurgeSubscription | null>;
  /** Cancella tutte le versioni dei file del negozio; senza, deleteAllVersions su shops/<id>/. */
  deleteFiles?: (shopId: string) => Promise<void>;
  /** Cancella il negozio dal database; senza, purge_shop. */
  purge?: (shopId: string) => Promise<void>;
  /** L'indirizzo degli avvisi all'amministratore; senza, ADMIN_ALERT_EMAIL del worker. */
  adminEmail?: string;
  /** Il dominio dei link; senza, PUBLIC_BASE_DOMAIN del worker. */
  publicBaseDomain?: string;
}

/** L'esito del lavoro in pgboss.job: solo conteggi, nessun dato. */
export interface ShopsPurgeResult {
  /** I negozi avvisati (email ai titolari e avviso all'amministratore accodati). */
  notified: number;
  /** I negozi cancellati dal database (anche se la seconda cancellazione dei file non è riuscita). */
  purged: number;
  /** I negozi non riusciti: con almeno uno il lavoro termina con errore, quindi nell'esito è sempre 0. */
  failed: number;
}

/** Gli stati finali di un abbonamento Stripe: niente più addebiti, il negozio si può cancellare (decisione 4). */
const FINAL_STATUSES: ReadonlySet<string> = new Set(['canceled', 'incomplete_expired']);

/** Un codice che si può scrivere nell'avviso e nel log: lettere, cifre, «_», «.» e «-», da 1 a 64 caratteri. */
const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Il codice di un errore: la proprietà `code` se rispetta SAFE_CODE, altrimenti il nome se la rispetta, altrimenti
 * unknown; mai il messaggio.
 */
function errorCode(error: unknown): string {
  const { code, name } = (typeof error === 'object' && error !== null ? error : {}) as {
    code?: unknown;
    name?: unknown;
  };
  for (const candidate of [code, name]) {
    if (typeof candidate === 'string' && SAFE_CODE.test(candidate)) return candidate;
  }
  return 'unknown';
}

/**
 * Lo stato di un abbonamento che ferma la cancellazione, come codice dell'avviso; unknown se manca o non rispetta
 * SAFE_CODE.
 */
function statusCode(status: string | null): string {
  return status !== null && SAFE_CODE.test(status) ? status : 'unknown';
}

/**
 * Le cinque variabili S3_* del processo, che lo schema del worker controlla all'avvio; storageConfigFromEnv nomina
 * quella che manca, senza valori.
 */
function processStorageEnv(): StorageEnv {
  const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = process.env;
  return { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY };
}

/** La cancellazione dei file predefinita: l'archivio si crea al primo negozio da cancellare, una volta per giro. */
function storageFilesDeleter(): (shopId: string) => Promise<void> {
  let storage: ReturnType<typeof createStorage> | undefined;
  return async (shopId) => {
    storage ??= createStorage(storageConfigFromEnv(processStorageEnv()));
    await deleteAllVersions(storage, shopFilesPrefix(shopId));
  };
}

/** Un giro del lavoro: avvisi e cancellazioni delle righe; fallisce alla fine se un negozio non è riuscito. */
export async function runShopsPurge(deps: ShopsPurgeDeps): Promise<ShopsPurgeResult> {
  // Indirizzo e link prima delle righe: shops_to_purge prenota gli avvisi, che senza indirizzo non partirebbero.
  const adminEmail = deps.adminEmail ?? adminAlertEmail();
  const hosts = loginHosts(deps.publicBaseDomain ?? process.env.PUBLIC_BASE_DOMAIN ?? 'localhost');
  const contacts = deps.contacts ?? shopOwnerContacts;
  const release = deps.release ?? releasePurgeNotice;
  const subscription = deps.subscription ?? shopSubscriptionForPurge;
  const deleteFiles = deps.deleteFiles ?? storageFilesDeleter();
  const purge = deps.purge ?? purgeShop;

  let rows: readonly ShopToPurge[];
  try {
    rows = await (deps.rows ?? (() => shopsToPurge(PURGE_NOTICE_DAYS)))();
  } catch (error) {
    console.error(
      `Lavoro ${SHOPS_PURGE_QUEUE}: negozi da avvisare e da cancellare non letti (codice ${errorCode(error)}).`,
    );
    throw error;
  }

  /** Avvisa titolari e amministratore; se un'email non si accoda libera l'avviso del negozio. */
  async function notifyShop(row: ShopToPurge): Promise<PurgeFailure | null> {
    try {
      const shop = await contacts(row.shopId);
      const data = {
        shopName: shop.name,
        purgeOn: row.purgeOn,
        shopUrl: `${hosts.protocol}://${hosts.app}/n/${shop.subdomain}`,
      };
      for (const to of shop.ownerEmails) await enqueueEmail(deps.boss, { to, template: 'shop-purge-notice', data });
      await enqueueEmail(deps.boss, {
        to: adminEmail,
        template: 'shop-purge-alert',
        data: { kind: 'purge_notice', shopId: row.shopId, subdomain: shop.subdomain, purgeOn: row.purgeOn },
      });
      return null;
    } catch (error) {
      try {
        await release(row.shopId);
      } catch (releaseError) {
        // L'avviso resta prenotato anche se non è partito per intero, e il negozio diventa da cancellare dopo i giorni
        // dell'avviso. Di solito l'amministratore lo vede nell'avviso purge_failed (passo notice), ma se il database
        // non risponde non si accoda nemmeno quello, e resta solo questa riga: per questo, ed è l'unica riga del log
        // del lavoro che lo fa, nomina il negozio (un id, mai nomi o indirizzi), così l'avviso si può azzerare a mano
        // con shops_purge_notice_release prima della cancellazione (nota della fase codice di BIL-T09, 05).
        console.error(
          `Lavoro ${SHOPS_PURGE_QUEUE}: avviso del negozio ${row.shopId} non accodato e non liberato ` +
            `(codice ${errorCode(releaseError)}): azzerane purge_notice_sent_at prima della cancellazione.`,
        );
      }
      return { shopId: row.shopId, step: 'notice', code: errorCode(error) };
    }
  }

  /**
   * Cancella il negozio: abbonamento, poi file, poi database, poi di nuovo i file; ai primi tre passi si ferma al primo
   * non riuscito. `purged` è vero se il negozio non è più nel database, anche se la seconda cancellazione dei file non
   * è riuscita (che resta un errore da segnalare).
   */
  async function purgeDue(row: ShopToPurge): Promise<{ purged: boolean; failure: PurgeFailure | null }> {
    const { shopId } = row;
    const failed = (step: PurgeFailureStep, code: string) => ({ purged: false, failure: { shopId, step, code } });
    let current: PurgeSubscription | null;
    try {
      current = await subscription(shopId);
    } catch (error) {
      return failed('subscription', errorCode(error));
    }
    if (current !== null && current.subscriptionId !== null && !FINAL_STATUSES.has(current.status ?? '')) {
      return failed('subscription', statusCode(current.status));
    }
    try {
      await deleteFiles(shopId);
    } catch (error) {
      return failed('files', errorCode(error));
    }
    try {
      await purge(shopId);
    } catch (error) {
      return failed('database', errorCode(error));
    }
    try {
      await deleteFiles(shopId);
    } catch (error) {
      return { purged: true, failure: { shopId, step: 'files', code: errorCode(error) } };
    }
    return { purged: true, failure: null };
  }

  let notified = 0;
  let purged = 0;
  const failures: PurgeFailure[] = [];
  for (const row of rows) {
    let failure: PurgeFailure | null;
    if (row.notify) {
      failure = await notifyShop(row);
      if (failure === null) notified += 1;
    } else if (row.hasActiveExport) {
      // Un'esportazione in corso rinvia la cancellazione alla notte dopo (decisione 9).
      continue;
    } else {
      const outcome = await purgeDue(row);
      if (outcome.purged) purged += 1;
      failure = outcome.failure;
    }
    if (failure === null) continue;
    failures.push(failure);
    console.error(
      `Lavoro ${SHOPS_PURGE_QUEUE}: un negozio non riuscito (passo ${failure.step}, codice ${failure.code}).`,
    );
  }

  if (failures.length > 0) {
    try {
      await enqueueEmail(deps.boss, {
        to: adminEmail,
        template: 'shop-purge-alert',
        data: { kind: 'purge_failed', failures },
      });
    } catch (error) {
      console.error(`Lavoro ${SHOPS_PURGE_QUEUE}: avviso purge_failed non accodato (codice ${errorCode(error)}).`);
    }
    const shopsText = failures.length === 1 ? '1 negozio non riuscito' : `${failures.length} negozi non riusciti`;
    throw new Error(`Lavoro ${SHOPS_PURGE_QUEUE}: ${shopsText}; il giro della notte dopo riprova.`);
  }
  return { notified, purged, failed: failures.length };
}

/** Un giro del lavoro con le dipendenze del processo del worker. */
export async function shopsPurgeJob(deps: { boss: JobSender }): Promise<ShopsPurgeResult> {
  return runShopsPurge({ boss: deps.boss });
}

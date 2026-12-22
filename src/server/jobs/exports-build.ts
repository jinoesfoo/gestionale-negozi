// Il lavoro `exports.build`, non pianificato: lo accoda la richiesta dell'esportazione (POST /n/<slug>/api/exports) con
// { exportId, shopId }, retryLimit 2 ed expireInSeconds 7200 (08 OPS-030, OPS-032 e §Esportazione; note del piano di
// OPS-T08, decisioni 4 e 6, e «Moduli e firme» della nota della fase test). La costruzione sta in
// src/server/exports/build.ts; qui i tentativi e le email:
// - esito ready: l'email export-ready { shopName, exportsUrl, expiresAt } (exportsUrl <app>/n/<sottodominio>/esporta
//   sull'host di loginHosts, expiresAt la scadenza in ISO) a chi ha chiesto l'esportazione, solo se è ancora un membro
//   attivo del negozio con data.export (titolare o contabile, ACC-010); il lavoro restituisce { outcome: 'ready',
//   sizeBytes };
// - esiti skipped (riga non queued né running, di un altro negozio, negozio già cancellato, dati non validi) e
//   shop_deleted (negozio cancellato durante la costruzione, oggetto già eliminato): nessuna email;
// - errore: il lavoro termina con l'errore della costruzione, che ha solo passo e codice (OPS-012); all'ultimo tentativo
//   (lastAttempt, retryCount >= retryLimit nel registro) prima la riga va a failed e parte l'email export-failed
//   { shopName, exportsUrl } a chi l'ha chiesta, alle stesse condizioni; prima dell'ultimo la riga resta running e
//   pg-boss riprova.
// Un'email non accodata non cambia l'esito (l'esportazione resta ready o failed, e la pagina la mostra): nel log solo il
// codice dell'errore, mai indirizzi, nomi o id (00 §4.2). Usa il pool del processo (nel worker app_worker) e, senza
// `storage`, l'archivio delle variabili S3_* del processo; il dominio dei collegamenti, senza `publicBaseDomain`, è
// PUBLIC_BASE_DOMAIN. Gestore e opzioni li registra registry.ts.
import { loginHosts } from '@/server/auth/host-endpoints';
import { can, isShopRole } from '@/server/auth/permissions';
import { exportNotice, failExport } from '@/server/db/exports-build';
import { enqueueEmail, type JobSender } from '@/server/email/enqueue';
import { buildExport, ExportBuildError, exportErrorCode } from '@/server/exports/build';
import { processStorage } from '@/server/storage/process-storage';
import type { Storage } from '@/server/storage/s3';

/** La coda del lavoro (la crea ensureQueues; la accoda la richiesta dell'esportazione). */
export const EXPORTS_BUILD_QUEUE = 'exports.build';

/** I dati del lavoro, come li accoda la route della richiesta. */
export interface ExportsBuildData {
  exportId: string;
  shopId: string;
}

export interface ExportsBuildDeps {
  /** L'istanza pg-boss con cui accodare le email. */
  boss: JobSender;
  /** Vero all'ultimo tentativo: con un errore la riga va a failed e parte l'email export-failed. */
  lastAttempt: boolean;
  /** L'archivio dei file; senza, quello delle variabili S3_* del processo. */
  storage?: Storage;
  /** Il dominio dei collegamenti nelle email; senza, PUBLIC_BASE_DOMAIN del processo. */
  publicBaseDomain?: string;
}

/** L'esito del lavoro in pgboss.job: nessun dato del negozio. */
export type ExportsBuildResult = { outcome: 'ready'; sizeBytes: number } | { outcome: 'skipped' | 'shop_deleted' };

/** Un UUID in minuscolo, come lo scrive PostgreSQL (withShop accetta solo questa forma). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** I dati del lavoro, se sono due UUID; altrimenti null (un lavoro accodato a mano o rovinato non si riprova). */
function validData(data: unknown): ExportsBuildData | null {
  const { exportId, shopId } = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  if (typeof exportId !== 'string' || typeof shopId !== 'string') return null;
  return UUID.test(exportId) && UUID.test(shopId) ? { exportId, shopId } : null;
}

/** Accoda a chi ha chiesto l'esportazione l'email dell'esito, se è ancora un membro attivo con data.export. */
async function notifyRequester(
  deps: ExportsBuildDeps,
  input: ExportsBuildData,
  requestedBy: string,
  outcome: { template: 'export-ready'; expiresAt: Date } | { template: 'export-failed' },
): Promise<void> {
  try {
    const notice = await exportNotice(input.shopId, requestedBy);
    const requester = notice?.requester;
    if (notice === null || requester === undefined || requester === null) return;
    if (!requester.active || !isShopRole(requester.role) || !can(requester.role, 'data.export')) return;
    const hosts = loginHosts(deps.publicBaseDomain ?? process.env.PUBLIC_BASE_DOMAIN ?? 'localhost');
    const exportsUrl = `${hosts.protocol}://${hosts.app}/n/${notice.subdomain}/esporta`;
    if (outcome.template === 'export-ready') {
      await enqueueEmail(deps.boss, {
        to: requester.email,
        template: 'export-ready',
        data: {
          shopName: notice.shopName,
          exportsUrl,
          expiresAt: outcome.expiresAt.toISOString(),
          // Solo per un negozio chiuso (R2 del piano rivisto): il modello la usa se viene prima della scadenza.
          ...(notice.purgeAt === null ? {} : { purgeAt: notice.purgeAt.toISOString() }),
        },
      });
    } else {
      await enqueueEmail(deps.boss, {
        to: requester.email,
        template: 'export-failed',
        data: { shopName: notice.shopName, exportsUrl },
      });
    }
  } catch (error) {
    console.error(
      `Lavoro ${EXPORTS_BUILD_QUEUE}: email ${outcome.template} non accodata (codice ${exportErrorCode(error)}).`,
    );
  }
}

/** All'ultimo tentativo: la riga a failed e l'email export-failed; un errore qui finisce solo nel log. */
async function markFailed(deps: ExportsBuildDeps, input: ExportsBuildData): Promise<void> {
  let failed: { requestedBy: string } | null;
  try {
    failed = await failExport(input.shopId, input.exportId);
  } catch (error) {
    console.error(
      `Lavoro ${EXPORTS_BUILD_QUEUE}: esportazione non portata a failed (codice ${exportErrorCode(error)}).`,
    );
    return;
  }
  if (failed !== null) await notifyRequester(deps, input, failed.requestedBy, { template: 'export-failed' });
}

/** Un tentativo del lavoro: costruisce l'esportazione e avvisa chi l'ha chiesta. */
export async function exportsBuildJob(data: ExportsBuildData, deps: ExportsBuildDeps): Promise<ExportsBuildResult> {
  const input = validData(data);
  if (input === null) {
    console.error(`Lavoro ${EXPORTS_BUILD_QUEUE}: dati del lavoro non validi, esportazione saltata.`);
    return { outcome: 'skipped' };
  }
  try {
    // L'archivio del processo nasce qui, dentro il try: una variabile S3_* mancante è un errore del passo setup.
    const result = await buildExport(input, deps.storage ?? processStorage());
    if (result.outcome !== 'ready') return { outcome: result.outcome };
    await notifyRequester(deps, input, result.requestedBy, { template: 'export-ready', expiresAt: result.expiresAt });
    return { outcome: 'ready', sizeBytes: result.sizeBytes };
  } catch (error) {
    const failure = error instanceof ExportBuildError ? error : new ExportBuildError('setup', exportErrorCode(error));
    console.error(`Lavoro ${EXPORTS_BUILD_QUEUE}: ${failure.message}`);
    if (deps.lastAttempt) await markFailed(deps, input);
    throw failure;
  }
}

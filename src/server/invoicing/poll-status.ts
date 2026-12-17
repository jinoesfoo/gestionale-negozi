// Il lavoro `invoicing.pollStatus`, ogni ora al minuto 20 (05 BIL-016, §Fattura elettronica e §Lavori periodici; note
// del piano di BIL-T11, decisioni 5, 13 e 18). Legge con sdi_invoices_pending_status() le righe sent e le queued create
// da più di 15 minuti di tutti i negozi: per una sent chiede lo stato al fornitore e, in withShop del suo negozio, la
// porta ad accepted o a rejected (con il motivo in error e l'avviso sdi_rejected); per una queued riaccoda
// invoicing.sdi con la singletonKey del documento (coda singleton e findByIdempotencyKey garantiscono una sola
// emissione). Un errore su una riga non ferma le altre: si conta e si scrive nel log con il solo codice. Dal piano
// rivisto (R4), con l'archivio fra le dipendenze, dopo gli stati salva PDF e XML dei documenti sent e accepted che non
// li hanno ancora (sdi_invoices_without_files(0), negozi non is_test) e segna files_saved_at; un errore su una riga si
// conta in filesErrors e la riga si riprova al giro dopo.
import { audit } from '@/server/audit';
import { markSdiFilesSavedTx, markSdiStatusTx, pendingSdiRows, sdiRowsWithoutFiles } from '@/server/db/sdi-invoices';
import { withShop } from '@/server/db/context';
import { enqueueEmail } from '@/server/email/enqueue';
import type { Storage } from '@/server/storage/s3';
import { type InvoicingProvider, providerErrorCode } from './provider';
import { enqueueInvoicingSdi, type InvoicingJobSender, sdiJobDataOf } from './queue';
import { saveDocumentFiles } from './save-files';

export interface InvoicingPollStatusDeps {
  provider: InvoicingProvider;
  boss: InvoicingJobSender;
  adminAlertEmail: string;
  /** L'archivio dei file della piattaforma: senza, il giro non salva i documenti. */
  storage?: Storage;
  /** Solo per i test: limita il salvataggio dei documenti ai negozi dati (database e bucket sono condivisi). */
  shopIds?: readonly string[];
}

export interface InvoicingPollStatusResult {
  accepted: number;
  rejected: number;
  stillSent: number;
  requeued: number;
  errors: number;
  /** Documenti di cui PDF e XML sono stati salvati in questo giro. */
  filesSaved: number;
  /** Documenti il cui salvataggio non è riuscito (si riprova al giro dopo). */
  filesErrors: number;
}

export async function runInvoicingPollStatus(deps: InvoicingPollStatusDeps): Promise<InvoicingPollStatusResult> {
  const result: InvoicingPollStatusResult = {
    accepted: 0,
    rejected: 0,
    stillSent: 0,
    requeued: 0,
    errors: 0,
    filesSaved: 0,
    filesErrors: 0,
  };
  for (const row of await pendingSdiRows()) {
    try {
      if (row.status === 'queued') {
        await enqueueInvoicingSdi(deps.boss, sdiJobDataOf(row));
        result.requeued += 1;
        continue;
      }
      if (row.providerId === null) continue;
      const { status, reason } = await deps.provider.getStatus(row.providerId);
      if (status === 'sent') {
        result.stillSent += 1;
        continue;
      }
      // Il rifiuto si registra (08 OPS-020: si registrano l'emissione riuscita e il rifiuto); il passaggio ad accepted è
      // un cambio di stato tecnico, esente (src/config/audit-exempt.ts).
      await withShop({ shopId: row.shopId, userId: null, actor: 'system' }, async (tx) => {
        await markSdiStatusTx(tx, row.id, status, status === 'rejected' ? (reason ?? 'rejected') : null);
        if (status === 'rejected') {
          await audit(tx, {
            actorType: 'system',
            action: 'sdi_invoice_rejected',
            objectType: 'sdi_invoice',
            objectId: row.id,
            before: { status: 'sent' },
            after: { status: 'rejected', reason: reason ?? 'rejected', documentNumber: row.documentNumber },
          });
        }
      });
      if (status === 'accepted') {
        result.accepted += 1;
      } else {
        result.rejected += 1;
        await enqueueEmail(deps.boss, {
          to: deps.adminAlertEmail,
          template: 'invoicing-alert',
          data: {
            kind: 'sdi_rejected',
            shopId: row.shopId,
            sdiInvoiceId: row.id,
            documentNumber: row.documentNumber,
            stripeInvoiceId: row.stripeInvoiceId,
            ...(row.refundId === null ? {} : { refundId: row.refundId }),
            ...(reason === null ? {} : { reason }),
          },
        });
      }
    } catch (error) {
      result.errors += 1;
      console.error(`invoicing.pollStatus: riga non aggiornata (${providerErrorCode(error)}).`);
    }
  }
  if (deps.storage !== undefined) await saveMissingFiles(deps, deps.storage, result);
  return result;
}

/** Il salvataggio di PDF e XML dei documenti emessi che non li hanno ancora (R4). */
async function saveMissingFiles(
  deps: InvoicingPollStatusDeps,
  storage: Storage,
  result: InvoicingPollStatusResult,
): Promise<void> {
  const only = deps.shopIds === undefined ? null : new Set(deps.shopIds);
  for (const row of await sdiRowsWithoutFiles(0)) {
    if (only !== null && !only.has(row.shopId)) continue;
    try {
      await saveDocumentFiles({ provider: deps.provider, storage }, row);
      await withShop({ shopId: row.shopId, userId: null, actor: 'system' }, (tx) => markSdiFilesSavedTx(tx, row.id));
      result.filesSaved += 1;
    } catch (error) {
      result.filesErrors += 1;
      console.error(`invoicing.pollStatus: file di un documento non salvati (${providerErrorCode(error)}).`);
    }
  }
}

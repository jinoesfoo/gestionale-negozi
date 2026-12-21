// Il salvataggio di PDF e XML di un documento emesso nell'archivio della piattaforma (05, piano rivisto di BIL-T11, R4):
// scarica dal fornitore i due formati e li scrive in platform/invoices/<anno>/<id della riga>.pdf e .xml, con il loro
// tipo. Lo usa invoicing.pollStatus, che poi segna files_saved_at; un errore del fornitore o dell'archivio esce così
// com'è (InvoicingProviderError, StorageError), con un codice senza valori.
import { putObject } from '@/server/storage/objects';
import type { Storage } from '@/server/storage/s3';
import { invoiceFileContentType, invoiceFileKey, type InvoiceFileFormat } from './files';
import type { InvoicingProvider } from './provider';

const FORMATS: readonly InvoiceFileFormat[] = ['pdf', 'xml'];

/** Scarica e salva PDF e XML del documento; prima scarica tutti e due, poi scrive, così un download fallito non lascia
 * un file solo. */
export async function saveDocumentFiles(
  deps: { provider: InvoicingProvider; storage: Storage },
  row: { id: string; providerId: string; documentDate: string },
): Promise<void> {
  const documents = [];
  for (const format of FORMATS) {
    documents.push({ format, document: await deps.provider.downloadDocument(row.providerId, format) });
  }
  for (const { format, document } of documents) {
    await putObject(deps.storage, invoiceFileKey(row, format), document.body, invoiceFileContentType(format));
  }
}

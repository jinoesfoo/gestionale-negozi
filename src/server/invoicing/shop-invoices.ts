// La pagina /n/<slug>/fatture e il download dei documenti del negozio (05 §Endpoint e BIL-016; 03 ACC-010; note del
// piano di BIL-T11, decisione 16, e piano rivisto, R4). La pagina e la route hanno già chiamato requireShopAccess con
// invoices.view (titolare e contabile). Si leggono solo le righe sent e accepted del negozio del contesto (RLS). Il PDF
// viene dall'archivio della piattaforma, dove invoicing.pollStatus lo salva (files_saved_at); finché non c'è, dal
// fornitore del processo (SDI_* dell'app). Un documento che non c'è né nell'archivio né presso il fornitore → 404
// DOCUMENT_NOT_AVAILABLE; un errore dell'archivio → 502 STORAGE_ERROR, del fornitore → 502 PROVIDER_ERROR. Il nome del
// file lo decide la piattaforma (fattura-<numero>-<data>.pdf). Nessuna riga di registro: è una lettura. Nei log solo
// codici, mai id o valori (00 §4.2).
import type { ShopAccessCtx } from '@/server/auth/access';
import { withShop } from '@/server/db/context';
import { downloadableInvoiceTx, shopInvoicesTx, type ShopInvoiceRow } from '@/server/db/sdi-invoices';
import { getObject } from '@/server/storage/objects';
import { processStorage } from '@/server/storage/process-storage';
import { invoiceDownloadFilename, invoiceFileKey } from './files';
import { DocumentNotFoundError, providerErrorCode } from './provider';
import { processInvoicingProvider } from './provider-env';

export type { ShopInvoiceRow };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Le fatture e le note di credito emesse del negozio, dalla più recente. */
export async function shopInvoices(ctx: ShopAccessCtx): Promise<ShopInvoiceRow[]> {
  return withShop({ ...ctx, readOnly: true }, (tx) => shopInvoicesTx(tx));
}

const notFound = () => Response.json({ code: 'NOT_FOUND', message: 'Documento non trovato.' }, { status: 404 });

const notAvailable = () =>
  Response.json(
    {
      code: 'DOCUMENT_NOT_AVAILABLE',
      message: 'Il documento non è più disponibile: chiedi una copia all’assistenza.',
    },
    { status: 404 },
  );

/** La risposta del download di un documento del negozio. */
export async function invoiceDownloadResponse(ctx: ShopAccessCtx, id: string): Promise<Response> {
  if (!UUID.test(id)) return notFound();
  const row = await withShop({ ...ctx, readOnly: true }, (tx) => downloadableInvoiceTx(tx, id));
  if (row === null) return notFound();

  let body: Uint8Array | null = null;
  if (row.filesSaved) {
    try {
      body = (await getObject(processStorage(), invoiceFileKey(row, 'pdf')))?.body ?? null;
    } catch (error) {
      console.error(`Download di una fattura dall’archivio non riuscito (${providerErrorCode(error)}).`);
      return Response.json(
        { code: 'STORAGE_ERROR', message: 'L’archivio dei documenti non risponde: riprova più tardi.' },
        { status: 502 },
      );
    }
  }
  if (body === null) {
    if (row.providerId === null) return notAvailable();
    try {
      body = (await processInvoicingProvider().downloadDocument(row.providerId, 'pdf')).body;
    } catch (error) {
      if (error instanceof DocumentNotFoundError) return notAvailable();
      console.error(`Download di una fattura elettronica non riuscito (${providerErrorCode(error)}).`);
      return Response.json(
        { code: 'PROVIDER_ERROR', message: 'Il fornitore della fattura elettronica non risponde: riprova più tardi.' },
        { status: 502 },
      );
    }
  }

  const filename = invoiceDownloadFilename(row).replace(/["\\\r\n]/g, '_');
  return new Response(Buffer.from(body), {
    status: 200,
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'private, no-store',
    },
  });
}

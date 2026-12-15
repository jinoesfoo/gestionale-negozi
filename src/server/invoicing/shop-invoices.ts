// La pagina /n/<slug>/fatture e il download dei documenti del negozio (05 §Endpoint e BIL-016; 03 ACC-010; note del
// piano di BIL-T11, decisioni 15 e 16). La pagina e la route hanno già chiamato requireShopAccess con invoices.view
// (titolare e contabile). Si leggono solo le righe sent e accepted del negozio del contesto (RLS); il documento lo dà il
// fornitore del processo (SDI_* dell'app): un documento che non ha più → 404 DOCUMENT_NOT_AVAILABLE, un altro errore →
// 502 PROVIDER_ERROR. Nessuna riga di registro: è una lettura. Nei log solo codici, mai id o valori (00 §4.2).
import type { ShopAccessCtx } from '@/server/auth/access';
import { withShop } from '@/server/db/context';
import { downloadableProviderIdTx, shopInvoicesTx, type ShopInvoiceRow } from '@/server/db/sdi-invoices';
import { DocumentNotFoundError, providerErrorCode } from './provider';
import { processInvoicingProvider } from './provider-env';

export type { ShopInvoiceRow };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Le fatture e le note di credito emesse del negozio, dalla più recente. */
export async function shopInvoices(ctx: ShopAccessCtx): Promise<ShopInvoiceRow[]> {
  return withShop({ ...ctx, readOnly: true }, (tx) => shopInvoicesTx(tx));
}

const notFound = () => Response.json({ code: 'NOT_FOUND', message: 'Documento non trovato.' }, { status: 404 });

/** La risposta del download di un documento del negozio. */
export async function invoiceDownloadResponse(ctx: ShopAccessCtx, id: string): Promise<Response> {
  if (!UUID.test(id)) return notFound();
  const providerId = await withShop({ ...ctx, readOnly: true }, (tx) => downloadableProviderIdTx(tx, id));
  if (providerId === null) return notFound();
  try {
    const document = await processInvoicingProvider().downloadDocument(providerId);
    const filename = document.filename.replace(/["\\\r\n]/g, '_');
    return new Response(Buffer.from(document.body), {
      status: 200,
      headers: {
        'content-type': document.contentType,
        'content-disposition': `attachment; filename="${filename}"`,
        'cache-control': 'private, no-store',
      },
    });
  } catch (error) {
    if (error instanceof DocumentNotFoundError) {
      return Response.json(
        {
          code: 'DOCUMENT_NOT_AVAILABLE',
          message: 'Il documento non è più disponibile presso il fornitore: chiedi una copia all’assistenza.',
        },
        { status: 404 },
      );
    }
    console.error(`Download di una fattura elettronica non riuscito (${providerErrorCode(error)}).`);
    return Response.json(
      { code: 'PROVIDER_ERROR', message: 'Il fornitore della fattura elettronica non risponde: riprova più tardi.' },
      { status: 502 },
    );
  }
}

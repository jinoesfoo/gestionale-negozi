// GET /n/<slug>/api/exports/<id>/download (08 OPS-031, OPS-020, §Esportazione; 02 NEG-008; 05 BIL-013; 03 ACC-010;
// note del piano di OPS-T08, decisione 5, e correzioni della fase test (b) e (c)): il download di un'esportazione
// pronta del negozio, dal collegamento «Scarica» della pagina /n/<slug>/esporta. Titolare e contabile (data.export),
// anche su un negozio closed; senza sessione 404 come ogni route del gestionale. In withShop la riga (ready, con la
// chiave, non oltre la scadenza), la riga di registro export_downloaded e il link firmato di 15 minuti verso la chiave
// shops/<shopId>/exports/<id>.zip, con il nome esportazione-<slug>-<giorno di Roma della richiesta>.zip: il link si
// firma in locale, senza chiamare l'archivio, e se la firma non riesce la riga di registro si annulla con la
// transazione. Risponde 303 verso il link, senza cache. Un id che non è un uuid, un'esportazione inesistente, di un
// altro negozio, non pronta o scaduta → 404 EXPORT_NOT_FOUND, senza riga di registro.
import { audit } from '@/server/audit';
import { accessAuditMeta, requireShopAccess, type ShopAccessCtx } from '@/server/auth/access';
import { withShop } from '@/server/db/context';
import { downloadableExportTx } from '@/server/db/exports';
import { getDownloadUrl } from '@/server/storage/download-url';
import { processStorage } from '@/server/storage/process-storage';

// Ogni richiesta legge la sua sessione: mai una risposta calcolata durante la build.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const notFound = () =>
  Response.json({ code: 'EXPORT_NOT_FOUND', message: 'Esportazione non trovata o scaduta.' }, { status: 404 });

async function downloadExport(ctx: ShopAccessCtx, id: string, request: Request): Promise<Response> {
  if (!UUID.test(id)) return notFound();
  const { ip, userAgent } = accessAuditMeta(request.headers);
  const url = await withShop(ctx, async (tx) => {
    const row = await downloadableExportTx(tx, id);
    if (row === null) return null;
    await audit(tx, {
      actorType: 'user',
      action: 'export_downloaded',
      objectType: 'export',
      objectId: row.id,
      ip,
      userAgent,
    });
    const filename = `esportazione-${ctx.shop.subdomain}-${row.romeDay}.zip`;
    return getDownloadUrl(processStorage(), { shopId: ctx.shopId }, row.objectKey, { filename });
  });
  if (url === null) return notFound();
  return new Response(null, { status: 303, headers: { location: url, 'cache-control': 'no-store' } });
}

export async function GET(request: Request, { params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const access = await requireShopAccess(slug, { action: 'data.export', allowClosed: true }, request);
  if (access instanceof Response) return access;
  return downloadExport(access, id, request);
}

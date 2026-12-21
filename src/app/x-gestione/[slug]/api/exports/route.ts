// POST /n/<slug>/api/exports (08 OPS-030, OPS-020, §Esportazione; 05 BIL-013; 03 ACC-010; note del piano di OPS-T08,
// decisioni 1 e 4, e correzioni della fase test (a) e (b)): la richiesta dell'esportazione completa, dal modulo HTML
// della pagina /n/<slug>/esporta. Titolare e contabile (data.export), anche su un negozio closed; senza sessione 404
// come ogni route del gestionale. In withShop, nella stessa transazione, la riga di exports (SQL esplicito con le sole
// shop_id e requested_by, 00 §6) e la riga di registro export_requested; dopo il commit il lavoro exports.build con
// { exportId, shopId }, 2 nuovi tentativi e 2 ore di tempo. Risponde 303 verso /n/<slug>/esporta?esito=richiesta;
// con un'esportazione già queued o running (anche due richieste contemporanee: 23505 su exports_one_active) 303 verso
// ?esito=in-corso, senza riga, registro né lavoro. Se l'accodamento non riesce la riga resta queued e la chiude
// exports.cleanup dopo un giorno (decisione 7); il log non ha id. Il proxy la fa arrivare qui solo da app, dopo il
// controllo di Origin (NEG-011).
import { audit } from '@/server/audit';
import { accessAuditMeta, requireShopAccess, type ShopAccessCtx } from '@/server/auth/access';
import { withShop } from '@/server/db/context';
import { hasActiveExportTx, insertExportTx, isActiveExportConflict } from '@/server/db/exports';
import { getAppBoss } from '@/server/jobs/app-boss';

// Ogni richiesta legge la sua sessione: mai una risposta calcolata durante la build.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const EXPORTS_BUILD_QUEUE = 'exports.build';
/** Le opzioni del lavoro (decisione 4): 2 nuovi tentativi, 2 ore prima che pg-boss lo consideri scaduto. */
const EXPORTS_BUILD_OPTIONS = { retryLimit: 2, expireInSeconds: 7200 };

/** Il 303 verso la pagina dell'esportazione, con l'esito nella query (percorso relativo sull'host di app). */
function backToPage(ctx: ShopAccessCtx, outcome: 'richiesta' | 'in-corso'): Response {
  return new Response(null, {
    status: 303,
    headers: { location: `/n/${ctx.shop.subdomain}/esporta?esito=${outcome}` },
  });
}

/** La riga dell'esportazione e quella del registro, in una transazione; null se un'esportazione è già in corso. */
async function insertRequest(ctx: ShopAccessCtx, request: Request): Promise<string | null> {
  const { ip, userAgent } = accessAuditMeta(request.headers);
  try {
    return await withShop(ctx, async (tx) => {
      if (await hasActiveExportTx(tx)) return null;
      const exportId = await insertExportTx(tx, ctx.shopId, ctx.userId);
      await audit(tx, {
        actorType: 'user',
        action: 'export_requested',
        objectType: 'export',
        objectId: exportId,
        ip,
        userAgent,
      });
      return exportId;
    });
  } catch (error) {
    if (isActiveExportConflict(error)) return null;
    throw error;
  }
}

async function requestExport(ctx: ShopAccessCtx, request: Request): Promise<Response> {
  const exportId = await insertRequest(ctx, request);
  if (exportId === null) return backToPage(ctx, 'in-corso');
  try {
    const boss = await getAppBoss();
    await boss.send(EXPORTS_BUILD_QUEUE, { exportId, shopId: ctx.shopId }, EXPORTS_BUILD_OPTIONS);
  } catch (error) {
    const name = error instanceof Error ? error.name : 'errore';
    console.error(`Esportazione richiesta, ma exports.build non è stato accodato (${name}).`);
  }
  return backToPage(ctx, 'richiesta');
}

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await requireShopAccess(slug, { action: 'data.export', allowClosed: true }, request);
  if (access instanceof Response) return access;
  return requestExport(access, request);
}

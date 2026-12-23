// POST /n/<slug>/api/billing/portal (05 §Endpoint e BIL-003; BIL-T06): la sessione del portale cliente di Stripe, per
// metodo di pagamento, ricevute e annullamento a fine periodo. Solo il titolare (billing.manage, 03 ACC-010); la
// logica sta in src/server/billing/portal.ts. Il proxy la fa arrivare qui solo da app, dopo il controllo di Origin
// (NEG-011). Con allowTermsPending il portale resta aperto anche senza le condizioni accettate (08 OPS-048; OPS-T11,
// piano rivisto): chi non vuole accettare le condizioni nuove può comunque disdire, cambiare carta e scaricare ricevute.
import { requireShopAccess } from '@/server/auth/access';
import { portalResponse } from '@/server/billing/portal';

// Ogni richiesta legge la sua sessione: mai una risposta calcolata durante la build.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await requireShopAccess(slug, { action: 'billing.manage', allowTermsPending: true }, request);
  if (access instanceof Response) return access;
  return portalResponse(access);
}

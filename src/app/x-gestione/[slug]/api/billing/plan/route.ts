// POST /n/<slug>/api/billing/plan { plan } (05 §Endpoint e BIL-003; BIL-T06): il cambio di piano dal gestionale, con
// ripartizione proporzionale, la riga plan_changed e billing.sync { force: true }. Solo il titolare (billing.manage, 03
// ACC-010); la logica sta in src/server/billing/subscription-changes.ts. Il proxy la fa arrivare qui solo da app, dopo
// il controllo di Origin (NEG-011).
import { requireShopAccess } from '@/server/auth/access';
import { planChangeResponse } from '@/server/billing/subscription-changes';

// Ogni richiesta legge la sua sessione: mai una risposta calcolata durante la build.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await requireShopAccess(slug, { action: 'billing.manage' }, request);
  if (access instanceof Response) return access;
  return planChangeResponse(access, request);
}

// POST /n/<slug>/api/billing/checkout { plan, modules } (05 §Endpoint, BIL-002 e BIL-017; BIL-T06): il Checkout di
// Stripe del negozio. Solo il titolare (billing.manage, 03 ACC-010), controllato prima di qualsiasi chiamata a Stripe;
// la logica sta in src/server/billing/checkout.ts. Il proxy la fa arrivare qui solo da app, dopo il controllo di Origin
// (NEG-011).
import { requireShopAccess } from '@/server/auth/access';
import { checkoutResponse } from '@/server/billing/checkout';

// Ogni richiesta legge la sua sessione: mai una risposta calcolata durante la build.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await requireShopAccess(slug, { action: 'billing.manage' }, request);
  if (access instanceof Response) return access;
  return checkoutResponse(access, request);
}

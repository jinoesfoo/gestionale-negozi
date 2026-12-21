// GET /n/<slug>/api/invoices/<id>/download (05 §Endpoint e BIL-016; 03 ACC-010; note del piano di BIL-T11, decisione
// 15): il documento di una fattura o nota di credito emessa del negozio, dal fornitore SDI. Titolare e contabile
// (invoices.view); la logica sta in src/server/invoicing/shop-invoices.ts.
import { requireShopAccess } from '@/server/auth/access';
import { invoiceDownloadResponse } from '@/server/invoicing/shop-invoices';

// Ogni richiesta legge la sua sessione: mai una risposta calcolata durante la build.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const access = await requireShopAccess(slug, { action: 'invoices.view' }, request);
  if (access instanceof Response) return access;
  return invoiceDownloadResponse(access, id);
}

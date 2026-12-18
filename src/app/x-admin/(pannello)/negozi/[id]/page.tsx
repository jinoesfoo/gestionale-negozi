// Il dettaglio di un negozio del pannello (07 ADM-004, ADM-005, ADM-006, ADM-012; ADM-T03, nota (12) del piano e (g),
// (h), (i) della fase test, 17/12/2026). Prima istruzione requireAdmin(): il layout non è un confine di sicurezza. Un
// id che non è un UUID, o un negozio sconosciuto, dà notFound(); il link al cliente su Stripe va alla modalità di prova
// del Dashboard salvo con una chiave reale; il parametro esito porta il messaggio dell'ultima azione.
import { notFound } from 'next/navigation';
import { stripeCustomerUrl } from '@/server/admin/links';
import { adminNotice } from '@/server/admin/notices';
import { requireAdmin } from '@/server/auth/admin-access';
import { shopSummary } from '@/server/db/admin-panel';
import { type SearchParams, textParam } from '../../list-params';
import {
  changePlanAction,
  closeShopAction,
  grantModuleAction,
  reopenShopAction,
  resendInviteAction,
  revokeModuleAction,
} from './actions';
import { ShopDetailView } from './shop-detail-view';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export default async function ShopDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const admin = await requireAdmin();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const summary = await shopSummary(admin.userId, id);
  if (summary === null) notFound();
  const query = await searchParams;
  const customerId = summary.billing.stripeCustomerId;
  return (
    <ShopDetailView
      summary={summary}
      stripeCustomerUrl={customerId === null ? null : stripeCustomerUrl(customerId, process.env.STRIPE_SECRET_KEY)}
      notice={adminNotice(textParam(query.esito))}
      actions={{
        grantModule: grantModuleAction,
        revokeModule: revokeModuleAction,
        changePlan: changePlanAction,
        closeShop: closeShopAction,
        reopenShop: reopenShopAction,
        resendInvite: resendInviteAction,
      }}
    />
  );
}

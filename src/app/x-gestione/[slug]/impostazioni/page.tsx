// La pagina Impostazioni del negozio, /n/<slug>/impostazioni (05 BIL-017; 03 ACC-010; BIL-T06): i dati fiscali, che
// servono prima del primo Checkout. La vedono titolare e responsabile (settings.view; il contabile riceve 403 con la
// riga access_denied); il salvataggio è settings.manage (azione saveFiscalData). Arrivando dalla pagina Abbonamento
// (?da=abbonamento, dopo FISCAL_DATA_REQUIRED) chiede di completare i dati fiscali.
import { requireShopAccess } from '@/server/auth/access';
import { can } from '@/server/auth/permissions';
import { billingNoticeFor, shopFiscalData } from '@/server/billing/shop-pages';
import { BillingNoticeBanner } from '../billing-notice';
import { saveFiscalData } from './actions';
import { FiscalForm, type FiscalValues } from './fiscal-form';

const text = (value: unknown) => (typeof value === 'string' ? value : '');

export default async function SettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const ctx = await requireShopAccess(slug, { action: 'settings.view' });
  const query = await searchParams;
  const fiscal = await shopFiscalData(ctx);
  const notice = await billingNoticeFor(ctx);
  const address = fiscal.address ?? {};
  const values: FiscalValues = {
    legalName: text(fiscal.legalName),
    vatNumber: text(fiscal.vatNumber),
    taxCode: text(fiscal.taxCode),
    sdiCode: text(fiscal.sdiCode),
    pec: text(fiscal.pec),
    street: text(address.street),
    city: text(address.city),
    zip: text(address.zip),
    province: text(address.province),
  };

  return (
    <main>
      <BillingNoticeBanner notice={notice} slug={ctx.shop.subdomain} canViewBilling={can(ctx.role, 'billing.view')} />
      <h1>Impostazioni</h1>
      {query.da === 'abbonamento' ? (
        <p role="status">Completa i dati fiscali del negozio per attivare l’abbonamento.</p>
      ) : null}
      <h2>Dati fiscali</h2>
      <p>Servono per la fattura elettronica dell’abbonamento: P.IVA o codice fiscale, codice SDI o PEC.</p>
      <FiscalForm
        action={saveFiscalData.bind(null, ctx.shop.subdomain)}
        values={values}
        canManage={can(ctx.role, 'settings.manage')}
      />
    </main>
  );
}

// La pagina Fatture del negozio, /n/<slug>/fatture (05 §Endpoint e BIL-016; 03 ACC-010; note del piano di BIL-T11,
// decisione 16). La vede chi ha invoices.view (titolare e contabile; il responsabile riceve 403 con la riga
// access_denied). Elenca le fatture e le note di credito della piattaforma già emesse (sent, accepted), dalla più
// recente, con numero, data di emissione, tipo, importo bollo compreso, stato e il collegamento al download. La data è
// quella del documento (document_date), la stessa del PDF e del nome del file, non l'ora d'invio (piano rivisto di
// BIL-T11, R11).
import { platform } from '@/config/platform';
import { requireShopAccess } from '@/server/auth/access';
import { can } from '@/server/auth/permissions';
import { billingNoticeFor } from '@/server/billing/shop-pages';
import { shopInvoices } from '@/server/invoicing/shop-invoices';
import { BillingNoticeBanner } from '../billing-notice';

const EURO = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
/** La data del documento (AAAA-MM-GG, già il giorno di Roma) come gg/mm/aaaa, senza conversioni di fuso. */
const documentDay = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;

const KIND_LABELS = { invoice: 'Fattura', credit_note: 'Nota di credito' } as const;
const STATUS_LABELS = { sent: 'Inviata', accepted: 'Consegnata' } as const;

export default async function InvoicesPage({
  params,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const ctx = await requireShopAccess(slug, { action: 'invoices.view' });
  const invoices = await shopInvoices(ctx);
  const notice = await billingNoticeFor(ctx);
  const source = `Abbonamento ${platform.productName}`;

  return (
    <main>
      <BillingNoticeBanner notice={notice} slug={ctx.shop.subdomain} canViewBilling={can(ctx.role, 'billing.view')} />
      <h1>Fatture</h1>
      {invoices.length === 0 ? (
        <p>Nessuna fattura</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Numero</th>
              <th scope="col">Data</th>
              <th scope="col">Tipo</th>
              <th scope="col">Importo</th>
              <th scope="col">Stato</th>
              <th scope="col">Sorgente</th>
              <th scope="col">Documento</th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((invoice) => (
              <tr key={invoice.id}>
                <td>{invoice.documentNumber}</td>
                <td>{documentDay(invoice.documentDate)}</td>
                <td>{KIND_LABELS[invoice.kind]}</td>
                <td>{EURO.format(invoice.amountCents / 100)}</td>
                <td>{STATUS_LABELS[invoice.status]}</td>
                <td>{source}</td>
                <td>
                  <a href={`/n/${ctx.shop.subdomain}/api/invoices/${invoice.id}/download`}>Scarica</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}

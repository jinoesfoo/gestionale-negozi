// La pagina iniziale del gestionale di un negozio, /n/<slug> (03 §Selettore e ACC-003; 07 ADM-013; ACC-T05, nota
// (7)(b) del piano): il nome del negozio, il ruolo di chi entra e i collegamenti alle pagine che il ruolo può vedere:
// «Membri» con members.view, «Abbonamento» con billing.view, «Fatture» con invoices.view (BIL-T11), «Impostazioni»
// con settings.view (03 ACC-010; BIL-T06), «Registro» con audit.view ed «Esporta i dati» con data.export (08 OPS-022,
// OPS-030; note del piano di OPS-T08, decisione 10).
// Il controllo d'accesso tocca anche l'ultima attività del negozio. Da BIL-T07, in cima, il banner di fatturazione (05
// BIL-010, BIL-011).
import Link from 'next/link';
import { requireShopAccess } from '@/server/auth/access';
import { can, ROLE_LABELS, type ShopAction } from '@/server/auth/permissions';
import { billingNoticeFor } from '@/server/billing/shop-pages';
import { BillingNoticeBanner } from './billing-notice';

const LINKS: readonly { action: ShopAction; path: string; label: string }[] = [
  { action: 'members.view', path: '/membri', label: 'Membri' },
  { action: 'billing.view', path: '/abbonamento', label: 'Abbonamento' },
  { action: 'invoices.view', path: '/fatture', label: 'Fatture' },
  { action: 'settings.view', path: '/impostazioni', label: 'Impostazioni' },
  { action: 'audit.view', path: '/registro', label: 'Registro' },
  { action: 'data.export', path: '/esporta', label: 'Esporta i dati' },
];

export default async function ShopHomePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireShopAccess(slug);
  const links = LINKS.filter((link) => can(ctx.role, link.action));
  const notice = await billingNoticeFor(ctx);
  return (
    <main>
      <BillingNoticeBanner notice={notice} slug={ctx.shop.subdomain} canViewBilling={can(ctx.role, 'billing.view')} />
      <h1>{ctx.shop.name}</h1>
      <p>Il tuo ruolo: {ROLE_LABELS[ctx.role]}</p>
      {links.length > 0 ? (
        <ul>
          {links.map((link) => (
            <li key={link.path}>
              <Link href={`/n/${ctx.shop.subdomain}${link.path}`}>{link.label}</Link>
            </li>
          ))}
        </ul>
      ) : null}
    </main>
  );
}

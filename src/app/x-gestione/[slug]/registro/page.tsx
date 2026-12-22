// La pagina Registro del negozio, /n/<slug>/registro (08 OPS-022, §Registro; 03 ACC-010 e §requireShopAccess; note del
// piano di OPS-T08, decisioni 11 e 12). La vede solo il titolare (audit.view: responsabile e contabile ricevono 403 con
// la riga access_denied); un negozio closed rimanda alla pagina di chiusura; senza sessione il login riporta qui
// (loginNext). In cima il banner di fatturazione; poi le righe del registro del negozio dalla più recente, 50 per
// pagina, con i filtri della query: utente (l'id di un membro, oppure sistema o amministratore), azione, da e a
// (AAAA-MM-GG, giorni di Roma compresi) e pagina. Un valore non valido (una data malformata, una pagina che non è un
// numero da 1) si ignora.
import { requireShopAccess } from '@/server/auth/access';
import { can } from '@/server/auth/permissions';
import { billingNoticeFor } from '@/server/billing/shop-pages';
import { type AuditFilters, auditDay, readShopAudit } from '@/server/db/audit-read';
import { BillingNoticeBanner } from '../billing-notice';
import { ShopAuditView } from './shop-audit-view';

type SearchParams = Record<string, string | string[] | undefined>;

/** Il testo di un parametro scritto una volta, senza spazi ai lati; null se manca, è vuoto o ripetuto. */
function textParam(value: string | string[] | undefined): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '' ? null : text;
}

/** La pagina, da 1: solo cifre e un intero sicuro; altrimenti 1. */
function pageParam(value: string | string[] | undefined): number {
  const text = textParam(value);
  if (text === null || !/^\d+$/.test(text)) return 1;
  const page = Number(text);
  return Number.isSafeInteger(page) && page >= 1 ? page : 1;
}

/** I filtri della query: utente, azione, da e a (solo date valide). */
function filtersOf(query: SearchParams): AuditFilters {
  return {
    user: textParam(query.utente),
    action: textParam(query.azione),
    from: auditDay(textParam(query.da)),
    to: auditDay(textParam(query.a)),
  };
}

export default async function ShopAuditPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { slug } = await params;
  const ctx = await requireShopAccess(slug, { action: 'audit.view', loginNext: '/registro' });
  const query = await searchParams;
  const filters = filtersOf(query);
  const page = pageParam(query.pagina);
  const audit = await readShopAudit(ctx, filters, page);
  const notice = await billingNoticeFor(ctx);
  return (
    <main>
      <BillingNoticeBanner notice={notice} slug={ctx.shop.subdomain} canViewBilling={can(ctx.role, 'billing.view')} />
      <ShopAuditView
        slug={ctx.shop.subdomain}
        rows={audit.rows}
        members={audit.members}
        actions={audit.actions}
        filters={filters}
        page={page}
        hasNext={audit.hasNext}
      />
    </main>
  );
}

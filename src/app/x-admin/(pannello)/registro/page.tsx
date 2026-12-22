// Il registro di piattaforma del pannello, /registro (08 OPS-022, §Registro; 07 §Letture; note del piano di OPS-T08,
// decisione 13): le righe di audit_log con shop_id NULL (righe a livello di utente e del pannello), che il registro del
// negozio non mostra. Prima istruzione requireAdmin(): il layout non è un confine di sicurezza. Poi
// admin_platform_audit dentro withUser dell'amministratore (src/server/db/audit-read.ts), con i filtri della query:
// azione, utente (id o email), da e a (AAAA-MM-GG, giorni di Roma compresi; una data non valida si ignora) e la
// pagina, 50 righe per pagina.
import { requireAdmin } from '@/server/auth/admin-access';
import { auditDay, readPlatformAudit } from '@/server/db/audit-read';
import { pageParam, searchParam, type SearchParams } from '../list-params';
import { PlatformAuditView } from './platform-audit-view';

/** Il testo cercato senza spazi ai lati, oppure null se vuoto. */
function filterText(value: string | string[] | undefined): string | null {
  const text = searchParam(value);
  return text === '' ? null : text;
}

export default async function PlatformAuditPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const admin = await requireAdmin();
  const query = await searchParams;
  const filters = {
    action: filterText(query.azione),
    user: filterText(query.utente),
    from: auditDay(filterText(query.da)),
    to: auditDay(filterText(query.a)),
  };
  const page = pageParam(query.pagina);
  const { rows, hasNext } = await readPlatformAudit(admin.userId, filters, page);
  return <PlatformAuditView rows={rows} filters={filters} page={page} hasNext={hasNext} />;
}

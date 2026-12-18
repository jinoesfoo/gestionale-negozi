// Le fatture archiviate dei negozi cancellati, nel pannello (07 §Letture e scritture, ADM-014; ADM-T03, nota (12) del
// piano e (g), (h) della fase test, 17/12/2026). Prima istruzione requireAdmin(): il layout non è un confine di
// sicurezza. Poi listArchivedInvoices con la ricerca (q) e la pagina (pagina), 50 righe per pagina; sola lettura.
import { requireAdmin } from '@/server/auth/admin-access';
import { listArchivedInvoices } from '@/server/db/admin-panel';
import { pageParam, pageRows, pageWindow, searchParam, type SearchParams } from '../list-params';
import { ArchivedInvoicesView } from './archived-invoices-view';

export default async function ArchivedInvoicesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const admin = await requireAdmin();
  const query = await searchParams;
  const search = searchParam(query.q);
  const page = pageParam(query.pagina);
  const found = await listArchivedInvoices(admin.userId, {
    ...(search === '' ? {} : { search }),
    ...pageWindow(page),
  });
  const { rows, hasNext } = pageRows(found);
  return <ArchivedInvoicesView invoices={rows} search={search} page={page} hasNext={hasNext} />;
}

// L'elenco dei negozi del pannello (07 ADM-004; ADM-T03, nota (12) del piano e (g), (h) della fase test, 17/12/2026).
// Prima istruzione requireAdmin(): il layout non è un confine di sicurezza. Poi listShops con la ricerca (q) e la
// pagina (pagina), 50 negozi per pagina.
import { requireAdmin } from '@/server/auth/admin-access';
import { listShops } from '@/server/db/admin-panel';
import { pageParam, pageRows, pageWindow, searchParam, type SearchParams } from '../list-params';
import { ShopsView } from './shops-view';

export default async function ShopsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const admin = await requireAdmin();
  const query = await searchParams;
  const search = searchParam(query.q);
  const page = pageParam(query.pagina);
  const found = await listShops(admin.userId, { ...(search === '' ? {} : { search }), ...pageWindow(page) });
  const { rows, hasNext } = pageRows(found);
  return <ShopsView shops={rows} search={search} page={page} hasNext={hasNext} />;
}

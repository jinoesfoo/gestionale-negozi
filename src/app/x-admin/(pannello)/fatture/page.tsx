// L'elenco delle fatture elettroniche del pannello (07 ADM-014; ADM-T03, note (10), (12) del piano e (g), (h), (i)
// della fase test, 17/12/2026). Prima istruzione requireAdmin(): il layout non è un confine di sicurezza. Poi
// listSdiInvoices con il filtro per stato (stato, solo uno dei cinque stati) e la pagina (pagina), 50 righe per pagina;
// il parametro esito porta il messaggio dell'ultima azione.
import { adminNotice } from '@/server/admin/notices';
import { requireAdmin } from '@/server/auth/admin-access';
import { listSdiInvoices } from '@/server/db/admin-panel';
import { pageParam, pageRows, pageWindow, type SearchParams, sdiStatusParam, textParam } from '../list-params';
import { reissueAction, retryAction } from './actions';
import { InvoicesView } from './invoices-view';

export default async function InvoicesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const admin = await requireAdmin();
  const query = await searchParams;
  const status = sdiStatusParam(query.stato);
  const page = pageParam(query.pagina);
  const found = await listSdiInvoices(admin.userId, { ...(status === null ? {} : { status }), ...pageWindow(page) });
  const { rows, hasNext } = pageRows(found);
  return (
    <InvoicesView
      invoices={rows}
      status={status}
      page={page}
      hasNext={hasNext}
      notice={adminNotice(textParam(query.esito))}
      actions={{ retry: retryAction, reissue: reissueAction }}
    />
  );
}

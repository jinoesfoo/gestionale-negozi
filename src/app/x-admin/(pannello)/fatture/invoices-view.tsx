// La vista dell'elenco delle fatture elettroniche del pannello (07 ADM-014, 05 BIL-016; ADM-T03, note (10), (12) del
// piano e (g), (h) della fase test, 17/12/2026), senza dati propri: invoices sono le righe di listSdiInvoices già
// tagliate a 50 dalla pagina, dalla più recente; status il filtro corrente (null per tutti gli stati), page la pagina
// corrente (da 1), hasNext se esiste una pagina dopo, notice il messaggio dell'esito dell'ultima azione e actions le
// azioni server di actions.ts. «Ritenta» solo sulle righe error, «Riemetti» solo sulle righe rejected non ancora
// riemesse; i due moduli mandano solo shopId e rowId: il server rilegge la riga e ricontrolla lo stato (00 §4.5).
import Link from 'next/link';
import { sdiErrorLabel } from '@/server/admin/sdi-errors';
import type { listSdiInvoices } from '@/server/db/admin-panel';
import { SDI_STATUSES } from '../list-params';
import {
  formatDocumentDay,
  formatEuro,
  kindLabel,
  NoticeMessage,
  type PanelAction,
  type PanelNotice,
  Pager,
  sdiStatusLabel,
} from '../panel-ui';

type SdiListRow = Awaited<ReturnType<typeof listSdiInvoices>>[number];

export interface InvoicesActions {
  retry: PanelAction;
  reissue: PanelAction;
}

function RowFields({ invoice }: { invoice: SdiListRow }) {
  return (
    <>
      <input type="hidden" name="shopId" value={invoice.shopId} />
      <input type="hidden" name="rowId" value={invoice.id} />
    </>
  );
}

function RowAction({ invoice, actions }: { invoice: SdiListRow; actions: InvoicesActions }) {
  if (invoice.status === 'error') {
    return (
      <form action={actions.retry}>
        <RowFields invoice={invoice} />
        <button type="submit">Ritenta</button>
      </form>
    );
  }
  if (invoice.status === 'rejected') {
    if (invoice.reissued) return <>riemessa</>;
    return (
      <form action={actions.reissue}>
        <RowFields invoice={invoice} />
        <button type="submit">Riemetti</button>
      </form>
    );
  }
  return null;
}

export function InvoicesView({
  invoices,
  status,
  page,
  hasNext,
  notice,
  actions,
}: {
  invoices: readonly SdiListRow[];
  status: SdiListRow['status'] | null;
  page: number;
  hasNext: boolean;
  notice: PanelNotice;
  actions: InvoicesActions;
}) {
  return (
    <main>
      <h1>Fatture</h1>
      <NoticeMessage notice={notice} />
      <form method="get" action="/fatture">
        <label htmlFor="fatture-stato">Stato</label>{' '}
        <select id="fatture-stato" name="stato" defaultValue={status ?? ''}>
          <option value="">Tutti</option>
          {SDI_STATUSES.map((value) => (
            <option key={value} value={value}>
              {sdiStatusLabel(value)}
            </option>
          ))}
        </select>{' '}
        <button type="submit">Filtra</button>
      </form>
      {invoices.length === 0 ? (
        <p>Nessuna fattura</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Negozio</th>
              <th scope="col">Numero</th>
              <th scope="col">Data</th>
              <th scope="col">Tipo</th>
              <th scope="col">Importo</th>
              <th scope="col">Stato</th>
              <th scope="col">Errore</th>
              <th scope="col">Azioni</th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((invoice) => (
              <tr key={invoice.id}>
                <td>
                  <Link href={`/negozi/${invoice.shopId}`}>{invoice.shopName}</Link>
                </td>
                <td>{invoice.documentNumber}</td>
                <td>{formatDocumentDay(invoice.documentDate)}</td>
                <td>{kindLabel(invoice.kind)}</td>
                <td>{formatEuro(invoice.amountCents)}</td>
                <td>{sdiStatusLabel(invoice.status)}</td>
                <td>{sdiErrorLabel(invoice.error) ?? ''}</td>
                <td>
                  <RowAction invoice={invoice} actions={actions} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Pager path="/fatture" keep={{ stato: status ?? '' }} page={page} hasNext={hasNext} />
    </main>
  );
}

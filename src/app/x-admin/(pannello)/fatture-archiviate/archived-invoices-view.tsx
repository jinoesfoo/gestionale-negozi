// La vista delle fatture archiviate dei negozi cancellati (07 §Letture e scritture, ADM-014; 05 §Tabelle
// issued_invoices_archive; ADM-T03, nota (12) del piano e (g), (h) della fase test, 17/12/2026), senza dati propri:
// invoices sono le righe di listArchivedInvoices già tagliate a 50 dalla pagina, search il testo cercato, page la
// pagina corrente (da 1) e hasNext se esiste una pagina dopo. Sola lettura: l'unico modulo è la ricerca (GET).
import type { listArchivedInvoices } from '@/server/db/admin-panel';
import { formatDay, formatDocumentDay, formatEuro, kindLabel, Pager, sdiStatusLabel } from '../panel-ui';

type ArchivedInvoiceRow = Awaited<ReturnType<typeof listArchivedInvoices>>[number];

export function ArchivedInvoicesView({
  invoices,
  search,
  page,
  hasNext,
}: {
  invoices: readonly ArchivedInvoiceRow[];
  search: string;
  page: number;
  hasNext: boolean;
}) {
  return (
    <main>
      <h1>Fatture archiviate</h1>
      <form method="get" action="/fatture-archiviate" role="search">
        <label htmlFor="archivio-q">Cerca una fattura archiviata</label>{' '}
        <input
          id="archivio-q"
          type="search"
          name="q"
          defaultValue={search}
          placeholder="Ragione sociale, P.IVA, codice fiscale, numero del documento o fattura Stripe"
        />{' '}
        <button type="submit">Cerca</button>
      </form>
      {invoices.length === 0 ? (
        <p>Nessuna fattura archiviata</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Numero</th>
              <th scope="col">Data</th>
              <th scope="col">Tipo</th>
              <th scope="col">Ragione sociale</th>
              <th scope="col">P.IVA o codice fiscale</th>
              <th scope="col">Importo</th>
              <th scope="col">Stato</th>
              <th scope="col">Archiviata il</th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((invoice) => (
              <tr key={invoice.id}>
                <td>{invoice.documentNumber}</td>
                <td>{formatDocumentDay(invoice.documentDate)}</td>
                <td>{kindLabel(invoice.kind)}</td>
                <td>{invoice.shopLegalName ?? '—'}</td>
                <td>{invoice.shopVatNumber ?? invoice.shopTaxCode ?? '—'}</td>
                <td>{formatEuro(invoice.amountCents)}</td>
                <td>{sdiStatusLabel(invoice.status)}</td>
                <td>{formatDay(invoice.archivedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Pager path="/fatture-archiviate" keep={{ q: search }} page={page} hasNext={hasNext} />
    </main>
  );
}

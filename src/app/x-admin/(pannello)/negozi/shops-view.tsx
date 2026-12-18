// La vista dell'elenco dei negozi del pannello (07 ADM-004; ADM-T03, nota (12) del piano e (g), (h) della fase test,
// 17/12/2026), senza dati propri: shops sono le righe di listShops già tagliate a 50 dalla pagina, search il testo
// cercato, page la pagina corrente (da 1) e hasNext se esiste una pagina dopo. La ricerca è un modulo GET sulla stessa
// pagina; una riga per negozio, con il nome che porta al dettaglio.
import Link from 'next/link';
import type { listShops } from '@/server/db/admin-panel';
import { formatDay, moduleName, Pager, planName, shopStatusLabel } from '../panel-ui';

type ShopListRow = Awaited<ReturnType<typeof listShops>>[number];

export function ShopsView({
  shops,
  search,
  page,
  hasNext,
}: {
  shops: readonly ShopListRow[];
  search: string;
  page: number;
  hasNext: boolean;
}) {
  return (
    <main>
      <h1>Negozi</h1>
      <form method="get" action="/negozi" role="search">
        <label htmlFor="negozi-q">Cerca un negozio</label>{' '}
        <input id="negozi-q" type="search" name="q" defaultValue={search} placeholder="Nome, sottodominio o P.IVA" />{' '}
        <button type="submit">Cerca</button>
      </form>
      {shops.length === 0 ? (
        <p>Nessun negozio</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Nome</th>
              <th scope="col">Sottodominio</th>
              <th scope="col">P.IVA</th>
              <th scope="col">Stato</th>
              <th scope="col">Piano</th>
              <th scope="col">Moduli attivi</th>
              <th scope="col">Ultimo accesso</th>
              <th scope="col">Creato il</th>
              <th scope="col">Dati fiscali</th>
            </tr>
          </thead>
          <tbody>
            {shops.map((shop) => (
              <tr key={shop.id}>
                <td>
                  <Link href={`/negozi/${shop.id}`}>{shop.name}</Link>
                </td>
                <td>{shop.subdomain}</td>
                <td>{shop.vatNumber ?? '—'}</td>
                <td>
                  {shopStatusLabel(shop.status)}
                  {shop.isTest ? ' (negozio di prova)' : ''}
                </td>
                <td>{planName(shop.planCode)}</td>
                <td>{shop.activeModules.length === 0 ? '—' : shop.activeModules.map(moduleName).join(', ')}</td>
                <td>{formatDay(shop.lastActivityAt)}</td>
                <td>{formatDay(shop.createdAt)}</td>
                <td>{shop.fiscalComplete ? 'completi' : 'incompleti'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Pager path="/negozi" keep={{ q: search }} page={page} hasNext={hasNext} />
    </main>
  );
}

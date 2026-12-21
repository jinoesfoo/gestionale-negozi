// La decisione della pagina segnaposto del sito pubblico (02 §Instradamento, punto 6; NEG-T04, nota (4) del piano; nota
// (14) di NEG-T02): il nome da mostrare solo se una seconda chiamata a resolveHost dà lo stesso negozio deciso dal
// proxy (x-shop-id) e non closed; altrimenti null, e la pagina risponde 404.
import { type HostResolver, resolveHost } from '@/server/db/resolve-host';

/**
 * Il nome del negozio della richiesta, oppure null. Senza x-shop-id o senza Host (un valore vuoto vale come assente)
 * non chiama il risolutore. L'host si passa com'è: resolveHost lo porta da sé in minuscolo e senza porta. Gli errori
 * risalgono.
 */
export async function placeholderShop(
  requestHeaders: Pick<Headers, 'get'>,
  resolve: HostResolver = resolveHost,
): Promise<string | null> {
  const shopId = requestHeaders.get('x-shop-id');
  const host = requestHeaders.get('host');
  if (shopId === null || shopId === '' || host === null || host === '') return null;
  const shop = await resolve(host);
  if (shop === null || shop.shopId !== shopId || shop.status === 'closed') return null;
  return shop.name;
}

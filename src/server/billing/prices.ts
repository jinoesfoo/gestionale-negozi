// Il prezzo corrente di un piano o di un modulo (05 BIL-001: la lookup_key serve solo a scegliere il prezzo corrente
// quando si crea una voce nuova, nel Checkout, nel cambio di piano e nell'acquisto di un modulo; note del piano di
// BIL-T06, «Scelte del piano»; anticipi di BIL-T01, righe 162 e 275). Il filtro `active` di Stripe guarda il prezzo,
// non il prodotto: con il prodotto espanso si scarta un prezzo attivo su un prodotto archiviato, che Checkout
// rifiuterebbe. Le chiavi sono uniche per account, quindi basta la prima pagina; due prezzi con la stessa chiave non si
// scelgono a caso.
import type Stripe from 'stripe';
import { stripeLookupKey } from '@/config/plans';

/** Il listino di Stripe non ha il prezzo corrente atteso: va lanciato stripe:seed (05 BIL-001). */
export class PriceNotConfiguredError extends Error {
  constructor(readonly lookupKey: string) {
    super(`Nel listino di Stripe manca il prezzo corrente ${lookupKey}: eseguire stripe:seed.`);
    this.name = 'PriceNotConfiguredError';
  }
}

/** La sola chiamata di Stripe che serve qui. */
export interface PriceLookupStripe {
  prices: {
    list(params: Stripe.PriceListParams): PromiseLike<{ data: ReadonlyArray<Pick<Stripe.Price, 'id' | 'product'>> }>;
  };
}

/** Vero se il prodotto (espanso) del prezzo è attivo. */
function productActive(product: Stripe.Price['product']): boolean {
  return typeof product === 'object' && product !== null && !('deleted' in product && product.deleted === true)
    ? (product as Stripe.Product).active
    : false;
}

/** L'id del prezzo corrente del piano o del modulo; PriceNotConfiguredError se non ce n'è esattamente uno valido. */
export async function currentPriceId(
  stripe: PriceLookupStripe,
  kind: 'plan' | 'module',
  code: string,
): Promise<string> {
  const lookupKey = stripeLookupKey(kind, code);
  const list = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, expand: ['data.product'] });
  const valid = list.data.filter((price) => productActive(price.product));
  if (list.data.length !== 1 || valid.length !== 1) throw new PriceNotConfiguredError(lookupKey);
  return valid[0]!.id;
}

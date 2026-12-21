// stripe:seed (BIL-001, BIL-003 per la configurazione del portale; 05, note del piano di BIL-T01): crea e riallinea su
// Stripe i prodotti, i prezzi e la configurazione del portale clienti a partire dal listino di src/config/plans.ts,
// senza duplicati, così da poterlo rilanciare quante volte serve. Lavora in serie, nell'ordine prodotti, prezzi,
// portale. Il prodotto di un codice ha l'id `prod_<code>`; il prezzo corrente lo sceglie la lookup_key; dopo un cambio
// di importo il prezzo nuovo prende la chiave e il vecchio si archivia (gli abbonamenti già fatti restano sul vecchio).
// Gli errori di Stripe si riconoscono dal loro `code`, mai dal testo. Il client, le risposte e gli errori di Stripe
// qui non si stampano: chi chiama riceve solo il riepilogo con gli id. Riusabile da BIL-T05 (file di joo dopo l'unione).
import type Stripe from 'stripe';
import { stripeLookupKey, stripeProductId } from '@/config/plans';

/** Il client che serve al seed: solo prodotti, prezzi e configurazioni del portale (un client vero lo soddisfa). */
export interface SeedStripeClient {
  products: Pick<Stripe['products'], 'retrieve' | 'create' | 'update'>;
  prices: Pick<Stripe['prices'], 'list' | 'create' | 'update'>;
  billingPortal: {
    configurations: Pick<Stripe['billingPortal']['configurations'], 'list' | 'create' | 'update'>;
  };
}

/** Una voce del listino come la legge il seed. */
export interface SeedEntry {
  readonly code: string;
  readonly name: string;
  readonly monthlyCents: number;
}

export interface SeedListino {
  readonly plans: readonly SeedEntry[];
  readonly purchasableModules: readonly SeedEntry[];
}

export interface SeedSummary {
  /** Id dei prodotti, nell'ordine del listino (piani, poi moduli). */
  products: { created: string[]; updated: string[]; unchanged: string[] };
  /** Id dei prezzi. */
  prices: { created: string[]; updated: string[]; archived: string[]; unchanged: string[] };
  portal: { id: string; action: 'created' | 'updated' };
}

const CURRENCY = 'eur';
const LOOKUP_KEYS_PER_REQUEST = 10; // il massimo di lookup_keys in una prices.list
const PORTAL_SEED_MARK = 'portal';

/** Le funzioni del portale (05 §Impostazioni, BIL-003): solo metodo di pagamento, fatture e annullamento a fine periodo. */
const PORTAL_FEATURES = {
  payment_method_update: { enabled: true },
  invoice_history: { enabled: true },
  subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none' },
  subscription_update: { enabled: false },
  subscription_pause: { enabled: false },
  customer_update: { enabled: false },
} satisfies Stripe.BillingPortal.ConfigurationCreateParams.Features;

const PORTAL_BODY = {
  features: PORTAL_FEATURES,
  metadata: { seed: PORTAL_SEED_MARK },
  name: 'stripe:seed',
} satisfies Stripe.BillingPortal.ConfigurationCreateParams;

interface Item extends SeedEntry {
  readonly productId: string;
  readonly lookupKey: string;
}

/** Errore del seed: il messaggio contiene solo id, codici e lookup_key. */
export class StripeSeedError extends Error {
  override readonly name = 'StripeSeedError';
}

function stripeErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return undefined;
}

function idOf(value: string | { id: string } | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : value.id;
}

function chunks<T>(values: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < values.length; start += size) result.push(values.slice(start, start + size));
  return result;
}

function itemsOf(listino: SeedListino): Item[] {
  return [
    ...listino.plans.map((entry) => ({
      ...entry,
      productId: stripeProductId(entry.code),
      lookupKey: stripeLookupKey('plan', entry.code),
    })),
    ...listino.purchasableModules.map((entry) => ({
      ...entry,
      productId: stripeProductId(entry.code),
      lookupKey: stripeLookupKey('module', entry.code),
    })),
  ];
}

async function retrieveProduct(stripe: SeedStripeClient, id: string): Promise<Stripe.Product | null> {
  try {
    return await stripe.products.retrieve(id);
  } catch (error) {
    if (stripeErrorCode(error) === 'resource_missing') return null;
    throw error;
  }
}

async function seedProducts(
  stripe: SeedStripeClient,
  items: readonly Item[],
  summary: SeedSummary,
): Promise<Map<string, Stripe.Product>> {
  const products = new Map<string, Stripe.Product>();
  for (const item of items) {
    const existing = await retrieveProduct(stripe, item.productId);
    if (existing === null) {
      const created = await stripe.products.create({
        id: item.productId,
        name: item.name,
        metadata: { code: item.code },
      });
      products.set(item.productId, created);
      summary.products.created.push(item.productId);
    } else if (existing.name !== item.name || !existing.active || existing.metadata.code !== item.code) {
      const updated = await stripe.products.update(item.productId, {
        name: item.name,
        active: true,
        metadata: { code: item.code },
      });
      products.set(item.productId, updated);
      summary.products.updated.push(item.productId);
    } else {
      products.set(item.productId, existing);
      summary.products.unchanged.push(item.productId);
    }
  }
  return products;
}

async function pricesByLookupKey(stripe: SeedStripeClient, items: readonly Item[]): Promise<Map<string, Stripe.Price>> {
  const found = new Map<string, Stripe.Price>();
  for (const group of chunks(
    items.map((item) => item.lookupKey),
    LOOKUP_KEYS_PER_REQUEST,
  )) {
    // Senza `active`, prices.list restituisce solo i prezzi attivi (stripe 23.2.0, Prices.d.ts): una richiesta per gli
    // attivi e una per gli archiviati, perché conta anche un prezzo archiviato con la chiave. Ogni chiave sta su un
    // solo prezzo, attivo o archiviato.
    for (const active of [true, false]) {
      const page = await stripe.prices.list({ lookup_keys: group, active, limit: 100 });
      for (const price of page.data) if (price.lookup_key !== null) found.set(price.lookup_key, price);
    }
  }
  return found;
}

function sameTerms(price: Stripe.Price, item: Item): boolean {
  return (
    price.unit_amount === item.monthlyCents &&
    price.currency === CURRENCY &&
    price.recurring?.interval === 'month' &&
    price.recurring.interval_count === 1
  );
}

async function seedPrices(
  stripe: SeedStripeClient,
  items: readonly Item[],
  products: Map<string, Stripe.Product>,
  summary: SeedSummary,
): Promise<void> {
  const current = await pricesByLookupKey(stripe, items);

  // Prima i controlli, poi le scritture: una chiave su un altro prodotto ferma tutto senza prezzi a metà.
  const misplaced = items.filter((item) => {
    const price = current.get(item.lookupKey);
    return price !== undefined && idOf(price.product) !== item.productId;
  });
  if (misplaced.length > 0) {
    throw new StripeSeedError(
      `lookup_key su un prodotto diverso da quello del listino: ${misplaced
        .map((item) => `${item.lookupKey} (atteso ${item.productId})`)
        .join(', ')}. Controlla i prezzi nel Dashboard di Stripe.`,
    );
  }

  for (const item of items) {
    const price = current.get(item.lookupKey);
    if (price === undefined) {
      const created = await stripe.prices.create(newPriceParams(item));
      summary.prices.created.push(created.id);
    } else if (sameTerms(price, item)) {
      if (!price.active || price.metadata.code !== item.code) {
        await stripe.prices.update(price.id, { active: true, metadata: { code: item.code } });
        summary.prices.updated.push(price.id);
      } else {
        summary.prices.unchanged.push(price.id);
      }
    } else {
      const created = await stripe.prices.create({ ...newPriceParams(item), transfer_lookup_key: true });
      summary.prices.created.push(created.id);
      // Un prezzo che è il default_price del suo prodotto non si archivia: prima si sposta il default sul nuovo.
      if (idOf(products.get(item.productId)?.default_price) === price.id) {
        await stripe.products.update(item.productId, { default_price: created.id });
      }
      if (price.active) {
        await stripe.prices.update(price.id, { active: false });
        summary.prices.archived.push(price.id);
      }
    }
  }
}

function newPriceParams(item: Item): Stripe.PriceCreateParams {
  return {
    product: item.productId,
    currency: CURRENCY,
    unit_amount: item.monthlyCents,
    recurring: { interval: 'month' },
    lookup_key: item.lookupKey,
    metadata: { code: item.code },
  };
}

async function seedPortal(stripe: SeedStripeClient): Promise<SeedSummary['portal']> {
  const mine: string[] = [];
  // Tutte le configurazioni, anche quelle disattivate: quella del seed si riconosce da metadata.seed.
  for await (const configuration of stripe.billingPortal.configurations.list({ limit: 100 })) {
    if (configuration.metadata?.seed === PORTAL_SEED_MARK) mine.push(configuration.id);
  }
  if (mine.length > 1) {
    throw new StripeSeedError(
      `più configurazioni del portale con metadata.seed = ${PORTAL_SEED_MARK}: ${mine.join(', ')}. ` +
        'Nel Dashboard di Stripe disattivale tutte tranne una e togli loro metadata.seed, poi rilancia.',
    );
  }
  const [id] = mine;
  if (id === undefined) {
    const created = await stripe.billingPortal.configurations.create(PORTAL_BODY);
    return { id: created.id, action: 'created' };
  }
  await stripe.billingPortal.configurations.update(id, { ...PORTAL_BODY, active: true });
  return { id, action: 'updated' };
}

/** Crea e riallinea su Stripe prodotti, prezzi e configurazione del portale del listino; restituisce il riepilogo. */
export async function seedStripe(stripe: SeedStripeClient, listino: SeedListino): Promise<SeedSummary> {
  const items = itemsOf(listino);
  const summary: SeedSummary = {
    products: { created: [], updated: [], unchanged: [] },
    prices: { created: [], updated: [], archived: [], unchanged: [] },
    portal: { id: '', action: 'created' },
  };
  const products = await seedProducts(stripe, items, summary);
  await seedPrices(stripe, items, products, summary);
  summary.portal = await seedPortal(stripe);
  return summary;
}

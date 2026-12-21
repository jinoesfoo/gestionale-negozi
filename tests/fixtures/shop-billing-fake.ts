// Client Stripe finto per le route di fatturazione del gestionale (05 §Endpoint; BIL-T06): Checkout, portale, voci
// dell'abbonamento, prezzi correnti. Imita i metodi del client vero di stripe 23.2.0 che le route usano, con le stesse
// firme (parametri, poi opzioni della richiesta), e tiene gli oggetti in memoria. Come Stripe:
// - un id che non c'è risponde con un errore `resource_missing` (riconosciuto dal `code`, mai dal messaggio);
// - `checkout.sessions.expire` su una sessione non `open` risponde con un errore, così una scadenza chiesta su una
//   sessione già scaduta o completata fa fallire la prova;
// - `prices.list({ lookup_keys, active: true })` restituisce solo i prezzi attivi con quelle chiavi, e con
//   `expand: ['data.product']` porta il prodotto intero (con `active`);
// - una chiave di idempotenza già usata in `customers.create` restituisce lo stesso cliente;
// - gli elenchi sono insieme promesse della prima pagina e iteratori asincroni su tutti gli elementi (`for await`),
//   con `autoPagingToArray`, come gli `ApiListPromise` del client vero.
// Ogni chiamata si registra in `calls` con il nome del metodo e gli argomenti, così la prova controlla che cosa è stato
// chiesto a Stripe (e che cosa no). Gli id portano un suffisso casuale per prova: `subscriptions.stripe_customer_id` è
// unico nel database condiviso dai file di test.
// Da ADM-T03 (07 ADM-012; nota (5) del piano: la chiusura dal pannello riusa cancelSubscription di
// src/server/billing/sync.ts e il client dell'app riceve subscriptions.retrieve e subscriptions.cancel):
// - `subscriptions.cancel(id)` porta l'abbonamento a `canceled` e lo restituisce; su un id che non c'è risponde
//   `resource_missing`; su un abbonamento già in uno stato finale (`canceled`, `incomplete_expired`) risponde con un
//   errore (`resource_already_canceled`), come un abbonamento annullato da un altro processo, e la rilettura con
//   `subscriptions.retrieve` lo trova nello stato finale; con `cancelError` impostato risponde con quell'errore (per
//   esempio un errore di rete) senza cambiare l'abbonamento, finché il test non lo toglie;
// - `checkout.sessions.retrieve` risponde con `sessionRetrieveError`, se impostato (un errore diverso da
//   `resource_missing`).
import { randomBytes } from 'node:crypto';
import type Stripe from 'stripe';
import { purchasableModules, plans, stripeLookupKey, stripeProductId } from '../../src/config/plans';
import { resourceMissing, stripeError } from './stripe-fake';

export interface FakeCall {
  method: string;
  args: unknown[];
}

export interface FakePrice {
  id: string;
  product: string;
  lookup_key: string | null;
  active: boolean;
  metadata: Record<string, string>;
}

export interface FakeItem {
  id: string;
  price: FakePrice;
  quantity: number;
}

export interface FakeSubscription {
  id: string;
  customer: string;
  status: Stripe.Subscription.Status;
  created: number;
  items: FakeItem[];
}

export interface FakeSession {
  id: string;
  status: 'open' | 'expired' | 'complete';
  url: string;
  customer: string | null;
  params: Record<string, unknown>;
}

/** Un elenco come quelli del client vero: promessa della prima pagina e iteratore asincrono su tutti gli elementi. */
function listOf<T>(
  items: readonly T[],
): Promise<{ object: 'list'; data: T[]; has_more: false }> &
  AsyncIterable<T> & { autoPagingToArray(options: { limit: number }): Promise<T[]> } {
  const page = Promise.resolve({ object: 'list' as const, data: [...items], has_more: false as const });
  return Object.assign(page, {
    async *[Symbol.asyncIterator]() {
      for (const item of items) yield item;
    },
    autoPagingToArray: async (options: { limit: number }) => items.slice(0, options.limit),
  });
}

const now = () => Math.floor(Date.now() / 1000);

/** Gli stati finali di un abbonamento: subscriptions.cancel li rifiuta come «già annullato». */
const FINAL_STATUSES: ReadonlySet<string> = new Set(['canceled', 'incomplete_expired']);

export class FakeShopBillingStripe {
  readonly calls: FakeCall[] = [];
  readonly run = randomBytes(4).toString('hex');
  readonly customers = new Map<string, { id: string; metadata: Record<string, string>; update?: unknown }>();
  readonly subscriptionsById = new Map<string, FakeSubscription>();
  readonly sessionsById = new Map<string, FakeSession>();
  readonly prices: FakePrice[] = [];
  /** I prodotti archiviati (`active: false`): un prezzo attivo su di essi non vale come prezzo corrente. */
  readonly archivedProducts = new Set<string>();
  /** L'errore con cui risponde billingPortal.sessions.create, se impostato (configurazione rifiutata). */
  portalError: Error | null = null;
  /** L'errore con cui risponde subscriptions.cancel, se impostato (ADM-T03): l'abbonamento resta com'è. */
  cancelError: Error | null = null;
  /** L'errore con cui risponde checkout.sessions.retrieve, se impostato (ADM-T03). */
  sessionRetrieveError: Error | null = null;
  private readonly idempotency = new Map<string, string>();
  private counter = 0;

  constructor() {
    for (const plan of plans) this.addPrice('plan', plan.code);
    for (const entry of purchasableModules) this.addPrice('module', entry.code);
  }

  /** Un id nuovo con il prefisso dato e il suffisso della prova. */
  newId(prefix: string): string {
    this.counter += 1;
    return `${prefix}_fake${this.run}${this.counter}`;
  }

  /** Il prezzo corrente (con la lookup_key) di un piano o di un modulo del listino. */
  addPrice(kind: 'plan' | 'module', code: string): FakePrice {
    const price: FakePrice = {
      id: `price_${kind}_${code}_${this.run}`,
      product: stripeProductId(code),
      lookup_key: stripeLookupKey(kind, code),
      active: true,
      metadata: { code },
    };
    this.prices.push(price);
    return price;
  }

  /** Il prezzo corrente con la lookup_key del piano o del modulo. */
  currentPrice(kind: 'plan' | 'module', code: string): FakePrice {
    const key = stripeLookupKey(kind, code);
    const price = this.prices.find((entry) => entry.lookup_key === key && entry.active);
    if (price === undefined) throw new Error(`Prezzo finto ${key} mancante.`);
    return price;
  }

  /** Un prezzo «vecchio» del prodotto, senza lookup_key (trasferita a un prezzo nuovo, BIL-001). */
  oldPrice(code: string): FakePrice {
    const price: FakePrice = {
      id: `price_old_${code}_${this.run}`,
      product: stripeProductId(code),
      lookup_key: null,
      active: false,
      metadata: { code },
    };
    this.prices.push(price);
    return price;
  }

  /** Toglie il prezzo corrente di un piano o di un modulo (listino non configurato). */
  removeCurrentPrice(kind: 'plan' | 'module', code: string): void {
    const key = stripeLookupKey(kind, code);
    for (const price of this.prices) if (price.lookup_key === key) price.active = false;
  }

  /** Un cliente esistente su Stripe (per esempio di un Checkout precedente). */
  addCustomer(shopId: string): string {
    const id = this.newId('cus');
    this.customers.set(id, { id, metadata: { shop_id: shopId } });
    return id;
  }

  /**
   * Un abbonamento del cliente con la voce del piano (sul prezzo dato, o sul corrente) e le voci dei moduli dati;
   * restituisce l'abbonamento.
   */
  addSubscription(
    customer: string,
    options: {
      status?: Stripe.Subscription.Status;
      plan?: string;
      planPrice?: FakePrice;
      modules?: readonly string[];
      created?: number;
    } = {},
  ): FakeSubscription {
    const planPrice = options.planPrice ?? this.currentPrice('plan', options.plan ?? 'bottega');
    const items: FakeItem[] = [{ id: this.newId('si'), price: planPrice, quantity: 1 }];
    for (const code of options.modules ?? []) {
      items.push({ id: this.newId('si'), price: this.currentPrice('module', code), quantity: 1 });
    }
    const subscription: FakeSubscription = {
      id: this.newId('sub'),
      customer,
      status: options.status ?? 'active',
      created: options.created ?? now(),
      items,
    };
    this.subscriptionsById.set(subscription.id, subscription);
    return subscription;
  }

  /** Una sessione di Checkout salvata in precedenza, con lo stato dato. */
  addSession(customer: string, status: FakeSession['status']): FakeSession {
    const id = this.newId('cs');
    const session: FakeSession = { id, status, url: `https://checkout.stripe.com/c/pay/${id}`, customer, params: {} };
    this.sessionsById.set(id, session);
    return session;
  }

  /** Le chiamate a un metodo, nell'ordine. */
  callsOf(method: string): unknown[][] {
    return this.calls.filter((call) => call.method === method).map((call) => call.args);
  }

  private record(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
  }

  private subscriptionOf(id: string): FakeSubscription {
    const subscription = this.subscriptionsById.get(id);
    if (subscription === undefined) throw resourceMissing(id);
    return subscription;
  }

  private itemOf(id: string): { subscription: FakeSubscription; item: FakeItem } {
    for (const subscription of this.subscriptionsById.values()) {
      const item = subscription.items.find((entry) => entry.id === id);
      if (item !== undefined) return { subscription, item };
    }
    throw resourceMissing(id);
  }

  private priceById(id: string): FakePrice {
    const price = this.prices.find((entry) => entry.id === id);
    if (price === undefined) throw resourceMissing(id);
    if (!price.active) throw stripeError('price_inactive');
    return price;
  }

  /** L'abbonamento come lo restituisce Stripe (voci in `items.data`). */
  private view(subscription: FakeSubscription) {
    return {
      id: subscription.id,
      object: 'subscription',
      customer: subscription.customer,
      status: subscription.status,
      created: subscription.created,
      items: {
        object: 'list',
        has_more: false,
        data: subscription.items.map((item) => ({
          id: item.id,
          object: 'subscription_item',
          quantity: item.quantity,
          subscription: subscription.id,
          price: { ...item.price, object: 'price' },
        })),
      },
    };
  }

  readonly customersApi = {
    create: async (params: Stripe.CustomerCreateParams, options?: Stripe.RequestOptions) => {
      this.record('customers.create', params, options);
      const key = options?.idempotencyKey;
      const known = key === undefined ? undefined : this.idempotency.get(key);
      if (known !== undefined) return { id: known, object: 'customer', ...this.customers.get(known) };
      const id = this.newId('cus');
      this.customers.set(id, { id, metadata: { ...(params.metadata as Record<string, string>) } });
      if (key !== undefined) this.idempotency.set(key, id);
      return { id, object: 'customer', metadata: params.metadata };
    },
    update: async (id: string, params: Stripe.CustomerUpdateParams) => {
      this.record('customers.update', id, params);
      const customer = this.customers.get(id);
      if (customer === undefined) throw resourceMissing(id);
      customer.update = params;
      return { id, object: 'customer', ...params };
    },
  };

  readonly subscriptionsApi = {
    list: (params: Stripe.SubscriptionListParams) => {
      this.record('subscriptions.list', params);
      const found = [...this.subscriptionsById.values()]
        .filter((subscription) => subscription.customer === params.customer)
        .sort((a, b) => b.created - a.created)
        .map((subscription) => this.view(subscription));
      return listOf(found);
    },
    retrieve: async (id: string, params?: Stripe.SubscriptionRetrieveParams) => {
      this.record('subscriptions.retrieve', id, params);
      return this.view(this.subscriptionOf(id));
    },
    cancel: async (id: string, params?: Stripe.SubscriptionCancelParams) => {
      this.record('subscriptions.cancel', id, params);
      if (this.cancelError !== null) throw this.cancelError;
      const subscription = this.subscriptionOf(id);
      if (FINAL_STATUSES.has(subscription.status)) throw stripeError('resource_already_canceled');
      subscription.status = 'canceled';
      return this.view(subscription);
    },
  };

  readonly subscriptionItemsApi = {
    create: async (params: Stripe.SubscriptionItemCreateParams) => {
      this.record('subscriptionItems.create', params);
      const subscription = this.subscriptionOf(params.subscription);
      const item: FakeItem = {
        id: this.newId('si'),
        price: this.priceById(params.price ?? ''),
        quantity: params.quantity ?? 1,
      };
      subscription.items.push(item);
      return { id: item.id, object: 'subscription_item', price: item.price, subscription: subscription.id };
    },
    update: async (id: string, params: Stripe.SubscriptionItemUpdateParams) => {
      this.record('subscriptionItems.update', id, params);
      const { subscription, item } = this.itemOf(id);
      if (params.price !== undefined) item.price = this.priceById(params.price);
      return { id: item.id, object: 'subscription_item', price: item.price, subscription: subscription.id };
    },
    del: async (id: string, params?: Stripe.SubscriptionItemDeleteParams) => {
      this.record('subscriptionItems.del', id, params);
      const { subscription } = this.itemOf(id);
      subscription.items = subscription.items.filter((entry) => entry.id !== id);
      return { id, object: 'subscription_item', deleted: true };
    },
    list: (params: Stripe.SubscriptionItemListParams) => {
      this.record('subscriptionItems.list', params);
      return listOf(this.view(this.subscriptionOf(params.subscription)).items.data);
    },
  };

  readonly checkoutApi = {
    sessions: {
      create: async (params: Stripe.Checkout.SessionCreateParams) => {
        this.record('checkout.sessions.create', params);
        for (const line of params.line_items ?? []) this.priceById(line.price ?? '');
        const id = this.newId('cs');
        const session: FakeSession = {
          id,
          status: 'open',
          url: `https://checkout.stripe.com/c/pay/${id}`,
          customer: typeof params.customer === 'string' ? params.customer : null,
          params: params as Record<string, unknown>,
        };
        this.sessionsById.set(id, session);
        return { id, object: 'checkout.session', status: session.status, url: session.url, customer: session.customer };
      },
      retrieve: async (id: string) => {
        this.record('checkout.sessions.retrieve', id);
        if (this.sessionRetrieveError !== null) throw this.sessionRetrieveError;
        const session = this.sessionsById.get(id);
        if (session === undefined) throw resourceMissing(id);
        return { id, object: 'checkout.session', status: session.status, url: session.url, customer: session.customer };
      },
      expire: async (id: string) => {
        this.record('checkout.sessions.expire', id);
        const session = this.sessionsById.get(id);
        if (session === undefined) throw resourceMissing(id);
        if (session.status !== 'open') throw stripeError('checkout_session_not_open');
        session.status = 'expired';
        return { id, object: 'checkout.session', status: session.status, url: null, customer: session.customer };
      },
    },
  };

  readonly billingPortalApi = {
    sessions: {
      create: async (params: Stripe.BillingPortal.SessionCreateParams) => {
        this.record('billingPortal.sessions.create', params);
        if (this.portalError !== null) throw this.portalError;
        const id = this.newId('bps');
        return { id, object: 'billing_portal.session', url: `https://billing.stripe.com/p/session/${id}` };
      },
    },
  };

  readonly pricesApi = {
    list: (params: Stripe.PriceListParams) => {
      this.record('prices.list', params);
      const keys = new Set(params.lookup_keys ?? []);
      const expandProduct = (params.expand ?? []).includes('data.product');
      const found = this.prices
        .filter(
          (price) =>
            keys.has(price.lookup_key ?? '') && (params.active === undefined || price.active === params.active),
        )
        .map((price) => ({
          ...price,
          object: 'price',
          product: expandProduct
            ? { id: price.product, object: 'product', active: !this.archivedProducts.has(price.product) }
            : price.product,
        }));
      return listOf(found);
    },
  };

  /** Il client con i nomi delle risorse del client vero (customers, subscriptions, …). */
  client() {
    return {
      customers: this.customersApi,
      subscriptions: this.subscriptionsApi,
      subscriptionItems: this.subscriptionItemsApi,
      checkout: this.checkoutApi,
      billingPortal: this.billingPortalApi,
      prices: this.pricesApi,
    };
  }
}

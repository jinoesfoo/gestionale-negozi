// Il client Stripe delle route di fatturazione del gestionale (05 §Endpoint; BIL-T06). Lo crea createStripeClient con
// la versione API fissata (BIL-T01), dalla chiave STRIPE_SECRET_KEY dell'app, una volta per processo e per chiave. Con
// la chiave assente o ancora segnaposto lancia BillingNotConfiguredError, che le route traducono in 503
// BILLING_NOT_CONFIGURED. ShopBillingStripe è il tipo stretto dei soli metodi che le route usano: il client vero lo
// soddisfa, e i test lo sostituiscono con uno Stripe finto. Il client non si passa mai al logger né a Sentry: tiene la
// chiave in una proprietà (stripe 23.2.0, anticipi di BIL-T01).
import type Stripe from 'stripe';
import { isPlaceholder } from '@/config/env';
import type { PriceLookupStripe } from './prices';
import { createStripeClient } from './stripe-client';

/** La chiave Stripe dell'app manca o è ancora un segnaposto. */
export class BillingNotConfiguredError extends Error {
  constructor() {
    super('STRIPE_SECRET_KEY manca o è un segnaposto: i pagamenti non sono configurati.');
    this.name = 'BillingNotConfiguredError';
  }
}

/**
 * I metodi di Stripe che usano Checkout, portale, cambio di piano e moduli; da ADM-T03 anche la chiusura di un negozio
 * dal pannello, che annulla l'abbonamento con cancelSubscription di sync.ts (rilettura e annullamento, nota (5) del
 * piano).
 */
export interface ShopBillingStripe {
  customers: {
    create(params: Stripe.CustomerCreateParams, options: Stripe.RequestOptions): PromiseLike<{ id: string }>;
    update(id: string, params: Stripe.CustomerUpdateParams): PromiseLike<unknown>;
  };
  subscriptions: {
    list(params: Stripe.SubscriptionListParams): AsyncIterable<Stripe.Subscription>;
    retrieve(id: string): PromiseLike<{ status: Stripe.Subscription.Status }>;
    cancel(id: string): PromiseLike<unknown>;
  };
  subscriptionItems: {
    create(params: Stripe.SubscriptionItemCreateParams): PromiseLike<unknown>;
    update(id: string, params: Stripe.SubscriptionItemUpdateParams): PromiseLike<unknown>;
    del(id: string, params: Stripe.SubscriptionItemDeleteParams): PromiseLike<unknown>;
    list(params: Stripe.SubscriptionItemListParams): AsyncIterable<Stripe.SubscriptionItem>;
  };
  checkout: {
    sessions: {
      create(params: Stripe.Checkout.SessionCreateParams): PromiseLike<{ id: string; url: string | null }>;
      retrieve(id: string): PromiseLike<{ status: Stripe.Checkout.Session.Status | null }>;
      expire(id: string): PromiseLike<unknown>;
    };
  };
  billingPortal: {
    sessions: {
      create(params: Stripe.BillingPortal.SessionCreateParams): PromiseLike<{ url: string }>;
    };
  };
  prices: PriceLookupStripe['prices'];
}

let cached: { key: string; client: ShopBillingStripe } | undefined;

/** Il client Stripe dell'app; BillingNotConfiguredError se la chiave manca o è un segnaposto. */
export function appStripe(): ShopBillingStripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (key === undefined || key === '' || isPlaceholder(key)) throw new BillingNotConfiguredError();
  if (cached?.key !== key) cached = { key, client: createStripeClient(key) };
  return cached.client;
}

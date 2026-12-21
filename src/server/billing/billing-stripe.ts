// Il tipo stretto del client Stripe della sincronizzazione (05 §Lavoro `billing.sync` e §Lavori periodici; nota
// «Codice» del piano di BIL-T05): solo i metodi che usano billing.sync e billing.events.retry, come il tipo del client
// di seedStripe. Il client vero (createStripeClient, src/server/billing/stripe-client.ts) lo soddisfa; i test usano un
// client finto (tests/fixtures/stripe-fake.ts). Le liste si scorrono con for await, che segue tutte le pagine.
import type Stripe from 'stripe';

/** I filtri di invoicePayments.list che servono (esito [VERIFICA] 1 del piano di BIL-T05). */
export interface InvoicePaymentListFilter {
  payment?: { type: 'payment_intent'; payment_intent?: string };
  invoice?: string;
  status?: 'open' | 'paid' | 'canceled';
  expand?: string[];
  limit?: number;
}

export interface BillingStripe {
  events: { retrieve(id: string): Promise<Stripe.Event> };
  invoices: {
    retrieve(id: string, params?: { expand?: string[] }): Promise<Stripe.Invoice>;
    /** Le righe della fattura oltre la prima pagina di `lines` (BIL-T11). */
    listLineItems(id: string, params?: { limit?: number }): AsyncIterable<Stripe.InvoiceLineItem>;
  };
  invoicePayments: { list(params: InvoicePaymentListFilter): AsyncIterable<Stripe.InvoicePayment> };
  charges: { retrieve(id: string): Promise<Stripe.Charge> };
  refunds: {
    retrieve(id: string): Promise<Stripe.Refund>;
    /** I rimborsi di una charge, tutte le pagine con for await (BIL-T11, decisione 11). */
    list(params: { charge: string; limit?: number }): AsyncIterable<Stripe.Refund>;
  };
  customers: { retrieve(id: string): Promise<Stripe.Customer | Stripe.DeletedCustomer> };
  subscriptions: {
    list(params: { customer: string; status: 'all'; limit?: number }): AsyncIterable<Stripe.Subscription>;
    retrieve(id: string): Promise<Stripe.Subscription>;
    cancel(id: string): Promise<Stripe.Subscription>;
  };
  /** Le voci di un abbonamento oltre la prima pagina di `items` (correzione 9 della revisione di BIL-T05). */
  subscriptionItems: {
    list(params: { subscription: string; limit?: number }): AsyncIterable<Stripe.SubscriptionItem>;
  };
}

/** Vero se l'errore è un `resource_missing` di Stripe, riconosciuto dal codice e mai dal messaggio. */
export function isResourceMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'resource_missing';
}

/** L'id di un campo di Stripe che può essere un id, un oggetto espanso o nullo. */
export function idOf(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value !== null && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') {
    return (value as { id: string }).id;
  }
  return null;
}

/** Una data di Stripe (secondi dall'epoca) come Date; null se manca. */
export function fromStripeTime(seconds: number | null | undefined): Date | null {
  return typeof seconds === 'number' ? new Date(seconds * 1000) : null;
}

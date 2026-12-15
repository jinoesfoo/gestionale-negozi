// Client Stripe finto per i test della sincronizzazione (05 §Lavoro `billing.sync`, BIL-018; nota «Codice» e «Test»
// del piano di BIL-T05). Implementa solo i metodi del tipo stretto BillingStripe di src/server/billing/billing-stripe.ts
// e tiene gli oggetti in memoria, per id. Come Stripe:
// - un id che non c'è risponde con un errore `resource_missing` (riconosciuto dal `code`, mai dal messaggio);
// - le espansioni hanno al massimo quattro livelli (esito [VERIFICA] 3 del piano: dall'abbonamento
//   `latest_invoice.payments.data.payment.payment_intent` sarebbero cinque, e Stripe li rifiuta): un percorso più lungo
//   fa fallire la chiamata, così un percorso che Stripe rifiuterebbe non passa i test;
// - `invoices.retrieve` restituisce `payments` solo se espanso (è un campo «includable»), e con
//   `payments.data.payment.payment_intent` porta il PaymentIntent intero; `invoicePayments.list` filtra per
//   `payment.payment_intent`, `invoice` e `status`, e con `data.invoice` porta la fattura intera.
// Ogni chiamata si registra in `calls` («events.retrieve:evt_…»), così un test controlla che una rilettura non sia
// avvenuta (eventi in attesa più vecchi di 30 giorni) o che un annullamento sia stato chiesto.
// Le voci di un abbonamento stanno nella lista `items` dell'abbonamento; con `firstPage` la lista ne porta solo le prime
// e ha `has_more: true`, come Stripe con molte voci, e `subscriptionItems.list({ subscription })` le restituisce tutte
// (correzione 9 della revisione di BIL-T05).
// Da BIL-T11 (05 BIL-016; note del piano, decisioni 10 e 11): una fattura ha numero, totale, righe (con `firstLines`
// la lista `lines` ne porta solo le prime e ha `has_more: true`, e `invoices.listLineItems` le restituisce tutte) e
// sconti (`total_discount_amounts`); un rimborso ha importo, stato e data, e `refunds.list({ charge })` restituisce i
// rimborsi della charge dal più recente, come Stripe; una charge ha `amount_refunded`.
import type Stripe from 'stripe';
import type { BillingStripe } from '@/server/billing/billing-stripe';

/** L'errore di Stripe per un oggetto che non esiste (o un evento più vecchio di 30 giorni). */
export function resourceMissing(id: string): Error & { code: string; type: string } {
  return Object.assign(new Error(`No such object: '${id}'`), {
    code: 'resource_missing',
    type: 'StripeInvalidRequestError',
  });
}

/** Un errore generico di Stripe, con il codice dato. */
export function stripeError(code: string): Error & { code: string; type: string } {
  return Object.assign(new Error(`Errore finto di Stripe (${code})`), { code, type: 'StripeInvalidRequestError' });
}

const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

/** Rifiuta un'espansione con più di quattro livelli, come Stripe. */
function checkExpand(expand: readonly string[] | undefined): void {
  for (const path of expand ?? []) {
    if (path.split('.').length > 4) {
      throw stripeError('expand_too_deep');
    }
  }
}

export interface FakeInvoicePayment {
  id: string;
  invoice: string;
  paymentIntent: string | null;
  status: 'open' | 'paid' | 'canceled';
  isDefault?: boolean;
}

export interface FakePaymentIntent {
  id: string;
  status: string;
}

export class FakeStripe implements BillingStripe {
  readonly calls: string[] = [];
  readonly eventsById = new Map<string, Stripe.Event>();
  readonly invoicesById = new Map<string, Stripe.Invoice>();
  readonly invoicePaymentRows: FakeInvoicePayment[] = [];
  readonly paymentIntentsById = new Map<string, FakePaymentIntent>();
  readonly chargesById = new Map<string, Stripe.Charge>();
  readonly refundsById = new Map<string, Stripe.Refund>();
  readonly customersById = new Map<string, Stripe.Customer | Stripe.DeletedCustomer>();
  readonly subscriptionsById = new Map<string, Stripe.Subscription>();
  /** Tutte le voci di ogni abbonamento, anche quelle oltre la prima pagina di `items`. */
  readonly subscriptionItemsBySubscription = new Map<string, Stripe.SubscriptionItem[]>();
  /** Tutte le righe di ogni fattura, anche quelle oltre la prima pagina di `lines` (BIL-T11). */
  readonly invoiceLinesByInvoice = new Map<string, Stripe.InvoiceLineItem[]>();
  /** Un errore da lanciare alla prossima `subscriptions.cancel` (poi si azzera). */
  cancelError: Error | null = null;
  /** Un errore da lanciare a ogni chiamata il cui nome comincia con questo prefisso (per esempio «subscriptions.list»). */
  failing: { prefix: string; error: Error } | null = null;

  private log(call: string): void {
    this.calls.push(call);
    if (this.failing !== null && call.startsWith(this.failing.prefix)) throw this.failing.error;
  }

  /** Le chiamate registrate che cominciano con il prefisso. */
  callsTo(prefix: string): string[] {
    return this.calls.filter((call) => call.startsWith(prefix));
  }

  private paymentIntentObject(id: string | null): Stripe.PaymentIntent | string | null {
    if (id === null) return null;
    const intent = this.paymentIntentsById.get(id);
    return intent === undefined
      ? id
      : ({ id, object: 'payment_intent', status: intent.status } as Stripe.PaymentIntent);
  }

  private invoicePaymentObject(row: FakeInvoicePayment, expand: readonly string[]): Stripe.InvoicePayment {
    const expandIntent = expand.some((path) => path.endsWith('payment.payment_intent'));
    const expandInvoice = expand.includes('data.invoice');
    return {
      id: row.id,
      object: 'invoice_payment',
      invoice: expandInvoice ? this.invoiceObject(row.invoice, []) : row.invoice,
      is_default: row.isDefault ?? true,
      status: row.status,
      payment: {
        type: 'payment_intent',
        payment_intent: expandIntent ? this.paymentIntentObject(row.paymentIntent) : row.paymentIntent,
      },
    } as unknown as Stripe.InvoicePayment;
  }

  private invoiceObject(id: string, expand: readonly string[]): Stripe.Invoice {
    const invoice = this.invoicesById.get(id);
    if (invoice === undefined) throw resourceMissing(id);
    const copy = { ...invoice } as Stripe.Invoice & { payments?: unknown };
    delete copy.payments;
    if (expand.some((path) => path.startsWith('payments'))) {
      const nested = expand
        .filter((path) => path.startsWith('payments.'))
        .map((path) => path.slice('payments.'.length));
      copy.payments = {
        object: 'list',
        has_more: false,
        url: '/v1/invoice_payments',
        data: this.invoicePaymentRows
          .filter((row) => row.invoice === id)
          .map((row) => this.invoicePaymentObject(row, nested)),
      };
    }
    return copy;
  }

  events = {
    retrieve: async (id: string): Promise<Stripe.Event> => {
      this.log(`events.retrieve:${id}`);
      const event = this.eventsById.get(id);
      if (event === undefined) throw resourceMissing(id);
      return event;
    },
  };

  invoices = {
    retrieve: async (id: string, params?: { expand?: string[] }): Promise<Stripe.Invoice> => {
      this.log(`invoices.retrieve:${id}`);
      checkExpand(params?.expand);
      return this.invoiceObject(id, params?.expand ?? []);
    },
    /** Tutte le righe della fattura, anche oltre la prima pagina di `lines` (BIL-T11). */
    listLineItems: (id: string, params?: { limit?: number }): AsyncIterable<Stripe.InvoiceLineItem> => {
      void params;
      this.log(`invoices.listLineItems:${id}`);
      const lines = this.invoiceLinesByInvoice.get(id);
      if (lines === undefined) throw resourceMissing(id);
      return (async function* () {
        yield* lines;
      })();
    },
  };

  invoicePayments = {
    list: (params: {
      payment?: { type: 'payment_intent'; payment_intent?: string };
      invoice?: string;
      status?: 'open' | 'paid' | 'canceled';
      expand?: string[];
      limit?: number;
    }): AsyncIterable<Stripe.InvoicePayment> => {
      const key = params.payment?.payment_intent ?? params.invoice ?? '';
      this.log(`invoicePayments.list:${key}${params.status === undefined ? '' : `:${params.status}`}`);
      checkExpand(params.expand);
      const rows = this.invoicePaymentRows.filter(
        (row) =>
          (params.payment?.payment_intent === undefined || row.paymentIntent === params.payment.payment_intent) &&
          (params.invoice === undefined || row.invoice === params.invoice) &&
          (params.status === undefined || row.status === params.status),
      );
      const objects = rows.map((row) => this.invoicePaymentObject(row, params.expand ?? []));
      return (async function* () {
        yield* objects;
      })();
    },
  };

  charges = {
    retrieve: async (id: string): Promise<Stripe.Charge> => {
      this.log(`charges.retrieve:${id}`);
      const charge = this.chargesById.get(id);
      if (charge === undefined) throw resourceMissing(id);
      return charge;
    },
  };

  refunds = {
    retrieve: async (id: string): Promise<Stripe.Refund> => {
      this.log(`refunds.retrieve:${id}`);
      const refund = this.refundsById.get(id);
      if (refund === undefined) throw resourceMissing(id);
      return refund;
    },
    /** I rimborsi della charge, dal più recente, come Stripe; tutte le pagine (BIL-T11). */
    list: (params: { charge: string; limit?: number }): AsyncIterable<Stripe.Refund> => {
      this.log(`refunds.list:${params.charge}`);
      const found = [...this.refundsById.values()].filter((refund) => refund.charge === params.charge);
      found.sort((a, b) => b.created - a.created);
      return (async function* () {
        yield* found;
      })();
    },
  };

  customers = {
    retrieve: async (id: string): Promise<Stripe.Customer | Stripe.DeletedCustomer> => {
      this.log(`customers.retrieve:${id}`);
      const customer = this.customersById.get(id);
      if (customer === undefined) throw resourceMissing(id);
      return customer;
    },
  };

  subscriptions = {
    list: (params: { customer: string; status: 'all'; limit?: number }): AsyncIterable<Stripe.Subscription> => {
      this.log(`subscriptions.list:${params.customer}`);
      const found = [...this.subscriptionsById.values()].filter((sub) => sub.customer === params.customer);
      // Come Stripe: dal più recente.
      found.sort((a, b) => b.created - a.created);
      return (async function* () {
        yield* found;
      })();
    },
    retrieve: async (id: string): Promise<Stripe.Subscription> => {
      this.log(`subscriptions.retrieve:${id}`);
      const sub = this.subscriptionsById.get(id);
      if (sub === undefined) throw resourceMissing(id);
      return sub;
    },
    cancel: async (id: string): Promise<Stripe.Subscription> => {
      this.log(`subscriptions.cancel:${id}`);
      if (this.cancelError !== null) {
        const error = this.cancelError;
        this.cancelError = null;
        throw error;
      }
      const sub = this.subscriptionsById.get(id);
      if (sub === undefined) throw resourceMissing(id);
      const canceled = { ...sub, status: 'canceled', ended_at: seconds(new Date()) } as Stripe.Subscription;
      this.subscriptionsById.set(id, canceled);
      return canceled;
    },
  };

  subscriptionItems = {
    list: (params: { subscription: string; limit?: number }): AsyncIterable<Stripe.SubscriptionItem> => {
      this.log(`subscriptionItems.list:${params.subscription}`);
      const items = this.subscriptionItemsBySubscription.get(params.subscription);
      if (items === undefined) throw resourceMissing(params.subscription);
      return (async function* () {
        yield* items;
      })();
    },
  };

  // --- Costruzione degli oggetti -------------------------------------------------------------------------------

  /** Un evento, con l'istantanea dell'oggetto e, per gli eventi *.updated, gli attributi di prima. */
  addEvent(options: {
    id: string;
    type: string;
    created: Date;
    object: Record<string, unknown>;
    previousAttributes?: Record<string, unknown>;
  }): Stripe.Event {
    const event = {
      id: options.id,
      object: 'event',
      type: options.type,
      created: seconds(options.created),
      api_version: '2026-11-18.endive',
      livemode: false,
      data: {
        object: options.object,
        ...(options.previousAttributes === undefined ? {} : { previous_attributes: options.previousAttributes }),
      },
    } as unknown as Stripe.Event;
    this.eventsById.set(options.id, event);
    return event;
  }

  /** Il cliente, con `metadata.shop_id` (o senza). */
  addCustomer(id: string, shopId: string | null): void {
    this.customersById.set(id, {
      id,
      object: 'customer',
      metadata: shopId === null ? {} : { shop_id: shopId },
    } as unknown as Stripe.Customer);
  }

  /**
   * Una fattura di abbonamento (o no, con `subscription: null`), con il suo pagamento predefinito: PaymentIntent e
   * stato del pagamento, se dati.
   */
  addInvoice(options: {
    id: string;
    customer: string;
    status?: 'draft' | 'open' | 'paid' | 'void' | 'uncollectible';
    amountPaid?: number;
    paidAt?: Date | null;
    subscription?: string | null;
    paymentIntent?: { id: string; status: string; paymentStatus: 'open' | 'paid' | 'canceled' } | null;
    /** BIL-T11: il numero della fattura Stripe; senza, nullo. */
    number?: string | null;
    /** BIL-T11: il totale; senza, uguale ad amountPaid. */
    total?: number;
    /** BIL-T11: le righe; senza, una riga «Abbonamento» con il totale. */
    lines?: readonly { description: string | null; amount: number }[];
    /** BIL-T11: quante righe porta la lista `lines` della fattura (le altre solo `invoices.listLineItems`). */
    firstLines?: number;
    /** BIL-T11: la somma degli sconti (`total_discount_amounts`), in centesimi. */
    discount?: number;
  }): Stripe.Invoice {
    const subscription = options.subscription === undefined ? 'sub_qualsiasi' : options.subscription;
    const total = options.total ?? options.amountPaid ?? 0;
    const lines = (options.lines ?? [{ description: 'Abbonamento', amount: total }]).map(
      (line, index) =>
        ({
          id: `il_${options.id}_${index + 1}`,
          object: 'line_item',
          invoice: options.id,
          description: line.description,
          amount: line.amount,
          currency: 'eur',
        }) as unknown as Stripe.InvoiceLineItem,
    );
    this.invoiceLinesByInvoice.set(options.id, lines);
    const firstLines = options.firstLines ?? lines.length;
    const invoice = {
      id: options.id,
      object: 'invoice',
      customer: options.customer,
      status: options.status ?? 'paid',
      number: options.number ?? null,
      currency: 'eur',
      total,
      lines: {
        object: 'list',
        has_more: firstLines < lines.length,
        url: `/v1/invoices/${options.id}/lines`,
        data: lines.slice(0, firstLines),
      },
      total_discount_amounts:
        options.discount === undefined || options.discount === 0
          ? []
          : [{ amount: options.discount, discount: 'di_finto' }],
      amount_paid: options.amountPaid ?? 0,
      status_transitions: {
        paid_at: options.paidAt === undefined || options.paidAt === null ? null : seconds(options.paidAt),
      },
      parent:
        subscription === null
          ? { type: 'quote_details', quote_details: { quote: 'qt_finto' }, subscription_details: null }
          : { type: 'subscription_details', subscription_details: { subscription }, quote_details: null },
    } as unknown as Stripe.Invoice;
    this.invoicesById.set(options.id, invoice);
    const intent = options.paymentIntent;
    if (intent !== undefined && intent !== null) {
      this.paymentIntentsById.set(intent.id, { id: intent.id, status: intent.status });
      this.invoicePaymentRows.push({
        id: `inpay_${options.id}_${intent.id}`,
        invoice: options.id,
        paymentIntent: intent.id,
        status: intent.paymentStatus,
      });
    }
    return invoice;
  }

  /** Una charge del cliente, con il suo PaymentIntent. */
  addCharge(options: {
    id: string;
    customer: string | null;
    paymentIntent: string | null;
    /** BIL-T11: il totale rimborsato della charge; senza, 0. */
    amountRefunded?: number;
  }): Stripe.Charge {
    const charge = {
      id: options.id,
      object: 'charge',
      customer: options.customer,
      payment_intent: options.paymentIntent,
      amount_refunded: options.amountRefunded ?? 0,
    } as unknown as Stripe.Charge;
    this.chargesById.set(options.id, charge);
    return charge;
  }

  /**
   * Un rimborso, con la sua charge e (come dalla versione dahlia) il cliente, che può essere nullo. Da BIL-T11 con
   * importo, stato (`succeeded` se non detto) e data di creazione (`created`, adesso se non detta).
   */
  addRefund(options: {
    id: string;
    charge: string;
    customer: string | null;
    paymentIntent?: string | null;
    amount?: number;
    status?: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled';
    created?: Date;
  }): Stripe.Refund {
    const refund = {
      id: options.id,
      object: 'refund',
      charge: options.charge,
      customer: options.customer,
      payment_intent: options.paymentIntent ?? null,
      amount: options.amount ?? 0,
      currency: 'eur',
      created: seconds(options.created ?? new Date()),
      status: options.status ?? 'succeeded',
    } as unknown as Stripe.Refund;
    this.refundsById.set(options.id, refund);
    return refund;
  }

  /** Cambia lo stato di un rimborso già creato (per esempio da pending a succeeded, BIL-T11). */
  setRefundStatus(id: string, status: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled'): void {
    const refund = this.refundsById.get(id);
    if (refund === undefined) throw resourceMissing(id);
    this.refundsById.set(id, { ...refund, status } as Stripe.Refund);
  }

  /**
   * Un abbonamento del cliente. Le voci portano il prodotto (`prod_<code>`), `metadata.code` del prezzo e la fine del
   * periodo (sulle voci, esito [VERIFICA] 2); `lookupKey` può essere nulla (prezzo vecchio, BIL-001).
   */
  addSubscription(options: {
    id: string;
    customer: string;
    status: string;
    created: Date;
    items: readonly {
      id: string;
      product: string;
      metadataCode?: string | null;
      lookupKey?: string | null;
      periodEnd?: Date;
    }[];
    latestInvoice?: string | null;
    endedAt?: Date | null;
    canceledAt?: Date | null;
    cancelAtPeriodEnd?: boolean;
    cancelAt?: Date | null;
    /** Quante voci porta la lista `items` dell'abbonamento (le altre solo `subscriptionItems.list`); senza, tutte. */
    firstPage?: number;
  }): Stripe.Subscription {
    const periodEnd = new Date(options.created.getTime() + 30 * 24 * 60 * 60 * 1000);
    const items = options.items.map(
      (item) =>
        ({
          id: item.id,
          object: 'subscription_item',
          subscription: options.id,
          current_period_end: seconds(item.periodEnd ?? periodEnd),
          price: {
            id: `price_${item.id}`,
            object: 'price',
            product: item.product,
            lookup_key: item.lookupKey ?? null,
            metadata: item.metadataCode === null || item.metadataCode === undefined ? {} : { code: item.metadataCode },
          },
        }) as unknown as Stripe.SubscriptionItem,
    );
    const firstPage = options.firstPage ?? items.length;
    this.subscriptionItemsBySubscription.set(options.id, items);
    const sub = {
      id: options.id,
      object: 'subscription',
      customer: options.customer,
      status: options.status,
      created: seconds(options.created),
      ended_at: options.endedAt === undefined || options.endedAt === null ? null : seconds(options.endedAt),
      canceled_at: options.canceledAt === undefined || options.canceledAt === null ? null : seconds(options.canceledAt),
      cancel_at_period_end: options.cancelAtPeriodEnd ?? false,
      cancel_at: options.cancelAt === undefined || options.cancelAt === null ? null : seconds(options.cancelAt),
      latest_invoice: options.latestInvoice ?? null,
      items: {
        object: 'list',
        has_more: firstPage < items.length,
        url: `/v1/subscription_items?subscription=${options.id}`,
        data: items.slice(0, firstPage),
      },
    } as unknown as Stripe.Subscription;
    this.subscriptionsById.set(options.id, sub);
    return sub;
  }

  /** Una Dispute (senza `customer`, come in Stripe), da usare come oggetto di un evento charge.dispute.*. */
  static dispute(options: {
    id: string;
    charge: string;
    status: string;
    created: Date;
    paymentIntent?: string | null;
  }): Record<string, unknown> {
    return {
      id: options.id,
      object: 'dispute',
      charge: options.charge,
      payment_intent: options.paymentIntent ?? null,
      status: options.status,
      created: seconds(options.created),
    };
  }
}

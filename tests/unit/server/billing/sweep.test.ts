import { afterEach, describe, expect, it, vi } from 'vitest';
import { type BillingSweepRow, runBillingSweep } from '@/server/billing/sweep';
import { FakeStripe, resourceMissing, stripeError } from '../../../fixtures/stripe-fake';

// Il controllo orario `billing.sweep` (05 §Lavori periodici, BIL-011 e BIL-012; note del piano di BIL-T07, decisione 1
// e «Scelte del piano»; correzioni 4 e 5 della terza revisione). runBillingSweep(deps) non legge né scrive lo stato:
// per ogni riga di shops_in_billing_sweep() (qui data dal test con deps.rows) accoda billing.sync
// { customerId, force: true } con singletonKey = cliente e retryLimit 0 (enqueueBillingSync, come ogni invio di
// billing.sync). Per una riga suspended da più di suspendedDaysBeforeClose giorni (deps.suspendedDaysBeforeClose, qui
// 60) e con un abbonamento, prima rilegge l'abbonamento da Stripe e lo annulla solo se è ancora in uno stato di mancato
// pagamento (past_due, unpaid, paused); una rilettura con resource_missing o un abbonamento già finale (canceled,
// incomplete_expired) non hanno niente da annullare e contano come annullamento riuscito, come «già annullato» e
// resource_missing nell'annullamento; negli altri stati (active, trialing, incomplete: un pagamento arrivato e non
// ancora sincronizzato) non annulla e scrive una riga nel log (console.warn) senza id. Poi accoda. Una riga senza
// cliente Stripe non accoda nulla, e il lavoro scrive nel log quante sono, senza id (una sola riga, nessuna se non ce
// ne sono). Restituisce i conteggi { enqueued, canceled, skipped }. Un errore di Stripe nella rilettura o
// nell'annullamento di un negozio non ferma gli altri: il lavoro accoda comunque le altre righe e alla fine termina con
// errore, così il giro successivo riprova.

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-11T10:00:00.000Z');
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

interface Sent {
  name: string;
  data: unknown;
  options: unknown;
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** Le righe scritte con console.warn durante la prova (senza stamparle). */
function warnings() {
  const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  return () => spy.mock.calls.map((args) => args.map(String).join(' '));
}

function setup(rows: BillingSweepRow[]) {
  const stripe = new FakeStripe();
  const sent: Sent[] = [];
  const boss = {
    send: async (name: string, data: object, options: object) => {
      sent.push({ name, data, options });
      return 'job';
    },
  };
  const deps = {
    stripe,
    boss,
    now: () => NOW,
    rows: async () => rows,
    suspendedDaysBeforeClose: async () => 60,
  };
  return { stripe, sent, deps };
}

function subscription(stripe: FakeStripe, id: string, customer: string, status = 'past_due'): void {
  stripe.addSubscription({
    id,
    customer,
    status,
    created: ago(90),
    items: [{ id: `si_${id}`, product: 'prod_bottega' }],
  });
}

const syncOf = (customerId: string) => ({
  name: 'billing.sync',
  data: { customerId, force: true },
  options: { singletonKey: customerId, retryLimit: 0 },
});

describe('runBillingSweep (BIL-011, BIL-012)', () => {
  it('BIL-011: per ogni negozio payment_failed o suspended accoda billing.sync forzato, che ricalcola lo stato con l’ora attuale', async () => {
    const { stripe, sent, deps } = setup([
      { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1', suspendedAt: null },
      { shopId: 's2', stripeCustomerId: 'cus_2', stripeSubscriptionId: 'sub_2', suspendedAt: ago(10) },
    ]);
    expect(await runBillingSweep(deps)).toEqual({ enqueued: 2, canceled: 0, skipped: 0 });
    expect(sent).toEqual([syncOf('cus_1'), syncOf('cus_2')]);
    expect(stripe.callsTo('subscriptions.cancel')).toEqual([]);
  });

  it('BIL-012: un negozio sospeso da più di suspendedDaysBeforeClose giorni ha l’abbonamento annullato su Stripe prima della sincronizzazione', async () => {
    const { stripe, sent, deps } = setup([
      { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1', suspendedAt: ago(61) },
    ]);
    subscription(stripe, 'sub_1', 'cus_1');
    expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 1, skipped: 0 });
    expect(stripe.callsTo('subscriptions.cancel')).toEqual(['subscriptions.cancel:sub_1']);
    expect(sent).toEqual([syncOf('cus_1')]);
  });

  it.each(['past_due', 'unpaid', 'paused'])(
    'BIL-012: prima di annullare rilegge l’abbonamento, e con lo stato %s, ancora di mancato pagamento, lo annulla (correzione 4 della terza revisione)',
    async (status) => {
      const warn = warnings();
      const { stripe, sent, deps } = setup([
        { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1', suspendedAt: ago(61) },
      ]);
      subscription(stripe, 'sub_1', 'cus_1', status);
      expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 1, skipped: 0 });
      expect(stripe.callsTo('subscriptions.')).toEqual(['subscriptions.retrieve:sub_1', 'subscriptions.cancel:sub_1']);
      expect(sent).toEqual([syncOf('cus_1')]);
      expect(warn()).toEqual([]);
    },
  );

  it.each(['active', 'trialing', 'incomplete'])(
    'BIL-012: un abbonamento tornato %s su Stripe (pagamento non ancora sincronizzato) non si annulla: solo la sincronizzazione e una riga nel log senza id (correzione 4 della terza revisione)',
    async (status) => {
      const warn = warnings();
      const { stripe, sent, deps } = setup([
        {
          shopId: 'negozio-pagato',
          stripeCustomerId: 'cus_pagato',
          stripeSubscriptionId: 'sub_pagato',
          suspendedAt: ago(61),
        },
      ]);
      subscription(stripe, 'sub_pagato', 'cus_pagato', status);
      expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 0, skipped: 0 });
      expect(stripe.callsTo('subscriptions.cancel')).toEqual([]);
      expect(sent).toEqual([syncOf('cus_pagato')]);
      const lines = warn();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^billing\.sweep:/);
      for (const id of ['negozio-pagato', 'cus_pagato', 'sub_pagato']) expect(lines[0]).not.toContain(id);
    },
  );

  it('BIL-012: un negozio sospeso da meno del limite non viene annullato', async () => {
    const { stripe, deps } = setup([
      { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1', suspendedAt: ago(59) },
    ]);
    subscription(stripe, 'sub_1', 'cus_1');
    expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 0, skipped: 0 });
    expect(stripe.callsTo('subscriptions.')).toEqual([]);
  });

  it('BIL-012: oltre il limite ma senza abbonamento non c’è nulla da annullare: solo la sincronizzazione', async () => {
    const { stripe, sent, deps } = setup([
      { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: null, suspendedAt: ago(90) },
    ]);
    expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 0, skipped: 0 });
    expect(stripe.callsTo('subscriptions.cancel')).toEqual([]);
    expect(sent).toEqual([syncOf('cus_1')]);
  });

  it('BIL-012: un abbonamento che la rilettura non trova (resource_missing) non ha niente da annullare e conta come annullamento riuscito (correzione 4 della terza revisione)', async () => {
    const { stripe, sent, deps } = setup([
      { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_sparito', suspendedAt: ago(61) },
    ]);
    expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 1, skipped: 0 });
    expect(stripe.callsTo('subscriptions.cancel')).toEqual([]);
    expect(sent).toEqual([syncOf('cus_1')]);
  });

  it('BIL-012: resource_missing nell’annullamento, dopo una rilettura ancora past_due, conta come annullamento riuscito', async () => {
    const { stripe, sent, deps } = setup([
      { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_sparito', suspendedAt: ago(61) },
    ]);
    subscription(stripe, 'sub_sparito', 'cus_1');
    stripe.cancelError = resourceMissing('sub_sparito');
    expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 1, skipped: 0 });
    expect(stripe.callsTo('subscriptions.cancel')).toEqual(['subscriptions.cancel:sub_sparito']);
    expect(sent).toEqual([syncOf('cus_1')]);
  });

  it.each(['canceled', 'incomplete_expired'])(
    'BIL-012: una rilettura che trova l’abbonamento già %s, stato finale, non lo annulla, conta come annullamento riuscito e non scrive nel log (correzione 4 della terza revisione)',
    async (status) => {
      const warn = warnings();
      const { stripe, sent, deps } = setup([
        { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1', suspendedAt: ago(61) },
      ]);
      subscription(stripe, 'sub_1', 'cus_1', status);
      expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 1, skipped: 0 });
      expect(stripe.callsTo('subscriptions.cancel')).toEqual([]);
      expect(sent).toEqual([syncOf('cus_1')]);
      expect(warn()).toEqual([]);
    },
  );

  it('BIL-012: un abbonamento già annullato non si annulla di nuovo e conta come annullamento riuscito', async () => {
    const { stripe, sent, deps } = setup([
      { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1', suspendedAt: ago(61) },
    ]);
    subscription(stripe, 'sub_1', 'cus_1');
    await stripe.subscriptions.cancel('sub_1');
    stripe.cancelError = stripeError('subscription_canceled');
    expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 1, skipped: 0 });
    // Solo l'annullamento fatto qui sopra dal test: la rilettura trova canceled e il controllo non richiama cancel.
    expect(stripe.callsTo('subscriptions.cancel')).toEqual(['subscriptions.cancel:sub_1']);
    expect(sent).toEqual([syncOf('cus_1')]);
  });

  it('BIL-011: una riga senza cliente Stripe non accoda nulla', async () => {
    const { sent, deps } = setup([
      { shopId: 's1', stripeCustomerId: null, stripeSubscriptionId: null, suspendedAt: ago(5) },
      { shopId: 's2', stripeCustomerId: 'cus_2', stripeSubscriptionId: null, suspendedAt: null },
    ]);
    expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 0, skipped: 1 });
    expect(sent).toEqual([syncOf('cus_2')]);
  });

  it('BIL-011 BIL-012: le righe senza cliente Stripe finiscono nel log con il solo numero, in una riga, senza id (correzione 5 della terza revisione)', async () => {
    const warn = warnings();
    const { deps } = setup([
      { shopId: 'negozio-senza-cliente-a', stripeCustomerId: null, stripeSubscriptionId: null, suspendedAt: ago(5) },
      { shopId: 'negozio-senza-cliente-b', stripeCustomerId: null, stripeSubscriptionId: null, suspendedAt: null },
      { shopId: 'negozio-con-cliente', stripeCustomerId: 'cus_2', stripeSubscriptionId: null, suspendedAt: null },
    ]);
    expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 0, skipped: 2 });
    const lines = warn();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^billing\.sweep:/);
    expect(lines[0]).toMatch(/\b2\b/);
    expect(lines[0]).toMatch(/senza cliente/);
    for (const id of ['negozio-senza-cliente-a', 'negozio-senza-cliente-b', 'negozio-con-cliente', 'cus_2']) {
      expect(lines[0]).not.toContain(id);
    }
  });

  it('BIL-011: senza righe senza cliente il lavoro non scrive nulla nel log', async () => {
    const warn = warnings();
    const { deps } = setup([
      { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1', suspendedAt: null },
    ]);
    await runBillingSweep(deps);
    expect(warn()).toEqual([]);
  });

  it('BIL-012: un errore di Stripe nell’annullamento di un negozio non ferma gli altri, e il lavoro termina con errore', async () => {
    const { stripe, sent, deps } = setup([
      { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1', suspendedAt: ago(61) },
      { shopId: 's2', stripeCustomerId: 'cus_2', stripeSubscriptionId: 'sub_2', suspendedAt: null },
    ]);
    subscription(stripe, 'sub_1', 'cus_1');
    stripe.cancelError = stripeError('api_connection_error');
    await expect(runBillingSweep(deps)).rejects.toThrow();
    expect(sent).toEqual([syncOf('cus_2')]);
  });

  it('BIL-012: un errore di Stripe nella rilettura vale come annullamento non riuscito: niente sincronizzazione per quel negozio, gli altri proseguono e il lavoro termina con errore (correzione 4 della terza revisione)', async () => {
    const { stripe, sent, deps } = setup([
      { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1', suspendedAt: ago(61) },
      { shopId: 's2', stripeCustomerId: 'cus_2', stripeSubscriptionId: 'sub_2', suspendedAt: null },
    ]);
    subscription(stripe, 'sub_1', 'cus_1');
    stripe.failing = { prefix: 'subscriptions.retrieve', error: stripeError('api_connection_error') };
    await expect(runBillingSweep(deps)).rejects.toThrow();
    expect(stripe.callsTo('subscriptions.cancel')).toEqual([]);
    expect(sent).toEqual([syncOf('cus_2')]);
  });
});

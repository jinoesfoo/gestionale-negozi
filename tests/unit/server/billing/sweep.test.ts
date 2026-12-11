import { describe, expect, it } from 'vitest';
import { type BillingSweepRow, runBillingSweep } from '@/server/billing/sweep';
import { FakeStripe, resourceMissing, stripeError } from '../../../fixtures/stripe-fake';

// Il controllo orario `billing.sweep` (05 §Lavori periodici, BIL-011 e BIL-012; note del piano di BIL-T07, decisione 1
// e «Scelte del piano»). runBillingSweep(deps) non legge né scrive lo stato: per ogni riga di shops_in_billing_sweep()
// (qui data dal test con deps.rows) accoda billing.sync { customerId, force: true } con singletonKey = cliente e
// retryLimit 0 (enqueueBillingSync, come ogni invio di billing.sync); per una riga suspended da più di
// suspendedDaysBeforeClose giorni (deps.suspendedDaysBeforeClose, qui 60) e con un abbonamento, prima annulla
// l'abbonamento su Stripe («già annullato» e resource_missing contano come riuscita) e poi accoda; una riga senza
// cliente Stripe non accoda nulla. Restituisce i conteggi { enqueued, canceled, skipped }. Un errore di Stripe
// nell'annullamento di un negozio non ferma gli altri: il lavoro accoda comunque le altre righe e alla fine termina con
// errore, così il giro successivo riprova. Il modulo src/server/billing/sweep.ts nasce in fase codice: finché manca, il
// file fallisce al caricamento.

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-11T10:00:00.000Z');
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

interface Sent {
  name: string;
  data: unknown;
  options: unknown;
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

function subscription(stripe: FakeStripe, id: string, customer: string): void {
  stripe.addSubscription({
    id,
    customer,
    status: 'past_due',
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

  it('BIL-012: un negozio sospeso da meno del limite non viene annullato', async () => {
    const { stripe, deps } = setup([
      { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1', suspendedAt: ago(59) },
    ]);
    subscription(stripe, 'sub_1', 'cus_1');
    expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 0, skipped: 0 });
    expect(stripe.callsTo('subscriptions.cancel')).toEqual([]);
  });

  it('BIL-012: oltre il limite ma senza abbonamento non c’è nulla da annullare: solo la sincronizzazione', async () => {
    const { stripe, sent, deps } = setup([
      { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: null, suspendedAt: ago(90) },
    ]);
    expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 0, skipped: 0 });
    expect(stripe.callsTo('subscriptions.cancel')).toEqual([]);
    expect(sent).toEqual([syncOf('cus_1')]);
  });

  it('BIL-012: resource_missing nell’annullamento conta come annullamento riuscito', async () => {
    const { stripe, sent, deps } = setup([
      { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_sparito', suspendedAt: ago(61) },
    ]);
    stripe.cancelError = resourceMissing('sub_sparito');
    expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 1, skipped: 0 });
    expect(sent).toEqual([syncOf('cus_1')]);
  });

  it('BIL-012: un abbonamento già annullato conta come annullamento riuscito', async () => {
    const { stripe, sent, deps } = setup([
      { shopId: 's1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1', suspendedAt: ago(61) },
    ]);
    subscription(stripe, 'sub_1', 'cus_1');
    await stripe.subscriptions.cancel('sub_1');
    stripe.cancelError = stripeError('subscription_canceled');
    expect(await runBillingSweep(deps)).toEqual({ enqueued: 1, canceled: 1, skipped: 0 });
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
});

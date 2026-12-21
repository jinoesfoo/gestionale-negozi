import { describe, expect, it } from 'vitest';
import { readEventFacts, type PendingEvent } from '@/server/billing/event-facts';
import { FakeStripe } from '../../../fixtures/stripe-fake';

// La rilettura di un evento da Stripe, passo 0 di `billing.sync` (05 §Lavoro `billing.sync`; BIL-007, BIL-018; note
// del piano di BIL-T05: esiti [VERIFICA] 1, 3, 4 e 5, decisioni 1, 2, 3, 4 e 6). readEventFacts(stripe, evento) rilegge
// l'evento con events.retrieve (o, per un evento in attesa con i campi salvati, gli oggetti per id) e ne ricava i dati:
// mai da ciò che ha scritto il webhook. Le contestazioni si leggono dall'istantanea dell'evento (data.object.status e
// data.previous_attributes.status), non dalla Dispute di oggi; la loro charge si rilegge per avere il cliente. Il client
// Stripe è quello finto di tests/fixtures/stripe-fake.ts.

const CUSTOMER = 'cus_facts';
const T0 = new Date('2026-12-01T09:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

/** Un evento da rileggere come lo restituisce stripe_events_pending: senza campi salvati. */
function pending(id: string, type: string, saved: Partial<PendingEvent> = {}): PendingEvent {
  return {
    id,
    type,
    attempts: 0,
    error: null,
    invoiceId: null,
    chargeId: null,
    refundId: null,
    createdAtStripe: null,
    paidAt: null,
    failedAt: null,
    disputeId: null,
    amountCents: null,
    ...saved,
  };
}

/** Legge i dati di un evento riletto; fallisce il test se l'evento risulta mancante. */
async function factsOf(stripe: FakeStripe, event: PendingEvent) {
  const reading = await readEventFacts(stripe, event);
  if (reading.kind !== 'read') throw new Error(`evento ${event.id} non riletto: ${reading.kind}`);
  return reading.facts;
}

/** Una charge contestata del cliente, collegata a una fattura di abbonamento pagata. */
function disputedCharge(stripe: FakeStripe, tag: string) {
  stripe.addCharge({ id: `ch_${tag}`, customer: CUSTOMER, paymentIntent: `pi_${tag}` });
  stripe.addInvoice({
    id: `in_${tag}`,
    customer: CUSTOMER,
    amountPaid: 4900,
    paidAt: T0,
    paymentIntent: { id: `pi_${tag}`, status: 'succeeded', paymentStatus: 'paid' },
  });
  return { charge: `ch_${tag}`, paymentIntent: `pi_${tag}`, invoice: `in_${tag}` };
}

describe('rilettura delle fatture e dei pagamenti (BIL-007)', () => {
  it('BIL-007: invoice.paid rilegge la fattura: paid_at dalla data di pagamento della fattura (status_transitions.paid_at), importo, fattura e cliente', async () => {
    const stripe = new FakeStripe();
    stripe.addInvoice({ id: 'in_paid', customer: CUSTOMER, amountPaid: 4900, paidAt: at(5) });
    stripe.addEvent({
      id: 'evt_paid',
      type: 'invoice.paid',
      created: at(6),
      object: { id: 'in_paid', object: 'invoice', customer: CUSTOMER },
    });
    const facts = await factsOf(stripe, pending('evt_paid', 'invoice.paid'));
    expect(facts).toMatchObject({
      createdAtStripe: at(6),
      customerId: CUSTOMER,
      invoiceId: 'in_paid',
      paidAt: at(5),
      failedAt: null,
      amountCents: 4900,
      error: null,
    });
    expect(stripe.callsTo('invoices.retrieve:in_paid')).toHaveLength(1);
  });

  it('BIL-007: invoice.paid senza data di pagamento sulla fattura usa il created dell’evento', async () => {
    const stripe = new FakeStripe();
    stripe.addInvoice({ id: 'in_nodate', customer: CUSTOMER, amountPaid: 100, paidAt: null });
    stripe.addEvent({
      id: 'evt_nodate',
      type: 'invoice.paid',
      created: at(7),
      object: { id: 'in_nodate', customer: CUSTOMER },
    });
    expect((await factsOf(stripe, pending('evt_nodate', 'invoice.paid'))).paidAt).toEqual(at(7));
  });

  it('BIL-007: invoice.payment_failed dà failed_at = created dell’evento e la fattura', async () => {
    const stripe = new FakeStripe();
    stripe.addInvoice({ id: 'in_failed', customer: CUSTOMER, status: 'open', amountPaid: 0 });
    stripe.addEvent({
      id: 'evt_failed',
      type: 'invoice.payment_failed',
      created: at(3),
      object: { id: 'in_failed', customer: CUSTOMER },
    });
    const facts = await factsOf(stripe, pending('evt_failed', 'invoice.payment_failed'));
    expect(facts).toMatchObject({ invoiceId: 'in_failed', failedAt: at(3), paidAt: null });
  });

  it('BIL-007: payment_intent.payment_failed di una fattura di abbonamento dà failed_at = created dell’evento e la fattura, trovata con invoicePayments.list senza il filtro paid (esito [VERIFICA] 1)', async () => {
    const stripe = new FakeStripe();
    stripe.addInvoice({
      id: 'in_sepa',
      customer: CUSTOMER,
      status: 'open',
      paymentIntent: { id: 'pi_sepa', status: 'requires_payment_method', paymentStatus: 'open' },
    });
    stripe.addEvent({
      id: 'evt_pi_failed',
      type: 'payment_intent.payment_failed',
      created: at(9),
      object: { id: 'pi_sepa', object: 'payment_intent', customer: CUSTOMER },
    });
    const facts = await factsOf(stripe, pending('evt_pi_failed', 'payment_intent.payment_failed'));
    expect(facts).toMatchObject({ customerId: CUSTOMER, invoiceId: 'in_sepa', failedAt: at(9) });
    expect(stripe.callsTo('invoicePayments.list:pi_sepa')).toEqual(['invoicePayments.list:pi_sepa']);
  });

  it('BIL-007: payment_intent.payment_failed di un PaymentIntent senza fattura di abbonamento non dà failed_at', async () => {
    const stripe = new FakeStripe();
    stripe.addInvoice({
      id: 'in_quote',
      customer: CUSTOMER,
      subscription: null,
      paymentIntent: { id: 'pi_quote', status: 'requires_payment_method', paymentStatus: 'open' },
    });
    stripe.addEvent({
      id: 'evt_pi_other',
      type: 'payment_intent.payment_failed',
      created: at(9),
      object: { id: 'pi_quote', customer: CUSTOMER },
    });
    const facts = await factsOf(stripe, pending('evt_pi_other', 'payment_intent.payment_failed'));
    expect(facts).toMatchObject({ invoiceId: null, failedAt: null, error: null });
  });

  it('BIL-007: un PaymentIntent collegato a più fatture di abbonamento dà l’errore multiple_invoices, senza scegliere a caso (decisione 4)', async () => {
    const stripe = new FakeStripe();
    for (const id of ['in_a', 'in_b']) {
      stripe.addInvoice({
        id,
        customer: CUSTOMER,
        status: 'open',
        paymentIntent: { id: 'pi_two', status: 'requires_payment_method', paymentStatus: 'open' },
      });
    }
    stripe.addEvent({
      id: 'evt_pi_two',
      type: 'payment_intent.payment_failed',
      created: at(9),
      object: { id: 'pi_two', customer: CUSTOMER },
    });
    const facts = await factsOf(stripe, pending('evt_pi_two', 'payment_intent.payment_failed'));
    expect(facts).toMatchObject({ error: 'multiple_invoices', invoiceId: null, failedAt: null });
  });

  it('BIL-007: payment_intent.processing, checkout.session.completed e customer.subscription.updated non danno date: servono solo al ricalcolo', async () => {
    const stripe = new FakeStripe();
    stripe.addEvent({
      id: 'evt_proc',
      type: 'payment_intent.processing',
      created: at(1),
      object: { id: 'pi_proc', customer: CUSTOMER },
    });
    stripe.addEvent({
      id: 'evt_cs',
      type: 'checkout.session.completed',
      created: at(2),
      object: { id: 'cs_1', customer: CUSTOMER },
    });
    stripe.addEvent({
      id: 'evt_sub',
      type: 'customer.subscription.updated',
      created: at(3),
      object: { id: 'sub_1', customer: CUSTOMER },
    });
    for (const [id, type] of [
      ['evt_proc', 'payment_intent.processing'],
      ['evt_cs', 'checkout.session.completed'],
      ['evt_sub', 'customer.subscription.updated'],
    ] as const) {
      const facts = await factsOf(stripe, pending(id, type));
      expect(facts, type).toMatchObject({
        customerId: CUSTOMER,
        paidAt: null,
        failedAt: null,
        error: null,
        dispute: null,
      });
    }
  });

  it('BIL-006: un tipo fuori dall’elenco di §Endpoint si chiude con l’errore unsupported_type (decisione 6)', async () => {
    const stripe = new FakeStripe();
    stripe.addEvent({
      id: 'evt_other',
      type: 'customer.created',
      created: at(1),
      object: { id: CUSTOMER, object: 'customer' },
    });
    const facts = await factsOf(stripe, pending('evt_other', 'customer.created'));
    expect(facts.error).toBe('unsupported_type');
  });

  it('BIL-006: un evento che Stripe non ha più (resource_missing, più vecchio di 30 giorni) risulta mancante', async () => {
    const stripe = new FakeStripe();
    const reading = await readEventFacts(stripe, pending('evt_gone', 'invoice.paid'));
    expect(reading).toEqual({ kind: 'missing' });
  });

  it('BIL-006: un evento in attesa con i campi salvati (created_at_stripe e invoice_id) si rielabora rileggendo la fattura per id, senza events.retrieve', async () => {
    const stripe = new FakeStripe();
    stripe.addInvoice({ id: 'in_saved', customer: CUSTOMER, amountPaid: 7900, paidAt: at(4) });
    const facts = await factsOf(
      stripe,
      pending('evt_saved', 'invoice.paid', {
        error: 'multiple_subscriptions',
        createdAtStripe: at(5),
        invoiceId: 'in_saved',
      }),
    );
    expect(stripe.callsTo('events.retrieve')).toEqual([]);
    expect(facts).toMatchObject({
      createdAtStripe: at(5),
      customerId: CUSTOMER,
      invoiceId: 'in_saved',
      paidAt: at(4),
      amountCents: 7900,
    });
  });

  it('BIL-006 BIL-018: un evento in attesa di un altro tipo, con i campi salvati, tiene i campi salvati senza events.retrieve', async () => {
    const stripe = new FakeStripe();
    const facts = await factsOf(
      stripe,
      pending('evt_saved_pi', 'payment_intent.payment_failed', {
        error: 'multiple_subscriptions',
        createdAtStripe: at(2),
        invoiceId: 'in_x',
        failedAt: at(2),
      }),
    );
    expect(stripe.callsTo('events.retrieve')).toEqual([]);
    expect(facts).toMatchObject({ createdAtStripe: at(2), invoiceId: 'in_x', failedAt: at(2) });
  });
});

describe('rilettura delle contestazioni (BIL-018)', () => {
  it('BIL-018: charge.dispute.created con uno stato di contestazione vera è una creazione: failed_at = created dell’evento, dispute_id, charge, fattura (con il filtro paid) e il cliente dalla charge riletta', async () => {
    const stripe = new FakeStripe();
    const { charge, paymentIntent, invoice } = disputedCharge(stripe, 'd1');
    stripe.addEvent({
      id: 'evt_dc',
      type: 'charge.dispute.created',
      created: at(30),
      object: FakeStripe.dispute({ id: 'dp_1', charge, paymentIntent, status: 'needs_response', created: at(29) }),
    });
    const facts = await factsOf(stripe, pending('evt_dc', 'charge.dispute.created'));
    expect(facts).toMatchObject({
      customerId: CUSTOMER,
      chargeId: charge,
      invoiceId: invoice,
      failedAt: at(30),
      disputeId: 'dp_1',
      paidAt: null,
      dispute: { id: 'dp_1', status: 'needs_response', action: 'open' },
    });
    expect(stripe.callsTo(`charges.retrieve:${charge}`)).toHaveLength(1);
    expect(stripe.callsTo(`invoicePayments.list:${paymentIntent}:paid`)).toHaveLength(1);
  });

  it('BIL-018: una richiesta di informazioni (charge.dispute.created in warning_needs_response) non dà failed_at né dispute_id', async () => {
    const stripe = new FakeStripe();
    const { charge } = disputedCharge(stripe, 'd2');
    stripe.addEvent({
      id: 'evt_inq',
      type: 'charge.dispute.created',
      created: at(30),
      object: FakeStripe.dispute({ id: 'dp_2', charge, status: 'warning_needs_response', created: at(30) }),
    });
    const facts = await factsOf(stripe, pending('evt_inq', 'charge.dispute.created'));
    expect(facts).toMatchObject({ failedAt: null, paidAt: null, disputeId: null, dispute: { action: 'none' } });
  });

  it('BIL-018: la richiesta che diventa contestazione vera (charge.dispute.updated da warning_needs_response a needs_response) è una creazione, con failed_at = created dell’evento di aggiornamento, non della richiesta', async () => {
    const stripe = new FakeStripe();
    const { charge } = disputedCharge(stripe, 'd3');
    stripe.addEvent({
      id: 'evt_esc',
      type: 'charge.dispute.updated',
      created: at(600),
      object: FakeStripe.dispute({ id: 'dp_3', charge, status: 'needs_response', created: at(30) }),
      previousAttributes: { status: 'warning_needs_response' },
    });
    const facts = await factsOf(stripe, pending('evt_esc', 'charge.dispute.updated'));
    expect(facts).toMatchObject({ failedAt: at(600), disputeId: 'dp_3', dispute: { action: 'open' } });
  });

  it('BIL-018: un altro charge.dispute.updated (da needs_response a under_review) non dà dati', async () => {
    const stripe = new FakeStripe();
    const { charge } = disputedCharge(stripe, 'd4');
    stripe.addEvent({
      id: 'evt_upd',
      type: 'charge.dispute.updated',
      created: at(700),
      object: FakeStripe.dispute({ id: 'dp_4', charge, status: 'under_review', created: at(30) }),
      previousAttributes: { status: 'needs_response' },
    });
    const facts = await factsOf(stripe, pending('evt_upd', 'charge.dispute.updated'));
    expect(facts).toMatchObject({ failedAt: null, paidAt: null, disputeId: null, dispute: { action: 'none' } });
  });

  it('BIL-018: lo stato si legge dall’istantanea dell’evento: un charge.dispute.created di una richiesta resta una richiesta anche se la Dispute oggi è needs_response', async () => {
    const stripe = new FakeStripe();
    const { charge } = disputedCharge(stripe, 'd5');
    stripe.addEvent({
      id: 'evt_old_inq',
      type: 'charge.dispute.created',
      created: at(30),
      object: FakeStripe.dispute({ id: 'dp_5', charge, status: 'warning_under_review', created: at(30) }),
    });
    const facts = await factsOf(stripe, pending('evt_old_inq', 'charge.dispute.created'));
    expect(facts.dispute?.action).toBe('none');
    expect(stripe.callsTo('disputes')).toEqual([]);
  });

  it('BIL-018: charge.dispute.closed con won dà paid_at = created dell’evento di chiusura (esito [VERIFICA] 4) e lo stesso dispute_id', async () => {
    const stripe = new FakeStripe();
    const { charge } = disputedCharge(stripe, 'd6');
    stripe.addEvent({
      id: 'evt_won',
      type: 'charge.dispute.closed',
      created: at(5000),
      object: FakeStripe.dispute({ id: 'dp_6', charge, status: 'won', created: at(30) }),
    });
    const facts = await factsOf(stripe, pending('evt_won', 'charge.dispute.closed'));
    expect(facts).toMatchObject({
      paidAt: at(5000),
      failedAt: null,
      disputeId: 'dp_6',
      dispute: { action: 'close_won' },
    });
  });

  it('BIL-018: charge.dispute.closed con lost dà il dispute_id e una creazione da confermare (open_if_new, con la data dell’evento): conta solo se la contestazione non ha già una creazione (decisione 2)', async () => {
    const stripe = new FakeStripe();
    const { charge } = disputedCharge(stripe, 'd7');
    stripe.addEvent({
      id: 'evt_lost',
      type: 'charge.dispute.closed',
      created: at(5000),
      object: FakeStripe.dispute({ id: 'dp_7', charge, status: 'lost', created: at(30) }),
    });
    const facts = await factsOf(stripe, pending('evt_lost', 'charge.dispute.closed'));
    expect(facts).toMatchObject({
      paidAt: null,
      failedAt: null,
      disputeId: 'dp_7',
      dispute: { action: 'open_if_new', failedAtIfNew: at(5000) },
    });
  });

  it('BIL-018: la chiusura di una richiesta (charge.dispute.closed con warning_closed) non imposta paid_at né dispute_id', async () => {
    const stripe = new FakeStripe();
    const { charge } = disputedCharge(stripe, 'd8');
    stripe.addEvent({
      id: 'evt_wclosed',
      type: 'charge.dispute.closed',
      created: at(5000),
      object: FakeStripe.dispute({ id: 'dp_8', charge, status: 'warning_closed', created: at(30) }),
    });
    const facts = await factsOf(stripe, pending('evt_wclosed', 'charge.dispute.closed'));
    expect(facts).toMatchObject({ paidAt: null, failedAt: null, disputeId: null, dispute: { action: 'none' } });
  });

  it('BIL-018: la vittoria tardiva (charge.dispute.updated da lost a won) dà paid_at = created dell’evento e un avviso (decisione 3)', async () => {
    const stripe = new FakeStripe();
    const { charge } = disputedCharge(stripe, 'd9');
    stripe.addEvent({
      id: 'evt_late',
      type: 'charge.dispute.updated',
      created: at(9000),
      object: FakeStripe.dispute({ id: 'dp_9', charge, status: 'won', created: at(30) }),
      previousAttributes: { status: 'lost' },
    });
    const facts = await factsOf(stripe, pending('evt_late', 'charge.dispute.updated'));
    expect(facts).toMatchObject({ paidAt: at(9000), disputeId: 'dp_9', dispute: { action: 'late_win' } });
  });

  for (const status of ['prevented', 'appeal_needs_response', 'appeal_under_review', 'stato_futuro']) {
    it(`BIL-018: una contestazione in uno stato inatteso (${status}) non dà dati e chiede l’avviso «stato inatteso» (decisione 1)`, async () => {
      const stripe = new FakeStripe();
      const { charge } = disputedCharge(stripe, `dx_${status}`);
      stripe.addEvent({
        id: `evt_${status}`,
        type: 'charge.dispute.created',
        created: at(30),
        object: FakeStripe.dispute({ id: `dp_${status}`, charge, status, created: at(30) }),
      });
      const facts = await factsOf(stripe, pending(`evt_${status}`, 'charge.dispute.created'));
      expect(facts).toMatchObject({ failedAt: null, paidAt: null, disputeId: null, dispute: { action: 'unexpected' } });
    });
  }

  it('BIL-018: la contestazione di una charge senza PaymentIntent lascia invoice_id nullo, con i dati della contestazione', async () => {
    const stripe = new FakeStripe();
    stripe.addCharge({ id: 'ch_legacy', customer: CUSTOMER, paymentIntent: null });
    stripe.addEvent({
      id: 'evt_legacy',
      type: 'charge.dispute.created',
      created: at(30),
      object: FakeStripe.dispute({ id: 'dp_legacy', charge: 'ch_legacy', status: 'needs_response', created: at(30) }),
    });
    const facts = await factsOf(stripe, pending('evt_legacy', 'charge.dispute.created'));
    expect(facts).toMatchObject({ invoiceId: null, chargeId: 'ch_legacy', failedAt: at(30), disputeId: 'dp_legacy' });
  });
});

describe('il client finto rispetta i limiti di Stripe (esito [VERIFICA] 3)', () => {
  it('BIL-007: un’espansione di cinque livelli (latest_invoice.payments.data.payment.payment_intent) è rifiutata, una di quattro no', async () => {
    const stripe = new FakeStripe();
    stripe.addInvoice({ id: 'in_exp', customer: CUSTOMER });
    await expect(
      stripe.invoices.retrieve('in_exp', { expand: ['latest_invoice.payments.data.payment.payment_intent'] }),
    ).rejects.toMatchObject({ code: 'expand_too_deep' });
    await expect(
      stripe.invoices.retrieve('in_exp', { expand: ['payments.data.payment.payment_intent'] }),
    ).resolves.toMatchObject({ id: 'in_exp' });
  });
});

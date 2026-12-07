import Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleStripeWebhook, type StripeWebhookDeps } from '@/server/billing/webhook';

// Webhook di Stripe (05 §Endpoint, BIL-005, BIL-006; BIL-T02, note del piano «Route» e «Accodamento»). La logica sta in
// src/server/billing/webhook.ts, la route fa solo i collegamenti. Qui la registrazione (stripe_event_record) e
// l'accodamento (billing.sync) sono finti; il percorso vero lo prova tests/integration/app/stripe-webhook.test.ts.
// - BIL-005: la firma si verifica sul corpo grezzo con Stripe.webhooks.constructEvent e la tolleranza predefinita di
//   300 s (nessuna tolleranza passata: 0 la spegnerebbe). Qualunque eccezione della verifica dà 400 senza elaborare
//   nulla, anche il RangeError di un `v1` malformato (issue #2928 di stripe-node). Il messaggio dell'errore non si
//   registra e non si restituisce, perché con stripe 23.2.0 può riportare lunghezza e ultimi 4 caratteri del segreto.
//   Le risposte sono senza corpo.
// - Con STRIPE_WEBHOOK_SECRET vuoto risponde 500 senza registrare nulla; il segnaposto vale come segreto (01 §CI/CD:
//   i test sulla firma firmano con quello).
// - BIL-006: ogni evento firmato si registra con id, tipo e cliente, qualunque sia il tipo (l'elenco lo tiene
//   l'endpoint). Il cliente è data.object.customer se è un testo, il suo id se è un oggetto, altrimenti nullo. Se la
//   registrazione dice che l'evento va elaborato (nuovo o non ancora elaborato) e il cliente c'è, accoda billing.sync
//   per il cliente; un evento già elaborato, o senza cliente, riceve 200 senza accodare. Un errore della registrazione
//   o dell'accodamento (anche un id del lavoro nullo) dà 500, così Stripe riprova.

const SECRET = 'whsec_provaUnitariaBilT02abcdefghijWXYZ';
const URL_WEBHOOK = 'https://esempio.it/api/webhooks/stripe';

type RecordEvent = StripeWebhookDeps['record'];
type EnqueueSync = StripeWebhookDeps['enqueue'];

function deps(options: { secret?: string; pending?: boolean } = {}) {
  return {
    secret: options.secret ?? SECRET,
    record: vi.fn<RecordEvent>(async () => options.pending ?? true),
    enqueue: vi.fn<EnqueueSync>(async () => 'id-del-lavoro'),
  };
}

/** Il corpo di un evento Stripe come lo manda l'endpoint (snapshot), con l'oggetto dato. */
function eventBody(id: string, type: string, object: object): string {
  return JSON.stringify({
    id,
    object: 'event',
    api_version: '2026-11-18.endive',
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
    data: { object },
  });
}

/** L'intestazione stripe-signature di Stripe per il corpo, firmata con il segreto (predefinito SECRET). */
function signature(payload: string, options: { secret?: string; timestamp?: number } = {}): string {
  return Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: options.secret ?? SECRET,
    ...(options.timestamp === undefined ? {} : { timestamp: options.timestamp }),
  });
}

/** La richiesta POST con il corpo grezzo e, se non è null, l'intestazione stripe-signature. */
function request(payload: string, header: string | null = signature(payload)): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
  if (header !== null) headers['stripe-signature'] = header;
  return new Request(URL_WEBHOOK, { method: 'POST', headers, body: payload });
}

const INVOICE_PAID = eventBody('evt_prova_1', 'invoice.paid', {
  id: 'in_prova_1',
  object: 'invoice',
  customer: 'cus_A',
});

let output: string[];

beforeEach(() => {
  output = [];
  const capture = (...args: unknown[]) => {
    output.push(
      args.map((arg) => (arg instanceof Error ? `${arg.message} ${arg.stack ?? ''}` : String(arg))).join(' '),
    );
  };
  vi.spyOn(console, 'error').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'info').mockImplementation(capture);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Il log non contiene il segreto, i suoi ultimi 4 caratteri né i messaggi di stripe-node sulla firma. */
function expectNoSignatureDetails(): void {
  const logged = output.join('\n');
  for (const fragment of [SECRET, SECRET.slice(-4), 'characters long', 'ends in', 'No signatures found', 'tolerance']) {
    expect(logged, fragment).not.toContain(fragment);
  }
}

describe('webhook di Stripe: firma', () => {
  it('BIL-005: un evento firmato con il segreto è accettato (200, senza corpo) e registrato', async () => {
    const d = deps();
    const response = await handleStripeWebhook(request(INVOICE_PAID), d);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
    expect(d.record).toHaveBeenCalledTimes(1);
  });

  it('BIL-005: senza intestazione stripe-signature, o con l’intestazione vuota, risponde 400 senza corpo e non registra né accoda nulla', async () => {
    for (const header of [null, '']) {
      const d = deps();
      const response = await handleStripeWebhook(request(INVOICE_PAID, header), d);
      expect(response.status, String(header)).toBe(400);
      expect(await response.text()).toBe('');
      expect(d.record).not.toHaveBeenCalled();
      expect(d.enqueue).not.toHaveBeenCalled();
    }
  });

  it('BIL-005: una firma fatta con un altro segreto risponde 400 e non registra nulla', async () => {
    const d = deps();
    const header = signature(INVOICE_PAID, { secret: 'whsec_unAltroSegretoDiProva0123456789' });
    const response = await handleStripeWebhook(request(INVOICE_PAID, header), d);
    expect(response.status).toBe(400);
    expect(d.record).not.toHaveBeenCalled();
    expect(d.enqueue).not.toHaveBeenCalled();
  });

  it('BIL-005: un corpo cambiato dopo la firma risponde 400 e non registra nulla (la firma si verifica sul corpo grezzo)', async () => {
    const d = deps();
    const altered = INVOICE_PAID.replace('cus_A', 'cus_B');
    const response = await handleStripeWebhook(request(altered, signature(INVOICE_PAID)), d);
    expect(response.status).toBe(400);
    expect(d.record).not.toHaveBeenCalled();
  });

  it('BIL-005: lo stesso evento con spazi diversi nel JSON, firmato com’era, risponde 400 (il corpo non si rilegge né si riformatta)', async () => {
    const d = deps();
    const reformatted = JSON.stringify(JSON.parse(INVOICE_PAID), null, 2);
    const response = await handleStripeWebhook(request(reformatted, signature(INVOICE_PAID)), d);
    expect(response.status).toBe(400);
    expect(d.record).not.toHaveBeenCalled();
  });

  it('BIL-005: una firma più vecchia di 300 secondi risponde 400 (tolleranza predefinita, non spenta); una di 200 secondi fa è accettata', async () => {
    const now = Math.floor(Date.now() / 1000);
    const old = deps();
    const stale = await handleStripeWebhook(
      request(INVOICE_PAID, signature(INVOICE_PAID, { timestamp: now - 600 })),
      old,
    );
    expect(stale.status).toBe(400);
    expect(old.record).not.toHaveBeenCalled();

    const recent = deps();
    const fresh = await handleStripeWebhook(
      request(INVOICE_PAID, signature(INVOICE_PAID, { timestamp: now - 200 })),
      recent,
    );
    expect(fresh.status).toBe(200);
    expect(recent.record).toHaveBeenCalledTimes(1);
  });

  // Issue #2928 di stripe-node, provata sulla 23.2.0: un v1 di 64 caratteri con un carattere non ASCII ha più di 64 byte,
  // e il confronto a tempo costante lancia RangeError invece di StripeSignatureVerificationError.
  it('BIL-005: intestazioni malformate (senza t, senza v1, con un v1 corto o non esadecimale, con un v1 di 64 caratteri non ASCII che in stripe-node lancia RangeError) rispondono 400 e mai 500', async () => {
    const now = Math.floor(Date.now() / 1000);
    for (const header of [
      'qualcosa',
      `t=${now}`,
      'v1=abcdef',
      `t=${now},v1=zz`,
      `t=${now},v1=abc`,
      `t=${now},v1=${'0'.repeat(63)}é`,
      `t=${now},v1=${'é'.repeat(64)}`,
      `t=non-un-numero,v1=${'0'.repeat(64)}`,
      `t=${now},v0=${'0'.repeat(64)}`,
    ]) {
      const d = deps();
      const response = await handleStripeWebhook(request(INVOICE_PAID, header), d);
      expect(response.status, header).toBe(400);
      expect(await response.text(), header).toBe('');
      expect(d.record, header).not.toHaveBeenCalled();
    }
  });

  it('BIL-005: un corpo vuoto risponde 400 e non registra nulla', async () => {
    const d = deps();
    const response = await handleStripeWebhook(request('', signature('')), d);
    expect(response.status).toBe(400);
    expect(d.record).not.toHaveBeenCalled();
  });

  it('BIL-005: un corpo firmato che non è JSON risponde 400 e non registra nulla', async () => {
    const d = deps();
    const payload = '{non è json';
    const response = await handleStripeWebhook(request(payload, signature(payload)), d);
    expect(response.status).toBe(400);
    expect(d.record).not.toHaveBeenCalled();
  });

  // stripe-node 23.2.0: con `secret=<valore mascherato con *>` nell'intestazione, il messaggio dell'errore riporta la
  // lunghezza e gli ultimi 4 caratteri del segreto configurato.
  it('BIL-005: con una firma sbagliata che chiede i dettagli del segreto (secret=… mascherato nell’intestazione) né la risposta né il log riportano lunghezza, ultimi caratteri del segreto o il messaggio di stripe-node', async () => {
    const d = deps();
    const now = Math.floor(Date.now() / 1000);
    const headers = [
      `t=${now},v1=${'a'.repeat(64)},secret=whsec_********************0000`,
      `t=${now},v1=${'b'.repeat(64)}`,
      signature(INVOICE_PAID, { timestamp: now - 3600 }),
    ];
    for (const header of headers) {
      const response = await handleStripeWebhook(request(INVOICE_PAID, header), d);
      expect(response.status, header).toBe(400);
      expect(await response.text(), header).toBe('');
    }
    expect(d.record).not.toHaveBeenCalled();
    expectNoSignatureDetails();
  });

  it('BIL-005: con STRIPE_WEBHOOK_SECRET vuoto risponde 500 senza corpo e non registra né accoda nulla, anche con una firma', async () => {
    const d = deps({ secret: '' });
    const response = await handleStripeWebhook(request(INVOICE_PAID), d);
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('');
    expect(d.record).not.toHaveBeenCalled();
    expect(d.enqueue).not.toHaveBeenCalled();
  });

  it('BIL-005: il segnaposto di STRIPE_WEBHOOK_SECRET vale come segreto: un evento firmato con quello è accettato, uno firmato con un altro segreto no (01 §CI/CD)', async () => {
    const placeholder = 'placeholder-stripe-webhook';
    const accepted = deps({ secret: placeholder });
    const ok = await handleStripeWebhook(
      request(INVOICE_PAID, signature(INVOICE_PAID, { secret: placeholder })),
      accepted,
    );
    expect(ok.status).toBe(200);
    expect(accepted.record).toHaveBeenCalledTimes(1);

    const refused = deps({ secret: placeholder });
    const ko = await handleStripeWebhook(request(INVOICE_PAID), refused);
    expect(ko.status).toBe(400);
    expect(refused.record).not.toHaveBeenCalled();
  });
});

describe('webhook di Stripe: registrazione e accodamento', () => {
  it('BIL-006: un evento nuovo con il cliente si registra con id, tipo e cliente, accoda billing.sync per quel cliente e risponde 200 senza corpo', async () => {
    const d = deps({ pending: true });
    const response = await handleStripeWebhook(request(INVOICE_PAID), d);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
    expect(d.record).toHaveBeenCalledExactlyOnceWith('evt_prova_1', 'invoice.paid', 'cus_A');
    expect(d.enqueue).toHaveBeenCalledExactlyOnceWith('cus_A');
  });

  it('BIL-006: il cliente espanso in un oggetto vale il suo id', async () => {
    const d = deps();
    const payload = eventBody('evt_prova_2', 'customer.subscription.updated', {
      id: 'sub_prova',
      object: 'subscription',
      customer: { id: 'cus_espanso', object: 'customer' },
    });
    expect((await handleStripeWebhook(request(payload), d)).status).toBe(200);
    expect(d.record).toHaveBeenCalledExactlyOnceWith('evt_prova_2', 'customer.subscription.updated', 'cus_espanso');
    expect(d.enqueue).toHaveBeenCalledExactlyOnceWith('cus_espanso');
  });

  it('BIL-006: un evento senza cliente (una contestazione, un rimborso, un cliente nullo o non testuale) si registra con cliente nullo e risponde 200 senza accodare', async () => {
    const objects: [string, string, object][] = [
      ['evt_senza_1', 'charge.dispute.created', { id: 'dp_prova', object: 'dispute', charge: 'ch_prova' }],
      ['evt_senza_2', 'refund.updated', { id: 're_prova', object: 'refund', charge: 'ch_prova' }],
      ['evt_senza_3', 'invoice.paid', { id: 'in_prova', object: 'invoice', customer: null }],
      ['evt_senza_4', 'invoice.paid', { id: 'in_prova', object: 'invoice', customer: 42 }],
    ];
    for (const [id, type, object] of objects) {
      const d = deps({ pending: true });
      const response = await handleStripeWebhook(request(eventBody(id, type, object)), d);
      expect(response.status, id).toBe(200);
      expect(d.record, id).toHaveBeenCalledExactlyOnceWith(id, type, null);
      expect(d.enqueue, id).not.toHaveBeenCalled();
    }
  });

  it('BIL-006: un evento già elaborato (la registrazione risponde false) riceve 200 senza accodare', async () => {
    const d = deps({ pending: false });
    const response = await handleStripeWebhook(request(INVOICE_PAID), d);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
    expect(d.record).toHaveBeenCalledTimes(1);
    expect(d.enqueue).not.toHaveBeenCalled();
  });

  it('BIL-006: si registra e si accoda anche un tipo che non è fra gli eventi da abbonare (l’elenco lo tiene l’endpoint, non la route)', async () => {
    const d = deps();
    const payload = eventBody('evt_inatteso', 'customer.updated', {
      id: 'cus_X',
      object: 'customer',
      customer: 'cus_X',
    });
    expect((await handleStripeWebhook(request(payload), d)).status).toBe(200);
    expect(d.record).toHaveBeenCalledExactlyOnceWith('evt_inatteso', 'customer.updated', 'cus_X');
    expect(d.enqueue).toHaveBeenCalledExactlyOnceWith('cus_X');
  });

  it('BIL-006: se la registrazione fallisce risponde 500 senza corpo (Stripe riprova) e non accoda nulla', async () => {
    const d = deps();
    d.record.mockRejectedValueOnce(new Error('database non raggiungibile'));
    const response = await handleStripeWebhook(request(INVOICE_PAID), d);
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('');
    expect(d.enqueue).not.toHaveBeenCalled();
    expect(output.join('\n')).not.toBe('');
    expectNoSignatureDetails();
  });

  it('BIL-006: se l’accodamento fallisce, o pg-boss non crea il lavoro (id nullo), risponde 500 senza corpo, così Stripe riprova', async () => {
    const failing = deps();
    failing.enqueue.mockRejectedValueOnce(new Error('coda non raggiungibile'));
    const failed = await handleStripeWebhook(request(INVOICE_PAID), failing);
    expect(failed.status).toBe(500);
    expect(await failed.text()).toBe('');
    expect(failing.record).toHaveBeenCalledTimes(1);

    const notCreated = deps();
    notCreated.enqueue.mockResolvedValueOnce(null);
    const response = await handleStripeWebhook(request(INVOICE_PAID), notCreated);
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('');
    expectNoSignatureDetails();
  });
});

// Webhook di Stripe (05 §Endpoint, BIL-005, BIL-006; BIL-T02, nota del piano «Route»): POST /api/webhooks/stripe, senza
// login, sul dominio principale (il proxy lo esenta dal controllo dell'Origin, NEG-011). La route fa solo i
// collegamenti (src/app/api/webhooks/stripe/route.ts); la logica sta qui, con la registrazione e l'accodamento
// passati come dipendenze.
// - BIL-005: la firma si verifica sul corpo grezzo con Stripe.webhooks.constructEvent, che è statico e non ha bisogno
//   di STRIPE_SECRET_KEY. Nessuna tolleranza passata: vale la predefinita di 300 secondi (0 la spegnerebbe). Qualunque
//   eccezione dà 400: un `v1` malformato lancia RangeError e non StripeSignatureVerificationError (issue #2928 di
//   stripe-node). Il messaggio dell'errore non si registra e non si restituisce: con stripe 23.2.0 può riportare
//   lunghezza e ultimi 4 caratteri del segreto. Le risposte sono senza corpo.
// - Con STRIPE_WEBHOOK_SECRET vuoto risponde 500 senza leggere l'evento (lo schema dell'app lo vieta già all'avvio). Il
//   segnaposto vale come segreto: i test sulla firma firmano con quello (01 §CI/CD).
// - BIL-006: ogni evento firmato si registra con stripe_event_record (id, tipo, cliente), qualunque sia il tipo:
//   l'elenco lo tiene l'endpoint nel Dashboard, e un tipo inatteso lo chiude billing.sync (BIL-T05). Nessun'altra
//   chiamata a Stripe nella richiesta. Se l'evento va elaborato (nuovo, o registrato e non elaborato) e ha un cliente,
//   si accoda billing.sync per il cliente; un evento già elaborato, o senza cliente (lo completa billing.events.retry,
//   «Eventi senza cliente»), riceve 200 senza accodare. Un errore della registrazione o dell'accodamento, anche un id
//   del lavoro nullo, dà 500, così Stripe riprova. I log non portano valori.
import Stripe from 'stripe';
import { errorMessage } from '@/lib/errors';

export interface StripeWebhookDeps {
  /** STRIPE_WEBHOOK_SECRET; vuoto, ogni chiamata riceve 500. */
  secret: string;
  /** Registra l'evento (stripe_event_record); vero se non è ancora elaborato. */
  record(id: string, type: string, customerId: string | null): Promise<boolean>;
  /** Accoda billing.sync per il cliente; l'id del lavoro, o null se pg-boss non l'ha creato. */
  enqueue(customerId: string): Promise<string | null>;
}

/** Una risposta senza corpo. */
function empty(status: number): Response {
  return new Response(null, { status });
}

/** Un id di Stripe: un testo non vuoto. */
function stripeId(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * Il cliente dell'oggetto dell'evento: `customer` se è un testo, il suo `id` se è un oggetto (cliente espanso),
 * altrimenti nullo (per esempio una Dispute o un Refund, che non hanno `customer`).
 */
function customerOf(event: { data?: unknown }): string | null {
  const object = (event.data as { object?: unknown } | null | undefined)?.object;
  if (typeof object !== 'object' || object === null) return null;
  const customer = (object as { customer?: unknown }).customer;
  if (typeof customer === 'object' && customer !== null) return stripeId((customer as { id?: unknown }).id);
  return stripeId(customer);
}

export async function handleStripeWebhook(request: Request, deps: StripeWebhookDeps): Promise<Response> {
  if (deps.secret === '') {
    console.error('Webhook di Stripe: manca STRIPE_WEBHOOK_SECRET, evento non letto.');
    return empty(500);
  }

  let event: { id?: unknown; type?: unknown; data?: unknown };
  try {
    const payload = await request.text();
    event = Stripe.webhooks.constructEvent(payload, request.headers.get('stripe-signature') ?? '', deps.secret);
  } catch {
    // Firma assente, sbagliata, scaduta o malformata, o corpo che non è JSON: nessun log del messaggio (vedi sopra).
    return empty(400);
  }
  const id = stripeId(event.id);
  const type = stripeId(event.type);
  if (id === null || type === null) return empty(400);
  const customerId = customerOf(event);

  let pending: boolean;
  try {
    pending = await deps.record(id, type, customerId);
  } catch (error) {
    console.error(`Webhook di Stripe: evento non registrato (${errorMessage(error)}).`);
    return empty(500);
  }
  if (!pending || customerId === null) return empty(200);

  let jobId: string | null;
  try {
    jobId = await deps.enqueue(customerId);
  } catch (error) {
    console.error(`Webhook di Stripe: evento registrato, ma billing.sync non accodato (${errorMessage(error)}).`);
    return empty(500);
  }
  if (jobId === null) {
    console.error('Webhook di Stripe: evento registrato, ma pg-boss non ha creato il lavoro billing.sync.');
    return empty(500);
  }
  return empty(200);
}

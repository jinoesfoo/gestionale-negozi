// Consegna degli eventi della sandbox Stripe all'endpoint dei webhook del server avviato dal test (01 §CI/CD, riga
// 152: «l'aiuto in tests/fixtures/ lo crea BIL-T06»). Nessun test aspetta i webhook da Stripe né usa la Stripe CLI:
// l'aiuto legge gli eventi con l'API della sandbox (`events.list`), tiene quelli del cliente della prova e dei tipi
// dati (gli eventi abbonati dell'endpoint, 05 §Endpoint), e li consegna da sé, nell'ordine di creazione, firmati con lo
// stesso STRIPE_WEBHOOK_SECRET del server (`Stripe.webhooks.generateTestHeaderString`, come
// tests/integration/app/stripe-webhook.test.ts). Gli eventi di Stripe arrivano nell'elenco con qualche secondo di
// ritardo: l'aiuto rilegge finché non vede tutti i tipi attesi, entro un tempo massimo, e poi consegna.
// Serve a Vitest e a Playwright: non importa vitest, @playwright/test né moduli di src/, e non legge process.env (chiave,
// segreto e indirizzo li passa chi lo chiama). Gli errori nominano tipi e conteggi, mai segreti né corpi.
import Stripe from 'stripe';

export interface DeliverStripeEventsOptions {
  /** Il client Stripe della sandbox della postazione (chiave sk_test_ di .env.test). */
  stripe: Stripe;
  /** Il segreto con cui firmare: lo STRIPE_WEBHOOK_SECRET con cui gira il server. */
  secret: string;
  /** L'indirizzo dell'endpoint, per esempio http://localhost:3000/api/webhooks/stripe. */
  endpoint: string;
  /** Il cliente Stripe della prova: si consegnano solo i suoi eventi. */
  customerId: string;
  /** Il momento (secondi Unix) da cui leggere gli eventi: di solito l'inizio della prova, con qualche secondo di margine. */
  since: number;
  /** I tipi da consegnare (gli eventi abbonati dell'endpoint); gli altri si ignorano. */
  types: readonly string[];
  /** I tipi che devono comparire prima della consegna: l'aiuto rilegge finché non ci sono tutti. */
  expect: readonly string[];
  /** Il tempo massimo di attesa dei tipi attesi, in millisecondi (predefinito 60 secondi). */
  timeoutMs?: number;
}

export interface DeliveredStripeEvent {
  id: string;
  type: string;
  /** Lo stato HTTP con cui l'endpoint ha risposto. */
  status: number;
}

/** Il cliente dell'oggetto di un evento: `customer` come testo o come oggetto espanso, oppure l'id di un Customer. */
function customerOf(event: Stripe.Event): string | null {
  const object = event.data.object as { object?: unknown; id?: unknown; customer?: unknown };
  if (object.object === 'customer' && typeof object.id === 'string') return object.id;
  const customer = object.customer;
  if (typeof customer === 'string') return customer;
  if (customer !== null && typeof customer === 'object' && typeof (customer as { id?: unknown }).id === 'string') {
    return (customer as { id: string }).id;
  }
  return null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Gli eventi del cliente e dei tipi dati, creati da `since` in poi, in ordine di creazione (e di id a parità). */
async function readEvents(options: DeliverStripeEventsOptions): Promise<Stripe.Event[]> {
  const types = new Set(options.types);
  const events: Stripe.Event[] = [];
  for await (const event of options.stripe.events.list({ created: { gte: options.since }, limit: 100 })) {
    if (types.has(event.type) && customerOf(event) === options.customerId) events.push(event);
  }
  return events.sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
}

/**
 * Aspetta che compaiano tutti i tipi attesi del cliente, poi consegna all'endpoint ogni evento del cliente e dei tipi
 * dati, in ordine, firmato con il segreto. Restituisce gli eventi consegnati con lo stato di ciascuna risposta.
 */
export async function deliverStripeEvents(options: DeliverStripeEventsOptions): Promise<DeliveredStripeEvent[]> {
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  let events = await readEvents(options);
  for (;;) {
    const seen = new Set<string>(events.map((event) => event.type));
    const missing = options.expect.filter((type) => !seen.has(type));
    if (missing.length === 0) break;
    if (Date.now() > deadline) {
      throw new Error(`Eventi Stripe attesi non arrivati in tempo: ${missing.join(', ')} (letti ${events.length}).`);
    }
    await sleep(2_000);
    events = await readEvents(options);
  }

  const delivered: DeliveredStripeEvent[] = [];
  for (const event of events) {
    const payload = JSON.stringify(event);
    const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: options.secret });
    const response = await fetch(options.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': signature },
      body: payload,
    });
    await response.arrayBuffer();
    delivered.push({ id: event.id, type: event.type, status: response.status });
  }
  return delivered;
}

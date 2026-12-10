// Le risposte delle route di fatturazione del gestionale (05 §Endpoint; note del piano di BIL-T06, «Scelte del piano»):
// gli errori attesi rispondono con lo stato e { code, message }, come i rifiuti di requireShopAccess. handleBilling
// traduce le eccezioni note (BillingFailure, listino o chiave non configurati, errori di Stripe) e lascia risalire le
// altre. Un errore di Stripe va nel log solo con il tipo e il codice, mai con l'oggetto intero, che porta la risposta,
// le intestazioni e gli id (00 §4.2; anticipi di BIL-T01).
import { loginHosts } from '@/server/auth/host-endpoints';
import { BillingNotConfiguredError } from './app-stripe';
import { PriceNotConfiguredError } from './prices';

export type BillingFailureCode =
  | 'INVALID_REQUEST'
  | 'FISCAL_DATA_REQUIRED'
  | 'TERMS_REQUIRED'
  | 'SUBSCRIPTION_EXISTS'
  | 'PRICE_NOT_CONFIGURED'
  | 'BILLING_NOT_CONFIGURED'
  | 'PORTAL_NOT_CONFIGURED'
  | 'NO_CUSTOMER'
  | 'NO_SUBSCRIPTION'
  | 'SAME_PLAN'
  | 'MODULE_ALREADY_ACTIVE'
  | 'MODULE_NOT_IN_SUBSCRIPTION'
  | 'STRIPE_UNAVAILABLE';

const ASSISTANCE = "riprova più tardi o scrivi all'assistenza.";
/** Dopo una modifica piano e moduli si aggiornano in pagina solo con la conferma di Stripe (billing.sync). */
const PENDING = 'una modifica appena inviata compare qui appena Stripe la conferma.';

const FAILURES: Readonly<Record<BillingFailureCode, { status: number; message: string }>> = {
  INVALID_REQUEST: { status: 400, message: 'Richiesta non valida: ricarica la pagina e riprova.' },
  FISCAL_DATA_REQUIRED: {
    status: 409,
    message: 'Prima di abbonarti completa i dati fiscali del negozio nelle impostazioni.',
  },
  TERMS_REQUIRED: {
    status: 403,
    message: 'Un titolare del negozio deve prima accettare le condizioni del servizio nella versione attuale.',
  },
  SUBSCRIPTION_EXISTS: {
    status: 409,
    message: 'Il negozio ha già un abbonamento: per cambiarlo usa i comandi della pagina Abbonamento.',
  },
  PRICE_NOT_CONFIGURED: { status: 503, message: `Il listino non è disponibile: ${ASSISTANCE}` },
  BILLING_NOT_CONFIGURED: { status: 503, message: `I pagamenti non sono disponibili: ${ASSISTANCE}` },
  PORTAL_NOT_CONFIGURED: { status: 503, message: `La gestione dei pagamenti non è disponibile: ${ASSISTANCE}` },
  NO_CUSTOMER: { status: 409, message: 'Il negozio non ha ancora un abbonamento: abbonati prima.' },
  NO_SUBSCRIPTION: { status: 409, message: 'Il negozio non ha un abbonamento in corso: abbonati prima.' },
  SAME_PLAN: { status: 409, message: `Il negozio ha già questo piano: ${PENDING}` },
  MODULE_ALREADY_ACTIVE: { status: 409, message: `Il modulo è già nell'abbonamento: ${PENDING}` },
  MODULE_NOT_IN_SUBSCRIPTION: { status: 409, message: `Il modulo non è nell'abbonamento: ${PENDING}` },
  STRIPE_UNAVAILABLE: { status: 502, message: 'Stripe non ha risposto come atteso: riprova tra qualche minuto.' },
};

/** Un esito atteso di una route di fatturazione, con il suo codice. */
export class BillingFailure extends Error {
  constructor(readonly code: BillingFailureCode) {
    super(FAILURES[code].message);
    this.name = 'BillingFailure';
  }
}

/** La risposta dell'esito: lo stato e { code, message }. */
export function billingFailureResponse(code: BillingFailureCode): Response {
  const { status, message } = FAILURES[code];
  return Response.json({ code, message }, { status });
}

/** Il corpo JSON della richiesta, oppure undefined se non è JSON valido. */
export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return (await request.json()) as unknown;
  } catch {
    return undefined;
  }
}

/** Il tipo di un errore di Stripe (il nome della classe in stripe-node), oppure null. */
export function stripeErrorType(error: unknown): string | null {
  const type = typeof error === 'object' && error !== null ? (error as { type?: unknown }).type : undefined;
  return typeof type === 'string' && type.startsWith('Stripe') ? type : null;
}

/** Il codice di un errore di Stripe, solo se fatto di lettere, cifre e «_» (per il log). */
function safeCode(error: unknown): string {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && /^[A-Za-z0-9_]+$/.test(code) ? code : '-';
}

/** Scrive nel log un errore di Stripe con il solo tipo e il codice. */
export function logStripeError(context: string, error: unknown): void {
  console.error(`${context}: errore di Stripe (${stripeErrorType(error) ?? '-'}, ${safeCode(error)}).`);
}

/** Esegue la route e traduce gli esiti attesi in risposte; ogni altro errore risale. */
export async function handleBilling(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof BillingFailure) return billingFailureResponse(error.code);
    if (error instanceof PriceNotConfiguredError) {
      console.error(error.message);
      return billingFailureResponse('PRICE_NOT_CONFIGURED');
    }
    if (error instanceof BillingNotConfiguredError) return billingFailureResponse('BILLING_NOT_CONFIGURED');
    if (stripeErrorType(error) !== null) {
      logStripeError('Fatturazione del negozio', error);
      return billingFailureResponse('STRIPE_UNAVAILABLE');
    }
    throw error;
  }
}

/** L'indirizzo assoluto di una pagina del negozio su app, /n/<slug><percorso> (da PUBLIC_BASE_DOMAIN). */
export function shopAppUrl(slug: string, path: string): string {
  const domain = process.env.PUBLIC_BASE_DOMAIN;
  if (domain === undefined || domain === '') throw new Error('Manca PUBLIC_BASE_DOMAIN.');
  const hosts = loginHosts(domain);
  return `${hosts.protocol}://${hosts.app}/n/${slug}${path}`;
}

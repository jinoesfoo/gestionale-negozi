// billing:reset-customer <shopId> [--live] (05 §Test; 01, righe 113-114; 00 R-DATI-5; note del piano di BIL-T07,
// decisione 4): azzera stripe_customer_id, stripe_subscription_id e open_checkout_session_id di un negozio solo se
// Stripe, interrogato con la chiave della modalità scelta (STRIPE_SECRET_KEY sk_test_ senza opzioni,
// STRIPE_LIVE_SECRET_KEY sk_live_ con --live; mai con CAMBIA), dà per spariti il cliente e l'abbonamento: il cliente
// con resource_missing (cancellato o di un'altra modalità) o restituito con deleted: true (il caso dei clienti dei test
// clock, che Stripe cancella dopo 30 giorni con il loro orologio); l'abbonamento assente nella riga, resource_missing o
// annullato (canceled, incomplete_expired). Altrimenti non tocca nulla e lo dice.
// In produzione (APP_ENV=prod) e senza --live, resource_missing del cliente non vale mai come sparito, per nessun
// negozio: la chiave è una sk_test_, che legge ancora i clienti di test cancellati (deleted: true), quindi un cliente
// che non trova è di solito un cliente reale, anche per un negozio is_test rimasto dopo il passaggio alle chiavi reali;
// il comando non tocca nulla e suggerisce --live. deleted: true vale per ogni negozio (05 §Test, correzione 3 della
// seconda revisione di BIL-T07, ristretta dalla correzione 2 della terza).
// Se azzera, nella stessa transazione riporta il negozio allo stato di un negozio senza abbonamento, come la
// sincronizzazione (riga 1 di computeBillingState: trial; un negozio closed resta closed), azzera anche le date di
// pagamento, chiude le righe plan e purchase e scrive la riga di piattaforma billing_customer_reset con lo stato prima e
// dopo, che stampa (correzione 3 della terza revisione).
// Codici d'uscita: 0 azzerato; 2 uso sbagliato o chiave non valida (nessuna chiamata a Stripe); 3 niente da azzerare,
// negozio inesistente, cliente o abbonamento ancora vivi su Stripe; 1 errore (per esempio Stripe non raggiungibile).
// Non stampa mai la chiave né il testo libero degli errori di Stripe.
import { isResourceMissing } from '@/server/billing/billing-stripe';
import { computeBillingState } from '@/server/billing/state';
import { createStripeClient } from '@/server/billing/stripe-client';
import { transitionInput } from '@/server/billing/sync';
import {
  billingShopTarget,
  type ResetDecision,
  resetBillingCustomer,
  type ShopBillingRow,
} from '@/server/db/billing-cli';
import { createOwnerConnection } from '@/server/db/owner-client';
import type { CliCommand, CliCommandContext } from '../run';

const DESCRIPTION = '<shopId> [--live] — riparte da zero con il cliente Stripe di un negozio (BIL-T07).';
const LIVE_FLAG = '--live';
const USAGE_EXIT_CODE = 2;
const NOTHING_EXIT_CODE = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FINAL_STATUSES: ReadonlySet<string> = new Set(['canceled', 'incomplete_expired']);

/**
 * Lo stato di un negozio senza abbonamento, dallo stato salvato: la riga 1 di computeBillingState (trial) con i suoi
 * effetti di transizione; un negozio closed resta closed perché billing_apply_state non lo cambia. Senza abbonamento la
 * tolleranza non conta: graceDays non entra nel calcolo della riga 1.
 */
function stateWithoutSubscription(saved: ShopBillingRow): ResetDecision {
  const { state, transition } = computeBillingState({
    sub: null,
    lastPaidAt: null,
    lastFailedAt: null,
    processing: false,
    graceStartedAt: saved.graceStartedAt,
    suspendedAt: saved.suspendedAt,
    reopenedAt: saved.reopenedAt,
    currentStatus: saved.status,
    now: new Date(),
    graceDays: 0,
  });
  return { state, transition: transitionInput(transition) };
}

/** I metodi di Stripe che servono al comando. */
export interface ResetStripe {
  customers: { retrieve(id: string): PromiseLike<{ deleted?: boolean | void }> };
  subscriptions: { retrieve(id: string): PromiseLike<{ status: string }> };
}

export interface BillingResetCustomerDeps {
  /** Il client Stripe per la chiave data (i test lo sostituiscono). */
  stripe?: (key: string) => ResetStripe;
}

/** Tipo e codice di un errore di Stripe, solo se fatti di lettere, cifre e «_». */
function describe(error: unknown): string {
  const { type, code } = (typeof error === 'object' && error !== null ? error : {}) as {
    type?: unknown;
    code?: unknown;
  };
  const parts = [type, code].filter((part) => typeof part === 'string' && /^[A-Za-z0-9_]+$/.test(part));
  return parts.length === 0 ? 'errore' : parts.join(', ');
}

/** Come Stripe vede il cliente: cancellato (deleted: true), inesistente in questa modalità (resource_missing) o vivo. */
async function customerState(stripe: ResetStripe, id: string): Promise<'deleted' | 'missing' | 'alive'> {
  try {
    return (await stripe.customers.retrieve(id)).deleted === true ? 'deleted' : 'alive';
  } catch (error) {
    if (isResourceMissing(error)) return 'missing';
    throw error;
  }
}

/** Vero se Stripe dà l'abbonamento per sparito: resource_missing oppure annullato. */
async function subscriptionGone(stripe: ResetStripe, id: string): Promise<boolean> {
  try {
    return FINAL_STATUSES.has((await stripe.subscriptions.retrieve(id)).status);
  } catch (error) {
    if (isResourceMissing(error)) return true;
    throw error;
  }
}

async function run(
  { name, args, env, io }: CliCommandContext,
  stripeFor: (key: string) => ResetStripe,
): Promise<number> {
  const live = args.length === 2 && args[1] === LIVE_FLAG;
  if (!(args.length === 1 || live) || !UUID.test(args[0] ?? '')) {
    io.err(`Uso: ${name} <shopId> [${LIVE_FLAG}], con l'id (uuid) del negozio.`);
    return USAGE_EXIT_CODE;
  }
  const shopId = args[0]!.toLowerCase();
  const variable = live ? 'STRIPE_LIVE_SECRET_KEY' : 'STRIPE_SECRET_KEY';
  const prefix = live ? 'sk_live_' : 'sk_test_';
  const key = live ? env.STRIPE_LIVE_SECRET_KEY : env.STRIPE_SECRET_KEY;
  if (key === undefined || !key.startsWith(prefix) || key.includes('CAMBIA')) {
    io.err(`${name}: ${variable} manca, non comincia con ${prefix} oppure contiene ancora CAMBIA.`);
    if (live) {
      io.err(
        `La chiave reale non sta in nessun file di ambiente: si passa per questa sola esecuzione, con read -rs ${variable} ` +
          `&& export ${variable} in una shell di deploy, e alla fine unset ${variable}.`,
      );
    }
    return USAGE_EXIT_CODE;
  }

  const owner = createOwnerConnection(env.DATABASE_OWNER_URL);
  try {
    const target = await billingShopTarget(owner, shopId);
    if (target === null) {
      io.err(`${name}: il negozio non esiste.`);
      return NOTHING_EXIT_CODE;
    }
    if (target.customerId === null) {
      io.out(`${name}: il negozio non ha un cliente Stripe da azzerare.`);
      return NOTHING_EXIT_CODE;
    }
    const stripe = stripeFor(key);
    // Un cliente che la chiave di test non trova, in produzione, è di solito un cliente reale, per qualunque negozio.
    const missingCountsAsGone = live || env.APP_ENV !== 'prod';
    let customer: 'deleted' | 'missing' | 'alive';
    let gone: boolean;
    try {
      customer = await customerState(stripe, target.customerId);
      gone =
        (customer === 'deleted' || (customer === 'missing' && missingCountsAsGone)) &&
        (target.subscriptionId === null || (await subscriptionGone(stripe, target.subscriptionId)));
    } catch (error) {
      io.err(`${name}: Stripe non ha risposto come atteso (${describe(error)}); non ho toccato nulla.`);
      return 1;
    }
    if (customer === 'missing' && !missingCountsAsGone) {
      io.out(
        `${name}: il cliente non esiste nella sandbox di test: in produzione può essere un cliente reale, anche per un ` +
          `negozio di prova. Non ho toccato nulla; se è un cliente reale, verifica con ${LIVE_FLAG}.`,
      );
      return NOTHING_EXIT_CODE;
    }
    if (!gone) {
      io.out(`${name}: il cliente o l'abbonamento esistono ancora su Stripe: non ho toccato nulla.`);
      return NOTHING_EXIT_CODE;
    }
    const outcome = await resetBillingCustomer(
      owner,
      shopId,
      { customerId: target.customerId, subscriptionId: target.subscriptionId },
      stateWithoutSubscription,
    );
    if (!outcome.reset) {
      io.out(`${name}: la riga del negozio è cambiata nel frattempo: non ho toccato nulla, rilancia il comando.`);
      return NOTHING_EXIT_CODE;
    }
    io.out(
      `${name}: cliente e abbonamento Stripe azzerati per il negozio; stato del negozio: ` +
        `${outcome.statusBefore} → ${outcome.statusAfter}.`,
    );
    return 0;
  } finally {
    await owner.close().catch(() => undefined);
  }
}

/** Il comando, con il client Stripe dato (i test lo sostituiscono) o quello vero. */
export function createBillingResetCustomerCommand(deps: BillingResetCustomerDeps = {}): CliCommand {
  const stripeFor = deps.stripe ?? ((key: string) => createStripeClient(key));
  return { description: DESCRIPTION, run: (context) => run(context, stripeFor) };
}

export const command: CliCommand = createBillingResetCustomerCommand();

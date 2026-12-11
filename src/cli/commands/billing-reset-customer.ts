// billing:reset-customer <shopId> [--live] (05 §Test; 01, righe 113-114; 00 R-DATI-5; note del piano di BIL-T07,
// decisione 4): azzera stripe_customer_id, stripe_subscription_id e open_checkout_session_id di un negozio solo se
// Stripe, interrogato con la chiave della modalità scelta (STRIPE_SECRET_KEY sk_test_ senza opzioni,
// STRIPE_LIVE_SECRET_KEY sk_live_ con --live; mai con CAMBIA), dà per spariti il cliente e l'abbonamento: il cliente
// con resource_missing (cancellato o di un'altra modalità) o restituito con deleted: true (il caso dei clienti dei test
// clock, che Stripe cancella dopo 30 giorni con il loro orologio); l'abbonamento assente nella riga, resource_missing o
// annullato (canceled, incomplete_expired). Altrimenti non tocca nulla e lo dice. Se azzera, scrive la riga di
// piattaforma billing_customer_reset nella stessa transazione.
// Codici d'uscita: 0 azzerato; 2 uso sbagliato o chiave non valida (nessuna chiamata a Stripe); 3 niente da azzerare,
// cliente o abbonamento ancora vivi su Stripe; 1 errore (per esempio Stripe non raggiungibile). Non stampa mai la
// chiave né il testo libero degli errori di Stripe.
import { isResourceMissing } from '@/server/billing/billing-stripe';
import { createStripeClient } from '@/server/billing/stripe-client';
import { billingShopTarget, resetBillingCustomer } from '@/server/db/billing-cli';
import { createOwnerConnection } from '@/server/db/owner-client';
import type { CliCommand, CliCommandContext } from '../run';

const DESCRIPTION = '<shopId> [--live] — riparte da zero con il cliente Stripe di un negozio (BIL-T07).';
const LIVE_FLAG = '--live';
const USAGE_EXIT_CODE = 2;
const NOTHING_EXIT_CODE = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FINAL_STATUSES: ReadonlySet<string> = new Set(['canceled', 'incomplete_expired']);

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

/** Vero se Stripe dà il cliente per sparito: resource_missing oppure cancellato (deleted: true). */
async function customerGone(stripe: ResetStripe, id: string): Promise<boolean> {
  try {
    return (await stripe.customers.retrieve(id)).deleted === true;
  } catch (error) {
    if (isResourceMissing(error)) return true;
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
    if (target === null || target.customerId === null) {
      io.out(`${name}: il negozio non ha un cliente Stripe da azzerare.`);
      return NOTHING_EXIT_CODE;
    }
    const stripe = stripeFor(key);
    let gone: boolean;
    try {
      gone =
        (await customerGone(stripe, target.customerId)) &&
        (target.subscriptionId === null || (await subscriptionGone(stripe, target.subscriptionId)));
    } catch (error) {
      io.err(`${name}: Stripe non ha risposto come atteso (${describe(error)}); non ho toccato nulla.`);
      return 1;
    }
    if (!gone) {
      io.out(`${name}: il cliente o l'abbonamento esistono ancora su Stripe: non ho toccato nulla.`);
      return NOTHING_EXIT_CODE;
    }
    const reset = await resetBillingCustomer(owner, shopId, {
      customerId: target.customerId,
      subscriptionId: target.subscriptionId,
    });
    if (!reset) {
      io.out(`${name}: la riga del negozio è cambiata nel frattempo: non ho toccato nulla, rilancia il comando.`);
      return NOTHING_EXIT_CODE;
    }
    io.out(`${name}: cliente e abbonamento Stripe azzerati per il negozio.`);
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

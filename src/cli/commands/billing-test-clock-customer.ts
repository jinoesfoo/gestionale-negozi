// billing:test-clock-customer <shopId> (05 §Test; 01, righe 113 e 126; 09 C08; note del piano di BIL-T07): crea in
// Stripe un test clock all'ora attuale e un cliente collegato (test_clock, metadata.shop_id), poi, in una transazione
// con il contesto del negozio, lo salva con billing_attach_checkout senza sessione e scrive la riga di piattaforma
// billing_test_clock_customer_created; il checkout successivo riusa quel cliente. Parte solo con
// STRIPE_TEST_CLOCK_SETUP=true e una STRIPE_SECRET_KEY sk_test_ senza CAMBIA (i test clock esistono solo nelle sandbox), e
// accetta solo un negozio is_test senza cliente Stripe, così non lega un cliente di prova a un negozio reale.
// Codici d'uscita: 0 riuscito; 2 uso sbagliato, interruttore spento o chiave non valida (nessuna chiamata a Stripe); 3
// negozio inesistente, non is_test o con un cliente (nessuna chiamata a Stripe); 1 errore di Stripe o del database. Se
// dopo la creazione del test clock un passo fallisce (Stripe rifiuta il cliente, oppure il salvataggio nel database non
// riesce), il comando cancella il clock, con il suo cliente, e dice se ci è riuscito: «il test clock <id> è stato
// cancellato» oppure «non sono riuscito a cancellare il test clock <id>: cancellalo a mano dal Dashboard della
// sandbox» (correzione 1 della quinta revisione). Un errore della cancellazione non copre quello che l'ha causata: sul
// salvataggio fallito l'errore del database lo stampa poi runCli, senza valori. Non stampa mai la chiave né il testo
// libero degli errori di Stripe.
import type Stripe from 'stripe';
import { createStripeClient } from '@/server/billing/stripe-client';
import { attachTestClockCustomer, billingShopTarget } from '@/server/db/billing-cli';
import { createOwnerConnection } from '@/server/db/owner-client';
import type { CliCommand, CliCommandContext } from '../run';

const DESCRIPTION =
  '<shopId> — crea un cliente Stripe con un orologio di prova per un negozio di prova (BIL-T07; solo con ' +
  'STRIPE_TEST_CLOCK_SETUP=true).';
const USAGE_EXIT_CODE = 2;
const NOT_ELIGIBLE_EXIT_CODE = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** I metodi di Stripe che servono al comando. */
export interface TestClockStripe {
  testHelpers: {
    testClocks: {
      create(params: Stripe.TestHelpers.TestClockCreateParams): PromiseLike<{ id: string }>;
      del(id: string): PromiseLike<unknown>;
    };
  };
  customers: { create(params: Stripe.CustomerCreateParams): PromiseLike<{ id: string }> };
}

export interface BillingTestClockCustomerDeps {
  /** Il client Stripe per la chiave data (i test lo sostituiscono). */
  stripe?: (key: string) => TestClockStripe;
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

/**
 * Cancella il test clock appena creato (con i clienti che ha), perché non resti su Stripe quando un passo successivo
 * fallisce; restituisce se la cancellazione è riuscita. L'errore di Stripe non si stampa (è testo libero).
 */
async function dropClock(stripe: TestClockStripe, clockId: string): Promise<boolean> {
  try {
    await stripe.testHelpers.testClocks.del(clockId);
    return true;
  } catch {
    return false;
  }
}

/** La fine del messaggio d'errore: l'esito della cancellazione del test clock. */
function clockOutcome(clockId: string, dropped: boolean): string {
  return dropped
    ? `il test clock ${clockId} è stato cancellato`
    : `non sono riuscito a cancellare il test clock ${clockId}: cancellalo a mano dal Dashboard della sandbox`;
}

async function run(
  { name, args, env, io }: CliCommandContext,
  stripeFor: (key: string) => TestClockStripe,
): Promise<number> {
  if (args.length !== 1 || !UUID.test(args[0]!)) {
    io.err(`Uso: ${name} <shopId>, con l'id (uuid) di un negozio di prova.`);
    return USAGE_EXIT_CODE;
  }
  const shopId = args[0]!.toLowerCase();
  if (env.STRIPE_TEST_CLOCK_SETUP !== true) {
    io.err(
      `${name}: STRIPE_TEST_CLOCK_SETUP non vale true: il comando crea test clock solo se l'interruttore è acceso.`,
    );
    return USAGE_EXIT_CODE;
  }
  const key = env.STRIPE_SECRET_KEY;
  if (key === undefined || !key.startsWith('sk_test_') || key.includes('CAMBIA')) {
    io.err(
      `${name}: STRIPE_SECRET_KEY manca, non comincia con sk_test_ oppure contiene ancora CAMBIA: i test clock esistono ` +
        'solo nelle sandbox di Stripe.',
    );
    return USAGE_EXIT_CODE;
  }

  const owner = createOwnerConnection(env.DATABASE_OWNER_URL);
  try {
    const target = await billingShopTarget(owner, shopId);
    if (target === null) {
      io.err(`${name}: il negozio non esiste.`);
      return NOT_ELIGIBLE_EXIT_CODE;
    }
    if (!target.isTest) {
      io.err(
        `${name}: il negozio non è di prova (is_test): un cliente con un test clock si lega solo a un negozio di prova.`,
      );
      return NOT_ELIGIBLE_EXIT_CODE;
    }
    if (target.customerId !== null) {
      io.err(`${name}: il negozio ha già un cliente Stripe; per ripartire usa prima billing:reset-customer.`);
      return NOT_ELIGIBLE_EXIT_CODE;
    }

    const stripe = stripeFor(key);
    let clockId: string;
    try {
      clockId = (
        await stripe.testHelpers.testClocks.create({
          frozen_time: Math.floor(Date.now() / 1000),
          name: `billing:test-clock-customer ${shopId}`,
        })
      ).id;
    } catch (error) {
      io.err(`${name}: Stripe ha rifiutato la richiesta (${describe(error)}).`);
      return 1;
    }
    let customerId: string;
    try {
      customerId = (await stripe.customers.create({ test_clock: clockId, metadata: { shop_id: shopId } })).id;
    } catch (error) {
      // Correzione 2 della revisione di BIL-T07: niente test clock orfani su Stripe.
      const dropped = await dropClock(stripe, clockId);
      io.err(`${name}: Stripe ha rifiutato la richiesta (${describe(error)}); ${clockOutcome(clockId, dropped)}.`);
      return 1;
    }
    try {
      await attachTestClockCustomer(owner, shopId, customerId, clockId);
    } catch (error) {
      // Correzione 1 della quinta revisione: l'esito del clock qui, l'errore del database (un DbError) da runCli.
      const dropped = await dropClock(stripe, clockId);
      io.err(`${name}: il salvataggio del cliente nel database è fallito; ${clockOutcome(clockId, dropped)}.`);
      throw error;
    }
    io.out(`Test clock: ${clockId}`);
    io.out(`Cliente Stripe: ${customerId}`);
    return 0;
  } finally {
    await owner.close().catch(() => undefined);
  }
}

/** Il comando, con il client Stripe dato (i test lo sostituiscono) o quello vero. */
export function createBillingTestClockCustomerCommand(deps: BillingTestClockCustomerDeps = {}): CliCommand {
  const stripeFor = deps.stripe ?? ((key: string) => createStripeClient(key));
  return { description: DESCRIPTION, run: (context) => run(context, stripeFor) };
}

export const command: CliCommand = createBillingTestClockCustomerCommand();

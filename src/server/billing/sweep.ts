// Il controllo orario `billing.sweep` (05 §Lavori periodici, BIL-011 e BIL-012; note del piano di BIL-T07, decisione 1).
// Non legge né scrive lo stato: per ogni negozio payment_failed o suspended (shops_in_billing_sweep(), 02) accoda
// billing.sync { customerId, force: true }, con la stessa coda e la stessa singletonKey delle altre sincronizzazioni
// (quindi mai in parallelo con un'altra dello stesso cliente), che ricalcola lo stato con l'ora attuale: la fine della
// tolleranza sospende il negozio (BIL-011), e la sincronizzazione legge e scrive lo stato con billing_state_for_update e
// billing_apply_state. Per un negozio sospeso da più di suspendedDaysBeforeClose giorni (platform_config) con un
// abbonamento, prima rilegge l'abbonamento da Stripe e lo annulla solo se è ancora di mancato pagamento (past_due,
// unpaid, paused): la sincronizzazione che segue lo trova annullato e chiude il negozio (BIL-012). Una rilettura con
// resource_missing o uno stato già finale (canceled, incomplete_expired) non hanno niente da annullare e contano come
// annullamento riuscito, come «già annullato» e resource_missing nell'annullamento (cancelSubscription); negli altri
// stati (active, trialing, incomplete: un pagamento arrivato e non ancora sincronizzato) non lo annulla e lo scrive nel
// log, senza id, e la sincronizzazione riporta il negozio allo stato giusto (correzione 4 della terza revisione di
// BIL-T07: senza la rilettura il giro annullava un abbonamento appena pagato). Un negozio senza cliente Stripe non ha
// nulla da sincronizzare: si conta, e il lavoro scrive nel log quanti sono, senza id (correzione 5). Una rilettura o un
// annullamento non riusciti non fermano gli altri negozi: quel negozio non si accoda (riprova il giro successivo), e
// alla fine il lavoro termina con errore, con nel log solo tipo e codice dell'errore di Stripe (00 §4.2).
import {
  type BillingSweepRow,
  shopsInBillingSweep,
  suspendedDaysBeforeClose as readSuspendedDaysBeforeClose,
} from '@/server/db/billing-sweep';
import { type BillingStripe, isResourceMissing } from './billing-stripe';
import { cancelSubscription } from './sync';
import { type BillingSyncSender, enqueueBillingSync } from './sync-queue';

export type { BillingSweepRow };

const DAY_MS = 24 * 60 * 60 * 1000;

/** Gli stati di un abbonamento ancora di mancato pagamento: solo questi si annullano. */
const UNPAID_STATUSES: ReadonlySet<string> = new Set(['past_due', 'unpaid', 'paused']);
/** Gli stati finali di un abbonamento: niente da annullare. */
const FINAL_STATUSES: ReadonlySet<string> = new Set(['canceled', 'incomplete_expired']);

export interface BillingSweepDeps {
  stripe: Pick<BillingStripe, 'subscriptions'>;
  boss: BillingSyncSender;
  now?: () => Date;
  /** Le righe da controllare; senza, quelle di shops_in_billing_sweep(). */
  rows?: () => Promise<readonly BillingSweepRow[]>;
  /** I giorni di sospensione prima della chiusura; senza, quelli di platform_config. */
  suspendedDaysBeforeClose?: () => Promise<number>;
}

export interface BillingSweepResult {
  /** Le sincronizzazioni forzate accodate. */
  enqueued: number;
  /** Gli abbonamenti annullati su Stripe (anche già annullati o spariti). */
  canceled: number;
  /** Le righe senza cliente Stripe. */
  skipped: number;
}

/** Tipo e codice di un errore, solo se fatti di lettere, cifre e «_» (per il log). */
function describe(error: unknown): string {
  const { type, code } = (typeof error === 'object' && error !== null ? error : {}) as {
    type?: unknown;
    code?: unknown;
  };
  const parts = [type, code].filter((part) => typeof part === 'string' && /^[A-Za-z0-9_]+$/.test(part));
  return parts.length === 0 ? 'errore' : parts.join(', ');
}

/**
 * Rilegge l'abbonamento e lo annulla solo se è ancora di mancato pagamento. Restituisce null se è annullato adesso, se
 * era già finale o se non c'è più (resource_missing); altrimenti lo stato in cui l'ha trovato, che non si annulla. Un
 * altro errore di Stripe si propaga.
 */
async function cancelIfStillUnpaid(
  stripe: Pick<BillingStripe, 'subscriptions'>,
  subscriptionId: string,
): Promise<string | null> {
  let status: string;
  try {
    status = (await stripe.subscriptions.retrieve(subscriptionId)).status;
  } catch (error) {
    if (isResourceMissing(error)) return null;
    throw error;
  }
  if (FINAL_STATUSES.has(status)) return null;
  if (!UNPAID_STATUSES.has(status)) return status;
  await cancelSubscription(stripe, subscriptionId);
  return null;
}

export async function runBillingSweep(deps: BillingSweepDeps): Promise<BillingSweepResult> {
  const now = (deps.now ?? (() => new Date()))();
  const rows = await (deps.rows ?? shopsInBillingSweep)();
  const closeAfterDays = await (deps.suspendedDaysBeforeClose ?? readSuspendedDaysBeforeClose)();
  const limit = now.getTime() - closeAfterDays * DAY_MS;
  const result: BillingSweepResult = { enqueued: 0, canceled: 0, skipped: 0 };
  let failures = 0;

  for (const row of rows) {
    if (row.stripeCustomerId === null) {
      result.skipped += 1;
      continue;
    }
    if (row.suspendedAt !== null && row.suspendedAt.getTime() < limit && row.stripeSubscriptionId !== null) {
      try {
        const kept = await cancelIfStillUnpaid(deps.stripe, row.stripeSubscriptionId);
        if (kept === null) result.canceled += 1;
        else {
          const status = /^[a-z_]+$/.test(kept) ? kept : 'sconosciuto';
          console.warn(
            `billing.sweep: un negozio sospeso oltre il limite ha l'abbonamento di nuovo in stato ${status} su ` +
              'Stripe: non annullato, la sincronizzazione aggiorna lo stato.',
          );
        }
      } catch (error) {
        failures += 1;
        console.error(`billing.sweep: annullamento non riuscito di un negozio sospeso (${describe(error)}).`);
        continue;
      }
    }
    await enqueueBillingSync(deps.boss, row.stripeCustomerId, { force: true });
    result.enqueued += 1;
  }

  if (result.skipped > 0) {
    const shopsText =
      result.skipped === 1 ? '1 negozio in tolleranza o sospeso' : `${result.skipped} negozi in tolleranza o sospesi`;
    console.warn(`billing.sweep: ${shopsText} senza cliente Stripe: nessuna sincronizzazione.`);
  }
  if (failures > 0) {
    const failuresText = failures === 1 ? '1 annullamento non riuscito' : `${failures} annullamenti non riusciti`;
    throw new Error(`billing.sweep: ${failuresText}; il giro successivo riprova.`);
  }
  return result;
}

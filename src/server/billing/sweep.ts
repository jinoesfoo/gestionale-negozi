// Il controllo orario `billing.sweep` (05 §Lavori periodici, BIL-011 e BIL-012; note del piano di BIL-T07, decisione 1).
// Non legge né scrive lo stato: per ogni negozio payment_failed o suspended (shops_in_billing_sweep(), 02) accoda
// billing.sync { customerId, force: true }, con la stessa coda e la stessa singletonKey delle altre sincronizzazioni
// (quindi mai in parallelo con un'altra dello stesso cliente), che ricalcola lo stato con l'ora attuale: la fine della
// tolleranza sospende il negozio (BIL-011), e la sincronizzazione legge e scrive lo stato con billing_state_for_update e
// billing_apply_state. Per un negozio sospeso da più di suspendedDaysBeforeClose giorni (platform_config) con un
// abbonamento, prima annulla l'abbonamento su Stripe («già annullato» e resource_missing contano come riuscita): la
// sincronizzazione che segue lo trova annullato e chiude il negozio (BIL-012). Un negozio senza cliente Stripe non ha
// nulla da sincronizzare: si conta, e basta. Un annullamento non riuscito non ferma gli altri negozi: quel negozio non
// si accoda (riprova il giro successivo), e alla fine il lavoro termina con errore, con nel log solo tipo e codice
// dell'errore di Stripe (00 §4.2).
import {
  type BillingSweepRow,
  shopsInBillingSweep,
  suspendedDaysBeforeClose as readSuspendedDaysBeforeClose,
} from '@/server/db/billing-sweep';
import type { BillingStripe } from './billing-stripe';
import { cancelSubscription } from './sync';
import { type BillingSyncSender, enqueueBillingSync } from './sync-queue';

export type { BillingSweepRow };

const DAY_MS = 24 * 60 * 60 * 1000;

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
        await cancelSubscription(deps.stripe, row.stripeSubscriptionId);
        result.canceled += 1;
      } catch (error) {
        failures += 1;
        console.error(`billing.sweep: annullamento non riuscito di un negozio sospeso (${describe(error)}).`);
        continue;
      }
    }
    await enqueueBillingSync(deps.boss, row.stripeCustomerId, { force: true });
    result.enqueued += 1;
  }

  if (failures > 0) {
    throw new Error(`billing.sweep: ${failures} annullamenti non riusciti; il giro successivo riprova.`);
  }
  return result;
}

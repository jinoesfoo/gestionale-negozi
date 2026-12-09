// computeBillingState, la funzione pura dello stato di fatturazione del negozio (05 §`computeBillingState`, BIL-008;
// nota «Codice» del piano di BIL-T05). Le righe della tabella si valutano in ordine e vince la prima che corrisponde.
// `now` e `graceDays` arrivano dagli ingressi (00 §5: il tempo valutato in JavaScript usa l'orologio iniettato).
// `currentStatus` è lo stato salvato del negozio e serve agli effetti di transizione, con le date uguali a `now`:
// entrando in payment_failed si imposta grace_started_at (anche quando la riga 5 lo trova nullo, perché la tolleranza
// parte ora); tornando ad active, oppure passando da payment_failed o suspended a trial o payment_processing (il
// fallimento non è più in sospeso: correzione 3 della revisione di BIL-T05), si azzerano grace_started_at, suspended_at
// e failure_reminder_sent_at (BIL-014); entrando in suspended si imposta suspended_at; entrando in closed si imposta
// closed_at. Una chiave assente vuol dire «invariata». Su un negozio closed billing_apply_state non cambia comunque lo
// stato.

export const SHOP_BILLING_STATUSES = [
  'trial',
  'active',
  'payment_processing',
  'payment_failed',
  'suspended',
  'closed',
] as const;

export type ShopBillingStatus = (typeof SHOP_BILLING_STATUSES)[number];

/** Gli stati di un abbonamento Stripe che la tabella conosce. */
const SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set([
  'incomplete',
  'incomplete_expired',
  'trialing',
  'active',
  'past_due',
  'canceled',
  'unpaid',
  'paused',
]);

const DAY_MS = 24 * 60 * 60 * 1000;

/** Gli stati di un fallimento in sospeso, e quelli in cui si arriva quando il fallimento non è più in sospeso. */
const FAILURE_STATUSES: ReadonlySet<ShopBillingStatus> = new Set(['payment_failed', 'suspended']);
const RECOVERED_STATUSES: ReadonlySet<ShopBillingStatus> = new Set(['trial', 'payment_processing']);

export interface BillingStateInput {
  /** L'abbonamento scelto al passo 2, o null; endedAt è `ended_at` (la fine vera, mai `canceled_at`). */
  sub: { status: string; endedAt: Date | null } | null;
  lastPaidAt: Date | null;
  lastFailedAt: Date | null;
  /** Dalla sola rilettura di Stripe (ultima fattura con un pagamento in elaborazione). */
  processing: boolean;
  graceStartedAt: Date | null;
  suspendedAt: Date | null;
  /** shops.reopened_at, scritta solo da admin_reopen_shop. */
  reopenedAt: Date | null;
  currentStatus: ShopBillingStatus;
  now: Date;
  graceDays: number;
}

export interface BillingTransition {
  graceStartedAt?: Date | null;
  suspendedAt?: Date | null;
  closedAt?: Date | null;
  failureReminderSentAt?: Date | null;
}

export type BillingStateRow = '1' | '2' | '2b' | '3' | '4' | '5' | '6' | '7' | '8';

export interface BillingStateResult {
  state: ShopBillingStatus;
  row: BillingStateRow;
  transition: BillingTransition;
}

function chooseRow(input: BillingStateInput): { row: BillingStateRow; state: ShopBillingStatus } {
  const { sub } = input;
  if (sub !== null && !SUBSCRIPTION_STATUSES.has(sub.status)) {
    throw new Error(`Stato dell'abbonamento Stripe sconosciuto: «${sub.status}».`);
  }
  if (sub === null || sub.status === 'incomplete_expired') return { row: '1', state: 'trial' };
  if (sub.status === 'canceled') {
    const endedAfterReopen =
      input.reopenedAt === null || (sub.endedAt !== null && sub.endedAt.getTime() > input.reopenedAt.getTime());
    return endedAfterReopen ? { row: '2', state: 'closed' } : { row: '2b', state: 'trial' };
  }
  if (sub.status === 'unpaid' || sub.status === 'paused') return { row: '3', state: 'suspended' };
  const failurePending =
    input.lastFailedAt !== null &&
    (input.lastPaidAt === null || input.lastFailedAt.getTime() > input.lastPaidAt.getTime());
  if (failurePending || sub.status === 'past_due') {
    const graceStart = input.graceStartedAt ?? input.now;
    const expired = graceStart.getTime() + input.graceDays * DAY_MS <= input.now.getTime();
    return expired ? { row: '4', state: 'suspended' } : { row: '5', state: 'payment_failed' };
  }
  if (input.processing) return { row: '6', state: 'payment_processing' };
  if (sub.status === 'active' || sub.status === 'trialing') return { row: '7', state: 'active' };
  return { row: '8', state: 'trial' };
}

/** Lo stato del negozio, la riga della tabella che lo dà e gli effetti di transizione. */
export function computeBillingState(input: BillingStateInput): BillingStateResult {
  const { row, state } = chooseRow(input);
  const transition: BillingTransition = {};
  if (state === 'payment_failed' && input.graceStartedAt === null) transition.graceStartedAt = input.now;
  if (state !== input.currentStatus) {
    const recovered = RECOVERED_STATUSES.has(state) && FAILURE_STATUSES.has(input.currentStatus);
    if (state === 'active' || recovered) {
      transition.graceStartedAt = null;
      transition.suspendedAt = null;
      transition.failureReminderSentAt = null;
    } else if (state === 'suspended') {
      transition.suspendedAt = input.now;
    } else if (state === 'closed') {
      transition.closedAt = input.now;
    }
  }
  return { state, row, transition };
}

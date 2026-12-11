// La tolleranza vista dal banner del gestionale e dal secondo avviso ai titolari (05 BIL-010, BIL-011 e §Lavori
// periodici; note del piano di BIL-T07, «Scelte del piano»). Funzioni pure, con `now` dal chiamante (00 §5).
// - suspensionDate: la fine della tolleranza, grace_started_at + graceDays giorni (05 §`computeBillingState`, riga 4).
// - failureReminderDue: il secondo avviso (BIL-010, «2 giorni prima della sospensione») è dovuto se il negozio è o resta
//   in payment_failed, la tolleranza è partita, l'avviso non è ancora riservato e mancano 2 giorni o meno.
// - billingNotice: il contenuto del banner: in payment_failed la data di sospensione e i giorni rimasti (per eccesso,
//   mai sotto zero: a tolleranza scaduta la sospensione arriva con il giro orario di billing.sweep), in suspended il
//   solo stato, negli altri stati nessun banner.

const DAY_MS = 24 * 60 * 60 * 1000;

/** BIL-010: il secondo avviso parte quando mancano al più questi giorni alla sospensione. */
export const FAILURE_REMINDER_DAYS_BEFORE = 2;

/** La data in cui la tolleranza finisce. */
export function suspensionDate(graceStartedAt: Date, graceDays: number): Date {
  return new Date(graceStartedAt.getTime() + graceDays * DAY_MS);
}

export interface FailureReminderInput {
  /** Lo stato del negozio dopo il calcolo. */
  status: string;
  graceStartedAt: Date | null;
  graceDays: number;
  /** shops.failure_reminder_sent_at: l'avviso già riservato. */
  reminderSentAt: Date | null;
  now: Date;
}

/** Vero se il secondo avviso prima della sospensione è dovuto adesso. */
export function failureReminderDue(input: FailureReminderInput): boolean {
  if (input.status !== 'payment_failed' || input.graceStartedAt === null || input.reminderSentAt !== null) return false;
  const left = suspensionDate(input.graceStartedAt, input.graceDays).getTime() - input.now.getTime();
  return left <= FAILURE_REMINDER_DAYS_BEFORE * DAY_MS;
}

export type BillingNotice = { kind: 'payment_failed'; suspendsAt: Date; daysLeft: number } | { kind: 'suspended' };

export interface BillingNoticeInput {
  status: string;
  graceStartedAt: Date | null;
  graceDays: number;
  now: Date;
}

/** Il contenuto del banner per lo stato del negozio, oppure null se non serve. */
export function billingNotice(input: BillingNoticeInput): BillingNotice | null {
  if (input.status === 'suspended') return { kind: 'suspended' };
  if (input.status !== 'payment_failed') return null;
  const suspendsAt = suspensionDate(input.graceStartedAt ?? input.now, input.graceDays);
  const daysLeft = Math.max(0, Math.ceil((suspendsAt.getTime() - input.now.getTime()) / DAY_MS));
  return { kind: 'payment_failed', suspendsAt, daysLeft };
}

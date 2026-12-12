// La tolleranza vista dal banner del gestionale e dal secondo avviso ai titolari (05 BIL-010, BIL-011 e §Lavori
// periodici; note del piano di BIL-T07, «Scelte del piano»). Funzioni pure, con `now` dal chiamante (00 §5).
// - suspensionDate: la fine della tolleranza, grace_started_at + graceDays giorni (05 §`computeBillingState`, riga 4).
// - failureReminderDue: il secondo avviso (BIL-010, «2 giorni prima della sospensione») è dovuto se il negozio è o resta
//   in payment_failed, la tolleranza è partita, l'avviso non è ancora riservato e mancano 2 giorni o meno.
// - billingNotice: il contenuto del banner: in payment_failed la data di sospensione e i giorni rimasti, cioè i giorni
//   di calendario nel fuso di Roma fra oggi e la data mostrata (0 «oggi», mai sotto zero: a tolleranza scaduta la
//   sospensione arriva con il giro orario di billing.sweep), così il numero non contraddice la data (correzione 1 della
//   terza revisione di BIL-T07); in suspended il solo stato, negli altri stati nessun banner.
// - writableWhileSuspended: la frase sui moduli che restano usabili da sospeso (04 MOD-006), con i nomi del registro dei
//   moduli per i codici di platform.suspendedWritableModules (correzione 2 della seconda revisione).
// - modulesWhileSuspended: la frase intera che usano il banner e le email: con almeno un modulo quella di
//   writableWhileSuspended e «, gli altri moduli sono in sola lettura», senza moduli «tutti i moduli sono in sola
//   lettura». Parla solo dei moduli, perché da sospeso le pagine del negozio restano scrivibili (correzione 7 della
//   terza revisione).
// - ownerBillingEmailFor: l'email ai titolari che billing.sync accoda dopo il commit, e se la sincronizzazione prenota
//   il secondo avviso (05 §Lavoro `billing.sync`, passo 6; correzione 2 della quinta revisione, 00 §5: prima era una
//   catena di if in sync.ts). Un modello per sincronizzazione, il primo che vale, in ordine: nessuno da closed (scelta
//   A); payment-failed entrando in payment_failed; payment-failed-reminder, con la prenotazione, se il negozio resta in
//   payment_failed e failureReminderDue è vera; shop-suspended entrando in suspended; payment-restored tornando ad
//   active da payment_failed o suspended. Entrando in payment_failed a 2 giorni o meno dalla sospensione parte solo
//   payment-failed, che dice già la data, e l'avviso alla sincronizzazione dopo (scelta B); tornando ad active da
//   trial (il primo pagamento) o da payment_processing nessuna email (correzione 1 della quarta revisione e scelta C).
// Il modulo non importa il database: da state.ts prende solo il tipo degli stati.
import { platform } from '@/config/platform';
import { MODULES } from '@/modules/registry';
import type { ShopBillingStatus } from './state';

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

/** L'email da mandare ai titolari dopo una sincronizzazione (la accoda sendOwnerBillingEmail, owner-emails.ts). */
export type OwnerBillingEmail =
  | { template: 'payment-failed' | 'payment-failed-reminder'; suspendsAt: Date }
  | { template: 'shop-suspended' | 'payment-restored' };

export interface OwnerBillingEmailInput {
  /** Lo stato salvato del negozio, prima della sincronizzazione. */
  from: ShopBillingStatus;
  /** Lo stato finale: closed per un negozio closed, mai la riga grezza di computeBillingState. */
  to: ShopBillingStatus;
  /** grace_started_at dopo gli effetti di transizione. */
  graceStartedAt: Date | null;
  graceDays: number;
  /** shops.failure_reminder_sent_at salvato: il secondo avviso già prenotato. */
  reminderSentAt: Date | null;
  now: Date;
}

export interface OwnerBillingEmailChoice {
  email: OwnerBillingEmail | null;
  /** Vero se la sincronizzazione deve scrivere failure_reminder_sent_at = now nella transizione. */
  reserveReminder: boolean;
}

/** L'email ai titolari per il passaggio da `from` a `to`, e se prenotare il secondo avviso. */
export function ownerBillingEmailFor(input: OwnerBillingEmailInput): OwnerBillingEmailChoice {
  const { from, to, graceStartedAt, graceDays, reminderSentAt, now } = input;
  if (from === 'closed') return { email: null, reserveReminder: false };
  const suspendsAt = suspensionDate(graceStartedAt ?? now, graceDays);
  if (to === 'payment_failed' && from !== 'payment_failed') {
    return { email: { template: 'payment-failed', suspendsAt }, reserveReminder: false };
  }
  if (from === 'payment_failed' && failureReminderDue({ status: to, graceStartedAt, graceDays, reminderSentAt, now })) {
    return { email: { template: 'payment-failed-reminder', suspendsAt }, reserveReminder: true };
  }
  if (to === 'suspended' && from !== 'suspended') {
    return { email: { template: 'shop-suspended' }, reserveReminder: false };
  }
  if (to === 'active' && (from === 'payment_failed' || from === 'suspended')) {
    return { email: { template: 'payment-restored' }, reserveReminder: false };
  }
  return { email: null, reserveReminder: false };
}

export type BillingNotice = { kind: 'payment_failed'; suspendsAt: Date; daysLeft: number } | { kind: 'suspended' };

export interface BillingNoticeInput {
  status: string;
  graceStartedAt: Date | null;
  graceDays: number;
  now: Date;
}

/** Il giorno di calendario nel fuso di Roma, come anno-mese-giorno (la forma di en-CA). */
const ROME_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Rome',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Il numero del giorno di calendario di Roma della data: giorni dal 1/1/1970, contati sulle mezzanotti UTC. */
function romeDayNumber(date: Date): number {
  const [year, month, day] = ROME_DAY.format(date).split('-').map(Number);
  return Math.round(Date.UTC(year!, month! - 1, day!) / DAY_MS);
}

/** Il contenuto del banner per lo stato del negozio, oppure null se non serve. */
export function billingNotice(input: BillingNoticeInput): BillingNotice | null {
  if (input.status === 'suspended') return { kind: 'suspended' };
  if (input.status !== 'payment_failed') return null;
  const suspendsAt = suspensionDate(input.graceStartedAt ?? input.now, input.graceDays);
  const daysLeft = Math.max(0, romeDayNumber(suspendsAt) - romeDayNumber(input.now));
  return { kind: 'payment_failed', suspendsAt, daysLeft };
}

/** Il tempo della frase: presente per il banner e l'email della sospensione, futuro per il secondo avviso. */
export type WritableTense = 'present' | 'future';

/** I nomi dei moduli nell'ordine dei codici; un codice assente dal registro compare con il codice. */
function moduleNames(codes: readonly string[], modules: readonly { code: string; name: string }[]): string[] {
  return codes.map((code) => modules.find((module_) => module_.code === code)?.name ?? code);
}

/** «A», «A e B», «A, B e C». */
function joinNames(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} e ${names.at(-1)}`;
}

/**
 * La frase sui moduli che restano usabili da sospeso (MOD-006): «resta usabile solo il modulo Cassa», «restano usabili
 * solo i moduli Cassa e Sospesi», al futuro «resterà…» e «resteranno…»; senza moduli «nessun modulo resta usabile».
 */
export function writableWhileSuspended(
  tense: WritableTense,
  codes: readonly string[] = platform.suspendedWritableModules,
  modules: readonly { code: string; name: string }[] = MODULES,
): string {
  const names = moduleNames(codes, modules);
  const future = tense === 'future';
  if (names.length === 0) return `nessun modulo ${future ? 'resterà' : 'resta'} usabile`;
  if (names.length === 1) return `${future ? 'resterà' : 'resta'} usabile solo il modulo ${names[0]}`;
  return `${future ? 'resteranno' : 'restano'} usabili solo i moduli ${joinNames(names)}`;
}

/**
 * La frase intera sui moduli da sospeso, per il banner e le email: «resta usabile solo il modulo Cassa, gli altri
 * moduli sono in sola lettura» (al futuro «resterà…, gli altri moduli saranno in sola lettura»); senza moduli «tutti i
 * moduli sono in sola lettura» (al futuro «saranno»).
 */
export function modulesWhileSuspended(
  tense: WritableTense,
  codes: readonly string[] = platform.suspendedWritableModules,
  modules: readonly { code: string; name: string }[] = MODULES,
): string {
  const verb = tense === 'future' ? 'saranno' : 'sono';
  if (codes.length === 0) return `tutti i moduli ${verb} in sola lettura`;
  return `${writableWhileSuspended(tense, codes, modules)}, gli altri moduli ${verb} in sola lettura`;
}

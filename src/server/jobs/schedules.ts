// L'elenco delle pianificazioni dei lavori (05 §Lavori periodici; 07 ADM-013 e §jobs:send; ADM-T03, note (7) e (8) del
// piano e (e) della fase test). Una voce per ogni schedule() del registro (registry.ts), nell'ordine in cui le
// registra, con coda, orario e opzioni: il registro le legge da qui, insieme al work() di ciascuna, e il comando
// jobs:send (src/cli/commands/jobs-send.ts) accoda a mano solo le code di questo elenco, con le opzioni d'invio di
// manualSendOptions. Tutti gli orari sono nel fuso di Roma. retryLimit 0 dove un secondo tentativo immediato non
// servirebbe o nasconderebbe il fallimento (vedi i commenti del registro); senza, valgono i tentativi della coda.
// OPS-T08 aggiunge in fondo exports.cleanup (4:10) e audit.redactIps (4:20), con i tentativi della coda (08 OPS-031 e
// OPS-023; note del piano, decisioni 7 e 8): da allora jobs:send le accoda a mano.
import { AUDIT_REDACT_IPS_CRON, AUDIT_REDACT_IPS_QUEUE } from './audit-redact-ips';
import { BILLING_EVENTS_RETRY_CRON, BILLING_EVENTS_RETRY_QUEUE } from './billing-events-retry';
import { BILLING_SWEEP_CRON, BILLING_SWEEP_QUEUE } from './billing-sweep';
import { CLEANUP_LOGIN_FAILURES_CRON, CLEANUP_LOGIN_FAILURES_QUEUE } from './cleanup-login-failures';
import { EXPORTS_CLEANUP_CRON, EXPORTS_CLEANUP_QUEUE } from './exports-cleanup';
import { INVOICING_POLL_STATUS_CRON, INVOICING_POLL_STATUS_QUEUE } from './invoicing-poll-status';
import { SHOPS_CLOSE_INACTIVE_CRON, SHOPS_CLOSE_INACTIVE_QUEUE } from './shops-close-inactive';
import { SHOPS_PURGE_CRON, SHOPS_PURGE_QUEUE } from './shops-purge';
import { TRIAL_REMINDERS_CRON, TRIAL_REMINDERS_QUEUE } from './trial-reminders';

/** Il fuso di tutte le pianificazioni (05 §Lavori periodici). */
export const JOBS_TIME_ZONE = 'Europe/Rome';

/** Le opzioni di schedule(): il fuso e, se c'è, il numero di nuovi tentativi. */
export interface JobScheduleOptions {
  readonly tz: string;
  readonly retryLimit?: number;
}

/** Una pianificazione: la coda, l'orario cron e le opzioni. */
export interface JobSchedule {
  readonly queue: string;
  readonly cron: string;
  readonly options: JobScheduleOptions;
}

/** Le opzioni d'invio di un lavoro accodato a mano: il solo retryLimit della pianificazione, se c'è. */
export interface ManualSendOptions {
  retryLimit?: number;
}

function entry(queue: string, cron: string, options: JobScheduleOptions): JobSchedule {
  return Object.freeze({ queue, cron, options: Object.freeze({ ...options }) });
}

/** Le pianificazioni del registro, nell'ordine delle sue schedule(). */
export const JOB_SCHEDULES: readonly JobSchedule[] = Object.freeze([
  // La pulizia dei tentativi di accesso falliti (03 ACC-004, ACC-008), ogni giorno alle 4:30.
  entry(CLEANUP_LOGIN_FAILURES_QUEUE, CLEANUP_LOGIN_FAILURES_CRON, { tz: JOBS_TIME_ZONE }),
  // I promemoria delle prove (04 MOD-008), ogni giorno alle 9:00, senza nuovi tentativi.
  entry(TRIAL_REMINDERS_QUEUE, TRIAL_REMINDERS_CRON, { tz: JOBS_TIME_ZONE, retryLimit: 0 }),
  // Il controllo degli eventi Stripe non elaborati (05 BIL-006), ogni 5 minuti.
  entry(BILLING_EVENTS_RETRY_QUEUE, BILLING_EVENTS_RETRY_CRON, { tz: JOBS_TIME_ZONE }),
  // Il controllo orario dei negozi in tolleranza o sospesi (05 BIL-011), senza nuovi tentativi.
  entry(BILLING_SWEEP_QUEUE, BILLING_SWEEP_CRON, { tz: JOBS_TIME_ZONE, retryLimit: 0 }),
  // La cancellazione dei negozi chiusi (05 BIL-013), ogni giorno alle 3:00, senza nuovi tentativi.
  entry(SHOPS_PURGE_QUEUE, SHOPS_PURGE_CRON, { tz: JOBS_TIME_ZONE, retryLimit: 0 }),
  // La chiusura dei negozi in prova inattivi (07 ADM-013), ogni giorno alle 8:00, senza nuovi tentativi.
  entry(SHOPS_CLOSE_INACTIVE_QUEUE, SHOPS_CLOSE_INACTIVE_CRON, { tz: JOBS_TIME_ZONE, retryLimit: 0 }),
  // Il controllo degli stati delle fatture elettroniche (05 BIL-016), ogni ora al minuto 20, senza nuovi tentativi.
  entry(INVOICING_POLL_STATUS_QUEUE, INVOICING_POLL_STATUS_CRON, { tz: JOBS_TIME_ZONE, retryLimit: 0 }),
  // La pulizia delle esportazioni scadute o bloccate (08 OPS-031), ogni giorno alle 4:10: ripeterla è innocuo.
  entry(EXPORTS_CLEANUP_QUEUE, EXPORTS_CLEANUP_CRON, { tz: JOBS_TIME_ZONE }),
  // L'azzeramento degli IP del registro più vecchi di 90 giorni (08 OPS-023), ogni giorno alle 4:20: ripeterlo è
  // innocuo.
  entry(AUDIT_REDACT_IPS_QUEUE, AUDIT_REDACT_IPS_CRON, { tz: JOBS_TIME_ZONE }),
]);

/**
 * Le code pianificate che non si accodano a mano: shops.purge, perché la cancellazione dei negozi non si lancia a mano
 * (nota di BIL-T09 in 05).
 */
const NOT_MANUAL: ReadonlySet<string> = new Set([SHOPS_PURGE_QUEUE]);

/** La pianificazione della coda, oppure undefined se la coda non è pianificata. */
export function jobSchedule(queue: string): JobSchedule | undefined {
  return JOB_SCHEDULES.find((schedule) => schedule.queue === queue);
}

/**
 * Le opzioni d'invio di un lavoro accodato a mano nella coda (jobs:send): il solo retryLimit della sua pianificazione,
 * se c'è, altrimenti un oggetto vuoto (il fuso non serve a send()). null se la coda non è pianificata (le code che
 * vogliono dati, come exports.build, e i nomi che non sono code) o se è shops.purge.
 */
export function manualSendOptions(queue: string): ManualSendOptions | null {
  if (NOT_MANUAL.has(queue)) return null;
  const schedule = jobSchedule(queue);
  if (schedule === undefined) return null;
  return schedule.options.retryLimit === undefined ? {} : { retryLimit: schedule.options.retryLimit };
}

// Registro dei lavori del worker (01 FON-T10, specs/README.md): ogni lavoro ha il suo file in src/server/jobs/ e si
// registra qui, non in src/worker.ts. Ogni compito che scrive il gestore di un lavoro periodico registra **insieme** a
// work() la sua pianificazione (schedule() con tz 'Europe/Rome' e l'orario di 05 §Lavori periodici), così non esiste mai
// una pianificazione senza gestore né un gestore senza pianificazione. Le code le crea prima ensureQueues(): pg-boss 12
// pianifica solo su una coda che esiste. FON-T10 registra `email.send`, senza pianificazione; ACC-T04 registra dopo
// `auth.cleanupLoginFailures`, ogni giorno alle 4:30 (03 ACC-004 e ACC-008); MOD-T02 registra dopo
// `modules.trialReminders`, ogni giorno alle 9:00 (04 MOD-008), che accoda le email con send() della stessa istanza.
// BIL-T05 registra dopo `billing.sync` (senza pianificazione: lo accodano il webhook, billing.events.retry e le azioni
// che cambiano l'abbonamento) e `billing.events.retry`, ogni 5 minuti (05 §Lavori periodici); tutti e due accodano avvisi
// e sincronizzazioni con send() della stessa istanza. billing.sync usa i predefiniti di work() (batchSize 1,
// localConcurrency 1): con un solo processo worker due sincronizzazioni dello stesso cliente non girano mai insieme
// (05, nota della riga 120; decisione 5 del piano di BIL-T05). BIL-T07 registra dopo `billing.sweep`, ogni ora al
// minuto 0, che accoda le sincronizzazioni forzate con send() della stessa istanza. BIL-T09 registra dopo
// `shops.purge`, ogni giorno alle 3:00, senza nuovi tentativi (05 BIL-013), che accoda gli avvisi con send() della
// stessa istanza. BIL-T11 registra per ultimi `invoicing.sdi`, senza pianificazione (lo accodano billing.sync,
// invoicing.pollStatus e il pannello), un lavoro alla volta, e `invoicing.pollStatus`, ogni ora al minuto 20, senza
// nuovi tentativi (05 BIL-016 e §Lavori periodici); tutti e due accodano con send() della stessa istanza. ADM-T03
// registra `shops.closeInactiveTrials` subito dopo shops.purge, ogni giorno alle 8:00, senza nuovi tentativi (07
// ADM-013), che accoda le email ai titolari con send() della stessa istanza. Da ADM-T03 orari e opzioni delle
// pianificazioni stanno in schedules.ts (JOB_SCHEDULES), che legge anche il comando jobs:send: qui ogni schedule() li
// prende da lì, accanto al work() della sua coda. OPS-T08 registra per ultimi `exports.build`, senza pianificazione (lo
// accoda la richiesta dell'esportazione), con includeMetadata per sapere se un lavoro è all'ultimo tentativo, e che
// accoda le email con send() della stessa istanza; `exports.cleanup`, ogni giorno alle 4:10, e `audit.redactIps`, ogni
// giorno alle 4:20, tutti e due con i tentativi della coda (08 OPS-023, OPS-030, OPS-031; note del piano, decisioni 6,
// 7 e 8).
import type { JobWithMetadata, PgBoss } from 'pg-boss';
import type { BillingSyncJobData } from '@/server/billing/sync-queue';
import { EMAIL_SEND_QUEUE, type EmailJobData, type JobSender } from '@/server/email/enqueue';
import type { InvoicingSdiJobData } from '@/server/invoicing/queue';
import { AUDIT_REDACT_IPS_QUEUE, auditRedactIpsJob } from './audit-redact-ips';
import { BILLING_EVENTS_RETRY_QUEUE, billingEventsRetryJob } from './billing-events-retry';
import { BILLING_SWEEP_QUEUE, billingSweepJob } from './billing-sweep';
import { BILLING_SYNC_QUEUE, billingSyncJob } from './billing-sync';
import { CLEANUP_LOGIN_FAILURES_QUEUE, cleanupLoginFailures } from './cleanup-login-failures';
import { createEmailSendHandler, type EmailSendDeps } from './email-send';
import { exportsBuildJob } from './exports-build';
import { EXPORTS_CLEANUP_QUEUE, exportsCleanupJob } from './exports-cleanup';
import { INVOICING_POLL_STATUS_QUEUE, invoicingPollStatusJob } from './invoicing-poll-status';
import { INVOICING_SDI_QUEUE, invoicingSdiJob } from './invoicing-sdi';
import { jobSchedule } from './schedules';
import { SHOPS_CLOSE_INACTIVE_QUEUE, shopsCloseInactiveJob } from './shops-close-inactive';
import { SHOPS_PURGE_QUEUE, shopsPurgeJob } from './shops-purge';
import { TRIAL_REMINDERS_QUEUE, sendTrialReminders } from './trial-reminders';

export { JOBS_TIME_ZONE } from './schedules';

export type JobDeps = EmailSendDeps;

/** La coda della costruzione delle esportazioni (la crea ensureQueues; la accoda la richiesta dell'esportazione). */
const EXPORTS_BUILD_QUEUE = 'exports.build';

/** I dati di un lavoro exports.build, come li vuole exportsBuildJob. */
type ExportsBuildData = Parameters<typeof exportsBuildJob>[0];

/** L'istanza pg-boss che registerJobs riceve: nel worker quella vera, che ha anche send(). */
export type JobsBoss = Pick<PgBoss, 'work' | 'schedule'> & Partial<JobSender>;

/** Vero se l'istanza può accodare lavori (send). */
function canSend(boss: JobsBoss): boss is JobsBoss & JobSender {
  return typeof boss.send === 'function';
}

/** Registra la pianificazione della coda con l'orario e le opzioni della sua voce di JOB_SCHEDULES (schedules.ts). */
async function scheduleQueue(boss: JobsBoss, queue: string): Promise<void> {
  const schedule = jobSchedule(queue);
  if (schedule === undefined) throw new Error(`Coda ${queue} senza voce in JOB_SCHEDULES (schedules.ts).`);
  await boss.schedule(schedule.queue, schedule.cron, null, { ...schedule.options });
}

/**
 * Registra i gestori dei lavori sull'istanza pg-boss del worker, con le pianificazioni dei lavori periodici. send() è
 * facoltativo nel tipo perché i test che provano solo email.send passano un'istanza ridotta; il gestore dei promemoria
 * lo richiede quando gira.
 */
export async function registerJobs(boss: JobsBoss, deps: JobDeps): Promise<void> {
  await boss.work<EmailJobData>(EMAIL_SEND_QUEUE, { perJobResults: true }, createEmailSendHandler(deps));
  // Una pulizia per ogni consegna di lavori (il lavoro pianificato è uno al giorno, senza dati); i conteggi delle righe
  // cancellate restano come esito in pgboss.job.
  await boss.work(CLEANUP_LOGIN_FAILURES_QUEUE, async () => cleanupLoginFailures());
  await scheduleQueue(boss, CLEANUP_LOGIN_FAILURES_QUEUE);
  // I promemoria delle prove, uno al giorno, senza dati; l'esito (conteggi) resta in pgboss.job. Senza nuovi tentativi
  // (retryLimit 0, che in pg-boss 12 prevale sui 2 predefiniti della coda): un secondo tentativo richiamerebbe
  // trials_ending, che non restituisce più le prove già prenotate, e finirebbe bene, nascondendo il fallimento al
  // conteggio dei lavori falliti (pagina Sistema, /api/health/deep). Revisione di MOD-T02.
  await boss.work(TRIAL_REMINDERS_QUEUE, async () => {
    if (!canSend(boss)) throw new Error(`Lavoro ${TRIAL_REMINDERS_QUEUE}: l'istanza pg-boss non può accodare email.`);
    return sendTrialReminders({ boss });
  });
  await scheduleQueue(boss, TRIAL_REMINDERS_QUEUE);
  // La sincronizzazione con Stripe, una per ogni lavoro preso dalla coda (con i predefiniti, uno alla volta).
  await boss.work<BillingSyncJobData>(BILLING_SYNC_QUEUE, async (jobs) => {
    if (!canSend(boss)) throw new Error(`Lavoro ${BILLING_SYNC_QUEUE}: l'istanza pg-boss non può accodare.`);
    const results = [];
    for (const job of jobs) results.push(await billingSyncJob(job.data, { boss }));
    return results;
  });
  // Il controllo degli eventi Stripe non elaborati, ogni 5 minuti; l'esito (conteggi) resta in pgboss.job.
  await boss.work(BILLING_EVENTS_RETRY_QUEUE, async () => {
    if (!canSend(boss)) throw new Error(`Lavoro ${BILLING_EVENTS_RETRY_QUEUE}: l'istanza pg-boss non può accodare.`);
    return billingEventsRetryJob({ boss });
  });
  await scheduleQueue(boss, BILLING_EVENTS_RETRY_QUEUE);
  // Il controllo orario dei negozi in tolleranza o sospesi; l'esito (conteggi) resta in pgboss.job.
  await boss.work(BILLING_SWEEP_QUEUE, async () => {
    if (!canSend(boss)) throw new Error(`Lavoro ${BILLING_SWEEP_QUEUE}: l'istanza pg-boss non può accodare.`);
    return billingSweepJob({ boss });
  });
  // Senza nuovi tentativi (correzione 3 della revisione di BIL-T07): un annullamento fallito fa terminare il lavoro con
  // errore e lo ripete il giro dell'ora successiva, non le ripetizioni immediate predefinite di pg-boss.
  await scheduleQueue(boss, BILLING_SWEEP_QUEUE);
  // La cancellazione dei negozi chiusi dopo la conservazione, con gli avvisi 3 giorni prima (05 BIL-013); l'esito
  // (conteggi) resta in pgboss.job. Senza nuovi tentativi (decisione 13 del piano di BIL-T09): un giro non riuscito lo
  // ripete la notte dopo, che riprova gli avvisi liberati e i negozi rimasti.
  await boss.work(SHOPS_PURGE_QUEUE, async () => {
    if (!canSend(boss)) throw new Error(`Lavoro ${SHOPS_PURGE_QUEUE}: l'istanza pg-boss non può accodare email.`);
    return shopsPurgeJob({ boss });
  });
  await scheduleQueue(boss, SHOPS_PURGE_QUEUE);
  // La chiusura dei negozi in prova inattivi, con l'avviso 7 giorni prima (07 ADM-013); l'esito (conteggi) resta in
  // pgboss.job. Senza nuovi tentativi (nota (7) del piano di ADM-T03): un secondo tentativo non ritroverebbe gli avvisi
  // già prenotati e finirebbe bene, nascondendo il fallimento; il giro del giorno dopo tratta i negozi rimasti.
  await boss.work(SHOPS_CLOSE_INACTIVE_QUEUE, async () => {
    if (!canSend(boss)) {
      throw new Error(`Lavoro ${SHOPS_CLOSE_INACTIVE_QUEUE}: l'istanza pg-boss non può accodare email.`);
    }
    return shopsCloseInactiveJob({ boss });
  });
  await scheduleQueue(boss, SHOPS_CLOSE_INACTIVE_QUEUE);
  // L'emissione dei documenti della fattura elettronica, uno per ogni lavoro preso dalla coda (con i predefiniti, uno
  // alla volta); un errore del fornitore fa fallire il lavoro, che pg-boss ritenta con i tentativi della coda.
  await boss.work<InvoicingSdiJobData>(INVOICING_SDI_QUEUE, async (jobs) => {
    if (!canSend(boss)) throw new Error(`Lavoro ${INVOICING_SDI_QUEUE}: l'istanza pg-boss non può accodare.`);
    const results = [];
    for (const job of jobs) results.push(await invoicingSdiJob(job.data, { boss }));
    return results;
  });
  // Il controllo orario degli stati delle fatture elettroniche e la ripresa delle righe queued; l'esito (conteggi)
  // resta in pgboss.job. Senza nuovi tentativi: il giro dell'ora dopo riprova.
  await boss.work(INVOICING_POLL_STATUS_QUEUE, async () => {
    if (!canSend(boss)) throw new Error(`Lavoro ${INVOICING_POLL_STATUS_QUEUE}: l'istanza pg-boss non può accodare.`);
    return invoicingPollStatusJob({ boss });
  });
  await scheduleQueue(boss, INVOICING_POLL_STATUS_QUEUE);
  // La costruzione delle esportazioni, una per ogni lavoro preso dalla coda (con i predefiniti, uno alla volta), senza
  // pianificazione. includeMetadata dà a ogni lavoro retryCount e retryLimit: all'ultimo tentativo la costruzione porta
  // la riga a failed e accoda l'email export-failed (decisione 6(h)); un errore fa fallire il lavoro, che pg-boss
  // ritenta con i tentativi dell'invio.
  await boss.work(EXPORTS_BUILD_QUEUE, { includeMetadata: true }, async (jobs: JobWithMetadata<ExportsBuildData>[]) => {
    if (!canSend(boss)) throw new Error(`Lavoro ${EXPORTS_BUILD_QUEUE}: l'istanza pg-boss non può accodare email.`);
    const results = [];
    for (const job of jobs) {
      const lastAttempt = job.retryCount >= job.retryLimit;
      results.push(await exportsBuildJob(job.data, { boss, lastAttempt }));
    }
    return results;
  });
  // La pulizia delle esportazioni scadute o bloccate, una al giorno, senza dati; l'esito (conteggi) resta in
  // pgboss.job.
  await boss.work(EXPORTS_CLEANUP_QUEUE, async () => exportsCleanupJob());
  await scheduleQueue(boss, EXPORTS_CLEANUP_QUEUE);
  // L'azzeramento degli IP vecchi del registro, uno al giorno, senza dati; l'esito (il numero di righe) resta in
  // pgboss.job.
  await boss.work(AUDIT_REDACT_IPS_QUEUE, async () => auditRedactIpsJob());
  await scheduleQueue(boss, AUDIT_REDACT_IPS_QUEUE);
}

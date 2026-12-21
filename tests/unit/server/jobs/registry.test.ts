import { describe, expect, it, vi } from 'vitest';
import { FakeEmailSender } from '@/server/email/fake';
import { QUEUES } from '@/server/jobs/queues';
import { registerJobs } from '@/server/jobs/registry';

// Registro dei lavori (01 FON-T10, specs/README.md): i gestori si registrano in src/server/jobs/ (un file per lavoro e
// un registro), non in src/worker.ts. Ogni compito che scrive il gestore di un lavoro periodico ne registra la
// pianificazione insieme a work() (05 §Lavori periodici), così non esiste mai una pianificazione senza gestore né un
// gestore senza pianificazione. FON-T10 registra `email.send`, senza pianificazioni; ACC-T04 aggiunge, dopo,
// `auth.cleanupLoginFailures` (03 ACC-004 e ACC-008; note (7) del piano e (a) della fase test di ACC-T04), pianificato
// ogni giorno alle 4:30 di Roma, dopo il backup delle 3:30: schedule('auth.cleanupLoginFailures', '30 4 * * *', null,
// { tz: 'Europe/Rome' }). MOD-T02 aggiunge, dopo, `modules.trialReminders` (04 MOD-008; nota (4) del piano), ogni giorno
// alle 9:00 di Roma, senza nuovi tentativi: schedule('modules.trialReminders', '0 9 * * *', null, { tz: 'Europe/Rome',
// retryLimit: 0 }) (nota dalla revisione di MOD-T02); il suo gestore accoda le email con send() della stessa istanza
// pg-boss, che registerJobs riceve. I gestori della pulizia e dei promemoria
// qui sono finti (vi.mock con importOriginal: le altre esportazioni dei moduli restano vere): conta che il lavoro
// registrato li chiami; le cancellazioni e i promemoria li provano i test di integrazione del worker. BIL-T05 aggiunge,
// dopo, `billing.sync` (il gestore della sincronizzazione, un lavoro alla volta con i predefiniti di work(), decisione 5
// del piano) e `billing.events.retry` con la sua pianificazione ogni 5 minuti: schedule('billing.events.retry',
// '*/5 * * * *', null, { tz: 'Europe/Rome' }) (05 §Lavori periodici). I due gestori chiamano billingSyncJob(data,
// { boss }) per ogni lavoro preso dalla coda e billingEventsRetryJob({ boss }) una volta, con la stessa istanza pg-boss,
// che serve ad accodare le sincronizzazioni e gli avvisi; qui sono finti, il lavoro vero lo provano i test del worker.
// BIL-T09 aggiunge per ultimo `shops.purge` (05 BIL-013 e §Lavori periodici; decisione 13 del piano), registrato insieme
// alla sua pianificazione: ogni giorno alle 3:00 di Roma, senza nuovi tentativi, schedule('shops.purge', '0 3 * * *',
// null, { tz: 'Europe/Rome', retryLimit: 0 }): un giro non riuscito lo ripete la notte dopo. Il gestore chiama
// shopsPurgeJob({ boss }) una volta, con la stessa istanza pg-boss che accoda gli avvisi, e senza send() fallisce.
// BIL-T11 aggiunge, dopo, `invoicing.sdi` e `invoicing.pollStatus` (05 BIL-016, §Fattura elettronica e §Lavori
// periodici; note del piano di BIL-T11, decisione 18): invoicing.sdi senza pianificazione (lo accodano billing.sync,
// invoicing.pollStatus e il pannello), un lavoro alla volta con i predefiniti di work(), con invoicingSdiJob(data,
// { boss }) per ogni lavoro preso dalla coda; invoicing.pollStatus ogni ora al minuto 20 nel fuso di Roma, senza nuovi
// tentativi (il giro dell'ora dopo riprova): schedule('invoicing.pollStatus', '20 * * * *', null, { tz: 'Europe/Rome',
// retryLimit: 0 }), con invoicingPollStatusJob({ boss }) una volta. Tutti e due accodano (avvisi, lavori riaccodati)
// con send() della stessa istanza, e senza send() falliscono. ADM-T03 aggiunge `shops.closeInactiveTrials` (07 ADM-013,
// 05 §Lavori periodici; note (7) del piano e (e) della fase test, 17/12/2026), registrato subito dopo shops.purge insieme
// alla sua pianificazione: ogni giorno alle 8:00 di Roma, senza nuovi tentativi, schedule('shops.closeInactiveTrials',
// '0 8 * * *', null, { tz: 'Europe/Rome', retryLimit: 0 }), perché un secondo tentativo non ritroverebbe gli avvisi già
// prenotati e finirebbe bene, nascondendo il fallimento. Il gestore chiama shopsCloseInactiveJob({ boss }) una volta,
// con la stessa istanza pg-boss che accoda le email ai titolari, e senza send() fallisce senza chiudere nulla.
// OPS-T08 (08 OPS-023, OPS-030, OPS-031, §Esportazione; note del piano, decisioni 6, 7 e 8) aggiunge per ultimi, dopo
// invoicing.pollStatus, tre lavori. `exports.build` senza pianificazione (lo accoda la richiesta dell'esportazione,
// POST /n/<slug>/api/exports), registrato con le sole opzioni { includeMetadata: true }, così ogni lavoro porta
// retryCount e retryLimit (e, come gli altri, uno alla volta); il gestore chiama exportsBuildJob(data, { boss,
// lastAttempt }) per ogni lavoro preso dalla coda, con lastAttempt = retryCount >= retryLimit (all'ultimo tentativo la
// riga va a failed e parte l'email export-failed), con la stessa istanza pg-boss che accoda le email, e senza send()
// fallisce senza costruire nulla. `exports.cleanup` (pulizia delle esportazioni scadute o bloccate) ogni giorno alle
// 4:10 di Roma, schedule('exports.cleanup', '10 4 * * *', null, { tz: 'Europe/Rome' }), con exportsCleanupJob() una
// volta; `audit.redactIps` (azzeramento degli IP del registro più vecchi di 90 giorni) ogni giorno alle 4:20,
// schedule('audit.redactIps', '20 4 * * *', null, { tz: 'Europe/Rome' }), con auditRedactIpsJob() una volta. Le due
// pianificazioni hanno i tentativi della coda (nessun retryLimit): ripeterle è innocuo. Ogni gestore e la sua
// pianificazione si registrano insieme (05 §Lavori periodici).

const CLEANUP_QUEUE = 'auth.cleanupLoginFailures';
const TRIAL_QUEUE = 'modules.trialReminders';
const SYNC_QUEUE = 'billing.sync';
const RETRY_QUEUE = 'billing.events.retry';
const SWEEP_QUEUE = 'billing.sweep';
const PURGE_QUEUE = 'shops.purge';
const CLOSE_INACTIVE_QUEUE = 'shops.closeInactiveTrials';
const SDI_QUEUE = 'invoicing.sdi';
const POLL_QUEUE = 'invoicing.pollStatus';
const EXPORTS_BUILD_QUEUE = 'exports.build';
const EXPORTS_CLEANUP_QUEUE = 'exports.cleanup';
const REDACT_IPS_QUEUE = 'audit.redactIps';

const cleanupLoginFailures = vi.hoisted(() => vi.fn(async () => ({})));
const sendTrialReminders = vi.hoisted(() => vi.fn(async () => ({ trials: 0, emails: 0 })));
const billingSyncJob = vi.hoisted(() =>
  vi.fn<(data: unknown, deps: unknown) => Promise<unknown>>(async () => ({ outcome: 'synced' })),
);
const billingEventsRetryJob = vi.hoisted(() =>
  vi.fn<(deps: unknown) => Promise<unknown>>(async () => ({ enqueued: 0 })),
);
const billingSweepJob = vi.hoisted(() =>
  vi.fn<(deps: unknown) => Promise<unknown>>(async () => ({ enqueued: 0, canceled: 0, skipped: 0 })),
);
const shopsPurgeJob = vi.hoisted(() =>
  vi.fn<(deps: unknown) => Promise<unknown>>(async () => ({ notified: 0, purged: 0, failed: 0 })),
);
const shopsCloseInactiveJob = vi.hoisted(() =>
  vi.fn<(deps: unknown) => Promise<unknown>>(async () => ({ warned: 0, closed: 0, failed: 0 })),
);
const invoicingSdiJob = vi.hoisted(() =>
  vi.fn<(data: unknown, deps: unknown) => Promise<unknown>>(async () => ({ outcome: 'issued' })),
);
const invoicingPollStatusJob = vi.hoisted(() =>
  vi.fn<(deps: unknown) => Promise<unknown>>(async () => ({
    accepted: 0,
    rejected: 0,
    stillSent: 0,
    requeued: 0,
    errors: 0,
  })),
);
const exportsBuildJob = vi.hoisted(() =>
  vi.fn<(data: unknown, deps: unknown) => Promise<unknown>>(async () => ({ outcome: 'ready', sizeBytes: 1234 })),
);
const exportsCleanupJob = vi.hoisted(() =>
  vi.fn<(deps?: unknown) => Promise<unknown>>(async () => ({ expired: 0, stale: 0, errors: 0 })),
);
const auditRedactIpsJob = vi.hoisted(() => vi.fn<() => Promise<unknown>>(async () => ({ redacted: 0 })));
// vi.mock sale in cima al file, prima degli import: il registro riceve i gestori finti.
vi.mock('@/server/jobs/cleanup-login-failures', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  cleanupLoginFailures,
}));
vi.mock('@/server/jobs/trial-reminders', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendTrialReminders,
}));
vi.mock('@/server/jobs/billing-sync', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  billingSyncJob,
}));
vi.mock('@/server/jobs/billing-events-retry', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  billingEventsRetryJob,
}));
// BIL-T07: il controllo orario billing.sweep (05 §Lavori periodici), pianificato ogni ora al minuto 0 nel fuso di Roma.
vi.mock('@/server/jobs/billing-sweep', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  billingSweepJob,
}));
// BIL-T09: la cancellazione dei negozi shops.purge (05 BIL-013), pianificata ogni giorno alle 3:00 nel fuso di Roma.
vi.mock('@/server/jobs/shops-purge', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  shopsPurgeJob,
}));
// ADM-T03: la chiusura dei negozi in prova inattivi shops.closeInactiveTrials (07 ADM-013), ogni giorno alle 8:00 di Roma.
vi.mock('@/server/jobs/shops-close-inactive', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  shopsCloseInactiveJob,
}));
// BIL-T11: l'emissione dei documenti invoicing.sdi e il controllo orario invoicing.pollStatus (05 BIL-016).
vi.mock('@/server/jobs/invoicing-sdi', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  invoicingSdiJob,
}));
vi.mock('@/server/jobs/invoicing-poll-status', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  invoicingPollStatusJob,
}));
// OPS-T08: la costruzione delle esportazioni exports.build (08 OPS-030), la pulizia exports.cleanup (OPS-031) e
// l'azzeramento degli IP del registro audit.redactIps (OPS-023).
vi.mock('@/server/jobs/exports-build', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  exportsBuildJob,
}));
vi.mock('@/server/jobs/exports-cleanup', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  exportsCleanupJob,
}));
vi.mock('@/server/jobs/audit-redact-ips', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditRedactIpsJob,
}));

function fakeBoss() {
  return {
    work: vi.fn<(name: string, ...rest: unknown[]) => Promise<string>>(async () => 'id-del-gestore'),
    schedule: vi.fn<(name: string, ...rest: unknown[]) => Promise<void>>(async () => undefined),
    send: vi.fn<(name: string, ...rest: unknown[]) => Promise<string | null>>(async () => 'id-del-lavoro'),
  };
}

const deps = { sender: new FakeEmailSender(), isSuppressed: async () => false };

/** Il gestore registrato per la coda, come lo chiama pg-boss 12 (con l'elenco dei lavori presi dalla coda). */
function handlerOf(boss: ReturnType<typeof fakeBoss>, queue: string) {
  const handler = boss.work.mock.calls.find(([name]) => name === queue)?.at(-1);
  expect(handler, `gestore di ${queue}`).toBeTypeOf('function');
  return handler as (jobs: unknown[]) => Promise<unknown>;
}

describe('registro dei lavori', () => {
  it('FON-011 ACC-004 MOD-008 BIL-006 BIL-011 BIL-013 ADM-013 BIL-016 OPS-030 OPS-031 OPS-023: registra il gestore di email.send, con un esito per lavoro (perJobResults), poi quelli di auth.cleanupLoginFailures, modules.trialReminders, billing.sync, billing.events.retry, billing.sweep, shops.purge, shops.closeInactiveTrials (subito dopo shops.purge), invoicing.sdi, invoicing.pollStatus, exports.build, exports.cleanup e audit.redactIps', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    expect(boss.work.mock.calls.map(([name]) => name)).toEqual([
      'email.send',
      CLEANUP_QUEUE,
      TRIAL_QUEUE,
      SYNC_QUEUE,
      RETRY_QUEUE,
      SWEEP_QUEUE,
      PURGE_QUEUE,
      CLOSE_INACTIVE_QUEUE,
      SDI_QUEUE,
      POLL_QUEUE,
      EXPORTS_BUILD_QUEUE,
      EXPORTS_CLEANUP_QUEUE,
      REDACT_IPS_QUEUE,
    ]);
    expect(boss.work).toHaveBeenCalledWith(
      'email.send',
      expect.objectContaining({ perJobResults: true }),
      expect.any(Function),
    );
  });

  it('FON-003: ogni gestore registrato lavora su una coda dell’elenco di ensureQueues', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const names = new Set(QUEUES.map((queue) => queue.name));
    for (const [name] of boss.work.mock.calls) expect(names.has(name), name).toBe(true);
  });

  it('ACC-004: pianifica una sola volta auth.cleanupLoginFailures, ogni giorno alle 4:30 di Roma (cron 30 4 * * *, tz Europe/Rome)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const calls = boss.schedule.mock.calls.filter(([name]) => name === CLEANUP_QUEUE);
    expect(calls).toEqual([[CLEANUP_QUEUE, '30 4 * * *', null, { tz: 'Europe/Rome' }]]);
  });

  // Dalla revisione di MOD-T02: senza nuovi tentativi (retryLimit 0, che prevale sui 2 predefiniti della coda). Un
  // secondo tentativo richiamerebbe trials_ending, che non restituisce più le prove già prenotate, e finirebbe bene: il
  // lavoro fallito risulterebbe completato, e il conteggio dei lavori falliti (pagina Sistema, /api/health/deep) non lo
  // vedrebbe mai.
  it('MOD-008: pianifica una sola volta modules.trialReminders, ogni giorno alle 9:00 di Roma (cron 0 9 * * *, tz Europe/Rome), senza nuovi tentativi (retryLimit 0), così un lavoro fallito resta fallito', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const calls = boss.schedule.mock.calls.filter(([name]) => name === TRIAL_QUEUE);
    expect(calls).toEqual([[TRIAL_QUEUE, '0 9 * * *', null, { tz: 'Europe/Rome', retryLimit: 0 }]]);
  });

  it('FON-003 ACC-004 MOD-008 BIL-006 BIL-011 BIL-013 ADM-013 BIL-016 OPS-031 OPS-023: ogni coda pianificata ha il suo gestore registrato (nessuna pianificazione senza gestore), e le pianificazioni sono quelle di auth.cleanupLoginFailures, modules.trialReminders, billing.events.retry, billing.sweep, shops.purge, shops.closeInactiveTrials, invoicing.pollStatus, exports.cleanup e audit.redactIps', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const workers = new Set(boss.work.mock.calls.map(([name]) => name));
    expect(boss.schedule.mock.calls.map(([name]) => name).sort()).toEqual(
      [
        CLEANUP_QUEUE,
        TRIAL_QUEUE,
        RETRY_QUEUE,
        SWEEP_QUEUE,
        PURGE_QUEUE,
        CLOSE_INACTIVE_QUEUE,
        POLL_QUEUE,
        EXPORTS_CLEANUP_QUEUE,
        REDACT_IPS_QUEUE,
      ].sort(),
    );
    for (const [name] of boss.schedule.mock.calls) expect(workers.has(name), name).toBe(true);
  });

  it('ACC-004 ACC-008: il gestore registrato per auth.cleanupLoginFailures esegue la pulizia (cleanupLoginFailures), una volta per il lavoro pianificato', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, CLEANUP_QUEUE);
    cleanupLoginFailures.mockClear();
    // pg-boss 12 passa al gestore l'elenco dei lavori presi dalla coda; il lavoro pianificato non ha dati.
    await handler([{ id: 'lavoro-di-prova', name: CLEANUP_QUEUE, data: null }]);
    expect(cleanupLoginFailures).toHaveBeenCalledTimes(1);
  });

  it('MOD-008: il gestore registrato per modules.trialReminders invia i promemoria (sendTrialReminders) una volta per il lavoro pianificato, accodando le email con la stessa istanza pg-boss, e restituisce il suo esito', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, TRIAL_QUEUE);
    sendTrialReminders.mockClear();
    sendTrialReminders.mockResolvedValueOnce({ trials: 2, emails: 3 });
    const result = await handler([{ id: 'lavoro-di-prova', name: TRIAL_QUEUE, data: null }]);
    expect(sendTrialReminders).toHaveBeenCalledTimes(1);
    const [args] = sendTrialReminders.mock.calls[0] as unknown as [{ boss: unknown }];
    expect(args.boss).toBe(boss);
    expect(result).toEqual({ trials: 2, emails: 3 });
  });

  it('BIL-006: pianifica una sola volta billing.events.retry, ogni 5 minuti nel fuso di Roma (cron */5 * * * *, tz Europe/Rome)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const calls = boss.schedule.mock.calls.filter(([name]) => name === RETRY_QUEUE);
    expect(calls).toEqual([[RETRY_QUEUE, '*/5 * * * *', null, { tz: 'Europe/Rome' }]]);
  });

  it('BIL-006: billing.sync non si pianifica: lo accodano il webhook, billing.events.retry e le azioni che cambiano l’abbonamento', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    expect(boss.schedule.mock.calls.filter(([name]) => name === SYNC_QUEUE)).toEqual([]);
  });

  it('BIL-006: il gestore registrato per billing.sync, con i predefiniti di work() (un lavoro alla volta), esegue la sincronizzazione una volta per ogni lavoro preso dalla coda, con i suoi dati e la stessa istanza pg-boss', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const call = boss.work.mock.calls.find(([name]) => name === SYNC_QUEUE);
    // Nessuna opzione di concorrenza: batchSize e localConcurrency restano 1 (decisione 5 del piano).
    expect(call).toHaveLength(2);
    const handler = handlerOf(boss, SYNC_QUEUE);
    billingSyncJob.mockClear();
    await handler([
      { id: 'lavoro-1', name: SYNC_QUEUE, data: { customerId: 'cus_uno' } },
      { id: 'lavoro-2', name: SYNC_QUEUE, data: { customerId: 'cus_due', force: true } },
    ]);
    expect(billingSyncJob.mock.calls.map(([data]) => data)).toEqual([
      { customerId: 'cus_uno' },
      { customerId: 'cus_due', force: true },
    ]);
    const [, jobDeps] = billingSyncJob.mock.calls[0] as unknown as [unknown, { boss: unknown }];
    expect(jobDeps.boss).toBe(boss);
  });

  it('BIL-006: un errore della sincronizzazione fa fallire il lavoro (pg-boss lo segna fallito; billing.events.retry lo ripropone)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, SYNC_QUEUE);
    billingSyncJob.mockRejectedValueOnce(new Error('Stripe non raggiungibile'));
    await expect(handler([{ id: 'lavoro-1', name: SYNC_QUEUE, data: { customerId: 'cus_uno' } }])).rejects.toThrow();
  });

  it('BIL-006 BIL-018: il gestore registrato per billing.events.retry esegue il controllo una volta per il lavoro pianificato, con la stessa istanza pg-boss, e restituisce il suo esito', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, RETRY_QUEUE);
    billingEventsRetryJob.mockClear();
    billingEventsRetryJob.mockResolvedValueOnce({ enqueued: 2 });
    const result = await handler([{ id: 'lavoro-di-prova', name: RETRY_QUEUE, data: null }]);
    expect(billingEventsRetryJob).toHaveBeenCalledTimes(1);
    const [args] = billingEventsRetryJob.mock.calls[0] as unknown as [{ boss: unknown }];
    expect(args.boss).toBe(boss);
    expect(result).toEqual({ enqueued: 2 });
  });

  it('BIL-011 BIL-012: pianifica una sola volta billing.sweep, ogni ora al minuto 0 nel fuso di Roma (cron 0 * * * *, tz Europe/Rome) e senza nuovi tentativi (retryLimit 0, correzione 3 della revisione)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const calls = boss.schedule.mock.calls.filter(([name]) => name === SWEEP_QUEUE);
    expect(calls).toEqual([[SWEEP_QUEUE, '0 * * * *', null, { tz: 'Europe/Rome', retryLimit: 0 }]]);
  });

  it('BIL-011 BIL-012: il gestore registrato per billing.sweep esegue il controllo una volta per il lavoro pianificato, con la stessa istanza pg-boss, e restituisce il suo esito', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, SWEEP_QUEUE);
    billingSweepJob.mockClear();
    billingSweepJob.mockResolvedValueOnce({ enqueued: 3, canceled: 1, skipped: 0 });
    const result = await handler([{ id: 'lavoro-di-prova', name: SWEEP_QUEUE, data: null }]);
    expect(billingSweepJob).toHaveBeenCalledTimes(1);
    const [args] = billingSweepJob.mock.calls[0] as unknown as [{ boss: unknown }];
    expect(args.boss).toBe(boss);
    expect(result).toEqual({ enqueued: 3, canceled: 1, skipped: 0 });
  });

  it('BIL-013: pianifica una sola volta shops.purge, ogni giorno alle 3:00 di Roma (cron 0 3 * * *, tz Europe/Rome), senza nuovi tentativi (retryLimit 0): un giro non riuscito lo ripete la notte dopo', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const calls = boss.schedule.mock.calls.filter(([name]) => name === PURGE_QUEUE);
    expect(calls).toEqual([[PURGE_QUEUE, '0 3 * * *', null, { tz: 'Europe/Rome', retryLimit: 0 }]]);
  });

  it('BIL-013: il gestore registrato per shops.purge esegue la cancellazione dei negozi (shopsPurgeJob) una volta per il lavoro pianificato, con la stessa istanza pg-boss, e restituisce il suo esito', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, PURGE_QUEUE);
    shopsPurgeJob.mockClear();
    shopsPurgeJob.mockResolvedValueOnce({ notified: 2, purged: 1, failed: 0 });
    const result = await handler([{ id: 'lavoro-di-prova', name: PURGE_QUEUE, data: null }]);
    expect(shopsPurgeJob).toHaveBeenCalledTimes(1);
    const [args] = shopsPurgeJob.mock.calls[0] as unknown as [{ boss: unknown }];
    expect(args.boss).toBe(boss);
    expect(result).toEqual({ notified: 2, purged: 1, failed: 0 });
  });

  it('BIL-013: un errore della cancellazione dei negozi fa fallire il lavoro (pg-boss lo segna fallito, e con retryLimit 0 non lo ripete)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, PURGE_QUEUE);
    shopsPurgeJob.mockRejectedValueOnce(new Error('Lavoro shops.purge: 2 negozi non riusciti.'));
    await expect(handler([{ id: 'lavoro-di-prova', name: PURGE_QUEUE, data: null }])).rejects.toThrow();
  });

  it('BIL-013: con un’istanza pg-boss che non può accodare (senza send) il gestore di shops.purge fallisce senza cancellare nulla', async () => {
    const { work, schedule } = fakeBoss();
    await registerJobs({ work, schedule }, deps);
    const handler = work.mock.calls.find(([name]) => name === PURGE_QUEUE)?.at(-1);
    expect(handler, `gestore di ${PURGE_QUEUE}`).toBeTypeOf('function');
    shopsPurgeJob.mockClear();
    await expect(
      (handler as (jobs: unknown[]) => Promise<unknown>)([{ id: 'lavoro-di-prova', name: PURGE_QUEUE, data: null }]),
    ).rejects.toThrow();
    expect(shopsPurgeJob).not.toHaveBeenCalled();
  });

  it('ADM-013: pianifica una sola volta shops.closeInactiveTrials, ogni giorno alle 8:00 di Roma (cron 0 8 * * *, tz Europe/Rome), senza nuovi tentativi (retryLimit 0): un secondo tentativo non ritroverebbe gli avvisi già prenotati e nasconderebbe il fallimento', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const calls = boss.schedule.mock.calls.filter(([name]) => name === CLOSE_INACTIVE_QUEUE);
    expect(calls).toEqual([[CLOSE_INACTIVE_QUEUE, '0 8 * * *', null, { tz: 'Europe/Rome', retryLimit: 0 }]]);
  });

  it('ADM-013: la pianificazione di shops.closeInactiveTrials viene subito dopo quella di shops.purge, come il suo work()', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const scheduled = boss.schedule.mock.calls.map(([name]) => name);
    expect(scheduled.indexOf(CLOSE_INACTIVE_QUEUE)).toBe(scheduled.indexOf(PURGE_QUEUE) + 1);
  });

  it('ADM-013: il gestore registrato per shops.closeInactiveTrials esegue la chiusura dei negozi in prova inattivi (shopsCloseInactiveJob) una volta per il lavoro pianificato, con la stessa istanza pg-boss, e restituisce il suo esito', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, CLOSE_INACTIVE_QUEUE);
    shopsCloseInactiveJob.mockClear();
    shopsCloseInactiveJob.mockResolvedValueOnce({ warned: 2, closed: 1, failed: 0 });
    const result = await handler([{ id: 'lavoro-di-prova', name: CLOSE_INACTIVE_QUEUE, data: null }]);
    expect(shopsCloseInactiveJob).toHaveBeenCalledTimes(1);
    const [args] = shopsCloseInactiveJob.mock.calls[0] as unknown as [{ boss: unknown }];
    expect(args.boss).toBe(boss);
    expect(result).toEqual({ warned: 2, closed: 1, failed: 0 });
  });

  it('ADM-013: un errore della chiusura dei negozi inattivi fa fallire il lavoro (pg-boss lo segna fallito, e con retryLimit 0 non lo ripete)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, CLOSE_INACTIVE_QUEUE);
    shopsCloseInactiveJob.mockRejectedValueOnce(new Error('Lavoro shops.closeInactiveTrials: 1 negozio non riuscito.'));
    await expect(handler([{ id: 'lavoro-di-prova', name: CLOSE_INACTIVE_QUEUE, data: null }])).rejects.toThrow();
  });

  it('ADM-013: con un’istanza pg-boss che non può accodare (senza send) il gestore di shops.closeInactiveTrials fallisce senza avvisare né chiudere nulla', async () => {
    const { work, schedule } = fakeBoss();
    await registerJobs({ work, schedule }, deps);
    const handler = work.mock.calls.find(([name]) => name === CLOSE_INACTIVE_QUEUE)?.at(-1);
    expect(handler, `gestore di ${CLOSE_INACTIVE_QUEUE}`).toBeTypeOf('function');
    shopsCloseInactiveJob.mockClear();
    await expect(
      (handler as (jobs: unknown[]) => Promise<unknown>)([
        { id: 'lavoro-di-prova', name: CLOSE_INACTIVE_QUEUE, data: null },
      ]),
    ).rejects.toThrow();
    expect(shopsCloseInactiveJob).not.toHaveBeenCalled();
  });

  it('BIL-016: invoicing.sdi non si pianifica: lo accodano billing.sync, invoicing.pollStatus e il pannello', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    expect(boss.schedule.mock.calls.filter(([name]) => name === SDI_QUEUE)).toEqual([]);
  });

  it('BIL-016: il gestore registrato per invoicing.sdi, con i predefiniti di work() (un lavoro alla volta), emette un documento per ogni lavoro preso dalla coda, con i suoi dati e la stessa istanza pg-boss, e restituisce gli esiti', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const call = boss.work.mock.calls.find(([name]) => name === SDI_QUEUE);
    // Nessuna opzione di concorrenza: batchSize e localConcurrency restano 1 (decisione 18 del piano).
    expect(call).toHaveLength(2);
    const handler = handlerOf(boss, SDI_QUEUE);
    invoicingSdiJob.mockClear();
    invoicingSdiJob.mockResolvedValueOnce({ outcome: 'issued' }).mockResolvedValueOnce({ outcome: 'already_issued' });
    const first = { shopId: 'negozio-1', stripeInvoiceId: 'in_uno', kind: 'invoice', sdiInvoiceId: 'riga-1' };
    const second = { shopId: 'negozio-2', stripeInvoiceId: 'in_due', kind: 'credit_note', refundId: 're_due' };
    const result = await handler([
      { id: 'lavoro-1', name: SDI_QUEUE, data: first },
      { id: 'lavoro-2', name: SDI_QUEUE, data: second },
    ]);
    expect(invoicingSdiJob.mock.calls.map(([data]) => data)).toEqual([first, second]);
    const [, jobDeps] = invoicingSdiJob.mock.calls[0] as unknown as [unknown, { boss: unknown }];
    expect(jobDeps.boss).toBe(boss);
    expect(result).toEqual([{ outcome: 'issued' }, { outcome: 'already_issued' }]);
  });

  it('BIL-016: un errore dell’emissione fa fallire il lavoro, così pg-boss lo ritenta con i 5 tentativi della coda', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, SDI_QUEUE);
    invoicingSdiJob.mockRejectedValueOnce(new Error('Fornitore SDI non raggiungibile'));
    await expect(
      handler([{ id: 'lavoro-1', name: SDI_QUEUE, data: { shopId: 'n', stripeInvoiceId: 'in_x', kind: 'invoice' } }]),
    ).rejects.toThrow();
  });

  it('BIL-016: pianifica una sola volta invoicing.pollStatus, ogni ora al minuto 20 nel fuso di Roma (cron 20 * * * *, tz Europe/Rome), senza nuovi tentativi (retryLimit 0): il giro dell’ora dopo riprova', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const calls = boss.schedule.mock.calls.filter(([name]) => name === POLL_QUEUE);
    expect(calls).toEqual([[POLL_QUEUE, '20 * * * *', null, { tz: 'Europe/Rome', retryLimit: 0 }]]);
  });

  it('BIL-016: il gestore registrato per invoicing.pollStatus esegue il controllo una volta per il lavoro pianificato, con la stessa istanza pg-boss, e restituisce il suo esito', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, POLL_QUEUE);
    invoicingPollStatusJob.mockClear();
    const outcome = { accepted: 2, rejected: 1, stillSent: 0, requeued: 1, errors: 0 };
    invoicingPollStatusJob.mockResolvedValueOnce(outcome);
    const result = await handler([{ id: 'lavoro-di-prova', name: POLL_QUEUE, data: null }]);
    expect(invoicingPollStatusJob).toHaveBeenCalledTimes(1);
    const [args] = invoicingPollStatusJob.mock.calls[0] as unknown as [{ boss: unknown }];
    expect(args.boss).toBe(boss);
    expect(result).toEqual(outcome);
  });

  it('BIL-016: con un’istanza pg-boss che non può accodare (senza send) i gestori di invoicing.sdi e invoicing.pollStatus falliscono senza emettere né interrogare nulla', async () => {
    const { work, schedule } = fakeBoss();
    await registerJobs({ work, schedule }, deps);
    invoicingSdiJob.mockClear();
    invoicingPollStatusJob.mockClear();
    for (const queue of [SDI_QUEUE, POLL_QUEUE]) {
      const handler = work.mock.calls.find(([name]) => name === queue)?.at(-1);
      expect(handler, `gestore di ${queue}`).toBeTypeOf('function');
      await expect(
        (handler as (jobs: unknown[]) => Promise<unknown>)([{ id: 'lavoro-di-prova', name: queue, data: null }]),
      ).rejects.toThrow();
    }
    expect(invoicingSdiJob).not.toHaveBeenCalled();
    expect(invoicingPollStatusJob).not.toHaveBeenCalled();
  });

  it('OPS-030: exports.build non si pianifica: lo accoda la richiesta dell’esportazione (POST /n/<slug>/api/exports)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    expect(boss.schedule.mock.calls.filter(([name]) => name === EXPORTS_BUILD_QUEUE)).toEqual([]);
  });

  it('OPS-030: exports.build si registra con le sole opzioni { includeMetadata: true }, così il gestore vede retryCount e retryLimit di ogni lavoro', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const calls = boss.work.mock.calls.filter(([name]) => name === EXPORTS_BUILD_QUEUE);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(3);
    expect(calls[0]![1]).toEqual({ includeMetadata: true });
    expect(calls[0]![2]).toBeTypeOf('function');
  });

  it('OPS-030: il gestore di exports.build costruisce un’esportazione per ogni lavoro preso dalla coda, con i suoi dati, la stessa istanza pg-boss e lastAttempt = retryCount >= retryLimit, e restituisce gli esiti', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, EXPORTS_BUILD_QUEUE);
    exportsBuildJob.mockClear();
    const outcomes = [
      { outcome: 'ready', sizeBytes: 1234 },
      { outcome: 'skipped' },
      { outcome: 'shop_deleted' },
      { outcome: 'ready', sizeBytes: 99 },
    ];
    for (const outcome of outcomes) exportsBuildJob.mockResolvedValueOnce(outcome);
    const attempts = [
      { retryCount: 0, retryLimit: 2, lastAttempt: false },
      { retryCount: 1, retryLimit: 2, lastAttempt: false },
      { retryCount: 2, retryLimit: 2, lastAttempt: true },
      { retryCount: 0, retryLimit: 0, lastAttempt: true },
    ];
    const jobs = attempts.map(({ retryCount, retryLimit }, index) => ({
      id: `lavoro-${index + 1}`,
      name: EXPORTS_BUILD_QUEUE,
      data: { exportId: `esportazione-${index + 1}`, shopId: `negozio-${index + 1}` },
      retryCount,
      retryLimit,
    }));
    const result = await handler(jobs);
    expect(exportsBuildJob.mock.calls.map(([data]) => data)).toEqual(jobs.map((job) => job.data));
    exportsBuildJob.mock.calls.forEach(([, jobDeps], index) => {
      const { boss: depsBoss, lastAttempt } = jobDeps as { boss: unknown; lastAttempt: unknown };
      expect(depsBoss, `boss del lavoro ${index + 1}`).toBe(boss);
      expect(lastAttempt, `lastAttempt del lavoro ${index + 1}`).toBe(attempts[index]!.lastAttempt);
    });
    expect(result).toEqual(outcomes);
  });

  it('OPS-030: un errore della costruzione fa fallire il lavoro, così pg-boss lo ritenta con i tentativi dell’invio (retryLimit 2)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, EXPORTS_BUILD_QUEUE);
    exportsBuildJob.mockRejectedValueOnce(new Error('Esportazione non riuscita (passo upload).'));
    await expect(
      handler([
        {
          id: 'lavoro-1',
          name: EXPORTS_BUILD_QUEUE,
          data: { exportId: 'esportazione-1', shopId: 'negozio-1' },
          retryCount: 0,
          retryLimit: 2,
        },
      ]),
    ).rejects.toThrow();
  });

  it('OPS-030: con un’istanza pg-boss che non può accodare (senza send) il gestore di exports.build fallisce senza costruire nulla', async () => {
    const { work, schedule } = fakeBoss();
    await registerJobs({ work, schedule }, deps);
    const handler = work.mock.calls.find(([name]) => name === EXPORTS_BUILD_QUEUE)?.at(-1);
    expect(handler, `gestore di ${EXPORTS_BUILD_QUEUE}`).toBeTypeOf('function');
    exportsBuildJob.mockClear();
    await expect(
      (handler as (jobs: unknown[]) => Promise<unknown>)([
        {
          id: 'lavoro-1',
          name: EXPORTS_BUILD_QUEUE,
          data: { exportId: 'esportazione-1', shopId: 'negozio-1' },
          retryCount: 0,
          retryLimit: 2,
        },
      ]),
    ).rejects.toThrow();
    expect(exportsBuildJob).not.toHaveBeenCalled();
  });

  it('OPS-031: pianifica una sola volta exports.cleanup, ogni giorno alle 4:10 di Roma (cron 10 4 * * *, tz Europe/Rome), con i tentativi della coda (nessun retryLimit)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const calls = boss.schedule.mock.calls.filter(([name]) => name === EXPORTS_CLEANUP_QUEUE);
    expect(calls).toEqual([[EXPORTS_CLEANUP_QUEUE, '10 4 * * *', null, { tz: 'Europe/Rome' }]]);
  });

  it('OPS-031: il gestore registrato per exports.cleanup esegue la pulizia delle esportazioni (exportsCleanupJob) una volta per il lavoro pianificato e restituisce il suo esito', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, EXPORTS_CLEANUP_QUEUE);
    exportsCleanupJob.mockClear();
    exportsCleanupJob.mockResolvedValueOnce({ expired: 3, stale: 1, errors: 0 });
    const result = await handler([{ id: 'lavoro-di-prova', name: EXPORTS_CLEANUP_QUEUE, data: null }]);
    expect(exportsCleanupJob).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ expired: 3, stale: 1, errors: 0 });
  });

  it('OPS-031: un errore della pulizia delle esportazioni fa fallire il lavoro (pg-boss lo segna fallito)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, EXPORTS_CLEANUP_QUEUE);
    exportsCleanupJob.mockRejectedValueOnce(new Error('Lavoro exports.cleanup: 2 esportazioni non riuscite.'));
    await expect(handler([{ id: 'lavoro-di-prova', name: EXPORTS_CLEANUP_QUEUE, data: null }])).rejects.toThrow();
  });

  it('OPS-023: pianifica una sola volta audit.redactIps, ogni giorno alle 4:20 di Roma (cron 20 4 * * *, tz Europe/Rome), con i tentativi della coda (nessun retryLimit)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const calls = boss.schedule.mock.calls.filter(([name]) => name === REDACT_IPS_QUEUE);
    expect(calls).toEqual([[REDACT_IPS_QUEUE, '20 4 * * *', null, { tz: 'Europe/Rome' }]]);
  });

  it('OPS-023: il gestore registrato per audit.redactIps azzera gli IP vecchi (auditRedactIpsJob) una volta per il lavoro pianificato e restituisce il suo esito', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, REDACT_IPS_QUEUE);
    auditRedactIpsJob.mockClear();
    auditRedactIpsJob.mockResolvedValueOnce({ redacted: 5 });
    const result = await handler([{ id: 'lavoro-di-prova', name: REDACT_IPS_QUEUE, data: null }]);
    expect(auditRedactIpsJob).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ redacted: 5 });
  });

  it('OPS-023: un errore dell’azzeramento degli IP fa fallire il lavoro (pg-boss lo segna fallito)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    const handler = handlerOf(boss, REDACT_IPS_QUEUE);
    auditRedactIpsJob.mockRejectedValueOnce(new Error('Lavoro audit.redactIps non riuscito.'));
    await expect(handler([{ id: 'lavoro-di-prova', name: REDACT_IPS_QUEUE, data: null }])).rejects.toThrow();
  });
});

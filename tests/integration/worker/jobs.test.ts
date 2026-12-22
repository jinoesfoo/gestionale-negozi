import { randomUUID } from 'node:crypto';
import type { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb } from '@/server/db/client';
import { isEmailSuppressed } from '@/server/db/email-suppressions';
import { enqueueEmail } from '@/server/email/enqueue';
import { FakeEmailSender } from '@/server/email/fake';
import { createWorkerBoss } from '@/server/jobs/boss';
import { sendEmailJob } from '@/server/jobs/email-send';
import { registerJobs } from '@/server/jobs/registry';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';

// Il worker con la coda e il database veri (01 FON-T10): pg-boss come app_jobs esegue un lavoro di prova; `email.send`
// con il fornitore finto registra il messaggio; verso un indirizzo escluso (letto da email_suppressions con il ruolo
// del worker, app_worker: DATABASE_URL = TEST_DATABASE_WORKER_URL) termina senza invio e con esito `suppressed`. Le
// code esistono già: le crea il globalSetup dei test di integrazione con ensureQueues(). La coda di prova la crea e la
// toglie questo file; le righe e i lavori di questo file si tolgono alla fine.
// Da ACC-T04 registerJobs registra anche il gestore di auth.cleanupLoginFailures e ne scrive la pianificazione (03,
// nota (7) del piano di ACC-T04): qui riceve un boss con i gestori veri e uno schedule che non fa nulla, perché una
// pianificazione vera resterebbe in pgboss.schedule del database di sviluppo, che i test condividono con `pnpm worker`;
// i gestori registrati si fermano tutti alla fine di ogni test. Da MOD-T02 registerJobs registra anche il gestore di
// modules.trialReminders (04 MOD-008): si ferma con gli altri, perché sul database condiviso potrebbe prendere il lavoro
// vero delle 9:00 dello sviluppo e, senza send() nel boss di questo file, farlo fallire (revisione di MOD-T02). Da
// BIL-T05 registerJobs registra anche i gestori di billing.sync e billing.events.retry (05 §Lavoro `billing.sync`): qui
// non si registrano davvero (il boss di questo file li salta), perché sul database condiviso prenderebbero i lavori
// billing.sync accodati dai test del webhook (int-app, stripe-webhook.test.ts) e li eseguirebbero con la chiave Stripe
// dei test, cambiando le righe di stripe_events che quei test controllano. La sincronizzazione la provano i test di
// billing-sync*.test.ts e billing-events-retry.test.ts, con un client Stripe finto. Da BIL-T07 lo stesso per
// billing.sweep, che sul database condiviso accoderebbe sincronizzazioni e annullerebbe abbonamenti dei negozi degli
// altri test: lo provano billing-sweep.test.ts e billing-test-clock-stripe.test.ts, solo sui loro negozi. Da BIL-T09 lo
// stesso per shops.purge (05 BIL-013): sul database condiviso chiamerebbe shops_to_purge, che prenota gli avvisi di
// tutti i negozi chiusi, e cancellerebbe negozi e file degli altri test e dello sviluppo; lo prova
// shops-purge-job.test.ts, solo sui suoi negozi. Da BIL-T11 lo stesso per invoicing.sdi e invoicing.pollStatus (05
// BIL-016): sul database condiviso emetterebbero e interrogherebbero le righe di sdi_invoices degli altri test, con il
// fornitore del processo; li provano invoicing-sdi.test.ts e invoicing-poll-status.test.ts, con il fornitore finto.
// Da ADM-T03 lo stesso per shops.closeInactiveTrials (07 ADM-013): sul database condiviso shops_close_inactive_trials
// avviserebbe e chiuderebbe i negozi in prova inattivi degli altri test e dello sviluppo; lo prova
// shops-close-inactive.test.ts, solo sui suoi negozi.

const DOMAIN = 'fon-t10-worker.example.com';
const TEST_QUEUE = `test.fon-t10.${randomUUID()}`;
const CLEANUP_QUEUE = 'auth.cleanupLoginFailures';
const TRIAL_REMINDERS_QUEUE = 'modules.trialReminders';
/**
 * Le code che questo file non registra davvero (vedi sopra): i lavori di Stripe, da BIL-T09 shops.purge e da BIL-T11 i
 * lavori della fattura elettronica, da ADM-T03 la chiusura dei negozi in prova inattivi, da OPS-T08 i lavori delle
 * esportazioni e l'azzeramento degli IP del registro (un gestore vero prenderebbe i lavori accodati dagli altri file sul
 * database condiviso, e la pulizia chiuderebbe le loro esportazioni).
 */
const UNREGISTERED_QUEUES: ReadonlySet<string> = new Set([
  'billing.sync',
  'billing.events.retry',
  'billing.sweep',
  'shops.purge',
  'shops.closeInactiveTrials',
  'invoicing.sdi',
  'invoicing.pollStatus',
  'exports.build',
  'exports.cleanup',
  'audit.redactIps',
]);
const address = (tag: string) => `${tag}-${randomUUID()}@${DOMAIN}`;

let boss: PgBoss;

/**
 * Il boss del worker per registerJobs: work() vero, tranne per le code di Stripe (BIL-T05, BIL-T07) e per shops.purge
 * (BIL-T09), e schedule() che non scrive nulla nel database condiviso.
 */
function withoutSchedules(): Pick<PgBoss, 'work' | 'schedule'> {
  const realWork = boss.work.bind(boss) as (name: string, ...rest: unknown[]) => Promise<string>;
  const work = ((name: string, ...rest: unknown[]) =>
    UNREGISTERED_QUEUES.has(name)
      ? Promise.resolve('gestore-non-registrato')
      : realWork(name, ...rest)) as PgBoss['work'];
  return { work, schedule: async () => undefined };
}

/**
 * L'istanza per accodare la mail di prova con priorità alta: il gestore di email.send prende i lavori per priorità e
 * poi in ordine di creazione, uno ogni 2 secondi, e da ACC-T04 i file int-app che girano insieme accodano molte email
 * (avvisi dei secondi fattori, link di recupero, browser nuovi); senza priorità la mail di prova potrebbe aspettarle
 * tutte e superare i 20 secondi di `settled`. Il gestore, la coda e enqueueEmail restano quelli veri.
 */
function urgent(): { send: PgBoss['send'] } {
  return {
    send: ((name: string, data: object, options: { deleteAfterSeconds: number }) =>
      boss.send(name, data, { ...options, priority: 10 })) as PgBoss['send'],
  };
}

/** Ferma i gestori registrati da registerJobs. */
async function stopRegisteredWorkers(): Promise<void> {
  await boss.offWork('email.send');
  await boss.offWork(CLEANUP_QUEUE);
  await boss.offWork(TRIAL_REMINDERS_QUEUE);
}

/** Aspetta che il lavoro arrivi a uno stato finale; restituisce il lavoro. */
async function settled(name: string, id: string, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const job = await boss.getJobById(name, id);
    if (job && ['completed', 'failed', 'cancelled'].includes(job.state)) return job;
    if (Date.now() > deadline) throw new Error(`il lavoro ${name} non è finito in ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

beforeAll(async () => {
  boss = createWorkerBoss(testDatabaseUrl('jobs'));
  boss.on('error', () => {});
  await boss.start();
});

afterAll(async () => {
  await boss.stop({ graceful: false });
  await rolePool('owner').query('DELETE FROM public.email_suppressions WHERE email LIKE $1', [`%@${DOMAIN}`]);
  await rolePool('jobs').query("DELETE FROM pgboss.job WHERE name = 'email.send' AND data->>'to' LIKE $1", [
    `%@${DOMAIN}`,
  ]);
  await closeDb();
  await closeRolePools();
});

describe('lavori del worker', () => {
  it('FON-003: pg-boss, come app_jobs, esegue un lavoro di prova', async () => {
    const who = await boss.getDb().executeSql('SELECT current_user');
    expect(who.rows[0]).toEqual({ current_user: 'app_jobs' });

    await boss.createQueue(TEST_QUEUE);
    try {
      const received: unknown[] = [];
      await boss.work<{ ping: number }>(TEST_QUEUE, { pollingIntervalSeconds: 0.5 }, async (jobs) => {
        for (const job of jobs) received.push(job.data);
        return { pong: true };
      });
      const id = await boss.send(TEST_QUEUE, { ping: 1 });
      expect(id).toBeTruthy();
      const job = await settled(TEST_QUEUE, id!);
      expect(job.state).toBe('completed');
      expect(received).toEqual([{ ping: 1 }]);
    } finally {
      await boss.offWork(TEST_QUEUE);
      await boss.deleteQueue(TEST_QUEUE);
    }
  });

  it('FON-011: email.send verso un indirizzo escluso termina senza invio e con esito suppressed', async () => {
    const email = address('escluso');
    await rolePool('owner').query("INSERT INTO public.email_suppressions (email, reason) VALUES ($1, 'bounce')", [
      email,
    ]);
    const sender = new FakeEmailSender();
    expect(await isEmailSuppressed(email)).toBe(true);
    expect(await isEmailSuppressed(address('non-escluso'))).toBe(false);

    const result = await sendEmailJob(
      { to: email.toUpperCase(), template: 'prova', data: {} },
      { sender, isSuppressed: isEmailSuppressed },
    );
    expect(result).toEqual({ status: 'suppressed' });
    expect(sender.sent).toEqual([]);
  });

  it('FON-011: email.send, passando dalla coda, invia con il fornitore finto e apre il link cifrato', async () => {
    const sender = new FakeEmailSender();
    await registerJobs(withoutSchedules(), { sender, isSuppressed: isEmailSuppressed });
    try {
      const to = address('destinatario');
      const link = `https://app.localhost/invito/${randomUUID()}`;
      const id = await enqueueEmail(urgent(), { to, template: 'prova', data: {}, secrets: { link } });
      expect(id).toBeTruthy();
      const job = await settled('email.send', id!);
      expect(job.state).toBe('completed');
      expect(job.output).toMatchObject({ status: 'sent' });
      const message = sender.sent.find((sent) => sent.to === to);
      expect(message?.text).toContain(link);
    } finally {
      await stopRegisteredWorkers();
    }
  });

  // Dalla revisione di FON-T10: l'esito `suppressed` si prova anche passando dalla coda, come lo salva pg-boss.
  it('FON-011: email.send verso un indirizzo escluso, passando dalla coda, termina con esito suppressed senza invio', async () => {
    const email = address('escluso-coda');
    await rolePool('owner').query("INSERT INTO public.email_suppressions (email, reason) VALUES ($1, 'complaint')", [
      email,
    ]);
    const sender = new FakeEmailSender();
    await registerJobs(withoutSchedules(), { sender, isSuppressed: isEmailSuppressed });
    try {
      const id = await enqueueEmail(urgent(), { to: email.toUpperCase(), template: 'prova', data: {} });
      expect(id).toBeTruthy();
      const job = await settled('email.send', id!);
      expect(job.state).toBe('completed');
      expect(job.output).toEqual({ status: 'suppressed' });
      expect(sender.sent.filter((sent) => sent.to.toLowerCase() === email)).toEqual([]);
    } finally {
      await stopRegisteredWorkers();
    }
  });
});

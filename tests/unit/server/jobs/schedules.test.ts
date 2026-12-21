import { describe, expect, it, vi } from 'vitest';
import { FakeEmailSender } from '@/server/email/fake';
import { QUEUES } from '@/server/jobs/queues';
import { registerJobs } from '@/server/jobs/registry';
import { JOB_SCHEDULES, manualSendOptions } from '@/server/jobs/schedules';
import { AUDIT_REDACT_IPS_CRON, AUDIT_REDACT_IPS_QUEUE } from '@/server/jobs/audit-redact-ips';
import { EXPORTS_CLEANUP_CRON, EXPORTS_CLEANUP_QUEUE } from '@/server/jobs/exports-cleanup';
import { SHOPS_CLOSE_INACTIVE_CRON, SHOPS_CLOSE_INACTIVE_QUEUE } from '@/server/jobs/shops-close-inactive';

// L'elenco comune delle pianificazioni, src/server/jobs/schedules.ts (07 ADM-013 e §jobs:send; ADM-T03, note (7) e (8)
// del piano e (e) della fase test, 17/12/2026). JOB_SCHEDULES ha una voce { queue, cron, options: { tz, retryLimit? } }
// per ogni schedule() del registro dei lavori, nello stesso ordine e con gli stessi valori: il registro le legge da qui,
// e anche il comando jobs:send, che accoda a mano solo le code pianificate. manualSendOptions(coda) dà le opzioni d'invio
// di una coda pianificata, cioè il solo retryLimit della sua pianificazione se c'è (altrimenti un oggetto vuoto), oppure
// null se la coda non è pianificata (billing.sync, email.send, invoicing.sdi, exports.build hanno bisogno di dati), se è shops.purge (la
// cancellazione dei negozi non si lancia a mano) o se il nome non è una coda. ADM-T03 aggiunge la pianificazione di
// shops.closeInactiveTrials, subito dopo quella di shops.purge: ogni giorno alle 8:00 di Roma, senza nuovi tentativi
// (SHOPS_CLOSE_INACTIVE_CRON = '0 8 * * *'). OPS-T08 (08 OPS-023, OPS-031; note del piano, decisioni 7 e 8) aggiunge
// in fondo, dopo invoicing.pollStatus, exports.cleanup ogni giorno alle 4:10 di Roma (EXPORTS_CLEANUP_CRON =
// '10 4 * * *', in src/server/jobs/exports-cleanup.ts) e audit.redactIps alle 4:20 (AUDIT_REDACT_IPS_CRON =
// '20 4 * * *', in src/server/jobs/audit-redact-ips.ts), tutte e due con i tentativi della coda (nessun retryLimit:
// ripetere è innocuo); da allora jobs:send le accoda a mano. Il registro qui riceve un'istanza pg-boss finta: conta
// solo che cosa pianifica.

const deps = { sender: new FakeEmailSender(), isSuppressed: async () => false };

function fakeBoss() {
  return {
    work: vi.fn<(name: string, ...rest: unknown[]) => Promise<string>>(async () => 'id-del-gestore'),
    schedule: vi.fn<(name: string, ...rest: unknown[]) => Promise<void>>(async () => undefined),
    send: vi.fn<(name: string, ...rest: unknown[]) => Promise<string | null>>(async () => 'id-del-lavoro'),
  };
}

const ROME = 'Europe/Rome';

describe('pianificazioni dei lavori (src/server/jobs/schedules.ts)', () => {
  it('ADM-013: la coda shops.closeInactiveTrials si pianifica ogni giorno alle 8:00 (cron 0 8 * * *)', () => {
    expect(SHOPS_CLOSE_INACTIVE_QUEUE).toBe('shops.closeInactiveTrials');
    expect(SHOPS_CLOSE_INACTIVE_CRON).toBe('0 8 * * *');
  });

  it('OPS-031 OPS-023: exports.cleanup si pianifica ogni giorno alle 4:10 (cron 10 4 * * *), audit.redactIps alle 4:20 (cron 20 4 * * *)', () => {
    expect(EXPORTS_CLEANUP_QUEUE).toBe('exports.cleanup');
    expect(EXPORTS_CLEANUP_CRON).toBe('10 4 * * *');
    expect(AUDIT_REDACT_IPS_QUEUE).toBe('audit.redactIps');
    expect(AUDIT_REDACT_IPS_CRON).toBe('20 4 * * *');
  });

  it('FON-003 ADM-013: JOB_SCHEDULES ha una voce per ogni schedule() del registro, nello stesso ordine e con gli stessi valori (coda, orario, nessun dato, opzioni)', async () => {
    const boss = fakeBoss();
    await registerJobs(boss, deps);
    expect(JOB_SCHEDULES.map(({ queue, cron, options }) => [queue, cron, null, options])).toEqual(
      boss.schedule.mock.calls,
    );
  });

  it('ACC-004 MOD-008 BIL-006 BIL-011 BIL-013 ADM-013 BIL-016 OPS-031 OPS-023: JOB_SCHEDULES è l’elenco delle nove pianificazioni, con shops.closeInactiveTrials subito dopo shops.purge ed exports.cleanup e audit.redactIps in fondo', () => {
    expect(JOB_SCHEDULES).toEqual([
      { queue: 'auth.cleanupLoginFailures', cron: '30 4 * * *', options: { tz: ROME } },
      { queue: 'modules.trialReminders', cron: '0 9 * * *', options: { tz: ROME, retryLimit: 0 } },
      { queue: 'billing.events.retry', cron: '*/5 * * * *', options: { tz: ROME } },
      { queue: 'billing.sweep', cron: '0 * * * *', options: { tz: ROME, retryLimit: 0 } },
      { queue: 'shops.purge', cron: '0 3 * * *', options: { tz: ROME, retryLimit: 0 } },
      { queue: 'shops.closeInactiveTrials', cron: '0 8 * * *', options: { tz: ROME, retryLimit: 0 } },
      { queue: 'invoicing.pollStatus', cron: '20 * * * *', options: { tz: ROME, retryLimit: 0 } },
      { queue: 'exports.cleanup', cron: '10 4 * * *', options: { tz: ROME } },
      { queue: 'audit.redactIps', cron: '20 4 * * *', options: { tz: ROME } },
    ]);
  });

  it('FON-003: ogni coda pianificata è nell’elenco di ensureQueues, una volta sola', () => {
    const names = new Set(QUEUES.map((queue) => queue.name));
    for (const { queue } of JOB_SCHEDULES) expect(names.has(queue), queue).toBe(true);
    expect(new Set(JOB_SCHEDULES.map(({ queue }) => queue)).size).toBe(JOB_SCHEDULES.length);
  });

  it.each([
    ['auth.cleanupLoginFailures', {}],
    ['modules.trialReminders', { retryLimit: 0 }],
    ['billing.events.retry', {}],
    ['billing.sweep', { retryLimit: 0 }],
    ['shops.closeInactiveTrials', { retryLimit: 0 }],
    ['invoicing.pollStatus', { retryLimit: 0 }],
    ['exports.cleanup', {}],
    ['audit.redactIps', {}],
  ])(
    'ADM-013 OPS-031 OPS-023: manualSendOptions(%s) dà le opzioni d’invio della sua pianificazione, cioè il solo retryLimit se c’è: %j',
    (queue, expected) => {
      expect(manualSendOptions(queue)).toEqual(expected);
    },
  );

  it.each([
    ['shops.purge', 'la cancellazione dei negozi non si lancia a mano'],
    ['billing.sync', 'non pianificata: ha bisogno di dati'],
    ['email.send', 'non pianificata: ha bisogno di dati'],
    ['invoicing.sdi', 'non pianificata: ha bisogno di dati'],
    ['exports.build', 'non pianificata: ha bisogno di dati'],
    ['nome-sconosciuto', 'non è una coda'],
    ['', 'nome vuoto'],
    ['SHOPS.CLOSEINACTIVETRIALS', 'il nome si confronta esatto'],
    ['__proto__', 'nome di una proprietà di Object'],
    ['toString', 'nome di una proprietà di Object'],
  ])('ADM-013: manualSendOptions(%j) è null (%s)', (queue) => {
    expect(manualSendOptions(queue)).toBeNull();
  });

  it('ADM-013: ogni coda pianificata tranne shops.purge si può accodare a mano, con il retryLimit della sua pianificazione e nient’altro (non il fuso)', () => {
    for (const { queue, options } of JOB_SCHEDULES) {
      if (queue === 'shops.purge') continue;
      const expected = options.retryLimit === undefined ? {} : { retryLimit: options.retryLimit };
      expect(manualSendOptions(queue), queue).toEqual(expected);
    }
  });
});

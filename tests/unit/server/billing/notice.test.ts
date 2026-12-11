import { describe, expect, it } from 'vitest';
import { billingNotice, failureReminderDue, suspensionDate } from '@/server/billing/notice';

// La tolleranza vista dal banner e dal secondo avviso (05 BIL-010, BIL-011; note del piano di BIL-T07, «Scelte del
// piano»). Funzioni pure, con `now` dal test (00 §5):
// - suspensionDate(graceStartedAt, graceDays): la data in cui la tolleranza finisce, grace_started_at + graceDays giorni;
// - failureReminderDue({ status, graceStartedAt, graceDays, reminderSentAt, now }): vero se il negozio è (o resta) in
//   payment_failed, la tolleranza è partita, il secondo avviso non è ancora stato riservato e mancano 2 giorni o meno
//   alla sospensione;
// - billingNotice({ status, graceStartedAt, graceDays, now }): il contenuto del banner: in payment_failed la data di
//   sospensione e i giorni rimasti (arrotondati per eccesso, mai sotto zero: dopo la scadenza la sospensione arriva con
//   il giro orario di billing.sweep), in suspended il solo stato, negli altri stati nessun banner.
// Il modulo src/server/billing/notice.ts nasce in fase codice: finché manca, il file fallisce al caricamento.

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const NOW = new Date('2026-12-11T10:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe('suspensionDate (BIL-010)', () => {
  it('BIL-010: la sospensione cade graceDays giorni dopo l’inizio della tolleranza', () => {
    expect(suspensionDate(new Date('2026-12-10T08:30:00.000Z'), 7)).toEqual(new Date('2026-12-17T08:30:00.000Z'));
  });
});

describe('failureReminderDue (BIL-010)', () => {
  const base = { status: 'payment_failed', graceDays: 7, reminderSentAt: null, now: NOW } as const;

  it.each([
    ['mancano esattamente 2 giorni', ago(5 * DAY), true],
    ['mancano 2 giorni meno un’ora', ago(5 * DAY + HOUR), true],
    ['manca un’ora', ago(7 * DAY - HOUR), true],
    ['mancano 2 giorni e un’ora', ago(5 * DAY - HOUR), false],
    ['la tolleranza è appena partita', ago(0), false],
  ] as const)('BIL-010: %s → secondo avviso %s', (_label, graceStartedAt, due) => {
    expect(failureReminderDue({ ...base, graceStartedAt })).toBe(due);
  });

  it('BIL-010: il secondo avviso parte una sola volta: già riservato non è più dovuto', () => {
    expect(failureReminderDue({ ...base, graceStartedAt: ago(6 * DAY), reminderSentAt: ago(HOUR) })).toBe(false);
  });

  it.each(['active', 'trial', 'payment_processing', 'suspended', 'closed'] as const)(
    'BIL-010: fuori da payment_failed (%s) il secondo avviso non è dovuto',
    (status) => {
      expect(failureReminderDue({ ...base, status, graceStartedAt: ago(6 * DAY) })).toBe(false);
    },
  );

  it('BIL-010: senza inizio della tolleranza il secondo avviso non è dovuto', () => {
    expect(failureReminderDue({ ...base, graceStartedAt: null })).toBe(false);
  });
});

describe('billingNotice (BIL-010, BIL-011)', () => {
  it.each([
    ['partita adesso', ago(0), 7],
    ['partita 2 giorni fa', ago(2 * DAY), 5],
    ['partita 2 giorni e un’ora fa', ago(2 * DAY + HOUR), 5],
    ['partita 6 giorni e 23 ore fa', ago(7 * DAY - HOUR), 1],
    ['scaduta e non ancora sospesa', ago(7 * DAY + HOUR), 0],
  ] as const)(
    'BIL-010: in payment_failed con la tolleranza %s il banner dà la data di sospensione e %i giorni',
    (_l, graceStartedAt, daysLeft) => {
      expect(billingNotice({ status: 'payment_failed', graceStartedAt, graceDays: 7, now: NOW })).toEqual({
        kind: 'payment_failed',
        suspendsAt: new Date(graceStartedAt.getTime() + 7 * DAY),
        daysLeft,
      });
    },
  );

  it('BIL-011: in suspended il banner dice solo che il negozio è sospeso', () => {
    expect(billingNotice({ status: 'suspended', graceStartedAt: ago(10 * DAY), graceDays: 7, now: NOW })).toEqual({
      kind: 'suspended',
    });
  });

  it.each(['trial', 'active', 'payment_processing', 'closed'] as const)('BIL-010: in %s non c’è banner', (status) => {
    expect(billingNotice({ status, graceStartedAt: null, graceDays: 7, now: NOW })).toBeNull();
  });
});

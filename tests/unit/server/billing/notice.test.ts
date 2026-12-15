import { describe, expect, it } from 'vitest';
import {
  billingNotice,
  failureReminderDue,
  modulesWhileSuspended,
  ownerBillingEmailFor,
  suspensionDate,
  writableWhileSuspended,
} from '@/server/billing/notice';
import { SHOP_BILLING_STATUSES, type ShopBillingStatus } from '@/server/billing/state';

// La tolleranza vista dal banner e dal secondo avviso (05 BIL-010, BIL-011; note del piano di BIL-T07, «Scelte del
// piano»). Funzioni pure, con `now` dal test (00 §5):
// - suspensionDate(graceStartedAt, graceDays): la data in cui la tolleranza finisce, grace_started_at + graceDays giorni;
// - failureReminderDue({ status, graceStartedAt, graceDays, reminderSentAt, now }): vero se il negozio è (o resta) in
//   payment_failed, la tolleranza è partita, il secondo avviso non è ancora stato riservato e mancano 2 giorni o meno
//   alla sospensione;
// - billingNotice({ status, graceStartedAt, graceDays, now }): il contenuto del banner: in payment_failed la data di
//   sospensione e i giorni rimasti, cioè i giorni di calendario nel fuso di Roma fra oggi e la data mostrata (0 «oggi»,
//   mai sotto zero: dopo la scadenza la sospensione arriva con il giro orario di billing.sweep), così il numero non
//   contraddice la data (correzione 1 della terza revisione di BIL-T07; prima era l'arrotondamento per eccesso delle 24
//   ore); in suspended il solo stato, negli altri stati nessun banner;
// - writableWhileSuspended(tense, codes = platform.suspendedWritableModules, modules = MODULES): la frase sui moduli che
//   restano usabili da sospeso (04 MOD-006), con i nomi del registro dei moduli, al presente per il banner e l'email
//   della sospensione e al futuro per il secondo avviso, payment-failed-reminder (correzione 2 della seconda revisione);
// - modulesWhileSuspended(tense, codes, modules): la frase intera che usano banner ed email: con almeno un modulo quella
//   di writableWhileSuspended seguita da «, gli altri moduli sono in sola lettura» (al futuro «saranno»), con l'elenco
//   vuoto «tutti i moduli sono in sola lettura» (al futuro «saranno»): da sospeso restano scrivibili le pagine del
//   negozio (Membri, Impostazioni, Abbonamento), quindi la frase parla solo dei moduli (correzione 7 della terza
//   revisione);
// - ownerBillingEmailFor({ from, to, graceStartedAt, graceDays, reminderSentAt, now }): l'email ai titolari attivi che
//   billing.sync accoda dopo il commit, e se la sincronizzazione prenota il secondo avviso (05 §Lavoro billing.sync,
//   passo 6; correzione 2 della quinta revisione, 00 §5). `from` è lo stato salvato, `to` lo stato finale,
//   `graceStartedAt` quello dopo gli effetti di transizione, `reminderSentAt` il failure_reminder_sent_at salvato. Le
//   regole, in ordine: nessuna email da closed (scelta A); payment-failed entrando in payment_failed, con la data di
//   sospensione; payment-failed-reminder, con la prenotazione, se il negozio resta in payment_failed e
//   failureReminderDue è vera; shop-suspended entrando in suspended; payment-restored verso active da payment_failed o
//   suspended; altrimenti nessuna. Entrando in payment_failed con 2 giorni o meno alla sospensione parte solo
//   payment-failed (scelta B); nessun payment-restored tornando ad active da payment_processing (scelta C).
// ownerBillingEmailFor nasce in fase codice (correzione 2 della quinta revisione): finché manca, i suoi casi falliscono.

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
    // Correzione 1 della terza revisione: la sospensione cade oggi (11/12 alle 12:00 di Roma), quindi «oggi».
    ['partita 6 giorni e 23 ore fa', ago(7 * DAY - HOUR), 0],
    // L'ora di adesso (11:00 di Roma) viene prima di quella dell'inizio (13:00): sospensione il 13/12, tra 2 giorni.
    ['partita 4 giorni e 22 ore fa', ago(4 * DAY + 22 * HOUR), 2],
    ['scaduta e non ancora sospesa', ago(7 * DAY + HOUR), 0],
    // La data di sospensione è di ieri (10/12): la differenza di calendario è -1, portata a 0 («mai sotto 0»).
    ['scaduta dal giorno prima', ago(8 * DAY), 0],
  ] as const)(
    'BIL-010: in payment_failed con la tolleranza %s il banner dà la data di sospensione e i giorni di calendario di Roma fino a quella data',
    (_l, graceStartedAt, daysLeft) => {
      expect(billingNotice({ status: 'payment_failed', graceStartedAt, graceDays: 7, now: NOW })).toEqual({
        kind: 'payment_failed',
        suspendsAt: new Date(graceStartedAt.getTime() + 7 * DAY),
        daysLeft,
      });
    },
  );

  it('BIL-010: i giorni sono quelli del calendario di Roma: dopo la mezzanotte di Roma, prima di quella UTC, una sospensione in giornata è «oggi»', () => {
    // 11/12 alle 23:30 UTC = 12/12 alle 0:30 di Roma; la sospensione cade il 12/12 alle 23:00 di Roma (22:00 UTC).
    const now = new Date('2026-12-11T23:30:00.000Z');
    expect(
      billingNotice({
        status: 'payment_failed',
        graceStartedAt: new Date('2026-12-05T22:00:00.000Z'),
        graceDays: 7,
        now,
      }),
    ).toEqual({ kind: 'payment_failed', suspendsAt: new Date('2026-12-12T22:00:00.000Z'), daysLeft: 0 });
  });

  it('BIL-010: a cavallo del ritorno all’ora solare (25/10/2026) i giorni restano quelli del calendario di Roma', () => {
    // 23/10 alle 22:30 UTC = 24/10 alle 0:30 di Roma (ora legale); la sospensione cade il 26/10 alle 11:00 di Roma.
    const now = new Date('2026-10-23T22:30:00.000Z');
    expect(
      billingNotice({
        status: 'payment_failed',
        graceStartedAt: new Date('2026-10-19T10:00:00.000Z'),
        graceDays: 7,
        now,
      }),
    ).toEqual({ kind: 'payment_failed', suspendsAt: new Date('2026-10-26T10:00:00.000Z'), daysLeft: 2 });
  });

  it('BIL-011: in suspended il banner dice solo che il negozio è sospeso', () => {
    expect(billingNotice({ status: 'suspended', graceStartedAt: ago(10 * DAY), graceDays: 7, now: NOW })).toEqual({
      kind: 'suspended',
    });
  });

  it.each(['trial', 'active', 'payment_processing', 'closed'] as const)('BIL-010: in %s non c’è banner', (status) => {
    expect(billingNotice({ status, graceStartedAt: null, graceDays: 7, now: NOW })).toBeNull();
  });
});

describe('writableWhileSuspended (BIL-010, BIL-011, MOD-006)', () => {
  const MODULES = [
    { code: 'cassa', name: 'Cassa' },
    { code: 'sospesi', name: 'Sospesi' },
    { code: 'magazzino', name: 'Magazzino AI' },
  ];

  it('BIL-011 MOD-006: con la configurazione della piattaforma nomina il modulo Cassa, al presente e al futuro', () => {
    expect(writableWhileSuspended('present')).toBe('resta usabile solo il modulo Cassa');
    expect(writableWhileSuspended('future')).toBe('resterà usabile solo il modulo Cassa');
  });

  it.each([
    ['un modulo', ['sospesi'], 'resta usabile solo il modulo Sospesi', 'resterà usabile solo il modulo Sospesi'],
    [
      'due moduli',
      ['cassa', 'sospesi'],
      'restano usabili solo i moduli Cassa e Sospesi',
      'resteranno usabili solo i moduli Cassa e Sospesi',
    ],
    [
      'tre moduli, nell’ordine della configurazione',
      ['magazzino', 'cassa', 'sospesi'],
      'restano usabili solo i moduli Magazzino AI, Cassa e Sospesi',
      'resteranno usabili solo i moduli Magazzino AI, Cassa e Sospesi',
    ],
    [
      'un codice assente dal registro, che compare con il codice',
      ['cassa', 'nuovo'],
      'restano usabili solo i moduli Cassa e nuovo',
      'resteranno usabili solo i moduli Cassa e nuovo',
    ],
    ['nessun modulo', [], 'nessun modulo resta usabile', 'nessun modulo resterà usabile'],
  ] as const)('BIL-011 MOD-006: con %s la frase segue la configurazione', (_label, codes, present, future) => {
    expect(writableWhileSuspended('present', codes, MODULES)).toBe(present);
    expect(writableWhileSuspended('future', codes, MODULES)).toBe(future);
  });
});

describe('modulesWhileSuspended (BIL-010, BIL-011, MOD-006)', () => {
  const MODULES = [
    { code: 'cassa', name: 'Cassa' },
    { code: 'sospesi', name: 'Sospesi' },
  ];

  it('BIL-011 MOD-006: con la configurazione della piattaforma dice che resta usabile solo Cassa e che gli altri moduli sono in sola lettura, al presente e al futuro', () => {
    expect(modulesWhileSuspended('present')).toBe(
      'resta usabile solo il modulo Cassa, gli altri moduli sono in sola lettura',
    );
    expect(modulesWhileSuspended('future')).toBe(
      'resterà usabile solo il modulo Cassa, gli altri moduli saranno in sola lettura',
    );
  });

  it.each([
    [
      'un modulo',
      ['sospesi'],
      'resta usabile solo il modulo Sospesi, gli altri moduli sono in sola lettura',
      'resterà usabile solo il modulo Sospesi, gli altri moduli saranno in sola lettura',
    ],
    [
      'due moduli',
      ['cassa', 'sospesi'],
      'restano usabili solo i moduli Cassa e Sospesi, gli altri moduli sono in sola lettura',
      'resteranno usabili solo i moduli Cassa e Sospesi, gli altri moduli saranno in sola lettura',
    ],
    ['nessun modulo', [], 'tutti i moduli sono in sola lettura', 'tutti i moduli saranno in sola lettura'],
  ] as const)(
    'BIL-011 MOD-006: con %s la frase intera segue la configurazione (correzione 7 della terza revisione)',
    (_label, codes, present, future) => {
      expect(modulesWhileSuspended('present', codes, MODULES)).toBe(present);
      expect(modulesWhileSuspended('future', codes, MODULES)).toBe(future);
    },
  );
});

describe('ownerBillingEmailFor (BIL-010, BIL-011, BIL-014)', () => {
  // Il tempo base: la tolleranza è partita un giorno prima di now, con 7 giorni, e il secondo avviso non è prenotato: la
  // sospensione cade fra 6 giorni e l'avviso non è ancora dovuto.
  const base = { graceStartedAt: ago(DAY), graceDays: 7, reminderSentAt: null, now: NOW };
  const SUSPENDS_AT = new Date(NOW.getTime() + 6 * DAY);
  const NONE = { email: null, reserveReminder: false };

  // Le coppie (stato salvato, stato finale) fra i sei stati: 10 mandano un'email, le altre 26 no.
  type Pair = [ShopBillingStatus, ShopBillingStatus];
  const TO_PAYMENT_FAILED = ['trial', 'active', 'payment_processing', 'suspended'] as const;
  const TO_SUSPENDED = ['trial', 'active', 'payment_processing', 'payment_failed'] as const;
  const TO_ACTIVE = ['payment_failed', 'suspended'] as const;
  const PAIRS = SHOP_BILLING_STATUSES.flatMap((from) => SHOP_BILLING_STATUSES.map((to): Pair => [from, to]));
  const WITH_EMAIL: Pair[] = [
    ...TO_PAYMENT_FAILED.map((from): Pair => [from, 'payment_failed']),
    ...TO_SUSPENDED.map((from): Pair => [from, 'suspended']),
    ...TO_ACTIVE.map((from): Pair => [from, 'active']),
  ];
  const WITHOUT_EMAIL = PAIRS.filter(([from, to]) => !WITH_EMAIL.some(([f, t]) => f === from && t === to));

  it.each(TO_PAYMENT_FAILED)(
    'BIL-010: da %s a payment_failed parte payment-failed con la data di sospensione, senza prenotare il secondo avviso',
    (from) => {
      expect(ownerBillingEmailFor({ ...base, from, to: 'payment_failed' })).toEqual({
        email: { template: 'payment-failed', suspendsAt: SUSPENDS_AT },
        reserveReminder: false,
      });
    },
  );

  it.each(TO_SUSPENDED)('BIL-011: da %s a suspended parte shop-suspended', (from) => {
    expect(ownerBillingEmailFor({ ...base, from, to: 'suspended' })).toEqual({
      email: { template: 'shop-suspended' },
      reserveReminder: false,
    });
  });

  it.each(TO_ACTIVE)('BIL-014: da %s ad active parte payment-restored', (from) => {
    expect(ownerBillingEmailFor({ ...base, from, to: 'active' })).toEqual({
      email: { template: 'payment-restored' },
      reserveReminder: false,
    });
  });

  it('BIL-010 BIL-011 BIL-014: la tabella copre le 36 coppie di stati, 10 con un’email e 26 senza', () => {
    expect(PAIRS).toHaveLength(36);
    expect(WITH_EMAIL).toHaveLength(10);
    expect(WITHOUT_EMAIL).toHaveLength(26);
  });

  // Fra le 26: le coppie da closed (scelta A), payment_processing → active e trial → active (scelta C e il primo
  // pagamento), payment_failed → payment_failed con il secondo avviso non ancora dovuto.
  it.each(WITHOUT_EMAIL)(
    'BIL-010 BIL-011 BIL-014: da %s a %s nessuna email ai titolari e nessuna prenotazione',
    (from, to) => {
      expect(ownerBillingEmailFor({ ...base, from, to })).toEqual(NONE);
    },
  );

  it.each([
    ['mancano esattamente 2 giorni', ago(5 * DAY)],
    ['mancano 2 giorni meno un’ora', ago(5 * DAY + HOUR)],
    ['manca un’ora', ago(7 * DAY - HOUR)],
  ] as const)(
    'BIL-010: restando in payment_failed quando %s parte il secondo avviso con la data di sospensione, e la sincronizzazione lo prenota',
    (_label, graceStartedAt) => {
      expect(ownerBillingEmailFor({ ...base, from: 'payment_failed', to: 'payment_failed', graceStartedAt })).toEqual({
        email: { template: 'payment-failed-reminder', suspendsAt: new Date(graceStartedAt.getTime() + 7 * DAY) },
        reserveReminder: true,
      });
    },
  );

  it.each([
    ['mancano 2 giorni e un’ora', { graceStartedAt: ago(5 * DAY - HOUR) }],
    ['il secondo avviso è già prenotato', { graceStartedAt: ago(6 * DAY), reminderSentAt: ago(HOUR) }],
    ['la tolleranza non è partita', { graceStartedAt: null }],
  ] as const)('BIL-010: restando in payment_failed quando %s nessuna email e nessuna prenotazione', (_label, times) => {
    expect(ownerBillingEmailFor({ ...base, ...times, from: 'payment_failed', to: 'payment_failed' })).toEqual(NONE);
  });

  it('BIL-010: rientrando in payment_failed da suspended con un giorno alla sospensione parte solo payment-failed, che dice già la data, e il secondo avviso non si prenota (scelta B della quinta revisione)', () => {
    expect(
      ownerBillingEmailFor({ ...base, from: 'suspended', to: 'payment_failed', graceStartedAt: ago(6 * DAY) }),
    ).toEqual({
      email: { template: 'payment-failed', suspendsAt: new Date(NOW.getTime() + DAY) },
      reserveReminder: false,
    });
  });

  it('BIL-010: rientrando in payment_failed da suspended con il secondo avviso già prenotato nella stessa tolleranza parte payment-failed, senza prenotare di nuovo', () => {
    expect(
      ownerBillingEmailFor({
        ...base,
        from: 'suspended',
        to: 'payment_failed',
        graceStartedAt: ago(6 * DAY),
        reminderSentAt: ago(HOUR),
      }),
    ).toEqual({
      email: { template: 'payment-failed', suspendsAt: new Date(NOW.getTime() + DAY) },
      reserveReminder: false,
    });
  });

  it('BIL-010: con graceDays 2 l’entrata in payment_failed manda solo payment-failed e la sincronizzazione dopo il secondo avviso, con la stessa data (scelta B della quinta revisione)', () => {
    const graceStartedAt = ago(HOUR);
    const suspendsAt = new Date('2026-12-13T09:00:00.000Z');
    const times = { graceStartedAt, graceDays: 2, reminderSentAt: null };
    expect(ownerBillingEmailFor({ ...times, from: 'active', to: 'payment_failed', now: graceStartedAt })).toEqual({
      email: { template: 'payment-failed', suspendsAt },
      reserveReminder: false,
    });
    expect(ownerBillingEmailFor({ ...times, from: 'payment_failed', to: 'payment_failed', now: NOW })).toEqual({
      email: { template: 'payment-failed-reminder', suspendsAt },
      reserveReminder: true,
    });
  });

  it('BIL-010: entrando in payment_failed senza inizio della tolleranza la data di sospensione parte da now', () => {
    expect(ownerBillingEmailFor({ ...base, from: 'active', to: 'payment_failed', graceStartedAt: null })).toEqual({
      email: { template: 'payment-failed', suspendsAt: new Date(NOW.getTime() + 7 * DAY) },
      reserveReminder: false,
    });
  });

  it('BIL-011: da payment_failed a suspended, a tolleranza scaduta e con il secondo avviso mai partito, parte solo shop-suspended', () => {
    expect(
      ownerBillingEmailFor({ ...base, from: 'payment_failed', to: 'suspended', graceStartedAt: ago(7 * DAY + HOUR) }),
    ).toEqual({ email: { template: 'shop-suspended' }, reserveReminder: false });
  });

  it('BIL-010: un negozio closed a meno di 2 giorni dalla sospensione non riceve il secondo avviso (scelta A della quinta revisione)', () => {
    expect(
      ownerBillingEmailFor({ ...base, from: 'closed', to: 'closed', graceStartedAt: ago(5 * DAY + HOUR) }),
    ).toEqual(NONE);
  });
});

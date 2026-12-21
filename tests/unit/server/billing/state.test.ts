import { describe, expect, it } from 'vitest';
import { computeBillingState, type BillingStateInput, type ShopBillingStatus } from '@/server/billing/state';

// La funzione pura computeBillingState (05 §`computeBillingState`, BIL-008; nota «Codice» del piano di BIL-T05). Le
// righe della tabella si valutano in ordine e vince la prima che corrisponde; `now` e `graceDays` arrivano dagli
// ingressi (00 §5: il tempo valutato in JavaScript usa l'orologio iniettato). `currentStatus` è lo stato salvato del
// negozio e serve agli effetti di transizione: entrando in payment_failed si imposta grace_started_at (anche quando la
// riga 5 lo trova nullo); tornando ad active si azzerano grace_started_at, suspended_at e failure_reminder_sent_at;
// entrando in suspended si imposta suspended_at; entrando in closed si imposta closed_at. Le date della transizione sono
// il `now` ricevuto; una chiave assente vuol dire «invariata».

const NOW = new Date('2026-12-08T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const GRACE_DAYS = 7;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

/** Un ingresso di base: abbonamento attivo, nessun pagamento registrato, negozio active. */
function input(overrides: Partial<BillingStateInput> = {}): BillingStateInput {
  return {
    sub: { status: 'active', endedAt: null },
    lastPaidAt: null,
    lastFailedAt: null,
    processing: false,
    graceStartedAt: null,
    suspendedAt: null,
    reopenedAt: null,
    currentStatus: 'active',
    now: NOW,
    graceDays: GRACE_DAYS,
    ...overrides,
  };
}

const sub = (status: string, endedAt: Date | null = null) => ({ status, endedAt });

describe('computeBillingState: una riga per caso (BIL-008)', () => {
  const cases: readonly {
    name: string;
    row: string;
    state: ShopBillingStatus;
    given: Partial<BillingStateInput>;
  }[] = [
    { name: 'nessun abbonamento', row: '1', state: 'trial', given: { sub: null, currentStatus: 'trial' } },
    {
      name: 'abbonamento incomplete_expired',
      row: '1',
      state: 'trial',
      given: { sub: sub('incomplete_expired'), currentStatus: 'trial' },
    },
    {
      name: 'canceled senza riapertura',
      row: '2',
      state: 'closed',
      given: { sub: sub('canceled', ago(DAY)), currentStatus: 'active' },
    },
    {
      name: 'canceled con ended_at più recente della riapertura',
      row: '2',
      state: 'closed',
      given: { sub: sub('canceled', ago(DAY)), reopenedAt: ago(2 * DAY), currentStatus: 'trial' },
    },
    {
      name: 'canceled con ended_at più vecchio della riapertura',
      row: '2b',
      state: 'trial',
      given: { sub: sub('canceled', ago(2 * DAY)), reopenedAt: ago(DAY), currentStatus: 'trial' },
    },
    {
      name: 'canceled con ended_at uguale alla riapertura (non più recente)',
      row: '2b',
      state: 'trial',
      given: { sub: sub('canceled', ago(DAY)), reopenedAt: ago(DAY), currentStatus: 'trial' },
    },
    { name: 'unpaid', row: '3', state: 'suspended', given: { sub: sub('unpaid') } },
    { name: 'paused', row: '3', state: 'suspended', given: { sub: sub('paused') } },
    {
      name: 'fallimento pendente con la tolleranza scaduta',
      row: '4',
      state: 'suspended',
      given: { lastFailedAt: ago(9 * DAY), graceStartedAt: ago(8 * DAY), currentStatus: 'payment_failed' },
    },
    {
      name: 'past_due con la tolleranza scaduta',
      row: '4',
      state: 'suspended',
      given: { sub: sub('past_due'), graceStartedAt: ago(8 * DAY), currentStatus: 'payment_failed' },
    },
    {
      name: 'fallimento pendente con la tolleranza in corso',
      row: '5',
      state: 'payment_failed',
      given: { lastFailedAt: ago(DAY), graceStartedAt: ago(DAY), currentStatus: 'payment_failed' },
    },
    {
      name: 'fallimento più recente dell’ultimo pagamento',
      row: '5',
      state: 'payment_failed',
      given: { lastPaidAt: ago(3 * DAY), lastFailedAt: ago(DAY), graceStartedAt: ago(DAY) },
    },
    {
      name: 'past_due con la tolleranza in corso',
      row: '5',
      state: 'payment_failed',
      given: { sub: sub('past_due'), graceStartedAt: ago(DAY), currentStatus: 'payment_failed' },
    },
    {
      name: 'pagamento in elaborazione',
      row: '6',
      state: 'payment_processing',
      given: { processing: true, currentStatus: 'trial' },
    },
    { name: 'active', row: '7', state: 'active', given: {} },
    { name: 'trialing', row: '7', state: 'active', given: { sub: sub('trialing') } },
    {
      name: 'pagamento più recente del fallimento (BIL-014)',
      row: '7',
      state: 'active',
      given: { lastPaidAt: ago(DAY), lastFailedAt: ago(3 * DAY), currentStatus: 'payment_failed' },
    },
    { name: 'incomplete', row: '8', state: 'trial', given: { sub: sub('incomplete'), currentStatus: 'trial' } },
  ];

  for (const testCase of cases) {
    it(`BIL-008: riga ${testCase.row}, ${testCase.name} → ${testCase.state}`, () => {
      const result = computeBillingState(input(testCase.given));
      expect(result.row).toBe(testCase.row);
      expect(result.state).toBe(testCase.state);
    });
  }

  it('BIL-008: le righe vincono in ordine: unpaid con un fallimento pendente è la riga 3, un fallimento pendente con il pagamento in elaborazione è la riga 5', () => {
    expect(computeBillingState(input({ sub: sub('unpaid'), lastFailedAt: ago(DAY) })).row).toBe('3');
    expect(computeBillingState(input({ lastFailedAt: ago(DAY), graceStartedAt: ago(DAY), processing: true })).row).toBe(
      '5',
    );
  });

  it('BIL-008: uno stato di abbonamento sconosciuto è un errore, non un caso della tabella', () => {
    expect(() => computeBillingState(input({ sub: sub('stato_nuovo') }))).toThrow();
  });
});

describe('computeBillingState: i bordi della tolleranza (BIL-008)', () => {
  it('BIL-008: con grace_started_at + graceDays uguale a now la tolleranza è scaduta (riga 4, ≤)', () => {
    const result = computeBillingState(
      input({ lastFailedAt: ago(8 * DAY), graceStartedAt: ago(GRACE_DAYS * DAY), currentStatus: 'payment_failed' }),
    );
    expect(result).toMatchObject({ row: '4', state: 'suspended' });
  });

  it('BIL-008: un millisecondo prima della scadenza la tolleranza è ancora in corso (riga 5)', () => {
    const result = computeBillingState(
      input({
        lastFailedAt: ago(8 * DAY),
        graceStartedAt: ago(GRACE_DAYS * DAY - 1),
        currentStatus: 'payment_failed',
      }),
    );
    expect(result).toMatchObject({ row: '5', state: 'payment_failed' });
  });

  it('BIL-008: graceDays arriva dall’ingresso (platform_config): con 3 giorni la stessa tolleranza è scaduta', () => {
    const result = computeBillingState(
      input({
        lastFailedAt: ago(5 * DAY),
        graceStartedAt: ago(4 * DAY),
        graceDays: 3,
        currentStatus: 'payment_failed',
      }),
    );
    expect(result.state).toBe('suspended');
  });

  it('BIL-008: un fallimento senza grace_started_at fa partire la tolleranza ora (riga 5), anche se il fallimento è vecchio', () => {
    const result = computeBillingState(input({ lastFailedAt: ago(30 * DAY), currentStatus: 'active' }));
    expect(result).toMatchObject({ row: '5', state: 'payment_failed', transition: { graceStartedAt: NOW } });
  });
});

describe('computeBillingState: gli effetti di transizione (BIL-008, BIL-014)', () => {
  it('BIL-008: entrando in payment_failed imposta grace_started_at a now', () => {
    const result = computeBillingState(input({ lastFailedAt: ago(DAY), currentStatus: 'active' }));
    expect(result.state).toBe('payment_failed');
    expect(result.transition).toEqual({ graceStartedAt: NOW });
  });

  it('BIL-008: restando in payment_failed con la tolleranza già partita non cambia nulla', () => {
    const result = computeBillingState(
      input({ lastFailedAt: ago(2 * DAY), graceStartedAt: ago(2 * DAY), currentStatus: 'payment_failed' }),
    );
    expect(result.state).toBe('payment_failed');
    expect(result.transition).toEqual({});
  });

  it('BIL-008: entrando in suspended imposta suspended_at a now', () => {
    const result = computeBillingState(
      input({ lastFailedAt: ago(9 * DAY), graceStartedAt: ago(8 * DAY), currentStatus: 'payment_failed' }),
    );
    expect(result.state).toBe('suspended');
    expect(result.transition).toEqual({ suspendedAt: NOW });
  });

  it('BIL-008: restando in suspended non cambia suspended_at', () => {
    const result = computeBillingState(
      input({ sub: sub('unpaid'), suspendedAt: ago(DAY), currentStatus: 'suspended' }),
    );
    expect(result.transition).toEqual({});
  });

  it('BIL-008: entrando in closed imposta closed_at a now', () => {
    const result = computeBillingState(input({ sub: sub('canceled', ago(DAY)), currentStatus: 'active' }));
    expect(result.state).toBe('closed');
    expect(result.transition).toEqual({ closedAt: NOW });
  });

  it('BIL-014: tornando ad active da payment_failed azzera tolleranza, sospensione e avviso', () => {
    const result = computeBillingState(
      input({
        lastPaidAt: ago(1000),
        lastFailedAt: ago(DAY),
        graceStartedAt: ago(DAY),
        currentStatus: 'payment_failed',
      }),
    );
    expect(result.state).toBe('active');
    expect(result.transition).toEqual({ graceStartedAt: null, suspendedAt: null, failureReminderSentAt: null });
  });

  it('BIL-014: tornando ad active da suspended (pagamento dopo la sospensione) azzera tolleranza, sospensione e avviso', () => {
    const result = computeBillingState(
      input({
        lastPaidAt: ago(1000),
        lastFailedAt: ago(10 * DAY),
        graceStartedAt: ago(10 * DAY),
        suspendedAt: ago(3 * DAY),
        currentStatus: 'suspended',
      }),
    );
    expect(result.state).toBe('active');
    expect(result.transition).toEqual({ graceStartedAt: null, suspendedAt: null, failureReminderSentAt: null });
  });

  // Correzione 3 della revisione di BIL-T05 (05 §`computeBillingState`, effetti di transizione): anche passando da
  // payment_failed o suspended a trial o payment_processing il fallimento non è più in sospeso, e si azzerano
  // grace_started_at, suspended_at e failure_reminder_sent_at; un fallimento successivo riparte con la tolleranza intera.
  it('BIL-014: da payment_failed a payment_processing (fattura fallita pagata, la nuova in elaborazione) azzera tolleranza, sospensione e avviso', () => {
    const result = computeBillingState(
      input({
        lastPaidAt: ago(DAY),
        lastFailedAt: ago(8 * DAY),
        processing: true,
        graceStartedAt: ago(8 * DAY),
        currentStatus: 'payment_failed',
      }),
    );
    expect(result).toMatchObject({ row: '6', state: 'payment_processing' });
    expect(result.transition).toEqual({ graceStartedAt: null, suspendedAt: null, failureReminderSentAt: null });
  });

  it('BIL-014: da suspended a trial azzera tolleranza, sospensione e avviso', () => {
    const result = computeBillingState(
      input({
        sub: null,
        lastFailedAt: ago(20 * DAY),
        graceStartedAt: ago(20 * DAY),
        suspendedAt: ago(13 * DAY),
        currentStatus: 'suspended',
      }),
    );
    expect(result).toMatchObject({ row: '1', state: 'trial' });
    expect(result.transition).toEqual({ graceStartedAt: null, suspendedAt: null, failureReminderSentAt: null });
  });

  it('BIL-014: dopo payment_processing un nuovo fallimento riparte con la tolleranza intera, senza sospendere', () => {
    // Lo stato salvato dopo il passaggio del test precedente: tolleranza azzerata, negozio payment_processing.
    const result = computeBillingState(
      input({
        lastPaidAt: ago(9 * DAY),
        lastFailedAt: ago(1000),
        graceStartedAt: null,
        currentStatus: 'payment_processing',
      }),
    );
    expect(result).toMatchObject({ row: '5', state: 'payment_failed' });
    expect(result.transition).toEqual({ graceStartedAt: NOW });
  });

  it('BIL-008: restando active non cambia nulla', () => {
    expect(computeBillingState(input()).transition).toEqual({});
  });

  it('BIL-008: trial e payment_processing non hanno effetti di transizione', () => {
    expect(computeBillingState(input({ sub: null, currentStatus: 'active' })).transition).toEqual({});
    expect(computeBillingState(input({ processing: true, currentStatus: 'trial' })).transition).toEqual({});
  });
});

describe('computeBillingState: la riapertura e l’annullamento a fine periodo (BIL-008)', () => {
  it('BIL-008: riga 2 contro 2b: ended_at più vecchio di reopened_at dà trial, più recente dà closed, reopened_at nullo dà sempre closed', () => {
    const ended = ago(5 * DAY);
    expect(computeBillingState(input({ sub: sub('canceled', ended), reopenedAt: ago(2 * DAY) })).state).toBe('trial');
    expect(computeBillingState(input({ sub: sub('canceled', ended), reopenedAt: ago(9 * DAY) })).state).toBe('closed');
    expect(computeBillingState(input({ sub: sub('canceled', ended), reopenedAt: null })).state).toBe('closed');
  });

  it('BIL-008: un annullamento a fine periodo (ended_at = fine del periodo, dopo la richiesta) seguito da un cambio di stato qualsiasi non dà trial: conta solo reopened_at, mai status_changed_at', () => {
    // La richiesta di annullamento (canceled_at) è di 20 giorni fa, la fine del periodo (ended_at) di 2 giorni fa; il
    // negozio ha cambiato stato più volte nel frattempo, ma non è mai stato riaperto (reopened_at nullo).
    const result = computeBillingState(input({ sub: sub('canceled', ago(2 * DAY)), currentStatus: 'payment_failed' }));
    expect(result).toMatchObject({ row: '2', state: 'closed' });
  });

  it('BIL-008: un abbonamento active con annullamento programmato resta active (lo stato non dipende da cancel_at_period_end)', () => {
    expect(computeBillingState(input({ sub: sub('active', null) })).state).toBe('active');
  });
});

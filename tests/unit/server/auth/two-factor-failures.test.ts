import { describe, expect, it } from 'vitest';
import { twoFactorRefusal } from '@/server/auth/two-factor-failures';

// Il rifiuto del contatore per utente del secondo fattore (03 ACC-004 e §Plugin `sessionPolicy`, «Contatore per utente
// del secondo fattore»; ACC-T04, nota (6) del piano e nota (a) della fase test). Quando la riserva atomica non
// restituisce la riga, l'hook prima di verify-totp e verify-backup-code rilegge count, window_start e last_failure_at e
// risponde 429 con l'esito di twoFactorRefusal(row, now): TWO_FACTOR_LOCKED con count ≥ 30, con Retry-After uguale ai
// secondi che mancano a window_start + 24 ore; altrimenti TWO_FACTOR_SLOW_DOWN, con i secondi che mancano a
// last_failure_at + min(2^(count−5), 60) secondi. I secondi si arrotondano per eccesso, con minimo 1; se nel frattempo
// la riga è sparita (null), TWO_FACTOR_SLOW_DOWN con 1. È una funzione pura, con `now` passato dal test (00 §5: nessun
// confronto in SQL qui, quindi l'orologio iniettato è ammesso), lontano dall'ora vera così un calcolo con l'ora vera
// non passa. I valori sono quelli iniziali di platform.twoFactorFailures: 5 tentativi, 60 secondi, 30 tentativi e 24
// ore.

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const NOW = new Date('2026-07-01T10:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);

/** La riga di two_factor_failures riletta dall'hook dopo una riserva non riuscita. */
interface FailureRow {
  count: number;
  windowStart: Date;
  lastFailureAt: Date;
}

interface Refusal {
  code: 'TWO_FACTOR_LOCKED' | 'TWO_FACTOR_SLOW_DOWN';
  retryAfterSeconds: number;
}

/** Una riga con count, e window_start e last_failure_at a quei millisecondi prima di NOW. */
function row(count: number, windowStartAgoMs: number, lastFailureAgoMs: number): FailureRow {
  return { count, windowStart: ago(windowStartAgoMs), lastFailureAt: ago(lastFailureAgoMs) };
}

const locked = (retryAfterSeconds: number): Refusal => ({ code: 'TWO_FACTOR_LOCKED', retryAfterSeconds });
const slowDown = (retryAfterSeconds: number): Refusal => ({ code: 'TWO_FACTOR_SLOW_DOWN', retryAfterSeconds });

interface RefusalCase {
  label: string;
  row: FailureRow | null;
  expected: Refusal;
}

const CASES: RefusalCase[] = [
  // --- Blocco: 30 tentativi contati nella finestra, fino alla fine della finestra di 24 ore ---
  {
    label: 'count 30, finestra aperta da 1 ora: TWO_FACTOR_LOCKED per le 23 ore che mancano alla fine della finestra',
    row: row(30, HOUR, 10 * SECOND),
    expected: locked(23 * 3600),
  },
  {
    label: 'count 30, finestra aperta da 1 ora e mezzo secondo: 22:59:59,5 arrotondati per eccesso a 23 ore',
    row: row(30, HOUR + 500, 10 * SECOND),
    expected: locked(23 * 3600),
  },
  {
    label: 'count 30 con l’ultimo tentativo di adesso: il blocco conta dall’inizio della finestra, non dall’attesa',
    row: row(30, 2 * HOUR, 0),
    expected: locked(22 * 3600),
  },
  {
    label: 'count 31, oltre la soglia: TWO_FACTOR_LOCKED fino alla fine della finestra (12 ore)',
    row: row(31, 12 * HOUR, MINUTE),
    expected: locked(12 * 3600),
  },
  {
    label: 'count 30, mancano 200 millisecondi alla fine della finestra: 1 secondo',
    row: row(30, 24 * HOUR - 200, MINUTE),
    expected: locked(1),
  },
  {
    label: 'count 30, la finestra finisce esattamente adesso: minimo 1 secondo',
    row: row(30, 24 * HOUR, MINUTE),
    expected: locked(1),
  },
  {
    label: 'count 30, finestra finita da 1 ora (riletta prima che una riserva la rinnovi): minimo 1 secondo',
    row: row(30, 25 * HOUR, MINUTE),
    expected: locked(1),
  },
  // --- Attesa: dopo 5 tentativi contati, min(2^(count−5), 60) secondi dall'ultimo tentativo contato ---
  {
    label: 'count 5, ultimo tentativo adesso: attesa di 2^0 = 1 secondo',
    row: row(5, MINUTE, 0),
    expected: slowDown(1),
  },
  {
    label: 'count 5, ultimo tentativo 300 millisecondi fa: mancano 0,7 secondi, arrotondati per eccesso a 1',
    row: row(5, MINUTE, 300),
    expected: slowDown(1),
  },
  {
    label: 'count 6, ultimo tentativo adesso: 2 secondi',
    row: row(6, MINUTE, 0),
    expected: slowDown(2),
  },
  {
    label: 'count 7, ultimo tentativo 1,5 secondi fa: dei 4 secondi ne mancano 2,5, arrotondati per eccesso a 3',
    row: row(7, MINUTE, 1500),
    expected: slowDown(3),
  },
  {
    label: 'count 8, ultimo tentativo 2,25 secondi fa: degli 8 secondi ne mancano 5,75, arrotondati per eccesso a 6',
    row: row(8, MINUTE, 2250),
    expected: slowDown(6),
  },
  {
    label: 'count 10, ultimo tentativo 1 millisecondo fa: dei 32 secondi ne mancano 31,999, arrotondati a 32',
    row: row(10, 10 * MINUTE, 1),
    expected: slowDown(32),
  },
  {
    label: 'count 10, ultimo tentativo 1 secondo fa: 31 secondi',
    row: row(10, 10 * MINUTE, SECOND),
    expected: slowDown(31),
  },
  {
    label: 'count 11, ultimo tentativo adesso: 2^6 = 64 secondi, ridotti al massimo di 60',
    row: row(11, 10 * MINUTE, 0),
    expected: slowDown(60),
  },
  {
    label: 'count 29, ultimo tentativo 10 secondi fa: al massimo 60 secondi, ne mancano 50',
    row: row(29, HOUR, 10 * SECOND),
    expected: slowDown(50),
  },
  {
    label: 'count 11, ultimo tentativo 59,5 secondi fa: manca mezzo secondo, arrotondato per eccesso a 1',
    row: row(11, 10 * MINUTE, 59_500),
    expected: slowDown(1),
  },
  {
    label: 'count 9, attesa di 16 secondi che finisce esattamente adesso: minimo 1 secondo',
    row: row(9, 10 * MINUTE, 16 * SECOND),
    expected: slowDown(1),
  },
  {
    label: 'count 12, attesa già trascorsa (ultimo tentativo 2 minuti fa, riletto dopo una corsa): minimo 1 secondo',
    row: row(12, 10 * MINUTE, 2 * MINUTE),
    expected: slowDown(1),
  },
  {
    label: 'count 4, sotto la soglia (solo dopo una corsa fra richieste): 2^(−1) = 0,5 secondi, arrotondati a 1',
    row: row(4, MINUTE, 0),
    expected: slowDown(1),
  },
  // --- Riga sparita fra la riserva e la rilettura ---
  {
    label: 'riga sparita (null): TWO_FACTOR_SLOW_DOWN con 1 secondo',
    row: null,
    expected: slowDown(1),
  },
];

describe('twoFactorRefusal', () => {
  it.each(CASES)('ACC-004: $label', ({ row: value, expected }) => {
    expect(twoFactorRefusal(value, NOW)).toEqual(expected);
  });

  it('ACC-004: la funzione è pura: lo stesso caso con lo stesso now dà lo stesso esito e non cambia la riga', () => {
    const value = row(30, HOUR, 10 * SECOND);
    const copy = structuredClone(value);
    expect(twoFactorRefusal(value, NOW)).toEqual(twoFactorRefusal(value, NOW));
    expect(value).toEqual(copy);
  });
});

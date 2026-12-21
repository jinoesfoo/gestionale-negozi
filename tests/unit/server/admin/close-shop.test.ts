import { describe, expect, it } from 'vitest';
import { checkCloseReason, keepUntilOf } from '@/server/admin/close-shop';

// Il motivo della chiusura di un negozio dal pannello (07 ADM-012; ADM-T03, note (3) del piano e (b) della fase test,
// 17/12/2026), funzione pura di src/server/admin/close-shop.ts: checkCloseReason(valore) riceve il campo `reason` del
// modulo come arriva dal FormData (unknown) e restituisce { ok: true, reason } con il testo senza spazi ai lati
// (String.prototype.trim: anche a capo e tabulazioni), se dopo il trim ha da 10 a 500 caratteri, altrimenti
// { ok: false }. Gli a capo in mezzo restano (il campo è un'area di testo). admin_close_shop ricontrolla i 10 caratteri
// con btrim: un motivo accettato qui lo è anche lì. Il motivo va solo nel registro (shop_closed_by_admin), mai
// nell'email ai titolari (scelta dell'utente, 17/12/2026). In fase test il modulo non esiste: il file fallisce al
// caricamento.

describe('checkCloseReason', () => {
  it('ADM-012: un motivo di almeno 10 caratteri è accettato, senza gli spazi ai lati', () => {
    expect(checkCloseReason('  Chiusura richiesta dal titolare  ')).toEqual({
      ok: true,
      reason: 'Chiusura richiesta dal titolare',
    });
  });

  it('ADM-012: gli a capo in mezzo restano, quelli ai lati e le tabulazioni si tolgono', () => {
    expect(checkCloseReason('\n\tRichiesta del titolare\nvia email\n ')).toEqual({
      ok: true,
      reason: 'Richiesta del titolare\nvia email',
    });
  });

  it.each([
    ['9 caratteri', 'a'.repeat(9), false],
    ['9 caratteri con spazi ai lati', `   ${'a'.repeat(9)}   `, false],
    ['10 caratteri', 'a'.repeat(10), true],
    ['10 caratteri con spazi ai lati', `  ${'b'.repeat(10)}\n`, true],
    ['500 caratteri', 'c'.repeat(500), true],
    ['500 caratteri con spazi ai lati', ` ${'d'.repeat(500)} `, true],
    ['501 caratteri', 'e'.repeat(501), false],
    ['solo spazi', ' '.repeat(20), false],
    ['vuoto', '', false],
  ])('ADM-012: un motivo di %s è accettato: %s', (_label, raw, accepted) => {
    const result = checkCloseReason(raw);
    expect(result).toEqual(accepted ? { ok: true, reason: raw.trim() } : { ok: false });
  });

  it.each([
    ['mancante', undefined],
    ['null', null],
    ['un numero', 1234567890123],
    ['un elenco di testi', ['Chiusura richiesta dal titolare']],
    ['un file', new Blob(['Chiusura richiesta dal titolare'])],
  ])('ADM-012: un motivo che non è un testo (%s) è rifiutato', (_label, raw) => {
    expect(checkCloseReason(raw)).toEqual({ ok: false });
  });
});

// Il giorno «i dati restano fino al» dell'email shop-closed (07 ADM-012; ADM-T03, nota (d) della fase test e correzione
// della revisione, punto 2): keepUntilOf(closedAt, retentionDays) di src/server/admin/close-shop.ts restituisce il giorno
// di Roma di closed_at più retentionDays giorni di calendario (AAAA-MM-GG), come conta la cancellazione (shops_to_purge,
// giorno di Roma di closed_at + conservazione + 1, alle 3:00). Non retentionDays × 24 ore: con il passaggio all'ora
// legale in mezzo, un negozio chiuso alle 23:30 cadrebbe sul giorno dopo, cioè sul giorno in cui i dati si cancellano.
describe('keepUntilOf', () => {
  it.each([
    [
      'chiuso alle 23:30 di Roma del 27/02/2027, con il passaggio all’ora legale del 28/03 in mezzo',
      '2027-02-27T22:30:00Z',
      30,
      '2027-03-29',
    ],
    ['chiuso alle 10:00 di Roma del 18/12/2026', '2026-12-18T09:00:00Z', 30, '2027-01-17'],
    ['chiuso alle 00:30 di Roma del 02/03/2027 (ancora il 01/03 in UTC)', '2027-03-01T23:30:00Z', 30, '2027-04-01'],
    [
      'chiuso alle 23:30 di Roma del 30/10/2027, con il ritorno all’ora solare del 31/10 in mezzo',
      '2027-10-30T21:30:00Z',
      1,
      '2027-10-31',
    ],
  ])('ADM-012: %s (%s) più %i giorni di calendario dà %s', (_label, closedAt, days, expected) => {
    expect(keepUntilOf(new Date(closedAt), days)).toBe(expected);
  });
});

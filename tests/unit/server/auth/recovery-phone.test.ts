import { describe, expect, it } from 'vitest';
import { platform } from '@/config/platform';
import { maskPhone, normalizeRecoveryPhone } from '@/server/auth/recovery-phone';

// Il numero di telefono di recupero (03 ACC-006, r. 34 e r. 35; §Endpoint dell'account, r. 122; nota (7) del piano di
// ACC-T04b): le funzioni pure di src/server/auth/recovery-phone.ts, uniche per la route, la pagina /sicurezza, la riga
// di registro recovery_phone_changed e l'email recovery-phone-changed.
// - normalizeRecoveryPhone(valore): da una stringa si tolgono tutti gli spazi (\s: spazi, tabulazioni, a capo, spazi
//   non separabili), e quello che resta deve essere un numero E.164, ^\+[1-9][0-9]{7,14}$ → { valid: true, phone };
//   null è la rimozione del numero → { valid: true, phone: null }; ogni altro valore (campo assente, numero, stringa
//   vuota o di soli spazi, oggetto) → { valid: false }, che POST /api/account/recovery-phone risponde con 400
//   INVALID_PHONE (3331234567, senza prefisso internazionale, è l'esempio del piano, nota (12)).
// - maskPhone(numero): il numero mascherato, l'unico che esce dal server: `+` seguito da sette `•` (U+2022) e dalle
//   ultime 4 cifre, sempre della stessa lunghezza, così non rivela quante cifre ha il numero.
// - platform.recoveryPhone.minIntervalSeconds: al più un cambio del numero al minuto per utente (la riserva e il 429
//   RECOVERY_PHONE_TOO_SOON li provano i test d'integrazione).

/** Le sette `•` (U+2022) del numero mascherato. */
const DOTS = '•'.repeat(7);

describe('normalizeRecoveryPhone', () => {
  it.each([
    ['un cellulare italiano', '+393331234567', '+393331234567'],
    ['un numero degli Stati Uniti', '+12025550123', '+12025550123'],
    ['un fisso tedesco', '+4930123456', '+4930123456'],
    ['il più corto ammesso (8 cifre dopo il +)', '+12345678', '+12345678'],
    ['il più lungo ammesso (15 cifre dopo il +)', '+123456789012345', '+123456789012345'],
    ['un numero scritto a gruppi, con gli spazi', '+39 333 123 4567', '+393331234567'],
    ['un numero con spazi all’inizio e alla fine', '  +39 3331234567 ', '+393331234567'],
    ['un numero con tabulazioni e a capo', '\t+39\t333\n123\r\n4567\n', '+393331234567'],
    ['un numero con spazi non separabili (U+00A0), come da una pagina web', '+39 333 1234567', '+393331234567'],
    [
      'un numero di 15 cifre scritto a gruppi, più lungo di 16 caratteri solo per gli spazi',
      '+39 333 123 4567 890',
      '+393331234567890',
    ],
  ])('ACC-006: %s è un numero E.164 valido, che si salva senza spazi', (_label, input, phone) => {
    expect(normalizeRecoveryPhone(input)).toEqual({ valid: true, phone });
  });

  it('ACC-006: null è la rimozione del numero: valido, con phone null', () => {
    expect(normalizeRecoveryPhone(null)).toEqual({ valid: true, phone: null });
  });

  it.each([
    ['senza il prefisso internazionale', '3331234567'],
    ['con il prefisso 00 al posto del +', '00393331234567'],
    ['con 0 come prima cifra dopo il +', '+0393331234567'],
    ['troppo corta (7 cifre dopo il +)', '+1234567'],
    ['troppo lunga (16 cifre dopo il +)', '+1234567890123456'],
    ['troppo lunga anche dopo aver tolto gli spazi', '+39 333 123 4567 8901'],
    ['con una lettera', '+39333123456a'],
    ['con i trattini (si tolgono solo gli spazi)', '+39-333-1234567'],
    ['con le parentesi', '+39 (333) 1234567'],
    ['con due +', '++393331234567'],
    ['con il + in mezzo', '39+3331234567'],
    ['fatta del solo +', '+'],
    ['vuota', ''],
    ['di soli spazi (non è la rimozione: quella è null)', '   \t '],
  ])('ACC-006: una stringa %s non è valida', (_label, input) => {
    expect(normalizeRecoveryPhone(input)).toEqual({ valid: false });
  });

  it.each([
    ['il campo assente (undefined)', undefined],
    ['un numero', 393331234567],
    ['un booleano', true],
    ['un oggetto vuoto', {}],
    ['un oggetto con il numero', { phone: '+393331234567' }],
    ['un elenco con il numero', ['+393331234567']],
  ])('ACC-006: %s non è un valore valido', (_label, input) => {
    expect(normalizeRecoveryPhone(input)).toEqual({ valid: false });
  });
});

describe('maskPhone', () => {
  it.each([
    ['+393331234567', `+${DOTS}4567`],
    ['+12345678', `+${DOTS}5678`],
    ['+4930123456', `+${DOTS}3456`],
    ['+12025550123', `+${DOTS}0123`],
    ['+123456789012345', `+${DOTS}2345`],
  ])('ACC-006: %s si maschera come %s: + seguito da sette • e dalle ultime 4 cifre', (phone, masked) => {
    expect(maskPhone(phone)).toBe(masked);
  });

  it('ACC-006: i numeri mascherati sono quelli degli esempi della specifica (+•••••••4567, +•••••••1234)', () => {
    expect(maskPhone('+393331234567')).toBe('+•••••••4567');
    expect(maskPhone('+393339871234')).toBe('+•••••••1234');
  });

  it('ACC-006: il numero mascherato ha sempre la stessa lunghezza e non rivela quante cifre ha il numero, né le cifre prima delle ultime 4', () => {
    const phones = ['+12345678', '+4930123456', '+393331234567', '+123456789012345'];
    for (const phone of phones) {
      const masked = maskPhone(phone);
      expect(masked, phone).toHaveLength(12);
      expect(masked.replaceAll('•', ''), phone).toBe(`+${phone.slice(-4)}`);
    }
  });
});

describe('platform.recoveryPhone', () => {
  it('ACC-006: il numero si cambia al più una volta al minuto: platform.recoveryPhone.minIntervalSeconds è 60', () => {
    expect(platform).toHaveProperty('recoveryPhone', { minIntervalSeconds: 60 });
  });
});

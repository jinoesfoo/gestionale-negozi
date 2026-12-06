import { describe, expect, it } from 'vitest';
import { checkCreateShopInput, testShopsAllowed } from '@/server/admin/create-shop';

// I dati del modulo «Nuovo negozio» del pannello (07 ADM-003; 02 NEG-001 e tabella shops; ADM-T01, nota (9) del
// piano), funzioni pure di src/server/admin/create-shop.ts:
// - testShopsAllowed(STRIPE_SECRET_KEY): vero solo con una chiave di prova `sk_test_…` o un segnaposto
//   (`placeholder…`), la stessa regola di testAllowIpOnlyWhileTesting (01 §Variabili d'ambiente); falso con una chiave
//   `sk_live_…`, vuota o assente: is_test è possibile solo finché l'app usa chiavi Stripe di prova;
// - checkCreateShopInput(campi, { testShopsAllowed }) con i campi del modulo come stringhe (name, subdomain, ownerEmail,
//   legalName, vatNumber, taxCode, sdiCode, pec, street, city, zip, province, isTest: 'on' se spuntato) restituisce
//   { ok: true, input } oppure { ok: false, errors } con un messaggio italiano per ogni campo sbagliato, tutti insieme.
//   Le regole sono quelle dei vincoli di shops (drizzle/0004_shops.sql): nome di 2-120 caratteri dopo il trim;
//   sottodominio in minuscolo, nel formato di NEG-001 e fuori da platform.reservedSubdomains; email del titolare in
//   minuscolo e nella forma di un indirizzo; i dati fiscali facoltativi (vuoti → null): partita IVA di 11 cifre, codice
//   fiscale in maiuscolo di 16 caratteri alfanumerici o 11 cifre, codice SDI in maiuscolo di 7 caratteri alfanumerici
//   (0000000 ammesso), PEC in minuscolo nella forma di un indirizzo; l'indirizzo null se i quattro campi sono vuoti,
//   altrimenti { street, city, zip, province, country: 'IT' }; «negozio di prova» spuntato senza testShopsAllowed è un
//   errore del campo isTest.
// In fase test il modulo non esiste: il file fallisce al caricamento.

const BASE = {
  name: '  Bottega Rossi  ',
  subdomain: ' Bottega-Rossi ',
  ownerEmail: ' Mario.Rossi@Prove.INVALID ',
};

const ALLOWED = { testShopsAllowed: true };
const NOT_ALLOWED = { testShopsAllowed: false };

/** I campi sbagliati, come chiavi di errors. */
function errorFields(raw: Record<string, unknown>, options = ALLOWED): string[] {
  const result = checkCreateShopInput(raw, options);
  expect(result.ok, JSON.stringify(raw)).toBe(false);
  if (result.ok) return [];
  for (const message of Object.values(result.errors)) expect(message).toMatch(/\S/);
  return Object.keys(result.errors).sort();
}

describe('testShopsAllowed', () => {
  it.each([
    ['sk_test_51abc', true],
    ['placeholder-stripe-secret', true],
    ['sk_live_51abc', false],
    ['', false],
    [undefined, false],
    ['rk_test_51abc', false],
  ])('ADM-003: con STRIPE_SECRET_KEY %s i negozi di prova sono ammessi: %s', (key, expected) => {
    expect(testShopsAllowed(key)).toBe(expected);
  });
});

describe('checkCreateShopInput', () => {
  it('ADM-003: con i soli dati obbligatori: nome senza spazi intorno, sottodominio ed email in minuscolo, dati fiscali e indirizzo nulli, negozio non di prova', () => {
    expect(checkCreateShopInput(BASE, ALLOWED)).toEqual({
      ok: true,
      input: {
        name: 'Bottega Rossi',
        subdomain: 'bottega-rossi',
        ownerEmail: 'mario.rossi@prove.invalid',
        legalName: null,
        vatNumber: null,
        taxCode: null,
        sdiCode: null,
        pec: null,
        address: null,
        isTest: false,
      },
    });
  });

  it('ADM-003: con tutti i dati fiscali e l’indirizzo: codice fiscale e codice SDI in maiuscolo, PEC in minuscolo, indirizzo con country IT', () => {
    const result = checkCreateShopInput(
      {
        ...BASE,
        legalName: ' Bottega Rossi S.r.l. ',
        vatNumber: ' 01234567890 ',
        taxCode: 'rssmra80a01h501u',
        sdiCode: 'abc1234',
        pec: 'Bottega.Rossi@PEC.example.it',
        street: 'Via Roma 1',
        city: 'Milano',
        zip: '20100',
        province: 'MI',
        isTest: 'on',
      },
      ALLOWED,
    );
    expect(result).toEqual({
      ok: true,
      input: {
        name: 'Bottega Rossi',
        subdomain: 'bottega-rossi',
        ownerEmail: 'mario.rossi@prove.invalid',
        legalName: 'Bottega Rossi S.r.l.',
        vatNumber: '01234567890',
        taxCode: 'RSSMRA80A01H501U',
        sdiCode: 'ABC1234',
        pec: 'bottega.rossi@pec.example.it',
        address: { street: 'Via Roma 1', city: 'Milano', zip: '20100', province: 'MI', country: 'IT' },
        isTest: true,
      },
    });
  });

  it('ADM-003: il codice fiscale di 11 cifre e il codice SDI 0000000 sono ammessi; campi fiscali di soli spazi valgono come assenti', () => {
    const result = checkCreateShopInput(
      { ...BASE, taxCode: '01234567890', sdiCode: '0000000', legalName: '   ', vatNumber: ' ', pec: '' },
      ALLOWED,
    );
    expect(result).toMatchObject({
      ok: true,
      input: { taxCode: '01234567890', sdiCode: '0000000', legalName: null, vatNumber: null, pec: null },
    });
  });

  it('ADM-003: un solo campo dell’indirizzo basta per l’oggetto, con gli altri vuoti', () => {
    expect(checkCreateShopInput({ ...BASE, city: 'Torino' }, ALLOWED)).toMatchObject({
      ok: true,
      input: { address: { street: '', city: 'Torino', zip: '', province: '', country: 'IT' } },
    });
  });

  it('ADM-003: «negozio di prova» spuntato con le chiavi Stripe vere è un errore del campo isTest; non spuntato va bene', () => {
    expect(errorFields({ ...BASE, isTest: 'on' }, NOT_ALLOWED)).toEqual(['isTest']);
    expect(checkCreateShopInput(BASE, NOT_ALLOWED)).toMatchObject({ ok: true, input: { isTest: false } });
  });

  it.each([
    ['nome di un carattere', { name: ' A ' }, ['name']],
    ['nome di 121 caratteri', { name: 'N'.repeat(121) }, ['name']],
    ['nome mancante', { name: undefined }, ['name']],
    ['sottodominio di 2 caratteri', { subdomain: 'ab' }, ['subdomain']],
    ['sottodominio di 41 caratteri', { subdomain: 'a'.repeat(41) }, ['subdomain']],
    ['sottodominio con il trattino iniziale', { subdomain: '-bottega' }, ['subdomain']],
    ['sottodominio con il trattino finale', { subdomain: 'bottega-' }, ['subdomain']],
    ['sottodominio con un punto', { subdomain: 'bottega.rossi' }, ['subdomain']],
    ['sottodominio con una lettera accentata', { subdomain: 'caffè' }, ['subdomain']],
    ['sottodominio riservato admin', { subdomain: 'admin' }, ['subdomain']],
    ['sottodominio riservato www, in maiuscolo', { subdomain: 'WWW' }, ['subdomain']],
    ['sottodominio riservato n', { subdomain: 'n' }, ['subdomain']],
    ['email del titolare senza @', { ownerEmail: 'mario.rossi' }, ['ownerEmail']],
    ['email del titolare mancante', { ownerEmail: '' }, ['ownerEmail']],
    ['partita IVA di 10 cifre', { vatNumber: '0123456789' }, ['vatNumber']],
    ['partita IVA con una lettera', { vatNumber: '0123456789A' }, ['vatNumber']],
    ['codice fiscale di 15 caratteri', { taxCode: 'RSSMRA80A01H501' }, ['taxCode']],
    ['codice SDI di 6 caratteri', { sdiCode: 'ABC123' }, ['sdiCode']],
    ['PEC senza @', { pec: 'pec.example.it' }, ['pec']],
    [
      'nome, sottodominio ed email sbagliati insieme',
      { name: '', subdomain: 'app', ownerEmail: 'x' },
      ['name', 'ownerEmail', 'subdomain'],
    ],
  ])('ADM-003: %s è rifiutato con l’errore del campo', (_label, change, fields) => {
    expect(errorFields({ ...BASE, ...change })).toEqual(fields);
  });
});

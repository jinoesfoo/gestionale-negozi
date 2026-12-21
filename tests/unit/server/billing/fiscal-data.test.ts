import { describe, expect, it } from 'vitest';
import { checkFiscalData, isFiscalDataComplete, type FiscalData } from '@/server/billing/fiscal-data';

// Dati fiscali del negozio (05 BIL-017; 02 §Tabella `shops`; note del piano di BIL-T06, «Scelte del piano»):
// - checkFiscalData legge i campi del modulo delle impostazioni (legalName, vatNumber, taxCode, sdiCode, pec, street,
//   city, zip, province) con le regole dei vincoli di shops, le stesse di src/server/admin/create-shop.ts: spazi tolti,
//   campo vuoto → null, codice fiscale e codice SDI in maiuscolo, PEC in minuscolo; P.IVA di 11 cifre, codice fiscale
//   di 16 caratteri fra lettere e cifre o di 11 cifre, codice SDI di 7 caratteri fra lettere e cifre (0000000 compreso),
//   PEC con una sola @. L'indirizzo è null se i quattro campi sono vuoti, altrimenti li porta tutti e quattro con
//   country 'IT'. Un errore per campo, con il nome del campo come chiave; il salvataggio parziale è ammesso.
// - isFiscalDataComplete è la regola di BIL-017 prima del primo Checkout: legal_name, indirizzo completo (via, città,
//   CAP, provincia), vat_number oppure tax_code, sdi_code oppure pec.
// Il modulo src/server/billing/fiscal-data.ts nasce in fase codice: finché manca, il file fallisce al caricamento.

const EMPTY = {
  legalName: '',
  vatNumber: '',
  taxCode: '',
  sdiCode: '',
  pec: '',
  street: '',
  city: '',
  zip: '',
  province: '',
};

const COMPLETE: FiscalData = {
  legalName: 'Bottega Prova S.r.l.',
  vatNumber: '01234567890',
  taxCode: null,
  sdiCode: 'ABC1234',
  pec: null,
  address: { street: 'Via Roma 1', city: 'Torino', zip: '10121', province: 'TO', country: 'IT' },
};

describe('checkFiscalData (BIL-017)', () => {
  it('BIL-017: tutti i campi vuoti danno dati fiscali nulli, senza errori (salvataggio parziale ammesso)', () => {
    expect(checkFiscalData(EMPTY)).toEqual({
      ok: true,
      data: { legalName: null, vatNumber: null, taxCode: null, sdiCode: null, pec: null, address: null },
    });
  });

  it('BIL-017: i valori si normalizzano come nei vincoli di shops (spazi, maiuscole, minuscole, paese IT)', () => {
    expect(
      checkFiscalData({
        legalName: '  Bottega Prova S.r.l. ',
        vatNumber: ' 01234567890 ',
        taxCode: 'rssmra80a01l219x',
        sdiCode: 'abc1234',
        pec: ' Bottega@PEC.Example.it ',
        street: ' Via Roma 1 ',
        city: 'Torino',
        zip: '10121',
        province: 'TO',
      }),
    ).toEqual({
      ok: true,
      data: {
        legalName: 'Bottega Prova S.r.l.',
        vatNumber: '01234567890',
        taxCode: 'RSSMRA80A01L219X',
        sdiCode: 'ABC1234',
        pec: 'bottega@pec.example.it',
        address: { street: 'Via Roma 1', city: 'Torino', zip: '10121', province: 'TO', country: 'IT' },
      },
    });
  });

  it('BIL-017: un indirizzo con un solo campo scritto si salva con tutti e quattro i campi', () => {
    const result = checkFiscalData({ ...EMPTY, city: 'Torino' });
    expect(result).toEqual({
      ok: true,
      data: {
        legalName: null,
        vatNumber: null,
        taxCode: null,
        sdiCode: null,
        pec: null,
        address: { street: '', city: 'Torino', zip: '', province: '', country: 'IT' },
      },
    });
  });

  it('BIL-017: un codice fiscale di 11 cifre e il codice SDI 0000000 sono validi', () => {
    const result = checkFiscalData({ ...EMPTY, taxCode: '01234567890', sdiCode: '0000000' });
    expect(result.ok).toBe(true);
  });

  it.each([
    ['vatNumber', '1234567890'],
    ['vatNumber', '0123456789A'],
    ['taxCode', 'RSSMRA80A01L219'],
    ['taxCode', '0123456789'],
    ['sdiCode', 'ABC123'],
    ['sdiCode', 'ABC-123'],
    ['pec', 'bottega.pec.example.it'],
    ['pec', 'a@b@c.it'],
  ] as const)('BIL-017: %s = «%s» non è valido e dà un errore su quel solo campo', (field, value) => {
    const result = checkFiscalData({ ...EMPTY, [field]: value });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(Object.keys(result.errors)).toEqual([field]);
    expect(result.errors[field]).toEqual(expect.any(String));
  });
});

describe('isFiscalDataComplete (BIL-017)', () => {
  it('BIL-017: ragione sociale, indirizzo completo, P.IVA e codice SDI bastano al Checkout', () => {
    expect(isFiscalDataComplete(COMPLETE)).toBe(true);
  });

  it('BIL-017: il codice fiscale vale al posto della P.IVA, la PEC al posto del codice SDI', () => {
    expect(isFiscalDataComplete({ ...COMPLETE, vatNumber: null, taxCode: 'RSSMRA80A01L219X' })).toBe(true);
    expect(isFiscalDataComplete({ ...COMPLETE, sdiCode: null, pec: 'bottega@pec.example.it' })).toBe(true);
  });

  it.each([
    ['senza ragione sociale', { ...COMPLETE, legalName: null }],
    ['con la ragione sociale di soli spazi', { ...COMPLETE, legalName: '   ' }],
    ['senza indirizzo', { ...COMPLETE, address: null }],
    ['senza via', { ...COMPLETE, address: { ...COMPLETE.address!, street: '' } }],
    ['senza città', { ...COMPLETE, address: { ...COMPLETE.address!, city: '' } }],
    ['senza CAP', { ...COMPLETE, address: { ...COMPLETE.address!, zip: '' } }],
    ['senza provincia', { ...COMPLETE, address: { ...COMPLETE.address!, province: '' } }],
    ['né P.IVA né codice fiscale', { ...COMPLETE, vatNumber: null, taxCode: null }],
    ['né codice SDI né PEC', { ...COMPLETE, sdiCode: null, pec: null }],
  ] as const)('BIL-017: dati fiscali %s → incompleti', (_label, data) => {
    expect(isFiscalDataComplete(data)).toBe(false);
  });

  it('BIL-017: un indirizzo salvato senza alcuni campi (jsonb parziale) è incompleto', () => {
    expect(isFiscalDataComplete({ ...COMPLETE, address: { street: 'Via Roma 1', city: 'Torino' } })).toBe(false);
  });
});

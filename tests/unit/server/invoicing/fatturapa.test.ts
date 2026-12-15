import { describe, expect, it } from 'vitest';
import { buildFatturaPA, latin1Text } from '@/server/invoicing/fatturapa';
import type { DocumentInput, InvoicingIssuer } from '@/server/invoicing/provider';

// Il file FatturaPA della fattura e della nota di credito della piattaforma (05 BIL-016 e §Fattura elettronica; note
// del piano di BIL-T11, decisioni 2, 4, 7, 8 e 9), costruito da buildFatturaPA(input, issuer), funzione pura di
// src/server/invoicing/fatturapa.ts, senza librerie. Il tracciato è quello delle specifiche tecniche SDI (schema
// FatturaPA 1.2.x, formato FPR12); lo schema ufficiale lo controlla il sandbox del fornitore nella prova manuale
// (docs/verifiche/bil-t11.md). Qui si controllano gli elementi e il loro ordine:
// - intestazione `<?xml version="1.0" encoding="UTF-8"?>`, radice p:FatturaElettronica versione FPR12 con lo spazio dei
//   nomi http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2;
// - DatiTrasmissione: IdTrasmittente (IT e P.IVA dell'emittente), ProgressivoInvio (le ultime 10 cifre esadecimali
//   dell'id della riga, in maiuscolo), FormatoTrasmissione FPR12, CodiceDestinatario (il codice SDI del negozio, oppure
//   0000000 con PECDestinatario);
// - CedentePrestatore dall'emittente (invoicing.issuer di src/config/platform.ts, decisione 8): IdFiscaleIVA,
//   CodiceFiscale, Denominazione oppure Nome e Cognome, RegimeFiscale RF19, Sede;
// - CessionarioCommittente dai dati fiscali del negozio: IdFiscaleIVA solo con la P.IVA, CodiceFiscale solo con il
//   codice fiscale, Denominazione (la ragione sociale), Sede;
// - DatiGeneraliDocumento: TipoDocumento TD01 (fattura) o TD04 (nota di credito), Divisa EUR, Data, Numero, DatiBollo
//   (BolloVirtuale SI e ImportoBollo) solo con bolloCents > 0, ImportoTotaleDocumento (somma delle righe), Causale
//   ripetuta (la dicitura del regime, divisa in pezzi da 200 caratteri, e «Riferimento fattura Stripe <numero>»);
//   per la nota di credito DatiFattureCollegate con numero e data della fattura;
// - DettaglioLinee: NumeroLinea, Descrizione, PrezzoUnitario, PrezzoTotale, AliquotaIVA 0.00, Natura N2.2; la prima
//   riga ha AltriDatiGestionali con TipoDato ID-RIGA e RiferimentoTesto l'id della riga (decisione 4); DatiRiepilogo
//   con AliquotaIVA 0.00, Natura N2.2, ImponibileImporto e Imposta 0.00.
// Gli importi sono in euro con due decimali e il punto (7800 → 78.00, −2400 → -24.00). I testi passano da latin1Text:
// solo caratteri Basic Latin e Latin-1 (€ → «euro», virgolette e trattini tipografici → ASCII, ogni altro carattere
// fuori dall'insieme → «?», a capo e tabulazioni → spazio), con i caratteri speciali dell'XML sostituiti, e tagliati
// alle lunghezze del tracciato (Denominazione 80, Descrizione 1000, Causale 200).

const ISSUER: InvoicingIssuer = {
  companyName: 'Piattaforma Prova S.r.l.',
  firstName: null,
  lastName: null,
  vatNumber: '01234567890',
  taxCode: '01234567890',
  street: 'Via Garibaldi 3',
  zip: '10122',
  city: 'Torino',
  province: 'TO',
  regime: 'RF19',
};

const ROW_ID = '019b2c3d-4e5f-7a8b-9c0d-1e2f3a4b5c6d';
const REGIME =
  "Operazione effettuata in regime forfettario ai sensi dell'articolo 1, commi da 54 a 89, della Legge n. 190/2014 e successive modificazioni";

const INVOICE: DocumentInput = {
  kind: 'invoice',
  rowId: ROW_ID,
  documentNumber: '12',
  documentDate: '2026-12-15',
  customer: {
    legalName: 'Bottega Rossi S.n.c.',
    vatNumber: '09876543210',
    taxCode: null,
    sdiCode: 'ABC1234',
    pec: null,
    street: 'Corso Italia 10',
    zip: '20122',
    city: 'Milano',
    province: 'MI',
  },
  lines: [
    { description: 'Piano Professionale', amountCents: 7800 },
    { description: 'Bollo in fattura', amountCents: 200 },
  ],
  bolloCents: 200,
  regime: REGIME,
  stripeInvoiceNumber: 'ABCD-0007',
  linkedInvoice: null,
};

/** I testi di tutti gli elementi semplici con quel nome, nell'ordine. */
function texts(xml: string, tag: string): string[] {
  return [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))].map((match) => match[1] ?? '');
}

/** Il contenuto del primo elemento con quel nome (anche composto), o undefined. */
function block(xml: string, tag: string): string | undefined {
  const start = xml.indexOf(`<${tag}>`);
  const end = xml.indexOf(`</${tag}>`, start);
  return start < 0 || end < 0 ? undefined : xml.slice(start + tag.length + 2, end);
}

/** Vero se i marcatori compaiono nell'ordine dato. */
function inOrder(xml: string, markers: readonly string[]): boolean {
  let from = 0;
  for (const marker of markers) {
    const at = xml.indexOf(marker, from);
    if (at < 0) return false;
    from = at + marker.length;
  }
  return true;
}

describe('buildFatturaPA: fattura TD01 (BIL-016)', () => {
  const xml = buildFatturaPA(INVOICE, ISSUER);

  it('BIL-016: intestazione XML e radice p:FatturaElettronica FPR12 con lo spazio dei nomi della FatturaPA 1.2', () => {
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toMatch(/<p:FatturaElettronica [^>]*versione="FPR12"/);
    expect(xml).toContain('xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2"');
    expect(xml.trimEnd().endsWith('</p:FatturaElettronica>')).toBe(true);
  });

  it('BIL-016: DatiTrasmissione con IdTrasmittente dell’emittente, ProgressivoInvio dall’id della riga, FPR12 e il codice SDI del negozio, senza PEC', () => {
    const dati = block(xml, 'DatiTrasmissione') ?? '';
    expect(block(dati, 'IdTrasmittente')).toBe('<IdPaese>IT</IdPaese><IdCodice>01234567890</IdCodice>');
    expect(texts(dati, 'ProgressivoInvio')).toEqual(['2F3A4B5C6D']);
    expect(texts(dati, 'FormatoTrasmissione')).toEqual(['FPR12']);
    expect(texts(dati, 'CodiceDestinatario')).toEqual(['ABC1234']);
    expect(dati).not.toContain('PECDestinatario');
  });

  it('BIL-016: CedentePrestatore dall’emittente: P.IVA, codice fiscale, denominazione, regime RF19 e sede in Italia', () => {
    const cedente = block(xml, 'CedentePrestatore') ?? '';
    expect(block(cedente, 'IdFiscaleIVA')).toBe('<IdPaese>IT</IdPaese><IdCodice>01234567890</IdCodice>');
    expect(texts(cedente, 'CodiceFiscale')).toEqual(['01234567890']);
    expect(texts(cedente, 'Denominazione')).toEqual(['Piattaforma Prova S.r.l.']);
    expect(texts(cedente, 'RegimeFiscale')).toEqual(['RF19']);
    expect(block(cedente, 'Sede')).toBe(
      '<Indirizzo>Via Garibaldi 3</Indirizzo><CAP>10122</CAP><Comune>Torino</Comune><Provincia>TO</Provincia><Nazione>IT</Nazione>',
    );
  });

  it('BIL-016: CessionarioCommittente dai dati fiscali del negozio, con la P.IVA e senza codice fiscale quando non c’è', () => {
    const cessionario = block(xml, 'CessionarioCommittente') ?? '';
    expect(block(cessionario, 'IdFiscaleIVA')).toBe('<IdPaese>IT</IdPaese><IdCodice>09876543210</IdCodice>');
    expect(cessionario).not.toContain('<CodiceFiscale>');
    expect(texts(cessionario, 'Denominazione')).toEqual(['Bottega Rossi S.n.c.']);
    expect(block(cessionario, 'Sede')).toBe(
      '<Indirizzo>Corso Italia 10</Indirizzo><CAP>20122</CAP><Comune>Milano</Comune><Provincia>MI</Provincia><Nazione>IT</Nazione>',
    );
  });

  it('BIL-016: DatiGeneraliDocumento TD01 in euro con data, numero, bollo virtuale, totale del documento (bollo compreso) e due causali, nell’ordine del tracciato', () => {
    const generali = block(xml, 'DatiGeneraliDocumento') ?? '';
    expect(texts(generali, 'TipoDocumento')).toEqual(['TD01']);
    expect(texts(generali, 'Divisa')).toEqual(['EUR']);
    expect(texts(generali, 'Data')).toEqual(['2026-12-15']);
    expect(texts(generali, 'Numero')).toEqual(['12']);
    expect(block(generali, 'DatiBollo')).toBe('<BolloVirtuale>SI</BolloVirtuale><ImportoBollo>2.00</ImportoBollo>');
    expect(texts(generali, 'ImportoTotaleDocumento')).toEqual(['80.00']);
    expect(texts(generali, 'Causale')).toEqual([REGIME, 'Riferimento fattura Stripe ABCD-0007']);
    expect(
      inOrder(generali, [
        '<TipoDocumento>',
        '<Divisa>',
        '<Data>',
        '<Numero>',
        '<DatiBollo>',
        '<ImportoTotaleDocumento>',
        '<Causale>',
      ]),
    ).toBe(true);
    expect(xml).not.toContain('DatiFattureCollegate');
  });

  it('BIL-016: DettaglioLinee con importi in euro, aliquota 0.00 e natura N2.2; la prima riga porta l’id della riga di sdi_invoices in AltriDatiGestionali (ID-RIGA)', () => {
    const linee = [...xml.matchAll(/<DettaglioLinee>(.*?)<\/DettaglioLinee>/gs)].map((match) => match[1] ?? '');
    expect(linee).toHaveLength(2);
    expect(texts(linee[0] ?? '', 'NumeroLinea')).toEqual(['1']);
    expect(texts(linee[0] ?? '', 'Descrizione')).toEqual(['Piano Professionale']);
    expect(texts(linee[0] ?? '', 'PrezzoUnitario')).toEqual(['78.00']);
    expect(texts(linee[0] ?? '', 'PrezzoTotale')).toEqual(['78.00']);
    expect(texts(linee[0] ?? '', 'AliquotaIVA')).toEqual(['0.00']);
    expect(texts(linee[0] ?? '', 'Natura')).toEqual(['N2.2']);
    expect(block(linee[0] ?? '', 'AltriDatiGestionali')).toBe(
      `<TipoDato>ID-RIGA</TipoDato><RiferimentoTesto>${ROW_ID}</RiferimentoTesto>`,
    );
    expect(
      inOrder(linee[0] ?? '', [
        '<NumeroLinea>',
        '<Descrizione>',
        '<PrezzoUnitario>',
        '<PrezzoTotale>',
        '<AliquotaIVA>',
        '<Natura>',
        '<AltriDatiGestionali>',
      ]),
    ).toBe(true);
    expect(texts(linee[1] ?? '', 'NumeroLinea')).toEqual(['2']);
    expect(texts(linee[1] ?? '', 'Descrizione')).toEqual(['Bollo in fattura']);
    expect(texts(linee[1] ?? '', 'PrezzoTotale')).toEqual(['2.00']);
    expect(linee[1]).not.toContain('AltriDatiGestionali');
  });

  it('BIL-016: DatiRiepilogo unico con aliquota 0.00, natura N2.2, imponibile uguale alla somma delle righe e imposta 0.00', () => {
    const riepilogo = block(xml, 'DatiRiepilogo') ?? '';
    expect(texts(riepilogo, 'AliquotaIVA')).toEqual(['0.00']);
    expect(texts(riepilogo, 'Natura')).toEqual(['N2.2']);
    expect(texts(riepilogo, 'ImponibileImporto')).toEqual(['80.00']);
    expect(texts(riepilogo, 'Imposta')).toEqual(['0.00']);
    expect(xml.match(/<DatiRiepilogo>/g)).toHaveLength(1);
  });

  it('BIL-016: l’ordine delle parti: header (trasmissione, cedente, cessionario), poi body (dati generali, linee, riepilogo)', () => {
    expect(
      inOrder(xml, [
        '<FatturaElettronicaHeader>',
        '<DatiTrasmissione>',
        '<CedentePrestatore>',
        '<CessionarioCommittente>',
        '</FatturaElettronicaHeader>',
        '<FatturaElettronicaBody>',
        '<DatiGenerali>',
        '<DatiGeneraliDocumento>',
        '<DatiBeniServizi>',
        '<DettaglioLinee>',
        '<DatiRiepilogo>',
        '</FatturaElettronicaBody>',
      ]),
    ).toBe(true);
  });
});

describe('buildFatturaPA: varianti (BIL-016)', () => {
  it('BIL-016: un emittente persona fisica ha Nome e Cognome al posto della Denominazione', () => {
    const xml = buildFatturaPA(INVOICE, { ...ISSUER, companyName: null, firstName: 'Mario', lastName: 'Bianchi' });
    const anagrafica = block(block(xml, 'CedentePrestatore') ?? '', 'Anagrafica');
    expect(anagrafica).toBe('<Nome>Mario</Nome><Cognome>Bianchi</Cognome>');
  });

  it('BIL-016: un negozio con il solo codice fiscale e la PEC: niente IdFiscaleIVA, CodiceFiscale, CodiceDestinatario 0000000 e PECDestinatario', () => {
    const xml = buildFatturaPA(
      {
        ...INVOICE,
        customer: {
          ...INVOICE.customer,
          vatNumber: null,
          taxCode: 'RSSMRA80A01L219X',
          sdiCode: null,
          pec: 'bottega@pec.it',
        },
      },
      ISSUER,
    );
    const cessionario = block(xml, 'CessionarioCommittente') ?? '';
    expect(cessionario).not.toContain('IdFiscaleIVA');
    expect(texts(cessionario, 'CodiceFiscale')).toEqual(['RSSMRA80A01L219X']);
    const dati = block(xml, 'DatiTrasmissione') ?? '';
    expect(texts(dati, 'CodiceDestinatario')).toEqual(['0000000']);
    expect(texts(dati, 'PECDestinatario')).toEqual(['bottega@pec.it']);
  });

  it('BIL-016: la nota di credito è TD04, porta la fattura collegata (numero e data) in DatiFattureCollegate e, senza bollo, nessun DatiBollo', () => {
    const xml = buildFatturaPA(
      {
        ...INVOICE,
        kind: 'credit_note',
        documentNumber: '13',
        lines: [{ description: 'Rimborso della fattura ABCD-0007', amountCents: 3000 }],
        bolloCents: 0,
        linkedInvoice: { documentNumber: '12', documentDate: '2026-12-15' },
      },
      ISSUER,
    );
    expect(texts(xml, 'TipoDocumento')).toEqual(['TD04']);
    expect(xml).not.toContain('DatiBollo');
    expect(block(xml, 'DatiFattureCollegate')).toBe('<IdDocumento>12</IdDocumento><Data>2026-12-15</Data>');
    expect(inOrder(xml, ['<DatiGeneraliDocumento>', '</DatiGeneraliDocumento>', '<DatiFattureCollegate>'])).toBe(true);
    expect(texts(xml, 'ImportoTotaleDocumento')).toEqual(['30.00']);
  });

  it('BIL-016: una ripartizione negativa resta una riga con il segno meno, e il riepilogo è la somma delle righe', () => {
    const xml = buildFatturaPA(
      {
        ...INVOICE,
        lines: [
          { description: 'Tempo non usato di Bottega', amountCents: -2400 },
          { description: 'Professionale', amountCents: 7900 },
          { description: 'Arrotondamento', amountCents: 5 },
        ],
        bolloCents: 0,
      },
      ISSUER,
    );
    expect(texts(xml, 'PrezzoUnitario')).toEqual(['-24.00', '79.00', '0.05']);
    expect(texts(xml, 'PrezzoTotale')).toEqual(['-24.00', '79.00', '0.05']);
    expect(texts(xml, 'ImponibileImporto')).toEqual(['55.05']);
    expect(texts(xml, 'ImportoTotaleDocumento')).toEqual(['55.05']);
  });

  it('BIL-016: una dicitura del regime più lunga di 200 caratteri si divide in più Causale da 200 al massimo, nell’ordine', () => {
    const long = `${'A'.repeat(150)} ${'B'.repeat(149)}`;
    const xml = buildFatturaPA({ ...INVOICE, regime: long }, ISSUER);
    const causali = texts(xml, 'Causale');
    expect(causali.every((causale) => causale.length <= 200)).toBe(true);
    expect(causali.slice(0, -1).join('')).toBe(long);
    expect(causali.at(-1)).toBe('Riferimento fattura Stripe ABCD-0007');
  });

  it('BIL-016: senza il numero della fattura Stripe c’è solo la causale del regime', () => {
    const xml = buildFatturaPA({ ...INVOICE, stripeInvoiceNumber: null }, ISSUER);
    expect(texts(xml, 'Causale')).toEqual([REGIME]);
  });

  it('BIL-016: i testi passano dai caratteri ammessi e dall’escape dell’XML: € diventa «euro», & e < sono sostituiti, le lettere accentate restano', () => {
    const xml = buildFatturaPA(
      {
        ...INVOICE,
        customer: { ...INVOICE.customer, legalName: 'Caffè & Pasticceria <Rossi>' },
        lines: [{ description: 'Piano Bottega 49,00 € al mese', amountCents: 4900 }],
        bolloCents: 0,
      },
      ISSUER,
    );
    expect(texts(block(xml, 'CessionarioCommittente') ?? '', 'Denominazione')).toEqual([
      'Caffè &amp; Pasticceria &lt;Rossi&gt;',
    ]);
    expect(texts(xml, 'Descrizione')).toEqual(['Piano Bottega 49,00 euro al mese']);
    expect(xml).not.toContain('€');
  });

  it('BIL-016: la denominazione del negozio si taglia a 80 caratteri', () => {
    const xml = buildFatturaPA({ ...INVOICE, customer: { ...INVOICE.customer, legalName: 'X'.repeat(120) } }, ISSUER);
    expect(texts(block(xml, 'CessionarioCommittente') ?? '', 'Denominazione')).toEqual(['X'.repeat(80)]);
  });
});

describe('latin1Text (BIL-016)', () => {
  it.each([
    ['Piano Bottega 49,00 €', 'Piano Bottega 49,00 euro'],
    ['Prova – “ok” ’x’ — fine…', 'Prova - "ok" \'x\' - fine...'],
    ['Attività già pronta', 'Attività già pronta'],
    ['Caffè ☕ pronto', 'Caffè ? pronto'],
    ['due\nrighe\tcon tab', 'due righe con tab'],
  ])('BIL-016: %j diventa %j (solo Basic Latin e Latin-1, senza a capo)', (input, expected) => {
    expect(latin1Text(input)).toBe(expected);
  });

  it('BIL-016: il risultato ha solo caratteri da U+0020 a U+00FF', () => {
    const text = latin1Text('Ünïcödé ✓ 日本 € “x”\u0007');
    expect([...text].every((char) => char.charCodeAt(0) >= 0x20 && char.charCodeAt(0) <= 0xff)).toBe(true);
  });
});

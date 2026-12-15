// Il file FatturaPA della fattura (TD01) e della nota di credito (TD04) della piattaforma (05 BIL-016 e §Fattura
// elettronica; note del piano di BIL-T11, decisioni 2, 4, 7, 8 e 9), funzione pura, senza librerie: il tracciato è
// quello delle specifiche tecniche SDI (schema FatturaPA 1.2.x, formato FPR12), compatto, senza spazi fra gli elementi.
// La piattaforma è in regime forfettario: RegimeFiscale RF19, ogni riga con AliquotaIVA 0.00 e Natura N2.2, un solo
// riepilogo. Il bollo è una riga del documento (decisione 7) più DatiBollo con BolloVirtuale SI. La prima riga porta
// l'id della riga di sdi_invoices in AltriDatiGestionali (ID-RIGA), con cui l'adattatore ritrova il documento
// (decisione 4). I testi ammettono solo caratteri Basic Latin e Latin-1, e si tagliano alle lunghezze del tracciato.
import type { DocumentInput, DocumentLine, InvoicingIssuer } from './provider';

const NAMESPACE = 'http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2';
const MAX_DENOMINAZIONE = 80;
const MAX_DESCRIZIONE = 1000;
const MAX_CAUSALE = 200;
const MAX_INDIRIZZO = 60;
const MAX_COMUNE = 60;

/** Le sostituzioni dei caratteri fuori da Latin-1 che hanno un equivalente leggibile. */
const REPLACEMENTS: Readonly<Record<string, string>> = {
  '€': 'euro',
  '‘': "'",
  '’': "'",
  '‚': "'",
  '‛': "'",
  '“': '"',
  '”': '"',
  '„': '"',
  '‟': '"',
  '–': '-',
  '—': '-',
  '‒': '-',
  '―': '-',
  '…': '...',
};

/**
 * Il testo ridotto ai caratteri ammessi dal tracciato (Basic Latin e Latin-1): le sostituzioni leggibili (€ → «euro»,
 * virgolette e trattini tipografici in ASCII), a capo e tabulazioni → spazio, gli altri caratteri di controllo tolti,
 * ogni altro carattere → «?».
 */
export function latin1Text(text: string): string {
  let out = '';
  for (const char of text.normalize('NFC')) {
    const code = char.codePointAt(0) ?? 0;
    const replacement = REPLACEMENTS[char];
    if (replacement !== undefined) out += replacement;
    else if (char === '\n' || char === '\r' || char === '\t') out += ' ';
    else if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    else if (code <= 0xff) out += char;
    else out += '?';
  }
  return out;
}

// Solo testo di elementi, mai attributi: bastano &, < e > (apostrofi e virgolette restano come sono).
const escapeXml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Un elemento con testo: ridotto ai caratteri ammessi, tagliato a max caratteri, con l'escape dell'XML. */
function text(tag: string, value: string, max?: number): string {
  const clean = latin1Text(value);
  return `<${tag}>${escapeXml(max === undefined ? clean : clean.slice(0, max))}</${tag}>`;
}

const el = (tag: string, content: string) => `<${tag}>${content}</${tag}>`;

/** Centesimi in euro con due decimali e il punto: 7800 → 78.00, −2400 → -24.00. */
function amount(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Un testo diviso in pezzi di al più max caratteri (dopo la riduzione ai caratteri ammessi). */
function chunks(value: string, max: number): string[] {
  const clean = latin1Text(value);
  const parts: string[] = [];
  for (let start = 0; start < clean.length; start += max) parts.push(clean.slice(start, start + max));
  return parts;
}

const sede = (street: string, zip: string, city: string, province: string) =>
  el(
    'Sede',
    text('Indirizzo', street, MAX_INDIRIZZO) +
      text('CAP', zip, 5) +
      text('Comune', city, MAX_COMUNE) +
      text('Provincia', province.toUpperCase(), 2) +
      el('Nazione', 'IT'),
  );

function cedente(issuer: InvoicingIssuer): string {
  const anagrafica =
    issuer.companyName !== null && issuer.companyName.trim() !== ''
      ? text('Denominazione', issuer.companyName, MAX_DENOMINAZIONE)
      : text('Nome', issuer.firstName ?? '', MAX_DENOMINAZIONE) +
        text('Cognome', issuer.lastName ?? '', MAX_DENOMINAZIONE);
  return el(
    'CedentePrestatore',
    el(
      'DatiAnagrafici',
      el('IdFiscaleIVA', el('IdPaese', 'IT') + text('IdCodice', issuer.vatNumber)) +
        text('CodiceFiscale', issuer.taxCode) +
        el('Anagrafica', anagrafica) +
        el('RegimeFiscale', issuer.regime),
    ) + sede(issuer.street, issuer.zip, issuer.city, issuer.province),
  );
}

function cessionario(input: DocumentInput): string {
  const { customer } = input;
  const fiscale =
    (customer.vatNumber !== null && customer.vatNumber !== ''
      ? el('IdFiscaleIVA', el('IdPaese', 'IT') + text('IdCodice', customer.vatNumber))
      : '') +
    (customer.taxCode !== null && customer.taxCode !== '' ? text('CodiceFiscale', customer.taxCode.toUpperCase()) : '');
  return el(
    'CessionarioCommittente',
    el('DatiAnagrafici', fiscale + el('Anagrafica', text('Denominazione', customer.legalName, MAX_DENOMINAZIONE))) +
      sede(customer.street, customer.zip, customer.city, customer.province),
  );
}

function trasmissione(input: DocumentInput, issuer: InvoicingIssuer): string {
  const { customer } = input;
  const sdiCode = customer.sdiCode !== null && customer.sdiCode !== '' ? customer.sdiCode.toUpperCase() : null;
  const pec =
    sdiCode === null && customer.pec !== null && customer.pec !== '' ? text('PECDestinatario', customer.pec) : '';
  return el(
    'DatiTrasmissione',
    el('IdTrasmittente', el('IdPaese', 'IT') + text('IdCodice', issuer.vatNumber)) +
      el('ProgressivoInvio', input.rowId.replaceAll('-', '').slice(-10).toUpperCase()) +
      el('FormatoTrasmissione', 'FPR12') +
      text('CodiceDestinatario', sdiCode ?? '0000000') +
      pec,
  );
}

function linea(line: DocumentLine, index: number, rowId: string): string {
  const price = amount(line.amountCents);
  const tracking =
    index === 0 ? el('AltriDatiGestionali', el('TipoDato', 'ID-RIGA') + text('RiferimentoTesto', rowId)) : '';
  return el(
    'DettaglioLinee',
    el('NumeroLinea', String(index + 1)) +
      text('Descrizione', line.description, MAX_DESCRIZIONE) +
      el('PrezzoUnitario', price) +
      el('PrezzoTotale', price) +
      el('AliquotaIVA', '0.00') +
      el('Natura', 'N2.2') +
      tracking,
  );
}

/** Il FatturaPA del documento, con l'emittente dato. */
export function buildFatturaPA(input: DocumentInput, issuer: InvoicingIssuer): string {
  const total = input.lines.reduce((sum, line) => sum + line.amountCents, 0);
  const causali = [
    ...chunks(input.regime, MAX_CAUSALE),
    ...(input.stripeInvoiceNumber === null ? [] : [`Riferimento fattura Stripe ${input.stripeInvoiceNumber}`]),
  ];
  const bollo =
    input.bolloCents > 0
      ? el('DatiBollo', el('BolloVirtuale', 'SI') + el('ImportoBollo', amount(input.bolloCents)))
      : '';
  const generaliDocumento = el(
    'DatiGeneraliDocumento',
    el('TipoDocumento', input.kind === 'invoice' ? 'TD01' : 'TD04') +
      el('Divisa', 'EUR') +
      el('Data', input.documentDate) +
      text('Numero', input.documentNumber, 20) +
      bollo +
      el('ImportoTotaleDocumento', amount(total)) +
      causali.map((causale) => text('Causale', causale)).join(''),
  );
  const collegate =
    input.linkedInvoice === null
      ? ''
      : el(
          'DatiFattureCollegate',
          text('IdDocumento', input.linkedInvoice.documentNumber, 20) + el('Data', input.linkedInvoice.documentDate),
        );
  const beniServizi = el(
    'DatiBeniServizi',
    input.lines.map((line, index) => linea(line, index, input.rowId)).join('') +
      el(
        'DatiRiepilogo',
        el('AliquotaIVA', '0.00') +
          el('Natura', 'N2.2') +
          el('ImponibileImporto', amount(total)) +
          el('Imposta', '0.00'),
      ),
  );
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<p:FatturaElettronica versione="FPR12" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" xmlns:p="${NAMESPACE}" ` +
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    el('FatturaElettronicaHeader', trasmissione(input, issuer) + cedente(issuer) + cessionario(input)) +
    el('FatturaElettronicaBody', el('DatiGenerali', generaliDocumento + collegate) + beniServizi) +
    '</p:FatturaElettronica>'
  );
}

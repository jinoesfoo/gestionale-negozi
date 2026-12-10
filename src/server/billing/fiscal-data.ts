// I dati fiscali del negozio (05 BIL-017; 02 §Tabella `shops`; note del piano di BIL-T06, «Scelte del piano»).
// - checkFiscalData legge i campi del modulo (impostazioni del negozio e creazione dal pannello, ADM-003) con le regole
//   dei vincoli di shops (drizzle/0004_shops.sql): spazi tolti, campo vuoto → null, codice fiscale e codice SDI in
//   maiuscolo, PEC in minuscolo; un messaggio italiano per ogni campo sbagliato, tutti insieme. L'indirizzo è null se i
//   quattro campi sono vuoti, altrimenti li porta tutti e quattro con il paese IT. Il salvataggio parziale è ammesso.
// - isFiscalDataComplete è la regola di BIL-017 prima del primo Checkout: ragione sociale, indirizzo completo (via,
//   città, CAP, provincia), P.IVA oppure codice fiscale, codice SDI oppure PEC. Riceve i dati come stanno in shops,
//   dove l'indirizzo è un jsonb che può avere campi mancanti.

/** I campi del modulo dei dati fiscali, con i nomi dei campi del FormData. */
export type FiscalField =
  'legalName' | 'vatNumber' | 'taxCode' | 'sdiCode' | 'pec' | 'street' | 'city' | 'zip' | 'province';

/** L'indirizzo di fatturazione come si salva in shops.address. */
export interface FiscalAddress {
  street: string;
  city: string;
  zip: string;
  province: string;
  country: 'IT';
}

/** I dati fiscali controllati, pronti da salvare. */
export interface FiscalData {
  legalName: string | null;
  vatNumber: string | null;
  taxCode: string | null;
  sdiCode: string | null;
  pec: string | null;
  address: FiscalAddress | null;
}

export type FiscalDataCheck =
  { ok: true; data: FiscalData } | { ok: false; errors: Partial<Record<FiscalField, string>> };

/** I dati fiscali come stanno in shops: l'indirizzo è un jsonb, con campi che possono mancare. */
export interface StoredFiscalData {
  legalName: string | null;
  vatNumber: string | null;
  taxCode: string | null;
  sdiCode: string | null;
  pec: string | null;
  address: { street?: unknown; city?: unknown; zip?: unknown; province?: unknown; country?: unknown } | null;
}

const VAT_NUMBER = /^[0-9]{11}$/;
const TAX_CODE = /^(?:[A-Z0-9]{16}|[0-9]{11})$/;
const SDI_CODE = /^[A-Z0-9]{7}$/;
const PEC = /^[^@\s]+@[^@\s]+$/;

/** Il campo come stringa senza spazi intorno ('' se manca o non è una stringa). */
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** Il campo senza spazi, trasformato, oppure null se è vuoto. */
function optional(value: unknown, transform: (value: string) => string = (same) => same): string | null {
  const trimmed = text(value);
  return trimmed === '' ? null : transform(trimmed);
}

/** I campi del modulo controllati e normalizzati (i valori del FormData, come stringhe). */
export function checkFiscalData(raw: Readonly<Record<string, unknown>>): FiscalDataCheck {
  const errors: Partial<Record<FiscalField, string>> = {};
  const legalName = optional(raw.legalName);
  const vatNumber = optional(raw.vatNumber);
  if (vatNumber !== null && !VAT_NUMBER.test(vatNumber)) errors.vatNumber = 'La partita IVA ha 11 cifre.';
  const taxCode = optional(raw.taxCode, (value) => value.toUpperCase());
  if (taxCode !== null && !TAX_CODE.test(taxCode)) {
    errors.taxCode = 'Il codice fiscale ha 16 caratteri fra lettere e cifre, oppure 11 cifre.';
  }
  const sdiCode = optional(raw.sdiCode, (value) => value.toUpperCase());
  if (sdiCode !== null && !SDI_CODE.test(sdiCode)) errors.sdiCode = 'Il codice SDI ha 7 caratteri fra lettere e cifre.';
  const pec = optional(raw.pec, (value) => value.toLowerCase());
  if (pec !== null && !PEC.test(pec)) errors.pec = "L'indirizzo PEC non è valido.";

  const street = text(raw.street);
  const city = text(raw.city);
  const zip = text(raw.zip);
  const province = text(raw.province);
  const address: FiscalAddress | null =
    street === '' && city === '' && zip === '' && province === ''
      ? null
      : { street, city, zip, province, country: 'IT' };

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, data: { legalName, vatNumber, taxCode, sdiCode, pec, address } };
}

/** Vero se il valore è una stringa con almeno un carattere che non è uno spazio. */
const filled = (value: unknown) => typeof value === 'string' && value.trim() !== '';

/** BIL-017: i dati fiscali bastano al primo Checkout. */
export function isFiscalDataComplete(data: StoredFiscalData): boolean {
  const address = data.address;
  return (
    filled(data.legalName) &&
    address !== null &&
    filled(address.street) &&
    filled(address.city) &&
    filled(address.zip) &&
    filled(address.province) &&
    (filled(data.vatNumber) || filled(data.taxCode)) &&
    (filled(data.sdiCode) || filled(data.pec))
  );
}

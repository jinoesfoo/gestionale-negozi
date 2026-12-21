// I formati dell'esportazione dei dati di un negozio (08 OPS-032 e §Esportazione; note del piano di OPS-T08, decisione
// 6 (e), e «ZIP» della nota della fase test): CSV e JSON di una tabella, dalle righe date una alla volta da un
// AsyncIterable (il cursore SQL di exports.build). Funzioni pure, senza database: ognuna restituisce uno stream di testo
// UTF-8 che legge le righe man mano che lo si legge (nessuna tabella in memoria) e che fallisce se le righe falliscono,
// così un file troncato non sembra mai completo. Ogni stream è un solo generatore (Readable.from): chiuderlo prima della
// fine chiude anche l'iterazione delle righe, e con lei il cursore.
// - CSV (csv-stringify, una riga alla volta): prima riga le intestazioni, uguali ai nomi delle colonne nell'ordine
//   dato, senza BOM; separatore «,», fine riga «\n»; fra virgolette, con le virgolette raddoppiate (RFC 4180), i campi
//   con «,», «"», «\n» o «\r» (quoted_match). null, undefined e una colonna che manca nella riga sono un campo vuoto;
//   Date con toISOString(); booleani true e false; numeri e bigint come testo; Buffer e Uint8Array (bytea) in base64;
//   oggetti e array (jsonb) come JSON; il testo così com'è.
// - JSON: un array di oggetti, uno per riga, scritti con JSON.stringify una riga alla volta («[]» senza righe); Date
//   come stringa ISO, byte in base64, bigint come numero se è un intero sicuro e altrimenti come testo, undefined come
//   null (la chiave resta); gli oggetti jsonb restano oggetti.
import { Readable } from 'node:stream';
import { stringify } from 'csv-stringify/sync';

/** Una riga di una tabella: i nomi delle colonne e i valori come li dà il driver. */
export type ExportRow = Record<string, unknown>;

/** Le opzioni del CSV: RFC 4180 con fine riga «\n», senza BOM e senza intestazioni automatiche. */
const CSV_OPTIONS = {
  delimiter: ',',
  quote: '"',
  escape: '"',
  record_delimiter: '\n',
  quoted_match: /[",\r\n]/,
  bom: false,
  header: false,
  eof: true,
} as const;

function isBytes(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array;
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

/** Il valore di un campo del CSV: testo, oppure null per un campo vuoto. */
function csvCell(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (isBytes(value)) return base64(value);
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Il valore di una colonna nel JSON: quello che JSON.stringify non scriverebbe da sé come serve. */
function jsonValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (isBytes(value)) return base64(value);
  if (typeof value === 'bigint') {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : value.toString();
  }
  return value;
}

/** Il valore della colonna nella riga, solo se è una sua proprietà (una colonna `constructor` non legge il prototipo). */
function columnValue(row: ExportRow, column: string): unknown {
  return Object.hasOwn(row, column) ? row[column] : undefined;
}

/** Una riga del CSV, con il fine riga. */
function csvLine(fields: readonly (string | null)[]): string {
  return stringify([fields], CSV_OPTIONS);
}

async function* csvChunks(columns: readonly string[], rows: AsyncIterable<ExportRow>): AsyncGenerator<string> {
  yield csvLine(columns);
  for await (const row of rows) yield csvLine(columns.map((column) => csvCell(columnValue(row, column))));
}

async function* jsonChunks(rows: AsyncIterable<ExportRow>): AsyncGenerator<string> {
  yield '[';
  let first = true;
  for await (const row of rows) {
    // Object.fromEntries crea proprietà proprie anche per un nome come __proto__.
    const values = Object.fromEntries(Object.entries(row).map(([column, value]) => [column, jsonValue(value)]));
    yield `${first ? '\n' : ',\n'}${JSON.stringify(values)}`;
    first = false;
  }
  yield first ? ']\n' : '\n]\n';
}

/** Il CSV delle righe, con le colonne date nell'ordine dato. */
export function csvStream(columns: readonly string[], rows: AsyncIterable<ExportRow>): Readable {
  return Readable.from(csvChunks(columns, rows), { objectMode: false });
}

/** Il JSON delle righe: un array di oggetti, uno per riga. */
export function jsonStream(rows: AsyncIterable<ExportRow>): Readable {
  return Readable.from(jsonChunks(rows), { objectMode: false });
}

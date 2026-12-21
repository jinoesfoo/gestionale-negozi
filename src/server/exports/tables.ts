// La scoperta delle tabelle dell'esportazione (08 OPS-032 e §Esportazione; 02 NEG-014; note del piano di OPS-T08,
// decisione 6 (d)). Le tabelle si leggono dal catalogo, pg_class e pg_attribute, e non da information_schema, che
// nasconderebbe le tabelle su cui il ruolo non ha permessi: così una tabella scoperta ma non leggibile da app_worker
// fa fallire l'esportazione invece di sparire. Si esportano le tabelle dello schema public, ordinarie o partizionate,
// con la RLS abilitata (relrowsecurity: una tabella senza RLS non si esporta mai) e una colonna shop_id non cancellata;
// per ognuna le colonne non cancellate in ordine di attnum, meno quelle escluse da redact.ts (exportableColumns, con i
// nomi semplici del catalogo). Le tabelle sono ordinate per nome, confrontando le unità di codice (come il tipo name di
// PostgreSQL). shops non ha shop_id: la riga del negozio va a parte (negozio.csv e negozio.json). La funzione
// `query` è quella della transazione dell'esportazione (withShop in sola lettura e repeatable read: il catalogo fa parte
// della stessa fotografia delle righe); qui non si importa il client del database (00 R-DATI-3).
import { exportableColumns } from './redact';

/** L'interrogazione della transazione: testo SQL ed eventuali valori, righe nel risultato. */
export type ExportQuery = (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;

/** Una tabella da esportare: il nome semplice e le colonne da leggere, in ordine. */
export interface ExportTable {
  name: string;
  columns: string[];
}

const CATALOG_QUERY = `SELECT c.relname::text AS name,
       array_agg(a.attname::text ORDER BY a.attnum) AS columns
  FROM pg_catalog.pg_class AS c
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
 WHERE n.nspname = 'public'
   AND c.relkind IN ('r', 'p')
   AND c.relrowsecurity
   AND EXISTS (SELECT 1
                 FROM pg_catalog.pg_attribute AS s
                WHERE s.attrelid = c.oid AND s.attname = 'shop_id' AND s.attnum > 0 AND NOT s.attisdropped)
 GROUP BY c.relname`;

const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/** Una riga del catalogo come serve qui; altrimenti un errore dal messaggio fisso. */
function catalogRow(row: unknown): { name: string; columns: string[] } {
  const { name, columns } = (row ?? {}) as { name?: unknown; columns?: unknown };
  if (
    typeof name !== 'string' ||
    !Array.isArray(columns) ||
    !columns.every((column): column is string => typeof column === 'string')
  ) {
    throw new Error('Catalogo delle tabelle dell’esportazione non leggibile.');
  }
  return { name, columns };
}

/** Le tabelle da esportare, ordinate per nome, con le colonne esportabili in ordine di attnum. */
export async function exportTables(query: ExportQuery): Promise<ExportTable[]> {
  const result = await query(CATALOG_QUERY);
  return result.rows
    .map(catalogRow)
    .map(({ name, columns }) => ({ name, columns: exportableColumns(name, columns) }))
    .sort((left, right) => compareText(left.name, right.name));
}

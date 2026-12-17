// Accesso al database della fattura elettronica (05 BIL-016, §Tabelle e §Fattura elettronica; 02 §Funzioni di
// piattaforma; note del piano di BIL-T11, decisioni 2, 3, 6 e 15). Le righe di sdi_invoices si leggono e si scrivono
// dentro withShop, nella transazione che riceve chi chiama; le funzioni di piattaforma senza contesto
// (sdi_invoices_pending_status, sdi_invoices_stale, sdi_invoices_without_files, platform_config_get) si chiamano con il
// pool del processo. Il numero
// del documento si prende solo quando la riga nasce davvero: prima un blocco consultivo sul documento, poi la rilettura
// delle sue righe, poi sdi_document_number_next nella stessa transazione (decisione 3). Gli errori fuori da una
// transazione escono come DbError, senza valori (00 §4.2).
import { sql } from 'drizzle-orm';
import type { InvoicingConfig } from '@/server/invoicing/document';
import type { DocumentCustomer, DocumentLine } from '@/server/invoicing/provider';
import { getPool } from './client';
import type { Tx } from './context';
import { toDbError } from './errors';

export type SdiKind = 'invoice' | 'credit_note';
export type SdiStatus = 'queued' | 'sent' | 'accepted' | 'rejected' | 'error';

/** Il documento di una riga: la fattura Stripe (kind invoice) o il rimborso (credit_note). */
export interface SdiDocumentKey {
  kind: SdiKind;
  stripeInvoiceId: string;
  refundId: string | null;
}

export interface SdiRowData {
  id: string;
  shopId: string;
  stripeInvoiceId: string;
  kind: SdiKind;
  refundId: string | null;
  providerId: string | null;
  status: SdiStatus;
  amountCents: number;
  bolloCents: number;
  documentNumber: string;
  documentDate: string;
  stripeInvoiceNumber: string | null;
  lines: DocumentLine[];
  issuedAt: Date | null;
  error: string | null;
  createdAt: Date;
}

const ROW_COLUMNS = sql.raw(`id::text AS "id", shop_id::text AS "shopId", stripe_invoice_id AS "stripeInvoiceId",
  kind AS "kind", refund_id AS "refundId", provider_id AS "providerId", status AS "status",
  amount_cents AS "amountCents", bollo_cents AS "bolloCents", document_number AS "documentNumber",
  document_date::text AS "documentDate", stripe_invoice_number AS "stripeInvoiceNumber", lines AS "lines",
  issued_at AS "issuedAt", error AS "error", created_at AS "createdAt"`);

type RawRow = Omit<SdiRowData, 'issuedAt' | 'createdAt'> & { issuedAt: Date | string | null; createdAt: Date | string };

const toDate = (value: Date | string) => (value instanceof Date ? value : new Date(value));

function rowOf(raw: RawRow): SdiRowData {
  return {
    ...raw,
    issuedAt: raw.issuedAt === null ? null : toDate(raw.issuedAt),
    createdAt: toDate(raw.createdAt),
  };
}

/** La condizione SQL delle righe dello stesso documento. */
function sameDocument(key: SdiDocumentKey) {
  return key.kind === 'invoice'
    ? sql`kind = 'invoice' AND stripe_invoice_id = ${key.stripeInvoiceId}`
    : sql`kind = 'credit_note' AND refund_id = ${key.refundId}`;
}

/** Le righe del documento nel negozio del contesto, dalla più vecchia. */
export async function documentRowsTx(tx: Tx, key: SdiDocumentKey): Promise<SdiRowData[]> {
  const result = await tx.execute<RawRow>(sql`
    SELECT ${ROW_COLUMNS} FROM public.sdi_invoices WHERE ${sameDocument(key)} ORDER BY created_at, id`);
  return result.rows.map(rowOf);
}

/** Una riga per id nel negozio del contesto, o null. */
export async function sdiRowTx(tx: Tx, id: string): Promise<SdiRowData | null> {
  const result = await tx.execute<RawRow>(sql`SELECT ${ROW_COLUMNS} FROM public.sdi_invoices WHERE id = ${id}::uuid`);
  const row = result.rows[0];
  return row === undefined ? null : rowOf(row);
}

/** Il blocco consultivo del documento fino alla fine della transazione (decisione 3). */
async function lockDocumentTx(tx: Tx, key: SdiDocumentKey): Promise<void> {
  const name = key.kind === 'invoice' ? `sdi:invoice:${key.stripeInvoiceId}` : `sdi:credit_note:${key.refundId ?? ''}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${name}, 0))`);
}

/** Il contenuto di una riga nuova, scritto all'inserimento e mai più cambiato. */
export interface NewSdiDocument extends SdiDocumentKey {
  shopId: string;
  amountCents: number;
  bolloCents: number;
  lines: readonly DocumentLine[];
  stripeInvoiceNumber: string | null;
}

export type InsertSdiOutcome =
  { outcome: 'inserted'; row: SdiRowData } | { outcome: 'exists'; row: SdiRowData } | { outcome: 'rejected_only' };

/**
 * Inserisce la riga queued del documento, se non ha già una riga non rejected: con sole righe rejected e senza
 * `reuseNumberOf` non inserisce nulla (rejected_only, decisione 6 e passo 6 di billing.sync). Il numero viene dal
 * contatore dell'anno del giorno di Roma, oppure, per una riemissione, da `reuseNumberOf` (la rejected più recente).
 */
export async function insertSdiDocumentTx(
  tx: Tx,
  document: NewSdiDocument,
  options: { reuseNumberOf?: { documentNumber: string; documentDate: string } } = {},
): Promise<InsertSdiOutcome> {
  await lockDocumentTx(tx, document);
  const rows = await documentRowsTx(tx, document);
  const current = rows.find((row) => row.status !== 'rejected');
  if (current !== undefined) return { outcome: 'exists', row: current };
  if (rows.length > 0 && options.reuseNumberOf === undefined) return { outcome: 'rejected_only' };

  let documentNumber: string;
  let documentDate: string;
  if (options.reuseNumberOf !== undefined) {
    ({ documentNumber, documentDate } = options.reuseNumberOf);
  } else {
    // Prima un blocco consultivo unico per la numerazione, tenuto fino al commit, poi il giorno con l'ora vera
    // (clock_timestamp, non l'inizio della transazione) e il numero: due emissioni a cavallo della mezzanotte non danno
    // un numero più alto con una data più vecchia (correzione 3 della terza revisione di BIL-T11; decisione 2).
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('sdi:numbering', 0))`);
    const day = await tx.execute<{ day: string }>(
      sql`SELECT ((clock_timestamp() AT TIME ZONE 'Europe/Rome')::date)::text AS day`,
    );
    documentDate = day.rows[0]?.day ?? '';
    const next = await tx.execute<{ n: number }>(
      sql`SELECT public.sdi_document_number_next(${Number(documentDate.slice(0, 4))}::int) AS n`,
    );
    documentNumber = String(next.rows[0]?.n);
  }
  const inserted = await tx.execute<RawRow>(sql`
    INSERT INTO public.sdi_invoices
      (shop_id, stripe_invoice_id, kind, refund_id, status, amount_cents, bollo_cents, document_number, document_date,
       stripe_invoice_number, lines)
    VALUES (${document.shopId}::uuid, ${document.stripeInvoiceId}, ${document.kind}, ${document.refundId}, 'queued',
            ${document.amountCents}, ${document.bolloCents}, ${documentNumber}, ${documentDate}::date,
            ${document.stripeInvoiceNumber}, ${JSON.stringify(document.lines)}::jsonb)
    ON CONFLICT DO NOTHING
    RETURNING ${ROW_COLUMNS}`);
  const row = inserted.rows[0];
  if (row !== undefined) return { outcome: 'inserted', row: rowOf(row) };
  const again = (await documentRowsTx(tx, document)).find((item) => item.status !== 'rejected');
  if (again === undefined) throw new Error('sdi_invoices: riga non inserita e non trovata.');
  return { outcome: 'exists', row: again };
}

/** La fattura della piattaforma già emessa (sent o accepted) per la fattura Stripe, o null. */
export async function issuedInvoiceTx(
  tx: Tx,
  stripeInvoiceId: string,
): Promise<{ documentNumber: string; documentDate: string } | null> {
  const result = await tx.execute<{ documentNumber: string; documentDate: string }>(sql`
    SELECT document_number AS "documentNumber", document_date::text AS "documentDate"
      FROM public.sdi_invoices
     WHERE kind = 'invoice' AND stripe_invoice_id = ${stripeInvoiceId} AND status IN ('sent', 'accepted')
     ORDER BY created_at DESC, id DESC
     LIMIT 1`);
  return result.rows[0] ?? null;
}

/** Vero se il rimborso ha una nota di credito non rejected. */
export async function hasCreditNoteTx(tx: Tx, refundId: string): Promise<boolean> {
  const result = await tx.execute<{ found: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM public.sdi_invoices WHERE kind = 'credit_note' AND refund_id = ${refundId} AND status <> 'rejected'
    ) AS found`);
  return result.rows[0]?.found === true;
}

/** Il passo 4 di invoicing.sdi: provider_id, sent, issued_at, error nullo. */
export async function markSdiIssuedTx(tx: Tx, id: string, providerId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE public.sdi_invoices
       SET provider_id = ${providerId}, status = 'sent', issued_at = now(), error = NULL
     WHERE id = ${id}::uuid`);
}

/** Il passo 5 di invoicing.sdi: status error con il codice dell'errore. */
export async function markSdiErrorTx(tx: Tx, id: string, code: string): Promise<void> {
  await tx.execute(sql`UPDATE public.sdi_invoices SET status = 'error', error = ${code} WHERE id = ${id}::uuid`);
}

/** invoicing.pollStatus: lo stato letto dal fornitore (accepted o rejected, con il motivo in error). */
export async function markSdiStatusTx(tx: Tx, id: string, status: 'accepted' | 'rejected', reason: string | null) {
  await tx.execute(sql`
    UPDATE public.sdi_invoices SET status = ${status}, error = ${reason} WHERE id = ${id}::uuid AND status = 'sent'`);
}

/** I dati fiscali del negozio del contesto come cessionario del documento (BIL-017). */
export async function shopCustomerTx(tx: Tx, shopId: string): Promise<DocumentCustomer> {
  const result = await tx.execute<{
    legal_name: string | null;
    vat_number: string | null;
    tax_code: string | null;
    sdi_code: string | null;
    pec: string | null;
    address: { street?: string; zip?: string; city?: string; province?: string } | null;
  }>(sql`SELECT legal_name, vat_number, tax_code, sdi_code, pec, address FROM public.shops WHERE id = ${shopId}::uuid`);
  const row = result.rows[0];
  if (row === undefined) throw new Error('Negozio non trovato nel suo contesto.');
  return {
    legalName: row.legal_name ?? '',
    vatNumber: row.vat_number,
    taxCode: row.tax_code,
    sdiCode: row.sdi_code,
    pec: row.pec,
    street: row.address?.street ?? '',
    zip: row.address?.zip ?? '',
    city: row.address?.city ?? '',
    province: row.address?.province ?? '',
  };
}

/** Il cliente Stripe del negozio del contesto, o null (riemissione: il cliente della fattura deve essere questo). */
export async function shopStripeCustomerTx(tx: Tx, shopId: string): Promise<string | null> {
  const result = await tx.execute<{ customer: string | null }>(
    sql`SELECT stripe_customer_id AS customer FROM public.subscriptions WHERE shop_id = ${shopId}::uuid`,
  );
  return result.rows[0]?.customer ?? null;
}

const INVOICING_KEYS = ['invoicing.regime', 'invoicing.bolloThresholdCents', 'invoicing.bolloCents'];

function configOf(rows: readonly { key: string; value: unknown }[]): InvoicingConfig {
  const values = new Map(rows.map((row) => [row.key, row.value]));
  const regime = values.get('invoicing.regime');
  const threshold = Number(values.get('invoicing.bolloThresholdCents'));
  const bollo = Number(values.get('invoicing.bolloCents'));
  if (typeof regime !== 'string' || !Number.isInteger(threshold) || !Number.isInteger(bollo) || bollo < 0) {
    throw new Error('platform_config: valori invoicing.* mancanti o non validi.');
  }
  return { regime, bolloThresholdCents: threshold, bolloCents: bollo };
}

/** I valori invoicing.* di platform_config (platform_config_get, U e W), fuori da una transazione. */
export async function invoicingConfig(): Promise<InvoicingConfig> {
  try {
    const result = await getPool().query<{ key: string; value: unknown }>(
      'SELECT key, value FROM public.platform_config_get() WHERE key = ANY($1::text[])',
      [INVOICING_KEYS],
    );
    return configOf(result.rows);
  } catch (error) {
    throw toDbError(error);
  }
}

/** I valori invoicing.* di platform_config nella transazione di chi chiama. */
export async function invoicingConfigTx(tx: Tx): Promise<InvoicingConfig> {
  const result = await tx.execute<{ key: string; value: unknown }>(sql`
    SELECT key, value FROM public.platform_config_get()
     WHERE key IN ('invoicing.regime', 'invoicing.bolloThresholdCents', 'invoicing.bolloCents')`);
  return configOf(result.rows);
}

/** Una riga di sdi_invoices_pending_status. */
export interface PendingSdiRow {
  id: string;
  shopId: string;
  status: 'sent' | 'queued';
  providerId: string | null;
  stripeInvoiceId: string;
  kind: SdiKind;
  refundId: string | null;
  documentNumber: string;
}

/** sdi_invoices_pending_status(): le righe sent e le queued più vecchie di 15 minuti di tutti i negozi (W). */
export async function pendingSdiRows(): Promise<PendingSdiRow[]> {
  try {
    const result = await getPool().query<PendingSdiRow>(
      `SELECT id::text AS "id", shop_id::text AS "shopId", status, provider_id AS "providerId",
              stripe_invoice_id AS "stripeInvoiceId", kind, refund_id AS "refundId",
              document_number AS "documentNumber"
         FROM public.sdi_invoices_pending_status()`,
    );
    return result.rows;
  } catch (error) {
    throw toDbError(error);
  }
}

/** sdi_invoices_stale(giorni): gli id delle righe error e rejected da segnalare (U, W). */
export async function staleSdiRowIds(days: number): Promise<string[]> {
  try {
    const result = await getPool().query<{ id: string }>(
      'SELECT id::text AS id FROM public.sdi_invoices_stale($1::int)',
      [days],
    );
    return result.rows.map((row) => row.id);
  } catch (error) {
    throw toDbError(error);
  }
}

/** Una riga di sdi_invoices_without_files: un documento emesso senza i file salvati (piano rivisto, R4). */
export interface SdiRowWithoutFiles {
  id: string;
  shopId: string;
  providerId: string;
  kind: SdiKind;
  documentNumber: string;
  documentDate: string;
}

/** sdi_invoices_without_files(giorni): le righe sent e accepted senza file dei negozi non is_test (W). */
export async function sdiRowsWithoutFiles(days: number): Promise<SdiRowWithoutFiles[]> {
  try {
    const result = await getPool().query<SdiRowWithoutFiles>(
      `SELECT id::text AS "id", shop_id::text AS "shopId", provider_id AS "providerId", kind,
              document_number AS "documentNumber", document_date::text AS "documentDate"
         FROM public.sdi_invoices_without_files($1::int)`,
      [days],
    );
    return result.rows;
  } catch (error) {
    throw toDbError(error);
  }
}

/** Segna files_saved_at della riga, se non è già segnato (il trigger lo lascia scrivere una volta sola). */
export async function markSdiFilesSavedTx(tx: Tx, id: string): Promise<void> {
  await tx.execute(sql`
    UPDATE public.sdi_invoices SET files_saved_at = now() WHERE id = ${id}::uuid AND files_saved_at IS NULL`);
}

/** Una riga dell'elenco della pagina /fatture. */
export interface ShopInvoiceRow {
  id: string;
  kind: SdiKind;
  status: 'sent' | 'accepted';
  amountCents: number;
  documentNumber: string;
  /** La data del documento, AAAA-MM-GG: quella mostrata dalla pagina (piano rivisto di BIL-T11, R11). */
  documentDate: string;
  issuedAt: Date | null;
}

/** Le fatture e le note di credito emesse (sent, accepted) del negozio del contesto, dalla più recente (issued_at). */
export async function shopInvoicesTx(tx: Tx): Promise<ShopInvoiceRow[]> {
  const result = await tx.execute<Omit<ShopInvoiceRow, 'issuedAt'> & { issuedAt: Date | string | null }>(sql`
    SELECT id::text AS "id", kind AS "kind", status AS "status", amount_cents AS "amountCents",
           document_number AS "documentNumber", document_date::text AS "documentDate", issued_at AS "issuedAt"
      FROM public.sdi_invoices
     WHERE status IN ('sent', 'accepted')
     ORDER BY issued_at DESC NULLS LAST, created_at DESC, id DESC`);
  return result.rows.map((row) => ({ ...row, issuedAt: row.issuedAt === null ? null : toDate(row.issuedAt) }));
}

/** Il documento da scaricare: una riga sent o accepted del negozio del contesto (un tipo letterale, per execute). */
export type DownloadableInvoice = {
  id: string;
  providerId: string | null;
  kind: SdiKind;
  documentNumber: string;
  documentDate: string;
  filesSaved: boolean;
};

/** La riga sent o accepted del negozio del contesto, per il download; null altrimenti. */
export async function downloadableInvoiceTx(tx: Tx, id: string): Promise<DownloadableInvoice | null> {
  const result = await tx.execute<DownloadableInvoice>(sql`
    SELECT id::text AS "id", provider_id AS "providerId", kind AS "kind", document_number AS "documentNumber",
           document_date::text AS "documentDate", files_saved_at IS NOT NULL AS "filesSaved"
      FROM public.sdi_invoices
     WHERE id = ${id}::uuid AND status IN ('sent', 'accepted')`);
  return result.rows[0] ?? null;
}

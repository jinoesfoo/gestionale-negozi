// Aiuti dei test per la fattura elettronica (05 BIL-016, §Tabelle; note del piano di BIL-T11, decisioni 2, 7 e 10):
// righe di sdi_invoices scritte e lette con il proprietario dei test, l'archivio issued_invoices_archive e il contatore
// dei numeri dei documenti, sdi_document_counters. Le colonne di sdi_invoices sono quelle di §Tabelle più
// document_number, document_date (decisione 2), stripe_invoice_number e lines (le righe del documento scritte
// all'inserimento, correzione di dettaglio della fase test di BIL-T11, annotata in 05). Il proprietario scrive anche le
// colonne che i ruoli di runtime non possono aggiornare, tranne quelle che il trigger append_only_guard protegge: per
// spostare il tempo si retrodata created_at (00 §5), che il trigger non protegge. Le date dei documenti si leggono come
// testo (AAAA-MM-GG), così il fuso del processo non le sposta.
import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

type Client = Pool | PoolClient;

export type SdiStatus = 'queued' | 'sent' | 'accepted' | 'rejected' | 'error';
export type SdiKind = 'invoice' | 'credit_note';

export interface SdiLine {
  description: string;
  amountCents: number;
}

export interface SdiRowInput {
  shopId: string;
  stripeInvoiceId: string;
  kind?: SdiKind;
  refundId?: string | null;
  providerId?: string | null;
  status?: SdiStatus;
  amountCents?: number;
  bolloCents?: number;
  documentNumber?: string;
  documentDate?: string;
  stripeInvoiceNumber?: string | null;
  lines?: readonly SdiLine[];
  issuedAt?: Date | null;
  error?: string | null;
  /** created_at = now() meno tanti minuti (00 §5); senza, now(). */
  createdMinutesAgo?: number;
  /**
   * files_saved_at (piano rivisto di BIL-T11, R4): solo se dato, così le prove che non lo usano non dipendono dalla
   * colonna.
   */
  filesSavedAt?: Date;
}

export interface SdiRow {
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
  lines: SdiLine[];
  issuedAt: Date | null;
  error: string | null;
  createdAt: Date;
}

export interface ArchiveRow {
  id: string;
  sourceShopId: string;
  shopLegalName: string | null;
  shopVatNumber: string | null;
  shopTaxCode: string | null;
  stripeInvoiceId: string;
  kind: SdiKind;
  refundId: string | null;
  providerId: string | null;
  status: SdiStatus;
  amountCents: number;
  bolloCents: number;
  documentNumber: string;
  documentDate: string;
  issuedAt: Date | null;
  archivedAt: Date;
}

/**
 * Un numero di documento dei test, unico fra i file e fra le esecuzioni: le righe scritte dai test non usano il contatore
 * e non devono scontrarsi con l'indice unico su (anno, numero) delle righe non rejected.
 */
export function testDocumentNumber(): string {
  return `T${randomBytes(6).toString('hex')}`;
}

/** Il giorno di oggi a Roma, AAAA-MM-GG (il giorno dei documenti, decisione 2). */
export function romeToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Rome',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

const SDI_COLUMNS = `id::text AS id, shop_id::text AS "shopId", stripe_invoice_id AS "stripeInvoiceId", kind,
  refund_id AS "refundId", provider_id AS "providerId", status, amount_cents AS "amountCents",
  bollo_cents AS "bolloCents", document_number AS "documentNumber", document_date::text AS "documentDate",
  stripe_invoice_number AS "stripeInvoiceNumber", lines, issued_at AS "issuedAt", error, created_at AS "createdAt"`;

/** Inserisce una riga di sdi_invoices con il client dato (di norma il proprietario) e la restituisce. */
export async function insertSdiInvoice(client: Client, input: SdiRowInput): Promise<SdiRow> {
  const kind = input.kind ?? 'invoice';
  const amountCents = input.amountCents ?? 4900;
  const lines = input.lines ?? [{ description: 'Abbonamento', amountCents }];
  const result = await client.query<SdiRow>(
    `INSERT INTO public.sdi_invoices
       (shop_id, stripe_invoice_id, kind, refund_id, provider_id, status, amount_cents, bollo_cents, document_number,
        document_date, stripe_invoice_number, lines, issued_at, error, created_at)
     VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11, $12::jsonb, $13, $14,
             now() - make_interval(mins => $15::int))
     RETURNING ${SDI_COLUMNS}`,
    [
      input.shopId,
      input.stripeInvoiceId,
      kind,
      input.refundId ?? null,
      input.providerId ?? null,
      input.status ?? 'queued',
      amountCents,
      input.bolloCents ?? 0,
      input.documentNumber ?? testDocumentNumber(),
      input.documentDate ?? romeToday(),
      input.stripeInvoiceNumber ?? null,
      JSON.stringify(lines),
      input.issuedAt ?? null,
      input.error ?? null,
      input.createdMinutesAgo ?? 0,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('Riga di sdi_invoices non inserita.');
  if (input.filesSavedAt !== undefined) {
    await client.query('UPDATE public.sdi_invoices SET files_saved_at = $2 WHERE id = $1::uuid', [
      row.id,
      input.filesSavedAt,
    ]);
  }
  return row;
}

/** files_saved_at della riga (piano rivisto di BIL-T11, R4), o undefined se la riga non c'è. */
export async function filesSavedAtOf(client: Client, id: string): Promise<Date | null | undefined> {
  const result = await client.query<{ files_saved_at: Date | null }>(
    'SELECT files_saved_at FROM public.sdi_invoices WHERE id = $1::uuid',
    [id],
  );
  return result.rows[0]?.files_saved_at;
}

/** Le righe di sdi_invoices del negozio, dalla più vecchia (created_at, poi id). */
export async function sdiInvoicesOf(client: Client, shopId: string): Promise<SdiRow[]> {
  const result = await client.query<SdiRow>(
    `SELECT ${SDI_COLUMNS} FROM public.sdi_invoices WHERE shop_id = $1::uuid ORDER BY created_at, id`,
    [shopId],
  );
  return result.rows;
}

/** Una riga di sdi_invoices per id, o undefined. */
export async function sdiInvoiceById(client: Client, id: string): Promise<SdiRow | undefined> {
  const result = await client.query<SdiRow>(`SELECT ${SDI_COLUMNS} FROM public.sdi_invoices WHERE id = $1::uuid`, [id]);
  return result.rows[0];
}

/** Porta una riga a uno stato (colonne di stato tecnico: il trigger le lascia cambiare), con provider_id se dato. */
export async function setSdiStatus(
  owner: Pool,
  id: string,
  status: SdiStatus,
  options: { providerId?: string; error?: string | null; issuedAt?: Date | null } = {},
): Promise<void> {
  await owner.query(
    `UPDATE public.sdi_invoices
        SET status = $2,
            provider_id = coalesce(provider_id, $3),
            error = CASE WHEN $5::boolean THEN $4 ELSE error END,
            issued_at = CASE WHEN $7::boolean THEN $6 ELSE issued_at END
      WHERE id = $1::uuid`,
    [
      id,
      status,
      options.providerId ?? null,
      options.error ?? null,
      options.error !== undefined,
      options.issuedAt ?? null,
      options.issuedAt !== undefined,
    ],
  );
}

/** Retrodata created_at della riga di tanti minuti (00 §5). */
export async function backdateSdiInvoice(owner: Pool, id: string, minutes: number): Promise<void> {
  await owner.query(
    'UPDATE public.sdi_invoices SET created_at = now() - make_interval(mins => $2::int) WHERE id = $1::uuid',
    [id, minutes],
  );
}

/** Le righe dell'archivio con source_shop_id del negozio, dalla più vecchia (id). */
export async function archivedInvoicesOf(client: Client, sourceShopId: string): Promise<ArchiveRow[]> {
  const result = await client.query<ArchiveRow>(
    `SELECT id::text AS id, source_shop_id::text AS "sourceShopId", shop_legal_name AS "shopLegalName",
            shop_vat_number AS "shopVatNumber", shop_tax_code AS "shopTaxCode", stripe_invoice_id AS "stripeInvoiceId",
            kind, refund_id AS "refundId", provider_id AS "providerId", status, amount_cents AS "amountCents",
            bollo_cents AS "bolloCents", document_number AS "documentNumber", document_date::text AS "documentDate",
            issued_at AS "issuedAt", archived_at AS "archivedAt"
       FROM public.issued_invoices_archive WHERE source_shop_id = $1::uuid ORDER BY id`,
    [sourceShopId],
  );
  return result.rows;
}

/** L'ultimo numero del contatore dell'anno, o null se l'anno non ha ancora una riga. */
export async function lastDocumentNumber(client: Client, year: number): Promise<number | null> {
  const result = await client.query<{ last_number: number }>(
    'SELECT last_number FROM public.sdi_document_counters WHERE year = $1::int',
    [year],
  );
  return result.rows[0]?.last_number ?? null;
}

// La fattura elettronica della piattaforma ai negozi (05 BIL-016, §Tabelle; 00 R-DATI-9; note del piano di BIL-T11,
// decisione 2, e correzione di dettaglio 1 della fase test):
// - sdi_invoices: tabella di negozio, solo in aggiunta. Importo, bollo, righe, numero e data del documento e numero
//   della fattura Stripe si scrivono all'inserimento e non cambiano più; cambiano solo le colonne di stato tecnico
//   (provider_id una volta sola, status, issued_at, error) e, dal piano rivisto, files_saved_at (una volta sola: PDF e
//   XML salvati nell'archivio della piattaforma, R4). I due indici unici parziali tengono un solo documento non
//   rejected per fattura Stripe e per rimborso; quello sul numero del documento per anno sta nella migrazione scritta a
//   mano, perché è su un'espressione.
// - issued_invoices_archive: tabella di piattaforma, senza shop_id (non è una tabella di negozio, e purge_shop non la
//   svuota), scritta solo da purge_shop; anche lei solo in aggiunta.
// - sdi_document_counters: il contatore annuo dei numeri dei documenti, una sola serie per fatture e note di credito,
//   letto e scritto solo da sdi_document_number_next.
// RLS, policy, permessi, trigger e funzioni stanno nella migrazione scritta a mano (00 §6).
import { sql } from 'drizzle-orm';
import { check, date, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { shops } from './shops';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/** Una riga del documento: descrizione e importo in centesimi (anche negativo, bollo compreso). */
export interface SdiDocumentLine {
  description: string;
  amountCents: number;
}

export const sdiInvoices = pgTable(
  'sdi_invoices',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    shopId: uuid('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    stripeInvoiceId: text('stripe_invoice_id').notNull(),
    kind: text('kind').notNull(),
    refundId: text('refund_id'),
    providerId: text('provider_id'),
    status: text('status').notNull().default('queued'),
    amountCents: integer('amount_cents').notNull(),
    bolloCents: integer('bollo_cents').notNull(),
    documentNumber: text('document_number').notNull(),
    documentDate: date('document_date').notNull(),
    stripeInvoiceNumber: text('stripe_invoice_number'),
    lines: jsonb('lines').$type<SdiDocumentLine[]>().notNull(),
    issuedAt: timestamptz('issued_at'),
    error: text('error'),
    /** Quando PDF e XML del documento sono stati salvati nell'archivio (piano rivisto di BIL-T11, R4). */
    filesSavedAt: timestamptz('files_saved_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    check('sdi_invoices_kind_check', sql`${table.kind} IN ('invoice', 'credit_note')`),
    check('sdi_invoices_status_check', sql`${table.status} IN ('queued', 'sent', 'accepted', 'rejected', 'error')`),
    check('sdi_invoices_refund_check', sql`(${table.kind} = 'credit_note') = (${table.refundId} IS NOT NULL)`),
    check('sdi_invoices_bollo_check', sql`${table.bolloCents} >= 0`),
    uniqueIndex('sdi_invoices_invoice_uniq')
      .on(table.stripeInvoiceId)
      .where(sql`${table.kind} = 'invoice' AND ${table.status} <> 'rejected'`),
    uniqueIndex('sdi_invoices_refund_uniq')
      .on(table.refundId)
      .where(sql`${table.kind} = 'credit_note' AND ${table.status} <> 'rejected'`),
  ],
);

export const issuedInvoicesArchive = pgTable(
  'issued_invoices_archive',
  {
    /** L'id originale della riga di sdi_invoices. */
    id: uuid('id').primaryKey(),
    /** Il negozio cancellato, senza chiave esterna: la colonna non si chiama shop_id di proposito (05 §Tabelle). */
    sourceShopId: uuid('source_shop_id').notNull(),
    shopLegalName: text('shop_legal_name'),
    shopVatNumber: text('shop_vat_number'),
    shopTaxCode: text('shop_tax_code'),
    stripeInvoiceId: text('stripe_invoice_id').notNull(),
    kind: text('kind').notNull(),
    refundId: text('refund_id'),
    providerId: text('provider_id'),
    status: text('status').notNull(),
    amountCents: integer('amount_cents').notNull(),
    bolloCents: integer('bollo_cents').notNull(),
    documentNumber: text('document_number').notNull(),
    documentDate: date('document_date').notNull(),
    issuedAt: timestamptz('issued_at'),
    archivedAt: timestamptz('archived_at').notNull().defaultNow(),
  },
  (table) => [
    check('issued_invoices_archive_kind_check', sql`${table.kind} IN ('invoice', 'credit_note')`),
    check('issued_invoices_archive_status_check', sql`${table.status} IN ('sent', 'accepted', 'rejected')`),
  ],
);

export const sdiDocumentCounters = pgTable('sdi_document_counters', {
  year: integer('year').primaryKey(),
  lastNumber: integer('last_number').notNull().default(0),
});

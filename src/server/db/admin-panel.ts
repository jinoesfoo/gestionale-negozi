// Le letture del pannello amministratore (07 ADM-004, ADM-006, ADM-014 e §Letture e scritture; 02, righe 155-158;
// ADM-T03, nota (4) del piano e note (a) e (k) della fase test, 17/12/2026). Ogni lettura chiama la sua funzione di
// piattaforma dentro withUser(adminId): app.user_id è l'amministratore e app.shop_id è vuoto, come chiedono le funzioni
// admin_*, che rifiutano con 42501 chi non è un amministratore attivo. Gli errori del database escono da withUser come
// DbError, senza valori (00 §4.2). Le date tornano come Date: tx.execute di Drizzle restituisce i timestamptz come testo,
// e admin_shop_summary come stringhe ISO 8601 dentro il jsonb; la data del documento resta il testo AAAA-MM-GG.
import { sql } from 'drizzle-orm';
import type { ShopBillingStatus } from '@/server/billing/state';
import { withUser } from './context';
import type { ShopAddress, ShopModuleSource } from './schema';
import type { SdiKind, SdiStatus } from './sdi-invoices';

/** Paginazione delle letture: le funzioni portano `limit` fra 1 e 200 (assente: 50) e un `offset` negativo a 0. */
export interface AdminPageOptions {
  limit?: number | null;
  offset?: number | null;
}

/** Una riga dell'elenco dei negozi (admin_list_shops). */
export interface AdminShopRow {
  id: string;
  name: string;
  subdomain: string;
  vatNumber: string | null;
  status: ShopBillingStatus;
  isTest: boolean;
  planCode: string | null;
  /** I codici dei moduli attivi (MOD-002), in ordine; nessuno per un negozio closed. */
  activeModules: string[];
  /** GREATEST(created_at, last_activity_at, reopened_at). */
  lastActivityAt: Date;
  createdAt: Date;
  closedAt: Date | null;
  /** Dati fiscali completi secondo BIL-017 (isFiscalDataComplete). */
  fiscalComplete: boolean;
}

/** I dati del negozio nel dettaglio (admin_shop_summary, parte shop). */
export interface AdminShopDetails {
  id: string;
  name: string;
  subdomain: string;
  status: ShopBillingStatus;
  isTest: boolean;
  createdAt: Date;
  lastActivityAt: Date;
  closedAt: Date | null;
  reopenedAt: Date | null;
  /** Fin quando il negozio closed si può riaprire (closed_at + closedRetentionDays), null se non è riapribile. */
  reopenUntil: Date | null;
  purgeRequestedAt: Date | null;
  legalName: string | null;
  vatNumber: string | null;
  taxCode: string | null;
  sdiCode: string | null;
  pec: string | null;
  address: ShopAddress | null;
  fiscalComplete: boolean;
  /** Il numero dei titolari attivi. */
  activeOwners: number;
  /** Vero se il negozio ha un invito con ruolo owner, anche scaduto. */
  hasOwnerInvite: boolean;
}

/** Lo stato dei pagamenti nel dettaglio (admin_shop_summary, parte billing). */
export interface AdminShopBilling {
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  stripeStatus: string | null;
  planCode: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  lastPaidAt: Date | null;
  lastPaymentFailedAt: Date | null;
  graceStartedAt: Date | null;
  /** I giorni di tolleranza rimasti, solo per un negozio payment_failed (giorni di calendario di Roma, mai negativi). */
  graceDaysLeft: number | null;
  suspendedAt: Date | null;
  /** Le contestazioni aperte (ADM-006). */
  openDisputes: number;
}

/** Una riga di shop_modules del negozio nel dettaglio. */
export interface AdminShopModule {
  id: string;
  code: string;
  source: ShopModuleSource;
  startsAt: Date;
  endsAt: Date | null;
  /** Attiva secondo MOD-002 e MOD-006 (nessuna in un negozio closed). */
  active: boolean;
}

/** Una riga di sdi_invoices del negozio nel dettaglio (le ultime 50). */
export interface AdminShopInvoice {
  id: string;
  kind: SdiKind;
  stripeInvoiceId: string;
  refundId: string | null;
  documentNumber: string;
  /** AAAA-MM-GG. */
  documentDate: string;
  amountCents: number;
  status: SdiStatus;
  error: string | null;
  issuedAt: Date | null;
  createdAt: Date;
}

/** Il dettaglio di un negozio per il pannello (admin_shop_summary): solo metadati. */
export interface AdminShopSummary {
  shop: AdminShopDetails;
  billing: AdminShopBilling;
  modules: AdminShopModule[];
  invoices: AdminShopInvoice[];
}

/** Una riga dell'elenco delle fatture elettroniche (admin_list_sdi_invoices). */
export interface AdminSdiInvoiceRow {
  id: string;
  shopId: string;
  shopName: string;
  shopSubdomain: string;
  stripeInvoiceId: string;
  kind: SdiKind;
  refundId: string | null;
  amountCents: number;
  status: SdiStatus;
  error: string | null;
  documentNumber: string;
  /** AAAA-MM-GG. */
  documentDate: string;
  issuedAt: Date | null;
  createdAt: Date;
  /** Vero per una riga rejected il cui documento ha già una riga non rejected. */
  reissued: boolean;
}

/** Una riga dell'archivio delle fatture dei negozi cancellati (admin_list_archived_invoices). */
export interface ArchivedInvoiceRow {
  id: string;
  sourceShopId: string;
  shopLegalName: string | null;
  shopVatNumber: string | null;
  shopTaxCode: string | null;
  stripeInvoiceId: string;
  kind: SdiKind;
  refundId: string | null;
  providerId: string | null;
  status: 'sent' | 'accepted' | 'rejected';
  amountCents: number;
  bolloCents: number;
  documentNumber: string;
  /** AAAA-MM-GG. */
  documentDate: string;
  issuedAt: Date | null;
  archivedAt: Date;
}

/** La forma in cui arriva dal database: le date come testo. */
type Wire<T> = {
  [K in keyof T]: T[K] extends Date ? Date | string : T[K] extends Date | null ? Date | string | null : T[K];
};

const toDate = (value: Date | string): Date => (value instanceof Date ? value : new Date(value));
const toDateOrNull = (value: Date | string | null): Date | null => (value === null ? null : toDate(value));

/** Il limite e l'offset come parametri della funzione (null: il valore predefinito della funzione). */
function pageParams(options: AdminPageOptions) {
  return { limit: options.limit ?? null, offset: options.offset ?? null };
}

/** admin_list_shops: i negozi dal più recente, con la ricerca su nome, sottodominio e P.IVA (ADM-004). */
export async function listShops(
  adminId: string,
  options: AdminPageOptions & { search?: string | null } = {},
): Promise<AdminShopRow[]> {
  const { limit, offset } = pageParams(options);
  return withUser(adminId, async (tx) => {
    const result = await tx.execute<Wire<AdminShopRow>>(sql`
      SELECT id::text AS "id", name AS "name", subdomain AS "subdomain", vat_number AS "vatNumber",
             status AS "status", is_test AS "isTest", plan_code AS "planCode", active_modules AS "activeModules",
             last_activity_at AS "lastActivityAt", created_at AS "createdAt", closed_at AS "closedAt",
             fiscal_complete AS "fiscalComplete"
        FROM public.admin_list_shops(${options.search ?? null}::text, ${limit}::int, ${offset}::int)`);
    return result.rows.map((row) => ({
      ...row,
      lastActivityAt: toDate(row.lastActivityAt),
      createdAt: toDate(row.createdAt),
      closedAt: toDateOrNull(row.closedAt),
    }));
  });
}

/** Il jsonb di admin_shop_summary, con le date come stringhe ISO 8601. */
type WireSummary = {
  shop: Wire<AdminShopDetails>;
  billing: Wire<AdminShopBilling>;
  modules: Wire<AdminShopModule>[];
  invoices: Wire<AdminShopInvoice>[];
};

function summaryOf(raw: WireSummary): AdminShopSummary {
  const { shop, billing } = raw;
  return {
    shop: {
      ...shop,
      createdAt: toDate(shop.createdAt),
      lastActivityAt: toDate(shop.lastActivityAt),
      closedAt: toDateOrNull(shop.closedAt),
      reopenedAt: toDateOrNull(shop.reopenedAt),
      reopenUntil: toDateOrNull(shop.reopenUntil),
      purgeRequestedAt: toDateOrNull(shop.purgeRequestedAt),
    },
    billing: {
      ...billing,
      currentPeriodEnd: toDateOrNull(billing.currentPeriodEnd),
      lastPaidAt: toDateOrNull(billing.lastPaidAt),
      lastPaymentFailedAt: toDateOrNull(billing.lastPaymentFailedAt),
      graceStartedAt: toDateOrNull(billing.graceStartedAt),
      suspendedAt: toDateOrNull(billing.suspendedAt),
    },
    modules: raw.modules.map((module) => ({
      ...module,
      startsAt: toDate(module.startsAt),
      endsAt: toDateOrNull(module.endsAt),
    })),
    invoices: raw.invoices.map((invoice) => ({
      ...invoice,
      issuedAt: toDateOrNull(invoice.issuedAt),
      createdAt: toDate(invoice.createdAt),
    })),
  };
}

/** admin_shop_summary: il dettaglio del negozio (ADM-004, ADM-006), oppure null per un negozio sconosciuto. */
export async function shopSummary(adminId: string, shopId: string): Promise<AdminShopSummary | null> {
  return withUser(adminId, async (tx) => {
    const result = await tx.execute<{ summary: WireSummary | null }>(
      sql`SELECT public.admin_shop_summary(${shopId}::uuid) AS "summary"`,
    );
    const raw = result.rows[0]?.summary ?? null;
    return raw === null ? null : summaryOf(raw);
  });
}

/** admin_list_sdi_invoices: le fatture elettroniche di tutti i negozi, dalla più recente, per stato (ADM-014). */
export async function listSdiInvoices(
  adminId: string,
  options: AdminPageOptions & { status?: SdiStatus | null } = {},
): Promise<AdminSdiInvoiceRow[]> {
  const { limit, offset } = pageParams(options);
  return withUser(adminId, async (tx) => {
    const result = await tx.execute<Wire<AdminSdiInvoiceRow>>(sql`
      SELECT id::text AS "id", shop_id::text AS "shopId", shop_name AS "shopName", shop_subdomain AS "shopSubdomain",
             stripe_invoice_id AS "stripeInvoiceId", kind AS "kind", refund_id AS "refundId",
             amount_cents AS "amountCents", status AS "status", error AS "error", document_number AS "documentNumber",
             to_char(document_date, 'YYYY-MM-DD') AS "documentDate", issued_at AS "issuedAt",
             created_at AS "createdAt", reissued AS "reissued"
        FROM public.admin_list_sdi_invoices(${options.status ?? null}::text, ${limit}::int, ${offset}::int)`);
    return result.rows.map((row) => ({
      ...row,
      issuedAt: toDateOrNull(row.issuedAt),
      createdAt: toDate(row.createdAt),
    }));
  });
}

/** admin_list_archived_invoices: le fatture archiviate dei negozi cancellati, con la ricerca (BIL-013, ADM-014). */
export async function listArchivedInvoices(
  adminId: string,
  options: AdminPageOptions & { search?: string | null } = {},
): Promise<ArchivedInvoiceRow[]> {
  const { limit, offset } = pageParams(options);
  return withUser(adminId, async (tx) => {
    const result = await tx.execute<Wire<ArchivedInvoiceRow>>(sql`
      SELECT id::text AS "id", source_shop_id::text AS "sourceShopId", shop_legal_name AS "shopLegalName",
             shop_vat_number AS "shopVatNumber", shop_tax_code AS "shopTaxCode",
             stripe_invoice_id AS "stripeInvoiceId", kind AS "kind", refund_id AS "refundId",
             provider_id AS "providerId", status AS "status", amount_cents AS "amountCents",
             bollo_cents AS "bolloCents", document_number AS "documentNumber",
             to_char(document_date, 'YYYY-MM-DD') AS "documentDate", issued_at AS "issuedAt",
             archived_at AS "archivedAt"
        FROM public.admin_list_archived_invoices(${options.search ?? null}::text, ${limit}::int, ${offset}::int)`);
    return result.rows.map((row) => ({
      ...row,
      issuedAt: toDateOrNull(row.issuedAt),
      archivedAt: toDate(row.archivedAt),
    }));
  });
}

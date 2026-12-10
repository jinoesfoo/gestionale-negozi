// Le letture e le scritture del database per le route e le pagine di fatturazione del gestionale (05 §Endpoint;
// BIL-T06). Tutte ricevono la transazione di withShop del negozio (R-DATI-3): le righe di shops, subscriptions,
// shop_modules, memberships e terms_acceptances si vedono solo nel contesto del negozio (RLS).
// - billingCustomerForShop e billingAttachCheckout chiamano le funzioni di piattaforma di BIL-T02 (02): la prima blocca
//   la riga del negozio (e quella di subscriptions) e restituisce il cliente Stripe salvato; la seconda salva cliente e
//   sessione di Checkout. Con il blocco, due modifiche contemporanee dello stesso negozio vanno una dopo l'altra.
// - ownerAcceptedTerms è la regola delle condizioni accettate di 03 (passo 4) e 08 OPS-048: una membership oggi owner e
//   attiva ha accettato la versione corrente.
// - SQL esplicito con nomi qualificati; gli identificativi di Better Auth tra virgolette (00 §6).
import { sql } from 'drizzle-orm';
import type { Tx } from './context';

/** Il cliente Stripe del negozio, con la riga bloccata fino alla fine della transazione (null se non c'è). */
export async function billingCustomerForShop(tx: Tx, shopId: string): Promise<string | null> {
  const result = await tx.execute<{ customer: string | null }>(
    sql`SELECT public.billing_customer_for_shop(${shopId}::uuid) AS customer`,
  );
  return result.rows[0]?.customer ?? null;
}

/** Salva il cliente Stripe e la sessione di Checkout aperta del negozio (billing_attach_checkout, 02). */
export async function billingAttachCheckout(
  tx: Tx,
  shopId: string,
  customerId: string,
  sessionId: string,
): Promise<void> {
  await tx.execute(sql`SELECT public.billing_attach_checkout(${shopId}::uuid, ${customerId}, ${sessionId})`);
}

/** Vero se una membership oggi owner e attiva del negozio ha accettato la versione data delle condizioni (OPS-048). */
export async function ownerAcceptedTerms(tx: Tx, shopId: string, version: string): Promise<boolean> {
  const result = await tx.execute(
    sql`SELECT 1 FROM public.terms_acceptances t
          JOIN public.memberships m ON m.shop_id = t.shop_id AND m.user_id = t.user_id
         WHERE t.shop_id = ${shopId}::uuid AND t.version = ${version} AND m.role = 'owner' AND m.active
         LIMIT 1`,
  );
  return result.rows.length > 0;
}

/** L'email dell'utente (la scrive il titolare che avvia il pagamento sul cliente Stripe). */
export async function userEmail(tx: Tx, userId: string): Promise<string | null> {
  const result = await tx.execute<{ email: string }>(sql`SELECT "email" FROM public."user" WHERE "id" = ${userId}`);
  return result.rows[0]?.email ?? null;
}

/** I dati fiscali del negozio come stanno in shops. */
export type ShopFiscalRow = {
  legalName: string | null;
  vatNumber: string | null;
  taxCode: string | null;
  sdiCode: string | null;
  pec: string | null;
  address: { street?: string; city?: string; zip?: string; province?: string; country?: string } | null;
};

export async function shopFiscalRow(tx: Tx, shopId: string): Promise<ShopFiscalRow> {
  const result = await tx.execute<ShopFiscalRow>(
    sql`SELECT legal_name AS "legalName", vat_number AS "vatNumber", tax_code AS "taxCode", sdi_code AS "sdiCode",
               pec, address
          FROM public.shops WHERE id = ${shopId}::uuid`,
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('Negozio non trovato nel suo contesto.');
  return row;
}

/** Scrive i dati fiscali del negozio (app_user ha UPDATE su queste sole colonne di shops, 02 NEG-009). */
export async function updateShopFiscalRow(tx: Tx, shopId: string, data: ShopFiscalRow): Promise<void> {
  await tx.execute(
    sql`UPDATE public.shops
           SET legal_name = ${data.legalName}, vat_number = ${data.vatNumber}, tax_code = ${data.taxCode},
               sdi_code = ${data.sdiCode}, pec = ${data.pec},
               address = ${data.address === null ? null : JSON.stringify(data.address)}::jsonb
         WHERE id = ${shopId}::uuid`,
  );
}

/** La riga di subscriptions del negozio, per le route e la pagina dell'abbonamento (null se non c'è). */
export type ShopSubscriptionRow = {
  /** Nullo dopo billing:reset-customer, che azzera il cliente (05 §Test). */
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  openCheckoutSessionId: string | null;
  stripeStatus: string | null;
  planCode: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
};

export async function shopSubscriptionRow(tx: Tx, shopId: string): Promise<ShopSubscriptionRow | null> {
  // tx.execute di Drizzle con node-postgres restituisce i timestamptz come testo: la data si ricostruisce qui.
  const result = await tx.execute<
    Omit<ShopSubscriptionRow, 'currentPeriodEnd'> & { currentPeriodEnd: Date | string | null }
  >(
    sql`SELECT stripe_customer_id AS "stripeCustomerId", stripe_subscription_id AS "stripeSubscriptionId",
               open_checkout_session_id AS "openCheckoutSessionId", stripe_status AS "stripeStatus",
               plan_code AS "planCode", current_period_end AS "currentPeriodEnd",
               coalesce(cancel_at_period_end, false) AS "cancelAtPeriodEnd"
          FROM public.subscriptions WHERE shop_id = ${shopId}::uuid`,
  );
  const row = result.rows[0];
  if (row === undefined) return null;
  const end = row.currentPeriodEnd;
  return { ...row, currentPeriodEnd: end === null ? null : end instanceof Date ? end : new Date(end) };
}

/** I codici dei moduli aperti del negozio con origine plan o purchase (le voci dell'abbonamento, BIL-009). */
export async function openPaidModuleCodes(tx: Tx, shopId: string): Promise<{ code: string; source: string }[]> {
  const result = await tx.execute<{ code: string; source: string }>(
    sql`SELECT DISTINCT module_code AS code, source FROM public.shop_modules
         WHERE shop_id = ${shopId}::uuid AND source IN ('plan', 'purchase')
           AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())
         ORDER BY 1, 2`,
  );
  return result.rows;
}

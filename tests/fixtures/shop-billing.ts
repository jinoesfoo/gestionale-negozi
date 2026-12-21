// Dati di fatturazione dei negozi di prova (05 BIL-T06): dati fiscali, riga di subscriptions, accettazioni delle
// condizioni e lavori billing.sync in coda. Come tests/fixtures/shops.ts lo usano Vitest e Playwright: riceve il Pool
// (del proprietario, o di app_jobs per la coda) come argomento, non importa vitest, @playwright/test, moduli di src/ né
// tests/fixtures/db.ts, e non legge process.env. SQL esplicito con nomi qualificati.
import type { Pool } from 'pg';

/** I dati fiscali di un negozio, con i nomi delle colonne di shops (02 §Tabella `shops`). */
export interface TestFiscalData {
  legal_name: string | null;
  vat_number: string | null;
  tax_code: string | null;
  sdi_code: string | null;
  pec: string | null;
  address: { street?: string; city?: string; zip?: string; province?: string; country?: string } | null;
}

/** Dati fiscali completi per BIL-017: ragione sociale, indirizzo completo, P.IVA e codice SDI. */
export const COMPLETE_FISCAL_DATA: TestFiscalData = {
  legal_name: 'Bottega Prova S.r.l.',
  vat_number: '01234567890',
  tax_code: null,
  sdi_code: 'ABC1234',
  pec: null,
  address: { street: 'Via Roma 1', city: 'Torino', zip: '10121', province: 'TO', country: 'IT' },
};

/** Nessun dato fiscale, come un negozio appena creato. */
export const NO_FISCAL_DATA: TestFiscalData = {
  legal_name: null,
  vat_number: null,
  tax_code: null,
  sdi_code: null,
  pec: null,
  address: null,
};

/** Scrive i dati fiscali del negozio con il proprietario. */
export async function setFiscalData(owner: Pool, shopId: string, data: TestFiscalData): Promise<void> {
  const result = await owner.query(
    `UPDATE public.shops
        SET legal_name = $2, vat_number = $3, tax_code = $4, sdi_code = $5, pec = $6, address = $7::jsonb
      WHERE id = $1::uuid`,
    [
      shopId,
      data.legal_name,
      data.vat_number,
      data.tax_code,
      data.sdi_code,
      data.pec,
      data.address === null ? null : JSON.stringify(data.address),
    ],
  );
  if (result.rowCount !== 1) throw new Error('Negozio di prova non trovato: i dati fiscali non sono cambiati.');
}

/** I dati fiscali salvati del negozio. */
export async function fiscalDataOf(owner: Pool, shopId: string): Promise<TestFiscalData> {
  const result = await owner.query<TestFiscalData>(
    `SELECT legal_name, vat_number, tax_code, sdi_code, pec, address FROM public.shops WHERE id = $1::uuid`,
    [shopId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('Negozio di prova non trovato: mancano i suoi dati fiscali.');
  return row;
}

export interface TestSubscriptionRow {
  stripe_customer_id: string;
  stripe_subscription_id: string | null;
  open_checkout_session_id: string | null;
  stripe_status: string | null;
  plan_code: string | null;
}

/** Scrive la riga di subscriptions del negozio con il proprietario (come la lascerebbero Checkout e sincronizzazione). */
export async function insertSubscriptionRow(
  owner: Pool,
  shopId: string,
  row: {
    customerId: string;
    subscriptionId?: string | null;
    openCheckoutSessionId?: string | null;
    stripeStatus?: string | null;
    planCode?: string | null;
  },
): Promise<void> {
  await owner.query(
    `INSERT INTO public.subscriptions
       (shop_id, stripe_customer_id, stripe_subscription_id, open_checkout_session_id, stripe_status, plan_code)
     VALUES ($1::uuid, $2, $3, $4, $5, $6)`,
    [
      shopId,
      row.customerId,
      row.subscriptionId ?? null,
      row.openCheckoutSessionId ?? null,
      row.stripeStatus ?? null,
      row.planCode ?? null,
    ],
  );
}

/** La riga di subscriptions del negozio, o undefined se non c'è. */
export async function subscriptionRowOf(owner: Pool, shopId: string): Promise<TestSubscriptionRow | undefined> {
  const result = await owner.query<TestSubscriptionRow>(
    `SELECT stripe_customer_id, stripe_subscription_id, open_checkout_session_id, stripe_status, plan_code
       FROM public.subscriptions WHERE shop_id = $1::uuid`,
    [shopId],
  );
  return result.rows[0];
}

/** Toglie le accettazioni delle condizioni del negozio (OPS-048: il negozio non ha più condizioni accettate). */
export async function deleteTermsAcceptances(owner: Pool, shopId: string): Promise<void> {
  await owner.query('DELETE FROM public.terms_acceptances WHERE shop_id = $1::uuid', [shopId]);
}

/** Lo stato del negozio e il piano della riga di subscriptions. */
export async function billingStateOf(
  owner: Pool,
  shopId: string,
): Promise<{ status: string; plan_code: string | null; stripe_status: string | null }> {
  const result = await owner.query<{ status: string; plan_code: string | null; stripe_status: string | null }>(
    `SELECT s.status, sub.plan_code, sub.stripe_status
       FROM public.shops s LEFT JOIN public.subscriptions sub ON sub.shop_id = s.id
      WHERE s.id = $1::uuid`,
    [shopId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('Negozio di prova non trovato: manca il suo stato.');
  return row;
}

/** I moduli plan e purchase aperti del negozio, come `<codice>/<origine>`, in ordine. */
export async function openPaidModules(owner: Pool, shopId: string): Promise<string[]> {
  const result = await owner.query<{ key: string }>(
    `SELECT module_code || '/' || source AS key FROM public.shop_modules
      WHERE shop_id = $1::uuid AND source IN ('plan', 'purchase') AND (ends_at IS NULL OR ends_at > now())
      ORDER BY 1`,
    [shopId],
  );
  return result.rows.map((row) => row.key);
}

export interface TestSyncJob {
  data: { customerId?: unknown; force?: unknown };
  singleton_key: string | null;
  state: string;
}

/** I lavori billing.sync del cliente in pgboss.job (connessione di app_jobs), in ordine di creazione. */
export async function billingSyncJobs(jobs: Pool, customerId: string): Promise<TestSyncJob[]> {
  const result = await jobs.query<TestSyncJob>(
    `SELECT data, singleton_key, state::text AS state FROM pgboss.job
      WHERE name = 'billing.sync' AND (singleton_key = $1 OR data->>'customerId' = $1)
      ORDER BY created_on`,
    [customerId],
  );
  return result.rows;
}

/** Cancella i lavori billing.sync dei clienti dati (pulizia della prova). */
export async function deleteBillingSyncJobs(jobs: Pool, customerIds: readonly string[]): Promise<void> {
  if (customerIds.length === 0) return;
  await jobs.query(
    `DELETE FROM pgboss.job
      WHERE name = 'billing.sync' AND (singleton_key = ANY($1::text[]) OR data->>'customerId' = ANY($1::text[]))`,
    [customerIds],
  );
}

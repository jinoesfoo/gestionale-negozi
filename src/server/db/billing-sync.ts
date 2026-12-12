// Accesso al database della sincronizzazione con Stripe (05 §Lavoro `billing.sync` e §Lavori periodici; 02 §Funzioni di
// piattaforma; nota «Funzioni» del piano di BIL-T05). Le funzioni sugli eventi (tabella di piattaforma, senza contesto)
// si chiamano con il pool del processo, che nel worker è app_worker, l'unico ruolo che le può eseguire; le letture e le
// scritture del negozio stanno dentro withShop, nella transazione che riceve chi chiama. Gli errori fuori da una
// transazione escono come DbError, senza valori (00 §4.2).
import { sql } from 'drizzle-orm';
import type { PendingEvent } from '@/server/billing/event-facts';
import type { ShopBillingStatus } from '@/server/billing/state';
import { getPool } from './client';
import { type Tx, withShop } from './context';
import { toDbError } from './errors';

/** I campi che stripe_events_mark scrive per un evento (02 stripe_events_mark). */
export interface StripeEventMark {
  invoice_id?: string | null;
  charge_id?: string | null;
  refund_id?: string | null;
  created_at_stripe?: string | null;
  paid_at?: string | null;
  failed_at?: string | null;
  dispute_id?: string | null;
  amount_cents?: number | null;
  processed: boolean;
  error: string | null;
}

interface PendingRow {
  id: string;
  type: string;
  attempts: number;
  error: string | null;
  invoice_id: string | null;
  charge_id: string | null;
  refund_id: string | null;
  created_at_stripe: Date | null;
  paid_at: Date | null;
  failed_at: Date | null;
  dispute_id: string | null;
  amount_cents: number | null;
}

/** stripe_events_pending(customer): gli eventi non elaborati del cliente. */
export async function pendingStripeEvents(customerId: string): Promise<PendingEvent[]> {
  try {
    const result = await getPool().query<PendingRow>('SELECT * FROM public.stripe_events_pending($1::text)', [
      customerId,
    ]);
    return result.rows.map((row) => ({
      id: row.id,
      type: row.type,
      attempts: row.attempts,
      error: row.error,
      invoiceId: row.invoice_id,
      chargeId: row.charge_id,
      refundId: row.refund_id,
      createdAtStripe: row.created_at_stripe,
      paidAt: row.paid_at,
      failedAt: row.failed_at,
      disputeId: row.dispute_id,
      amountCents: row.amount_cents,
    }));
  } catch (error) {
    throw toDbError(error);
  }
}

/** stripe_events_mark fuori da una transazione (eventi chiusi o falliti prima del passo 3, passo 8). */
export async function markStripeEvents(updates: Record<string, StripeEventMark>): Promise<void> {
  if (Object.keys(updates).length === 0) return;
  try {
    await getPool().query('SELECT public.stripe_events_mark($1::jsonb)', [JSON.stringify(updates)]);
  } catch (error) {
    throw toDbError(error);
  }
}

/** stripe_events_mark nella transazione dei passi 3–7 (passo 7). */
export async function markStripeEventsTx(tx: Tx, updates: Record<string, StripeEventMark>): Promise<void> {
  if (Object.keys(updates).length === 0) return;
  await tx.execute(sql`SELECT public.stripe_events_mark(${JSON.stringify(updates)}::jsonb)`);
}

/** shop_id_for_stripe_customer(customer): il negozio del cliente, o null. */
export async function shopIdForStripeCustomer(customerId: string): Promise<string | null> {
  try {
    const result = await getPool().query<{ shop_id: string | null }>(
      'SELECT public.shop_id_for_stripe_customer($1::text)::text AS shop_id',
      [customerId],
    );
    return result.rows[0]?.shop_id ?? null;
  } catch (error) {
    throw toDbError(error);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Vero se il negozio esiste (letto nel suo contesto: senza, la RLS non restituisce righe). */
export async function shopExists(shopId: string): Promise<boolean> {
  const id = shopId.toLowerCase();
  if (!UUID.test(id)) return false;
  return withShop({ shopId: id, userId: null, actor: 'system', readOnly: true }, async (tx) => {
    const result = await tx.execute<{ found: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM public.shops WHERE id = ${id}::uuid) AS found`,
    );
    return result.rows[0]?.found === true;
  });
}

/**
 * Lo stato salvato del negozio e le date di pagamento della sua riga di subscriptions (passo 3), letti con
 * billing_state_for_update: la prima lettura della transazione blocca le righe di shops e subscriptions fino al commit,
 * così lettura, calcolo e scrittura dello stato non si intrecciano con admin_reopen_shop o con un'altra scrittura dello
 * stato (correzione 7 della revisione di BIL-T05).
 */
export interface ShopBillingRow {
  status: ShopBillingStatus;
  graceStartedAt: Date | null;
  suspendedAt: Date | null;
  reopenedAt: Date | null;
  lastPaidAt: Date | null;
  lastFailedAt: Date | null;
  /** shops.failure_reminder_sent_at: il secondo avviso prima della sospensione già riservato (BIL-010, BIL-T07). */
  failureReminderSentAt: Date | null;
}

export async function readShopBilling(tx: Tx, shopId: string): Promise<ShopBillingRow> {
  const result = await tx.execute<{
    status: ShopBillingStatus;
    grace_started_at: Date | string | null;
    suspended_at: Date | string | null;
    reopened_at: Date | string | null;
    last_paid_at: Date | string | null;
    last_payment_failed_at: Date | string | null;
  }>(sql`
    SELECT status, grace_started_at, suspended_at, reopened_at, last_paid_at, last_payment_failed_at
      FROM public.billing_state_for_update(${shopId}::uuid)`);
  const row = result.rows[0];
  if (row === undefined) throw new Error('Negozio non trovato nel suo contesto.');
  // Il secondo avviso (BIL-T07): una lettura della riga di shops che billing_state_for_update ha appena bloccato, così
  // la funzione resta com'è.
  const reminder = await tx.execute<{ failure_reminder_sent_at: Date | string | null }>(sql`
    SELECT failure_reminder_sent_at FROM public.shops WHERE id = ${shopId}::uuid`);
  return {
    status: row.status,
    graceStartedAt: toDate(row.grace_started_at),
    suspendedAt: toDate(row.suspended_at),
    reopenedAt: toDate(row.reopened_at),
    lastPaidAt: toDate(row.last_paid_at),
    lastFailedAt: toDate(row.last_payment_failed_at),
    failureReminderSentAt: toDate(reminder.rows[0]?.failure_reminder_sent_at ?? null),
  };
}

function toDate(value: Date | string | null): Date | null {
  if (value === null) return null;
  return value instanceof Date ? value : new Date(value);
}

/** graceDays da platform_config (platform_config_get, W). */
export async function graceDaysTx(tx: Tx): Promise<number> {
  const result = await tx.execute<{ value: unknown }>(
    sql`SELECT value FROM public.platform_config_get() WHERE key = 'graceDays'`,
  );
  const value = Number(result.rows[0]?.value);
  if (!Number.isFinite(value) || value < 0) throw new Error('platform_config: graceDays mancante o non valido.');
  return value;
}

/** billing_apply_state nella transazione dei passi 3–7 (passo 4). */
export async function applyBillingState(
  tx: Tx,
  shopId: string,
  subscription: Record<string, unknown>,
  state: ShopBillingStatus,
  transition: Record<string, string | null>,
): Promise<void> {
  await tx.execute(sql`
    SELECT public.billing_apply_state(${shopId}::uuid, ${JSON.stringify(subscription)}::jsonb, ${state}::text,
                                      ${JSON.stringify(transition)}::jsonb)`);
}

/** Una riga attesa di shop_modules: il modulo, l'origine e la voce dell'abbonamento. */
export interface ModuleItem {
  module_code: string;
  source: 'plan' | 'purchase';
  item_id: string;
}

/** billing_sync_modules nella transazione dei passi 3–7 (passo 5). */
export async function syncShopModules(tx: Tx, shopId: string, items: readonly ModuleItem[]): Promise<void> {
  await tx.execute(sql`SELECT public.billing_sync_modules(${shopId}::uuid, ${JSON.stringify(items)}::jsonb)`);
}

/** stripe_disputes_with_failure: le contestazioni che hanno già una creazione registrata. */
export async function disputesWithFailure(tx: Tx, disputeIds: readonly string[]): Promise<Set<string>> {
  if (disputeIds.length === 0) return new Set();
  // Gli id passano come JSON: nel modello sql di Drizzle un array diventerebbe un elenco di parametri.
  const result = await tx.execute<{ id: string }>(sql`
    SELECT x AS id
      FROM public.stripe_disputes_with_failure(
             ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(disputeIds)}::jsonb))
           ) AS x`);
  return new Set(result.rows.map((row) => row.id));
}

/** Una riga di stripe_events_pending_customers: il cliente (o null) e gli id dei suoi eventi. */
export interface PendingCustomer {
  customerId: string | null;
  eventIds: string[];
}

/** stripe_events_pending_customers(minuti): i clienti con eventi non elaborati da più dell'attesa. */
export async function pendingStripeCustomers(olderThanMinutes: number): Promise<PendingCustomer[]> {
  try {
    const result = await getPool().query<{ customer_id: string | null; event_ids: string[] }>(
      'SELECT * FROM public.stripe_events_pending_customers(make_interval(mins => $1::int))',
      [olderThanMinutes],
    );
    return result.rows.map((row) => ({ customerId: row.customer_id, eventIds: row.event_ids }));
  } catch (error) {
    throw toDbError(error);
  }
}

/** stripe_events_set_customer(id, cliente). */
export async function setStripeEventCustomer(id: string, customerId: string): Promise<void> {
  try {
    await getPool().query('SELECT public.stripe_events_set_customer($1::text, $2::text)', [id, customerId]);
  } catch (error) {
    throw toDbError(error);
  }
}

/** Il tipo di un evento registrato (per gli eventi senza cliente, che billing.events.retry rilegge). */
export interface ExhaustedEvent {
  id: string;
  customerId: string | null;
  attempts: number;
  error: string | null;
}

/** stripe_events_exhausted(): gli eventi esauriti non ancora segnalati, segnati in modo atomico. */
export async function takeExhaustedStripeEvents(): Promise<ExhaustedEvent[]> {
  try {
    const result = await getPool().query<{
      id: string;
      customer_id: string | null;
      attempts: number;
      error: string | null;
    }>('SELECT * FROM public.stripe_events_exhausted()');
    return result.rows.map((row) => ({
      id: row.id,
      customerId: row.customer_id,
      attempts: row.attempts,
      error: row.error,
    }));
  } catch (error) {
    throw toDbError(error);
  }
}

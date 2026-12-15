// Le letture del controllo orario billing.sweep (05 §Lavori periodici, BIL-011 e BIL-012; 02 §Funzioni di piattaforma,
// righe 116 e 144; BIL-T07): le chiama il lavoro con il pool del processo, cioè app_worker, l'unico ruolo che può
// eseguire shops_in_billing_sweep(). Nessuna lettura di shops o subscriptions fuori dalla funzione: il worker, senza
// contesto di negozio, non vedrebbe nulla per la RLS. Gli errori escono come DbError, senza valori (00 §4.2).
import { getPool } from './client';
import { toDbError } from './errors';

/** Una riga di shops_in_billing_sweep(): il negozio, il suo cliente e abbonamento Stripe e la data di sospensione. */
export interface BillingSweepRow {
  shopId: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  suspendedAt: Date | null;
}

/** I negozi payment_failed o suspended (esclusi gli is_test da cancellare). */
export async function shopsInBillingSweep(): Promise<BillingSweepRow[]> {
  try {
    const result = await getPool().query<{
      shop_id: string;
      stripe_customer_id: string | null;
      stripe_subscription_id: string | null;
      suspended_at: Date | string | null;
    }>(
      `SELECT shop_id::text AS shop_id, stripe_customer_id, stripe_subscription_id, suspended_at
         FROM public.shops_in_billing_sweep()`,
    );
    return result.rows.map((row) => ({
      shopId: row.shop_id,
      stripeCustomerId: row.stripe_customer_id,
      stripeSubscriptionId: row.stripe_subscription_id,
      suspendedAt:
        row.suspended_at === null
          ? null
          : row.suspended_at instanceof Date
            ? row.suspended_at
            : new Date(row.suspended_at),
    }));
  } catch (error) {
    throw toDbError(error);
  }
}

/** suspendedDaysBeforeClose da platform_config (platform_config_get, W): i giorni di sospensione prima della chiusura. */
export async function suspendedDaysBeforeClose(): Promise<number> {
  try {
    const result = await getPool().query<{ value: unknown }>(
      `SELECT value FROM public.platform_config_get() WHERE key = 'suspendedDaysBeforeClose'`,
    );
    const value = Number(result.rows[0]?.value);
    if (!Number.isFinite(value) || value < 1) {
      throw new Error('platform_config: suspendedDaysBeforeClose mancante o non valido.');
    }
    return value;
  } catch (error) {
    throw toDbError(error);
  }
}

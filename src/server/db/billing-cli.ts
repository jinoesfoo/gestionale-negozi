// Le query dei comandi billing:test-clock-customer e billing:reset-customer (05 §Test; 00 R-DATI-5: comandi del CLI con
// le credenziali del proprietario, che scrivono direttamente e registrano l'azione nel registro di piattaforma; note
// del piano di BIL-T07). Ricevono la connessione del proprietario che il comando ha aperto (owner-client.ts).
// - billingShopTarget: il negozio (is_test) e il cliente e l'abbonamento Stripe della sua riga di subscriptions.
// - attachTestClockCustomer: in una transazione con il contesto del negozio (app.shop_id, da createDbContext, l'unico
//   punto che imposta il contesto, 02 nota (1) di NEG-T02) salva il cliente con billing_attach_checkout senza sessione
//   e scrive la riga di piattaforma billing_test_clock_customer_created.
// - resetBillingCustomer: azzera cliente, abbonamento e sessione aperta della riga di subscriptions (solo se il cliente
//   salvato è ancora quello letto) e scrive la riga di piattaforma billing_customer_reset, nella stessa transazione.
// Le righe di piattaforma hanno actor_type 'system' senza utente: il comando lo lancia l'utente dal server, fuori da
// una sessione. Gli errori escono come DbError, senza valori (00 §4.2).
import { sql } from 'drizzle-orm';
import { createDbContext } from './context';
import { toDbError } from './errors';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

/** La connessione del proprietario aperta dal comando (owner-client.ts, che da qui non si importa: R-DATI-3). */
export interface OwnerConnectionLike {
  db: NodePgDatabase;
  pool: Pool;
}

export interface BillingShopTarget {
  isTest: boolean;
  customerId: string | null;
  subscriptionId: string | null;
}

/** Il negozio e la sua riga di subscriptions, oppure null se il negozio non esiste. */
export async function billingShopTarget(owner: OwnerConnectionLike, shopId: string): Promise<BillingShopTarget | null> {
  try {
    const result = await owner.db.execute<{
      is_test: boolean;
      stripe_customer_id: string | null;
      stripe_subscription_id: string | null;
    }>(sql`
      SELECT s.is_test, sub.stripe_customer_id, sub.stripe_subscription_id
        FROM public.shops AS s
        LEFT JOIN public.subscriptions AS sub ON sub.shop_id = s.id
       WHERE s.id = ${shopId}::uuid`);
    const row = result.rows[0];
    if (row === undefined) return null;
    return { isTest: row.is_test, customerId: row.stripe_customer_id, subscriptionId: row.stripe_subscription_id };
  } catch (error) {
    throw toDbError(error);
  }
}

/** Salva il cliente del test clock sul negozio e scrive la riga di piattaforma, in una transazione. */
export async function attachTestClockCustomer(
  owner: OwnerConnectionLike,
  shopId: string,
  customerId: string,
  testClockId: string,
): Promise<void> {
  try {
    await createDbContext(owner.pool).withShop({ shopId, userId: null, actor: 'system' }, async (tx) => {
      await tx.execute(sql`SELECT public.billing_attach_checkout(${shopId}::uuid, ${customerId}, NULL)`);
      await tx.execute(sql`
        SELECT public.audit_platform('system', NULL, 'billing_test_clock_customer_created', 'shop', ${shopId},
                                     NULL::jsonb, ${JSON.stringify({ customerId, testClockId })}::jsonb,
                                     NULL::inet, NULL::text)`);
    });
  } catch (error) {
    throw toDbError(error);
  }
}

/** Azzera il cliente Stripe del negozio, se è ancora quello letto, e scrive la riga di piattaforma; vero se ha azzerato. */
export async function resetBillingCustomer(
  owner: OwnerConnectionLike,
  shopId: string,
  before: { customerId: string; subscriptionId: string | null },
): Promise<boolean> {
  try {
    return await owner.db.transaction(async (tx) => {
      const updated = await tx.execute(sql`
        UPDATE public.subscriptions
           SET stripe_customer_id = NULL, stripe_subscription_id = NULL, open_checkout_session_id = NULL
         WHERE shop_id = ${shopId}::uuid AND stripe_customer_id = ${before.customerId}`);
      if (updated.rowCount !== 1) return false;
      await tx.execute(sql`
        SELECT public.audit_platform('system', NULL, 'billing_customer_reset', 'shop', ${shopId},
                                     ${JSON.stringify(before)}::jsonb, NULL::jsonb, NULL::inet, NULL::text)`);
      return true;
    });
  } catch (error) {
    throw toDbError(error);
  }
}

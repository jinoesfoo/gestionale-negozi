// Le query dei comandi billing:test-clock-customer e billing:reset-customer (05 §Test; 00 R-DATI-5: comandi del CLI con
// le credenziali del proprietario, che scrivono direttamente e registrano l'azione nel registro di piattaforma; note
// del piano di BIL-T07). Ricevono la connessione del proprietario che il comando ha aperto (owner-client.ts).
// - billingShopTarget: il negozio (is_test) e il cliente e l'abbonamento Stripe della sua riga di subscriptions.
// - attachTestClockCustomer: in una transazione con il contesto del negozio (app.shop_id, da createDbContext, l'unico
//   punto che imposta il contesto, 02 nota (1) di NEG-T02) salva il cliente con billing_attach_checkout senza sessione
//   e scrive la riga di piattaforma billing_test_clock_customer_created.
// - resetBillingCustomer: in una transazione con il contesto del negozio blocca e legge lo stato salvato
//   (billing_state_for_update, che blocca shops e poi subscriptions, nell'ordine della sincronizzazione); azzera
//   cliente, abbonamento, sessione aperta e date di pagamento della riga di subscriptions (solo se il cliente salvato è
//   ancora quello letto); riporta il negozio allo stato senza abbonamento con billing_apply_state (stato e transizione
//   li decide il comando con computeBillingState, riga 1; un negozio closed resta closed) e chiude le righe plan e
//   purchase con billing_sync_modules senza voci; scrive la riga di piattaforma billing_customer_reset con lo stato
//   prima e dopo (05 §Test, correzione 3 della terza revisione di BIL-T07).
// Le righe di piattaforma hanno actor_type 'system' senza utente: il comando lo lancia l'utente dal server, fuori da
// una sessione. Gli errori escono come DbError, senza valori (00 §4.2).
import { sql } from 'drizzle-orm';
import type { ShopBillingStatus } from '@/server/billing/state';
import { applyBillingState, readShopBilling, type ShopBillingRow, syncShopModules } from './billing-sync';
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

export type { ShopBillingRow };

/** Lo stato senza abbonamento che il comando calcola dallo stato salvato: lo stato e le colonne della transizione. */
export interface ResetDecision {
  state: ShopBillingStatus;
  transition: Record<string, string | null>;
}

export type ResetOutcome =
  { reset: false } | { reset: true; statusBefore: ShopBillingStatus; statusAfter: ShopBillingStatus };

/**
 * Azzera il cliente Stripe del negozio, se è ancora quello letto, e riporta il negozio allo stato senza abbonamento,
 * nella stessa transazione con la riga di piattaforma; `reset: false` se la riga è cambiata nel frattempo.
 */
export async function resetBillingCustomer(
  owner: OwnerConnectionLike,
  shopId: string,
  before: { customerId: string; subscriptionId: string | null },
  decide: (saved: ShopBillingRow) => ResetDecision,
): Promise<ResetOutcome> {
  try {
    return await createDbContext(owner.pool).withShop(
      { shopId, userId: null, actor: 'system' },
      async (tx): Promise<ResetOutcome> => {
        const saved = await readShopBilling(tx, shopId);
        // Anche le date di pagamento: la storia del cliente vecchio non vale per il prossimo (un fallimento rimasto in
        // sospeso porterebbe il negozio in payment_failed alla prima sincronizzazione del nuovo abbonamento, riga 5).
        const updated = await tx.execute(sql`
          UPDATE public.subscriptions
             SET stripe_customer_id = NULL, stripe_subscription_id = NULL, open_checkout_session_id = NULL,
                 last_paid_at = NULL, last_payment_failed_at = NULL
           WHERE shop_id = ${shopId}::uuid AND stripe_customer_id = ${before.customerId}`);
        if (updated.rowCount !== 1) return { reset: false };
        const decision = decide(saved);
        // L'abbonamento vuoto: billing_apply_state azzera stato, piano, fine del periodo e i due indicatori.
        await applyBillingState(tx, shopId, {}, decision.state, decision.transition);
        await syncShopModules(tx, shopId, []);
        const after = await tx.execute<{ status: ShopBillingStatus }>(
          sql`SELECT status FROM public.shops WHERE id = ${shopId}::uuid`,
        );
        const statusAfter = after.rows[0]?.status;
        if (statusAfter === undefined) throw new Error('Negozio non trovato dopo l’azzeramento.');
        await tx.execute(sql`
          SELECT public.audit_platform('system', NULL, 'billing_customer_reset', 'shop', ${shopId},
                                       ${JSON.stringify({ ...before, status: saved.status })}::jsonb,
                                       ${JSON.stringify({ status: statusAfter })}::jsonb, NULL::inet, NULL::text)`);
        return { reset: true, statusBefore: saved.status, statusAfter };
      },
    );
  } catch (error) {
    throw toDbError(error);
  }
}

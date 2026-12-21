// L'abbonamento Stripe di ciascun negozio (05 §Tabelle, BIL-002; BIL-T02, note del piano «Migrazioni» e «Colonne»):
// una riga per negozio (shop_id chiave primaria), creata da billing_attach_checkout al primo Checkout e aggiornata da
// billing_apply_state con la sincronizzazione (BIL-T05). stripe_customer_id è unica e può essere nulla: la azzera
// billing:reset-customer (BIL-T07). cancel_at_period_end vuol dire «annullamento programmato» (nota del piano in 05
// §Tabelle: con la fatturazione flessibile il portale imposta cancel_at). RLS con la policy standard, permessi (solo
// SELECT ad app_user e app_worker, R-DATI-4 e R-DATI-5) e le funzioni di piattaforma stanno nella migrazione scritta a
// mano 0030 (00 §6).
import { boolean, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { shops } from './shops';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const subscriptions = pgTable('subscriptions', {
  shopId: uuid('shop_id')
    .primaryKey()
    .references(() => shops.id, { onDelete: 'cascade' }),
  openCheckoutSessionId: text('open_checkout_session_id'),
  stripeCustomerId: text('stripe_customer_id').unique('subscriptions_stripe_customer_id_unique'),
  stripeSubscriptionId: text('stripe_subscription_id'),
  stripeStatus: text('stripe_status'),
  /** Il codice del piano della voce di piano corrente, ricavato dal prodotto `prod_<code>` (BIL-001). */
  planCode: text('plan_code'),
  currentPeriodEnd: timestamptz('current_period_end'),
  cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
  lastPaidAt: timestamptz('last_paid_at'),
  lastPaymentFailedAt: timestamptz('last_payment_failed_at'),
  latestPaymentProcessing: boolean('latest_payment_processing').notNull().default(false),
  syncedAt: timestamptz('synced_at'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
});

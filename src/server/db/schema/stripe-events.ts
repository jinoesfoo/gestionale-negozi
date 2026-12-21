// Gli eventi Stripe ricevuti dal webhook (05 §Tabelle, BIL-006; BIL-T02, note del piano «Migrazioni» e «Colonne»).
// Tabella di piattaforma: senza shop_id, niente RLS, nessun permesso diretto ai ruoli di runtime. Il webhook inserisce
// solo id, tipo e cliente con stripe_event_record (BIL-T02); i campi ricavati li scrive il worker dopo aver riletto
// l'evento da Stripe, con stripe_events_mark e stripe_events_set_customer (BIL-T05). L'indice parziale sugli eventi non
// elaborati serve a stripe_events_pending e stripe_events_pending_customers. Permessi nella migrazione scritta a mano
// 0030 (00 §6).
import { sql } from 'drizzle-orm';
import { index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const stripeEvents = pgTable(
  'stripe_events',
  {
    /** L'id dell'evento Stripe (`evt_…`). */
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    customerId: text('customer_id'),
    receivedAt: timestamptz('received_at').notNull().defaultNow(),
    invoiceId: text('invoice_id'),
    chargeId: text('charge_id'),
    refundId: text('refund_id'),
    createdAtStripe: timestamptz('created_at_stripe'),
    paidAt: timestamptz('paid_at'),
    failedAt: timestamptz('failed_at'),
    disputeId: text('dispute_id'),
    amountCents: integer('amount_cents'),
    alertedAt: timestamptz('alerted_at'),
    processedAt: timestamptz('processed_at'),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
  },
  (table) => [
    index('stripe_events_pending_customer_idx')
      .on(table.customerId)
      .where(sql`processed_at IS NULL`),
  ],
);

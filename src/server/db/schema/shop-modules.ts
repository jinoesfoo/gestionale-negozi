// I moduli di ciascun negozio (04 §Tabella `shop_modules`, MOD-002, MOD-007, MOD-009; MOD-T02, nota (1) del piano): una
// riga per ogni periodo in cui un modulo è dato al negozio, con l'origine (`plan` e `purchase` dalla sincronizzazione
// con Stripe, `trial` e `gift` dal pannello). Le righe non si cancellano mai: una prova revocata ha `ends_at`, così la
// regola di una sola prova per modulo e negozio (indice unico parziale `shop_modules_one_trial`) resta valida.
// `created_by` è testo senza chiave esterna (id utente o `system:stripe`), come `audit_log.actor_user_id`.
// `trial_reminder_sent_at` è la prenotazione del promemoria di `trials_ending` (MOD-008). RLS con la policy standard,
// permessi (solo SELECT ad app_user e app_worker, R-DATI-5) e la funzione `trials_ending` stanno nelle migrazioni
// scritte a mano 0027 e 0028, che sostituisce la funzione della 0027 (00 §6).
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { modules } from './modules';
import { shops } from './shops';

/** Le origini di una riga (04 §Tabella `shop_modules`). */
export const SHOP_MODULE_SOURCES = ['plan', 'purchase', 'trial', 'gift'] as const;
export type ShopModuleSource = (typeof SHOP_MODULE_SOURCES)[number];

export const shopModules = pgTable(
  'shop_modules',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    shopId: uuid('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    moduleCode: text('module_code')
      .notNull()
      .references(() => modules.code),
    source: text('source').$type<ShopModuleSource>().notNull(),
    stripeSubscriptionItemId: text('stripe_subscription_item_id'),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    trialReminderSentAt: timestamp('trial_reminder_sent_at', { withTimezone: true }),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // MOD-007: una sola prova per modulo e negozio, anche finita o revocata.
    uniqueIndex('shop_modules_one_trial')
      .on(table.shopId, table.moduleCode)
      .where(sql`source = 'trial'`),
    index('shop_modules_shop_module_idx').on(table.shopId, table.moduleCode),
    check('shop_modules_source_check', sql`source IN ('plan', 'purchase', 'trial', 'gift')`),
    // La voce dell'abbonamento Stripe c'è se e solo se l'origine è plan o purchase.
    check(
      'shop_modules_stripe_item_check',
      sql`(stripe_subscription_item_id IS NOT NULL) = (source IN ('plan', 'purchase'))`,
    ),
    // Una prova ha sempre una fine (MOD-007); un omaggio può non averla.
    check('shop_modules_trial_ends_check', sql`source <> 'trial' OR ends_at IS NOT NULL`),
  ],
);

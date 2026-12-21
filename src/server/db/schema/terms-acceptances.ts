// Accettazioni delle condizioni del servizio per negozio (08 OPS-048; 03 ACC-021; ACC-T06, punto (2)(a) del piano).
// Una riga per ogni accettazione di un titolare: versione, clausole accettate una per una (array jsonb di id, nell'ordine
// di src/config/terms.ts) e IP. `user_id` è testo senza chiave esterna: conserva l'id storico. `id` e `accepted_at`
// vengono solo dai DEFAULT: il permesso INSERT per colonne di app_user (shop_id, user_id, version, clauses, ip) non le
// comprende, come `exports`. RLS con la policy standard e i permessi (app_user: SELECT e INSERT per colonne; app_worker:
// SELECT) stanno nella migrazione scritta a mano (00 §6).
import { sql } from 'drizzle-orm';
import { index, inet, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { shops } from './shops';

export const termsAcceptances = pgTable(
  'terms_acceptances',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    shopId: uuid('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    version: text('version').notNull(),
    clauses: jsonb('clauses').$type<string[]>().notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull().defaultNow(),
    ip: inet('ip'),
  },
  (table) => [index('terms_acceptances_shop_id_version_idx').on(table.shopId, table.version)],
);

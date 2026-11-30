// Membership degli utenti nei negozi (03 §Tabelle; ACC-T01). user_id è l'unica chiave esterna verso "user" sulle
// tabelle di negozio (02 §Funzioni di piattaforma: purge_shop svuota le membership prima di cancellare gli utenti), senza
// ON DELETE CASCADE. RLS con la policy standard più own_memberships (solo lettura, valida solo senza contesto di
// negozio, per withUser) e permessi (SELECT, INSERT, UPDATE e DELETE ad app_user e app_worker, 02 §Tabelle) stanno
// nella migrazione scritta a mano (00 §6).
import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { user } from './auth';
import { shops } from './shops';

/** I ruoli di un membro (ACC-010). */
export const MEMBERSHIP_ROLES = ['owner', 'manager', 'operator', 'accountant'] as const;
export type MembershipRole = (typeof MEMBERSHIP_ROLES)[number];

export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    shopId: uuid('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id),
    role: text('role').$type<MembershipRole>().notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('memberships_shop_id_user_id_unique').on(table.shopId, table.userId),
    index('memberships_user_id_idx').on(table.userId),
    check('memberships_role_check', sql`role IN ('owner', 'manager', 'operator', 'accountant')`),
  ],
);

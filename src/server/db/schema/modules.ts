// Il catalogo dei moduli (04 MOD-001 e §Manifest; MOD-T01, nota (3) del piano): una riga per manifest di
// src/modules/registry.ts, scritta solo da src/migrate.ts con le credenziali del proprietario (syncModules). Un modulo
// tolto dal registro resta, con `retired`, perché shop_modules (MOD-T02) vi fa riferimento. Nessuno shop_id: app_user e
// app_worker hanno solo SELECT (REVOKE ALL e GRANT SELECT nella migrazione scritta a mano 0025).
import { sql } from 'drizzle-orm';
import { boolean, check, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

export const modules = pgTable(
  'modules',
  {
    code: text('code').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    sellable: boolean('sellable').notNull(),
    retired: boolean('retired').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  () => [check('modules_code_check', sql`code ~ '^[a-z_]+$'`)],
);

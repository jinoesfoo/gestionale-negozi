// Inviti dei membri nei negozi (03 ACC-020, ACC-021, §Plugin `invites`; ACC-T06, punto (2)(a) del piano). Il token del
// link non si salva mai: `token_hash` è il suo SHA-256 esadecimale (00 §4.3), unico. `email` è in minuscolo (CHECK) e
// il ruolo è uno di quelli che un invito può dare (`operator` no, ACC-020). `invited_by` è testo senza chiave esterna:
// conserva l'id di chi ha invitato (anche un amministratore del pannello, area 07). `claimed_at` è la riserva di
// `invitation_claim` (10 minuti), `accepted_at` l'accettazione riuscita. RLS con la policy standard, permessi (SELECT,
// INSERT, UPDATE e DELETE ad app_user e app_worker) e le funzioni `invitation_lookup` e `invitation_claim` stanno nella
// migrazione scritta a mano (00 §6).
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { shops } from './shops';

/** I ruoli che un invito può dare (ACC-020: mai `operator`). */
export const INVITATION_ROLES = ['owner', 'manager', 'accountant'] as const;
export type InvitationRole = (typeof INVITATION_ROLES)[number];

export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    shopId: uuid('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').$type<InvitationRole>().notNull(),
    tokenHash: text('token_hash').notNull(),
    invitedBy: text('invited_by').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('invitations_token_hash_unique').on(table.tokenHash),
    index('invitations_shop_id_email_idx').on(table.shopId, table.email),
    check('invitations_email_lowercase_check', sql`email = lower(email)`),
    check('invitations_role_check', sql`role IN ('owner', 'manager', 'accountant')`),
  ],
);

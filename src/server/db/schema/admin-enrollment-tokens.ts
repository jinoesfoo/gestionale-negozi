// Link di registrazione della passkey degli amministratori della piattaforma (07 §Area e accesso, ADM-011; 03
// §Tabelle; ADM-T01, nota (4) del piano). token_hash è l'hash SHA-256 esadecimale del token di 32 byte del link, mai il
// token; used_at si scrive con admin_enrollment_claim. user_id segue la cancellazione dell'utente (ON DELETE CASCADE).
// Nessun permesso ai ruoli di runtime (REVOKE ALL nella migrazione 0021): scrive solo il proprietario, con
// admin:grant e admin:revoke, e app_user consuma il link solo con admin_enrollment_claim.
import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { user } from './auth';

export const adminEnrollmentTokens = pgTable(
  'admin_enrollment_tokens',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('admin_enrollment_tokens_user_id_idx').on(table.userId)],
);

// Fallimenti dell'accesso con password per email (03 ACC-004, §Tabelle; tabella creata in ACC-T01, usata da ACC-T04).
// email_hash è l'hash dell'email in minuscolo, in esadecimale: la tabella non contiene email in chiaro. Permessi:
// app_user SELECT, INSERT, UPDATE, DELETE; app_worker SELECT, DELETE (pulizia di auth.cleanupLoginFailures).
import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

export const loginFailures = pgTable(
  'login_failures',
  {
    emailHash: text('email_hash').notNull(),
    failedAt: timestamp('failed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('login_failures_email_hash_failed_at_idx').on(table.emailHash, table.failedAt)],
);

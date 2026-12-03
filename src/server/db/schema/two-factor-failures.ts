// Contatore per utente dei fallimenti del secondo fattore all'accesso (03 ACC-004, §Tabelle e §`sessionPolicy`; tabella
// creata in ACC-T04, nota (6) del piano). Tabella di piattaforma, senza shop_id e senza RLS. user_id segue la
// cancellazione dell'utente (ON DELETE CASCADE: per esempio alla fine di purge_shop la riga se ne va con l'utente).
// count, window_start e last_failure_at (data dell'ultimo tentativo contato) non hanno un valore predefinito: li scrive
// sempre l'istruzione di riserva degli hook (03 §`sessionPolicy`). alerted_at è l'avviso «tentativi falliti» già
// prenotato nella finestra, rimesso a NULL quando la finestra riparte o se l'email non si accoda. Permessi (app_user:
// SELECT, INSERT, UPDATE, DELETE; app_worker: SELECT, DELETE, per la pulizia di auth.cleanupLoginFailures) nella
// migrazione scritta a mano.
import { integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { user } from './auth';

export const twoFactorFailures = pgTable('two_factor_failures', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  count: integer('count').notNull(),
  windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
  lastFailureAt: timestamp('last_failure_at', { withTimezone: true }).notNull(),
  alertedAt: timestamp('alerted_at', { withTimezone: true }),
});

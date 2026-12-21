// Browser già visti da un utente (03 ACC-005, §Tabelle; tabella creata in ACC-T01, usata da ACC-T04). device_hash è
// l'hash dell'identificativo casuale del cookie __Host-known, in esadecimale. user_id segue la cancellazione
// dell'utente (ON DELETE CASCADE, decisione del piano di ACC-T01). Permessi: app_user SELECT, INSERT, UPDATE, DELETE.
import { pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core';
import { user } from './auth';

export const knownLogins = pgTable(
  'known_logins',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    deviceHash: text('device_hash').notNull(),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('known_logins_user_id_device_hash_unique').on(table.userId, table.deviceHash)],
);

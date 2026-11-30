// Amministratori della piattaforma (03 §Tabelle; ACC-T01). Nessun permesso diretto ai ruoli di runtime: si legge con
// is_platform_admin (e, da ADM-T01, platform_admin_since). user_id segue la cancellazione dell'utente (ON DELETE
// CASCADE, decisione del piano di ACC-T01; purge_shop non cancella mai un utente presente qui).
import { boolean, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { user } from './auth';

export const platformAdmins = pgTable('platform_admins', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

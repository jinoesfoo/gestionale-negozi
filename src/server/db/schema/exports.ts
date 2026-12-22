// L'esportazione dei dati di un negozio (08 OPS-030, OPS-031, §Esportazione; note del piano di OPS-T08, decisione 1):
// tabella di negozio con la policy standard. app_user legge e inserisce le sole shop_id e requested_by (la riga nasce
// queued); app_worker legge e aggiorna stato, chiave, dimensione e scadenza. requested_by non ha chiave esterna verso
// "user": conserva l'id storico come audit_log.actor_user_id, così purge_shop può cancellare l'utente. Una sola
// esportazione queued o running per negozio (indice unico parziale exports_one_active). RLS, policy, permessi e
// funzioni stanno nella migrazione scritta a mano (00 §6).
import { sql } from 'drizzle-orm';
import { bigint, check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { shops } from './shops';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/** Gli stati di un'esportazione. */
export const EXPORT_STATUSES = ['queued', 'running', 'ready', 'failed', 'expired'] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];

export const shopExports = pgTable(
  'exports',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    shopId: uuid('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    requestedBy: text('requested_by').notNull(),
    status: text('status').notNull().default('queued'),
    objectKey: text('object_key'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    expiresAt: timestamptz('expires_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (table) => [
    check('exports_status_check', sql`${table.status} IN ('queued', 'running', 'ready', 'failed', 'expired')`),
    check(
      'exports_object_key_check',
      sql`${table.objectKey} IS NULL OR ${table.objectKey} = 'shops/' || ${table.shopId} || '/exports/' || ${table.id} || '.zip'`,
    ),
    index('exports_shop_created_idx').on(table.shopId, table.createdAt),
    uniqueIndex('exports_one_active')
      .on(table.shopId)
      .where(sql`${table.status} IN ('queued', 'running')`),
  ],
);

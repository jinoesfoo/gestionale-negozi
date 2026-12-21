// Le scritture del pannello amministratore su un negozio (07 §Letture e scritture, ADM-005, ADM-010, ADM-012, ADM-014;
// note del piano di ADM-T03 (2), (3), (5), (10), (11) e della fase test (b), (j), 17/12/2026). Tutte ricevono la
// transazione di withShop({ shopId, userId: adminId, actor: 'admin' }) aperta dalla logica di src/server/admin/: le righe
// di shops, subscriptions, memberships e invitations si vedono solo nel contesto del negozio (RLS), e le funzioni
// admin_* controllano da sé l'amministratore e il contesto. Gli errori delle funzioni (P0002, 55000, 22023, 23505,
// 23P01) escono da withShop come DbError con il solo codice: li traduce chi chiama. SQL esplicito con nomi qualificati.
import { sql } from 'drizzle-orm';
import type { Tx } from './context';

/** Un UUID in minuscolo, la forma che withShop accetta e che il database restituisce. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Vero se il valore (un id arrivato da un modulo del pannello) è un UUID in minuscolo. */
export function isLowercaseUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/** Il negozio del contesto come lo legge il pannello prima di un'azione (un tipo letterale, come vuole tx.execute). */
export type AdminShopRow = {
  name: string;
  subdomain: string;
  status: string;
};

/** Nome, sottodominio e stato del negozio del contesto; null se il negozio non esiste. */
export async function adminShopRowTx(tx: Tx, shopId: string): Promise<AdminShopRow | null> {
  const result = await tx.execute<AdminShopRow>(
    sql`SELECT name, subdomain, status FROM public.shops WHERE id = ${shopId}::uuid`,
  );
  return result.rows[0] ?? null;
}

/** admin_grant_module: una prova o un omaggio del modulo (riga module_granted scritta dalla funzione). */
export async function adminGrantModuleTx(
  tx: Tx,
  shopId: string,
  grant: { module: string; source: 'trial' | 'gift'; endsAt: Date | null },
): Promise<void> {
  const endsAt = grant.endsAt === null ? null : grant.endsAt.toISOString();
  await tx.execute(
    sql`SELECT public.admin_grant_module(${shopId}::uuid, ${grant.module}::text, ${grant.source}::text,
                                          ${endsAt}::timestamptz)`,
  );
}

/** admin_revoke_module: fine adesso delle prove e degli omaggi attivi del modulo (riga module_revoked). */
export async function adminRevokeModuleTx(tx: Tx, shopId: string, moduleCode: string): Promise<void> {
  await tx.execute(sql`SELECT public.admin_revoke_module(${shopId}::uuid, ${moduleCode}::text)`);
}

/** admin_close_shop: il negozio passa a closed (riga shop_closed_by_admin con il motivo). */
export async function adminCloseShopTx(tx: Tx, shopId: string, reason: string): Promise<void> {
  await tx.execute(sql`SELECT public.admin_close_shop(${shopId}::uuid, ${reason}::text)`);
}

/** admin_reopen_shop: il negozio torna trial (riga shop_reopened). */
export async function adminReopenShopTx(tx: Tx, shopId: string): Promise<void> {
  await tx.execute(sql`SELECT public.admin_reopen_shop(${shopId}::uuid)`);
}

/**
 * La chiusura appena scritta: closed_at del negozio e closedRetentionDays di platform_config (platform_config_get, U),
 * per il giorno fino a cui restano i dati nell'email ai titolari.
 */
export async function closedShopRetentionTx(
  tx: Tx,
  shopId: string,
): Promise<{ closedAt: Date; retentionDays: number }> {
  const shop = await tx.execute<{ closed_at: Date | string | null }>(
    sql`SELECT closed_at FROM public.shops WHERE id = ${shopId}::uuid`,
  );
  const closedAt = shop.rows[0]?.closed_at ?? null;
  if (closedAt === null) throw new Error('Negozio chiuso senza closed_at.');
  const config = await tx.execute<{ value: unknown }>(
    sql`SELECT value FROM public.platform_config_get() WHERE key = 'closedRetentionDays'`,
  );
  const retentionDays = Number(config.rows[0]?.value);
  if (!Number.isInteger(retentionDays) || retentionDays < 1) {
    throw new Error('platform_config: closedRetentionDays mancante o non valido.');
  }
  return { closedAt: closedAt instanceof Date ? closedAt : new Date(closedAt), retentionDays };
}

/** I titolari del negozio del contesto per il reinvio dell'invito: quanti sono attivi e l'invito owner più recente. */
export interface OwnerInviteState {
  activeOwners: number;
  /** L'indirizzo dell'invito con ruolo owner più recente, anche scaduto o già sostituito; null se non ce n'è. */
  lastOwnerInviteEmail: string | null;
}

export async function ownerInviteStateTx(tx: Tx, shopId: string): Promise<OwnerInviteState> {
  const owners = await tx.execute<{ count: number | string }>(
    sql`SELECT count(*) AS count FROM public.memberships
         WHERE shop_id = ${shopId}::uuid AND role = 'owner' AND active`,
  );
  const invite = await tx.execute<{ email: string }>(
    sql`SELECT email FROM public.invitations
         WHERE shop_id = ${shopId}::uuid AND role = 'owner'
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
  );
  return { activeOwners: Number(owners.rows[0]?.count ?? 0), lastOwnerInviteEmail: invite.rows[0]?.email ?? null };
}

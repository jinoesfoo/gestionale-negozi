// Il selettore dei negozi /n su app (03 §Selettore dei negozi e ACC-003; ACC-T05, nota (6) del piano). Lo stato si
// calcola dagli header della richiesta, nell'ordine: host diverso da app (anche senza Host) → not_found, prima di
// leggere la sessione; nessuna sessione valida di app (readAppSession, come requireShopAccess) → anonymous; titolare
// attivo in almeno un negozio, anche closed, con una sessione né passkey né password_totp → activation (ACC-003: il
// login va dritto su next, quindi l'attivazione si chiede qui); poi i negozi di shops_for_user() senza le membership
// operator (fase 0): nessuno → none, uno → single, più di uno → list, nell'ordine della funzione (nome, poi
// sottodominio). Il selettore non registra l'attività dei negozi.
import { sql } from 'drizzle-orm';
import { withUser } from '@/server/db/context';
import { isAppHost, readAppSession, type ShopForUserRow } from './access';
import { isShopRole, type ShopRole } from './permissions';

export interface SelectorShop {
  name: string;
  subdomain: string;
  role: ShopRole;
}

export type ShopSelectorState =
  | { kind: 'not_found' }
  | { kind: 'anonymous' }
  | { kind: 'activation' }
  | { kind: 'none' }
  | { kind: 'single'; subdomain: string }
  | { kind: 'list'; shops: SelectorShop[] };

/** Lo stato del selettore per gli header della richiesta. */
export async function shopSelectorState(headers: Headers): Promise<ShopSelectorState> {
  if (!isAppHost(headers.get('host'))) return { kind: 'not_found' };
  const current = await readAppSession(headers);
  if (!current.ok) return { kind: 'anonymous' };
  const rows = await withUser(current.userId, async (tx) => {
    const result = await tx.execute<ShopForUserRow>(
      sql`SELECT shop_id::text AS shop_id, name, subdomain, role, status FROM public.shops_for_user()`,
    );
    return result.rows;
  });
  const shops: SelectorShop[] = rows.flatMap((row) =>
    isShopRole(row.role) ? [{ name: row.name, subdomain: row.subdomain, role: row.role }] : [],
  );
  const strong = current.kind === 'passkey' || current.kind === 'password_totp';
  if (!strong && shops.some((shop) => shop.role === 'owner')) return { kind: 'activation' };
  const [first] = shops;
  if (first === undefined) return { kind: 'none' };
  if (shops.length === 1) return { kind: 'single', subdomain: first.subdomain };
  return { kind: 'list', shops };
}

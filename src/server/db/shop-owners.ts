// Nome, sottodominio e email dei titolari attivi di un negozio, per le email del worker ai titolari (04 MOD-008,
// promemoria delle prove; MOD-T02, nota (4) del piano). Legge dentro withShop, in sola lettura, come lavoro di sistema
// (nessun utente). Nel worker il ruolo è app_worker, che su "user" ha il SELECT delle sole colonne id, name ed email:
// la query è SQL esplicito che nomina solo quelle (00 §6, «Permessi per colonna e Drizzle»). Gli errori escono come
// DbError, senza valori (00 §4.2).
import { sql } from 'drizzle-orm';
import { withShop } from './context';

/** Il negozio e i suoi titolari attivi. */
export interface ShopOwnerContacts {
  name: string;
  subdomain: string;
  /** Le email dei titolari attivi, in ordine alfabetico; vuoto se non ce ne sono. */
  ownerEmails: string[];
}

/** I contatti dei titolari attivi del negozio; un negozio che non esiste (più) è un errore. */
export async function shopOwnerContacts(shopId: string): Promise<ShopOwnerContacts> {
  return withShop({ shopId, userId: null, actor: 'system', readOnly: true }, async (tx) => {
    const shop = await tx.execute<{ name: string; subdomain: string }>(
      sql`SELECT name, subdomain FROM public.shops WHERE id = ${shopId}::uuid`,
    );
    const row = shop.rows[0];
    if (row === undefined) throw new Error('Negozio non trovato per le email ai titolari.');
    const owners = await tx.execute<{ email: string }>(
      sql`SELECT u."email" AS email
            FROM public.memberships AS m
            JOIN public."user" AS u ON u."id" = m.user_id
           WHERE m.shop_id = ${shopId}::uuid AND m.role = 'owner' AND m.active
           ORDER BY u."email"`,
    );
    return { name: row.name, subdomain: row.subdomain, ownerEmails: owners.rows.map((owner) => owner.email) };
  });
}

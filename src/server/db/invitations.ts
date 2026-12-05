// Lettura e riserva degli inviti per hash del token (03 §Plugin `invites`, r. 169-174; 02 §Funzioni di piattaforma;
// ACC-T06, punto (2)(c) del piano): le funzioni di piattaforma invitation_lookup e invitation_claim (U), chiamate sul
// pool di DATABASE_URL senza contesto di negozio, come resolve_host: la pagina dell'invito e invites/accept conoscono
// solo il token, non il negozio. Gli errori risalgono come DbError. Il token non arriva mai qui: solo il suo hash.
import { getPool } from './client';
import { toDbError } from './errors';

/** Un invito valido, come lo restituisce invitation_lookup. */
export interface InvitationLookup {
  invitationId: string;
  shopId: string;
  shopName: string;
  subdomain: string;
  email: string;
  role: string;
}

/** Un invito appena riservato, come lo restituisce invitation_claim. */
export interface InvitationClaim {
  invitationId: string;
  shopId: string;
  subdomain: string;
  email: string;
  role: string;
}

type LookupRow = {
  invitation_id: string;
  shop_id: string;
  shop_name: string;
  subdomain: string;
  email: string;
  role: string;
};

type ClaimRow = Omit<LookupRow, 'shop_name'>;

/** L'invito valido con questo hash (non accettato, non scaduto, di un negozio non closed), oppure null. Nessun effetto. */
export async function lookupInvitation(hash: string): Promise<InvitationLookup | null> {
  try {
    const result = await getPool().query<LookupRow>(
      `SELECT invitation_id::text AS invitation_id, shop_id::text AS shop_id, shop_name, subdomain, email, role
         FROM public.invitation_lookup($1)`,
      [hash],
    );
    const row = result.rows[0];
    return row === undefined
      ? null
      : {
          invitationId: row.invitation_id,
          shopId: row.shop_id,
          shopName: row.shop_name,
          subdomain: row.subdomain,
          email: row.email,
          role: row.role,
        };
  } catch (error) {
    throw toDbError(error);
  }
}

/**
 * La riserva atomica dell'invito valido con questo hash (claimed_at = now()), oppure null se è già riservato da meno di
 * 10 minuti o non è più valido.
 */
export async function claimInvitation(hash: string): Promise<InvitationClaim | null> {
  try {
    const result = await getPool().query<ClaimRow>(
      `SELECT invitation_id::text AS invitation_id, shop_id::text AS shop_id, subdomain, email, role
         FROM public.invitation_claim($1)`,
      [hash],
    );
    const row = result.rows[0];
    return row === undefined
      ? null
      : {
          invitationId: row.invitation_id,
          shopId: row.shop_id,
          subdomain: row.subdomain,
          email: row.email,
          role: row.role,
        };
  } catch (error) {
    throw toDbError(error);
  }
}

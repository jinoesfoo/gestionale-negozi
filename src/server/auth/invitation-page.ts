// Lo stato della pagina dell'invito /invito/<token> su app (03 ACC-021; ACC-T06, punto (5)(a) del piano). La pagina fa
// solo il lookup (invitation_lookup, senza effetti): l'accettazione passa da POST /api/auth/invites/accept. La sessione
// si legge come nella pagina di attivazione (currentSession: una sessione estranea o scaduta vale come assente).
// - invalid: token malformato, invito usato, scaduto, inesistente o di un negozio closed;
// - valid: nome del negozio, ruolo, email invitata, se servono le condizioni (titolare) e, secondo la sessione:
//   'same' (stessa email: «Accetta l'invito»), 'other' (un altro utente: la pagina chiude la sessione e prosegue come
//   senza), 'none'; per 'other' e 'none' anche se l'email invitata ha già un account.
import { getAuth } from './auth';
import { currentSession } from './activation';
import { invitationTokenHash } from './invites';
import { lookupInvitation } from '@/server/db/invitations';
import { isShopRole, ROLE_LABELS } from './permissions';

/** Il token del link: 32 byte in base64url, 43 caratteri (newInvitationToken). */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export type InvitationPageState =
  | { kind: 'invalid' }
  | {
      kind: 'valid';
      shopName: string;
      roleLabel: string;
      email: string;
      /** Invito da titolare: la pagina mostra le condizioni e una casella per clausola. */
      needsTerms: boolean;
      session: { kind: 'same' } | { kind: 'other'; email: string } | { kind: 'none' };
      /** L'email invitata ha già un account (sempre vero con la sessione della stessa email). */
      accountExists: boolean;
    };

/** Lo stato della pagina dell'invito per il token del percorso e la richiesta. */
export async function invitationPageState(headers: Headers, token: string): Promise<InvitationPageState> {
  if (!TOKEN.test(token)) return { kind: 'invalid' };
  const invitation = await lookupInvitation(invitationTokenHash(token));
  if (invitation === null || !isShopRole(invitation.role)) return { kind: 'invalid' };
  const base = {
    kind: 'valid' as const,
    shopName: invitation.shopName,
    roleLabel: ROLE_LABELS[invitation.role],
    email: invitation.email,
    needsTerms: invitation.role === 'owner',
  };
  const found = await currentSession(headers);
  if (found !== null && found.user.email.toLowerCase() === invitation.email) {
    return { ...base, session: { kind: 'same' }, accountExists: true };
  }
  const { internalAdapter } = await getAuth().$context;
  const existing = await internalAdapter.findUserByEmail(invitation.email);
  return {
    ...base,
    session: found === null ? { kind: 'none' } : { kind: 'other', email: found.user.email },
    accountExists: existing !== null,
  };
}

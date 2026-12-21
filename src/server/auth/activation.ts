// Lo stato della pagina di attivazione del secondo fattore (03 ACC-003 e ACC-008; ACC-T03, note (5) e (6) del piano).
// La sessione si legge con auth.api.getSession, che attraversa l'hook di sessionPolicy: una sessione nata su un altro
// host o scaduta dà un APIError 401, trattato come sessione assente (03 §Better Auth); ogni altro errore, per esempio
// un guasto del database, si rilancia.
// - anonymous: nessuna sessione valida (la pagina rimanda al login);
// - protected: sessione passkey o password_totp, l'accesso è già protetto;
// - sign-out-needed: sessione password di chi ha già un fattore: deve uscire e rientrare con la passkey o il TOTP,
//   perché da questa sessione non può aggiungere né togliere fattori (ACC-008);
// - admin-enrollment: sessione password di un amministratore della piattaforma senza fattori (per esempio dopo
//   admin:reset-2fa): il suo primo fattore passa dal link di registrazione di admin:grant (area 07, ACC-014), da
//   chiedere all'assistenza;
// - confirm-email: sessione password di chi non ha fattori ma non può aggiungere il primo (né da invites/accept di meno
//   di 5 minuti, né confermata dal link): la pagina propone il link di conferma;
// - enroll: può attivare il primo fattore, la passkey per prima.
import { isAPIError } from 'better-auth/api';
import { isPlatformAdmin, userFactors } from '@/server/db/auth-counters';
import { getAuth } from './auth';
import { checkFactorChange } from './factor-rules';

export type ActivationState =
  'anonymous' | 'protected' | 'sign-out-needed' | 'admin-enrollment' | 'confirm-email' | 'enroll';

interface PolicyFields {
  kind?: string;
  authenticatedAt?: Date;
  fromInvite?: boolean | null;
  factorEnrollUntil?: Date | null;
}

/** La sessione corrente della richiesta, o null se non c'è o se l'hook la rifiuta con 401 (estranea o scaduta). */
export async function currentSession(headers: Headers) {
  try {
    return await getAuth().api.getSession({ headers });
  } catch (error) {
    if (isAPIError(error) && error.statusCode === 401) return null;
    throw error;
  }
}

/** Lo stato della pagina di attivazione per la richiesta. */
export async function activationState(headers: Headers): Promise<ActivationState> {
  const found = await currentSession(headers);
  if (found === null) return 'anonymous';
  const session = found.session as typeof found.session & PolicyFields;
  if (session.kind === 'passkey' || session.kind === 'password_totp') return 'protected';
  if (session.kind !== 'password') return 'anonymous';
  const factors = await userFactors(found.user.id);
  const admin = await isPlatformAdmin(found.user.id);
  const hasFactors = factors.passkeys > 0 || factors.totpEnabled;
  if (admin && !hasFactors) return 'admin-enrollment';
  const decision = checkFactorChange({
    change: 'add-passkey',
    session: {
      kind: session.kind,
      authenticatedAt: session.authenticatedAt ?? new Date(0),
      fromInvite: session.fromInvite ?? null,
      factorEnrollUntil: session.factorEnrollUntil ?? null,
    },
    factors,
    isPlatformAdmin: admin,
    now: new Date(),
  });
  if (decision.allowed) return 'enroll';
  return decision.code === 'FACTOR_ENROLL_CONFIRMATION_REQUIRED' ? 'confirm-email' : 'sign-out-needed';
}

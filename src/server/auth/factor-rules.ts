// Regole di ACC-008 sull'aggiunta e sulla rimozione dei secondi fattori (03 ACC-008 e §Plugin `sessionPolicy`, hook
// prima di ogni endpoint; ACC-T03). Funzione pura: la sessione, i fattori dell'utente (righe di passkey e
// user.twoFactorEnabled; una riga di twoFactor non verificata non conta) e l'ora arrivano dall'hook.
// - Sessione enrollment: solo la registrazione della passkey (la durata di 30 minuti la applica checkSessionPolicy).
// - Amministratori della piattaforma, su ogni host: solo sessioni passkey recenti (il confronto della passkey con la
//   data di nomina lo aggiunge ADM-T01).
// - Sessione password: mai una rimozione; un'aggiunta solo se l'utente non ha fattori e la sessione viene da
//   invites/accept con un accesso di meno di 5 minuti, oppure è confermata dal link (factorEnrollUntil nel futuro);
//   altrimenti FACTOR_ENROLL_CONFIRMATION_REQUIRED, o RECENT_STRONG_AUTH_REQUIRED se l'utente ha già un fattore.
// - Altrimenti serve una sessione passkey o password_totp con un accesso di meno di 5 minuti.
// - La rimozione dell'ultimo fattore è sempre LAST_FACTOR; la rigenerazione dei codici di recupero segue la regola
//   della rimozione senza LAST_FACTOR.
import { platform } from '@/config/platform';

export type FactorChange = 'add-passkey' | 'add-totp' | 'remove-passkey' | 'remove-totp' | 'regenerate-backup-codes';

export interface FactorSession {
  kind: string;
  authenticatedAt: Date;
  fromInvite: boolean | null;
  factorEnrollUntil: Date | null;
}

export interface UserFactors {
  passkeys: number;
  totpEnabled: boolean;
}

export interface FactorRuleInput {
  change: FactorChange;
  session: FactorSession;
  factors: UserFactors;
  isPlatformAdmin: boolean;
  now: Date;
}

export type FactorRuleCode = 'RECENT_STRONG_AUTH_REQUIRED' | 'FACTOR_ENROLL_CONFIRMATION_REQUIRED' | 'LAST_FACTOR';

export type FactorRuleDecision = { allowed: true } | { allowed: false; code: FactorRuleCode };

/** Il limite dell'accesso recente di ACC-008. */
export const RECENT_AUTH_MS = platform.factors.recentAuthMinutes * 60 * 1000;

const ALLOWED: FactorRuleDecision = { allowed: true };
const deny = (code: FactorRuleCode): FactorRuleDecision => ({ allowed: false, code });

const isAddition = (change: FactorChange) => change === 'add-passkey' || change === 'add-totp';

/** Vero se l'accesso è stato completato da meno di 5 minuti. */
export function isRecentAuth(authenticatedAt: Date, now: Date): boolean {
  const elapsed = now.getTime() - new Date(authenticatedAt).getTime();
  return Number.isFinite(elapsed) && elapsed < RECENT_AUTH_MS;
}

/** La decisione di ACC-008 per il cambio dato. */
export function checkFactorChange({
  change,
  session,
  factors,
  isPlatformAdmin,
  now,
}: FactorRuleInput): FactorRuleDecision {
  const recent = isRecentAuth(session.authenticatedAt, now);
  if (session.kind === 'enrollment') return change === 'add-passkey' ? ALLOWED : deny('RECENT_STRONG_AUTH_REQUIRED');
  if (isPlatformAdmin) {
    if (session.kind !== 'passkey' || !recent) return deny('RECENT_STRONG_AUTH_REQUIRED');
  } else if (session.kind === 'password') {
    const hasFactors = factors.passkeys > 0 || factors.totpEnabled;
    if (!isAddition(change) || hasFactors) return deny('RECENT_STRONG_AUTH_REQUIRED');
    const fromInvite = session.fromInvite === true && recent;
    const until = session.factorEnrollUntil === null ? Number.NaN : new Date(session.factorEnrollUntil).getTime();
    const confirmed = until > now.getTime();
    return fromInvite || confirmed ? ALLOWED : deny('FACTOR_ENROLL_CONFIRMATION_REQUIRED');
  } else if ((session.kind !== 'passkey' && session.kind !== 'password_totp') || !recent) {
    return deny('RECENT_STRONG_AUTH_REQUIRED');
  }
  if (change === 'remove-passkey' && factors.passkeys <= 1 && !factors.totpEnabled) return deny('LAST_FACTOR');
  if (change === 'remove-totp' && factors.passkeys === 0) return deny('LAST_FACTOR');
  return ALLOWED;
}

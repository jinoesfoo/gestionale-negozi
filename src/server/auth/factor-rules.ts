// Regole di ACC-008 sull'aggiunta e sulla rimozione dei secondi fattori (03 ACC-008 e §Plugin `sessionPolicy`, hook
// prima di ogni endpoint; ACC-T03). Funzione pura: la sessione, i fattori dell'utente (righe di passkey e
// user.twoFactorEnabled; una riga di twoFactor non verificata non conta) e l'ora arrivano dall'hook.
// - Sessione enrollment: solo la registrazione della passkey (la durata di 30 minuti la applica checkSessionPolicy).
// - Amministratori della piattaforma, su ogni host: solo sessioni passkey recenti e, per le aggiunte (add-passkey,
//   add-totp), una passkey della sessione creata dopo la data di nomina (ADM-T01, 07 nota (6) del piano): senza le
//   due date, o con la passkey non successiva alla nomina, PASSKEY_REQUIRED. Le rimozioni e la rigenerazione dei
//   codici non guardano le date.
// - Sessione password: mai una rimozione; un'aggiunta solo se l'utente non ha fattori e la sessione viene da
//   invites/accept con un accesso di meno di 5 minuti, oppure è confermata dal link (factorEnrollUntil nel futuro);
//   altrimenti FACTOR_ENROLL_CONFIRMATION_REQUIRED, o RECENT_STRONG_AUTH_REQUIRED se l'utente ha già un fattore.
// - Altrimenti serve una sessione passkey o password_totp con un accesso di meno di 5 minuti.
// - La rimozione dell'ultimo fattore è sempre LAST_FACTOR; la rigenerazione dei codici di recupero segue la regola
//   della rimozione senza LAST_FACTOR.
// Il numero di telefono di recupero (03 ACC-006, r. 34 e r. 122; ACC-T04b, nota (5) del piano) decide la verifica
// d'identità prima di un admin:reset-2fa, che toglie tutti i fattori: non è più facile da cambiare di un fattore.
// checkRecoveryPhoneChange vuole una sessione passkey o password_totp con un accesso di meno di 5 minuti e, per gli
// amministratori della piattaforma, solo passkey (la regola della rimozione dei loro fattori, r. 48); una sessione
// password (anche da invites/accept o confermata dal link), enrollment o di tipo sconosciuto mai. Il confronto con la
// data di nomina che ADM-T01 aggiunge alle aggiunte di fattori qui non si applica.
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
  /** platform_admin_since(userId), solo per un amministratore (ADM-T01): la data di nomina, null se manca. */
  platformAdminSince?: Date | null;
  /** createdAt della passkey indicata da session.passkeyId (letta per id e utente), null se manca (ADM-T01). */
  passkeyCreatedAt?: Date | null;
}

export type FactorRuleCode =
  'RECENT_STRONG_AUTH_REQUIRED' | 'FACTOR_ENROLL_CONFIRMATION_REQUIRED' | 'LAST_FACTOR' | 'PASSKEY_REQUIRED';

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

/** Vero se la passkey è stata creata dopo la nomina (strettamente); falso se manca una delle due date. */
export function isCreatedAfter(createdAt: Date | null | undefined, since: Date | null | undefined): boolean {
  if (createdAt == null || since == null) return false;
  const created = new Date(createdAt).getTime();
  const nominated = new Date(since).getTime();
  return Number.isFinite(created) && Number.isFinite(nominated) && created > nominated;
}

/** La decisione di ACC-008 per il cambio dato. */
export function checkFactorChange({
  change,
  session,
  factors,
  isPlatformAdmin,
  now,
  platformAdminSince,
  passkeyCreatedAt,
}: FactorRuleInput): FactorRuleDecision {
  const recent = isRecentAuth(session.authenticatedAt, now);
  if (session.kind === 'enrollment') return change === 'add-passkey' ? ALLOWED : deny('RECENT_STRONG_AUTH_REQUIRED');
  if (isPlatformAdmin) {
    if (session.kind !== 'passkey' || !recent) return deny('RECENT_STRONG_AUTH_REQUIRED');
    if (isAddition(change) && !isCreatedAfter(passkeyCreatedAt, platformAdminSince)) return deny('PASSKEY_REQUIRED');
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

/** La sessione che cambia il numero di recupero: contano solo il metodo e l'ora dell'accesso. */
export type RecoveryPhoneSession = Pick<FactorSession, 'kind' | 'authenticatedAt'>;

export interface RecoveryPhoneRuleInput {
  session: RecoveryPhoneSession;
  isPlatformAdmin: boolean;
  now: Date;
}

export type RecoveryPhoneRuleDecision = { allowed: true } | { allowed: false; code: 'RECENT_STRONG_AUTH_REQUIRED' };

/** La decisione sul cambio del numero di telefono di recupero (03 r. 122): il rifiuto è il 403 della route. */
export function checkRecoveryPhoneChange({
  session,
  isPlatformAdmin,
  now,
}: RecoveryPhoneRuleInput): RecoveryPhoneRuleDecision {
  const strong = session.kind === 'passkey' || (!isPlatformAdmin && session.kind === 'password_totp');
  return strong && isRecentAuth(session.authenticatedAt, now)
    ? { allowed: true }
    : { allowed: false, code: 'RECENT_STRONG_AUTH_REQUIRED' };
}

/** La sessione che tocca il ruolo di titolare di un negozio: contano solo il metodo e l'ora dell'accesso. */
export type OwnerChangeRuleInput = RecoveryPhoneRuleInput;

export type OwnerChangeRuleDecision = RecoveryPhoneRuleDecision;

/**
 * La decisione su una modifica che tocca il ruolo di titolare di un negozio (03 ACC-011; ACC-T05, nota (8)(c)(v) del
 * piano): promozione a titolare, declassamento o disattivazione di un titolare, e da ACC-T06 gli inviti con ruolo
 * owner. La regola è quella del numero di recupero (r. 122): una sessione passkey, oppure password_totp per chi non è
 * amministratore della piattaforma, con un accesso di meno di 5 minuti.
 */
export function checkOwnerChange(input: OwnerChangeRuleInput): OwnerChangeRuleDecision {
  return checkRecoveryPhoneChange(input);
}

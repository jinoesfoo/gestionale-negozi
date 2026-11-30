// Plugin sessionPolicy (03 §Plugin `sessionPolicy`, ACC-003, ACC-007; ACC-T01). In questo compito:
// - i campi aggiuntivi della sessione, tutti `input: false` (un client non li imposta, né al login né con
//   /update-session); `kind`, `originHost`, `rememberMe` e `authenticatedAt` obbligatori e senza `defaultValue`, perché
//   Better Auth riapplicherebbe il predefinito a ogni creazione, rotazioni comprese; `lastActivityAt` con il predefinito
//   dell'ora attuale; `passkeyId`, `fromInvite` e `factorEnrollUntil` facoltativi;
// - l'hook databaseHooks.session.create.before (beforeSessionCreate), registrato dall'init del plugin: senza il contesto
//   di un endpoint lancia (fuori da un endpoint Better Auth passa undefined, non null), su /sign-in/email scrive i campi
//   dal percorso e dalla richiesta senza copiare nulla dalla sessione del contesto, e rifiuta ogni altro percorso, che i
//   compiti successivi aggiungono (ACC-T03, ACC-T06, ADM-T01);
// - checkSessionPolicy(session, now), funzione pura delle durate di ACC-007, ed enforceSessionPolicy(session), che ne
//   applica la decisione con l'adattatore interno di Better Auth: revoca la sessione scaduta o aggiorna lastActivityAt.
// L'hook prima di ogni endpoint (originHost, elenco degli endpoint per host, revoca) arriva con ACC-T03.
import { APIError, type BetterAuthPlugin, type GenericEndpointContext, type Session } from 'better-auth';

/** I metodi di accesso di una sessione (ACC-003). */
export const SESSION_KINDS = ['password', 'password_totp', 'passkey', 'enrollment'] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];

/** `session.expiresIn` di Better Auth: 30 giorni, il massimo assoluto (03 §Better Auth). */
export const SESSION_EXPIRES_IN_SECONDS = 30 * 24 * 60 * 60;

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Le durate di ACC-007. */
const LIMITS = {
  /** Con "ricordami": dall'ultima attività. */
  rememberMeIdleMs: 30 * DAY_MS,
  /** Senza "ricordami": dal login (authenticatedAt). */
  withoutRememberMeMs: 12 * HOUR_MS,
  /** Sessione `enrollment`: dal login. */
  enrollmentMs: 30 * MINUTE_MS,
  /** lastActivityAt si aggiorna al massimo una volta al minuto. */
  activityTouchMs: MINUTE_MS,
} as const;

/** I campi aggiuntivi della sessione (03 §Better Auth), creati dalla migrazione di ACC-T01. */
const SESSION_FIELDS = {
  kind: { type: 'string', required: true, input: false },
  originHost: { type: 'string', required: true, input: false },
  rememberMe: { type: 'boolean', required: true, input: false },
  authenticatedAt: { type: 'date', required: true, input: false },
  lastActivityAt: { type: 'date', required: true, input: false, defaultValue: () => new Date() },
  passkeyId: { type: 'string', required: false, input: false },
  fromInvite: { type: 'boolean', required: false, input: false },
  factorEnrollUntil: { type: 'date', required: false, input: false },
} as const;

/** I campi della sessione che contano per le durate di ACC-007. */
export interface PolicySession {
  kind: string;
  rememberMe: boolean;
  authenticatedAt: Date;
  lastActivityAt: Date;
  /** La scadenza registrata da Better Auth: ACC-007 non la guarda. */
  expiresAt?: Date;
}

export interface SessionPolicyDecision {
  outcome: 'ok' | 'expired';
  /** Vero se lastActivityAt va aggiornata (al massimo una volta al minuto); sempre falso per una sessione scaduta. */
  touchActivity: boolean;
}

const isSessionKind = (kind: string): kind is SessionKind => (SESSION_KINDS as readonly string[]).includes(kind);

/**
 * ACC-007, funzione pura: con "ricordami" 30 giorni dall'ultima attività; senza, 12 ore dal login; `enrollment` 30
 * minuti dal login. La scadenza registrata da Better Auth (expiresAt) non conta. Un `kind` sconosciuto o una data non
 * valida danno una sessione scaduta.
 */
export function checkSessionPolicy(session: PolicySession, now: Date): SessionPolicyDecision {
  const sinceLogin = now.getTime() - new Date(session.authenticatedAt).getTime();
  const sinceActivity = now.getTime() - new Date(session.lastActivityAt).getTime();
  if (!isSessionKind(session.kind) || !Number.isFinite(sinceLogin) || !Number.isFinite(sinceActivity)) {
    return { outcome: 'expired', touchActivity: false };
  }
  let expired: boolean;
  if (session.kind === 'enrollment') expired = sinceLogin > LIMITS.enrollmentMs;
  else if (session.rememberMe) expired = sinceActivity > LIMITS.rememberMeIdleMs;
  else expired = sinceLogin > LIMITS.withoutRememberMeMs;
  if (expired) return { outcome: 'expired', touchActivity: false };
  return { outcome: 'ok', touchActivity: sinceActivity >= LIMITS.activityTouchMs };
}

/** La sessione che Better Auth sta per scrivere. */
type PendingSession = Session & Record<string, unknown>;

/** Il `kind` di ogni percorso che in ACC-T01 può creare una sessione. */
const LOGIN_KINDS: ReadonlyMap<string, SessionKind> = new Map([['/sign-in/email', 'password']]);

/**
 * databaseHooks.session.create.before. Su un percorso di login non copia nulla dalla sessione del contesto (03 §Plugin
 * `sessionPolicy`, prima regola): `kind` dal percorso, `authenticatedAt` adesso, `originHost` dall'header Host,
 * `rememberMe` dalla scadenza (Better Auth dà 1 giorno senza "ricordami" e session.expiresIn con), `fromInvite` e
 * `factorEnrollUntil` nulli.
 */
export async function beforeSessionCreate(
  session: PendingSession,
  ctx: GenericEndpointContext | null | undefined,
): Promise<{ data: PendingSession }> {
  if (!ctx) {
    throw new Error('sessionPolicy: una sessione nasce solo dentro un endpoint di Better Auth.');
  }
  const kind = LOGIN_KINDS.get(ctx.path);
  if (kind === undefined) {
    throw new APIError('FORBIDDEN', { message: 'Questo percorso non crea sessioni.' });
  }
  const host = (ctx.headers?.get('host') ?? ctx.request?.headers.get('host'))?.toLowerCase();
  if (host === undefined || host === '') {
    throw new Error('sessionPolicy: manca l’header Host della richiesta che crea la sessione.');
  }
  const now = new Date();
  const remaining = new Date(session.expiresAt).getTime() - now.getTime();
  return {
    data: {
      ...session,
      kind,
      originHost: host,
      rememberMe: remaining > (SESSION_EXPIRES_IN_SECONDS * SECOND_MS) / 2,
      authenticatedAt: now,
      fromInvite: null,
      factorEnrollUntil: null,
    },
  };
}

/** Il plugin: i campi aggiuntivi della sessione e l'hook di creazione. */
export function sessionPolicy() {
  return {
    id: 'session-policy',
    schema: { session: { fields: SESSION_FIELDS } },
    init() {
      return { options: { databaseHooks: { session: { create: { before: beforeSessionCreate } } } } };
    },
  } satisfies BetterAuthPlugin;
}

/** La sessione come la restituisce Better Auth, con i campi di ACC-007 e il token. */
export type EnforcedSession = PolicySession & { token: string };

/**
 * Applica checkSessionPolicy adesso: revoca la sessione scaduta, oppure aggiorna lastActivityAt. Usata da
 * requireShopAccess, requireAdmin e dall'hook prima di ogni endpoint (ACC-T03, ACC-T05, ADM-T01). L'istanza di Better
 * Auth si importa al momento della chiamata: auth.ts importa questo plugin.
 */
export async function enforceSessionPolicy(session: EnforcedSession): Promise<SessionPolicyDecision> {
  const now = new Date();
  const decision = checkSessionPolicy(session, now);
  if (decision.outcome === 'ok' && !decision.touchActivity) return decision;
  const { getAuth } = await import('./auth');
  const { internalAdapter } = await getAuth().$context;
  if (decision.outcome === 'expired') await internalAdapter.deleteSession(session.token);
  else await internalAdapter.updateSession(session.token, { lastActivityAt: now });
  return decision;
}

// Plugin sessionPolicy (03 §Plugin `sessionPolicy`, ACC-003, ACC-007, ACC-008; ACC-T01 e ACC-T03).
// - Campi aggiuntivi della sessione, tutti `input: false`; `kind`, `originHost`, `rememberMe` e `authenticatedAt`
//   obbligatori e senza `defaultValue` (Better Auth riapplicherebbe il predefinito a ogni creazione, rotazioni comprese);
//   `lastActivityAt` con il predefinito dell'ora attuale; `passkeyId`, `fromInvite` e `factorEnrollUntil` facoltativi.
// - Hook del database: session.create.before (beforeSessionCreate: `kind` e gli altri campi dal percorso, rotazioni
//   riconosciute solo dal percorso; da ACC-T04b, poi, il blocco di admin:reset-2fa, letto una volta per sessione con
//   reset-lock.ts: nessuna sessione nuova, di login o di rotazione, di un utente bloccato, 409
//   ACCOUNT_RESET_IN_PROGRESS), session.create.after e session.delete.after (righe session_created e session_revoked,
//   OPS-020: il registro rispecchia ogni creazione e cancellazione di sessione, compresa la sessione provvisoria del
//   TOTP; le altre scritture senza riga sono in src/config/audit-exempt.ts).
// - Hook prima di ogni endpoint, che legge la sessione senza scambiare un errore per «nessuna sessione» (un errore
//   della lettura ferma la richiesta con 500), poi nell'ordine: originHost (401 FOREIGN_HOST_SESSION con i cookie fatti
//   scadere), elenco consentito per host (404), checkSessionPolicy (sessione scaduta revocata: sugli endpoint di login
//   si prosegue come anonimi, sugli altri 401 SESSION_EXPIRED), la sessione enrollment ammessa solo alla registrazione
//   della passkey, i campi trustDevice, disableSession e createSession rifiutati, il blocco di admin:reset-2fa per una
//   sessione dell'utente sui cambi di fattore, su /change-password e su /factor-enroll/* (ACC-T04b, 409
//   ACCOUNT_RESET_IN_PROGRESS; una lettura non riuscita ferma la richiesta con 500), le regole di ACC-008
//   (factor-rules.ts), e le annotazioni su ctx.context per gli hook dopo (rememberMe dalla query del login con
//   passkey, riga twoFactor non verificata).
//   Gli ultimi passi prima dell'endpoint sono i contatori di ACC-004 (ACC-T04): l'attesa del ritardo per email su
//   /sign-in/email (login-failures.ts) e la riserva del tentativo sul secondo fattore all'accesso, su
//   /two-factor/verify-totp senza sessione e /two-factor/verify-backup-code (two-factor-failures.ts): una richiesta
//   rifiutata prima non conta.
// - Hook dopo gli endpoint: login con passkey (passkeyId, cookie riemesso secondo rememberMe, utente passato da
//   parseUserOutput), righe di registro ed email a ogni aggiunta e rimozione dei fattori e alla rigenerazione dei
//   codici di recupero (dopo la registrazione della passkey prima la riga, poi la promozione sul posto), dopo
//   /change-password riuscito la cancellazione delle sessioni provvisorie del TOTP e la riga password_changed (ACC-T04:
//   la riga si scrive anche se la cancellazione non riesce, poi l'errore risale), i contatori di ACC-004 (riga di
//   login_failures per una password sbagliata, cancellazione delle righe dell'email e della riga del secondo fattore a
//   login riuscito) e, ultimo su ogni percorso di login, il browser nuovo di ACC-005 (new-device.ts): così un suo errore
//   non salta la pulizia dei contatori. Su /list-sessions (ACC-006, ACC-T04b) la risposta, solo se è un elenco, diventa
//   publicSessionList(sessioni, adesso): niente campo token, niente sessioni scadute per ACC-007, nessuna scrittura.
// - ADM-T01 (07, note (5) e (6) del piano): la sessione enrollment nasce su /admin-enrollment/start (plugin
//   admin-enrollment, con i campi del plugin tenuti dall'hook di creazione); dopo /passkey/verify-registration la
//   sessione enrollment si cancella e i suoi cookie scadono nella risposta; per le aggiunte di fattori di un
//   amministratore con una sessione passkey la passkey della sessione deve essere stata creata dopo la nomina
//   (adminPasskeyDates, altrimenti 403 PASSKEY_REQUIRED).
// - Gli endpoint factor-enroll/* (factor-enroll.ts).
// - checkSessionPolicy(session, now), funzione pura delle durate di ACC-007, ed enforceSessionPolicy(session), che ne
//   applica la decisione con l'adattatore interno di Better Auth: revoca la sessione scaduta o aggiorna lastActivityAt.
// - publicSessionList(sessions, now), funzione pura del filtro di /list-sessions.
// Va registrato in plugins[] dopo twoFactor e passkey (03 §Better Auth): i suoi hook dopo vedono ctx.context.newSession
// già sistemata da quelli dei due plugin. pwnedCheck viene dopo di lui, così il suo hook prima di /reset-password gira
// dopo i controlli dell'host e dell'elenco consentito (03, riga di ACC-T03, nota (t) della sesta revisione).
import { tryGetCurrentAuthEndpointContext } from '@better-auth/core/context';
import { APIError, type BetterAuthPlugin, type GenericEndpointContext, type Session } from 'better-auth';
import { createAuthMiddleware, getSessionFromCtx, isAPIError } from 'better-auth/api';
import { deleteSessionCookie, setSessionCookie } from 'better-auth/cookies';
import { parseUserOutput } from 'better-auth/db';
import { withoutAddress } from '@/lib/errors';
import {
  adminPasskeyDates,
  deletePendingVerifications,
  deleteUnverifiedTwoFactor,
  findPasskey,
  hasUnverifiedTwoFactor,
  isPlatformAdmin,
  userFactors,
} from '@/server/db/auth-counters';
import { auditUser } from '@/server/db/platform-audit';
import { enqueueEmail } from '@/server/email/enqueue';
import type { FactorMethod } from '@/server/email/templates/factor-changes';
import { getAppBoss } from '@/server/jobs/app-boss';
import { factorEnrollEndpoints } from './factor-enroll';
import { checkFactorChange, type FactorChange } from './factor-rules';
import { authHostKind, isEndpointAllowed, loginHosts } from './host-endpoints';
import { delayPasswordLogin, recordPasswordLogin } from './login-failures';
import { recordLoginDevice } from './new-device';
import { requestHeader, requestMeta } from './request-meta';
import { assertNoAccountResetLock } from './reset-lock';
import { clearTwoFactorLoginFailures, pendingTwoFactorUser, reserveTwoFactorLoginAttempt } from './two-factor-failures';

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

/** Una sessione dell'elenco di /list-sessions: i campi di ACC-007 e, fra gli altri, il token. */
type ListedSession = PolicySession & { token?: unknown };

/**
 * Il filtro della risposta di /list-sessions (ACC-006, r. 116; nota (3) del piano di ACC-T04b), funzione pura: le
 * stesse sessioni, nello stesso ordine, ciascuna senza il campo `token` (la credenziale del cookie, che il JavaScript
 * della pagina non deve vedere) e con gli altri campi così come sono, meno quelle che checkSessionPolicy dà per scadute
 * a `now` (ACC-007), che Better Auth elencherebbe ancora perché guarda solo il suo expiresAt. Le sessioni nate su admin
 * restano. L'elenco ricevuto e le sue sessioni non cambiano.
 */
export function publicSessionList<T extends ListedSession>(sessions: readonly T[], now: Date): Omit<T, 'token'>[] {
  return sessions
    .filter((session) => checkSessionPolicy(session, now).outcome === 'ok')
    .map((session) => {
      const copy: Partial<T> = { ...session };
      delete copy.token;
      return copy as Omit<T, 'token'>;
    });
}

/** La sessione che Better Auth sta per scrivere. */
type PendingSession = Session & Record<string, unknown>;

/** La riga di session con i campi aggiuntivi. */
type PolicySessionRow = Session & {
  kind: string;
  originHost: string;
  rememberMe: boolean;
  authenticatedAt: Date;
  lastActivityAt: Date;
  passkeyId?: string | null;
  fromInvite?: boolean | null;
  factorEnrollUntil?: Date | null;
};

/** Lo stato che l'hook prima degli endpoint annota su ctx.context per gli hook successivi. */
interface PolicyState {
  /** Login con passkey: `?rememberMe=1` nella query di /passkey/verify-authentication. */
  rememberMeFromQuery?: boolean;
  /** /two-factor/verify-totp con una sessione: è l'aggiunta del TOTP (ACC-008), non un login. */
  totpActivation?: boolean;
  /** La riga di twoFactor era non verificata prima di verify-totp con una sessione. */
  twoFactorWasUnverified?: boolean;
  /**
   * Il TOTP era attivo prima di /two-factor/disable: Better Auth risponde 200 anche se non lo è, e solo una rimozione
   * vera scrive two_factor_disabled e l'email (ACC-008).
   */
  totpWasEnabled?: boolean;
  /** L'utente del tentativo sul secondo fattore riservato prima dell'endpoint (contatore di ACC-004). */
  twoFactorCounterUserId?: string;
}

/** I percorsi dei login che finiscono con una sessione definitiva: quelli del browser nuovo (ACC-005). */
const DEVICE_LOGIN_PATHS = new Set([
  '/sign-in/email',
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
  '/passkey/verify-authentication',
  '/invites/accept',
]);

/** L'accettazione di un invito: un login con la password appena scelta, con fromInvite (ACC-T06, piano (4)(c)). */
const INVITE_ACCEPT_PATH = '/invites/accept';

/** I percorsi del secondo fattore all'accesso, quelli del contatore per utente (ACC-004). */
const TWO_FACTOR_LOGIN_PATHS = new Set(['/two-factor/verify-totp', '/two-factor/verify-backup-code']);

/** L'email del corpo della richiesta, se è una stringa. */
function bodyEmail(body: unknown): string | null {
  const email = (body as { email?: unknown } | undefined)?.email;
  return typeof email === 'string' ? email : null;
}

/** I percorsi di login e il loro `kind` (ACC-003). */
const LOGIN_KINDS: ReadonlyMap<string, SessionKind> = new Map([
  ['/sign-in/email', 'password'],
  ['/passkey/verify-authentication', 'passkey'],
  ['/two-factor/verify-totp', 'password_totp'],
  ['/two-factor/verify-backup-code', 'password_totp'],
]);

/** Le rotazioni riconosciute dal percorso, con una sessione precedente dello stesso utente (prima regola). */
const ROTATION_PATHS = new Set([
  '/two-factor/verify-totp',
  '/two-factor/enable',
  '/two-factor/disable',
  '/change-password',
]);

/** La conferma del link di registrazione della passkey del pannello (plugin admin-enrollment, ADM-T01). */
const ADMIN_ENROLLMENT_PATH = '/admin-enrollment/start';

/** Il 403 dei percorsi che non creano sessioni. */
const notASessionPath = () => new APIError('FORBIDDEN', { message: 'Questo percorso non crea sessioni.' });

/** La sessione precedente nel contesto, se è dello stesso utente della sessione in creazione. */
function previousSessionOf(ctx: GenericEndpointContext, userId: string): PolicySessionRow | null {
  const current = (ctx.context as { session?: { session?: PolicySessionRow } | null }).session;
  const previous = current?.session;
  return previous !== undefined && previous.userId === userId ? previous : null;
}

/**
 * databaseHooks.session.create.before. Su un percorso di login non copia nulla dalla sessione del contesto (03 §Plugin
 * `sessionPolicy`, prima regola): `kind` dal percorso, `authenticatedAt` adesso, `originHost` dall'header Host,
 * `rememberMe` dalla scadenza (Better Auth dà 1 giorno senza "ricordami" e session.expiresIn con) o, per la passkey,
 * dalla query del login; passkeyId nullo. Su una rotazione con una sessione precedente dello stesso utente copia `kind`,
 * `authenticatedAt` e `rememberMe` (verify-totp da `password` promuove a password_totp con authenticatedAt adesso) e,
 * su /change-password, che crea la sessione senza la vecchia, anche passkeyId. fromInvite e factorEnrollUntil tornano
 * sempre nulli. Ogni altro percorso, e una rotazione senza sessione precedente dello stesso utente, è rifiutato. Poi,
 * su ogni sessione che nasce, il blocco di admin:reset-2fa (ACC-014, r. 111; nota (8) del piano di ACC-T04b): letto una
 * volta, dopo il rifiuto dei percorsi che non creano sessioni, con l'utente della sessione in creazione; con il blocco
 * valido 409 ACCOUNT_RESET_IN_PROGRESS, e senza l'adattatore interno o con una lettura non riuscita l'errore risale
 * e la sessione non nasce (il controllo fallisce chiuso, mai il 409).
 */
export async function beforeSessionCreate(
  session: PendingSession,
  ctx: GenericEndpointContext | null | undefined,
): Promise<{ data: PendingSession }> {
  if (!ctx) {
    throw new Error('sessionPolicy: una sessione nasce solo dentro un endpoint di Better Auth.');
  }
  const host = requestHeader(ctx, 'host')?.toLowerCase();
  if (host === undefined || host === null || host === '') {
    throw new Error('sessionPolicy: manca l’header Host della richiesta che crea la sessione.');
  }
  const data = sessionData(session, ctx, host);
  await assertNoAccountResetLock(ctx.context.internalAdapter, session.userId);
  return { data };
}

/**
 * I campi della sessione in creazione (beforeSessionCreate): la rotazione riconosciuta dal percorso, con una sessione
 * precedente dello stesso utente, oppure il login del percorso; ogni altro percorso è rifiutato con il 403.
 */
function sessionData(session: PendingSession, ctx: GenericEndpointContext, host: string): PendingSession {
  const now = new Date();
  const base = { ...session, originHost: host, fromInvite: null, factorEnrollUntil: null };
  const previous = previousSessionOf(ctx, session.userId);
  if (ROTATION_PATHS.has(ctx.path) && previous !== null) {
    const promote = ctx.path === '/two-factor/verify-totp' && previous.kind === 'password';
    return {
      ...base,
      kind: promote ? 'password_totp' : previous.kind,
      authenticatedAt: promote ? now : previous.authenticatedAt,
      rememberMe: previous.rememberMe,
      ...(ctx.path === '/change-password' ? { passkeyId: previous.passkeyId ?? null } : {}),
    };
  }
  // ACC-T06, piano (4)(c): l'accettazione di un invito è un login con la password appena scelta (03 §Plugin `invites`,
  // passo 7): rememberMe sempre falso e fromInvite vero, senza copiare nulla dalla sessione del contesto.
  if (ctx.path === INVITE_ACCEPT_PATH) {
    return { ...base, kind: 'password', rememberMe: false, fromInvite: true, authenticatedAt: now, passkeyId: null };
  }
  // ADM-T01, nota (5) del piano: la conferma del link di registrazione della passkey del pannello. Il plugin
  // admin-enrollment crea la sessione con kind 'enrollment', rememberMe falso e authenticatedAt della conferma: l'hook li
  // tiene, senza copiare nulla dalla sessione del contesto, e rifiuta ogni altro kind.
  if (ctx.path === ADMIN_ENROLLMENT_PATH) {
    if (session.kind !== 'enrollment') throw notASessionPath();
    const confirmedAt = session.authenticatedAt instanceof Date ? session.authenticatedAt : now;
    return { ...base, kind: 'enrollment', rememberMe: false, authenticatedAt: confirmedAt, passkeyId: null };
  }
  const kind = LOGIN_KINDS.get(ctx.path);
  if (kind === undefined) throw notASessionPath();
  const remaining = new Date(session.expiresAt).getTime() - now.getTime();
  const rememberMe =
    ctx.path === '/passkey/verify-authentication'
      ? (ctx.context as PolicyState).rememberMeFromQuery === true
      : remaining > (SESSION_EXPIRES_IN_SECONDS * SECOND_MS) / 2;
  return { ...base, kind, rememberMe, authenticatedAt: now, passkeyId: null };
}

/** databaseHooks.session.create.after: la riga session_created (OPS-020). */
async function afterSessionCreate(session: Session, ctx: GenericEndpointContext | null | undefined): Promise<void> {
  await auditUser({
    userId: session.userId,
    action: 'session_created',
    objectType: 'session',
    objectId: session.id,
    ...requestMeta(ctx ?? tryGetCurrentAuthEndpointContext()),
  });
}

/** databaseHooks.session.delete.after: la riga session_revoked (OPS-020), unico scrittore di questa azione. */
async function afterSessionDelete(session: Session, ctx: GenericEndpointContext | null | undefined): Promise<void> {
  await auditUser({
    userId: session.userId,
    action: 'session_revoked',
    objectType: 'session',
    objectId: session.id,
    ...requestMeta(ctx ?? tryGetCurrentAuthEndpointContext()),
  });
}

/** Le operazioni dell'adattatore interno che servono a enforceSessionPolicy. */
interface SessionWriter {
  deleteSession(token: string): Promise<unknown>;
  updateSession(token: string, data: Record<string, unknown>): Promise<unknown>;
}

/** La sessione come la restituisce Better Auth, con i campi di ACC-007 e il token. */
export type EnforcedSession = PolicySession & { token: string };

/**
 * Applica checkSessionPolicy adesso: revoca la sessione scaduta, oppure aggiorna lastActivityAt. Usata da
 * requireShopAccess, requireAdmin e dall'hook prima di ogni endpoint (che passa il proprio adattatore interno). Senza
 * adattatore, l'istanza di Better Auth si importa al momento della chiamata: auth.ts importa questo plugin.
 */
export async function enforceSessionPolicy(
  session: EnforcedSession,
  writer?: SessionWriter,
): Promise<SessionPolicyDecision> {
  const now = new Date();
  const decision = checkSessionPolicy(session, now);
  if (decision.outcome === 'ok' && !decision.touchActivity) return decision;
  let adapter = writer;
  if (adapter === undefined) {
    const { getAuth } = await import('./auth');
    adapter = (await getAuth().$context).internalAdapter;
  }
  if (decision.outcome === 'expired') await adapter.deleteSession(session.token);
  else await adapter.updateSession(session.token, { lastActivityAt: now });
  return decision;
}

/**
 * Gli endpoint di login: con una sessione scaduta si prosegue come anonimi. Non /two-factor/verify-backup-code, che
 * con una sessione, anche scaduta, risponde già 404 dall'elenco per host (03, riga di ACC-T03, nota (r) della sesta
 * revisione).
 */
const LOGIN_ENDPOINTS = new Set([
  '/sign-in/email',
  '/passkey/generate-authenticate-options',
  '/passkey/verify-authentication',
  '/two-factor/verify-totp',
  '/request-password-reset',
  '/reset-password',
  '/invites/accept',
  '/admin-enrollment/start',
]);

/** Gli endpoint della registrazione della passkey, gli unici di una sessione enrollment. */
const PASSKEY_REGISTRATION = new Set(['/passkey/generate-register-options', '/passkey/verify-registration']);

/** Il cambio di fattori dell'endpoint (ACC-008), se c'è; verify-totp lo è solo con una sessione. */
function factorChangeOf(path: string, hasSession: boolean): FactorChange | null {
  if (PASSKEY_REGISTRATION.has(path)) return 'add-passkey';
  if (path === '/two-factor/enable') return 'add-totp';
  if (path === '/two-factor/verify-totp') return hasSession ? 'add-totp' : null;
  if (path === '/passkey/delete-passkey') return 'remove-passkey';
  if (path === '/two-factor/disable') return 'remove-totp';
  if (path === '/two-factor/generate-backup-codes') return 'regenerate-backup-codes';
  return null;
}

/**
 * I percorsi che il blocco di admin:reset-2fa ferma per una sessione dell'utente oltre ai cambi di fattore (ACC-014,
 * r. 113 e r. 114): il cambio della password e i due endpoint del link di conferma del primo fattore.
 */
const lockedDuringReset = (path: string) => path === '/change-password' || path.startsWith('/factor-enroll/');

/**
 * Il 404 di un endpoint non consentito su quell'host: lo stesso stato di una route inesistente, con il corpo JSON degli
 * altri errori di Better Auth (una route sconosciuta a Better Auth risponde 404 con il corpo vuoto). Il messaggio è in
 * italiano: da ACC-T06 NOT_FOUND è fra i codici del progetto di auth-client.ts, che le pagine mostrano così come sono
 * (00 §7; revisione di ACC-T06, prima lettura, punto basso 1).
 */
const notFound = () => new APIError('NOT_FOUND', { code: 'NOT_FOUND', message: 'Operazione non disponibile.' });

/** Un campo del corpo grezzo, se c'è (con qualunque valore). */
function bodyHas(body: unknown, field: string): boolean {
  return typeof body === 'object' && body !== null && Object.hasOwn(body, field);
}

interface CookieSpec {
  name: string;
  attributes: { path?: string; sameSite?: string; httpOnly?: boolean; secure?: boolean };
}

/** Una riga Set-Cookie che fa scadere il cookie, con gli stessi nome, percorso e attributi. */
function expiredCookieLine({ name, attributes }: CookieSpec): string {
  const sameSite = attributes.sameSite ?? 'lax';
  return [
    `${name}=`,
    'Max-Age=0',
    `Path=${attributes.path ?? '/'}`,
    ...(attributes.httpOnly === false ? [] : ['HttpOnly']),
    'Secure',
    `SameSite=${sameSite.charAt(0).toUpperCase()}${sameSite.slice(1)}`,
  ].join('; ');
}

interface AuthCookies {
  sessionToken: CookieSpec;
  sessionData: CookieSpec;
}

/** Gli header che fanno scadere il cookie di sessione e quello dei dati in cache (00 §4.6). */
function expiredSessionHeaders(cookies: AuthCookies): Headers {
  const headers = new Headers();
  headers.append('set-cookie', expiredCookieLine(cookies.sessionToken));
  headers.append('set-cookie', expiredCookieLine(cookies.sessionData));
  return headers;
}

/**
 * Il 500 della sessione che non si riesce a leggere (nota (k)); con l'errore della lettura in `cause`, se c'è: ormai
 * senza valori (auth-adapter.ts), il router di Better Auth lo scrive nel log con il codice SQLSTATE, e better-call non lo
 * mette nel corpo della risposta (03, riga di ACC-T03, nota (l) della quinta revisione).
 */
function sessionReadFailed(cause?: unknown): APIError {
  return new APIError('INTERNAL_SERVER_ERROR', {
    code: 'FAILED_TO_GET_SESSION',
    message: 'Non è stato possibile leggere la sessione: riprova tra poco.',
    ...(cause === undefined ? {} : { cause }),
  });
}

/**
 * La sessione del cookie per l'hook prima degli endpoint, letta come fa getSessionFromCtx di Better Auth (senza la
 * cache dei cookie e senza rinnovo), ma senza che un errore della lettura diventi «nessuna sessione» (03, riga di
 * ACC-T03, nota (k) della quarta revisione). getSessionFromCtx restituisce null anche quando la lettura fallisce: con
 * un cookie di sessione firmato e nessuna sessione, la riga si rilegge con l'adattatore interno. Se anche questa
 * lettura fallisce, o se trova una sessione valida che la prima non ha restituito, la richiesta si ferma qui con 500:
 * l'endpoint rileggerebbe la sessione dal cookie senza i controlli dell'hook. L'errore della seconda lettura va in
 * `cause`: quando la prima non ha trovato la sessione, senza errore, è l'unica traccia del guasto nel log.
 */
async function loadSession(ctx: GenericEndpointContext, cookies: AuthCookies) {
  const loaded = await getSessionFromCtx(ctx, { disableRefresh: true, disableCookieCache: true });
  if (loaded !== null) return loaded;
  const token = await ctx.getSignedCookie(cookies.sessionToken.name, ctx.context.secret);
  if (!token) return null;
  const row = await ctx.context.internalAdapter.findSession(token).catch((error: unknown) => {
    throw sessionReadFailed(error);
  });
  if (row !== null && row.session.expiresAt.getTime() >= Date.now()) throw sessionReadFailed();
  return null;
}

export interface SessionPolicyOptions {
  /** PUBLIC_BASE_DOMAIN: il dominio della piattaforma, oppure localhost; senza, si legge dall'ambiente. */
  publicBaseDomain?: string;
}

/** Il plugin: campi aggiuntivi, hook del database, hook prima e dopo gli endpoint, endpoint factor-enroll/*. */
export function sessionPolicy(options: SessionPolicyOptions = {}) {
  const domain = () => (options.publicBaseDomain ?? process.env.PUBLIC_BASE_DOMAIN ?? 'localhost').toLowerCase();
  const appUrl = () => {
    const hosts = loginHosts(domain());
    return `${hosts.protocol}://${hosts.app}`;
  };
  const securityUrl = () => `${appUrl()}/sicurezza`;
  const recoveryUrl = () => `${appUrl()}/recupera-password`;

  /**
   * Riga di registro ed email per un cambio di fattore riuscito, già avvenuto nell'endpoint (03, riga di ACC-T03, nota
   * (i) della quarta revisione). Se la riga di registro non si scrive l'errore risale e la risposta è 500. Se l'email
   * non si accoda (anche quando pg-boss non parte), la risposta resta quella dell'endpoint, l'email si perde e il log
   * scrive l'azione e la causa senza l'indirizzo, come l'avviso del webhook di FON-T10 (nota (5)).
   */
  async function recordFactorChange(
    user: { id: string; email: string },
    action: string,
    objectType: string,
    objectId: string,
    email:
      { template: 'factor-added' | 'factor-removed'; method: FactorMethod } | { template: 'backup-codes-regenerated' },
    meta: ReturnType<typeof requestMeta>,
  ): Promise<void> {
    await auditUser({ userId: user.id, action, objectType, objectId, ...meta });
    const at = new Date().toISOString();
    try {
      const boss = await getAppBoss();
      if (email.template === 'backup-codes-regenerated') {
        await enqueueEmail(boss, {
          to: user.email,
          template: email.template,
          data: { at, securityUrl: securityUrl() },
        });
      } else {
        await enqueueEmail(boss, {
          to: user.email,
          template: email.template,
          data: { method: email.method, at, securityUrl: securityUrl() },
        });
      }
    } catch (error) {
      console.error(
        `Cambio di fattori registrato (${action}), ma l'email ${email.template} non è stata accodata ` +
          `(${withoutAddress(error, user.email)}).`,
      );
    }
  }

  const beforeEndpoint = createAuthMiddleware(async (ctx) => {
    const path = ctx.path;
    const state = ctx.context as unknown as PolicyState;
    const host = requestHeader(ctx, 'host')?.toLowerCase() ?? '';
    const hostKind = authHostKind(host, domain());
    if (hostKind === null) throw notFound();
    const cookies = ctx.context.authCookies as unknown as AuthCookies;

    // 1. originHost: una sessione nata su un altro host non vale, e il suo cookie sparisce. Un errore della lettura
    // ferma la richiesta con 500 (loadSession).
    const loaded = await loadSession(ctx, cookies);
    const current = loaded?.session as PolicySessionRow | undefined;
    if (current !== undefined && current.originHost?.toLowerCase() !== host) {
      throw new APIError(
        'UNAUTHORIZED',
        { code: 'FOREIGN_HOST_SESSION', message: 'La sessione appartiene a un altro indirizzo.' },
        expiredSessionHeaders(cookies),
      );
    }
    const userId = loaded?.user.id;
    // is_platform_admin serve all'elenco di admin e alle regole di ACC-008: si legge solo in quei casi.
    const possibleChange = factorChangeOf(path, current !== undefined);
    const admin =
      userId !== undefined && (hostKind === 'admin' || possibleChange !== null) ? await isPlatformAdmin(userId) : false;

    // 2. Elenco consentito per host.
    if (!isEndpointAllowed({ host: hostKind, path, sessionKind: current?.kind ?? null, isPlatformAdmin: admin })) {
      throw notFound();
    }

    // 3. Durata della sessione (ACC-007).
    if (current !== undefined && loaded !== null) {
      const decision = await enforceSessionPolicy(current, ctx.context.internalAdapter);
      if (decision.outcome === 'expired') {
        if (!LOGIN_ENDPOINTS.has(path)) {
          throw new APIError(
            'UNAUTHORIZED',
            { code: 'SESSION_EXPIRED', message: 'La sessione è scaduta: entra di nuovo.' },
            expiredSessionHeaders(cookies),
          );
        }
        for (const cookie of [cookies.sessionToken, cookies.sessionData]) {
          ctx.setCookie(cookie.name, '', { ...(cookie.attributes as Record<string, unknown>), maxAge: 0 });
        }
        ctx.context.session = null;
      }
    }
    const session = ctx.context.session === null ? undefined : current;
    // Il cambio di fattori con la sessione rimasta dopo il controllo della durata: verify-totp con una sessione appena
    // revocata è un login.
    const factorChange = factorChangeOf(path, session !== undefined);

    // 4. Sessione enrollment: solo la registrazione della passkey.
    if (session?.kind === 'enrollment' && !PASSKEY_REGISTRATION.has(path)) {
      throw new APIError('FORBIDDEN', {
        code: 'ENROLLMENT_SESSION',
        message: 'Questa sessione serve solo a registrare la passkey.',
      });
    }

    // 5. Campi rifiutati.
    if (path.startsWith('/two-factor/') && bodyHas(ctx.body, 'trustDevice')) {
      throw new APIError('BAD_REQUEST', {
        code: 'TRUST_DEVICE_NOT_ALLOWED',
        message: 'Il dispositivo fidato non si usa: il codice va inserito a ogni accesso.',
      });
    }
    if (path === '/two-factor/verify-backup-code' && bodyHas(ctx.body, 'disableSession')) {
      throw new APIError('BAD_REQUEST', {
        code: 'DISABLE_SESSION_NOT_ALLOWED',
        message: 'Il codice di recupero si usa solo per entrare.',
      });
    }
    if (path === '/passkey/verify-registration' && bodyHas(ctx.body, 'createSession')) {
      throw new APIError('BAD_REQUEST', {
        code: 'CREATE_SESSION_NOT_ALLOWED',
        message: 'La registrazione della passkey non apre una sessione nuova.',
      });
    }

    // 6. Blocco di admin:reset-2fa (ACC-014, r. 113 e r. 183; nota (8) del piano di ACC-T04b), prima delle regole di
    // ACC-008: per una sessione dell'utente bloccato i cambi di fattore, /change-password e /factor-enroll/* rispondono
    // 409 ACCOUNT_RESET_IN_PROGRESS. Si legge solo su questi percorsi, non a ogni richiesta; una lettura non riuscita,
    // o l'adattatore che manca, fermano la richiesta con 500 (l'errore non è un APIError e Better Auth lo rilancia).
    if (session !== undefined && loaded !== null && (factorChange !== null || lockedDuringReset(path))) {
      await assertNoAccountResetLock(ctx.context.internalAdapter, loaded.user.id);
    }

    // 7. Regole di ACC-008. Un cambio di fattori senza sessione si ferma qui, con il 401 che l'endpoint darebbe
    // comunque: le regole non si saltano se la lettura della sessione nell'hook non è riuscita.
    if (factorChange !== null && (session === undefined || loaded === null)) {
      throw new APIError('UNAUTHORIZED', { code: 'UNAUTHORIZED', message: 'Serve una sessione: entra di nuovo.' });
    }
    if (factorChange !== null && session !== undefined && loaded !== null) {
      const factors = await userFactors(loaded.user.id);
      if (path === '/two-factor/disable') state.totpWasEnabled = factors.totpEnabled;
      // Variante amministratore (ADM-T01, nota (6) del piano): per le aggiunte con una sessione passkey, la data di
      // nomina e quella della passkey della sessione (per id e utente), lette solo in questo caso.
      const adminDates =
        admin && session.kind === 'passkey' && (factorChange === 'add-passkey' || factorChange === 'add-totp')
          ? await adminPasskeyDates(loaded.user.id, session.passkeyId ?? null)
          : {};
      const decision = checkFactorChange({
        ...adminDates,
        change: factorChange,
        session: {
          kind: session.kind,
          authenticatedAt: session.authenticatedAt,
          fromInvite: session.fromInvite ?? null,
          factorEnrollUntil: session.factorEnrollUntil ?? null,
        },
        factors,
        isPlatformAdmin: admin,
        now: new Date(),
      });
      if (!decision.allowed) {
        throw new APIError('FORBIDDEN', { code: decision.code, message: FACTOR_MESSAGES[decision.code] });
      }
    }

    // 8. Annotazioni per gli hook successivi.
    if (path === '/passkey/verify-authentication') {
      const fromUrl = ctx.request === undefined ? null : new URL(ctx.request.url).searchParams.get('rememberMe');
      const fromQuery = (ctx.query as { rememberMe?: unknown } | undefined)?.rememberMe;
      state.rememberMeFromQuery = (fromUrl ?? fromQuery) === '1';
    }
    if (path === '/two-factor/verify-totp' && session !== undefined && loaded !== null) {
      state.totpActivation = true;
      state.twoFactorWasUnverified = await hasUnverifiedTwoFactor(loaded.user.id);
    }

    // 9. Contatori di ACC-004, gli ultimi passi prima dell'endpoint. Il ritardo per email dei login con password:
    // l'email si legge solo se è una stringa, e un conteggio non riuscito ferma la richiesta con 500.
    if (path === '/sign-in/email') {
      const email = bodyEmail(ctx.body);
      if (email !== null) await delayPasswordLogin(email, ctx.context.secret);
    }
    // Il contatore per utente del secondo fattore, solo all'accesso (verify-totp con una sessione è l'attivazione di
    // ACC-008): senza una sessione provvisoria valida non fa nulla, e l'endpoint risponde comunque con un errore.
    if (TWO_FACTOR_LOGIN_PATHS.has(path) && session === undefined) {
      const userId = await pendingTwoFactorUser(ctx);
      if (userId !== null) {
        await reserveTwoFactorLoginAttempt(ctx, userId, { recoveryUrl: recoveryUrl(), securityUrl: securityUrl() });
        state.twoFactorCounterUserId = userId;
      }
    }
  });

  const afterPasskeyLogin = createAuthMiddleware(async (ctx) => {
    const created = ctx.context.newSession;
    if (created === null || created === undefined || isAPIError(ctx.context.returned)) return;
    const state = ctx.context as unknown as PolicyState;
    const rememberMe = state.rememberMeFromQuery === true;
    const credentialID = (ctx.body as { response?: { id?: unknown } } | undefined)?.response?.id;
    const passkey = typeof credentialID === 'string' ? await findPasskey(credentialID, created.user.id) : null;
    const session = { ...created.session, passkeyId: passkey?.id ?? null };
    if (passkey !== null) {
      await ctx.context.internalAdapter.updateSession(created.session.token, { passkeyId: passkey.id });
    }
    const withPasskey = { session, user: created.user };
    await setSessionCookie(ctx, withPasskey, !rememberMe);
    return ctx.json({ session, user: parseUserOutput(ctx.context.options, created.user) });
  });

  const afterFactorChange = createAuthMiddleware(async (ctx) => {
    if (isAPIError(ctx.context.returned)) return;
    const path = ctx.path;
    const state = ctx.context as unknown as PolicyState;
    const current = ctx.context.session;
    if (current === null || current === undefined) return;
    const user = { id: current.user.id, email: current.user.email };
    const meta = requestMeta(ctx);
    if (path === '/passkey/verify-registration') {
      const returned = ctx.context.returned as { id?: unknown } | undefined;
      const passkeyId = typeof returned?.id === 'string' ? returned.id : null;
      if (passkeyId === null) return;
      const row = current.session as PolicySessionRow;
      const recordAdded = () =>
        recordFactorChange(
          user,
          'passkey_added',
          'passkey',
          passkeyId,
          { template: 'factor-added', method: 'passkey' },
          meta,
        );
      // Prima la riga di registro e l'email: la passkey è già salvata, e la promozione della sessione e la pulizia
      // delle righe non verificate ne sono parte (03, riga di ACC-T03, nota (s) della sesta revisione). La sessione
      // enrollment si chiude anche se la riga non si scrive (area 07: chiusa a registrazione avvenuta); quella
      // password si promuove solo dopo la riga.
      if (row.kind === 'enrollment') {
        try {
          await recordAdded();
        } finally {
          await ctx.context.internalAdapter.deleteSession(row.token);
        }
        // ADM-T01, nota (5) del piano: anche i cookie della sessione chiusa scadono nella risposta (dopo un errore
        // qui sopra la risposta è comunque un errore, e la riga della sessione non c'è più).
        deleteSessionCookie(ctx);
      } else {
        await recordAdded();
        await ctx.context.internalAdapter.updateSession(row.token, { kind: 'passkey', authenticatedAt: new Date() });
      }
      await deleteUnverifiedTwoFactor(user.id);
      return;
    }
    if (path === '/two-factor/verify-totp') {
      if (state.totpActivation !== true || state.twoFactorWasUnverified !== true) return;
      await recordFactorChange(
        user,
        'two_factor_enabled',
        'user',
        user.id,
        { template: 'factor-added', method: 'totp' },
        meta,
      );
      return;
    }
    if (path === '/passkey/delete-passkey') {
      const id = (ctx.body as { id?: unknown } | undefined)?.id;
      if (typeof id !== 'string') return;
      await recordFactorChange(
        user,
        'passkey_removed',
        'passkey',
        id,
        { template: 'factor-removed', method: 'passkey' },
        meta,
      );
      return;
    }
    if (path === '/two-factor/disable') {
      if (state.totpWasEnabled !== true) return;
      await recordFactorChange(
        user,
        'two_factor_disabled',
        'user',
        user.id,
        { template: 'factor-removed', method: 'totp' },
        meta,
      );
      return;
    }
    if (path === '/two-factor/generate-backup-codes') {
      await recordFactorChange(
        user,
        'backup_codes_regenerated',
        'user',
        user.id,
        { template: 'backup-codes-regenerated' },
        meta,
      );
    }
  });

  /**
   * Dopo /change-password riuscito: prima la cancellazione delle sessioni provvisorie del TOTP dell'utente (righe
   * 2fa-*, ACC-T04: un cambio di password non tocca i link di recupero), poi la riga password_changed (03 §Registro
   * delle azioni a livello di utente; riga di ACC-T03, nota (w) della sesta revisione), scritta anche se la
   * cancellazione non è riuscita, poi l'errore della cancellazione. Better Auth riscrive la password con il suo
   * adattatore, senza righe. La sessione è quella della richiesta, che sensitiveSessionMiddleware lascia in ctx.context
   * anche con revokeOtherSessions. Se una scrittura non riesce la risposta è 500 a password già cambiata, come per la
   * nota (i).
   */
  const afterPasswordChange = createAuthMiddleware(async (ctx) => {
    if (isAPIError(ctx.context.returned)) return;
    const current = ctx.context.session;
    if (current === null || current === undefined) return;
    let cleanupError: unknown;
    try {
      await deletePendingVerifications(current.user.id, { resetLinks: false });
    } catch (error) {
      cleanupError = error;
    }
    await auditUser({
      userId: current.user.id,
      action: 'password_changed',
      objectType: 'user',
      objectId: current.user.id,
      ...requestMeta(ctx),
    });
    if (cleanupError !== undefined) throw cleanupError;
  });

  /**
   * Dopo /list-sessions (ACC-006, r. 116; nota (3) del piano di ACC-T04b): solo se la risposta è un elenco, la
   * sostituisce con publicSessionList adesso, anche per auth.api.listSessions; nessuna scrittura, perché le sessioni
   * scadute per ACC-007 le revoca l'hook prima degli endpoint quando qualcuno le usa. Le altre risposte (il 401 senza
   * sessione, il 500 dell'endpoint) passano invariate.
   */
  const afterListSessions = createAuthMiddleware(async (ctx) => {
    const returned: unknown = ctx.context.returned;
    if (!Array.isArray(returned)) return;
    return ctx.json(publicSessionList(returned as ListedSession[], new Date()));
  });

  /**
   * Dopo /sign-in/email (ACC-004, ritardo per email): una riga di login_failures solo per il 401
   * INVALID_EMAIL_OR_PASSWORD; un login con la password giusta, anche con la risposta { twoFactorRedirect }, cancella
   * le righe dell'email. Gli altri errori non sono password sbagliate. Le scritture non cambiano la risposta.
   */
  const afterPasswordLogin = createAuthMiddleware(async (ctx) => {
    const email = bodyEmail(ctx.body);
    if (email === null) return;
    const returned = ctx.context.returned;
    if (isAPIError(returned)) {
      const code = (returned.body as { code?: unknown } | undefined)?.code;
      if (code === 'INVALID_EMAIL_OR_PASSWORD') await recordPasswordLogin('failed', email, ctx.context.secret);
      return;
    }
    await recordPasswordLogin('succeeded', email, ctx.context.secret);
  });

  /**
   * Dopo il secondo fattore all'accesso (ACC-004, contatore per utente): a verifica riuscita, con la sessione
   * definitiva, la riga del contatore si cancella. Un errore dell'endpoint non cambia nulla: il tentativo è già contato.
   */
  const afterTwoFactorLogin = createAuthMiddleware(async (ctx) => {
    const userId = (ctx.context as unknown as PolicyState).twoFactorCounterUserId;
    if (userId === undefined || isAPIError(ctx.context.returned)) return;
    const created = ctx.context.newSession;
    if (created === null || created === undefined) return;
    await clearTwoFactorLoginFailures(userId);
  });

  /**
   * Il browser nuovo di ACC-005, ultimo hook dopo ogni login che finisce con una sessione definitiva: in 1.7.29
   * newSession lo scrive ogni setSessionCookie, anche fuori dai login, per questo i percorsi sono elencati, e
   * verify-totp con una sessione (l'attivazione di ACC-008) non conta.
   */
  const afterNewDevice = createAuthMiddleware(async (ctx) => {
    if (isAPIError(ctx.context.returned)) return;
    if ((ctx.context as unknown as PolicyState).totpActivation === true) return;
    const created = ctx.context.newSession;
    if (created === null || created === undefined) return;
    await recordLoginDevice(ctx, { id: created.user.id, email: created.user.email }, securityUrl());
  });

  return {
    id: 'session-policy',
    schema: { session: { fields: SESSION_FIELDS } },
    init() {
      return {
        options: {
          databaseHooks: {
            session: {
              create: { before: beforeSessionCreate, after: afterSessionCreate },
              delete: { after: afterSessionDelete },
            },
          },
        },
      };
    },
    endpoints: factorEnrollEndpoints(options.publicBaseDomain ?? process.env.PUBLIC_BASE_DOMAIN ?? 'localhost'),
    hooks: {
      before: [{ matcher: () => true, handler: beforeEndpoint }],
      after: [
        { matcher: (ctx) => ctx.path === '/passkey/verify-authentication', handler: afterPasskeyLogin },
        {
          matcher: (ctx) =>
            [
              '/passkey/verify-registration',
              '/two-factor/verify-totp',
              '/passkey/delete-passkey',
              '/two-factor/disable',
              '/two-factor/generate-backup-codes',
            ].includes(ctx.path ?? ''),
          handler: afterFactorChange,
        },
        { matcher: (ctx) => ctx.path === '/change-password', handler: afterPasswordChange },
        { matcher: (ctx) => ctx.path === '/list-sessions', handler: afterListSessions },
        // I contatori di ACC-004 prima del browser nuovo di ACC-005, l'ultimo: un suo errore non salta la pulizia.
        { matcher: (ctx) => ctx.path === '/sign-in/email', handler: afterPasswordLogin },
        { matcher: (ctx) => TWO_FACTOR_LOGIN_PATHS.has(ctx.path ?? ''), handler: afterTwoFactorLogin },
        { matcher: (ctx) => DEVICE_LOGIN_PATHS.has(ctx.path ?? ''), handler: afterNewDevice },
      ],
    },
  } satisfies BetterAuthPlugin;
}

const FACTOR_MESSAGES = {
  RECENT_STRONG_AUTH_REQUIRED:
    "Per cambiare i metodi di accesso serve un accesso con la passkey o con l'app di autenticazione di meno di 5 minuti.",
  FACTOR_ENROLL_CONFIRMATION_REQUIRED:
    'Per attivare il primo metodo di accesso conferma il link che ti mandiamo per email.',
  LAST_FACTOR: "Questo è l'ultimo metodo di accesso: aggiungine prima un altro.",
  PASSKEY_REQUIRED:
    'Per cambiare i metodi di accesso di un amministratore serve un accesso con una passkey registrata dopo la nomina.',
} as const;

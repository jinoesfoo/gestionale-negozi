// Endpoint dell'account e stato della pagina /sicurezza (03 ACC-006 e ACC-014; §Endpoint dell'account, r. 121-123;
// r. 106 e r. 128; ACC-T04b, note (4)-(7) del piano e note della fase test (a), (b) e (d)).
// - Passi comuni delle route di /api/account/*, in quest'ordine: l'host deve essere app (authHostKind), altrimenti 404
//   NOT_FOUND; la sessione si legge con auth.api.getSession e gli header della richiesta, quindi attraverso l'hook di
//   sessionPolicy: un suo APIError (il 401 SESSION_EXPIRED o FOREIGN_HOST_SESSION) si restituisce con il suo stato, il
//   suo corpo e i suoi header, cioè con le righe Set-Cookie che fanno scadere i cookie; nessuna sessione dà 401
//   UNAUTHORIZED, e così, per difesa (r. 106), una sessione con originHost diverso da app che l'hook avesse lasciato
//   passare; poi il corpo, che deve essere JSON, altrimenti 400 INVALID_BODY. Ogni errore ha il corpo { code, message }
//   con un messaggio in italiano, come quelli di Better Auth, così la pagina lo legge con errorMessage. Le route
//   passano la Request e leggono solo request.headers, mai next/headers. Un errore imprevisto dà 500 { code, message },
//   con la sola causa nel log (00 §4.2).
// - revokeSessionById, POST /api/account/sessions/revoke { sessionId } (r. 123): sessionId stringa non vuota,
//   altrimenti 400 INVALID_BODY; l'id della sessione corrente dà 400 CURRENT_SESSION (si chiude con «Esci»); la
//   sessione si cerca per id e utente con l'adattatore di Better Auth (non trovata: 404 SESSION_NOT_FOUND, senza
//   effetti) e si chiude con auth.api.revokeSession({ body: { token }, headers }) e gli stessi header, così la riga
//   session_revoked, scritta solo dall'hook session.delete.after dentro il contesto di /revoke-session, ha IP e
//   user-agent della richiesta. La route non scrive righe e il token non lascia il server; { status: false } dà 500
//   SESSION_NOT_REVOKED.
// - changeRecoveryPhone, POST /api/account/recovery-phone { phone } (r. 122, nota (7) del piano), nell'ordine: i passi
//   comuni; il blocco di admin:reset-2fa (riga account-reset-lock: valida: 409 ACCOUNT_RESET_IN_PROGRESS; una lettura
//   non riuscita ferma la richiesta con 500); la regola della sessione (checkRecoveryPhoneChange: 403
//   RECENT_STRONG_AUTH_REQUIRED); il formato del numero (normalizeRecoveryPhone: 400 INVALID_PHONE, anche per un corpo
//   JSON che non è un oggetto); il numero salvato, letto con findUserById: uguale, 200 senza scritture né riserva; la
//   riserva del cambio, al più uno ogni platform.recoveryPhone.minIntervalSeconds (429 RECOVERY_PHONE_TOO_SOON con
//   Retry-After, i secondi che mancano); la scrittura con internalAdapter.updateUser (non riuscita: riserva cancellata
//   e 500); recovery_phone_changed con i soli numeri mascherati (non scritta: 500 a numero cambiato, senza email);
//   l'email recovery-phone-changed (non accodata: 200 e il log). Nei log mai l'indirizzo né i numeri, interi o
//   mascherati.
// - securityPageState(headers), lo stato della pagina /sicurezza (nota (6) del piano, nota (b) della fase test): null
//   senza una sessione valida (il 401 dell'hook vale come sessione assente), altrimenti un oggetto costruito campo per
//   campo, il solo che arriva al componente client: niente token, niente numero intero, niente chiave pubblica né
//   credentialID.
import { type APIError, isAPIError } from 'better-auth/api';
import { platform } from '@/config/platform';
import { withoutAddress } from '@/lib/errors';
import {
  isPlatformAdmin,
  releaseRecoveryPhoneChange,
  reserveRecoveryPhoneChange,
  type UserFactors,
  userFactors,
} from '@/server/db/auth-counters';
import { auditUser } from '@/server/db/platform-audit';
import { enqueueEmail } from '@/server/email/enqueue';
import { getAppBoss } from '@/server/jobs/app-boss';
import { getAuth } from './auth';
import {
  checkFactorChange,
  checkRecoveryPhoneChange,
  type FactorChange,
  type FactorRuleCode,
  type FactorSession,
} from './factor-rules';
import { authHostKind, loginHosts } from './host-endpoints';
import { describeDevice } from './new-device';
import { maskPhone, normalizeRecoveryPhone } from './recovery-phone';
import { requestMeta } from './request-meta';
import { ACCOUNT_RESET_IN_PROGRESS, ACCOUNT_RESET_IN_PROGRESS_MESSAGE, isAccountResetLocked } from './reset-lock';

/** I messaggi degli errori delle route, in italiano: dicono cosa è successo e cosa fare (00 §7). */
const MESSAGES = {
  NOT_FOUND: 'Questa operazione non è disponibile a questo indirizzo.',
  UNAUTHORIZED: 'Serve una sessione: entra di nuovo.',
  INVALID_BODY: 'La richiesta non è valida: ricarica la pagina e riprova.',
  CURRENT_SESSION: 'Questa è la sessione che stai usando: per chiuderla usa «Esci».',
  SESSION_NOT_FOUND: 'La sessione non esiste più: ricarica la pagina.',
  SESSION_NOT_REVOKED: 'La sessione non è stata chiusa: riprova.',
  INVALID_PHONE: 'Il numero deve iniziare con il prefisso internazionale, per esempio +39 333 123 4567.',
  INTERNAL_SERVER_ERROR: "Non è stato possibile completare l'operazione: riprova tra poco.",
} as const;

/** Il 403 del cambio del numero (r. 122): la pagina chiede di uscire e rientrare con la passkey o il TOTP. */
function strongAuthMessage(admin: boolean): string {
  const recent = `di meno di ${platform.factors.recentAuthMinutes} minuti`;
  return admin
    ? 'Per cambiare il numero di recupero di un amministratore della piattaforma serve un accesso con la passkey ' +
        `${recent}: esci e rientra con la passkey.`
    : "Per cambiare il numero di recupero serve un accesso con la passkey o con l'app di autenticazione " +
        `${recent}: esci e rientra.`;
}

/** Il 429 del cambio del numero, con i secondi che mancano alla scadenza della riserva. */
function tooSoonMessage(seconds: number): string {
  return `Hai appena cambiato il numero: riprova fra ${seconds} ${seconds === 1 ? 'secondo' : 'secondi'}.`;
}

/** Una risposta d'errore della route: { code, message } con lo stato dato. */
function errorResponse(status: number, code: string, message: string, headers?: HeadersInit): Response {
  return Response.json({ code, message }, { status, headers });
}

const internalError = () => errorResponse(500, 'INTERNAL_SERVER_ERROR', MESSAGES.INTERNAL_SERVER_ERROR);

/**
 * La risposta di un APIError di Better Auth o dei suoi hook: il suo stato, il codice e il messaggio del suo corpo (mai
 * `cause`) e i suoi header, compresi i Set-Cookie a Max-Age=0 dell'hook di sessionPolicy.
 */
function apiErrorResponse(error: APIError): Response {
  const body = (error.body ?? {}) as { code?: unknown; message?: unknown };
  const code = typeof body.code === 'string' && body.code !== '' ? body.code : String(error.status);
  const message =
    typeof body.message === 'string' && body.message.trim() !== '' ? body.message : MESSAGES.INTERNAL_SERVER_ERROR;
  return errorResponse(error.statusCode, code, message, new Headers(error.headers));
}

/** PUBLIC_BASE_DOMAIN in minuscolo, letto quando serve. */
function baseDomain(): string {
  const value = process.env.PUBLIC_BASE_DOMAIN;
  if (value === undefined || value === '') throw new Error('Manca PUBLIC_BASE_DOMAIN.');
  return value.toLowerCase();
}

/** L'host di app (con la porta 3000 in sviluppo). */
const appHost = () => loginHosts(baseDomain()).app;

/** Il link alla pagina /sicurezza, per l'email del cambio del numero. */
function securityUrl(): string {
  const hosts = loginHosts(baseDomain());
  return `${hosts.protocol}://${hosts.app}/sicurezza`;
}

const isAppHost = (host: string | null) => authHostKind(host ?? '', baseDomain()) === 'app';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** I campi del progetto sulla sessione (sessionPolicy) che servono qui. */
interface PolicyFields {
  kind?: string | null;
  originHost?: string | null;
  authenticatedAt?: Date | string | null;
  lastActivityAt?: Date | string | null;
  fromInvite?: boolean | null;
  factorEnrollUntil?: Date | string | null;
}

/** La sessione come la elenca Better Auth (list-sessions, get-session), con i campi che mostra la pagina. */
type ListedSession = PolicyFields & {
  id: string;
  createdAt: Date | string;
  ipAddress?: string | null;
  userAgent?: string | null;
};

/** Chi chiama un endpoint dell'account: la sua sessione e l'utente. */
interface Caller {
  sessionId: string;
  userId: string;
  email: string;
  /** I campi della sessione per le regole di ACC-008 e del numero di recupero. */
  rule: FactorSession;
  /** La sessione così com'è, per l'elenco della pagina. */
  session: ListedSession;
}

/** La sessione letta da auth.api.getSession, o null se è nata su un altro host (03 r. 106: vale solo quella di app). */
function callerOf(found: { session: { id: string; createdAt: Date }; user: { id: string; email: string } }) {
  const session = found.session as ListedSession;
  if (session.originHost?.toLowerCase() !== appHost()) return null;
  const caller: Caller = {
    sessionId: session.id,
    userId: found.user.id,
    email: found.user.email,
    rule: {
      kind: session.kind ?? '',
      authenticatedAt: new Date(session.authenticatedAt ?? Number.NaN),
      fromInvite: session.fromInvite ?? null,
      factorEnrollUntil: session.factorEnrollUntil == null ? null : new Date(session.factorEnrollUntil),
    },
    session,
  };
  return caller;
}

/** I dati personali da togliere dai log della richiesta: l'indirizzo dell'utente e i numeri di telefono. */
interface PersonalData {
  email: string;
  phones: string[];
}

/** La causa di un errore per il log, senza l'indirizzo né i numeri, interi, in sole cifre o mascherati (00 §4.2). */
function causeOf(error: unknown, personal: PersonalData): string {
  let text = withoutAddress(error, personal.email);
  for (const phone of personal.phones) {
    for (const form of [phone, phone.replace(/\D/g, ''), maskPhone(phone)]) {
      if (form !== '') text = text.replaceAll(form, '<numero>');
    }
  }
  return text;
}

/**
 * I passi comuni delle route (r. 121): l'host, la sessione e il corpo, nell'ordine. Restituisce la risposta d'errore,
 * oppure chi chiama e il corpo JSON letto.
 */
async function readAccountRequest(
  request: Request,
  personal: PersonalData,
): Promise<Response | { caller: Caller; body: unknown }> {
  if (!isAppHost(request.headers.get('host'))) return errorResponse(404, 'NOT_FOUND', MESSAGES.NOT_FOUND);
  let found;
  try {
    found = await getAuth().api.getSession({ headers: request.headers });
  } catch (error) {
    if (isAPIError(error)) return apiErrorResponse(error);
    throw error;
  }
  const caller = found === null ? null : callerOf(found);
  if (caller === null) return errorResponse(401, 'UNAUTHORIZED', MESSAGES.UNAUTHORIZED);
  personal.email = caller.email;
  let body: unknown;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return errorResponse(400, 'INVALID_BODY', MESSAGES.INVALID_BODY);
  }
  return { caller, body };
}

/** Esegue l'endpoint; un errore imprevisto dà 500 { code, message }, con la sola causa nel log. */
async function guarded(what: string, run: (personal: PersonalData) => Promise<Response>): Promise<Response> {
  const personal: PersonalData = { email: '', phones: [] };
  try {
    return await run(personal);
  } catch (error) {
    console.error(`${what}: richiesta non riuscita (${causeOf(error, personal)}).`);
    return internalError();
  }
}

/** POST /api/account/sessions/revoke { sessionId }: chiude un'altra sessione dell'utente (03 r. 123). */
export async function revokeSessionById(request: Request): Promise<Response> {
  return guarded('Chiusura di una sessione per id', async (personal) => {
    const read = await readAccountRequest(request, personal);
    if (read instanceof Response) return read;
    const { caller, body } = read;
    const sessionId = isRecord(body) ? body.sessionId : undefined;
    if (typeof sessionId !== 'string' || sessionId === '') {
      return errorResponse(400, 'INVALID_BODY', MESSAGES.INVALID_BODY);
    }
    if (sessionId === caller.sessionId) return errorResponse(400, 'CURRENT_SESSION', MESSAGES.CURRENT_SESSION);
    const auth = getAuth();
    const { adapter } = await auth.$context;
    const target = await adapter.findOne<{ token: string }>({
      model: 'session',
      where: [
        { field: 'id', value: sessionId },
        { field: 'userId', value: caller.userId },
      ],
    });
    if (target === null) return errorResponse(404, 'SESSION_NOT_FOUND', MESSAGES.SESSION_NOT_FOUND);
    let result: { status: boolean };
    try {
      result = await auth.api.revokeSession({ body: { token: target.token }, headers: request.headers });
    } catch (error) {
      if (isAPIError(error)) return apiErrorResponse(error);
      throw error;
    }
    if (result.status !== true) {
      console.error(
        'Chiusura di una sessione per id: /revoke-session ha risposto { status: false }, la sessione resta.',
      );
      return errorResponse(500, 'SESSION_NOT_REVOKED', MESSAGES.SESSION_NOT_REVOKED);
    }
    return Response.json({ status: true });
  });
}

/** Il numero di recupero salvato dell'utente (la riga grezza: returned: false lo toglie solo dalle risposte). */
async function savedRecoveryPhone(userId: string): Promise<string | null> {
  const { internalAdapter } = await getAuth().$context;
  const user = (await internalAdapter.findUserById(userId)) as { recoveryPhone?: unknown } | null;
  return typeof user?.recoveryPhone === 'string' && user.recoveryPhone !== '' ? user.recoveryPhone : null;
}

const maskedOrNull = (phone: string | null) => (phone === null ? null : maskPhone(phone));

/** POST /api/account/recovery-phone { phone }: cambia o toglie il numero di recupero (03 r. 122). */
export async function changeRecoveryPhone(request: Request): Promise<Response> {
  return guarded('Numero di recupero', async (personal) => {
    const read = await readAccountRequest(request, personal);
    if (read instanceof Response) return read;
    const { caller, body } = read;
    const { userId } = caller;
    // Il formato si controlla dopo il blocco e la regola della sessione; il numero chiesto serve già ai log.
    const requested = normalizeRecoveryPhone(isRecord(body) ? body.phone : undefined);
    if (requested.valid && requested.phone !== null) personal.phones.push(requested.phone);
    const { internalAdapter } = await getAuth().$context;

    let locked: boolean;
    try {
      locked = await isAccountResetLocked(internalAdapter, userId);
    } catch (error) {
      console.error(`Numero di recupero: il blocco di admin:reset-2fa non si legge (${causeOf(error, personal)}).`);
      return internalError();
    }
    if (locked) return errorResponse(409, ACCOUNT_RESET_IN_PROGRESS, ACCOUNT_RESET_IN_PROGRESS_MESSAGE);

    const admin = await isPlatformAdmin(userId);
    const rule = checkRecoveryPhoneChange({ session: caller.rule, isPlatformAdmin: admin, now: new Date() });
    if (!rule.allowed) return errorResponse(403, rule.code, strongAuthMessage(admin));
    if (!requested.valid) return errorResponse(400, 'INVALID_PHONE', MESSAGES.INVALID_PHONE);

    const before = await savedRecoveryPhone(userId);
    if (before !== null) personal.phones.push(before);
    const after = requested.phone;
    if (before === after) return Response.json({ recoveryPhone: maskedOrNull(after) });

    const reservation = await reserveRecoveryPhoneChange(userId, platform.recoveryPhone.minIntervalSeconds);
    if (!reservation.reserved) {
      const seconds = reservation.retryAfterSeconds;
      return errorResponse(429, 'RECOVERY_PHONE_TOO_SOON', tooSoonMessage(seconds), { 'retry-after': String(seconds) });
    }

    try {
      await internalAdapter.updateUser(userId, { recoveryPhone: after });
    } catch (error) {
      // Un errore del server non blocca l'utente per un minuto: la riserva si cancella.
      console.error(`Numero di recupero non scritto (${causeOf(error, personal)}).`);
      await releaseRecoveryPhoneChange(userId).catch((releaseError: unknown) => {
        console.error(
          `Numero di recupero: la riserva del cambio non è stata cancellata (${causeOf(releaseError, personal)}).`,
        );
      });
      return internalError();
    }

    // Da qui il numero è cambiato: la riserva resta. Senza la riga di registro la risposta è 500 e l'email non parte.
    const masked = { before: maskedOrNull(before), after: maskedOrNull(after) };
    try {
      await auditUser({
        userId,
        action: 'recovery_phone_changed',
        objectType: 'user',
        objectId: userId,
        before: { recoveryPhone: masked.before },
        after: { recoveryPhone: masked.after },
        ...requestMeta({ headers: request.headers }),
      });
    } catch (error) {
      console.error(
        'Numero di recupero cambiato, ma la riga recovery_phone_changed non è stata scritta ' +
          `(${causeOf(error, personal)}).`,
      );
      return internalError();
    }

    try {
      await enqueueEmail(await getAppBoss(), {
        to: caller.email,
        template: 'recovery-phone-changed',
        data: { at: new Date().toISOString(), before: masked.before, after: masked.after, securityUrl: securityUrl() },
      });
    } catch (error) {
      console.error(
        "Numero di recupero cambiato, ma l'email recovery-phone-changed non è stata accodata " +
          `(${causeOf(error, personal)}).`,
      );
    }
    return Response.json({ recoveryPhone: masked.after });
  });
}

// --- Stato della pagina /sicurezza ---

/** Lo stato di un pulsante: permesso, oppure disattivato con il codice della spiegazione. */
export type ButtonState = { allowed: true } | { allowed: false; code: FactorRuleCode };

export interface SecurityButtons {
  addPasskey: ButtonState;
  addTotp: ButtonState;
  removePasskey: ButtonState;
  removeTotp: ButtonState;
  changePhone: ButtonState;
}

/** Una sessione dell'elenco: dispositivo, luogo («app» o pannello), inizio e ultima attività in ISO, IP. */
export interface SecuritySession {
  id: string;
  current: boolean;
  device: string;
  place: 'app' | 'admin';
  startedAt: string;
  lastActivityAt: string;
  ip: string | null;
}

/** Una passkey: nome e data di creazione in ISO. */
export interface SecurityPasskey {
  id: string;
  name: string | null;
  createdAt: string | null;
}

export interface SecurityPageState {
  sessions: SecuritySession[];
  passkeys: SecurityPasskey[];
  totpEnabled: boolean;
  /** Il numero di recupero mascherato (`+`, sette `•` e le ultime 4 cifre), o null. */
  phone: string | null;
  isPlatformAdmin: boolean;
  /** Nessuna passkey e TOTP spento: la pagina propone /attiva-accesso. */
  needsFirstFactor: boolean;
  buttons: SecurityButtons;
}

/** La passkey come la elenca /passkey/list-user-passkeys: si leggono solo id, nome e data. */
interface ListedPasskey {
  id: string;
  name?: string | null;
  createdAt?: Date | string | null;
}

const toIso = (value: Date | string) => new Date(value).toISOString();

function pageSession(row: ListedSession, currentId: string, domain: string): SecuritySession {
  return {
    id: row.id,
    current: row.id === currentId,
    device: describeDevice(row.userAgent),
    place: authHostKind(row.originHost ?? '', domain) === 'admin' ? 'admin' : 'app',
    startedAt: toIso(row.authenticatedAt ?? row.createdAt),
    lastActivityAt: toIso(row.lastActivityAt ?? row.createdAt),
    ip: typeof row.ipAddress === 'string' && row.ipAddress !== '' ? row.ipAddress : null,
  };
}

/** La sessione corrente per prima, poi le altre per ultima attività, dalla più recente. */
function pageSessions(listed: readonly ListedSession[], caller: Caller): SecuritySession[] {
  const domain = baseDomain();
  const current = listed.find((row) => row.id === caller.sessionId) ?? caller.session;
  const others = listed
    .filter((row) => row.id !== caller.sessionId)
    .map((row) => pageSession(row, caller.sessionId, domain))
    .sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt) || a.id.localeCompare(b.id));
  return [pageSession(current, caller.sessionId, domain), ...others];
}

function pagePasskeys(listed: readonly ListedPasskey[]): SecurityPasskey[] {
  return listed
    .map((row) => ({
      id: row.id,
      name: typeof row.name === 'string' ? row.name : null,
      createdAt: row.createdAt == null ? null : toIso(row.createdAt),
    }))
    .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.id.localeCompare(b.id));
}

const buttonOf = (decision: ButtonState): ButtonState =>
  decision.allowed ? { allowed: true } : { allowed: false, code: decision.code };

/**
 * Lo stato dei pulsanti (nota (5) del piano): per «Rimuovi» prima l'ultimo fattore (LAST_FACTOR se passkey + TOTP
 * attivo ≤ 1, qualunque sia la sessione), poi la regola della sessione di checkFactorChange; le aggiunte con
 * checkFactorChange e il cambio del numero con checkRecoveryPhoneChange. Ogni voce si calcola sempre, anche per un
 * pulsante che la pagina non mostra. La difesa resta l'hook prima degli endpoint e la route del numero.
 */
function pageButtons(caller: Caller, factors: UserFactors, admin: boolean, now: Date): SecurityButtons {
  const decide = (change: FactorChange) =>
    buttonOf(checkFactorChange({ change, session: caller.rule, factors, isPlatformAdmin: admin, now }));
  const lastFactor = factors.passkeys + (factors.totpEnabled ? 1 : 0) <= 1;
  const remove = (change: FactorChange): ButtonState =>
    lastFactor ? { allowed: false, code: 'LAST_FACTOR' } : decide(change);
  return {
    addPasskey: decide('add-passkey'),
    addTotp: decide('add-totp'),
    removePasskey: remove('remove-passkey'),
    removeTotp: remove('remove-totp'),
    changePhone: buttonOf(checkRecoveryPhoneChange({ session: caller.rule, isPlatformAdmin: admin, now })),
  };
}

async function buildSecurityPageState(headers: Headers): Promise<SecurityPageState | null> {
  const auth = getAuth();
  const found = await auth.api.getSession({ headers });
  const caller = found === null ? null : callerOf(found);
  if (caller === null) return null;
  // Le sessioni arrivano già senza token e senza quelle scadute per ACC-007 (filtro di list-sessions, nota (3)).
  const listed: unknown = await auth.api.listSessions({ headers });
  const passkeys: unknown = await auth.api.listPasskeys({ headers });
  const [factors, admin, phone] = await Promise.all([
    userFactors(caller.userId),
    isPlatformAdmin(caller.userId),
    savedRecoveryPhone(caller.userId),
  ]);
  return {
    sessions: pageSessions(Array.isArray(listed) ? (listed as ListedSession[]) : [], caller),
    passkeys: pagePasskeys(Array.isArray(passkeys) ? (passkeys as ListedPasskey[]) : []),
    totpEnabled: factors.totpEnabled,
    phone: maskedOrNull(phone),
    isPlatformAdmin: admin,
    needsFirstFactor: factors.passkeys === 0 && !factors.totpEnabled,
    buttons: pageButtons(caller, factors, admin, new Date()),
  };
}

/**
 * Lo stato della pagina /sicurezza per gli header della richiesta, oppure null senza una sessione valida di app: senza
 * cookie, con una sessione nata su admin o scaduta per ACC-007 (il 401 dell'hook di sessionPolicy vale come sessione
 * assente). Ogni altro errore risale.
 */
export async function securityPageState(headers: Headers): Promise<SecurityPageState | null> {
  if (!isAppHost(headers.get('host'))) return null;
  try {
    return await buildSecurityPageState(headers);
  } catch (error) {
    if (isAPIError(error) && error.statusCode === 401) return null;
    throw error;
  }
}

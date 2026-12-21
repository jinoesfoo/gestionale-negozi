// Percorsi di accesso per i test d'integrazione di ACC-T03 e ACC-T04 (progetto int-app: usa l'istanza di Better Auth
// dell'app). Le richieste passano da auth.handler come dietro il proxy (tests/fixtures/auth.ts); il proprietario legge e
// retrodata le righe (00 §5), scrive le passkey senza cerimonia WebAuthn (la cerimonia vera è negli e2e) e legge il
// registro di piattaforma; app_jobs legge le email accodate in pgboss.job. Tabelle e colonne di Better Auth hanno i
// nomi fisici singolari e in camelCase, tra virgolette (00 §6).
// Da ACC-T04 (03, nota (10) del suo piano) i login degli aiuti entrano di norma da un browser già noto all'utente: la
// coppia (utente, hash) è scritta dal proprietario in known_logins e il cookie __Host-known va con la richiesta, così i
// login dei test non accodano l'email del browser nuovo di ACC-005 (i test di ACC-005 chiedono `knownDevice: false`).
// Gli hash di known_logins e login_failures si calcolano qui con le formule della specifica (oracolo indipendente dal
// codice: 03, note (5) e (9) del piano di ACC-T04, e note della fase test).
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { normalizeIP } from '@better-auth/core/utils/ip';
import type { Pool } from 'pg';
import { expect } from 'vitest';
import { getAuth } from '@/server/auth/auth';
import { openJobSecret } from '@/server/jobs/seal';
import { APP_HOST, type AuthCall, authRequest, cookiePair, type TestUser } from './auth';
import { rolePool } from './db';
import { secretFromTotpUri, totpCode } from './totp';

export const COOKIE = {
  session: '__Host-ba.session_token',
  sessionData: '__Host-ba.session_data',
  dontRemember: '__Host-ba.dont_remember',
  twoFactor: '__Host-ba.two_factor',
  /** Il browser riconosciuto di ACC-005 (03, ACC-T04): non firmato, per host. */
  known: '__Host-known',
} as const;

/** La risposta di Better Auth. */
export async function call(path: string, options: AuthCall = {}): Promise<Response> {
  return getAuth().handler(authRequest(path, options));
}

/** Il corpo JSON della risposta, o null se è vuoto. */
export async function bodyOf(response: Response): Promise<Record<string, unknown> | null> {
  const text = await response.text();
  return text === '' ? null : (JSON.parse(text) as Record<string, unknown> | null);
}

/** Lo stato e il codice d'errore della risposta (il corpo si consuma). */
export async function statusAndCode(response: Response): Promise<{ status: number; code: unknown }> {
  const body = await bodyOf(response).catch(() => null);
  return { status: response.status, code: body?.code };
}

/** Il token della sessione contenuto nella coppia `nome=valore` del cookie firmato. */
export function sessionTokenOf(cookie: string): string {
  const value = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
  return value.split('.')[0]!;
}

/** Gli header Set-Cookie della risposta per il cookie dato, nell'ordine. */
export function setCookieLines(response: Response, name: string): string[] {
  return response.headers.getSetCookie().filter((line) => line.startsWith(`${name}=`));
}

/** Vero se la riga Set-Cookie fa scadere il cookie. */
export const expiresCookie = (line: string) => /;\s*Max-Age=0(;|$)/i.test(line);

export interface SignIn {
  response: Response;
  /** La coppia `__Host-ba.session_token=<valore firmato>` da rimandare nell'header Cookie. */
  cookie: string;
}

export interface LoginOptions {
  rememberMe?: boolean;
  host?: string;
  /** Altri cookie da mandare con il login (coppie `nome=valore` separate da `; `). */
  cookie?: string;
  /**
   * Il browser è già noto all'utente (predefinito, true): il login manda il cookie __Host-known di una coppia scritta in
   * known_logins e non accoda l'email di ACC-005. Con false il login viene da un browser nuovo, salvo un __Host-known
   * passato in `cookie`.
   */
  knownDevice?: boolean;
  /** L'IP del client (x-forwarded-for, un solo indirizzo); senza, 127.0.0.1, l'IP esente dei test. */
  ip?: string;
  /** Lo user-agent del browser. */
  userAgent?: string;
}

// --- Browser già noti, hash e contatori (03 ACC-004 e ACC-005; ACC-T04) ---

/**
 * Un identificativo di browser come quello del cookie __Host-known: 32 byte casuali in base64url senza padding, 43
 * caratteri (03, nota (9) del piano di ACC-T04).
 */
export function newDeviceId(): string {
  return randomBytes(32).toString('base64url');
}

/** device_hash di known_logins: lo SHA-256 esadecimale della stringa dell'identificativo (00 §1, token casuale). */
export function deviceHashOf(id: string): string {
  return createHash('sha256').update(id).digest('hex');
}

/**
 * email_hash di login_failures: l'HMAC-SHA-256 esadecimale dell'email in minuscolo con una chiave derivata dal segreto
 * di Better Auth, cioè il digest binario (32 byte) dell'HMAC-SHA-256 dell'etichetta `login-failures` con il segreto
 * (03, nota (5) del piano di ACC-T04; 00 §1). Il segreto è BETTER_AUTH_SECRET di .env.test.
 */
export function emailHashOf(email: string): string {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (secret === undefined || secret === '') {
    throw new Error('Manca BETTER_AUTH_SECRET: il setup dei test di integrazione carica .env.test.');
  }
  const key = createHmac('sha256', secret).update('login-failures').digest();
  return createHmac('sha256', key).update(email.toLowerCase()).digest('hex');
}

/** L'identificativo del browser già noto di ciascun utente, scritto una volta sola per file di test. */
const knownDevices = new Map<string, string>();

/** La coppia `__Host-known=<id>` di un browser già noto all'utente: la riga di known_logins la scrive il proprietario. */
export async function knownDeviceCookie(userId: string): Promise<string> {
  let id = knownDevices.get(userId);
  if (id === undefined) {
    id = newDeviceId();
    await rolePool('owner').query(
      'INSERT INTO public.known_logins (user_id, device_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [userId, deviceHashOf(id)],
    );
    knownDevices.set(userId, id);
  }
  return `${COOKIE.known}=${id}`;
}

/** I cookie da mandare con un login: quelli dati e, salvo `knownDevice: false`, quello del browser già noto. */
async function loginCookie(user: TestUser, options: LoginOptions): Promise<string | undefined> {
  const known = options.knownDevice === false ? undefined : await knownDeviceCookie(user.id);
  const parts = [options.cookie, known].filter((part): part is string => part !== undefined && part !== '');
  return parts.length === 0 ? undefined : parts.join('; ');
}

/** Gli hash di known_logins dell'utente. */
export async function knownLoginsOf(userId: string): Promise<string[]> {
  const result = await rolePool('owner').query<{ device_hash: string }>(
    'SELECT device_hash FROM public.known_logins WHERE user_id = $1 ORDER BY first_seen_at, device_hash',
    [userId],
  );
  return result.rows.map((row) => row.device_hash);
}

/**
 * Un IP che il limitatore non esenta, diverso a ogni chiamata: un /64 casuale del prefisso di documentazione IPv6
 * 2001:db8::/32 (Better Auth conta gli IPv6 per /64), così i file di test che girano insieme non condividono i
 * contatori, e una riga rimasta da un'esecuzione di prima (le righe di rateLimit restano fino a 15 minuti) non pesa.
 */
export function testIp(): string {
  const group = () => randomBytes(2).toString('hex');
  return `2001:db8:${group()}:${group()}::1`;
}

/** L'IP come compare nella chiave di rateLimit (`<ip>|<percorso>`): normalizzato come fa Better Auth. */
export function rateLimitIp(ip: string): string {
  return normalizeIP(ip);
}

export interface RateLimitRow {
  key: string;
  count: number;
  /** Millisecondi dall'epoca. */
  lastRequest: number;
}

/** Le righe di rateLimit dell'IP, per chiave. */
export async function rateLimitRowsOf(ip: string): Promise<RateLimitRow[]> {
  const result = await rolePool('owner').query<{ key: string; count: number; lastRequest: string }>(
    'SELECT "key", "count", "lastRequest" FROM public."rateLimit" WHERE "key" LIKE $1 ORDER BY "key"',
    [`${rateLimitIp(ip)}|%`],
  );
  return result.rows.map((row) => ({ key: row.key, count: row.count, lastRequest: Number(row.lastRequest) }));
}

/** Cancella le righe di rateLimit dell'IP. */
export async function deleteRateLimitRows(ip: string): Promise<void> {
  await rolePool('owner').query('DELETE FROM public."rateLimit" WHERE "key" LIKE $1', [`${rateLimitIp(ip)}|%`]);
}

/** Cambia la riga di rateLimit `<ip>|<percorso>`: lastRequest retrodatato di quei secondi, e/o count (00 §5). */
export async function changeRateLimitRow(
  ip: string,
  path: string,
  change: { lastRequestSecondsAgo?: number; count?: number },
): Promise<void> {
  const result = await rolePool('owner').query(
    `UPDATE public."rateLimit"
        SET "lastRequest" = COALESCE($2::bigint, "lastRequest"), "count" = COALESCE($3::integer, "count")
      WHERE "key" = $1`,
    [
      `${rateLimitIp(ip)}|${path}`,
      change.lastRequestSecondsAgo === undefined ? null : Date.now() - change.lastRequestSecondsAgo * 1000,
      change.count ?? null,
    ],
  );
  expect(result.rowCount, `riga di rateLimit ${path}`).toBe(1);
}

/** Le date delle righe di login_failures dell'email (03 ACC-004), dalla più vecchia. */
export async function loginFailuresOf(email: string): Promise<Date[]> {
  const result = await rolePool('owner').query<{ failed_at: Date }>(
    'SELECT failed_at FROM public.login_failures WHERE email_hash = $1 ORDER BY failed_at',
    [emailHashOf(email)],
  );
  return result.rows.map((row) => row.failed_at);
}

/** Scrive righe di login_failures per l'email, retrodatate dei secondi dati (00 §5). */
export async function insertLoginFailures(email: string, secondsAgo: readonly number[]): Promise<void> {
  for (const seconds of secondsAgo) {
    await rolePool('owner').query(
      `INSERT INTO public.login_failures (email_hash, failed_at)
       VALUES ($1, now() - make_interval(secs => $2::double precision))`,
      [emailHashOf(email), seconds],
    );
  }
}

/** Cancella le righe di login_failures delle email date. */
export async function deleteLoginFailures(emails: readonly string[]): Promise<void> {
  if (emails.length === 0) return;
  await rolePool('owner').query('DELETE FROM public.login_failures WHERE email_hash = ANY($1::text[])', [
    emails.map(emailHashOf),
  ]);
}

export interface TwoFactorFailureRow {
  count: number;
  windowStart: Date;
  lastFailureAt: Date;
  alertedAt: Date | null;
}

/** La riga di two_factor_failures dell'utente (03 ACC-004, §Tabelle), o undefined. */
export async function twoFactorFailuresOf(userId: string): Promise<TwoFactorFailureRow | undefined> {
  const result = await rolePool('owner').query<TwoFactorFailureRow>(
    `SELECT count, window_start AS "windowStart", last_failure_at AS "lastFailureAt", alerted_at AS "alertedAt"
       FROM public.two_factor_failures WHERE user_id = $1`,
    [userId],
  );
  return result.rows[0];
}

/**
 * Scrive (o riscrive) la riga di two_factor_failures dell'utente con il proprietario (00 §5): count, e window_start e
 * last_failure_at retrodatati dei secondi dati (0 se mancano); alerted_at adesso con `alerted: true`, altrimenti NULL.
 */
export async function setTwoFactorFailures(
  userId: string,
  row: { count: number; windowStartSecondsAgo?: number; lastFailureSecondsAgo?: number; alerted?: boolean },
): Promise<void> {
  await rolePool('owner').query(
    `INSERT INTO public.two_factor_failures AS f (user_id, count, window_start, last_failure_at, alerted_at)
     VALUES ($1, $2, now() - make_interval(secs => $3::double precision),
             now() - make_interval(secs => $4::double precision), CASE WHEN $5::boolean THEN now() END)
     ON CONFLICT (user_id) DO UPDATE SET count = EXCLUDED.count, window_start = EXCLUDED.window_start,
       last_failure_at = EXCLUDED.last_failure_at, alerted_at = EXCLUDED.alerted_at`,
    [userId, row.count, row.windowStartSecondsAgo ?? 0, row.lastFailureSecondsAgo ?? 0, row.alerted ?? false],
  );
}

/** Retrodata le date della riga di two_factor_failures dell'utente dei secondi dati (00 §5). */
export async function backdateTwoFactorFailures(
  userId: string,
  change: { lastFailureSecondsAgo?: number; windowStartSecondsAgo?: number },
): Promise<void> {
  const result = await rolePool('owner').query(
    `UPDATE public.two_factor_failures
        SET last_failure_at = CASE WHEN $2::double precision IS NULL THEN last_failure_at
                                   ELSE now() - make_interval(secs => $2::double precision) END,
            window_start = CASE WHEN $3::double precision IS NULL THEN window_start
                                ELSE now() - make_interval(secs => $3::double precision) END
      WHERE user_id = $1`,
    [userId, change.lastFailureSecondsAgo ?? null, change.windowStartSecondsAgo ?? null],
  );
  expect(result.rowCount, 'riga di two_factor_failures da retrodatare').toBe(1);
}

export interface VerificationRow {
  identifier: string;
  value: string;
  expiresAt: Date;
}

/** Le righe di verification con il valore dato (di norma l'id dell'utente), per identificatore. */
export async function verificationRowsOf(value: string): Promise<VerificationRow[]> {
  const result = await rolePool('owner').query<VerificationRow>(
    `SELECT "identifier", "value", "expiresAt" FROM public."verification" WHERE "value" = $1 ORDER BY "identifier"`,
    [value],
  );
  return result.rows;
}

// --- Pagina /sicurezza, numero di recupero e reimpostazione del secondo fattore (03 ACC-006 e ACC-014; ACC-T04b) ---

/**
 * Il prefisso della riga di verification che blocca l'account durante `admin:reset-2fa` e per la quarantena dopo
 * (`account-reset-lock:<id dell'utente>`, value = id; 03 r. 183, nota (8) del piano di ACC-T04b). Scritto per intero
 * qui, senza importare il codice: un oracolo indipendente.
 */
export const RESET_LOCK_PREFIX = 'account-reset-lock:';

export interface ResetLockRow {
  id: string;
  value: string;
  expiresAt: Date;
}

/** Scrive una riga di blocco per l'utente, valida per i secondi dati (negativi: già scaduta), con il proprietario. */
export async function writeResetLock(
  userId: string,
  options: { validForSeconds?: number; value?: string } = {},
): Promise<void> {
  await rolePool('owner').query(
    `INSERT INTO public."verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now() + make_interval(secs => $4::double precision), now(), now())`,
    [randomUUID(), `${RESET_LOCK_PREFIX}${userId}`, options.value ?? userId, options.validForSeconds ?? 120],
  );
}

/** Le righe di blocco dell'utente (per identificatore), dalla più vecchia. */
export async function resetLockRows(userId: string): Promise<ResetLockRow[]> {
  const result = await rolePool('owner').query<ResetLockRow>(
    `SELECT "id", "value", "expiresAt" FROM public."verification" WHERE "identifier" = $1 ORDER BY "createdAt", "id"`,
    [`${RESET_LOCK_PREFIX}${userId}`],
  );
  return result.rows;
}

/** Fa scadere le righe di blocco dell'utente (expiresAt un secondo fa), come la fine della quarantena (00 §5). */
export async function expireResetLock(userId: string): Promise<void> {
  await rolePool('owner').query(
    `UPDATE public."verification" SET "expiresAt" = now() - interval '1 second' WHERE "identifier" = $1`,
    [`${RESET_LOCK_PREFIX}${userId}`],
  );
}

/** Scrive il numero di recupero dell'utente (o lo toglie con null) con il proprietario. */
export async function setRecoveryPhone(userId: string, phone: string | null): Promise<void> {
  const result = await rolePool('owner').query('UPDATE public."user" SET "recoveryPhone" = $2 WHERE "id" = $1', [
    userId,
    phone,
  ]);
  expect(result.rowCount, 'utente del numero di recupero').toBe(1);
}

/** Il numero di recupero salvato dell'utente, letto con il proprietario. */
export async function recoveryPhoneOf(userId: string): Promise<string | null> {
  const result = await rolePool('owner').query<{ phone: string | null }>(
    'SELECT "recoveryPhone" AS phone FROM public."user" WHERE "id" = $1',
    [userId],
  );
  expect(result.rows, 'utente del numero di recupero').toHaveLength(1);
  return result.rows[0]!.phone;
}

/** Il prefisso della riserva del cambio del numero di recupero (`recovery-phone-changed:<id>`, value = id). */
export const RECOVERY_PHONE_RESERVATION_PREFIX = 'recovery-phone-changed:';

/** Le righe della riserva del cambio del numero dell'utente. */
export async function recoveryPhoneReservationsOf(userId: string): Promise<VerificationRow[]> {
  const result = await rolePool('owner').query<VerificationRow>(
    `SELECT "identifier", "value", "expiresAt" FROM public."verification" WHERE "identifier" = $1`,
    [`${RECOVERY_PHONE_RESERVATION_PREFIX}${userId}`],
  );
  return result.rows;
}

/** Fa scadere la riserva del cambio del numero dell'utente: l'intervallo di un minuto è passato (00 §5). */
export async function expireRecoveryPhoneReservation(userId: string): Promise<void> {
  const result = await rolePool('owner').query(
    `UPDATE public."verification" SET "expiresAt" = now() - interval '1 second' WHERE "identifier" = $1`,
    [`${RECOVERY_PHONE_RESERVATION_PREFIX}${userId}`],
  );
  expect(result.rowCount, 'riserva del cambio del numero da far scadere').toBe(1);
}

/** Login con email e password di un utente senza TOTP; il test fallisce se non riesce. */
export async function signIn(user: TestUser, options: LoginOptions = {}): Promise<SignIn> {
  const response = await call('/sign-in/email', {
    host: options.host,
    cookie: await loginCookie(user, options),
    ip: options.ip,
    userAgent: options.userAgent,
    body: { email: user.email, password: user.password, rememberMe: options.rememberMe ?? true },
  });
  expect(response.status, 'login').toBe(200);
  const cookie = cookiePair(response, COOKIE.session);
  expect(cookie, `cookie ${COOKIE.session}`).toBeDefined();
  return { response, cookie: cookie! };
}

export interface SessionRow {
  id: string;
  token: string;
  userId: string;
  kind: string | null;
  originHost: string | null;
  rememberMe: boolean | null;
  authenticatedAt: Date | null;
  lastActivityAt: Date | null;
  passkeyId: string | null;
  fromInvite: boolean | null;
  factorEnrollUntil: Date | null;
  expiresAt: Date;
  createdAt: Date;
}

const SESSION_COLUMNS = `"id", "token", "userId", "kind", "originHost", "rememberMe", "authenticatedAt",
  "lastActivityAt", "passkeyId", "fromInvite", "factorEnrollUntil", "expiresAt", "createdAt"`;

/** Le righe di session dell'utente. */
export async function sessionsOf(owner: Pool, userId: string): Promise<SessionRow[]> {
  const result = await owner.query<SessionRow>(
    `SELECT ${SESSION_COLUMNS} FROM public."session" WHERE "userId" = $1 ORDER BY "createdAt", "id"`,
    [userId],
  );
  return result.rows;
}

/** La riga di session del cookie, o undefined. */
export async function sessionOf(owner: Pool, cookie: string): Promise<SessionRow | undefined> {
  const result = await owner.query<SessionRow>(`SELECT ${SESSION_COLUMNS} FROM public."session" WHERE "token" = $1`, [
    sessionTokenOf(cookie),
  ]);
  return result.rows[0];
}

export interface SessionChange {
  kind?: string;
  /** authenticatedAt = now() meno questi secondi. */
  authenticatedSecondsAgo?: number;
  /** createdAt = now() meno questi secondi (la freschezza di Better Auth guarda createdAt; ACC-T04b). */
  createdSecondsAgo?: number;
  /** lastActivityAt = now() meno questi secondi (ACC-007; ACC-T04b). */
  lastActivitySecondsAgo?: number;
  rememberMe?: boolean;
  fromInvite?: boolean | null;
  /** factorEnrollUntil = now() più questi secondi (negativi: nel passato), oppure null. */
  factorEnrollInSeconds?: number | null;
  passkeyId?: string | null;
}

/** Cambia i campi della sessione del cookie con il proprietario (00 §5). */
export async function changeSession(owner: Pool, cookie: string, change: SessionChange): Promise<void> {
  const sets: string[] = [];
  const values: unknown[] = [sessionTokenOf(cookie)];
  const add = (fragment: (index: number) => string, value: unknown) => {
    values.push(value);
    sets.push(fragment(values.length));
  };
  if (change.kind !== undefined) add((i) => `"kind" = $${i}`, change.kind);
  if (change.authenticatedSecondsAgo !== undefined) {
    add(
      (i) => `"authenticatedAt" = now() - make_interval(secs => $${i}::double precision)`,
      change.authenticatedSecondsAgo,
    );
  }
  if (change.createdSecondsAgo !== undefined) {
    add((i) => `"createdAt" = now() - make_interval(secs => $${i}::double precision)`, change.createdSecondsAgo);
  }
  if (change.lastActivitySecondsAgo !== undefined) {
    add(
      (i) => `"lastActivityAt" = now() - make_interval(secs => $${i}::double precision)`,
      change.lastActivitySecondsAgo,
    );
  }
  if (change.rememberMe !== undefined) add((i) => `"rememberMe" = $${i}`, change.rememberMe);
  if (change.fromInvite !== undefined) add((i) => `"fromInvite" = $${i}`, change.fromInvite);
  if (change.factorEnrollInSeconds !== undefined) {
    if (change.factorEnrollInSeconds === null) sets.push('"factorEnrollUntil" = NULL');
    else
      add(
        (i) => `"factorEnrollUntil" = now() + make_interval(secs => $${i}::double precision)`,
        change.factorEnrollInSeconds,
      );
  }
  if (change.passkeyId !== undefined) add((i) => `"passkeyId" = $${i}`, change.passkeyId);
  if (sets.length === 0) return;
  const result = await owner.query(`UPDATE public."session" SET ${sets.join(', ')} WHERE "token" = $1`, values);
  expect(result.rowCount, 'sessione da cambiare').toBe(1);
}

export interface PasskeyRow {
  id: string;
  name: string | null;
  userId: string;
  credentialID: string;
  createdAt: Date;
}

/**
 * Una passkey scritta dal proprietario, senza cerimonia WebAuthn: basta alle regole di aggiunta e rimozione di ACC-008,
 * che contano le righe di passkey dell'utente (la chiave pubblica non si usa).
 */
export async function insertPasskey(owner: Pool, userId: string, name = 'Passkey di prova'): Promise<PasskeyRow> {
  const id = randomUUID();
  const credentialID = randomBytes(16).toString('base64url');
  await owner.query(
    `INSERT INTO public."passkey" ("id", "name", "publicKey", "userId", "credentialID", "counter", "deviceType",
                                   "backedUp", "transports", "createdAt")
     VALUES ($1, $2, $3, $4, $5, 0, 'singleDevice', false, 'internal', now())`,
    [id, name, randomBytes(65).toString('base64'), userId, credentialID],
  );
  return { id, name, userId, credentialID, createdAt: new Date() };
}

/** Le passkey dell'utente. */
export async function passkeysOf(owner: Pool, userId: string): Promise<PasskeyRow[]> {
  const result = await owner.query<PasskeyRow>(
    `SELECT "id", "name", "userId", "credentialID", "createdAt" FROM public."passkey" WHERE "userId" = $1
      ORDER BY "createdAt", "id"`,
    [userId],
  );
  return result.rows;
}

export interface TwoFactorRow {
  id: string;
  verified: boolean | null;
  pendingSince: Date;
}

/** Le righe di twoFactor dell'utente. */
export async function twoFactorRowsOf(owner: Pool, userId: string): Promise<TwoFactorRow[]> {
  const result = await owner.query<TwoFactorRow>(
    `SELECT "id", "verified", "pending_since" AS "pendingSince" FROM public."twoFactor" WHERE "userId" = $1`,
    [userId],
  );
  return result.rows;
}

/** user.twoFactorEnabled. */
export async function twoFactorEnabledOf(owner: Pool, userId: string): Promise<boolean | null> {
  const result = await owner.query<{ enabled: boolean | null }>(
    'SELECT "twoFactorEnabled" AS enabled FROM public."user" WHERE "id" = $1',
    [userId],
  );
  return result.rows[0]?.enabled ?? null;
}

export interface TotpEnrollment {
  /** Il segreto base32 del link otpauth://. */
  secret: string;
  backupCodes: string[];
}

/** /two-factor/enable con la sessione del cookie; il test fallisce se non risponde 200. */
export async function enableTotp(user: TestUser, cookie: string, host?: string): Promise<TotpEnrollment> {
  const response = await call('/two-factor/enable', { host, cookie, body: { password: user.password } });
  const body = await bodyOf(response);
  expect(response.status, `/two-factor/enable: ${JSON.stringify(body)}`).toBe(200);
  const uri = body?.totpURI;
  expect(typeof uri, 'totpURI').toBe('string');
  return { secret: secretFromTotpUri(uri as string), backupCodes: (body?.backupCodes as string[] | undefined) ?? [] };
}

export interface ActiveTotp extends TotpEnrollment {
  /** Il cookie della sessione password_totp nata dalla verifica. */
  cookie: string;
}

/**
 * Attiva il TOTP di un utente senza fattori: login con password, sessione resa ammessa al primo fattore come quella di
 * invites/accept (fromInvite e authenticatedAt adesso, ACC-T06 non c'è ancora), /two-factor/enable e verify-totp.
 */
export async function activateTotp(owner: Pool, user: TestUser): Promise<ActiveTotp> {
  const { cookie } = await signIn(user);
  await changeSession(owner, cookie, { fromInvite: true, authenticatedSecondsAgo: 0 });
  const enrollment = await enableTotp(user, cookie);
  const response = await call('/two-factor/verify-totp', { cookie, body: { code: totpCode(enrollment.secret) } });
  expect(response.status, '/two-factor/verify-totp di attivazione').toBe(200);
  const rotated = cookiePair(response, COOKIE.session);
  expect(rotated, 'cookie della sessione ruotata').toBeDefined();
  return { ...enrollment, cookie: rotated! };
}

/**
 * Il primo passo del login di un utente con TOTP: la coppia del cookie two_factor (e quella di dont_remember, se c'è),
 * più i cookie mandati con il login, compreso, salvo `knownDevice: false`, quello del browser già noto, così la
 * verifica del codice che segue viene dallo stesso browser.
 */
export async function startTotpSignIn(
  user: TestUser,
  options: LoginOptions = {},
): Promise<{ response: Response; cookie: string }> {
  const sent = await loginCookie(user, options);
  const response = await call('/sign-in/email', {
    host: options.host,
    cookie: sent,
    ip: options.ip,
    userAgent: options.userAgent,
    body: { email: user.email, password: user.password, rememberMe: options.rememberMe ?? true },
  });
  expect(response.status, 'login con password prima del TOTP').toBe(200);
  const twoFactor = cookiePair(response, COOKIE.twoFactor);
  expect(twoFactor, `cookie ${COOKIE.twoFactor}`).toBeDefined();
  const dontRemember = cookiePair(response, COOKIE.dontRemember);
  return { response, cookie: [twoFactor!, dontRemember, sent].filter(Boolean).join('; ') };
}

/** Login completo con password e TOTP; il test fallisce se non riesce. */
export async function signInWithTotp(user: TestUser, secret: string, options: LoginOptions = {}): Promise<SignIn> {
  const { cookie } = await startTotpSignIn(user, options);
  const response = await call('/two-factor/verify-totp', {
    host: options.host,
    cookie,
    ip: options.ip,
    userAgent: options.userAgent,
    body: { code: totpCode(secret) },
  });
  expect(response.status, 'verify-totp di login').toBe(200);
  const session = cookiePair(response, COOKIE.session);
  expect(session, `cookie ${COOKIE.session}`).toBeDefined();
  return { response, cookie: session! };
}

/** Rende l'utente amministratore della piattaforma (riga attiva di platform_admins). */
export async function makePlatformAdmin(owner: Pool, userId: string): Promise<void> {
  await owner.query('INSERT INTO public.platform_admins (user_id, active) VALUES ($1, true)', [userId]);
}

export interface AuditRow {
  action: string;
  actor_type: string;
  actor_user_id: string | null;
  object_type: string | null;
  object_id: string | null;
  before: unknown;
  after: unknown;
  shop_id: string | null;
}

/** Le righe del registro di piattaforma dell'utente (shop_id nullo), nell'ordine, eventualmente per azione. */
export async function platformAudit(owner: Pool, userId: string, actions?: readonly string[]): Promise<AuditRow[]> {
  const result = await owner.query<AuditRow>(
    `SELECT action, actor_type, actor_user_id, object_type, object_id, before, after, shop_id
       FROM public.audit_log
      WHERE shop_id IS NULL AND actor_user_id = $1 AND ($2::text[] IS NULL OR action = ANY($2::text[]))
      ORDER BY created_at, id`,
    [userId, actions ?? null],
  );
  return result.rows;
}

/** Le azioni del registro di piattaforma dell'utente, nell'ordine. */
export async function platformActions(owner: Pool, userId: string, actions?: readonly string[]): Promise<string[]> {
  return (await platformAudit(owner, userId, actions)).map((row) => row.action);
}

export interface QueuedEmail {
  to: string;
  template: string;
  data: Record<string, unknown>;
  /** I segreti riaperti con JOB_PAYLOAD_KEY, se ci sono. */
  secrets?: Record<string, unknown>;
}

/** Le email accodate per l'indirizzo dato (lavori email.send), eventualmente di un modello. */
export async function queuedEmails(to: string, template?: string): Promise<QueuedEmail[]> {
  const result = await rolePool('jobs').query<{
    data: { to: string; template: string; data: Record<string, unknown>; secrets?: string };
  }>(
    `SELECT data FROM pgboss.job
      WHERE name = 'email.send' AND data->>'to' = $1 AND ($2::text IS NULL OR data->>'template' = $2)
      ORDER BY created_on`,
    [to, template ?? null],
  );
  return result.rows.map(({ data }) => ({
    to: data.to,
    template: data.template,
    data: data.data,
    secrets:
      data.secrets === undefined ? undefined : (JSON.parse(openJobSecret(data.secrets)) as Record<string, unknown>),
  }));
}

/** Cancella le email accodate per gli indirizzi dati. */
export async function deleteQueuedEmails(addresses: readonly string[]): Promise<void> {
  if (addresses.length === 0) return;
  await rolePool('jobs').query("DELETE FROM pgboss.job WHERE name = 'email.send' AND data->>'to' = ANY($1::text[])", [
    addresses,
  ]);
}

export { APP_HOST };

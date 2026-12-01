// Percorsi di accesso per i test d'integrazione di ACC-T03 (progetto int-app: usa l'istanza di Better Auth dell'app).
// Le richieste passano da auth.handler come dietro il proxy (tests/fixtures/auth.ts); il proprietario legge e
// retrodata le righe (00 §5), scrive le passkey senza cerimonia WebAuthn (la cerimonia vera è negli e2e) e legge il
// registro di piattaforma; app_jobs legge le email accodate in pgboss.job. Tabelle e colonne di Better Auth hanno i
// nomi fisici singolari e in camelCase, tra virgolette (00 §6).
import { randomBytes, randomUUID } from 'node:crypto';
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

/** Login con email e password di un utente senza TOTP; il test fallisce se non riesce. */
export async function signIn(
  user: TestUser,
  options: { rememberMe?: boolean; host?: string; cookie?: string } = {},
): Promise<SignIn> {
  const response = await call('/sign-in/email', {
    host: options.host,
    cookie: options.cookie,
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

/** Il primo passo del login di un utente con TOTP: la coppia del cookie two_factor. */
export async function startTotpSignIn(
  user: TestUser,
  options: { rememberMe?: boolean; host?: string } = {},
): Promise<{ response: Response; cookie: string }> {
  const response = await call('/sign-in/email', {
    host: options.host,
    body: { email: user.email, password: user.password, rememberMe: options.rememberMe ?? true },
  });
  expect(response.status, 'login con password prima del TOTP').toBe(200);
  const twoFactor = cookiePair(response, COOKIE.twoFactor);
  expect(twoFactor, `cookie ${COOKIE.twoFactor}`).toBeDefined();
  const dontRemember = cookiePair(response, COOKIE.dontRemember);
  return { response, cookie: [twoFactor!, dontRemember].filter(Boolean).join('; ') };
}

/** Login completo con password e TOTP; il test fallisce se non riesce. */
export async function signInWithTotp(
  user: TestUser,
  secret: string,
  options: { rememberMe?: boolean; host?: string } = {},
): Promise<SignIn> {
  const { cookie } = await startTotpSignIn(user, options);
  const response = await call('/two-factor/verify-totp', {
    host: options.host,
    cookie,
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

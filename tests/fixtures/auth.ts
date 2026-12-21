// Utenti e richieste di Better Auth per i test di integrazione (03 ACC-T01). La registrazione è chiusa (ACC-001) e gli
// inviti arrivano con ACC-T06: gli utenti si scrivono con il ruolo proprietario, come le fixture di NEG-T05, con la
// password cifrata da hashPassword di better-auth/crypto (la funzione che usa Better Auth) nell'account `credential`,
// come fa /sign-up/email. Tabelle e colonne hanno i nomi fisici di Better Auth, singolari e in camelCase, tra virgolette
// (00 §6). Ogni utente ha un id e un'email con un suffisso casuale: i file di test girano in parallelo sullo stesso
// database, che è anche quello di sviluppo, e ognuno cancella solo gli utenti che ha creato.
import { randomUUID } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import type { Pool } from 'pg';

export const APP_HOST = 'app.localhost:3000';
export const ADMIN_HOST = 'admin.localhost:3000';
export const FOREIGN_HOST = 'negozio-b.localhost:3000';

export interface TestUser {
  readonly id: string;
  readonly email: string;
  readonly password: string;
}

/** Un utente con email verificata e password, scritto dal proprietario. */
export async function createTestUser(owner: Pool, label: string): Promise<TestUser> {
  const suffix = randomUUID().slice(0, 8);
  const user: TestUser = {
    id: `prova-${label}-${suffix}`,
    email: `prova-${label}-${suffix}@prove.invalid`,
    password: `password-di-prova-${suffix}`,
  };
  await owner.query(
    `INSERT INTO public."user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, true, now(), now())`,
    [user.id, `Utente ${label}`, user.email],
  );
  await owner.query(
    `INSERT INTO public."account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
     VALUES ($1, $2, 'credential', $2, $3, now(), now())`,
    [randomUUID(), user.id, await hashPassword(user.password)],
  );
  return user;
}

/**
 * Cancella gli utenti dati con le loro sessioni e i loro account; da ACC-T03 anche le loro membership, le righe di
 * verification con il loro id nel valore (sessioni provvisorie del TOTP, link factor-enroll:, e da ACC-T04 i link di
 * recupero reset-password-sha256: e le loro riserve password-reset-sent:) e le righe del registro di piattaforma che li
 * hanno come autore. Le righe di twoFactor e passkey, e da ACC-T04 quelle di known_logins e two_factor_failures,
 * seguono la cancellazione dell'utente (chiave esterna ON DELETE CASCADE, provata in
 * tests/integration/app/access-tables.test.ts).
 */
export async function deleteTestUsers(owner: Pool, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await owner.query('DELETE FROM public.memberships WHERE user_id = ANY($1::text[])', [ids]);
  // Le condizioni accettate (addShopOwner le scrive anche nei negozi che restano, come negozio-a degli e2e; ACC-T06).
  await owner.query('DELETE FROM public.terms_acceptances WHERE user_id = ANY($1::text[])', [ids]);
  await owner.query('DELETE FROM public."verification" WHERE "value" = ANY($1::text[])', [ids]);
  await owner.query('DELETE FROM public.audit_log WHERE shop_id IS NULL AND actor_user_id = ANY($1::text[])', [ids]);
  await owner.query('DELETE FROM public."session" WHERE "userId" = ANY($1::text[])', [ids]);
  await owner.query('DELETE FROM public."account" WHERE "userId" = ANY($1::text[])', [ids]);
  await owner.query('DELETE FROM public."user" WHERE "id" = ANY($1::text[])', [ids]);
}

export interface AuthCall {
  /** L'header Host; app.localhost:3000 se manca. */
  host?: string;
  method?: string;
  /** L'header Origin: se manca è l'origine dell'host, con null non si manda. */
  origin?: string | null;
  cookie?: string;
  body?: unknown;
  /**
   * L'header x-forwarded-for, che Caddy scrive con un solo indirizzo (03 ACC-004, ACC-T04): l'IP che vede il limitatore
   * di Better Auth. Senza, con NODE_ENV=test Better Auth usa 127.0.0.1, cioè l'IP esente dei test.
   */
  ip?: string;
  /** L'header user-agent (03 ACC-005: famiglia di browser e sistema nell'email del browser nuovo). */
  userAgent?: string;
}

/** Una richiesta a /api/auth<path>, come la riceve la route di Better Auth dietro il proxy. */
export function authRequest(path: string, call: AuthCall = {}): Request {
  const host = call.host ?? APP_HOST;
  const method = call.method ?? (call.body === undefined ? 'GET' : 'POST');
  const headers = new Headers({ host });
  const origin = call.origin === undefined ? `http://${host}` : call.origin;
  if (origin !== null) headers.set('origin', origin);
  if (call.cookie !== undefined) headers.set('cookie', call.cookie);
  if (call.ip !== undefined) headers.set('x-forwarded-for', call.ip);
  if (call.userAgent !== undefined) headers.set('user-agent', call.userAgent);
  if (call.body !== undefined) headers.set('content-type', 'application/json');
  return new Request(`http://${host}/api/auth${path}`, {
    method,
    headers,
    body: call.body === undefined ? undefined : JSON.stringify(call.body),
  });
}

export interface AccountCall extends AuthCall {
  /** Un corpo grezzo, mandato così com'è (per esempio JSON non valido), al posto di `body`. */
  rawBody?: string;
}

/**
 * Una richiesta a /api/account<path> (03 §Endpoint dell'account, ACC-T04b), come la riceve la route del progetto: in
 * integrazione la route si chiama direttamente, senza il proxy, con gli stessi header di authRequest (Host, Origin,
 * cookie, x-forwarded-for, user-agent).
 */
export function accountRequest(path: string, call: AccountCall = {}): Request {
  const host = call.host ?? APP_HOST;
  const hasBody = call.body !== undefined || call.rawBody !== undefined;
  const method = call.method ?? (hasBody ? 'POST' : 'GET');
  const headers = new Headers({ host });
  const origin = call.origin === undefined ? `http://${host}` : call.origin;
  if (origin !== null) headers.set('origin', origin);
  if (call.cookie !== undefined) headers.set('cookie', call.cookie);
  if (call.ip !== undefined) headers.set('x-forwarded-for', call.ip);
  if (call.userAgent !== undefined) headers.set('user-agent', call.userAgent);
  if (hasBody) headers.set('content-type', 'application/json');
  return new Request(`http://${host}/api/account${path}`, {
    method,
    headers,
    body: call.rawBody ?? (call.body === undefined ? undefined : JSON.stringify(call.body)),
  });
}

/** Gli header Set-Cookie della risposta. */
export function setCookies(response: Response): string[] {
  return response.headers.getSetCookie();
}

/** La coppia `nome=valore` del cookie impostato dalla risposta, o undefined. */
export function cookiePair(response: Response, name: string): string | undefined {
  const header = setCookies(response).find((line) => line.startsWith(`${name}=`));
  return header?.split(';')[0];
}

/** Il valore del cookie impostato dalla risposta, o undefined. */
export function cookieValue(response: Response, name: string): string | undefined {
  return cookiePair(response, name)?.slice(name.length + 1);
}

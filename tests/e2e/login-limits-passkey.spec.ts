import { createHash } from 'node:crypto';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { createTestUser, deleteTestUsers, type TestUser } from '../fixtures/auth';
import { secretFromTotpUri, totpCode } from '../fixtures/totp';
import { closeJobsPool, deleteQueuedEmails, queuedEmails } from './support/jobs-pool';
import { deleteLoginFailures, loginFailuresCount } from './support/login-failures';
import { closeOwnerPool, ownerPool } from './support/owner-pool';
import { type RawReply, rawRequest } from './support/raw-request';
import { addVirtualAuthenticator } from './support/webauthn';

// Le parti dei limiti dei tentativi (03 ACC-004) e del browser nuovo (ACC-005) che passano dal login con la passkey
// (ACC-T04, note (5), (6), (9) e (13) del piano): in integrazione non c'è un firmatario WebAuthn, qui c'è l'autenticatore
// virtuale di Chromium (tests/e2e/support/webauthn.ts). La passkey si registra dalla pagina di attivazione, con la
// sessione di login resa ammessa al primo fattore dal proprietario, come in tests/e2e/auth-factors.spec.ts. Le chiamate
// API (login con password, codice TOTP) partono senza x-forwarded-for, cioè dall'IP esente dal limitatore, come il
// browser.
// - Ritardo per email: ogni password sbagliata (401 INVALID_EMAIL_OR_PASSWORD) scrive una riga di login_failures, con
//   email_hash calcolato con la formula della specifica (oracolo di support/login-failures.ts). Il login con la
//   passkey riesce e non le tocca (non conta fallimenti né li cancella); il tentativo con password che segue, con 5
//   righe negli ultimi 15 minuti, attende 2 secondi prima dell'endpoint.
// - Contatore per utente del secondo fattore: con la riga di two_factor_failures a count = 30 nella finestra di 24 ore
//   (scritta dal proprietario, 00 §5) anche il codice TOTP giusto riceve 429 TWO_FACTOR_LOCKED, mentre l'accesso con la
//   passkey resta: il blocco non lo tocca.
// - Browser nuovo: il server riconosce un browser solo dal cookie __Host-known. Un contesto nuovo con la stessa passkey
//   (copiata nel suo autenticatore, come una passkey sincronizzata) è un browser mai visto: il suo primo login con la
//   passkey accoda l'email new-device-login, scrive new_device_login e la coppia (utente, SHA-256 dell'identificativo)
//   in known_logins, e imposta il cookie. I conteggi si misurano rispetto a prima, perché il login con password che
//   prepara la passkey viene anche lui da un browser nuovo.

const APP = 'http://app.localhost:3000';
const APP_HOST = 'app.localhost:3000';
const SESSION_COOKIE = '__Host-ba.session_token';
const TWO_FACTOR_COOKIE = '__Host-ba.two_factor';
const KNOWN_COOKIE = '__Host-known';
const WRONG_PASSWORD = 'password-sbagliata-di-prova';
const INVALID_LOGIN = { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' };
/** Il ritardo del sesto tentativo con password (n = 5 fallimenti negli ultimi 15 minuti): min(2^(n−4), 30) secondi. */
const FIRST_DELAY_MS = 2_000;
const HOUR_SECONDS = 60 * 60;
const DAY_SECONDS = 24 * HOUR_SECONDS;
/** Lo user-agent del browser nuovo: Chrome su Linux, diverso da quello del progetto chromium (Chrome su Windows). */
const CHROME_LINUX =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
const SECURITY_URL = `${APP}/sicurezza`;

const createdUsers: TestUser[] = [];

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(ownerPool(), `e2e-${label}`);
  createdUsers.push(user);
  return user;
}

/** device_hash di known_logins: lo SHA-256 esadecimale dell'identificativo del cookie __Host-known. */
const deviceHashOf = (id: string) => createHash('sha256').update(id).digest('hex');

test.afterAll(async () => {
  const emails = createdUsers.map((user) => user.email);
  await deleteQueuedEmails(emails);
  await deleteLoginFailures(emails);
  // known_logins, two_factor_failures, passkey e twoFactor seguono la cancellazione degli utenti (ON DELETE CASCADE).
  await deleteTestUsers(
    ownerPool(),
    createdUsers.map((user) => user.id),
  );
  await closeJobsPool();
  await closeOwnerPool();
});

// --- Sessioni e passkey nel browser ---

/** Il cookie di sessione del contesto, se c'è. */
async function sessionCookie(context: BrowserContext) {
  return (await context.cookies(APP)).find((cookie) => cookie.name === SESSION_COOKIE);
}

/** Il tipo e l'utente della sessione del cookie di sessione del contesto. */
async function currentSession(context: BrowserContext): Promise<{ kind: string; userId: string } | undefined> {
  const cookie = await sessionCookie(context);
  if (cookie === undefined) return undefined;
  const token = decodeURIComponent(cookie.value).split('.')[0];
  const result = await ownerPool().query<{ kind: string; userId: string }>(
    'SELECT "kind", "userId" FROM public."session" WHERE "token" = $1',
    [token],
  );
  return result.rows[0];
}

/** La sessione corrente resa ammessa al primo fattore, come quella di invites/accept (fromInvite, login di adesso). */
async function admitFirstFactor(context: BrowserContext): Promise<void> {
  const cookie = await sessionCookie(context);
  expect(cookie, 'cookie di sessione').toBeDefined();
  const token = decodeURIComponent(cookie!.value).split('.')[0];
  const result = await ownerPool().query(
    `UPDATE public."session" SET "fromInvite" = true, "authenticatedAt" = now() WHERE "token" = $1`,
    [token],
  );
  expect(result.rowCount).toBe(1);
}

async function passkeyCount(userId: string): Promise<number> {
  const result = await ownerPool().query<{ n: number }>(
    'SELECT count(*)::int AS n FROM public."passkey" WHERE "userId" = $1',
    [userId],
  );
  return result.rows[0]!.n;
}

/**
 * Un utente con la passkey registrata nell'autenticatore della pagina: login con password da /accedi, sessione ammessa
 * al primo fattore, «Attiva la passkey» su /attiva-accesso. La pagina resta con la sessione passkey appena aperta.
 */
async function userWithPasskey(page: Page, label: string): Promise<TestUser> {
  const user = await newUser(label);
  await page.goto(`${APP}/accedi?next=${encodeURIComponent('/attiva-accesso')}`);
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Entra', exact: true }).click();
  await page.waitForURL(`${APP}/attiva-accesso`);
  await admitFirstFactor(page.context());
  await page.reload();
  await page.getByRole('button', { name: 'Attiva la passkey' }).click();
  await page.waitForURL(`${APP}/n`);
  expect(await passkeyCount(user.id), 'passkey registrata').toBe(1);
  return user;
}

/** Chiude la sessione con sign-out (stessa origine), come il pulsante «Esci». */
async function signOut(page: Page): Promise<void> {
  const response = await page.request.post(`${APP}/api/auth/sign-out`, { headers: { origin: APP }, data: {} });
  expect(response.status(), 'sign-out').toBe(200);
}

/** Login con la passkey da /accedi: il browser arriva su /n. */
async function signInWithPasskey(page: Page): Promise<void> {
  await page.goto(`${APP}/accedi`);
  await page.getByRole('button', { name: 'Entra con la passkey' }).click();
  await page.waitForURL(`${APP}/n`);
}

/**
 * Attiva il TOTP dalla sessione passkey appena aperta della pagina (03 ACC-008: un utente con un fattore aggiunge il
 * TOTP da una sessione forte di meno di 5 minuti): /two-factor/enable con la password, poi /two-factor/verify-totp con
 * la sessione. Restituisce il segreto base32.
 */
async function activateTotp(page: Page, user: TestUser): Promise<string> {
  const enable = await page.request.post(`${APP}/api/auth/two-factor/enable`, {
    headers: { origin: APP },
    data: { password: user.password },
  });
  expect(enable.status(), '/two-factor/enable dalla sessione passkey').toBe(200);
  const { totpURI } = (await enable.json()) as { totpURI: string };
  const secret = secretFromTotpUri(totpURI);
  const verify = await page.request.post(`${APP}/api/auth/two-factor/verify-totp`, {
    headers: { origin: APP },
    data: { code: totpCode(secret) },
  });
  expect(verify.status(), '/two-factor/verify-totp che attiva il TOTP').toBe(200);
  const enabled = await ownerPool().query<{ enabled: boolean | null }>(
    'SELECT "twoFactorEnabled" AS enabled FROM public."user" WHERE "id" = $1',
    [user.id],
  );
  expect(enabled.rows[0]?.enabled, 'TOTP attivo').toBe(true);
  return secret;
}

// --- Chiamate API dall'IP esente ---

/** Una POST a /api/auth<path> su app, senza x-forwarded-for, con il cookie dato. */
function authPost(path: string, body: unknown, cookie?: string): Promise<RawReply> {
  return rawRequest({
    host: APP_HOST,
    path: `/api/auth${path}`,
    method: 'POST',
    headers: { origin: APP, 'content-type': 'application/json', ...(cookie === undefined ? {} : { cookie }) },
    body: JSON.stringify(body),
  });
}

/** Login con email e password. */
const passwordSignIn = (email: string, password: string) => authPost('/sign-in/email', { email, password });

function bodyOf(reply: RawReply): Record<string, unknown> | null {
  try {
    return JSON.parse(reply.body) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

/** Lo stato e il codice d'errore della risposta. */
const outcomeOf = (reply: RawReply) => ({ status: reply.status, code: bodyOf(reply)?.code });

function headerOf(reply: RawReply, name: string): string | undefined {
  const value = reply.headers[name];
  return Array.isArray(value) ? value.join(', ') : value;
}

/** La coppia `nome=valore` del cookie impostato dalla risposta, o undefined. */
function cookiePairOf(reply: RawReply, name: string): string | undefined {
  const header = reply.headers['set-cookie'];
  const lines = Array.isArray(header) ? header : header === undefined ? [] : [header];
  return lines.map((line) => line.split(';')[0] ?? '').find((pair) => pair.startsWith(`${name}=`));
}

// --- Righe del database ---

interface TwoFactorFailures {
  count: number;
  windowStart: Date;
  lastFailureAt: Date;
  alertedAt: Date | null;
}

/** La riga di two_factor_failures dell'utente (03 §Tabelle), o undefined. */
async function twoFactorFailuresOf(userId: string): Promise<TwoFactorFailures | undefined> {
  const result = await ownerPool().query<TwoFactorFailures>(
    `SELECT count, window_start AS "windowStart", last_failure_at AS "lastFailureAt", alerted_at AS "alertedAt"
       FROM public.two_factor_failures WHERE user_id = $1`,
    [userId],
  );
  return result.rows[0];
}

/** Gli hash di known_logins dell'utente. */
async function knownHashesOf(userId: string): Promise<string[]> {
  const result = await ownerPool().query<{ device_hash: string }>(
    'SELECT device_hash FROM public.known_logins WHERE user_id = $1',
    [userId],
  );
  return result.rows.map((row) => row.device_hash);
}

/** Le righe new_device_login dell'utente nel registro di piattaforma. */
async function newDeviceLoginCount(userId: string): Promise<number> {
  const result = await ownerPool().query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.audit_log
      WHERE shop_id IS NULL AND actor_user_id = $1 AND action = 'new_device_login'`,
    [userId],
  );
  return result.rows[0]!.n;
}

test.describe('ritardo per email', () => {
  test('ACC-004: dopo 5 password sbagliate per l’email di un utente con passkey (API, IP esente) il login con la passkey nel browser riesce e lascia le 5 righe di login_failures; il tentativo con password che segue attende almeno 2 secondi', async ({
    page,
    context,
  }) => {
    await addVirtualAuthenticator(page);
    const user = await userWithPasskey(page, 'ritardo-passkey');
    await signOut(page);

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect(outcomeOf(await passwordSignIn(user.email, WRONG_PASSWORD)), `password sbagliata ${attempt} di 5`).toEqual(
        INVALID_LOGIN,
      );
    }
    expect(await loginFailuresCount(user.email), 'una riga di login_failures per ogni password sbagliata').toBe(5);

    await signInWithPasskey(page);
    expect(await currentSession(context), 'la sessione della passkey').toMatchObject({
      kind: 'passkey',
      userId: user.id,
    });
    expect(await loginFailuresCount(user.email), 'il login con la passkey non tocca le righe').toBe(5);

    const started = performance.now();
    const sixth = await passwordSignIn(user.email, WRONG_PASSWORD);
    const elapsed = performance.now() - started;
    expect(outcomeOf(sixth), 'il tentativo con password dopo il login con la passkey').toEqual(INVALID_LOGIN);
    expect(elapsed, 'con 5 fallimenti negli ultimi 15 minuti il tentativo attende 2 secondi').toBeGreaterThanOrEqual(
      FIRST_DELAY_MS,
    );
  });
});

test.describe('blocco del secondo fattore', () => {
  test('ACC-004: con la riga di two_factor_failures a count = 30 nella finestra di 24 ore aperta, anche il codice TOTP giusto riceve 429 TWO_FACTOR_LOCKED con Retry-After fino alla fine della finestra, mentre il login con la passkey riesce; la riga resta com’era', async ({
    page,
    context,
  }) => {
    await addVirtualAuthenticator(page);
    const user = await userWithPasskey(page, 'blocco-passkey');
    const secret = await activateTotp(page, user);
    await signOut(page);
    await ownerPool().query(
      `INSERT INTO public.two_factor_failures (user_id, count, window_start, last_failure_at, alerted_at)
       VALUES ($1, 30, now() - interval '1 hour', now() - interval '1 minute', now() - interval '50 minutes')`,
      [user.id],
    );
    const locked = await twoFactorFailuresOf(user.id);
    expect(locked, 'la riga del blocco').toMatchObject({ count: 30 });

    const login = await passwordSignIn(user.email, user.password);
    expect(login.status, 'la password giusta').toBe(200);
    expect(bodyOf(login), 'serve il secondo fattore').toMatchObject({ twoFactorRedirect: true });
    const twoFactor = cookiePairOf(login, TWO_FACTOR_COOKIE);
    expect(twoFactor, `cookie ${TWO_FACTOR_COOKIE}`).toBeDefined();
    const refused = await authPost('/two-factor/verify-totp', { code: totpCode(secret) }, twoFactor);
    expect(outcomeOf(refused), 'il codice giusto durante il blocco').toEqual({
      status: 429,
      code: 'TWO_FACTOR_LOCKED',
    });
    const retryAfter = headerOf(refused, 'retry-after');
    expect(retryAfter, 'Retry-After in secondi').toMatch(/^[1-9][0-9]*$/);
    expect(Number(retryAfter), 'fino alla fine della finestra, aperta da un’ora').toBeGreaterThan(22 * HOUR_SECONDS);
    expect(Number(retryAfter), 'fino alla fine della finestra, aperta da un’ora').toBeLessThanOrEqual(
      23 * HOUR_SECONDS + 60,
    );

    await signInWithPasskey(page);
    expect(await currentSession(context), 'la sessione della passkey durante il blocco').toMatchObject({
      kind: 'passkey',
      userId: user.id,
    });
    expect(await twoFactorFailuresOf(user.id), 'né il 429 né il login con la passkey cambiano la riga').toEqual(locked);
  });
});

test.describe('browser nuovo', () => {
  test('ACC-005: il primo login con la passkey da un browser nuovo (un contesto senza __Host-known, con la stessa passkey) accoda una sola email new-device-login con «Chrome su Linux», l’ora del login e il link a /sicurezza, senza lo user-agent grezzo; scrive new_device_login e la coppia in known_logins, e imposta __Host-known HttpOnly, Secure, SameSite=Lax, Path=/, solo per app.localhost e per 400 giorni', async ({
    page,
    browser,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    const user = await userWithPasskey(page, 'browser-nuovo-passkey');
    const { credentials } = await authenticator.client.send('WebAuthn.getCredentials', {
      authenticatorId: authenticator.authenticatorId,
    });
    expect(credentials, 'la passkey dell’utente nell’autenticatore').toHaveLength(1);
    const emailsBefore = (await queuedEmails(user.email, 'new-device-login')).length;
    const auditBefore = await newDeviceLoginCount(user.id);

    const fresh = await browser.newContext({ userAgent: CHROME_LINUX });
    try {
      const other = await fresh.newPage();
      const copy = await addVirtualAuthenticator(other);
      for (const { credentialId, isResidentCredential, rpId, privateKey, userHandle, signCount } of credentials) {
        await copy.client.send('WebAuthn.addCredential', {
          authenticatorId: copy.authenticatorId,
          credential: { credentialId, isResidentCredential, rpId, privateKey, userHandle, signCount },
        });
      }
      expect(await fresh.cookies(APP), 'il browser nuovo non ha cookie').toEqual([]);

      const started = Date.now();
      await signInWithPasskey(other);
      const finished = Date.now();
      expect(await currentSession(fresh), 'la sessione della passkey nel browser nuovo').toMatchObject({
        kind: 'passkey',
        userId: user.id,
      });

      const emails = await queuedEmails(user.email, 'new-device-login');
      expect(emails, 'una sola email in più, per il browser nuovo').toHaveLength(emailsBefore + 1);
      const email = emails.at(-1)!;
      expect(email.data).toEqual({ at: expect.any(String), device: 'Chrome su Linux', securityUrl: SECURITY_URL });
      const at = String(email.data.at);
      expect(new Date(at).toISOString(), 'data ISO').toBe(at);
      expect(new Date(at).getTime(), 'l’ora del login').toBeGreaterThanOrEqual(started - 1000);
      expect(new Date(at).getTime(), 'l’ora del login').toBeLessThanOrEqual(finished + 1000);
      const job = JSON.stringify(email);
      for (const raw of [CHROME_LINUX, 'Mozilla', 'X11', '159.0.0.0']) {
        expect(job, `nessuna traccia dello user-agent grezzo (${raw})`).not.toContain(raw);
      }
      expect(await newDeviceLoginCount(user.id), 'una riga new_device_login in più').toBe(auditBefore + 1);

      const known = (await fresh.cookies(APP)).find((cookie) => cookie.name === KNOWN_COOKIE);
      expect(known, `cookie ${KNOWN_COOKIE}`).toMatchObject({
        httpOnly: true,
        secure: true,
        sameSite: 'Lax',
        path: '/',
        domain: 'app.localhost',
      });
      expect(known!.value, 'identificativo di 32 byte in base64url senza padding').toMatch(/^[A-Za-z0-9_-]{43}$/);
      const lifetime = known!.expires - Date.now() / 1000;
      expect(lifetime, 'il cookie dura 400 giorni').toBeGreaterThan(399 * DAY_SECONDS);
      expect(lifetime, 'il cookie dura 400 giorni').toBeLessThanOrEqual(400 * DAY_SECONDS + 60);
      expect(await knownHashesOf(user.id), 'la coppia con lo SHA-256 dell’identificativo').toContain(
        deviceHashOf(known!.value),
      );
    } finally {
      await fresh.close();
    }
  });
});

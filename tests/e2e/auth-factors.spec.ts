import { randomUUID } from 'node:crypto';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { createTestUser, deleteTestUsers, type TestUser } from '../fixtures/auth';
import { addShopOwner } from '../fixtures/shops';
import { totpCode } from '../fixtures/totp';
import { fixtureShopId } from './support/fixture-shops';
import { closeJobsPool, deleteQueuedEmails, queuedEmails } from './support/jobs-pool';
import { deleteLoginFailures } from './support/login-failures';
import { closeOwnerPool, ownerPool } from './support/owner-pool';
import { expectProxyNotFound, rawRequest } from './support/raw-request';
import { addVirtualAuthenticator } from './support/webauthn';

// Login e attivazione del secondo fattore su app, nel browser (03 ACC-003, ACC-007, ACC-008; ACC-T03, note (5) e (6)
// del piano). Le pagine: /accedi (email, password, «Ricordami», «Entra», «Entra con la passkey», poi il codice
// dell'app di autenticazione) e /attiva-accesso (passkey proposta per prima, «entra con l'impronta o il volto»; in
// alternativa l'app di autenticazione, dopo la password dell'account, con la chiave a gruppi di 4 caratteri e il link
// otpauth://; «esci e rientra» per chi ha già un fattore; «conferma dalla tua email» per chi non può aggiungere il
// primo), più /sicurezza/conferma/<token> con il solo pulsante «Conferma». Dopo l'attivazione la pagina porta a `next`
// (solo percorsi relativi dello stesso host) oppure a /n, senza un nuovo login. Note della terza revisione, (g): se la
// finestra del primo fattore scade a pagina aperta, la pagina si ricarica su «conferma dalla tua email» senza mostrare
// errori, e il rimando al login conserva il `next` della pagina; senza sessione anche la pagina del link chiede il
// login e poi torna lì. La passkey usa l'autenticatore WebAuthn virtuale di Chromium (tests/e2e/support/webauthn.ts);
// il codice TOTP si calcola nel test. Il proprietario scrive gli utenti e le sessioni ammesse al primo fattore
// (fromInvite: invites/accept arriva con ACC-T06; factorEnrollUntil: la finestra aperta dalla conferma del link) e
// legge sessioni, passkey e registro; le email si leggono dalla coda (app_jobs).

const APP = 'http://app.localhost:3000';
const SESSION_COOKIE = '__Host-ba.session_token';
const DONT_REMEMBER_COOKIE = '__Host-ba.dont_remember';
const TWO_FACTOR_COOKIE = '__Host-ba.two_factor';
const DAY_SECONDS = 24 * 60 * 60;

const createdUsers: TestUser[] = [];

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(ownerPool(), `e2e-${label}`);
  createdUsers.push(user);
  return user;
}

test.afterAll(async () => {
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  // Da ACC-T04 la password sbagliata di «messaggi in italiano» scrive una riga di login_failures (03 ACC-004), che non
  // segue la cancellazione dell'utente: si cancella qui.
  await deleteLoginFailures(createdUsers.map((user) => user.email));
  await deleteTestUsers(
    ownerPool(),
    createdUsers.map((user) => user.id),
  );
  await closeJobsPool();
  await closeOwnerPool();
});

interface SessionRow {
  id: string;
  kind: string;
  rememberMe: boolean;
  authenticatedAt: Date;
  passkeyId: string | null;
  fromInvite: boolean | null;
}

/** Il cookie di sessione del contesto, se c'è. */
async function sessionCookie(context: BrowserContext) {
  return (await context.cookies(APP)).find((cookie) => cookie.name === SESSION_COOKIE);
}

/** La riga di session del cookie di sessione del contesto. */
async function currentSession(context: BrowserContext): Promise<SessionRow | undefined> {
  const cookie = await sessionCookie(context);
  if (cookie === undefined) return undefined;
  const token = decodeURIComponent(cookie.value).split('.')[0];
  const result = await ownerPool().query<SessionRow>(
    `SELECT "id", "kind", "rememberMe", "authenticatedAt", "passkeyId", "fromInvite" FROM public."session"
      WHERE "token" = $1`,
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

/**
 * La finestra del primo fattore della sessione corrente, come dopo la conferma del link (factorEnrollUntil): adesso
 * più l'intervallo dato, oppure già scaduta con un intervallo negativo.
 */
async function setFactorEnrollWindow(context: BrowserContext, interval: string): Promise<void> {
  const cookie = await sessionCookie(context);
  expect(cookie, 'cookie di sessione').toBeDefined();
  const token = decodeURIComponent(cookie!.value).split('.')[0];
  const result = await ownerPool().query(
    `UPDATE public."session" SET "factorEnrollUntil" = now() + $2::interval WHERE "token" = $1`,
    [token, interval],
  );
  expect(result.rowCount).toBe(1);
}

/** user.twoFactorEnabled dell'utente. */
async function totpEnabled(userId: string): Promise<boolean | null> {
  const result = await ownerPool().query<{ enabled: boolean | null }>(
    'SELECT "twoFactorEnabled" AS enabled FROM public."user" WHERE "id" = $1',
    [userId],
  );
  return result.rows[0]?.enabled ?? null;
}

/**
 * Registra da adesso ogni messaggio d'errore (`role="alert"`) che compare dentro `main`, anche solo per un attimo prima
 * di un ricaricamento: router.refresh() ricarica la pagina senza cambiare documento, quindi l'osservatore resta.
 * Restituisce la funzione che legge i testi registrati.
 */
async function watchAlerts(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __alerts?: string[] }).__alerts = seen;
    const record = () => {
      for (const alert of document.querySelectorAll('main [role="alert"]')) seen.push(alert.textContent ?? '');
    };
    record();
    new MutationObserver(record).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  return () => page.evaluate(() => (window as unknown as { __alerts?: string[] }).__alerts ?? []);
}

async function passkeysOf(userId: string): Promise<{ id: string; createdAt: Date }[]> {
  const result = await ownerPool().query<{ id: string; createdAt: Date }>(
    'SELECT "id", "createdAt" FROM public."passkey" WHERE "userId" = $1 ORDER BY "createdAt"',
    [userId],
  );
  return result.rows;
}

async function platformActions(
  userId: string,
  actions: readonly string[],
): Promise<{ action: string; object_id: string | null }[]> {
  const result = await ownerPool().query<{ action: string; object_id: string | null }>(
    `SELECT action, object_id FROM public.audit_log
      WHERE shop_id IS NULL AND actor_user_id = $1 AND action = ANY($2::text[]) ORDER BY created_at, id`,
    [userId, actions],
  );
  return result.rows;
}

/** Login con email e password dalla pagina /accedi, con `next` facoltativo. */
async function signInWithPassword(page: Page, user: TestUser, options: { rememberMe?: boolean; next?: string } = {}) {
  await page.goto(`${APP}/accedi${options.next === undefined ? '' : `?next=${encodeURIComponent(options.next)}`}`);
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByLabel('Ricordami').setChecked(options.rememberMe ?? true);
  await page.getByRole('button', { name: 'Entra', exact: true }).click();
}

/** Chiude la sessione con sign-out (stessa origine), come il pulsante «Esci». */
async function signOut(page: Page): Promise<void> {
  const response = await page.request.post(`${APP}/api/auth/sign-out`, { headers: { origin: APP }, data: {} });
  expect(response.status(), 'sign-out').toBe(200);
}

interface CapturedVerification {
  url: string;
  body: { session: { token?: string }; user: Record<string, unknown> };
}

/**
 * Intercetta la prossima richiesta a /passkey/verify-authentication e ne legge la risposta prima di consegnarla alla
 * pagina: dopo la navigazione su /n Chromium non conserva più il corpo della risposta.
 */
async function interceptVerification(page: Page): Promise<{ captured: Promise<CapturedVerification> }> {
  let settle: (value: CapturedVerification) => void = () => undefined;
  let fail: (reason: unknown) => void = () => undefined;
  const captured = new Promise<CapturedVerification>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  await page.route(
    '**/api/auth/passkey/verify-authentication**',
    async (route) => {
      try {
        const response = await route.fetch();
        const body = (await response.json()) as CapturedVerification['body'];
        await route.fulfill({ response });
        settle({ url: route.request().url(), body });
      } catch (error) {
        fail(error);
      }
    },
    { times: 1 },
  );
  return { captured };
}

/**
 * Un utente con la passkey registrata nell'autenticatore della pagina: login con password, sessione ammessa al primo
 * fattore, attivazione della passkey dalla pagina. Restituisce la riga della passkey.
 */
async function userWithPasskey(page: Page, label: string): Promise<{ user: TestUser; passkeyId: string }> {
  const user = await newUser(label);
  await signInWithPassword(page, user, { next: '/attiva-accesso' });
  await page.waitForURL(`${APP}/attiva-accesso`);
  await admitFirstFactor(page.context());
  await page.reload();
  await page.getByRole('button', { name: 'Attiva la passkey' }).click();
  await page.waitForURL(`${APP}/n`);
  const [passkey] = await passkeysOf(user.id);
  expect(passkey, 'passkey registrata').toBeDefined();
  return { user, passkeyId: passkey!.id };
}

test.describe('passkey', () => {
  test('ACC-003 ACC-008: dalla sessione ammessa al primo fattore la pagina di attivazione propone prima la passkey; la registrazione promuove la sessione a passkey senza nuovo login, scrive passkey_added, accoda l’email e cancella le righe di twoFactor non verificate', async ({
    page,
    context,
  }) => {
    const authenticator = await addVirtualAuthenticator(page);
    const user = await newUser('attiva-passkey');
    await ownerPool().query(
      `INSERT INTO public."twoFactor" ("id", "secret", "backupCodes", "userId", "verified")
       VALUES ($1, 'segreto-non-verificato', 'codici', $2, false)`,
      [randomUUID(), user.id],
    );
    await signInWithPassword(page, user, { next: '/attiva-accesso' });
    await page.waitForURL(`${APP}/attiva-accesso`);
    await admitFirstFactor(context);
    const before = await currentSession(context);
    expect(before).toMatchObject({ kind: 'password', fromInvite: true });
    await page.reload();

    const buttons = await page.getByRole('button').allInnerTexts();
    const passkeyIndex = buttons.findIndex((text) => text.includes('Attiva la passkey'));
    const totpIndex = buttons.findIndex((text) => /usa un.app di autenticazione/i.test(text));
    expect(passkeyIndex, 'pulsante della passkey').toBeGreaterThanOrEqual(0);
    expect(totpIndex, 'alternativa TOTP').toBeGreaterThan(passkeyIndex);
    await expect(page.getByText(/entra con l.impronta o il volto/i)).toBeVisible();

    const registerOptions = page.waitForResponse((response) =>
      response.url().includes('/api/auth/passkey/generate-register-options'),
    );
    const started = Date.now() - 1000;
    await page.getByRole('button', { name: 'Attiva la passkey' }).click();
    const challenge = (await (await registerOptions).headerValue('set-cookie')) ?? '';
    expect(challenge, 'cookie della sfida con il prefisso __Host-').toMatch(/^__Host-ba\./);
    await page.waitForURL(`${APP}/n`);

    expect(await authenticator.credentialCount()).toBe(1);
    const passkeys = await passkeysOf(user.id);
    expect(passkeys).toHaveLength(1);
    const after = await currentSession(context);
    expect(after, 'la stessa sessione, promossa sul posto').toMatchObject({ id: before!.id, kind: 'passkey' });
    expect(after!.authenticatedAt.getTime()).toBeGreaterThanOrEqual(started);
    expect(await platformActions(user.id, ['passkey_added'])).toEqual([
      { action: 'passkey_added', object_id: passkeys[0]!.id },
    ]);
    const emails = await queuedEmails(user.email, 'factor-added');
    expect(emails).toHaveLength(1);
    expect(emails[0]!.data).toMatchObject({ method: 'passkey' });
    const unverified = await ownerPool().query('SELECT 1 FROM public."twoFactor" WHERE "userId" = $1', [user.id]);
    expect(unverified.rowCount, 'righe di twoFactor non verificate cancellate').toBe(0);

    const cookie = await sessionCookie(context);
    expect(cookie).toMatchObject({ secure: true, path: '/', domain: 'app.localhost', httpOnly: true });
  });

  test('ACC-007 ACC-003: login con passkey senza e con ricordami: cookie di sessione del browser più dont_remember, poi cookie di 30 giorni che cancella il dont_remember rimasto; passkeyId della passkey usata e risposta senza campi in più', async ({
    page,
    context,
  }) => {
    await addVirtualAuthenticator(page);
    const { passkeyId } = await userWithPasskey(page, 'login-passkey');
    await signOut(page);

    // Senza ricordami.
    await page.goto(`${APP}/accedi`);
    await page.getByLabel('Ricordami').setChecked(false);
    const withoutRemember = await interceptVerification(page);
    await page.getByRole('button', { name: 'Entra con la passkey' }).click();
    const { url, body } = await withoutRemember.captured;
    expect(new URL(url).searchParams.get('rememberMe')).toBeNull();
    await page.waitForURL(`${APP}/n`);
    const sessionUser = (await (await page.request.get(`${APP}/api/auth/get-session`)).json()) as {
      user: Record<string, unknown>;
    };
    expect(Object.keys(body.user).sort(), 'utente passato da parseUserOutput').toEqual(
      Object.keys(sessionUser.user).sort(),
    );
    expect(body.session.token, 'il token della sessione resta, come in get-session').toBeTruthy();
    expect(await currentSession(context)).toMatchObject({ kind: 'passkey', rememberMe: false, passkeyId });
    const browserCookie = await sessionCookie(context);
    expect(browserCookie?.expires, 'cookie di sessione del browser').toBe(-1);
    expect((await context.cookies(APP)).some((cookie) => cookie.name === DONT_REMEMBER_COOKIE)).toBe(true);

    // Con ricordami, e il dont_remember rimasto nel browser.
    await context.clearCookies({ name: SESSION_COOKIE });
    await page.goto(`${APP}/accedi`);
    await page.getByLabel('Ricordami').setChecked(true);
    const withRemember = await interceptVerification(page);
    await page.getByRole('button', { name: 'Entra con la passkey' }).click();
    expect(new URL((await withRemember.captured).url).searchParams.get('rememberMe')).toBe('1');
    await page.waitForURL(`${APP}/n`);
    expect(await currentSession(context)).toMatchObject({ kind: 'passkey', rememberMe: true, passkeyId });
    const remembered = await sessionCookie(context);
    expect(remembered!.expires - Date.now() / 1000).toBeGreaterThan(29 * DAY_SECONDS);
    expect((await context.cookies(APP)).some((cookie) => cookie.name === DONT_REMEMBER_COOKIE)).toBe(false);
  });

  test('ACC-008: un’asserzione senza verifica dell’utente (flag UV assente) è rifiutata alla registrazione e all’accesso, e non nasce nessuna sessione passkey', async ({
    page,
    context,
  }) => {
    // La pagina chiede userVerification: 'required'; qui le opzioni si cambiano in 'discouraged' prima che arrivino al
    // browser, così l'autenticatore risponde senza UV e il rifiuto deve venire dal server. Il test aspetta la risposta
    // del server e cerca il messaggio dentro main: in sviluppo Next.js mette nella pagina un annunciatore delle
    // navigazioni con role="alert".
    const responseOf = (path: string) =>
      page.waitForResponse((response) => response.url().includes(`/api/auth/passkey/${path}`));
    const pageAlert = () => page.getByRole('main').getByRole('alert');
    const discourage = async (path: string) => {
      await page.route(`**/api/auth/passkey/${path}**`, async (route) => {
        const response = await route.fetch();
        const json = (await response.json()) as Record<string, unknown> & {
          authenticatorSelection?: Record<string, unknown>;
        };
        if (json.authenticatorSelection !== undefined) json.authenticatorSelection.userVerification = 'discouraged';
        json.userVerification = 'discouraged';
        await route.fulfill({ response, json });
      });
    };

    // Registrazione: un autenticatore senza verifica dell'utente (tests/e2e/support/webauthn.ts).
    const authenticator = await addVirtualAuthenticator(page, { hasUserVerification: false });
    const user = await newUser('uv-registrazione');
    await signInWithPassword(page, user, { next: '/attiva-accesso' });
    await page.waitForURL(`${APP}/attiva-accesso`);
    await admitFirstFactor(context);
    await page.reload();
    await discourage('generate-register-options');
    const registration = responseOf('verify-registration');
    await page.getByRole('button', { name: 'Attiva la passkey' }).click();
    expect((await registration).status(), 'verify-registration senza UV').toBe(400);
    await expect(pageAlert()).toBeVisible();
    expect(await passkeysOf(user.id)).toEqual([]);
    expect(await currentSession(context)).toMatchObject({ kind: 'password' });
    expect(await platformActions(user.id, ['passkey_added'])).toEqual([]);
    expect(await queuedEmails(user.email, 'factor-added'), 'la registrazione rifiutata non accoda email').toEqual([]);
    await page.unrouteAll({ behavior: 'wait' });
    await authenticator.client.send('WebAuthn.removeVirtualAuthenticator', {
      authenticatorId: authenticator.authenticatorId,
    });

    // Accesso: passkey registrata con UV, poi l'autenticatore smette di verificare l'utente.
    const verified = await addVirtualAuthenticator(page);
    const { user: other } = await userWithPasskey(page, 'uv-accesso');
    await signOut(page);
    await verified.setUserVerified(false);
    await discourage('generate-authenticate-options');
    await page.goto(`${APP}/accedi`);
    const authentication = responseOf('verify-authentication');
    await page.getByRole('button', { name: 'Entra con la passkey' }).click();
    expect((await authentication).status(), 'verify-authentication senza UV').not.toBe(200);
    await expect(pageAlert()).toBeVisible();
    await page.unrouteAll({ behavior: 'wait' });
    expect(await currentSession(context)).toBeUndefined();
    const passkeySessions = await ownerPool().query(
      `SELECT 1 FROM public."session" WHERE "userId" = $1 AND "kind" = 'passkey'`,
      [other.id],
    );
    expect(passkeySessions.rowCount, 'nessuna sessione passkey dopo la promozione iniziale').toBe(0);
  });

  test('ACC-008: con una sessione passkey appena aperta e due passkey ne cancella una; con l’ultima riceve 403 LAST_FACTOR', async ({
    page,
  }) => {
    await addVirtualAuthenticator(page);
    const { user, passkeyId } = await userWithPasskey(page, 'rimuovi');
    await signOut(page);
    await page.goto(`${APP}/accedi`);
    await page.getByRole('button', { name: 'Entra con la passkey' }).click();
    await page.waitForURL(`${APP}/n`);
    const extra = randomUUID();
    await ownerPool().query(
      `INSERT INTO public."passkey" ("id", "name", "publicKey", "userId", "credentialID", "counter", "deviceType",
                                     "backedUp", "transports", "createdAt")
       VALUES ($1, 'seconda', 'chiave', $2, $3, 0, 'singleDevice', false, 'internal', now())`,
      [extra, user.id, `credenziale-${extra}`],
    );
    const remove = (id: string) =>
      page.request.post(`${APP}/api/auth/passkey/delete-passkey`, { headers: { origin: APP }, data: { id } });
    expect((await remove(extra)).status()).toBe(200);
    const last = await remove(passkeyId);
    expect(last.status()).toBe(403);
    expect(await last.json()).toMatchObject({ code: 'LAST_FACTOR' });
    expect((await passkeysOf(user.id)).map((row) => row.id)).toEqual([passkeyId]);
    expect(await platformActions(user.id, ['passkey_removed'])).toEqual([
      { action: 'passkey_removed', object_id: extra },
    ]);
  });

  test('ACC-003: un titolare con passkey che entra con la sola password vede «esci e rientra», e il pulsante chiude la sessione', async ({
    page,
    context,
  }) => {
    await addVirtualAuthenticator(page);
    const { user } = await userWithPasskey(page, 'esci-rientra');
    await signOut(page);
    await signInWithPassword(page, user, { next: '/attiva-accesso' });
    await page.waitForURL(`${APP}/attiva-accesso`);
    await expect(page.getByText(/esci e rientra/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Attiva la passkey' })).toHaveCount(0);
    const session = await currentSession(context);
    await page.getByRole('button', { name: 'Esci' }).click();
    await page.waitForURL(`${APP}/accedi`);
    const gone = await ownerPool().query('SELECT 1 FROM public."session" WHERE "id" = $1', [session!.id]);
    expect(gone.rowCount).toBe(0);
  });
});

test.describe('app di autenticazione', () => {
  test('ACC-003 ACC-008: attivazione del TOTP dalla pagina con la chiave a gruppi di 4 e il link otpauth://, promozione a password_totp e i codici di recupero mostrati fino a «Li ho salvati»; poi login con password e codice, con il cookie __Host-ba.two_factor, e con un codice di recupero', async ({
    page,
    context,
  }) => {
    const user = await newUser('attiva-totp');
    await signInWithPassword(page, user, { next: '/attiva-accesso' });
    await page.waitForURL(`${APP}/attiva-accesso`);
    await admitFirstFactor(context);
    await page.reload();
    await page.getByRole('button', { name: /usa un.app di autenticazione/i }).click();
    // /two-factor/enable chiede la password dell'account (Better Auth 1.7.29, 03, riga di ACC-T03).
    await page.getByLabel('Password').fill(user.password);
    await page.getByRole('button', { name: 'Mostra la chiave' }).click();
    const key = (await page.getByLabel('Chiave segreta').innerText()).trim();
    expect(key, 'chiave a gruppi di 4 caratteri').toMatch(/^[A-Z2-7]{4}( [A-Z2-7]{1,4})+$/);
    const secret = key.replaceAll(' ', '');
    const link = await page.getByRole('link', { name: /apri nell.app di autenticazione/i }).getAttribute('href');
    expect(link).toMatch(/^otpauth:\/\/totp\//);
    expect(new URL(link!).searchParams.get('secret')).toBe(secret);
    const started = Date.now() - 1000;
    await page.getByLabel('Codice').fill(totpCode(secret));
    await page.getByRole('button', { name: 'Verifica' }).click();
    // I codici di recupero restituiti da /two-factor/enable si vedono una volta, prima di proseguire (03, riga di
    // ACC-T03, nota del ritorno al piano dalla revisione).
    const codes = page.getByRole('list', { name: 'Codici di recupero' }).getByRole('listitem');
    await expect(codes).toHaveCount(10);
    const backupCodes = (await codes.allInnerTexts()).map((code) => code.trim());
    expect(new Set(backupCodes).size, 'codici diversi').toBe(10);
    expect(page.url(), 'la pagina aspetta «Li ho salvati»').toBe(`${APP}/attiva-accesso`);
    await page.getByRole('button', { name: 'Li ho salvati' }).click();
    await page.waitForURL(`${APP}/n`);
    const promoted = await currentSession(context);
    expect(promoted).toMatchObject({ kind: 'password_totp' });
    expect(promoted!.authenticatedAt.getTime()).toBeGreaterThanOrEqual(started);
    expect((await platformActions(user.id, ['two_factor_enabled'])).map((row) => row.action)).toEqual([
      'two_factor_enabled',
    ]);

    await signOut(page);
    await signInWithPassword(page, user, { rememberMe: false });
    const codeField = page.getByLabel(/codice dell.app di autenticazione/i);
    await expect(codeField).toBeVisible();
    const twoFactor = (await context.cookies(APP)).find((cookie) => cookie.name === TWO_FACTOR_COOKIE);
    expect(twoFactor, 'cookie __Host-ba.two_factor').toMatchObject({
      secure: true,
      path: '/',
      domain: 'app.localhost',
      httpOnly: true,
    });
    await codeField.fill(totpCode(secret));
    await page.getByRole('button', { name: 'Verifica' }).click();
    await page.waitForURL(`${APP}/n`);
    expect(await currentSession(context)).toMatchObject({ kind: 'password_totp', rememberMe: false });

    // Uno dei codici di recupero mostrati all'attivazione vale per entrare.
    await signOut(page);
    await signInWithPassword(page, user);
    await page.getByRole('button', { name: 'Usa un codice di recupero' }).click();
    await page.getByLabel('Codice di recupero').fill(backupCodes[0]!);
    await page.getByRole('button', { name: 'Verifica' }).click();
    await page.waitForURL(`${APP}/n`);
    expect(await currentSession(context)).toMatchObject({ kind: 'password_totp' });
  });
});

test.describe('conferma dalla tua email', () => {
  test('ACC-003 ACC-008: un titolare senza secondo fattore con una sessione password di login vede «conferma dalla tua email»; il pulsante accoda il link, la pagina del link non lo consuma finché non si conferma, e dopo la conferma nello stesso browser la passkey si registra', async ({
    page,
    context,
  }) => {
    await addVirtualAuthenticator(page);
    const user = await newUser('conferma-email');
    // Il titolare nasce con l'aiuto dei titolari dei test (tests/fixtures/shops.ts, ACC-T05).
    await addShopOwner(ownerPool(), await fixtureShopId('negozio-a'), user.id);
    await signInWithPassword(page, user, { next: '/attiva-accesso' });
    await page.waitForURL(`${APP}/attiva-accesso`);
    await expect(page.getByText(/conferma dalla tua email/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Attiva la passkey' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Invia il link' }).click();
    await expect.poll(async () => (await queuedEmails(user.email, 'factor-enroll-confirm')).length).toBe(1);
    const [email] = await queuedEmails(user.email, 'factor-enroll-confirm');
    const link = String(email!.secrets?.link);
    expect(link).toMatch(/^http:\/\/app\.localhost:3000\/sicurezza\/conferma\/[A-Za-z0-9_-]+$/);

    const pending = () =>
      ownerPool().query(
        `SELECT 1 FROM public."verification" WHERE "identifier" LIKE 'factor-enroll:%' AND "value" = $1`,
        [user.id],
      );
    await page.goto(link);
    await expect(page.getByRole('button', { name: 'Conferma' })).toBeVisible();
    expect((await pending()).rowCount, 'la pagina del link non consuma il token').toBe(1);
    await page.getByRole('button', { name: 'Conferma' }).click();
    await page.waitForURL(`${APP}/attiva-accesso`);
    expect((await pending()).rowCount).toBe(0);

    await page.getByRole('button', { name: 'Attiva la passkey' }).click();
    // Dopo l'attivazione la pagina porta a /n, e il selettore all'unico negozio del titolare (03 §Selettore, ACC-T05).
    await page.waitForURL(`${APP}/n/negozio-a`);
    expect(await currentSession(context)).toMatchObject({ kind: 'passkey' });
    expect(await passkeysOf(user.id)).toHaveLength(1);
  });

  test('ACC-008: senza sessione la pagina del link chiede il login e poi torna alla pagina, senza consumare il token', async ({
    page,
    browser,
  }) => {
    const user = await newUser('conferma-senza-sessione');
    await signInWithPassword(page, user, { next: '/attiva-accesso' });
    await page.waitForURL(`${APP}/attiva-accesso`);
    await page.getByRole('button', { name: 'Invia il link' }).click();
    await expect.poll(async () => (await queuedEmails(user.email, 'factor-enroll-confirm')).length).toBe(1);
    const [email] = await queuedEmails(user.email, 'factor-enroll-confirm');
    const link = String(email!.secrets?.link);

    const fresh = await browser.newContext();
    try {
      const anonymous = await fresh.newPage();
      await anonymous.goto(link);
      await anonymous.waitForURL((url) => url.pathname === '/accedi');
      expect(new URL(anonymous.url()).searchParams.get('next')).toBe(new URL(link).pathname);
      // Il login dal browser senza sessione riporta alla pagina del link, che mostra solo «Conferma».
      await anonymous.getByLabel('Email').fill(user.email);
      await anonymous.getByLabel('Password').fill(user.password);
      await anonymous.getByRole('button', { name: 'Entra', exact: true }).click();
      await anonymous.waitForURL(link);
      await expect(anonymous.getByRole('button', { name: 'Conferma' })).toBeVisible();
    } finally {
      await fresh.close();
    }
    const pending = await ownerPool().query(
      `SELECT 1 FROM public."verification" WHERE "identifier" LIKE 'factor-enroll:%' AND "value" = $1`,
      [user.id],
    );
    expect(pending.rowCount).toBe(1);
  });

  test('ACC-003 ACC-008: se la finestra del primo fattore scade a pagina aperta, «Attiva la passkey» riceve 403 FACTOR_ENROLL_CONFIRMATION_REQUIRED e la pagina si ricarica su «conferma dalla tua email» con «Invia il link», senza messaggi d’errore e senza passkey', async ({
    page,
  }) => {
    await addVirtualAuthenticator(page);
    const user = await newUser('finestra-scaduta');
    await signInWithPassword(page, user, { next: '/attiva-accesso' });
    await page.waitForURL(`${APP}/attiva-accesso`);
    await setFactorEnrollWindow(page.context(), '10 minutes');
    await page.reload();
    await expect(page.getByRole('button', { name: 'Attiva la passkey' })).toBeVisible();

    await setFactorEnrollWindow(page.context(), '-1 minute');
    const alerts = await watchAlerts(page);
    const rejected = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/auth/passkey/generate-register-options',
    );
    await page.getByRole('button', { name: 'Attiva la passkey' }).click();
    const response = await rejected;
    expect(response.status()).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED' });

    await expect(page.getByText(/conferma dalla tua email/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Invia il link' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Attiva la passkey' })).toHaveCount(0);
    expect(await alerts(), 'nessun messaggio d’errore, nemmeno prima del ricaricamento').toEqual([]);
    expect(new URL(page.url()).pathname).toBe('/attiva-accesso');
    expect(await passkeysOf(user.id)).toEqual([]);
  });

  for (const step of ['Mostra la chiave', 'Verifica'] as const) {
    test(`ACC-003 ACC-008: con l’app di autenticazione, se la finestra del primo fattore scade a pagina aperta prima di «${step}», la risposta è 403 FACTOR_ENROLL_CONFIRMATION_REQUIRED e la pagina si ricarica su «conferma dalla tua email» senza messaggi d’errore; il TOTP resta spento`, async ({
      page,
    }) => {
      const user = await newUser(step === 'Verifica' ? 'finestra-scaduta-verifica' : 'finestra-scaduta-chiave');
      await signInWithPassword(page, user, { next: '/attiva-accesso' });
      await page.waitForURL(`${APP}/attiva-accesso`);
      await setFactorEnrollWindow(page.context(), '10 minutes');
      await page.reload();
      await page.getByRole('button', { name: /usa un.app di autenticazione/i }).click();
      await page.getByLabel('Password').fill(user.password);
      let path = '/api/auth/two-factor/enable';
      if (step === 'Verifica') {
        // La chiave arriva con la finestra aperta; la finestra scade mentre si copia il codice dall'app.
        await page.getByRole('button', { name: 'Mostra la chiave' }).click();
        const key = (await page.getByLabel('Chiave segreta').innerText()).trim();
        await page.getByLabel('Codice').fill(totpCode(key.replaceAll(' ', '')));
        path = '/api/auth/two-factor/verify-totp';
      }

      await setFactorEnrollWindow(page.context(), '-1 minute');
      const alerts = await watchAlerts(page);
      const rejected = page.waitForResponse((response) => new URL(response.url()).pathname === path);
      await page.getByRole('button', { name: step, exact: true }).click();
      const response = await rejected;
      expect(response.status()).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED' });

      await expect(page.getByText(/conferma dalla tua email/i)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Invia il link' })).toBeVisible();
      expect(await alerts(), 'nessun messaggio d’errore, nemmeno prima del ricaricamento').toEqual([]);
      expect(await totpEnabled(user.id)).toBe(false);
    });
  }
});

test.describe('ritorno dopo il login', () => {
  test('ACC-003: senza sessione /attiva-accesso?next=… rimanda al login conservando il next; dopo il login si torna alla pagina con lo stesso next, e dopo l’attivazione della passkey si prosegue lì', async ({
    page,
  }) => {
    await addVirtualAuthenticator(page);
    const user = await newUser('attivazione-next');
    const target = '/n?da=attivazione';
    await page.goto(`${APP}/attiva-accesso?next=${encodeURIComponent(target)}`);
    await page.waitForURL((url) => url.pathname === '/accedi');
    const back = new URL(page.url()).searchParams.get('next');
    expect(back, 'il next di /accedi').not.toBeNull();
    const backUrl = new URL(back!, APP);
    expect(backUrl.pathname).toBe('/attiva-accesso');
    expect(backUrl.searchParams.get('next')).toBe(target);

    await page.getByLabel('Email').fill(user.email);
    await page.getByLabel('Password').fill(user.password);
    await page.getByRole('button', { name: 'Entra', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/attiva-accesso' && url.searchParams.get('next') === target);

    await admitFirstFactor(page.context());
    await page.reload();
    await page.getByRole('button', { name: 'Attiva la passkey' }).click();
    await page.waitForURL(`${APP}${target}`);
    expect(await passkeysOf(user.id)).toHaveLength(1);
  });
});

test.describe('messaggi in italiano', () => {
  test('ACC-003: con una password sbagliata /accedi mostra «Email o password non corrette.», non il messaggio inglese di Better Auth', async ({
    page,
  }) => {
    const user = await newUser('password-sbagliata');
    await signInWithPassword(page, { ...user, password: 'una-password-sbagliata' });
    await expect(page.getByRole('main').getByRole('alert')).toHaveText('Email o password non corrette.');
    expect(new URL(page.url()).pathname).toBe('/accedi');
  });

  // Nota (m) della quinta revisione di ACC-T03: un guasto del servizio (500 senza corpo, 502–504 del proxy) o una
  // chiamata che non arriva al server mostrano il messaggio del servizio, non il testo di riserva della pagina, che su
  // /accedi darebbe la colpa ai dati inseriti. «Invia il link» di /attiva-accesso segue lo stesso ordine di errorMessage:
  // un guasto mostra il messaggio del servizio, e un codice noto il suo testo invece del testo di riserva. Le risposte si
  // sostituiscono, o la richiesta si interrompe, nel browser, prima che arrivino alla pagina.
  const SERVICE_DOWN = 'Il servizio non risponde: controlla la connessione e riprova tra poco.';

  test('ACC-003: se /api/auth/sign-in/email risponde 500 senza corpo, /accedi mostra il messaggio del servizio, non «Email o password non corrette.»', async ({
    page,
  }) => {
    const user = await newUser('login-servizio-500');
    await page.route('**/api/auth/sign-in/email**', (route) => route.fulfill({ status: 500, body: '' }));
    await signInWithPassword(page, user);
    await expect(page.getByRole('main').getByRole('alert')).toHaveText(SERVICE_DOWN);
    expect(new URL(page.url()).pathname).toBe('/accedi');
  });

  test('ACC-003: se la richiesta di /api/auth/sign-in/email non arriva al server (rete interrotta), /accedi mostra il messaggio del servizio', async ({
    page,
  }) => {
    const user = await newUser('login-rete-interrotta');
    await page.route('**/api/auth/sign-in/email**', (route) => route.abort('internetdisconnected'));
    await signInWithPassword(page, user);
    await expect(page.getByRole('main').getByRole('alert')).toHaveText(SERVICE_DOWN);
    expect(new URL(page.url()).pathname).toBe('/accedi');
  });

  /** Apre «conferma dalla tua email» su /attiva-accesso con un utente senza secondo fattore, entrato con la password. */
  async function openRequestLink(page: Page, label: string): Promise<TestUser> {
    const user = await newUser(label);
    await signInWithPassword(page, user, { next: '/attiva-accesso' });
    await page.waitForURL(`${APP}/attiva-accesso`);
    await expect(page.getByRole('button', { name: 'Invia il link' })).toBeVisible();
    return user;
  }

  test('ACC-003 ACC-008: «Invia il link» con un errore dal codice noto (403 FACTOR_ENROLL_NOT_NEEDED) mostra il messaggio del progetto, non il testo di riserva', async ({
    page,
  }) => {
    const message = 'Il link di conferma serve solo a chi entra con la password e non ha ancora un secondo fattore.';
    const user = await openRequestLink(page, 'invia-link-errore');
    await page.route('**/api/auth/factor-enroll/request**', (route) =>
      route.fulfill({ status: 403, json: { code: 'FACTOR_ENROLL_NOT_NEEDED', message } }),
    );
    await page.getByRole('button', { name: 'Invia il link' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toHaveText(message);
    expect(await queuedEmails(user.email, 'factor-enroll-confirm'), 'nessun link accodato').toHaveLength(0);
  });

  test('ACC-003 ACC-008: se /api/auth/factor-enroll/request risponde 500 senza corpo, «Invia il link» mostra il messaggio del servizio, non il testo di riserva', async ({
    page,
  }) => {
    const user = await openRequestLink(page, 'invia-link-servizio-500');
    await page.route('**/api/auth/factor-enroll/request**', (route) => route.fulfill({ status: 500, body: '' }));
    await page.getByRole('button', { name: 'Invia il link' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toHaveText(SERVICE_DOWN);
    expect(await queuedEmails(user.email, 'factor-enroll-confirm'), 'nessun link accodato').toHaveLength(0);
  });
});

test.describe('host dei negozi', () => {
  test('NEG-010: /api/auth/* su negozio-a riceve il 404 del proxy', async () => {
    for (const path of [
      '/api/auth/get-session',
      '/api/auth/sign-in/email',
      '/api/auth/passkey/generate-authenticate-options',
    ]) {
      const reply = await rawRequest({ host: 'negozio-a.localhost:3000', path });
      expectProxyNotFound(reply, path);
    }
  });
});

import { type APIResponse, type BrowserContext, expect, type Page, test } from '@playwright/test';
import { createTestUser, deleteTestUsers, type TestUser } from '../fixtures/auth';
import { totpCode } from '../fixtures/totp';
import { ADMIN_ORIGIN, openAdminSession } from './support/admin-session';
import { closeJobsPool, deleteQueuedEmails } from './support/jobs-pool';
import { closeOwnerPool, ownerPool } from './support/owner-pool';
import { addVirtualAuthenticator } from './support/webauthn';

// I cookie del progetto nel browser (08 OPS-041; OPS-T09, note del piano): ogni riga Set-Cookie che il browser riceve
// durante i login (password e codice dell'app di autenticazione, registrazione e login con la passkey, pannello) e le
// uscite deve avere il nome con il prefisso __Host- e gli attributi Secure, HttpOnly, SameSite=Lax e Path=/, senza
// Domain. Vale anche per le righe che fanno scadere un cookie (Max-Age=0): un cookie __Host- che il browser rifiuta non
// verrebbe cancellato. Il server è `next dev` di Playwright su http://*.localhost, dove Chromium accetta i cookie Secure
// (localhost è un contesto sicuro). Le righe si leggono dagli header grezzi delle risposte (headersArray, che riporta
// ogni Set-Cookie), sia delle pagine e dei loro fetch sia delle richieste fatte con page.request. Ogni prova controlla
// anche di aver visto i cookie che il suo percorso scrive, così non passa senza aver guardato niente.
// I cookie sono di Better Auth e di src/server/auth/new-device.ts (di joo): un difetto trovato qui diventa una
// correzione di joo (docs/due-postazioni.md, OPS-T09).

const APP = 'http://app.localhost:3000';
const SESSION = '__Host-ba.session_token';
const TWO_FACTOR = '__Host-ba.two_factor';
const DONT_REMEMBER = '__Host-ba.dont_remember';
const PASSKEY_CHALLENGE = '__Host-ba.better-auth-passkey';
const KNOWN = '__Host-known';

interface CookieLine {
  url: string;
  line: string;
  name: string;
  attributes: Map<string, string>;
}

function parseSetCookie(url: string, line: string): CookieLine {
  const [pair = '', ...rest] = line.split(';').map((part) => part.trim());
  const equals = pair.indexOf('=');
  const attributes = new Map(
    rest
      .filter((part) => part !== '')
      .map((part): [string, string] => {
        const index = part.indexOf('=');
        return index === -1 ? [part.toLowerCase(), ''] : [part.slice(0, index).toLowerCase(), part.slice(index + 1)];
      }),
  );
  return { url, line, name: equals === -1 ? pair : pair.slice(0, equals), attributes };
}

/** Le righe Set-Cookie di una serie di header grezzi (una per voce; più righe in una voce si separano a capo). */
function setCookieLines(url: string, headers: { name: string; value: string }[]): CookieLine[] {
  return headers
    .filter((entry) => entry.name.toLowerCase() === 'set-cookie')
    .flatMap((entry) => entry.value.split('\n'))
    .filter((line) => line.trim() !== '')
    .map((line) => parseSetCookie(url, line));
}

interface Recorder {
  /** Le righe raccolte finora, dopo aver aspettato la lettura degli header delle risposte già arrivate. */
  lines(): Promise<CookieLine[]>;
  /** Aggiunge le righe di una risposta di page.request (che non passa dagli eventi del contesto). */
  addApiResponse(response: APIResponse): Promise<void>;
}

/** Raccoglie ogni Set-Cookie delle risposte del contesto, dalle pagine e dai loro fetch. */
function recordSetCookies(context: BrowserContext): Recorder {
  const collected: CookieLine[] = [];
  const pending: Promise<void>[] = [];
  context.on('response', (response) => {
    pending.push(
      response.headersArray().then((headers) => {
        collected.push(...setCookieLines(response.url(), headers));
      }),
    );
  });
  return {
    async lines() {
      // Una risposta di cui il browser non dà più gli header (pagina chiusa) si salta: i cookie attesi si controllano
      // a parte.
      await Promise.allSettled(pending);
      return [...collected];
    },
    async addApiResponse(response) {
      collected.push(...setCookieLines(response.url(), response.headersArray()));
    },
  };
}

/** OPS-041 su ogni riga, e i nomi attesi fra quelli visti. */
function expectProjectCookies(lines: readonly CookieLine[], expectedNames: readonly string[]): void {
  expect(lines.length, 'righe Set-Cookie raccolte').toBeGreaterThan(0);
  for (const cookie of lines) {
    const label = `${cookie.name} (${new URL(cookie.url).host}${new URL(cookie.url).pathname})`;
    expect(cookie.name, `${label}: prefisso`).toMatch(/^__Host-/);
    expect(cookie.attributes.has('secure'), `${label}: Secure`).toBe(true);
    expect(cookie.attributes.has('httponly'), `${label}: HttpOnly`).toBe(true);
    expect(cookie.attributes.get('samesite')?.toLowerCase(), `${label}: SameSite`).toBe('lax');
    expect(cookie.attributes.get('path'), `${label}: Path`).toBe('/');
    expect(cookie.attributes.has('domain'), `${label}: Domain`).toBe(false);
  }
  expect([...new Set(lines.map((cookie) => cookie.name))], 'cookie visti').toEqual(
    expect.arrayContaining([...expectedNames]),
  );
}

const createdUsers: TestUser[] = [];

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(ownerPool(), `e2e-cookie-${label}`);
  createdUsers.push(user);
  return user;
}

test.afterAll(async () => {
  const emails = createdUsers.map((user) => user.email);
  await deleteQueuedEmails(emails);
  await deleteTestUsers(
    ownerPool(),
    createdUsers.map((user) => user.id),
  );
  await closeJobsPool();
  await closeOwnerPool();
});

/** Login con email e password dalla pagina /accedi di app, con `next` facoltativo (come in auth-factors.spec.ts). */
async function signInWithPassword(page: Page, user: TestUser, options: { rememberMe: boolean; next?: string }) {
  await page.goto(`${APP}/accedi${options.next === undefined ? '' : `?next=${encodeURIComponent(options.next)}`}`);
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByLabel('Ricordami').setChecked(options.rememberMe);
  await page.getByRole('button', { name: 'Entra', exact: true }).click();
}

/** La sessione del contesto ammessa al primo fattore, come quella di invites/accept (auth-factors.spec.ts). */
async function admitFirstFactor(context: BrowserContext): Promise<void> {
  const cookie = (await context.cookies(APP)).find((entry) => entry.name === SESSION);
  expect(cookie, 'cookie di sessione').toBeDefined();
  const token = decodeURIComponent(cookie!.value).split('.')[0];
  const result = await ownerPool().query(
    `UPDATE public."session" SET "fromInvite" = true, "authenticatedAt" = now() WHERE "token" = $1`,
    [token],
  );
  expect(result.rowCount).toBe(1);
}

/** «Esci» di app con sign-out (stessa origine), con le righe Set-Cookie della risposta. */
async function signOut(page: Page, recorder: Recorder): Promise<void> {
  const response = await page.request.post(`${APP}/api/auth/sign-out`, { headers: { origin: APP }, data: {} });
  expect(response.status(), 'sign-out').toBe(200);
  await recorder.addApiResponse(response);
}

test.describe('cookie del progetto (OPS-041)', () => {
  test.describe.configure({ timeout: 120_000 });

  test('OPS-041: login con password e con il codice dell’app di autenticazione, e le uscite: ogni Set-Cookie è __Host-, Secure, HttpOnly, SameSite=Lax, Path=/ e senza Domain', async ({
    page,
    context,
  }) => {
    const recorder = recordSetCookies(context);
    const user = await newUser('totp');
    // Attivazione del TOTP dalla sessione ammessa al primo fattore (03 ACC-003, ACC-008).
    await signInWithPassword(page, user, { rememberMe: true, next: '/attiva-accesso' });
    await page.waitForURL(`${APP}/attiva-accesso`);
    await admitFirstFactor(context);
    await page.reload();
    await page.getByRole('button', { name: /usa un.app di autenticazione/i }).click();
    await page.getByLabel('Password').fill(user.password);
    await page.getByRole('button', { name: 'Mostra la chiave' }).click();
    const secret = (await page.getByLabel('Chiave segreta').innerText()).trim().replaceAll(' ', '');
    await page.getByLabel('Codice').fill(totpCode(secret));
    await page.getByRole('button', { name: 'Verifica' }).click();
    await page.getByRole('button', { name: 'Li ho salvati' }).click();
    await page.waitForURL(`${APP}/n`);
    await signOut(page, recorder);
    // Login con password e codice, senza «Ricordami».
    await signInWithPassword(page, user, { rememberMe: false });
    const codeField = page.getByLabel(/codice dell.app di autenticazione/i);
    await expect(codeField).toBeVisible();
    await codeField.fill(totpCode(secret));
    await page.getByRole('button', { name: 'Verifica' }).click();
    await page.waitForURL(`${APP}/n`);
    await signOut(page, recorder);
    expectProjectCookies(await recorder.lines(), [SESSION, TWO_FACTOR, DONT_REMEMBER]);
  });

  test('OPS-041: registrazione della passkey, login con la passkey da un browser nuovo e uscita: ogni Set-Cookie rispetta OPS-041, compresi la sfida WebAuthn e __Host-known', async ({
    page,
    context,
  }) => {
    const recorder = recordSetCookies(context);
    await addVirtualAuthenticator(page);
    const user = await newUser('passkey');
    await signInWithPassword(page, user, { rememberMe: true, next: '/attiva-accesso' });
    await page.waitForURL(`${APP}/attiva-accesso`);
    await admitFirstFactor(context);
    await page.reload();
    await page.getByRole('button', { name: 'Attiva la passkey' }).click();
    await page.waitForURL(`${APP}/n`);
    await signOut(page, recorder);
    // Il login con la passkey da un browser che non ha __Host-known (ACC-005): il server lo scrive.
    await context.clearCookies({ name: KNOWN });
    await page.goto(`${APP}/accedi`);
    await page.getByRole('button', { name: 'Entra con la passkey' }).click();
    await page.waitForURL(`${APP}/n`);
    await signOut(page, recorder);
    expectProjectCookies(await recorder.lines(), [SESSION, PASSKEY_CHALLENGE, KNOWN]);
  });

  test('OPS-041: login sul pannello e «Esci»: ogni Set-Cookie rispetta OPS-041, compresa la riga che fa scadere la sessione', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    try {
      const recorder = recordSetCookies(context);
      const user = await newUser('pannello');
      const page = await openAdminSession(ownerPool(), context, user);
      await page.goto(`${ADMIN_ORIGIN}/`);
      await page.getByRole('button', { name: 'Esci', exact: true }).click();
      await page.waitForURL(`${ADMIN_ORIGIN}/accedi`);
      const lines = await recorder.lines();
      expectProjectCookies(lines, [SESSION]);
      expect(
        lines.some((cookie) => cookie.name === SESSION && cookie.attributes.get('max-age') === '0'),
        'la riga che fa scadere il cookie di sessione',
      ).toBe(true);
    } finally {
      await context.close();
    }
  });
});

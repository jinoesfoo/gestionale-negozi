import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { type Browser, type BrowserContext, expect, type Locator, type Page, test } from '@playwright/test';
import { platform } from '../../src/config/platform';
import { createTestUser, deleteTestUsers, type TestUser } from '../fixtures/auth';
import { deleteTestShops, sessionTokenFromCookieValue } from '../fixtures/shops';
import { closeJobsPool, deleteQueuedEmails, queuedEmails } from './support/jobs-pool';
import { closeOwnerPool, ownerPool } from './support/owner-pool';

// Il pannello di amministrazione nel browser (07 §Area e accesso, ADM-001, ADM-002, ADM-003, ADM-011; 03 ACC-007;
// ADM-T01, note (1), (7), (8) e (9) del piano). Il server è `next dev` di Playwright, sull'host admin.localhost:3000.
// Gli e2e del pannello non fanno cerimonie WebAuthn (in sviluppo l'rpID è app.localhost, che Chromium rifiuta su
// admin.localhost: le cerimonie sono nei test d'integrazione con l'autenticatore software): la sessione nasce dal login
// con email e password fatto dalla pagina con fetch('/api/auth/sign-in/email') sull'host admin, senza «ricordami», e
// il proprietario la rende passkey con passkeyId di una passkey scritta da lui, creata dopo la nomina (riga di
// platform_admins con created_at di un'ora fa). Utenti, nomine, passkey e link si scrivono con il proprietario
// (support/owner-pool.ts), e si cancellano alla fine con gli utenti (chiavi esterne in cascata); i negozi creati dal
// pannello si cancellano per sottodominio, le email accodate (browser nuovo, ACC-005, e inviti) per indirizzo.
// La struttura su cui contano i passi (contratto della fase test):
// - /accedi del pannello: <h1>Accedi al pannello</h1> e il pulsante «Entra con la passkey», senza «Ricordami» né
//   campo della password (sessione di massimo 12 ore, ACC-007);
// - /registra-passkey/<token>: <h1>Registra la passkey</h1> e il pulsante «Conferma e registra la passkey»; la visita
//   non consuma il link e non apre sessioni (la conferma è il POST di admin-enrollment/start);
// - le pagine del gruppo (pannello): la navigazione con il collegamento «Nuovo negozio» e il pulsante «Esci»; la pagina
//   iniziale ha <h1>Pannello amministratore</h1>; /negozi/nuovo ha <h1>Nuovo negozio</h1>, i campi Nome, Sottodominio,
//   Email del titolare, Ragione sociale, Partita IVA, Codice fiscale, Codice SDI, PEC, Via, Città, CAP, Provincia, la
//   casella «Negozio di prova» e il pulsante «Crea negozio»; l'esito riuscito sta in un elemento role="status" con
//   «Negozio creato», il sottodominio già usato in un elemento role="alert" con «Sottodominio già usato», e dopo
//   l'errore i campi hanno ancora i valori scritti (dalla seconda revisione di ADM-T01);
// - il 403 di requireAdmin (forbidden.tsx del pannello) ha <h1>Serve la passkey</h1>; il 404 è il not-found della
//   radice, <h1>Pagina non trovata</h1>. forbidden() e notFound() rispondono 403 e 404 con il carico RSC, e i titoli li
//   disegna il browser dopo il caricamento di JavaScript, quindi si aspettano con un tempo più lungo.
// In fase test le pagine del pannello non ci sono: le prove falliscono sugli stati, sui titoli e sugli esiti che
// mancano.
// La pagina Sistema (07 ADM-009; ADM-T07, note (4) e (5) del piano), contratto della fase test di ADM-T07: nel menu del
// pannello il collegamento «Sistema» porta a /sistema, con un <main> che contiene <h1>Sistema</h1> e una <section> per
// voce, ognuna con il suo <h2> («Versione», «Backup», «Code dei lavori», «Certificati», …); la riga di backup scritta
// dalla prova (non riuscita, con un messaggio unico, finita adesso, quindi l'ultima) compare con la data gg/mm/aaaa
// hh:mm di Europe/Rome, «non riuscita» e il messaggio; le code stanno in una tabella con la colonna «In attesa»; in
// sviluppo Caddy non c'è, quindi i due certificati ({{DOMINIO}} = localhost e *.localhost) sono «non raggiungibile» e
// nessuno ha «scade per prima»; il link a Sentry c'è solo se sentryProjectUrl di src/config/platform.ts ha un valore.

const ADMIN = 'http://admin.localhost:3000';
const SESSION_COOKIE = '__Host-ba.session_token';
const HOUR_SECONDS = 3600;
const BOUNDARY_TIMEOUT = 15_000;

const createdUsers: TestUser[] = [];
const createdSubdomains: string[] = [];
const ownerEmails: string[] = [];
const createdBackupRuns: string[] = [];
const openContexts: BrowserContext[] = [];

test.afterEach(async () => {
  for (const context of openContexts.splice(0)) await context.close();
});

test.afterAll(async () => {
  const shops = await ownerPool().query<{ id: string }>(
    'SELECT id::text AS id FROM public.shops WHERE subdomain = ANY($1::text[])',
    [createdSubdomains],
  );
  await deleteTestShops(
    ownerPool(),
    shops.rows.map((row) => row.id),
  );
  // Solo se la prova della pagina Sistema ha scritto righe: così la pulizia del resto non dipende dalla tabella.
  if (createdBackupRuns.length > 0) {
    await ownerPool().query('DELETE FROM public.ops_backup_runs WHERE id = ANY($1::uuid[])', [createdBackupRuns]);
  }
  await deleteQueuedEmails([...ownerEmails, ...createdUsers.map((user) => user.email)]);
  await deleteTestUsers(
    ownerPool(),
    createdUsers.map((user) => user.id),
  );
  await closeJobsPool();
  await closeOwnerPool();
});

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(ownerPool(), `e2e-${label}`);
  createdUsers.push(user);
  return user;
}

/** Nomina l'utente amministratore della piattaforma, con la nomina di un'ora fa. */
async function nominate(userId: string): Promise<void> {
  await ownerPool().query(
    `INSERT INTO public.platform_admins (user_id, active, created_at)
     VALUES ($1, true, now() - make_interval(secs => $2::double precision))`,
    [userId, HOUR_SECONDS],
  );
}

/** Una passkey dell'utente scritta dal proprietario, creata adesso (dopo la nomina); il suo id. */
async function insertPasskey(userId: string): Promise<string> {
  const id = randomUUID();
  await ownerPool().query(
    `INSERT INTO public."passkey" ("id", "name", "publicKey", "userId", "credentialID", "counter", "deviceType",
                                   "backedUp", "transports", "createdAt")
     VALUES ($1, 'Passkey del pannello', $2, $3, $4, 0, 'singleDevice', false, 'internal', now())`,
    [id, randomBytes(65).toString('base64'), userId, randomBytes(16).toString('base64url')],
  );
  return id;
}

/** Un contesto nuovo del browser, chiuso dopo la prova. */
async function newContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext();
  openContexts.push(context);
  return context;
}

/**
 * Il login con email e password sull'host del pannello, senza «ricordami», fatto dalla pagina con fetch: la pagina resta
 * sull'host admin, con il cookie della sessione nel contesto.
 */
async function signInOnAdmin(context: BrowserContext, user: TestUser): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${ADMIN}/accedi`);
  const status = await page.evaluate(
    async ({ email, password }) => {
      const response = await fetch('/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password, rememberMe: false }),
      });
      return response.status;
    },
    { email: user.email, password: user.password },
  );
  expect(status, 'login con la password sull’host del pannello').toBe(200);
  return page;
}

async function sessionToken(context: BrowserContext): Promise<string> {
  const cookie = (await context.cookies(ADMIN)).find((entry) => entry.name === SESSION_COOKIE);
  expect(cookie, 'cookie di sessione del pannello').toBeDefined();
  return sessionTokenFromCookieValue(cookie!.value);
}

/** Rende la sessione del contesto una sessione passkey di adesso, con la passkey data, scritta dal proprietario. */
async function makePasskeySession(context: BrowserContext, passkeyId: string): Promise<void> {
  const result = await ownerPool().query(
    `UPDATE public."session" SET "kind" = 'passkey', "passkeyId" = $2, "authenticatedAt" = now() WHERE "token" = $1`,
    [await sessionToken(context), passkeyId],
  );
  expect(result.rowCount, 'sessione resa passkey').toBe(1);
}

/** Un amministratore nominato un'ora fa, entrato sul pannello, con la sessione resa passkey: la pagina del contesto. */
async function adminPage(browser: Browser, label: string): Promise<{ user: TestUser; page: Page }> {
  const user = await newUser(label);
  await nominate(user.id);
  const passkeyId = await insertPasskey(user.id);
  const context = await newContext(browser);
  const page = await signInOnAdmin(context, user);
  await makePasskeySession(context, passkeyId);
  return { user, page };
}

function title(page: Page, name: string): Locator {
  return page.getByRole('heading', { level: 1, name, exact: true });
}

async function sessionRows(userId: string): Promise<number> {
  const result = await ownerPool().query('SELECT 1 FROM public."session" WHERE "userId" = $1', [userId]);
  return result.rowCount ?? 0;
}

test.describe('ingresso al pannello', () => {
  test('ADM-001 ACC-007: /accedi del pannello ha «Accedi al pannello» e «Entra con la passkey», senza «Ricordami» né password', async ({
    page,
  }) => {
    const response = await page.goto(`${ADMIN}/accedi`);
    expect(response?.status()).toBe(200);
    await expect(title(page, 'Accedi al pannello')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Entra con la passkey', exact: true })).toBeVisible();
    await expect(page.getByLabel('Ricordami')).toHaveCount(0);
    await expect(page.getByLabel('Password')).toHaveCount(0);
  });

  test('ADM-011: /registra-passkey/<token> mostra la conferma senza consumare il link e senza aprire sessioni', async ({
    page,
  }) => {
    const user = await newUser('link');
    await nominate(user.id);
    const token = randomBytes(32).toString('base64url');
    const hash = createHash('sha256').update(token).digest('hex');
    await ownerPool().query(
      `INSERT INTO public.admin_enrollment_tokens (token_hash, user_id, expires_at)
       VALUES ($1, $2, now() + interval '30 minutes')`,
      [hash, user.id],
    );
    const response = await page.goto(`${ADMIN}/registra-passkey/${token}`);
    expect(response?.status()).toBe(200);
    await expect(title(page, 'Registra la passkey')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Conferma e registra la passkey', exact: true })).toBeVisible();
    const row = await ownerPool().query<{ used_at: Date | null }>(
      'SELECT used_at FROM public.admin_enrollment_tokens WHERE token_hash = $1',
      [hash],
    );
    expect(row.rows).toEqual([{ used_at: null }]);
    expect(await sessionRows(user.id)).toBe(0);
  });

  test('ADM-002: senza sessione, e con la sessione di un utente che non è amministratore, la pagina iniziale del pannello risponde 404', async ({
    browser,
  }) => {
    const anonymous = await (await newContext(browser)).newPage();
    const response = await anonymous.goto(`${ADMIN}/`);
    expect(response?.status()).toBe(404);
    await expect(title(anonymous, 'Pagina non trovata')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });

    const user = await newUser('non-admin');
    const context = await newContext(browser);
    const page = await signInOnAdmin(context, user);
    await makePasskeySession(context, await insertPasskey(user.id));
    const refused = await page.goto(`${ADMIN}/`);
    expect(refused?.status()).toBe(404);
    await expect(title(page, 'Pagina non trovata')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
  });

  test('ADM-001: un amministratore entrato con la sola password riceve 403 «Serve la passkey»', async ({ browser }) => {
    const user = await newUser('password');
    await nominate(user.id);
    const page = await signInOnAdmin(await newContext(browser), user);
    const response = await page.goto(`${ADMIN}/`);
    expect(response?.status()).toBe(403);
    await expect(title(page, 'Serve la passkey')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
  });

  test('ADM-001: un amministratore con la sessione passkey vede il pannello, con «Nuovo negozio» ed «Esci»', async ({
    browser,
  }) => {
    const { page } = await adminPage(browser, 'pannello');
    const response = await page.goto(`${ADMIN}/`);
    expect(response?.status()).toBe(200);
    await expect(title(page, 'Pannello amministratore')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Nuovo negozio', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Esci', exact: true })).toBeVisible();
  });
});

test.describe('creazione di un negozio', () => {
  test('ADM-003 ADM-010: dal modulo «Nuovo negozio» nasce il negozio di prova in stato trial con l’invito del titolare e l’email; lo stesso sottodominio una seconda volta è «Sottodominio già usato» e il modulo tiene i valori scritti', async ({
    browser,
  }) => {
    const { user, page } = await adminPage(browser, 'crea');
    const suffix = randomBytes(4).toString('hex');
    const subdomain = `adm-t01-e2e-${suffix}`;
    const ownerEmail = `titolare-e2e-${suffix}@prove.invalid`;
    createdSubdomains.push(subdomain);
    ownerEmails.push(ownerEmail);

    await page.goto(`${ADMIN}/`);
    await expect(title(page, 'Pannello amministratore')).toBeVisible();
    await page.getByRole('link', { name: 'Nuovo negozio', exact: true }).click();
    await page.waitForURL(`${ADMIN}/negozi/nuovo`);
    await expect(title(page, 'Nuovo negozio')).toBeVisible();
    for (const label of [
      'Ragione sociale',
      'Partita IVA',
      'Codice fiscale',
      'Codice SDI',
      'PEC',
      'Via',
      'Città',
      'CAP',
    ]) {
      await expect(page.getByLabel(label, { exact: true }), label).toBeVisible();
    }
    await page.getByLabel('Nome', { exact: true }).fill('Bottega del pannello');
    await page.getByLabel('Sottodominio', { exact: true }).fill(subdomain);
    await page.getByLabel('Email del titolare', { exact: true }).fill(ownerEmail);
    await page.getByLabel('Provincia', { exact: true }).fill('MI');
    await page.getByLabel('Negozio di prova', { exact: true }).check();
    await page.getByRole('button', { name: 'Crea negozio', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Negozio creato' })).toBeVisible({
      timeout: BOUNDARY_TIMEOUT,
    });

    const shops = await ownerPool().query<{ id: string; status: string; is_test: boolean; name: string }>(
      'SELECT id::text AS id, status, is_test, name FROM public.shops WHERE subdomain = $1',
      [subdomain],
    );
    expect(shops.rows).toEqual([
      { id: expect.any(String), status: 'trial', is_test: true, name: 'Bottega del pannello' },
    ]);
    const shopId = shops.rows[0]!.id;
    const invitations = await ownerPool().query<{ email: string; role: string; invited_by: string }>(
      'SELECT email, role, invited_by FROM public.invitations WHERE shop_id = $1::uuid',
      [shopId],
    );
    expect(invitations.rows).toEqual([{ email: ownerEmail, role: 'owner', invited_by: user.id }]);
    const audit = await ownerPool().query<{ action: string; actor_type: string; actor_user_id: string }>(
      'SELECT action, actor_type, actor_user_id FROM public.audit_log WHERE shop_id = $1::uuid ORDER BY action',
      [shopId],
    );
    expect(audit.rows).toEqual([
      { action: 'member_invited', actor_type: 'admin', actor_user_id: user.id },
      { action: 'shop_created', actor_type: 'admin', actor_user_id: user.id },
    ]);
    expect((await queuedEmails(ownerEmail, 'invitation')).length).toBe(1);

    await page.goto(`${ADMIN}/negozi/nuovo`);
    await page.getByLabel('Nome', { exact: true }).fill('Bottega doppia');
    await page.getByLabel('Sottodominio', { exact: true }).fill(subdomain);
    await page.getByLabel('Email del titolare', { exact: true }).fill(`altro-${ownerEmail}`);
    ownerEmails.push(`altro-${ownerEmail}`);
    await page.getByRole('button', { name: 'Crea negozio', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Sottodominio già usato' })).toBeVisible({
      timeout: BOUNDARY_TIMEOUT,
    });
    // Dopo l'errore il modulo non si svuota: i campi hanno ancora quello che l'amministratore aveva scritto.
    await expect(page.getByLabel('Nome', { exact: true })).toHaveValue('Bottega doppia');
    await expect(page.getByLabel('Sottodominio', { exact: true })).toHaveValue(subdomain);
    await expect(page.getByLabel('Email del titolare', { exact: true })).toHaveValue(`altro-${ownerEmail}`);
    const again = await ownerPool().query('SELECT 1 FROM public.shops WHERE subdomain = $1', [subdomain]);
    expect(again.rowCount).toBe(1);
  });
});

test.describe('«Esci»', () => {
  test('ADM-001: «Esci» chiude la sessione: la riga non c’è più, la pagina va su /accedi, e il pannello risponde 404', async ({
    browser,
  }) => {
    const { user, page } = await adminPage(browser, 'esci');
    await page.goto(`${ADMIN}/`);
    await expect(title(page, 'Pannello amministratore')).toBeVisible();
    await page.getByRole('button', { name: 'Esci', exact: true }).click();
    await page.waitForURL(`${ADMIN}/accedi`);
    expect(await sessionRows(user.id)).toBe(0);
    const response = await page.goto(`${ADMIN}/`);
    expect(response?.status()).toBe(404);
  });
});

/**
 * La versione che mostra il server delle prove: APP_VERSION delle righe di .env.test, che Playwright passa al server
 * sopra il process.env del runner, oppure quella del runner, oppure `dev` (appVersion di src/config/env.ts).
 */
function serverVersion(): string {
  const file = join(import.meta.dirname, '..', '..', '.env.test');
  const present = (value: string | undefined) => (value === undefined || value.trim() === '' ? undefined : value);
  const fromFile = existsSync(file) ? present(parseEnv(readFileSync(file, 'utf8')).APP_VERSION) : undefined;
  return fromFile ?? present(process.env.APP_VERSION) ?? 'dev';
}

/** La sezione della pagina con il titolo <h2> dato. */
function pageSection(page: Page, heading: string): Locator {
  return page.locator('section').filter({ has: page.getByRole('heading', { level: 2, name: heading, exact: true }) });
}

test.describe('pagina Sistema', () => {
  test('ADM-009: l’amministratore apre «Sistema» dal menu e vede la versione, la riga di backup scritta dalla prova con data ed esito, le code, i certificati «non raggiungibile» e il link a Sentry solo se configurato', async ({
    browser,
  }) => {
    const { page } = await adminPage(browser, 'sistema');
    const message = `prova e2e ${randomBytes(4).toString('hex')}`;
    const inserted = await ownerPool().query<{ id: string; finished: string }>(
      `INSERT INTO public.ops_backup_runs (kind, started_at, finished_at, ok, message)
       VALUES ('diff', now() - interval '125 seconds', now(), false, $1)
       RETURNING id::text AS id, to_char(finished_at AT TIME ZONE 'Europe/Rome', 'DD/MM/YYYY HH24:MI') AS finished`,
      [message],
    );
    const row = inserted.rows[0]!;
    createdBackupRuns.push(row.id);

    await page.goto(`${ADMIN}/`);
    await expect(title(page, 'Pannello amministratore')).toBeVisible();
    await page.getByRole('link', { name: 'Sistema', exact: true }).click();
    await page.waitForURL(`${ADMIN}/sistema`);
    await expect(title(page, 'Sistema')).toBeVisible();

    await expect(pageSection(page, 'Versione')).toContainText(serverVersion());

    const backup = pageSection(page, 'Backup');
    await expect(backup).toContainText(row.finished);
    await expect(backup).toContainText('non riuscita');
    await expect(backup).toContainText(message);

    const queues = pageSection(page, 'Code dei lavori');
    await expect(queues.getByRole('columnheader', { name: 'In attesa', exact: true })).toBeVisible();
    await expect(queues.getByRole('cell', { name: 'email.send', exact: true })).toBeVisible();

    const certificates = pageSection(page, 'Certificati').getByRole('listitem');
    await expect(certificates).toHaveCount(2);
    await expect(certificates.filter({ hasText: /^\s*localhost/ })).toContainText('non raggiungibile');
    await expect(certificates.filter({ hasText: /^\s*\*\.localhost/ })).toContainText('non raggiungibile');
    await expect(pageSection(page, 'Certificati')).not.toContainText('scade per prima');

    const sentry = platform.sentryProjectUrl?.trim();
    if (sentry === undefined || sentry === '') {
      await expect(page.getByRole('heading', { level: 2, name: 'Errori recenti', exact: true })).toHaveCount(0);
      await expect(page.getByRole('main')).not.toContainText(/sentry/i);
    } else {
      await expect(pageSection(page, 'Errori recenti').locator(`a[href="${sentry}"]`)).toBeVisible();
    }
  });

  test('ADM-009 ADM-002: senza sessione /sistema risponde 404 e non mostra la pagina', async ({ browser }) => {
    const anonymous = await (await newContext(browser)).newPage();
    const response = await anonymous.goto(`${ADMIN}/sistema`);
    expect(response?.status()).toBe(404);
    await expect(title(anonymous, 'Pagina non trovata')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
    await expect(title(anonymous, 'Sistema')).toHaveCount(0);
  });
});

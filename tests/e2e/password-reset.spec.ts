import { randomUUID } from 'node:crypto';
import { expect, type Page, type Response, test } from '@playwright/test';
import { createTestUser, deleteTestUsers, type TestUser } from '../fixtures/auth';
import { closeJobsPool, deleteQueuedEmails, queuedEmails } from './support/jobs-pool';
import { closeOwnerPool, ownerPool } from './support/owner-pool';

// Recupero della password nel browser, dall'inizio alla fine (03 ACC-013; ACC-T04, note (8)(e) e (13) del piano e
// nota (h) della fase test). Su /accedi il link «Password dimenticata?» porta a /recupera-password: il campo «Email» e
// il pulsante «Invia il link» chiamano /request-password-reset senza redirectTo (Better Auth lo controllerebbe con
// l'elenco delle origini), poi la pagina dice di controllare anche lo spam e che un altro link si può chiedere dopo 2
// minuti. Il link arriva con l'email password-reset, nei segreti cifrati del lavoro, e si legge dalla coda con la
// connessione di app_jobs (tests/e2e/support/jobs-pool.ts). Su /recupera-password/<token> il campo «Nuova password» e
// il pulsante «Imposta la password» chiamano /reset-password; poi un messaggio con il link ad /accedi, dove si entra con
// la nuova password. Un link non più valido (400 INVALID_TOKEN, per esempio usato due volte) la pagina lo dice e
// rimanda a /recupera-password. Il proprietario scrive gli utenti e legge l'hash della password; il browser entra
// dall'IP esente dal limitatore (ACC-004). Le nuove password sono lunghe e casuali: il controllo delle password
// trapelate (ACC-002) le accetta, anche quando il servizio non risponde.

const APP = 'http://app.localhost:3000';
const RECOVERY_URL = `${APP}/recupera-password`;
/** Il link dell'email: https://app.{{DOMINIO}}/recupera-password/<token>, in sviluppo su app.localhost:3000. */
const LINK = /^http:\/\/app\.localhost:3000\/recupera-password\/[A-Za-z0-9_-]+$/;

const createdUsers: TestUser[] = [];

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(ownerPool(), `e2e-${label}`);
  createdUsers.push(user);
  return user;
}

test.afterAll(async () => {
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  // Le righe di verification dei link e delle riserve (valore: l'id dell'utente), le sessioni e le righe del registro
  // le cancella deleteTestUsers; known_logins segue la cancellazione dell'utente.
  await deleteTestUsers(
    ownerPool(),
    createdUsers.map((user) => user.id),
  );
  await closeJobsPool();
  await closeOwnerPool();
});

/** Una password nuova, lunga e casuale. */
const newPassword = () => `nuova-password-${randomUUID()}`;

/** Vero per una POST all'endpoint di Better Auth dato (percorso senza /api/auth). */
function isAuthPost(url: string, method: string, path: string): boolean {
  return method === 'POST' && new URL(url).pathname === `/api/auth${path}`;
}

/** L'hash della password dell'account credential dell'utente. */
async function passwordHashOf(userId: string): Promise<string | null> {
  const result = await ownerPool().query<{ password: string | null }>(
    `SELECT "password" FROM public."account" WHERE "userId" = $1 AND "providerId" = 'credential'`,
    [userId],
  );
  return result.rows[0]?.password ?? null;
}

/**
 * Da /recupera-password, già aperta: chiede il link per l'utente e lo legge dalla coda. Controlla la richiesta (l'email,
 * senza redirectTo), la risposta 200 e il messaggio della pagina (lo spam, un altro link dopo 2 minuti).
 */
async function requestLink(page: Page, user: TestUser): Promise<string> {
  const email = page.getByLabel('Email');
  await expect(email, 'il campo «Email»').toBeVisible();
  await email.fill(user.email);
  const sent = page.waitForRequest((request) => isAuthPost(request.url(), request.method(), '/request-password-reset'));
  const answered = page.waitForResponse((response) =>
    isAuthPost(response.url(), response.request().method(), '/request-password-reset'),
  );
  await page.getByRole('button', { name: 'Invia il link' }).click();

  const body = (await sent).postDataJSON() as Record<string, unknown>;
  expect(body, 'la richiesta porta l’email').toMatchObject({ email: user.email });
  expect(body, 'senza redirectTo (nota (8)(e))').not.toHaveProperty('redirectTo');
  expect((await answered).status(), '/request-password-reset').toBe(200);
  const main = page.getByRole('main');
  await expect(main, 'il messaggio dice di controllare anche lo spam').toContainText(/spam|posta indesiderata/i);
  await expect(main, 'il messaggio dice che un altro link si può chiedere dopo 2 minuti').toContainText(
    /(2|due) minuti/i,
  );

  await expect
    .poll(async () => (await queuedEmails(user.email, 'password-reset')).length, {
      message: 'una sola email password-reset accodata',
    })
    .toBe(1);
  const [queued] = await queuedEmails(user.email, 'password-reset');
  const link = String(queued!.secrets?.link);
  expect(link, 'il link, nei segreti del lavoro').toMatch(LINK);
  return link;
}

/** Apre il link e imposta la password con «Nuova password» e «Imposta la password»: la risposta di /reset-password. */
async function setNewPassword(page: Page, link: string, password: string): Promise<Response> {
  await page.goto(link);
  const field = page.getByLabel('Nuova password', { exact: true });
  await expect(field, 'il campo «Nuova password»').toBeVisible();
  await field.fill(password);
  const answered = page.waitForResponse((response) =>
    isAuthPost(response.url(), response.request().method(), '/reset-password'),
  );
  await page.getByRole('button', { name: 'Imposta la password' }).click();
  return answered;
}

test.describe('recupero della password', () => {
  test('ACC-013: da «Password dimenticata?» di /accedi alla nuova password: /recupera-password chiede il link senza redirectTo e dice di controllare anche lo spam e che un altro link si può chiedere dopo 2 minuti; il link letto dalla coda apre «Nuova password», «Imposta la password» mostra il link ad /accedi e accoda l’email password-reset-done, e il login con la nuova password riesce', async ({
    page,
  }) => {
    const user = await newUser('recupero');
    await page.goto(`${APP}/accedi`);
    const forgotten = page.getByRole('link', { name: 'Password dimenticata?' });
    await expect(forgotten, 'il link «Password dimenticata?» di /accedi').toBeVisible();
    await forgotten.click();
    await page.waitForURL(RECOVERY_URL);
    const link = await requestLink(page, user);

    const password = newPassword();
    const reset = await setNewPassword(page, link, password);
    expect(reset.status(), '/reset-password con il link dell’email').toBe(200);
    const toLogin = page.getByRole('main').locator('a[href$="/accedi"]').first();
    await expect(toLogin, 'il messaggio con il link ad /accedi').toBeVisible();
    await expect
      .poll(async () => (await queuedEmails(user.email, 'password-reset-done')).length, {
        message: 'una sola email di conferma del recupero',
      })
      .toBe(1);
    const [done] = await queuedEmails(user.email, 'password-reset-done');
    expect(done!.data, 'la conferma rimanda a un nuovo recupero').toMatchObject({ recoveryUrl: RECOVERY_URL });

    await toLogin.click();
    await page.waitForURL((url) => url.pathname === '/accedi');
    await page.getByLabel('Email').fill(user.email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Entra', exact: true }).click();
    await page.waitForURL(`${APP}/n`);
    const session = (await (await page.request.get(`${APP}/api/auth/get-session`)).json()) as {
      user?: { email?: string };
    } | null;
    expect(session?.user?.email, 'la sessione aperta con la nuova password').toBe(user.email);
  });

  test('ACC-013: un link già usato (400 INVALID_TOKEN): la pagina dice che il link non è più valido e rimanda a /recupera-password, e la password resta quella impostata al primo uso', async ({
    page,
  }) => {
    const user = await newUser('recupero-due-volte');
    const opened = await page.goto(RECOVERY_URL);
    expect(opened?.status(), 'la pagina /recupera-password').toBe(200);
    const link = await requestLink(page, user);

    const first = await setNewPassword(page, link, newPassword());
    expect(first.status(), 'primo uso del link').toBe(200);
    await expect(page.getByRole('main').locator('a[href$="/accedi"]').first()).toBeVisible();
    const hash = await passwordHashOf(user.id);

    const second = await setNewPassword(page, link, newPassword());
    expect(second.status(), 'secondo uso del link').toBe(400);
    expect(await second.json(), 'il token non vale più').toMatchObject({ code: 'INVALID_TOKEN' });
    const main = page.getByRole('main');
    await expect(main, 'la pagina dice che il link non è più valido').toContainText(/non (è )?più valido/i);
    const again = main.locator('a[href$="/recupera-password"]').first();
    await expect(again, 'il link a /recupera-password').toBeVisible();
    expect(await passwordHashOf(user.id), 'il secondo uso non cambia la password').toBe(hash);

    await again.click();
    await page.waitForURL(RECOVERY_URL);
    await expect(page.getByLabel('Email'), 'si può chiedere un altro link').toBeVisible();
  });

  test('ACC-013 ACC-002: con il link una password sotto i 10 caratteri mostra nella pagina un messaggio italiano che chiede almeno 10 caratteri (non la sola validazione del browser), la password non cambia e lo stesso link imposta poi una password valida', async ({
    page,
  }) => {
    const user = await newUser('recupero-password-corta');
    await page.goto(RECOVERY_URL);
    const link = await requestLink(page, user);
    const hash = await passwordHashOf(user.id);

    await page.goto(link);
    const field = page.getByLabel('Nuova password', { exact: true });
    await expect(field, 'il campo «Nuova password»').toBeVisible();
    await field.fill('corta-123');
    await page.getByRole('button', { name: 'Imposta la password' }).click();
    await expect(page.getByRole('main'), 'il messaggio chiede almeno 10 caratteri').toContainText(/10 caratteri/);
    expect(await passwordHashOf(user.id), 'la password non cambia').toBe(hash);

    const accepted = await setNewPassword(page, link, newPassword());
    expect(accepted.status(), 'lo stesso link con una password valida').toBe(200);
  });
});

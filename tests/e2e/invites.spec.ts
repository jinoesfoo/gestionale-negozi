import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  type Browser,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  type Response,
  test,
} from '@playwright/test';
import { createTestUser, deleteTestUsers, type TestUser } from '../fixtures/auth';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  sessionTokenFromCookieValue,
  strengthenSession,
  type TestShop,
} from '../fixtures/shops';
import { closeJobsPool, deleteQueuedEmails, queuedEmails } from './support/jobs-pool';
import { closeOwnerPool, ownerPool } from './support/owner-pool';
import { addVirtualAuthenticator } from './support/webauthn';

// Gli inviti nel browser (03 ACC-010, ACC-020, ACC-021, ACC-003, ACC-008; 08 OPS-048; ACC-T06, piano (7)(c) e (5)).
// La pagina dei membri, /n/<slug>/membri: solo con members.manage ha la sezione <h2>Invita un membro</h2> con un modulo
// («Email», la scelta «Ruolo» con Titolare, Responsabile e Contabile, il pulsante «Invia l'invito») che manda
// POST /api/auth/invites/create { slug, email, role } e, riuscito, mostra «Invito inviato a <email>.» in un elemento
// con role="status"; il responsabile vede la pagina senza la sezione, il contabile riceve il 403 «Accesso non
// consentito». L'email `invitation` va in coda con il link http://app.localhost:3000/invito/<token> solo nei segreti
// (campo `link`), letto con la connessione di app_jobs (tests/e2e/support/jobs-pool.ts). La pagina /invito/<token> su
// app: un invito non valido (usato, scaduto, inesistente) ha <h1>Invito non più valido</h1>; uno valido mostra nome
// del negozio, ruolo ed email invitata e poi, secondo la sessione del browser: con la sessione di un altro utente la
// chiude al caricamento (sign-out) e mostra «Sei entrato come <email>: per accettare l'invito la sessione è stata
// chiusa.», che resta visibile mentre la pagina prosegue come senza sessione; senza sessione e senza account «Nome»,
// «Password» e «Crea l'account e accetta»; senza sessione con un account «Hai già un account: entra per accettare»,
// con il collegamento ad /accedi?next=/invito/<token>; con la sessione della stessa email «Accetta l'invito». Per un
// invito da titolare la pagina mostra anche titolo, testo e versione delle condizioni (TERMS di src/config/terms.ts) e
// una casella per clausola, con il testo della clausola come etichetta, e l'accettazione manda
// terms: { version, clauses: [id] }. Dopo l'accettazione il browser va su /n/<slug>; un titolare nuovo, con la sessione
// password dell'invito, arriva su /attiva-accesso?next=%2Fn%2F<slug> (ACC-003) e registra la passkey senza link di
// conferma (ACC-008, sessione fromInvite).
// Come shop-access.spec.ts: negozi e utenti di ogni prova scritti dal proprietario (createTestShop, createTestUser),
// ogni ruolo in un contesto del browser a sé, la sessione del titolare che invita resa forte e recente con
// strengthenSession (la cerimonia del suo secondo fattore non è l'oggetto delle prove); la passkey del titolare nuovo
// usa l'autenticatore virtuale di tests/e2e/support/webauthn.ts. Gli inviti nascono dal modulo della pagina dei
// membri, come per l'utente. Le email invitate sono nuove a ogni esecuzione (`prova-e2e-invito-…@prove.invalid`); gli
// utenti nati dagli inviti, con l'id scelto dall'app, si cercano per email e si cancellano alla fine con gli altri,
// dopo i negozi (inviti, membership, condizioni accettate e registro del negozio seguono in cascata) e con le email
// accodate (inviti, browser nuovo di ACC-005, fattore aggiunto).
// In fase test la pagina dell'invito, il modulo, gli endpoint e src/config/terms.ts non ci sono ancora: il file si
// carica (le condizioni si importano dentro la prova che le usa), e le prove falliscono sul modulo, sulle risposte e
// sulle pagine che mancano.

const APP = 'http://app.localhost:3000';
const SESSION_COOKIE = '__Host-ba.session_token';
const DAY_MS = 24 * 60 * 60 * 1000;

/** Il link dell'email: https://app.{{DOMINIO}}/invito/<token>, con il token di 32 byte in base64url (43 caratteri). */
const INVITE_LINK = /^http:\/\/app\.localhost:3000\/invito\/([A-Za-z0-9_-]{43})$/;

/** Il titolo della pagina di un invito usato, scaduto o inesistente. */
const INVALID_TITLE = 'Invito non più valido';

const SEND_INVITE = /^Invia l['’]invito$/;
const CREATE_AND_ACCEPT = /^Crea l['’]account e accetta$/;
const ACCEPT = /^Accetta l['’]invito$/;

/**
 * L'attesa di ciò che il browser disegna dopo il caricamento di JavaScript: il 403 di forbidden.tsx, l'esito del
 * modulo di invito e ciò che la pagina dell'invito mostra dopo la chiusura della sessione (come in shop-access.spec.ts).
 */
const BOUNDARY_TIMEOUT = 15_000;

type RoleLabel = 'Titolare' | 'Responsabile' | 'Contabile';

/** La forma di TERMS di src/config/terms.ts (ACC-T06, piano (3)). */
interface Terms {
  version: string;
  title: string;
  text: string;
  clauses: readonly { id: string; text: string }[];
}

const createdUsers: TestUser[] = [];
const createdShops: TestShop[] = [];
const invitedEmails: string[] = [];
const openContexts: BrowserContext[] = [];

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(ownerPool(), `e2e-${label}`);
  createdUsers.push(user);
  return user;
}

async function newShop(label: string): Promise<TestShop> {
  const shop = await createTestShop(ownerPool(), label);
  createdShops.push(shop);
  return shop;
}

/** Un'email da invitare, nuova a ogni esecuzione, in minuscolo; l'utente che ne nasce si cancella alla fine. */
function invitedEmail(label: string): string {
  const email = `prova-e2e-invito-${label}-${randomUUID().slice(0, 8)}@prove.invalid`;
  invitedEmails.push(email);
  return email;
}

/** Una password lunga e casuale: il controllo delle password trapelate (ACC-002) la accetta. */
const newPassword = () => `password-invito-${randomUUID()}`;

test.afterEach(async () => {
  for (const context of openContexts.splice(0)) await context.close();
});

test.afterAll(async () => {
  // Gli utenti nati dagli inviti si cercano per email. Poi i negozi per primi: inviti, membership, condizioni accettate
  // e righe di audit_log del negozio seguono in cascata. Poi le email accodate e gli utenti, con sessioni e passkey.
  const invited = await ownerPool().query<{ id: string }>(
    'SELECT "id" FROM public."user" WHERE "email" = ANY($1::text[])',
    [invitedEmails],
  );
  await deleteTestShops(
    ownerPool(),
    createdShops.map((shop) => shop.id),
  );
  await deleteQueuedEmails([...createdUsers.map((user) => user.email), ...invitedEmails]);
  await deleteTestUsers(ownerPool(), [...createdUsers.map((user) => user.id), ...invited.rows.map((row) => row.id)]);
  await closeJobsPool();
  await closeOwnerPool();
});

/** Un contesto nuovo del browser, senza sessione, chiuso dopo la prova. */
async function freshPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  openContexts.push(context);
  return context.newPage();
}

/** L'indirizzo di una pagina del negozio su app: /n/<slug>, più il percorso dato. */
function shopUrl(shop: TestShop, path = ''): string {
  return `${APP}/n/${shop.subdomain}${path}`;
}

/** Login con email e password dalla pagina /accedi, con `next` facoltativo (come in shop-access.spec.ts). */
async function signInWithPassword(page: Page, user: TestUser, options: { next?: string } = {}) {
  await page.goto(`${APP}/accedi${options.next === undefined ? '' : `?next=${encodeURIComponent(options.next)}`}`);
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Entra', exact: true }).click();
}

/** Un contesto nuovo con l'utente entrato dalla password con `next`, fermo sull'indirizzo d'arrivo. */
async function signedInPage(
  browser: Browser,
  user: TestUser,
  next: string,
  landing: string | ((url: URL) => boolean),
): Promise<Page> {
  const page = await freshPage(browser);
  await signInWithPassword(page, user, { next });
  await page.waitForURL(landing);
  return page;
}

/** Il cookie di sessione del contesto, se c'è. */
async function sessionCookie(context: BrowserContext) {
  return (await context.cookies(APP)).find((cookie) => cookie.name === SESSION_COOKIE);
}

/** Rende forte e recente la sessione del contesto (password_totp, authenticatedAt adesso), scritta dal proprietario. */
async function strengthen(context: BrowserContext): Promise<void> {
  const cookie = await sessionCookie(context);
  expect(cookie, 'cookie di sessione').toBeDefined();
  await strengthenSession(ownerPool(), sessionTokenFromCookieValue(cookie!.value));
}

interface SessionRow {
  id: string;
  userId: string;
  kind: string;
  rememberMe: boolean;
  fromInvite: boolean | null;
}

/** La riga di session del cookie di sessione del contesto, se c'è. */
async function currentSession(context: BrowserContext): Promise<SessionRow | undefined> {
  const cookie = await sessionCookie(context);
  if (cookie === undefined) return undefined;
  const result = await ownerPool().query<SessionRow>(
    `SELECT "id", "userId", "kind", "rememberMe", "fromInvite" FROM public."session" WHERE "token" = $1`,
    [sessionTokenFromCookieValue(cookie.value)],
  );
  return result.rows[0];
}

/** Una navigazione del documento, con la risposta finale (dopo i reindirizzamenti del server). */
async function visit(page: Page, url: string): Promise<Response> {
  const response = await page.goto(url);
  expect(response, `risposta di ${url}`).not.toBeNull();
  return response!;
}

/** Il titolo <h1> della pagina con il testo dato. */
function title(page: Page, name: string): Locator {
  return page.getByRole('heading', { level: 1, name, exact: true });
}

/** Vero per una POST all'endpoint di Better Auth dato (percorso senza /api/auth). */
function isAuthPost(url: string, method: string, path: string): boolean {
  return method === 'POST' && new URL(url).pathname === `/api/auth${path}`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** L'avviso della pagina dell'invito dopo la chiusura della sessione di un altro utente (03 ACC-021). */
function signedOutNotice(email: string): RegExp {
  return new RegExp(`Sei entrato come ${escapeRegExp(email)}: per accettare l['’]invito la sessione è stata chiusa\\.`);
}

/** Il modulo di invito della pagina dei membri. */
function inviteForm(page: Page): Locator {
  return page.locator('form').filter({ has: page.getByRole('button', { name: SEND_INVITE }) });
}

/** L'id dell'utente con l'email data, o undefined. */
async function userIdByEmail(email: string): Promise<string | undefined> {
  const result = await ownerPool().query<{ id: string }>('SELECT "id" FROM public."user" WHERE "email" = $1', [email]);
  return result.rows[0]?.id;
}

/** Le membership del negozio, tranne quelle degli utenti dati, con l'email dell'utente. */
async function membershipsExcept(
  shopId: string,
  userIds: readonly string[],
): Promise<{ email: string; role: string; active: boolean }[]> {
  const result = await ownerPool().query<{ email: string; role: string; active: boolean }>(
    `SELECT u."email" AS email, m.role, m.active
       FROM public.memberships m JOIN public."user" u ON u."id" = m.user_id
      WHERE m.shop_id = $1::uuid AND NOT (m.user_id = ANY($2::text[]))
      ORDER BY u."email"`,
    [shopId, userIds],
  );
  return result.rows;
}

/**
 * Un negozio nuovo con il suo titolare, entrato con la password in un contesto a sé (la sessione password lo porta
 * all'attivazione, ACC-003) e poi con la sessione resa forte e recente: la pagina resta sulla pagina dei membri.
 */
async function ownerOnMembersPage(
  browser: Browser,
  label: string,
): Promise<{ owner: TestUser; shop: TestShop; page: Page }> {
  const owner = await newUser(`${label}-tit`);
  const shop = await newShop(label);
  await addShopOwner(ownerPool(), shop.id, owner.id);
  const page = await signedInPage(browser, owner, `/n/${shop.subdomain}`, (url) => url.pathname === '/attiva-accesso');
  await strengthen(page.context());
  const response = await visit(page, shopUrl(shop, '/membri'));
  expect(response.status(), 'pagina dei membri del titolare').toBe(200);
  await expect(title(page, 'Membri')).toBeVisible();
  return { owner, shop, page };
}

/** Il link dell'unica email `invitation` accodata per l'indirizzo, dai segreti del lavoro. */
async function invitationLink(email: string): Promise<string> {
  await expect
    .poll(async () => (await queuedEmails(email, 'invitation')).length, {
      message: 'una sola email invitation accodata',
    })
    .toBe(1);
  const [queued] = await queuedEmails(email, 'invitation');
  const link = String(queued!.secrets?.link);
  expect(link, 'il link, nei segreti del lavoro').toMatch(INVITE_LINK);
  return link;
}

/** Il token del link dell'invito. */
function tokenOf(link: string): string {
  return INVITE_LINK.exec(link)![1]!;
}

/**
 * Dalla pagina dei membri, già aperta con la sessione forte del titolare: invita l'email con il ruolo dato, aspetta
 * «Invito inviato a <email>.» e restituisce il link letto dalla coda.
 */
async function sendInvite(page: Page, email: string, role: RoleLabel): Promise<string> {
  const form = inviteForm(page);
  await expect(form, 'il modulo «Invita un membro»').toBeVisible({ timeout: BOUNDARY_TIMEOUT });
  await form.getByLabel('Email', { exact: true }).fill(email);
  await form.getByLabel('Ruolo', { exact: true }).selectOption({ label: role });
  await form.getByRole('button', { name: SEND_INVITE }).click();
  await expect(page.getByRole('status').filter({ hasText: `Invito inviato a ${email}.` })).toBeVisible({
    timeout: BOUNDARY_TIMEOUT,
  });
  return invitationLink(email);
}

/** Le condizioni correnti, importate qui e non in cima al file: in fase test src/config/terms.ts non c'è ancora. */
async function currentTerms(): Promise<Terms> {
  return (await import('../../src/config/terms')).TERMS;
}

test.describe('invito dalla pagina dei membri', () => {
  test('ACC-010 ACC-020: il titolare con una sessione forte recente invia l’invito dalla pagina dei membri: «Invita un membro» con «Email», «Ruolo» (Titolare, Responsabile, Contabile) e «Invia l’invito», POST /api/auth/invites/create con slug, email e ruolo, «Invito inviato a <email>.»; la coda ha l’email invitation con il link /invito/<token> solo nei segreti, e l’invito è salvato con l’hash SHA-256 del token, valido 7 giorni', async ({
    browser,
  }) => {
    const { owner, shop, page } = await ownerOnMembersPage(browser, 'inv-tit');
    await expect(page.getByRole('heading', { level: 2, name: 'Invita un membro', exact: true })).toBeVisible({
      timeout: BOUNDARY_TIMEOUT,
    });
    const form = inviteForm(page);
    await expect(form.getByLabel('Email', { exact: true })).toBeVisible();
    await expect(form.getByLabel('Ruolo', { exact: true }).locator('option')).toHaveText([
      'Titolare',
      'Responsabile',
      'Contabile',
    ]);

    const email = invitedEmail('resp');
    const sent = page.waitForRequest((request) => isAuthPost(request.url(), request.method(), '/invites/create'));
    const started = Date.now();
    const link = await sendInvite(page, email, 'Responsabile');
    expect((await sent).postDataJSON(), 'il corpo di invites/create').toEqual({
      slug: shop.subdomain,
      email,
      role: 'manager',
    });

    // L'email: il link solo nei segreti, il nome del negozio nei dati.
    const token = tokenOf(link);
    const [queued] = await queuedEmails(email, 'invitation');
    expect(JSON.stringify(queued!.data), 'il token non è nei dati in chiaro del lavoro').not.toContain(token);
    expect(JSON.stringify(queued!.data), 'il nome del negozio nei dati dell’email').toContain(shop.name);

    // L'invito: solo l'hash del token, valido 7 giorni dall'invio (ACC-020).
    const rows = await ownerPool().query<{
      email: string;
      role: string;
      token_hash: string;
      invited_by: string;
      accepted_at: Date | null;
      expires_at: Date;
    }>(
      `SELECT email, role, token_hash, invited_by, accepted_at, expires_at
         FROM public.invitations WHERE shop_id = $1::uuid`,
      [shop.id],
    );
    expect(rows.rows).toHaveLength(1);
    const [invitation] = rows.rows;
    expect(invitation).toMatchObject({
      email,
      role: 'manager',
      token_hash: createHash('sha256').update(token).digest('hex'),
      invited_by: owner.id,
      accepted_at: null,
    });
    expect(invitation!.expires_at.getTime(), 'scadenza dopo 7 giorni').toBeGreaterThanOrEqual(
      started + 7 * DAY_MS - 60_000,
    );
    expect(invitation!.expires_at.getTime(), 'scadenza dopo 7 giorni').toBeLessThanOrEqual(
      Date.now() + 7 * DAY_MS + 60_000,
    );
  });

  test('ACC-010: il responsabile vede la pagina dei membri senza «Invita un membro» né «Invia l’invito», e invites/create gli risponde 403 ACCESS_DENIED senza email; il contabile riceve 403 sulla pagina dei membri, con «Accesso non consentito» e senza il modulo di invito', async ({
    browser,
  }) => {
    const owner = await newUser('inv-r-tit');
    const manager = await newUser('inv-r');
    const accountant = await newUser('inv-c');
    const shop = await newShop('inv-rc');
    await addShopOwner(ownerPool(), shop.id, owner.id);
    await addShopMember(ownerPool(), shop.id, manager.id, 'manager');
    await addShopMember(ownerPool(), shop.id, accountant.id, 'accountant');

    // Il responsabile: l'elenco sì, il modulo no, e il server rifiuta l'invito.
    const managerPage = await signedInPage(browser, manager, `/n/${shop.subdomain}`, shopUrl(shop));
    const managerResponse = await visit(managerPage, shopUrl(shop, '/membri'));
    expect(managerResponse.status(), 'pagina dei membri del responsabile').toBe(200);
    await expect(title(managerPage, 'Membri')).toBeVisible();
    await expect(managerPage.getByRole('list', { name: 'Membri del negozio' }).getByRole('listitem')).toHaveCount(3);
    await expect(managerPage.getByRole('heading', { name: 'Invita un membro' })).toHaveCount(0);
    await expect(managerPage.getByRole('button', { name: SEND_INVITE })).toHaveCount(0);
    await expect(managerPage.getByLabel('Ruolo', { exact: true })).toHaveCount(0);

    const email = invitedEmail('negato');
    const denied = await managerPage.request.post(`${APP}/api/auth/invites/create`, {
      headers: { origin: APP },
      data: { slug: shop.subdomain, email, role: 'manager' },
    });
    expect(denied.status(), 'invites/create del responsabile').toBe(403);
    expect(await denied.json()).toMatchObject({ code: 'ACCESS_DENIED' });
    expect(await queuedEmails(email, 'invitation'), 'nessuna email d’invito').toEqual([]);

    // Il contabile: 403 sulla pagina dei membri.
    const accountantPage = await signedInPage(browser, accountant, `/n/${shop.subdomain}`, shopUrl(shop));
    const accountantResponse = await visit(accountantPage, shopUrl(shop, '/membri'));
    expect(accountantResponse.status(), 'pagina dei membri del contabile').toBe(403);
    await expect(title(accountantPage, 'Accesso non consentito')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
    await expect(accountantPage.getByRole('heading', { name: 'Invita un membro' })).toHaveCount(0);
    await expect(accountantPage.getByRole('button', { name: SEND_INVITE })).toHaveCount(0);
  });
});

test.describe('accettazione dell’invito', () => {
  test('ACC-021 ACC-003 ACC-008 OPS-048: un titolare nuovo accetta l’invito con le condizioni (titolo, testo, versione, una casella per clausola), arriva all’attivazione con la sessione password dell’invito, registra la passkey senza link di conferma e apre il negozio', async ({
    browser,
  }) => {
    const terms = await currentTerms();
    const { owner, shop, page: ownerPage } = await ownerOnMembersPage(browser, 'inv-nuovo');
    const email = invitedEmail('titolare');
    const link = await sendInvite(ownerPage, email, 'Titolare');
    const token = tokenOf(link);

    const page = await freshPage(browser);
    const authenticator = await addVirtualAuthenticator(page);
    await visit(page, link);
    const main = page.getByRole('main');
    await expect(main, 'il nome del negozio').toContainText(shop.name);
    await expect(main, 'il ruolo').toContainText('Titolare');
    await expect(main, 'l’email invitata').toContainText(email);

    // Le condizioni (OPS-048): titolo, testo, versione e una casella per clausola, con il testo come etichetta.
    await expect(main, 'il titolo delle condizioni').toContainText(terms.title);
    for (const paragraph of terms.text.split(/\n\s*\n/)) {
      const words = paragraph.replace(/\s+/g, ' ').trim();
      if (words !== '') {
        await expect(main, 'il testo delle condizioni').toContainText(words, { useInnerText: true });
      }
    }
    await expect(main, 'la versione delle condizioni').toContainText(terms.version);
    await expect(main.getByRole('checkbox')).toHaveCount(terms.clauses.length);
    for (const clause of terms.clauses) {
      await main.getByRole('checkbox', { name: clause.text.replace(/\s+/g, ' ').trim(), exact: true }).check();
    }

    const name = 'Titolare Invitato';
    const password = newPassword();
    await page.getByLabel('Nome', { exact: true }).fill(name);
    await page.getByLabel('Password', { exact: true }).fill(password);
    const sent = page.waitForRequest((request) => isAuthPost(request.url(), request.method(), '/invites/accept'));
    await page.getByRole('button', { name: CREATE_AND_ACCEPT }).click();
    const body = (await sent).postDataJSON() as {
      token?: unknown;
      name?: unknown;
      password?: unknown;
      terms?: { version?: unknown; clauses?: unknown };
    };
    expect(body, 'il corpo di invites/accept').toMatchObject({ token, name, password });
    expect(body.terms?.version, 'la versione accettata').toBe(terms.version);
    expect([...((body.terms?.clauses ?? []) as string[])].sort(), 'tutte le clausole, una per casella').toEqual(
      terms.clauses.map((clause) => clause.id).sort(),
    );

    // ACC-003: dal negozio all'attivazione, con la sessione password dell'invito (fromInvite, senza ricordami).
    await page.waitForURL(`${APP}/attiva-accesso?next=%2Fn%2F${shop.subdomain}`);
    const userId = await userIdByEmail(email);
    expect(userId, 'l’utente nato dall’invito').toBeDefined();
    const inviteSession = await currentSession(page.context());
    expect(inviteSession, 'la sessione dell’invito').toMatchObject({
      userId,
      kind: 'password',
      rememberMe: false,
      fromInvite: true,
    });
    expect((await sessionCookie(page.context()))?.expires, 'cookie di sessione del browser').toBe(-1);

    // ACC-008: la sessione dell'invito registra la prima passkey senza il link di conferma.
    await expect(page.getByRole('button', { name: 'Attiva la passkey' })).toBeVisible();
    await expect(page.getByText(/conferma dalla tua email/i)).toHaveCount(0);
    await page.getByRole('button', { name: 'Attiva la passkey' }).click();
    await page.waitForURL(shopUrl(shop));
    await expect(title(page, shop.name)).toBeVisible();
    expect(await authenticator.credentialCount()).toBe(1);
    expect(await currentSession(page.context()), 'la stessa sessione, promossa sul posto').toMatchObject({
      id: inviteSession!.id,
      kind: 'passkey',
    });
    const passkeys = await ownerPool().query('SELECT 1 FROM public."passkey" WHERE "userId" = $1', [userId]);
    expect(passkeys.rowCount, 'una passkey').toBe(1);
    expect(await queuedEmails(email, 'factor-enroll-confirm'), 'nessun link di conferma').toEqual([]);

    // La membership da titolare e l'accettazione delle condizioni (OPS-048).
    expect(await membershipsExcept(shop.id, [owner.id])).toEqual([{ email, role: 'owner', active: true }]);
    const accepted = await ownerPool().query<{ version: string; clauses: unknown }>(
      'SELECT version, clauses FROM public.terms_acceptances WHERE shop_id = $1::uuid AND user_id = $2',
      [shop.id, userId],
    );
    expect(accepted.rows, 'una accettazione delle condizioni').toHaveLength(1);
    expect(accepted.rows[0]!.version).toBe(terms.version);
    const stored = JSON.stringify(accepted.rows[0]!.clauses);
    for (const clause of terms.clauses) {
      expect(stored, `clausola ${clause.id} accettata`).toContain(JSON.stringify(clause.id));
    }
  });

  test('ACC-021: la pagina dell’invito chiude al caricamento la sessione di un altro utente, con «Sei entrato come <email>: per accettare l’invito la sessione è stata chiusa.»; quella sessione non vale più, e l’invitato, senza account, crea l’account con «Crea l’account e accetta» e arriva su /n/<slug>, con la membership solo sulla sua email', async ({
    browser,
  }) => {
    const { owner, shop, page: ownerPage } = await ownerOnMembersPage(browser, 'inv-altro');
    const email = invitedEmail('altro');
    const link = await sendInvite(ownerPage, email, 'Responsabile');

    // Nel browser c'è la sessione di un altro utente, senza negozi.
    const other = await newUser('inv-altro-u');
    const page = await signedInPage(browser, other, '/n', `${APP}/n`);
    const otherSession = await currentSession(page.context());
    expect(otherSession, 'la sessione dell’altro utente').toMatchObject({ userId: other.id });
    const otherCookie = await sessionCookie(page.context());

    await visit(page, link);
    const main = page.getByRole('main');
    await expect(main, 'l’avviso della sessione chiusa').toContainText(signedOutNotice(other.email), {
      timeout: BOUNDARY_TIMEOUT,
    });
    await expect
      .poll(
        async () =>
          (await ownerPool().query('SELECT 1 FROM public."session" WHERE "id" = $1', [otherSession!.id])).rowCount,
        { message: 'la sessione dell’altro utente è chiusa' },
      )
      .toBe(0);

    // La pagina prosegue come senza sessione, con l'avviso ancora visibile.
    await expect(page.getByRole('button', { name: CREATE_AND_ACCEPT })).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
    await expect(main, 'l’avviso resta da leggere').toContainText(signedOutNotice(other.email));
    await expect(main, 'il nome del negozio').toContainText(shop.name);
    await expect(main, 'il ruolo').toContainText('Responsabile');
    await expect(main, 'l’email invitata').toContainText(email);

    // Il vecchio cookie non vale più: /sicurezza, da un altro browser con quel cookie, rimanda al login.
    const probe = await freshPage(browser);
    const withOldCookie = await probe.request.get(`${APP}/sicurezza`, {
      headers: { cookie: `${SESSION_COOKIE}=${otherCookie!.value}` },
      maxRedirects: 0,
    });
    expect(withOldCookie.status(), '/sicurezza con il vecchio cookie').toBe(307);
    expect(new URL(withOldCookie.headers().location ?? '', APP).pathname, 'il rimando al login').toBe('/accedi');

    await page.getByLabel('Nome', { exact: true }).fill('Responsabile Invitato');
    await page.getByLabel('Password', { exact: true }).fill(newPassword());
    await page.getByRole('button', { name: CREATE_AND_ACCEPT }).click();
    await page.waitForURL(shopUrl(shop));
    await expect(title(page, shop.name)).toBeVisible();
    const session = (await (await page.request.get(`${APP}/api/auth/get-session`)).json()) as {
      user?: { email?: string };
    } | null;
    expect(session?.user?.email, 'la sessione dell’invitato').toBe(email);
    expect(await membershipsExcept(shop.id, [owner.id]), 'nessuna membership per l’altro utente').toEqual([
      { email, role: 'manager', active: true },
    ]);
  });

  test('ACC-021 ACC-020: un utente con un account apre il link senza sessione («Hai già un account: entra per accettare»), entra da /accedi e torna all’invito, accetta con «Accetta l’invito» tenendo la sua sessione e apre il negozio; il link già usato mostra «Invito non più valido», come un link inesistente', async ({
    browser,
  }) => {
    const { owner, shop, page: ownerPage } = await ownerOnMembersPage(browser, 'inv-usato');
    const member = await newUser('inv-usato-u');
    const link = await sendInvite(ownerPage, member.email, 'Contabile');
    const token = tokenOf(link);

    // Senza sessione: il collegamento al login, che torna all'invito.
    const page = await freshPage(browser);
    await visit(page, link);
    const main = page.getByRole('main');
    await expect(main).toContainText('Hai già un account: entra per accettare');
    await expect(main, 'il nome del negozio').toContainText(shop.name);
    await expect(main, 'il ruolo').toContainText('Contabile');
    await expect(main, 'l’email invitata').toContainText(member.email);
    await expect(page.getByRole('button', { name: CREATE_AND_ACCEPT })).toHaveCount(0);
    const toLogin = main.locator('a[href*="/accedi"]').first();
    const href = await toLogin.getAttribute('href');
    expect(href, 'il collegamento ad /accedi').not.toBeNull();
    const loginUrl = new URL(href!, APP);
    expect(loginUrl.pathname).toBe('/accedi');
    expect(loginUrl.searchParams.get('next'), 'il ritorno all’invito').toBe(`/invito/${token}`);

    await toLogin.click();
    await page.waitForURL((url) => url.pathname === '/accedi');
    await page.getByLabel('Email').fill(member.email);
    await page.getByLabel('Password').fill(member.password);
    await page.getByRole('button', { name: 'Entra', exact: true }).click();
    await page.waitForURL(link);

    // Con la sessione della stessa email: «Accetta l'invito», e la sessione resta quella del login.
    const before = await currentSession(page.context());
    expect(before, 'la sessione del login').toMatchObject({ userId: member.id });
    await page.getByRole('button', { name: ACCEPT }).click();
    await page.waitForURL(shopUrl(shop));
    await expect(title(page, shop.name)).toBeVisible();
    expect(await currentSession(page.context()), 'nessuna sessione nuova').toMatchObject({ id: before!.id });
    expect(await membershipsExcept(shop.id, [owner.id])).toEqual([
      { email: member.email, role: 'accountant', active: true },
    ]);

    // Il link già usato, nello stesso browser e in uno senza sessione, e un link inesistente.
    await visit(page, link);
    await expect(title(page, INVALID_TITLE)).toBeVisible();
    await expect(page.getByRole('button', { name: ACCEPT })).toHaveCount(0);
    const anonymous = await freshPage(browser);
    await visit(anonymous, link);
    await expect(title(anonymous, INVALID_TITLE)).toBeVisible();
    await expect(anonymous.getByRole('button', { name: CREATE_AND_ACCEPT })).toHaveCount(0);
    await expect(anonymous.getByLabel('Password', { exact: true })).toHaveCount(0);
    await visit(anonymous, `${APP}/invito/${randomBytes(32).toString('base64url')}`);
    await expect(title(anonymous, INVALID_TITLE)).toBeVisible();
  });
});

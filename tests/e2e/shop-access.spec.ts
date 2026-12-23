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
  membershipOf,
  sessionTokenFromCookieValue,
  shopAudit,
  strengthenSession,
  type TestShop,
} from '../fixtures/shops';
import { closeFixtureShops, fixtureShopId } from './support/fixture-shops';
import { closeJobsPool, deleteQueuedEmails } from './support/jobs-pool';
import { closeOwnerPool, ownerPool } from './support/owner-pool';

// Il gestionale nel browser (area 03: §Selettore, ACC-003, ACC-010, ACC-011; area 02: §Instradamento, NEG-007;
// ACC-T05, note (2)(g), (6), (7), (8) e (10)(c) del piano). Il server è `next dev` di Playwright, sugli host
// *.localhost; dei negozi del progetto `fixture-shops` si usa solo negozio-b, per NEG-007, mai chiuso né contato. Ogni
// prova crea i propri negozi con createTestShop (sottodominio casuale `acc-t05-…`) e i propri utenti, scritti dal
// proprietario (tests/fixtures/shops.ts e tests/fixtures/auth.ts), e li cancella alla fine; ogni ruolo entra con la
// password da /accedi in un contesto del browser a sé (browser.newContext()). La sessione del titolare diventa forte e
// recente con strengthenSession (password_totp, authenticatedAt adesso): la cerimonia del secondo fattore non è
// l'oggetto di queste prove (la provano auth-factors.spec.ts e security-page.spec.ts). Ogni login da un browser nuovo
// accoda l'email di ACC-005, cancellata alla fine con le altre.
// Le risposte (nota (1) del piano): redirect() di pagine e selettore risponde 307; forbidden() e notFound() rispondono
// 403 e 404 con il carico RSC, e forbidden.tsx e not-found.tsx li disegna il browser dopo il caricamento di
// JavaScript, quindi i loro titoli si aspettano con un tempo più lungo.
// La struttura su cui contano i passi (contratto della fase test): la pagina iniziale del negozio ha il nome del negozio
// come <h1>, il ruolo (Titolare, Responsabile, Contabile) e, solo con members.view, il collegamento «Membri»; la pagina
// dei membri ha <h1>Membri</h1> e <ul aria-label="Membri del negozio">, con un <li> per membro (nome, email, ruolo e
// «attivo» o «disattivato») e, solo per chi gestisce e solo sui membri attivi, la scelta «Nuovo ruolo» (Titolare,
// Responsabile, Contabile) con «Cambia ruolo» e il pulsante «Disattiva», senza richieste di conferma; il messaggio di
// un esito d'errore sta nello stesso <li>, in un elemento con role="status". Il ruolo di un membro si legge nel testo
// del <li> fuori dai moduli, perché anche le opzioni della scelta si chiamano Titolare, Responsabile e Contabile; le
// etichette degli utenti e dei negozi di prova non contengono questi nomi. Il not-found della radice
// (src/app/not-found.tsx), che risponde ai percorsi inesistenti e alle azioni inviate senza JavaScript, ha
// <h1>Pagina non trovata</h1> e nessun collegamento.
// In fase test le pagine non ci sono ancora (src/app/x-app/n/page.tsx e le pagine di src/app/x-gestione/[slug]/): il
// file si carica, e le prove falliscono sulle risposte, sugli indirizzi d'arrivo e sui titoli che mancano.

const APP = 'http://app.localhost:3000';
const SESSION_COOKIE = '__Host-ba.session_token';

/** Il contatto della pagina «Nessun negozio» (platform.supportEmail). */
const SUPPORT_EMAIL = 'assistenza@foondaco.com';

/** L'inizio del messaggio di LAST_OWNER (03 ACC-011). */
const LAST_OWNER_MESSAGE = 'Il negozio deve avere almeno un titolare attivo';

/**
 * L'attesa di ciò che il browser disegna dopo il caricamento di JavaScript: i titoli di forbidden.tsx e not-found.tsx
 * e gli esiti delle azioni server sulla pagina dei membri (next dev compila e idrata la pagina alla prima visita).
 */
const BOUNDARY_TIMEOUT = 15_000;

const createdUsers: TestUser[] = [];
const createdShops: TestShop[] = [];
const openContexts: BrowserContext[] = [];

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(ownerPool(), `e2e-${label}`);
  createdUsers.push(user);
  return user;
}

async function newShop(label: string, options: { name?: string; status?: 'trial' | 'closed' } = {}): Promise<TestShop> {
  const shop = await createTestShop(ownerPool(), label, options);
  createdShops.push(shop);
  return shop;
}

/**
 * OPS-T11 (08 OPS-048): un titolare di sfondo, un altro utente senza sessione, che ha accettato le condizioni correnti
 * (addShopOwner). Senza, un negozio non closed con il solo responsabile o contabile porta a /n/<slug>/condizioni
 * (tests/e2e/terms.spec.ts).
 */
async function acceptingOwner(shop: TestShop): Promise<void> {
  await addShopOwner(ownerPool(), shop.id, (await newUser('sfondo')).id);
}

test.afterEach(async () => {
  for (const context of openContexts.splice(0)) await context.close();
});

test.afterAll(async () => {
  // I negozi per primi: membership e righe di audit_log del negozio seguono in cascata. Poi le email accodate (browser
  // nuovo, ACC-005) e gli utenti, con le loro sessioni. Nessuna password sbagliata: login_failures non ha righe di
  // questi utenti, e il browser entra dall'IP esente dal limitatore (ACC-004).
  await deleteTestShops(
    ownerPool(),
    createdShops.map((shop) => shop.id),
  );
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await deleteTestUsers(
    ownerPool(),
    createdUsers.map((user) => user.id),
  );
  await closeJobsPool();
  await closeOwnerPool();
  await closeFixtureShops();
});

/** L'indirizzo di una pagina del negozio su app: /n/<slug>, più il percorso dato. */
function shopUrl(shop: TestShop, path = ''): string {
  return `${APP}/n/${shop.subdomain}${path}`;
}

/** Login con email e password dalla pagina /accedi, con `next` facoltativo (come in auth-factors.spec.ts). */
async function signInWithPassword(page: Page, user: TestUser, options: { rememberMe?: boolean; next?: string } = {}) {
  await page.goto(`${APP}/accedi${options.next === undefined ? '' : `?next=${encodeURIComponent(options.next)}`}`);
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByLabel('Ricordami').setChecked(options.rememberMe ?? true);
  await page.getByRole('button', { name: 'Entra', exact: true }).click();
}

/**
 * Un contesto nuovo del browser per un ruolo, con l'utente entrato con la password da /accedi e `next`: aspetta
 * l'indirizzo d'arrivo (il login porta dritto su `next`). Il contesto si chiude dopo la prova.
 */
async function signedInPage(
  browser: Browser,
  user: TestUser,
  next: string,
  landing: string | ((url: URL) => boolean),
): Promise<Page> {
  const context = await browser.newContext();
  openContexts.push(context);
  const page = await context.newPage();
  await signInWithPassword(page, user, { next });
  await page.waitForURL(landing);
  return page;
}

/** Rende forte e recente la sessione del contesto (password_totp, authenticatedAt adesso), scritta dal proprietario. */
async function strengthen(context: BrowserContext): Promise<void> {
  const cookie = (await context.cookies(APP)).find((entry) => entry.name === SESSION_COOKIE);
  expect(cookie, 'cookie di sessione').toBeDefined();
  await strengthenSession(ownerPool(), sessionTokenFromCookieValue(cookie!.value));
}

/** Una navigazione del documento, con la risposta finale (dopo i reindirizzamenti del server). */
async function visit(page: Page, url: string): Promise<Response> {
  const response = await page.goto(url);
  expect(response, `risposta di ${url}`).not.toBeNull();
  return response!;
}

/** Indirizzo e stato della risposta del server che ha reindirizzato alla risposta data. */
async function redirectBefore(response: Response): Promise<{ url: string; status: number | undefined }> {
  const previous = response.request().redirectedFrom();
  expect(previous, `reindirizzamento prima di ${response.url()}`).not.toBeNull();
  return { url: previous!.url(), status: (await previous!.response())?.status() };
}

/** Il titolo <h1> della pagina con il testo dato. */
function title(page: Page, name: string): Locator {
  return page.getByRole('heading', { level: 1, name, exact: true });
}

/**
 * Il testo della voce di un membro fuori dai moduli (nome, email, ruolo e stato), con gli spazi normalizzati: senza
 * moduli, scelte, pulsanti e messaggi, così le opzioni Titolare, Responsabile e Contabile non contano.
 */
async function memberSummary(item: Locator): Promise<string> {
  return item.evaluate((element) => {
    const copy = element.cloneNode(true) as Element;
    for (const part of copy.querySelectorAll('form, select, button, output, [role="status"]')) part.remove();
    return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
  });
}

test.describe('selettore dei negozi', () => {
  test('03§Selettore: un utente senza negozi vede su /n «Nessun negozio» e il collegamento mailto all’assistenza, assistenza@foondaco.com', async ({
    browser,
  }) => {
    const user = await newUser('nessuno');
    const page = await signedInPage(browser, user, '/n', `${APP}/n`);
    await expect(title(page, 'Nessun negozio')).toBeVisible();
    const contact = page.getByRole('link', { name: SUPPORT_EMAIL, exact: true });
    await expect(contact).toBeVisible();
    await expect(contact).toHaveAttribute('href', /^mailto:assistenza@foondaco\.com(\?|$)/);
    expect(page.url(), 'il selettore resta su /n').toBe(`${APP}/n`);
  });

  test('03§Selettore: con un solo negozio /n reindirizza (307) alla pagina iniziale del negozio, /n/<slug>', async ({
    browser,
  }) => {
    const user = await newUser('uno');
    const shop = await newShop('e2e-uno');
    await acceptingOwner(shop);
    await addShopMember(ownerPool(), shop.id, user.id, 'manager');
    // Il login porta su /n, e il selettore all'unico negozio.
    const page = await signedInPage(browser, user, '/n', shopUrl(shop));
    await expect(title(page, shop.name)).toBeVisible();

    const response = await visit(page, `${APP}/n`);
    expect(response.url(), 'indirizzo finale').toBe(shopUrl(shop));
    expect(response.status(), 'pagina iniziale del negozio').toBe(200);
    expect(await redirectBefore(response), 'reindirizzamento del selettore').toEqual({ url: `${APP}/n`, status: 307 });
  });

  test('03§Selettore: con due negozi /n mostra «I tuoi negozi», per ciascuno il nome come collegamento a /n/<slug>, lo slug e il ruolo (Responsabile, Contabile), in ordine di nome; il collegamento porta al negozio', async ({
    browser,
  }) => {
    const user = await newUser('due');
    // Creati e collegati in ordine inverso: l'ordine della pagina è quello dei nomi.
    const beta = await newShop('e2e-beta', { name: 'Bottega Beta' });
    const alfa = await newShop('e2e-alfa', { name: 'Bottega Alfa' });
    await acceptingOwner(alfa);
    await addShopMember(ownerPool(), beta.id, user.id, 'accountant');
    await addShopMember(ownerPool(), alfa.id, user.id, 'manager');
    const page = await signedInPage(browser, user, '/n', `${APP}/n`);
    await expect(title(page, 'I tuoi negozi')).toBeVisible();

    const shopList = page.getByRole('list').filter({ has: page.getByRole('link', { name: alfa.name, exact: true }) });
    const items = shopList.getByRole('listitem');
    await expect(items).toHaveCount(2);
    const expected = [
      { shop: alfa, role: 'Responsabile' },
      { shop: beta, role: 'Contabile' },
    ];
    for (const [index, { shop, role }] of expected.entries()) {
      const item = items.nth(index);
      await expect(
        item.getByRole('link', { name: shop.name, exact: true }),
        `collegamento a ${shop.name}`,
      ).toHaveAttribute('href', `/n/${shop.subdomain}`);
      await expect(item, `slug di ${shop.name}`).toContainText(shop.subdomain);
      await expect(item, `ruolo in ${shop.name}`).toContainText(role);
    }

    await page.getByRole('link', { name: alfa.name, exact: true }).click();
    await page.waitForURL(shopUrl(alfa));
    await expect(title(page, alfa.name)).toBeVisible();
  });
});

test.describe('accesso forte dei titolari', () => {
  test('ACC-003: un titolare entrato con la sola password che apre /n/<slug> arriva su /attiva-accesso?next=%2Fn%2F<slug>, dal login e da una navigazione diretta (307)', async ({
    browser,
  }) => {
    const owner = await newUser('tit-password');
    const shop = await newShop('e2e-acc003');
    await addShopOwner(ownerPool(), shop.id, owner.id);
    const activation = `${APP}/attiva-accesso?next=${encodeURIComponent(`/n/${shop.subdomain}`)}`;
    expect(activation).toBe(`${APP}/attiva-accesso?next=%2Fn%2F${shop.subdomain}`);

    const page = await signedInPage(
      browser,
      owner,
      `/n/${shop.subdomain}`,
      (url) => url.pathname === '/attiva-accesso',
    );
    expect(page.url(), 'dopo il login').toBe(activation);

    const response = await visit(page, shopUrl(shop));
    expect(response.url(), 'navigazione diretta').toBe(activation);
    expect(await redirectBefore(response), 'reindirizzamento della pagina iniziale').toEqual({
      url: shopUrl(shop),
      status: 307,
    });
  });
});

test.describe('pagina dei membri', () => {
  test('ACC-010: il contabile riceve 403 sulla pagina dei membri, con «Accesso non consentito» e la riga access_denied di members.view, e la pagina iniziale del negozio non gli mostra «Membri»', async ({
    browser,
  }) => {
    const accountant = await newUser('m-c');
    const shop = await newShop('e2e-m-c');
    await acceptingOwner(shop);
    await addShopMember(ownerPool(), shop.id, accountant.id, 'accountant');
    const page = await signedInPage(browser, accountant, `/n/${shop.subdomain}`, shopUrl(shop));

    // La pagina iniziale: nome del negozio e ruolo, senza il collegamento «Membri».
    await expect(title(page, shop.name)).toBeVisible();
    await expect(page.locator('body')).toContainText('Contabile', { useInnerText: true });
    await expect(page.getByRole('link', { name: 'Membri', exact: true })).toHaveCount(0);

    const response = await visit(page, shopUrl(shop, '/membri'));
    expect(response.status(), 'pagina dei membri').toBe(403);
    await expect(title(page, 'Accesso non consentito')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
    await expect(page.getByRole('list', { name: 'Membri del negozio' })).toHaveCount(0);
    // La riga si cerca per object_id, senza contarla (nota (8)(e) del piano); la navigazione la manda il browser.
    expect(await shopAudit(ownerPool(), shop.id, ['access_denied'])).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actor_type: 'user',
          actor_user_id: accountant.id,
          object_type: 'permission',
          object_id: 'members.view',
          after: expect.objectContaining({ role: 'accountant', secFetchMode: 'navigate' }),
        }),
      ]),
    );
  });

  test('ACC-010: il responsabile vede l’elenco «Membri del negozio» con tutti i membri, senza «Nuovo ruolo», «Cambia ruolo» né «Disattiva», e la pagina iniziale gli mostra «Membri»', async ({
    browser,
  }) => {
    const manager = await newUser('m-r');
    const owner = await newUser('m-r-t');
    const accountant = await newUser('m-r-c');
    const shop = await newShop('e2e-m-r');
    await addShopOwner(ownerPool(), shop.id, owner.id);
    await addShopMember(ownerPool(), shop.id, manager.id, 'manager');
    await addShopMember(ownerPool(), shop.id, accountant.id, 'accountant');
    const page = await signedInPage(browser, manager, `/n/${shop.subdomain}`, shopUrl(shop));

    await expect(title(page, shop.name)).toBeVisible();
    await expect(page.locator('body')).toContainText('Responsabile', { useInnerText: true });
    await expect(page.getByRole('link', { name: 'Membri', exact: true })).toHaveAttribute(
      'href',
      `/n/${shop.subdomain}/membri`,
    );

    const response = await visit(page, shopUrl(shop, '/membri'));
    expect(response.status(), 'pagina dei membri').toBe(200);
    await expect(title(page, 'Membri')).toBeVisible();
    const list = page.getByRole('list', { name: 'Membri del negozio' });
    await expect(list.getByRole('listitem')).toHaveCount(3);
    for (const user of [owner, manager, accountant]) {
      await expect(list.getByRole('listitem').filter({ hasText: user.email }), user.email).toHaveCount(1);
    }
    await expect(page.getByLabel('Nuovo ruolo')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cambia ruolo' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Disattiva' })).toHaveCount(0);
  });

  test('ACC-010 ACC-011: il titolare con una sessione forte recente vede i comandi sui membri attivi, cambia il ruolo del responsabile in Contabile e lo vede aggiornato, disattiva un membro e lo vede «disattivato»; unico titolare, disattivando sé stesso vede «Il negozio deve avere almeno un titolare attivo» e resta titolare', async ({
    browser,
  }) => {
    const owner = await newUser('m-t');
    const promoted = await newUser('m-t-r');
    const removed = await newUser('m-t-c');
    const shop = await newShop('e2e-m-t');
    const ownerMembership = await addShopOwner(ownerPool(), shop.id, owner.id);
    const promotedMembership = await addShopMember(ownerPool(), shop.id, promoted.id, 'manager');
    const removedMembership = await addShopMember(ownerPool(), shop.id, removed.id, 'accountant');
    // Con la sessione password il titolare arriva all'attivazione (ACC-003); poi la sessione diventa forte e recente.
    const page = await signedInPage(
      browser,
      owner,
      `/n/${shop.subdomain}`,
      (url) => url.pathname === '/attiva-accesso',
    );
    await strengthen(page.context());

    const response = await visit(page, shopUrl(shop, '/membri'));
    expect(response.status(), 'pagina dei membri').toBe(200);
    const list = page.getByRole('list', { name: 'Membri del negozio' });
    const itemOf = (user: TestUser) => list.getByRole('listitem').filter({ hasText: user.email });
    for (const user of [owner, promoted, removed]) {
      await expect(itemOf(user).getByLabel('Nuovo ruolo'), `scelta del ruolo di ${user.email}`).toBeVisible();
      await expect(itemOf(user).getByRole('button', { name: 'Cambia ruolo' }), user.email).toBeVisible();
      await expect(itemOf(user).getByRole('button', { name: 'Disattiva' }), user.email).toBeVisible();
    }
    await expect(itemOf(promoted).getByLabel('Nuovo ruolo').locator('option')).toHaveText([
      'Titolare',
      'Responsabile',
      'Contabile',
    ]);
    expect(await memberSummary(itemOf(promoted))).toContain('Responsabile');

    // Cambio di ruolo: da Responsabile a Contabile.
    await itemOf(promoted).getByLabel('Nuovo ruolo').selectOption({ label: 'Contabile' });
    await itemOf(promoted).getByRole('button', { name: 'Cambia ruolo' }).click();
    await expect
      .poll(() => memberSummary(itemOf(promoted)), { message: 'ruolo aggiornato', timeout: BOUNDARY_TIMEOUT })
      .toContain('Contabile');
    expect(await memberSummary(itemOf(promoted))).not.toContain('Responsabile');
    expect(await membershipOf(ownerPool(), promotedMembership)).toEqual({ role: 'accountant', active: true });

    // Disattivazione: il membro resta nell'elenco, «disattivato» e senza comandi.
    await itemOf(removed).getByRole('button', { name: 'Disattiva' }).click();
    await expect
      .poll(() => memberSummary(itemOf(removed)), { message: 'membro disattivato', timeout: BOUNDARY_TIMEOUT })
      .toContain('disattivato');
    await expect(itemOf(removed).getByRole('button')).toHaveCount(0);
    await expect(itemOf(removed).getByLabel('Nuovo ruolo')).toHaveCount(0);
    expect(await membershipOf(ownerPool(), removedMembership)).toEqual({ role: 'accountant', active: false });

    // ACC-011: l'unico titolare attivo non si disattiva.
    await itemOf(owner).getByRole('button', { name: 'Disattiva' }).click();
    await expect(itemOf(owner).getByRole('status').filter({ hasText: LAST_OWNER_MESSAGE })).toBeVisible({
      timeout: BOUNDARY_TIMEOUT,
    });
    expect(await membershipOf(ownerPool(), ownerMembership)).toEqual({ role: 'owner', active: true });
    expect(page.url(), 'la pagina resta quella dei membri').toBe(shopUrl(shop, '/membri'));
    expect(await memberSummary(itemOf(owner))).toContain('Titolare');

    const changes = await shopAudit(ownerPool(), shop.id, ['member_role_changed', 'member_deactivated']);
    expect(changes.map((row) => ({ action: row.action, object_id: row.object_id }))).toEqual([
      { action: 'member_role_changed', object_id: promotedMembership },
      { action: 'member_deactivated', object_id: removedMembership },
    ]);
  });
});

test.describe('negozi chiusi', () => {
  test('02§Instradamento: /n/<slug> di un negozio chiuso porta a /n/<slug>/chiuso, con «Negozio chiuso», e /n/<slug>/chiuso di un negozio aperto porta a /n/<slug>', async ({
    browser,
  }) => {
    const manager = await newUser('chiuso');
    const closed = await newShop('e2e-chiuso', { status: 'closed' });
    const openShop = await newShop('e2e-aperto');
    await acceptingOwner(openShop);
    await addShopMember(ownerPool(), closed.id, manager.id, 'manager');
    await addShopMember(ownerPool(), openShop.id, manager.id, 'manager');
    const page = await signedInPage(browser, manager, `/n/${openShop.subdomain}`, shopUrl(openShop));

    const toClosed = await visit(page, shopUrl(closed));
    expect(toClosed.url(), 'negozio chiuso').toBe(shopUrl(closed, '/chiuso'));
    expect(toClosed.status()).toBe(200);
    await expect(title(page, 'Negozio chiuso')).toBeVisible();

    const toOpen = await visit(page, shopUrl(openShop, '/chiuso'));
    expect(toOpen.url(), 'negozio aperto').toBe(shopUrl(openShop));
    expect(toOpen.status()).toBe(200);
    await expect(title(page, openShop.name)).toBeVisible();
  });

  test('BIL-013: sul negozio chiuso il titolare, con la sessione forte, e il contabile che aprono /n/<slug>, /n/<slug>/abbonamento, /n/<slug>/impostazioni e /n/<slug>/membri arrivano sempre su /n/<slug>/chiuso (307), con «Negozio chiuso», il collegamento mailto all’assistenza promesso dall’avviso della cancellazione, il collegamento «Esporta i dati» verso /n/<slug>/esporta e nessuna riga access_denied', async ({
    browser,
  }) => {
    // Due login e otto navigazioni possono superare i 60 s di playwright.config.ts con un next dev appena avviato.
    test.slow();
    // Prova di regressione di BIL-013 (05 riga 40: in BIL-T09 si prova solo che sul negozio closed le pagine diverse
    // dall'esportazione sono rifiutate; il percorso con l'esportazione è in exports.spec.ts, di OPS-T08). Il
    // comportamento c'è da ACC-T05: decideShopAccess controlla lo stato closed dopo ACC-003 e prima della matrice di
    // ACC-010, e solo la pagina di chiusura passa allowClosed. Da OPS-T08 la pagina di chiusura ha anche il collegamento
    // «Esporta i dati» per chi ha data.export, titolare e contabile (nota del piano di OPS-T08, decisione 10): in fase
    // test di OPS-T08 la prova fallisce su quel collegamento. Il contabile non ha members.view, settings.view né
    // billing.view: su un negozio aperto riceverebbe 403 con la riga access_denied, qui il rifiuto è quello del
    // negozio chiuso.
    const owner = await newUser('bil013-t');
    const accountant = await newUser('bil013-c');
    const shop = await newShop('e2e-bil013', { status: 'closed' });
    await addShopOwner(ownerPool(), shop.id, owner.id);
    await addShopMember(ownerPool(), shop.id, accountant.id, 'accountant');
    const closedPage = shopUrl(shop, '/chiuso');

    // Il titolare con la sola password arriva all'attivazione (ACC-003 viene prima dello stato closed); poi la sessione
    // diventa forte e recente, e resta solo il rifiuto del negozio chiuso.
    const ownerPage = await signedInPage(
      browser,
      owner,
      `/n/${shop.subdomain}`,
      (url) => url.pathname === '/attiva-accesso',
    );
    await strengthen(ownerPage.context());
    // Il contabile: il login porta su /n/<slug>, che rimanda alla pagina di chiusura.
    const accountantPage = await signedInPage(browser, accountant, `/n/${shop.subdomain}`, closedPage);

    for (const [role, page] of [
      ['titolare', ownerPage],
      ['contabile', accountantPage],
    ] as const) {
      for (const path of ['', '/abbonamento', '/impostazioni', '/membri']) {
        const where = `${role} su /n/<slug>${path}`;
        const response = await visit(page, shopUrl(shop, path));
        expect(response.url(), where).toBe(closedPage);
        expect(response.status(), where).toBe(200);
        expect(await redirectBefore(response), where).toEqual({ url: shopUrl(shop, path), status: 307 });
        await expect(title(page, 'Negozio chiuso'), where).toBeVisible();
        // L'avviso della cancellazione ai titolari (shop-purge-notice) promette che nella pagina del negozio c'è il
        // contatto dell'assistenza (05, nota della fase codice di BIL-T09 sulle email): il collegamento mailto.
        const contact = page.getByRole('link', { name: SUPPORT_EMAIL, exact: true });
        await expect(contact, where).toBeVisible();
        await expect(contact, where).toHaveAttribute('href', /^mailto:assistenza@foondaco\.com(\?|$)/);
        // OPS-T08: l'unica parte del negozio chiuso ancora aperta a titolare e contabile, l'esportazione (BIL-013).
        await expect(page.getByRole('link', { name: 'Esporta i dati', exact: true }), where).toHaveAttribute(
          'href',
          `/n/${shop.subdomain}/esporta`,
        );
      }
    }
    expect(await shopAudit(ownerPool(), shop.id, ['access_denied'])).toEqual([]);
  });
});

test.describe('separazione dei negozi', () => {
  test('NEG-007: un responsabile riceve 200 sulla pagina iniziale del proprio negozio e 404 su /n/negozio-b, di cui non è membro: riscrittura in /x-gestione/negozio-b, «Pagina non trovata» dopo il disegno nel browser e nessun «Negozio B» nella risposta né nella pagina', async ({
    browser,
  }) => {
    // negozio-b esiste (progetto fixture-shops): il 404 non viene da un negozio che manca.
    await fixtureShopId('negozio-b');
    const manager = await newUser('neg007');
    const shop = await newShop('e2e-neg007');
    await acceptingOwner(shop);
    await addShopMember(ownerPool(), shop.id, manager.id, 'manager');
    const page = await signedInPage(browser, manager, `/n/${shop.subdomain}`, shopUrl(shop));

    const own = await visit(page, shopUrl(shop));
    expect(own.status(), 'il proprio negozio').toBe(200);
    await expect(title(page, shop.name)).toBeVisible();

    const foreign = await visit(page, `${APP}/n/negozio-b`);
    expect(foreign.status(), 'negozio-b').toBe(404);
    expect(await foreign.headerValue('x-middleware-rewrite'), 'riscrittura del proxy').toBe('/x-gestione/negozio-b');
    expect(await foreign.text(), 'risposta di negozio-b, carico RSC compreso').not.toContain('Negozio B');
    await expect(title(page, 'Pagina non trovata')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
    expect(await page.content(), 'pagina disegnata').not.toContain('Negozio B');
  });
});

test.describe('not-found della radice', () => {
  test('ACC-010: un percorso inesistente su app risponde 404 con il not-found della radice: «Pagina non trovata», in italiano, senza collegamenti', async ({
    page,
  }) => {
    const response = await visit(page, `${APP}/percorso-inesistente`);
    expect(response.status(), 'percorso inesistente').toBe(404);
    await expect(title(page, 'Pagina non trovata')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
    await expect(page.getByRole('link'), 'nessun collegamento').toHaveCount(0);
  });
});

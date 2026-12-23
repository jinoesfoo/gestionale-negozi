import { createHash, randomBytes } from 'node:crypto';
import {
  type Browser,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  type Response,
  test,
} from '@playwright/test';
import { TERMS } from '../../src/config/terms';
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
import { closeJobsPool, deleteQueuedEmails } from './support/jobs-pool';
import { closeOwnerPool, ownerPool } from './support/owner-pool';

// Le condizioni del servizio nel browser (08 OPS-047 e OPS-048; 02 §Instradamento, punto 7; OPS-T11, note del piano,
// «Prove», end-to-end). Il server è `next dev` di Playwright: app su http://app.localhost:3000 e il sito del prodotto su
// http://localhost:3000 (PUBLIC_BASE_DOMAIN=localhost), riscritto dal proxy in /x-product. Negozi e utenti propri, scritti
// dal proprietario e cancellati alla fine; i titolari che devono ancora accettare le condizioni si creano con
// addShopMember(…, 'owner'), senza la riga di terms_acceptances che addShopOwner scrive.
// La struttura su cui contano i passi (contratto della fase test): /n/<slug>/condizioni ha <h1> con TERMS.title, i
// collegamenti alle tre pagine pubbliche (http://localhost:3000/condizioni, /privacy, /sub-responsabili) e, per il
// titolare, una casella per clausola con il testo come etichetta e il pulsante «Accetta le condizioni»; per responsabile
// e contabile il testo «Chiedi al titolare di accettare le nuove condizioni», senza caselle. Le pagine pubbliche hanno
// <h1> con TERMS.title, PRIVACY.title e «Sub-responsabili del trattamento». La pagina dell'invito da titolare mostra i
// titoli delle sezioni di TERMS e i tre collegamenti. In fase test le pagine non ci sono: le prove falliscono sugli
// indirizzi d'arrivo e sui titoli che mancano (src/config/privacy.ts si importa dentro la prova delle pagine pubbliche,
// così finché manca fallisce solo quella e gli altri e2e girano).

const APP = 'http://app.localhost:3000';
const PRODUCT = 'http://localhost:3000';
const SESSION_COOKIE = '__Host-ba.session_token';
const PUBLIC_LINKS = [`${PRODUCT}/condizioni`, `${PRODUCT}/privacy`, `${PRODUCT}/sub-responsabili`];
const ACCEPT = 'Accetta le condizioni';
const ASK_OWNER = 'Chiedi al titolare di accettare le nuove condizioni';

const createdUsers: TestUser[] = [];
const createdShops: TestShop[] = [];
const openContexts: BrowserContext[] = [];

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(ownerPool(), `e2e-${label}`);
  createdUsers.push(user);
  return user;
}

async function newShop(label: string, options: { status?: 'trial' | 'closed' } = {}): Promise<TestShop> {
  const shop = await createTestShop(ownerPool(), label, options);
  createdShops.push(shop);
  return shop;
}

test.afterEach(async () => {
  for (const context of openContexts.splice(0)) await context.close();
});

test.afterAll(async () => {
  // I negozi per primi: membership, inviti, accettazioni e righe di audit_log seguono in cascata. Poi le email accodate
  // (browser nuovo, ACC-005) e gli utenti, con le loro sessioni.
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
});

function shopUrl(shop: TestShop, path = ''): string {
  return `${APP}/n/${shop.subdomain}${path}`;
}

/** Login con email e password da /accedi con `next`, in un contesto nuovo; aspetta l'indirizzo d'arrivo. */
async function signedInPage(
  browser: Browser,
  user: TestUser,
  next: string,
  landing: string | ((url: URL) => boolean),
): Promise<Page> {
  const context = await browser.newContext();
  openContexts.push(context);
  const page = await context.newPage();
  await page.goto(`${APP}/accedi?next=${encodeURIComponent(next)}`);
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Entra', exact: true }).click();
  await page.waitForURL(landing);
  return page;
}

/** Un titolare entrato con la password (ACC-003 lo porta all'attivazione), con la sessione resa forte e recente. */
async function strongOwnerPage(browser: Browser, owner: TestUser, shop: TestShop): Promise<Page> {
  const page = await signedInPage(browser, owner, `/n/${shop.subdomain}`, (url) => url.pathname === '/attiva-accesso');
  const cookie = (await page.context().cookies(APP)).find((entry) => entry.name === SESSION_COOKIE);
  expect(cookie, 'cookie di sessione').toBeDefined();
  await strengthenSession(ownerPool(), sessionTokenFromCookieValue(cookie!.value));
  return page;
}

async function visit(page: Page, url: string): Promise<Response> {
  const response = await page.goto(url);
  expect(response, `risposta di ${url}`).not.toBeNull();
  return response!;
}

async function redirectBefore(response: Response): Promise<{ url: string; status: number | undefined }> {
  const previous = response.request().redirectedFrom();
  expect(previous, `reindirizzamento prima di ${response.url()}`).not.toBeNull();
  return { url: previous!.url(), status: (await previous!.response())?.status() };
}

function title(page: Page, name: string): Locator {
  return page.getByRole('heading', { level: 1, name, exact: true });
}

const words = (text: string) => text.replace(/\s+/g, ' ').trim();

/** I tre collegamenti alle pagine pubbliche nella pagina. */
async function expectPublicLinks(page: Page): Promise<void> {
  for (const href of PUBLIC_LINKS) {
    await expect(page.locator(`a[href="${href}"]`).first(), href).toBeVisible();
  }
}

async function acceptanceCount(shop: TestShop, version: string): Promise<number> {
  const result = await ownerPool().query<{ n: number }>(
    'SELECT count(*)::int AS n FROM public.terms_acceptances WHERE shop_id = $1::uuid AND version = $2',
    [shop.id, version],
  );
  return result.rows[0]?.n ?? 0;
}

test.describe('condizioni da accettare nel gestionale', () => {
  test('OPS-048: il titolare di un negozio senza condizioni accettate è portato (307) su /n/<slug>/condizioni, accetta ogni clausola, torna su /n/<slug> e il gestionale risponde', async ({
    browser,
  }) => {
    const owner = await newUser('t11-tit');
    const shop = await newShop('t11-tit');
    await addShopMember(ownerPool(), shop.id, owner.id, 'owner');
    const page = await strongOwnerPage(browser, owner, shop);

    const response = await visit(page, shopUrl(shop));
    expect(response.url(), 'indirizzo finale').toBe(shopUrl(shop, '/condizioni'));
    expect(response.status()).toBe(200);
    expect(await redirectBefore(response), 'reindirizzamento').toEqual({ url: shopUrl(shop), status: 307 });
    await expect(title(page, TERMS.title)).toBeVisible();
    await expect(page.getByText(TERMS.version).first()).toBeVisible();
    await expectPublicLinks(page);

    await expect(page.getByRole('checkbox')).toHaveCount(TERMS.clauses.length);
    for (const clause of TERMS.clauses) {
      await page.getByRole('checkbox', { name: words(clause.text), exact: true }).check();
    }
    await page.getByRole('button', { name: ACCEPT, exact: true }).click();
    await page.waitForURL(shopUrl(shop));
    await expect(title(page, shop.name)).toBeVisible();
    expect(await acceptanceCount(shop, TERMS.version), 'riga di terms_acceptances').toBe(1);

    const members = await visit(page, shopUrl(shop, '/membri'));
    expect(members.url(), 'nessun altro reindirizzamento').toBe(shopUrl(shop, '/membri'));
    expect(members.status()).toBe(200);
  });

  test('OPS-048: il responsabile di un negozio senza condizioni accettate arriva su /condizioni e legge «Chiedi al titolare di accettare le nuove condizioni», senza caselle né accettazione', async ({
    browser,
  }) => {
    const owner = await newUser('t11-r-tit');
    const manager = await newUser('t11-resp');
    const shop = await newShop('t11-resp');
    await addShopMember(ownerPool(), shop.id, owner.id, 'owner');
    await addShopMember(ownerPool(), shop.id, manager.id, 'manager');
    const page = await signedInPage(browser, manager, `/n/${shop.subdomain}`, shopUrl(shop, '/condizioni'));

    await expect(title(page, TERMS.title)).toBeVisible();
    await expect(page.getByText(ASK_OWNER)).toBeVisible();
    await expectPublicLinks(page);
    await expect(page.getByRole('checkbox')).toHaveCount(0);
    await expect(page.getByRole('button', { name: ACCEPT })).toHaveCount(0);
    expect(await acceptanceCount(shop, TERMS.version)).toBe(0);
  });

  test('OPS-048 02§Instradamento: un negozio closed senza condizioni accettate: l’esportazione si apre, le altre pagine portano a /chiuso, non a /condizioni', async ({
    browser,
  }) => {
    const owner = await newUser('t11-chiuso');
    const shop = await newShop('t11-chiuso', { status: 'closed' });
    await addShopMember(ownerPool(), shop.id, owner.id, 'owner');
    const page = await strongOwnerPage(browser, owner, shop);

    const exportPage = await visit(page, shopUrl(shop, '/esporta'));
    expect(exportPage.url(), 'l’esportazione').toBe(shopUrl(shop, '/esporta'));
    expect(exportPage.status()).toBe(200);

    const home = await visit(page, shopUrl(shop));
    expect(home.url(), 'la pagina iniziale').toBe(shopUrl(shop, '/chiuso'));
    const members = await visit(page, shopUrl(shop, '/membri'));
    expect(members.url(), 'i membri').toBe(shopUrl(shop, '/chiuso'));
  });
});

test.describe('documenti legali pubblici', () => {
  test('OPS-043 OPS-047: le pagine /condizioni, /privacy e /sub-responsabili del sito del prodotto rispondono 200 con il loro titolo', async ({
    page,
  }) => {
    // Importato qui, non in testa al file: un modulo che manca fermerebbe il caricamento di tutti gli e2e.
    const { PRIVACY } = await import('../../src/config/privacy');
    for (const [path, heading] of [
      ['/condizioni', TERMS.title],
      ['/privacy', PRIVACY.title],
      ['/sub-responsabili', 'Sub-responsabili del trattamento'],
    ] as const) {
      const response = await visit(page, `${PRODUCT}${path}`);
      expect(response.status(), path).toBe(200);
      expect(response.url(), path).toBe(`${PRODUCT}${path}`);
      await expect(title(page, heading), path).toBeVisible();
    }
  });

  test('OPS-047 ACC-021: la pagina dell’invito da titolare mostra le sezioni delle condizioni e i collegamenti alle tre pagine pubbliche', async ({
    page,
  }) => {
    const inviter = await newUser('t11-invita');
    const shop = await newShop('t11-invito');
    await addShopOwner(ownerPool(), shop.id, inviter.id);
    const token = randomBytes(32).toString('base64url');
    await ownerPool().query(
      `INSERT INTO public.invitations (shop_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1::uuid, $2, 'owner', $3, $4, now() + interval '7 days')`,
      [
        shop.id,
        `prova-t11-invitato-${randomBytes(4).toString('hex')}@prove.invalid`,
        createHash('sha256').update(token).digest('hex'),
        inviter.id,
      ],
    );

    const response = await visit(page, `${APP}/invito/${token}`);
    expect(response.status()).toBe(200);
    const main = page.getByRole('main');
    await expect(main).toContainText(TERMS.title);
    for (const section of TERMS.sections) {
      await expect(main, section.title).toContainText(words(section.title), { useInnerText: true });
    }
    await expectPublicLinks(page);
  });
});

import { randomBytes, randomUUID } from 'node:crypto';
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
import { deleteExportsBuildJobs, exportKey, exportOf, exportsBuildJobs, exportsOf } from '../fixtures/exports';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  sessionTokenFromCookieValue,
  shopAudit,
  strengthenSession,
  type TestShop,
} from '../fixtures/shops';
import { readZip } from '../fixtures/zip';
import {
  ADMIN_ORIGIN,
  insertAdminPasskey,
  makePasskeySession,
  openAdminSession,
  signInOnAdmin,
} from './support/admin-session';
import {
  closeExportsSupport,
  deleteExportObjects,
  exportsJobsPool,
  runExportsBuild,
  testS3Location,
} from './support/exports';
import { closeJobsPool, deleteQueuedEmails } from './support/jobs-pool';
import { closeOwnerPool, ownerPool } from './support/owner-pool';

// L'esportazione dei dati e i registri nel browser (08 OPS-022, OPS-030, OPS-031, OPS-032; 05 BIL-013; 03 ACC-010; 07
// ADM-001, ADM-002 e §Letture; note del piano di OPS-T08, decisioni 4, 5, 6, 10, 11, 12 e 13, e contratto della sua
// fase test). Il server è `next dev` di Playwright, sugli host app.localhost:3000 e
// admin.localhost:3000. Ogni prova crea i propri negozi (createTestShop, sottodominio casuale) e i propri utenti, scritti
// dal proprietario (support/owner-pool.ts), e li cancella alla fine; ogni utente entra con la password da /accedi in un
// contesto del browser a sé, e la sessione del titolare diventa forte e recente con strengthenSession (la cerimonia del
// secondo fattore non è l'oggetto di queste prove, come in shop-access.spec.ts). La sessione dell'amministratore nasce
// come in admin-shops.spec.ts (support/admin-session.ts).
// La costruzione dello ZIP: negli e2e non gira il worker. Il lavoro exports.build accodato dalla route di richiesta si
// legge e si toglie dalla coda con la connessione di app_jobs, e il processo dei test esegue il lavoro vero con il
// ruolo del worker e l'emulatore S3 (runExportsBuild di support/exports.ts, come runQueuedBillingSync di
// billing-checkout.spec.ts), con un boss finto che raccoglie le email. Lo ZIP scaricato dal link firmato si legge con il
// lettore della directory centrale dei test (tests/fixtures/zip.ts). Alla fine si cancellano gli oggetti delle
// esportazioni dall'emulatore (tutte le versioni), i lavori exports.build rimasti, le righe di piattaforma scritte
// dalla prova, i negozi (righe di exports, membership e audit_log in cascata), le email accodate (browser nuovo,
// ACC-005) e gli utenti.
// La struttura su cui contano i passi (contratto della fase test, «Pagine del gestionale» e «Pannello»):
// - la pagina di chiusura (/n/<slug>/chiuso) ha, per chi ha data.export (titolare e contabile), il collegamento
//   «Esporta i dati» verso /n/<slug>/esporta; la pagina iniziale del negozio ha «Registro» (/n/<slug>/registro, solo il
//   titolare) ed «Esporta i dati» (titolare e contabile);
// - /n/<slug>/esporta: <h1>Esportazione dei dati</h1>; senza esportazioni «Nessuna esportazione»; senza esportazioni
//   queued o running un modulo HTML method="post" verso /n/<slug>/api/exports con il solo pulsante «Richiedi
//   l'esportazione», altrimenti «Un'esportazione è in preparazione: riceverai un'email quando è pronta.»; la route
//   risponde 303 verso /n/<slug>/esporta?esito=richiesta, che mostra in role="status" «Esportazione richiesta: riceverai
//   un'email quando è pronta.»; una riga di tabella per esportazione con la data (gg/mm/aaaa HH:MM di Roma), lo stato
//   («In coda», «Pronta», …), la dimensione delle pronte in MB con la virgola, la scadenza e il collegamento «Scarica»
//   verso /n/<slug>/api/exports/<id>/download, che risponde 303 verso il link firmato dell'emulatore con
//   Cache-Control no-store;
// - /n/<slug>/registro: <h1>Registro</h1>, un modulo GET con le scelte `utente` e `azione` e le date `da` e `a`; una
//   riga di tabella per riga del registro con data e ora (gg/mm/aaaa HH:MM:SS di Roma), chi (nome ed email, «Sistema»),
//   azione, oggetto (`object_type object_id`) e IP; before e after in un <details> come JSON;
// - il pannello: la voce «Registro» del menu (navigazione «Pannello») porta a /registro, con un <main> che contiene
//   <h1>Registro</h1>, un modulo GET con i campi di testo `azione` e `utente` e una riga di tabella per riga di
//   piattaforma («Sistema» per le righe di sistema, l'email dell'utente per le altre).
// I moduli di filtro si inviano con requestSubmit(), perché il contratto fissa i nomi dei campi e non le etichette né il
// pulsante. forbidden() e notFound() rispondono 403 e 404 con il carico RSC, e i loro titoli li disegna il browser
// dopo il caricamento di JavaScript: si aspettano con un tempo più lungo.
// In fase test le pagine, le route, la tabella exports e il lavoro non ci sono: le prove falliscono sui collegamenti,
// sui titoli e sugli indirizzi d'arrivo che mancano (il file si carica: il lavoro si importa solo quando si esegue).

const APP = 'http://app.localhost:3000';
const SESSION_COOKIE = '__Host-ba.session_token';
const BOUNDARY_TIMEOUT = 15_000;
const RUN = randomBytes(4).toString('hex');
const DAY_MS = 86_400_000;

const REQUEST_BUTTON = "Richiedi l'esportazione";
const REQUESTED_NOTICE = "Esportazione richiesta: riceverai un'email quando è pronta.";
const IN_PROGRESS_TEXT = "Un'esportazione è in preparazione: riceverai un'email quando è pronta.";

const createdUsers: TestUser[] = [];
const createdShops: TestShop[] = [];
/** Le azioni delle righe di piattaforma scritte dalle prove, da cancellare alla fine. */
const platformActions: string[] = [];
const openContexts: BrowserContext[] = [];

test.afterEach(async () => {
  for (const context of openContexts.splice(0)) await context.close();
});

test.afterAll(async () => {
  const shopIds = createdShops.map((shop) => shop.id);
  // Gli oggetti delle esportazioni (anche di una costruzione interrotta) prima dei negozi, che portano con sé le righe
  // di exports.
  await deleteExportObjects(await exportKeysOf(shopIds));
  await deleteExportsBuildJobs(exportsJobsPool(), shopIds);
  if (platformActions.length > 0) {
    await ownerPool().query('DELETE FROM public.audit_log WHERE shop_id IS NULL AND action = ANY($1::text[])', [
      platformActions,
    ]);
  }
  await deleteTestShops(ownerPool(), shopIds);
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await deleteTestUsers(
    ownerPool(),
    createdUsers.map((user) => user.id),
  );
  await closeExportsSupport();
  await closeJobsPool();
  await closeOwnerPool();
});

/** Le chiavi degli oggetti delle esportazioni dei negozi dati; nessuna finché la tabella exports non esiste. */
async function exportKeysOf(shopIds: readonly string[]): Promise<string[]> {
  const table = await ownerPool().query<{ present: boolean }>(
    "SELECT to_regclass('public.exports') IS NOT NULL AS present",
  );
  if (table.rows[0]?.present !== true) return [];
  const keys: string[] = [];
  for (const shopId of shopIds) {
    for (const row of await exportsOf(ownerPool(), shopId)) keys.push(exportKey(shopId, row.id));
  }
  return keys;
}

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

async function newContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext();
  openContexts.push(context);
  return context;
}

/** L'indirizzo di una pagina del negozio su app: /n/<slug>, più il percorso dato. */
function shopUrl(shop: TestShop, path = ''): string {
  return `${APP}/n/${shop.subdomain}${path}`;
}

/** Il parametro `next` di /accedi e /attiva-accesso per un percorso del negozio, codificato. */
function nextOf(shop: TestShop, path: string): string {
  return encodeURIComponent(`/n/${shop.subdomain}${path}`);
}

/** Compila e invia il modulo di /accedi già aperto nella pagina (come in shop-access.spec.ts). */
async function submitLogin(page: Page, user: TestUser): Promise<void> {
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByLabel('Ricordami').setChecked(true);
  await page.getByRole('button', { name: 'Entra', exact: true }).click();
}

/**
 * Un contesto nuovo del browser con l'utente entrato con la password da /accedi?next=<next>: aspetta l'indirizzo
 * d'arrivo. Il contesto si chiude dopo la prova.
 */
async function signedInPage(
  browser: Browser,
  user: TestUser,
  next: string,
  landing: string | ((url: URL) => boolean),
): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto(`${APP}/accedi?next=${encodeURIComponent(next)}`);
  await submitLogin(page, user);
  await page.waitForURL(landing);
  return page;
}

/** Rende forte e recente la sessione del contesto (password_totp, authenticatedAt adesso), scritta dal proprietario. */
async function strengthen(context: BrowserContext): Promise<void> {
  const cookie = (await context.cookies(APP)).find((entry) => entry.name === SESSION_COOKIE);
  expect(cookie, 'cookie di sessione').toBeDefined();
  await strengthenSession(ownerPool(), sessionTokenFromCookieValue(cookie!.value));
}

/** Un titolare del negozio entrato con la password e con la sessione resa forte: la pagina, sull'attivazione. */
async function strongOwnerPage(browser: Browser, owner: TestUser, shop: TestShop): Promise<Page> {
  // Con la sola password il titolare arriva all'attivazione (ACC-003); poi la sessione diventa forte e recente.
  const page = await signedInPage(browser, owner, `/n/${shop.subdomain}`, (url) => url.pathname === '/attiva-accesso');
  await strengthen(page.context());
  return page;
}

/** Una navigazione del documento, con la risposta finale (dopo i reindirizzamenti del server). */
async function visit(page: Page, url: string): Promise<Response> {
  const response = await page.goto(url);
  expect(response, `risposta di ${url}`).not.toBeNull();
  return response!;
}

/** Indirizzo, metodo e stato della richiesta che ha reindirizzato alla risposta data. */
async function redirectBefore(
  response: Response,
): Promise<{ url: string; method: string; status: number | undefined }> {
  const previous = response.request().redirectedFrom();
  expect(previous, `reindirizzamento prima di ${response.url()}`).not.toBeNull();
  return { url: previous!.url(), method: previous!.method(), status: (await previous!.response())?.status() };
}

/** Il titolo <h1> della pagina con il testo dato. */
function title(page: Page, name: string): Locator {
  return page.getByRole('heading', { level: 1, name, exact: true });
}

/** Le righe di tabella della pagina che contengono il testo dato. */
function rowsWith(page: Page, text: string): Locator {
  return page.getByRole('row').filter({ hasText: text });
}

/**
 * Scrive i valori dati nei campi (scelte o testo) del modulo GET che contiene il primo campo e lo invia con
 * requestSubmit(); aspetta l'indirizzo con il percorso dato e i parametri.
 */
async function filterBy(page: Page, values: Readonly<Record<string, string>>, path: string): Promise<void> {
  const [first] = Object.keys(values);
  const form = page.locator('form').filter({ has: page.locator(`[name="${first}"]`) });
  for (const [name, value] of Object.entries(values)) {
    const field = form.locator(`[name="${name}"]`);
    if ((await field.evaluate((element) => element.tagName)) === 'SELECT') await field.selectOption(value);
    else await field.fill(value);
  }
  await form.evaluate((element) => (element as HTMLFormElement).requestSubmit());
  await page.waitForURL(
    (url) =>
      url.pathname === path && Object.entries(values).every(([name, value]) => url.searchParams.get(name) === value),
  );
}

/** Le date di un'esportazione come le scrive la pagina (gg/mm/aaaa HH:MM di Roma) e il giorno di Roma di created_at. */
async function exportTimes(exportId: string): Promise<{ created: string; expires: string | null; day: string }> {
  const result = await ownerPool().query<{ created: string; expires: string | null; day: string }>(
    `SELECT to_char(created_at AT TIME ZONE 'Europe/Rome', 'DD/MM/YYYY HH24:MI') AS created,
            to_char(expires_at AT TIME ZONE 'Europe/Rome', 'DD/MM/YYYY HH24:MI') AS expires,
            to_char(created_at AT TIME ZONE 'Europe/Rome', 'YYYY-MM-DD') AS day
       FROM public.exports WHERE id = $1::uuid`,
    [exportId],
  );
  return result.rows[0]!;
}

interface InsertedAuditRow {
  id: string;
  /** created_at come lo scrivono i registri: gg/mm/aaaa HH:MM:SS di Roma. */
  shown: string;
}

/** Una riga di audit_log scritta dal proprietario (shop_id NULL = riga di piattaforma). */
async function insertAuditRow(row: {
  shopId: string | null;
  actorType: 'user' | 'admin' | 'system';
  actorUserId?: string | null;
  action: string;
  objectType: string;
  objectId: string;
  after?: Record<string, unknown> | null;
  ip?: string | null;
}): Promise<InsertedAuditRow> {
  const result = await ownerPool().query<InsertedAuditRow>(
    `INSERT INTO public.audit_log (shop_id, actor_type, actor_user_id, action, object_type, object_id, after, ip)
     VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::jsonb, $8::inet)
     RETURNING id::text AS id, to_char(created_at AT TIME ZONE 'Europe/Rome', 'DD/MM/YYYY HH24:MI:SS') AS shown`,
    [
      row.shopId,
      row.actorType,
      row.actorUserId ?? null,
      row.action,
      row.objectType,
      row.objectId,
      row.after === undefined || row.after === null ? null : JSON.stringify(row.after),
      row.ip ?? null,
    ],
  );
  return result.rows[0]!;
}

/** Le voci dello ZIP come testo UTF-8, per nome. */
function zipTexts(archive: Buffer): Map<string, string> {
  const texts = new Map<string, string>();
  for (const [name, data] of readZip(archive)) texts.set(name, data.toString('utf8'));
  return texts;
}

test.describe('esportazione dei dati', () => {
  test('BIL-013 OPS-030 OPS-031 OPS-032: il titolare del negozio chiuso va dalla pagina di chiusura a «Esporta i dati», richiede l’esportazione (303, «In coda», riga export_requested, lavoro exports.build); costruita dal lavoro, la pagina la mostra «Pronta» con «Scarica», che porta (303) al link firmato di 15 minuti; lo ZIP scaricato contiene LEGGIMI.txt, il negozio, i membri e le tabelle, e il download scrive export_downloaded', async ({
    browser,
  }) => {
    // Un login, sei navigazioni, la costruzione e il download possono superare i 60 s con un next dev appena avviato.
    test.slow();
    const owner = await newUser('exp-tit');
    const shop = await newShop('e2e-esporta', { name: `Bottega Esportata ${RUN}`, status: 'closed' });
    await addShopOwner(ownerPool(), shop.id, owner.id);
    const exportsPage = shopUrl(shop, '/esporta');
    const page = await strongOwnerPage(browser, owner, shop);

    // Dal negozio chiuso alla pagina di chiusura, e da lì all'esportazione.
    const closed = await visit(page, shopUrl(shop));
    expect(closed.url(), 'negozio chiuso').toBe(shopUrl(shop, '/chiuso'));
    await expect(title(page, 'Negozio chiuso')).toBeVisible();
    const exportLink = page.getByRole('link', { name: 'Esporta i dati', exact: true });
    await expect(exportLink).toHaveAttribute('href', `/n/${shop.subdomain}/esporta`);
    await exportLink.click();
    await page.waitForURL(exportsPage);
    await expect(title(page, 'Esportazione dei dati')).toBeVisible();
    await expect(page.getByText('Nessuna esportazione')).toBeVisible();

    // La richiesta: il modulo HTML (method="post") va alla route, che risponde 303 verso ?esito=richiesta.
    const requestedUrl = `${exportsPage}?esito=richiesta`;
    const [landing] = await Promise.all([
      page.waitForResponse((response) => response.url() === requestedUrl && response.request().isNavigationRequest()),
      page.getByRole('button', { name: REQUEST_BUTTON, exact: true }).click(),
    ]);
    expect(await redirectBefore(landing), 'risposta della route di richiesta').toEqual({
      url: shopUrl(shop, '/api/exports'),
      method: 'POST',
      status: 303,
    });
    await page.waitForURL(requestedUrl);
    await expect(page.getByRole('status').filter({ hasText: REQUESTED_NOTICE })).toBeVisible();
    await expect(page.getByText(IN_PROGRESS_TEXT)).toBeVisible();
    await expect(page.getByRole('button', { name: REQUEST_BUTTON })).toHaveCount(0);
    await expect(rowsWith(page, 'In coda')).toHaveCount(1);

    const requested = await exportsOf(ownerPool(), shop.id);
    expect(requested).toEqual([
      expect.objectContaining({
        shopId: shop.id,
        requestedBy: owner.id,
        status: 'queued',
        objectKey: null,
        sizeBytes: null,
        expiresAt: null,
      }),
    ]);
    const exportId = requested[0]!.id;
    expect(await shopAudit(ownerPool(), shop.id, ['export_requested'])).toEqual([
      expect.objectContaining({
        actor_type: 'user',
        actor_user_id: owner.id,
        object_type: 'export',
        object_id: exportId,
      }),
    ]);
    const queued = await exportsBuildJobs(exportsJobsPool(), [shop.id]);
    expect(
      queued.map((job) => ({ data: job.data, retryLimit: job.retryLimit, expireInSeconds: job.expireInSeconds })),
      'lavoro exports.build accodato dopo il commit',
    ).toEqual([{ data: { exportId, shopId: shop.id }, retryLimit: 2, expireInSeconds: 7200 }]);
    // Il lavoro lo esegue la prova, non un worker: si toglie dalla coda prima di eseguirlo.
    await deleteExportsBuildJobs(exportsJobsPool(), [shop.id]);

    // La costruzione, con il ruolo del worker e l'emulatore S3.
    const build = await runExportsBuild({ exportId, shopId: shop.id });
    const ready = await exportOf(ownerPool(), exportId);
    expect(ready).toMatchObject({ status: 'ready', objectKey: exportKey(shop.id, exportId) });
    expect(ready!.sizeBytes, 'dimensione dello ZIP').toBeGreaterThan(0);
    expect(build.result).toEqual({ outcome: 'ready', sizeBytes: ready!.sizeBytes });
    // Scadenza a 7 giorni da created_at (un'ora di tolleranza per un cambio dell'ora legale nel mezzo).
    expect(
      Math.abs(ready!.expiresAt!.getTime() - ready!.createdAt.getTime() - 7 * DAY_MS),
      'expires_at = created_at + 7 giorni',
    ).toBeLessThanOrEqual(3_600_000);
    // L'email export-ready, a chi ha chiesto, con il collegamento alla pagina dell'esportazione. Il negozio è chiuso:
    // dal piano rivisto dopo la prima revisione (R2) i dati portano anche purgeAt, il primo momento della cancellazione
    // (qui dopo la scadenza, perché il negozio è stato chiuso adesso, quindi il testo dell'email non cambia).
    expect(build.sent).toEqual([
      {
        name: 'email.send',
        data: {
          to: owner.email,
          template: 'export-ready',
          data: {
            shopName: shop.name,
            exportsUrl: exportsPage,
            expiresAt: expect.any(String),
            purgeAt: expect.any(String),
          },
        },
        options: expect.anything(),
      },
    ]);
    const readyEmail = build.sent[0]!.data.data as { expiresAt: string; purgeAt: string };
    expect(new Date(readyEmail.expiresAt).getTime(), 'scadenza nell’email').toBe(ready!.expiresAt!.getTime());
    expect(new Date(readyEmail.purgeAt).getTime(), 'cancellazione dopo la scadenza').toBeGreaterThan(
      ready!.expiresAt!.getTime(),
    );

    // La pagina ricaricata: «Pronta», con data, dimensione, scadenza e «Scarica»; il modulo torna.
    await visit(page, exportsPage);
    const readyRow = rowsWith(page, 'Pronta');
    await expect(readyRow).toHaveCount(1);
    const times = await exportTimes(exportId);
    await expect(readyRow).toContainText(times.created);
    await expect(readyRow).toContainText(times.expires!);
    await expect(readyRow).toContainText(/\d+,\d MB/);
    const href = `/n/${shop.subdomain}/api/exports/${exportId}/download`;
    await expect(readyRow.getByRole('link', { name: 'Scarica', exact: true })).toHaveAttribute('href', href);
    await expect(page.getByRole('button', { name: REQUEST_BUTTON, exact: true })).toBeVisible();

    // «Scarica» con i cookie della pagina: 303 verso il link firmato dell'emulatore, senza cache.
    const download = await page.request.get(`${APP}${href}`, { maxRedirects: 0 });
    expect(download.status(), 'risposta della route di download').toBe(303);
    expect(download.headers()['cache-control']).toContain('no-store');
    const location = download.headers().location;
    expect(location, 'Location del download').toBeDefined();
    const signed = new URL(location!);
    const s3 = testS3Location();
    expect(signed.origin, 'il link firmato porta all’archivio').toBe(new URL(s3.endpoint).origin);
    expect(signed.pathname).toBe(`/${s3.bucket}/${exportKey(shop.id, exportId)}`);
    expect(signed.searchParams.get('X-Amz-Expires'), 'link valido 15 minuti').toBe('900');
    expect(signed.searchParams.get('response-content-disposition')).toBe(
      `attachment; filename="esportazione-${shop.subdomain}-${times.day}.zip"`,
    );
    expect(await shopAudit(ownerPool(), shop.id, ['export_downloaded'])).toEqual([
      expect.objectContaining({
        actor_type: 'user',
        actor_user_id: owner.id,
        object_type: 'export',
        object_id: exportId,
      }),
    ]);

    // Il file dal link firmato, e il suo contenuto.
    const file = await fetch(signed);
    expect(file.status, 'download dal link firmato').toBe(200);
    const archive = Buffer.from(await file.arrayBuffer());
    expect(archive.length, 'il file è quello caricato').toBe(ready!.sizeBytes);
    const texts = zipTexts(archive);
    const names = [...texts.keys()];
    expect(names).toEqual(
      expect.arrayContaining([
        'LEGGIMI.txt',
        'negozio.csv',
        'negozio.json',
        'membri.csv',
        'membri.json',
        'tabelle/memberships.csv',
        'tabelle/memberships.json',
        'tabelle/audit_log.csv',
        'tabelle/exports.csv',
      ]),
    );
    expect(names, 'il negozio sta in negozio.*').not.toContain('tabelle/shops.csv');
    expect(
      names.filter((name) => name.startsWith('file/')),
      'nessun file del negozio, e mai lo ZIP stesso',
    ).toEqual([]);
    expect(texts.get('LEGGIMI.txt')!.trim().length, 'LEGGIMI.txt non vuoto').toBeGreaterThan(0);
    expect(texts.get('negozio.json'), 'negozio.json con il nome del negozio').toContain(shop.name);
    expect(() => JSON.parse(texts.get('negozio.json')!) as unknown, 'negozio.json è JSON').not.toThrow();
    expect(texts.get('negozio.csv')).toContain(shop.subdomain);
    const members = texts.get('membri.csv')!.split('\n');
    expect(members[0], 'intestazioni di membri.csv').toBe('name,email,role,status');
    expect(
      members.filter((line) => line.includes(owner.email)),
      'il titolare in membri.csv',
    ).toHaveLength(1);
    expect(texts.get('tabelle/memberships.csv')).toContain(owner.id);
    expect(texts.get('tabelle/audit_log.csv'), 'la riga export_requested nel registro esportato').toContain(
      'export_requested',
    );
    expect(texts.get('tabelle/exports.csv'), 'la riga dell’esportazione stessa').toContain(exportId);
  });

  test('OPS-030 ACC-010: sul negozio chiuso il responsabile non vede «Esporta i dati» nella pagina di chiusura e su /n/<slug>/esporta riceve 403 «Accesso non consentito», con la riga access_denied di data.export', async ({
    browser,
  }) => {
    const manager = await newUser('exp-resp');
    const shop = await newShop('e2e-exp-resp', { status: 'closed' });
    await addShopMember(ownerPool(), shop.id, manager.id, 'manager');
    // Il login porta su /n/<slug>, che rimanda alla pagina di chiusura.
    const page = await signedInPage(browser, manager, `/n/${shop.subdomain}`, shopUrl(shop, '/chiuso'));
    await expect(title(page, 'Negozio chiuso')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Esporta i dati' })).toHaveCount(0);

    const response = await visit(page, shopUrl(shop, '/esporta'));
    expect(response.status(), 'pagina dell’esportazione').toBe(403);
    await expect(title(page, 'Accesso non consentito')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
    await expect(page.getByRole('button', { name: REQUEST_BUTTON })).toHaveCount(0);
    expect(await shopAudit(ownerPool(), shop.id, ['access_denied'])).toEqual([
      expect.objectContaining({
        actor_type: 'user',
        actor_user_id: manager.id,
        object_type: 'permission',
        object_id: 'data.export',
      }),
    ]);
  });

  test('OPS-030 OPS-022: senza sessione /n/<slug>/esporta e /n/<slug>/registro rimandano (307) a /accedi con next verso la stessa pagina; dopo il login il contabile torna su /n/<slug>/esporta e il titolare va all’attivazione con lo stesso next', async ({
    browser,
  }) => {
    test.slow();
    const accountant = await newUser('exp-next-c');
    const owner = await newUser('exp-next-t');
    const shop = await newShop('e2e-exp-next', { status: 'closed' });
    await addShopMember(ownerPool(), shop.id, accountant.id, 'accountant');
    await addShopOwner(ownerPool(), shop.id, owner.id);
    const exportsPage = shopUrl(shop, '/esporta');
    const exportsLogin = `${APP}/accedi?next=${nextOf(shop, '/esporta')}`;

    // La pagina del registro: il rimando al login viene prima dello stato del negozio.
    const anonymous = await (await newContext(browser)).newPage();
    const toRegistry = await visit(anonymous, shopUrl(shop, '/registro'));
    expect(toRegistry.url(), 'registro senza sessione').toBe(`${APP}/accedi?next=${nextOf(shop, '/registro')}`);
    expect(await redirectBefore(toRegistry)).toEqual({ url: shopUrl(shop, '/registro'), method: 'GET', status: 307 });

    // Il contabile: dall'esportazione al login, e di nuovo all'esportazione.
    const accountantPage = await (await newContext(browser)).newPage();
    const toLogin = await visit(accountantPage, exportsPage);
    expect(toLogin.url(), 'esportazione senza sessione').toBe(exportsLogin);
    expect(await redirectBefore(toLogin)).toEqual({ url: exportsPage, method: 'GET', status: 307 });
    await submitLogin(accountantPage, accountant);
    await accountantPage.waitForURL(exportsPage);
    await expect(title(accountantPage, 'Esportazione dei dati')).toBeVisible();
    await expect(accountantPage.getByRole('button', { name: REQUEST_BUTTON, exact: true })).toBeVisible();

    // Il titolare con la sola password: l'attivazione, con next verso l'esportazione (ACC-003).
    const ownerPage = await (await newContext(browser)).newPage();
    expect((await visit(ownerPage, exportsPage)).url()).toBe(exportsLogin);
    await submitLogin(ownerPage, owner);
    await ownerPage.waitForURL((url) => url.pathname === '/attiva-accesso');
    expect(ownerPage.url(), 'attivazione dopo il login').toBe(`${APP}/attiva-accesso?next=${nextOf(shop, '/esporta')}`);
  });
});

test.describe('registro del negozio', () => {
  test('OPS-022 ACC-010: il titolare apre «Registro» dalla pagina iniziale e vede le righe del suo negozio (data e ora, chi, azione, oggetto, IP, after nel <details>) e non quelle di un altro negozio; il filtro per azione lascia solo le righe export_requested; il contabile non ha «Registro» e su /n/<slug>/registro riceve 403 con la riga access_denied di audit.view', async ({
    browser,
  }) => {
    test.slow();
    const owner = await newUser('reg-tit');
    const accountant = await newUser('reg-cont');
    const shop = await newShop('e2e-registro');
    const other = await newShop('e2e-reg-alt');
    await addShopOwner(ownerPool(), shop.id, owner.id);
    await addShopMember(ownerPool(), shop.id, accountant.id, 'accountant');
    await addShopOwner(ownerPool(), other.id, owner.id);
    const registryPath = `/n/${shop.subdomain}/registro`;

    // Due righe del negozio (un'esportazione chiesta dal titolare, un'azione di sistema) e una di un altro negozio.
    const requestedId = randomUUID();
    const requested = await insertAuditRow({
      shopId: shop.id,
      actorType: 'user',
      actorUserId: owner.id,
      action: 'export_requested',
      objectType: 'export',
      objectId: requestedId,
      after: { prova: `e2e-${RUN}` },
      ip: '203.0.113.7',
    });
    const systemId = randomUUID();
    await insertAuditRow({
      shopId: shop.id,
      actorType: 'system',
      action: 'billing_state_changed',
      objectType: 'shop',
      objectId: systemId,
    });
    const foreignId = randomUUID();
    await insertAuditRow({
      shopId: other.id,
      actorType: 'user',
      actorUserId: owner.id,
      action: 'export_requested',
      objectType: 'export',
      objectId: foreignId,
    });

    // Il titolare: «Registro» ed «Esporta i dati» sulla pagina iniziale del negozio.
    const page = await strongOwnerPage(browser, owner, shop);
    await visit(page, shopUrl(shop));
    await expect(title(page, shop.name)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Esporta i dati', exact: true })).toHaveAttribute(
      'href',
      `/n/${shop.subdomain}/esporta`,
    );
    const registryLink = page.getByRole('link', { name: 'Registro', exact: true });
    await expect(registryLink).toHaveAttribute('href', registryPath);
    await registryLink.click();
    await page.waitForURL(shopUrl(shop, '/registro'));
    await expect(title(page, 'Registro')).toBeVisible();

    const requestedRow = rowsWith(page, requestedId);
    await expect(requestedRow).toHaveCount(1);
    await expect(requestedRow).toContainText(requested.shown);
    await expect(requestedRow).toContainText(owner.email);
    await expect(requestedRow).toContainText('export_requested');
    await expect(requestedRow).toContainText(`export ${requestedId}`);
    await expect(requestedRow).toContainText('203.0.113.7');
    await expect(page.locator('details').filter({ hasText: `e2e-${RUN}` }), 'after nel <details>').toHaveCount(1);
    const systemRow = rowsWith(page, systemId);
    await expect(systemRow).toHaveCount(1);
    await expect(systemRow).toContainText('Sistema');
    await expect(systemRow).toContainText('billing_state_changed');
    await expect(rowsWith(page, foreignId), 'la riga dell’altro negozio').toHaveCount(0);

    // Il filtro per azione.
    await filterBy(page, { azione: 'export_requested' }, registryPath);
    await expect(rowsWith(page, requestedId)).toHaveCount(1);
    await expect(rowsWith(page, systemId), 'esclusa dal filtro').toHaveCount(0);
    await expect(rowsWith(page, foreignId)).toHaveCount(0);

    // Il contabile: «Esporta i dati» sì, «Registro» no, e la pagina gli è rifiutata.
    const accountantPage = await signedInPage(browser, accountant, `/n/${shop.subdomain}`, shopUrl(shop));
    await expect(title(accountantPage, shop.name)).toBeVisible();
    await expect(accountantPage.getByRole('link', { name: 'Esporta i dati', exact: true })).toHaveAttribute(
      'href',
      `/n/${shop.subdomain}/esporta`,
    );
    await expect(accountantPage.getByRole('link', { name: 'Registro', exact: true })).toHaveCount(0);
    const refused = await visit(accountantPage, shopUrl(shop, '/registro'));
    expect(refused.status(), 'registro per il contabile').toBe(403);
    await expect(title(accountantPage, 'Accesso non consentito')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
    await expect(rowsWith(accountantPage, requestedId)).toHaveCount(0);
    expect(await shopAudit(ownerPool(), shop.id, ['access_denied'])).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actor_type: 'user',
          actor_user_id: accountant.id,
          object_type: 'permission',
          object_id: 'audit.view',
        }),
      ]),
    );
  });
});

test.describe('registro di piattaforma', () => {
  test('OPS-022 ADM-001: l’amministratore con la sessione passkey apre «Registro» dal menu del pannello; il filtro per azione mostra la riga di sistema scritta dalla prova («Sistema», data e ora) e non quella di un negozio con la stessa azione; il filtro per azione e utente (email) mostra la riga dell’amministratore', async ({
    browser,
  }) => {
    const admin = await newUser('reg-adm');
    const page = await openAdminSession(ownerPool(), await newContext(browser), admin);
    const shop = await newShop('e2e-reg-adm');
    const systemAction = `e2e_ops_t08_sistema_${RUN}`;
    const adminAction = `e2e_ops_t08_admin_${RUN}`;
    platformActions.push(systemAction, adminAction);
    const systemId = randomUUID();
    const systemRow = await insertAuditRow({
      shopId: null,
      actorType: 'system',
      action: systemAction,
      objectType: 'prova',
      objectId: systemId,
    });
    const adminId = randomUUID();
    await insertAuditRow({
      shopId: null,
      actorType: 'admin',
      actorUserId: admin.id,
      action: adminAction,
      objectType: 'prova',
      objectId: adminId,
    });
    // Una riga di negozio con la stessa azione: il registro di piattaforma ha solo le righe con shop_id NULL.
    const shopRowId = randomUUID();
    await insertAuditRow({
      shopId: shop.id,
      actorType: 'system',
      action: systemAction,
      objectType: 'prova',
      objectId: shopRowId,
    });

    await page.goto(`${ADMIN_ORIGIN}/`);
    await expect(title(page, 'Pannello amministratore')).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Pannello' })
      .getByRole('link', { name: 'Registro', exact: true })
      .click();
    await page.waitForURL(`${ADMIN_ORIGIN}/registro`);
    await expect(
      page.getByRole('main').getByRole('heading', { level: 1, name: 'Registro', exact: true }),
    ).toBeVisible();

    await filterBy(page, { azione: systemAction }, '/registro');
    const filtered = rowsWith(page, systemAction);
    await expect(filtered, 'solo la riga di piattaforma').toHaveCount(1);
    await expect(filtered).toContainText(systemId);
    await expect(filtered).toContainText('Sistema');
    await expect(filtered).toContainText(systemRow.shown);
    await expect(rowsWith(page, shopRowId), 'la riga del negozio').toHaveCount(0);
    await expect(rowsWith(page, adminAction), 'esclusa dal filtro').toHaveCount(0);

    await filterBy(page, { azione: adminAction, utente: admin.email }, '/registro');
    const byAdmin = rowsWith(page, adminAction);
    await expect(byAdmin).toHaveCount(1);
    await expect(byAdmin).toContainText(admin.email);
    await expect(byAdmin).toContainText(adminId);
    await expect(rowsWith(page, systemAction)).toHaveCount(0);
  });

  test('OPS-022 ADM-002: senza sessione, e con la sessione passkey di un utente che non è amministratore, /registro del pannello risponde 404 «Pagina non trovata» senza il registro, mentre all’amministratore risponde 200', async ({
    browser,
  }) => {
    // Il 404 viene dal controllo dell'amministratore, non da una pagina che manca: la stessa pagina risponde 200 a un
    // amministratore con la sessione passkey.
    const admin = await newUser('reg-adm-200');
    const adminPage = await openAdminSession(ownerPool(), await newContext(browser), admin);
    const shown = await adminPage.goto(`${ADMIN_ORIGIN}/registro`);
    expect(shown?.status(), 'amministratore').toBe(200);
    await expect(title(adminPage, 'Registro')).toBeVisible();

    const anonymous = await (await newContext(browser)).newPage();
    const response = await anonymous.goto(`${ADMIN_ORIGIN}/registro`);
    expect(response?.status(), 'senza sessione').toBe(404);
    await expect(title(anonymous, 'Pagina non trovata')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
    await expect(title(anonymous, 'Registro')).toHaveCount(0);

    const user = await newUser('reg-non-adm');
    const context = await newContext(browser);
    const page = await signInOnAdmin(context, user);
    await makePasskeySession(ownerPool(), context, await insertAdminPasskey(ownerPool(), user.id));
    const refused = await page.goto(`${ADMIN_ORIGIN}/registro`);
    expect(refused?.status(), 'utente non amministratore').toBe(404);
    await expect(title(page, 'Pagina non trovata')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
    await expect(title(page, 'Registro')).toHaveCount(0);
  });
});

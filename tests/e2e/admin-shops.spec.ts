import { randomBytes } from 'node:crypto';
import { type Browser, type BrowserContext, expect, type Locator, type Page, test } from '@playwright/test';
import { createTestUser, deleteTestUsers, type TestUser } from '../fixtures/auth';
import { insertSdiInvoice } from '../fixtures/sdi-invoices';
import {
  addShopOwner,
  createTestShop,
  deleteTestShops,
  sessionTokenFromCookieValue,
  shopAudit,
  strengthenSession,
  type TestShop,
} from '../fixtures/shops';
import { ADMIN_ORIGIN, openAdminSession } from './support/admin-session';
import { closeJobsPool, deleteQueuedEmails, deleteQueuedJobs, queuedEmails, queuedJobs } from './support/jobs-pool';
import { closeOwnerPool, ownerPool } from './support/owner-pool';

// I negozi e le fatture nel pannello, e l'attività dei negozi vista dal gestionale (07 ADM-004, ADM-010, ADM-012,
// ADM-013, ADM-014; ADM-T03, note (6), (10) e (12) del piano e nota (g) della fase test). Il server è `next dev` di
// Playwright, sugli host admin.localhost:3000 e app.localhost:3000. La sessione dell'amministratore nasce come in
// admin.spec.ts (tests/e2e/support/admin-session.ts: login con la password sull'host admin, poi il proprietario la rende
// passkey); quella del titolare dal login con la password su /accedi, resa forte dal proprietario con strengthenSession
// (la cerimonia del secondo fattore non è l'oggetto della prova). Negozi, utenti e righe di sdi_invoices si scrivono con
// il proprietario (support/owner-pool.ts) e si cancellano alla fine (i negozi con righe di sdi_invoices con purge_shop,
// deleteTestShops); le email accodate (browser nuovo, ACC-005, e quelle del pannello) per indirizzo, i lavori
// invoicing.sdi per id della fattura Stripe. Nessun lavoro gira: le email e i lavori restano in pgboss.job.
// La struttura su cui contano i passi (contratto della fase test di ADM-T03, da annotare in 07):
// - il menu del pannello ha i collegamenti «Negozi» (/negozi) e «Fatture» (/fatture);
// - /negozi: <h1>Negozi</h1>, il campo «Cerca un negozio» (parametro q) con il pulsante «Cerca», e una tabella con una
//   riga per negozio: il nome come collegamento a /negozi/<id>, il sottodominio e lo stato in italiano («in prova» per
//   trial, «chiuso» per closed);
// - /negozi/<id>: <h1> con il nome del negozio; una <section> con <h2>Fatture</h2> che elenca le fatture del negozio
//   con il numero del documento; il campo «Motivo della chiusura» e il pulsante «Chiudi il negozio» per un negozio non
//   closed, il pulsante «Riapri il negozio» per un negozio closed riapribile; gli esiti in un elemento role="status":
//   «Negozio chiuso» e «Negozio riaperto»;
// - /fatture: <h1>Fatture</h1>, la scelta «Stato» con i valori queued, sent, accepted, rejected ed error (parametro
//   stato) e il pulsante «Filtra»; una riga di tabella per fattura con numero del documento, nome del negozio e codice
//   dell'errore; «Ritenta» solo sulle righe error, «Riemetti» solo sulle righe rejected non ancora riemesse; gli esiti in
//   role="status": «Nuovo invio accodato» e «Riemissione accodata». Le righe sono in ordine dalla più recente: quelle
//   della prova, appena scritte, stanno nella prima pagina;
// - /sicurezza su app (già esistente): nella sezione «Sessioni attive» la voce «questa sessione» ha il pulsante «Esci».
// forbidden() e notFound() e gli esiti delle azioni server li disegna il browser dopo il caricamento di JavaScript (next
// dev compila e idrata la pagina alla prima visita): si aspettano con un tempo più lungo. In fase test le pagine del
// pannello non ci sono e la funzione shops_close_inactive_trials non esiste: le prove falliscono sui titoli, sugli esiti e
// sulla funzione mancanti.

const APP = 'http://app.localhost:3000';
const SESSION_COOKIE = '__Host-ba.session_token';
const BOUNDARY_TIMEOUT = 15_000;
const RUN = randomBytes(4).toString('hex');
const REASON = `Chiusura chiesta dal titolare, prova e2e ${RUN}`;

const createdUsers: TestUser[] = [];
const createdShops: TestShop[] = [];
const stripeInvoiceIds: string[] = [];
const openContexts: BrowserContext[] = [];

test.afterEach(async () => {
  for (const context of openContexts.splice(0)) await context.close();
});

test.afterAll(async () => {
  await deleteTestShops(
    ownerPool(),
    createdShops.map((shop) => shop.id),
  );
  await deleteQueuedJobs('invoicing.sdi', 'stripeInvoiceId', stripeInvoiceIds);
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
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

async function newShop(label: string, options: { name?: string } = {}): Promise<TestShop> {
  const shop = await createTestShop(ownerPool(), label, options);
  createdShops.push(shop);
  return shop;
}

async function newContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext();
  openContexts.push(context);
  return context;
}

/** Un amministratore nominato, entrato sul pannello con la sessione resa passkey. */
async function adminPage(browser: Browser, label: string): Promise<{ admin: TestUser; page: Page }> {
  const admin = await newUser(label);
  const page = await openAdminSession(ownerPool(), await newContext(browser), admin);
  return { admin, page };
}

function title(page: Page, name: string): Locator {
  return page.getByRole('heading', { level: 1, name, exact: true });
}

/** La sezione della pagina con il titolo <h2> dato. */
function pageSection(page: Page, heading: string): Locator {
  return page.locator('section').filter({ has: page.getByRole('heading', { level: 2, name: heading, exact: true }) });
}

/** La riga dell'elenco dei negozi con il collegamento al negozio. */
function shopListRow(page: Page, shop: TestShop): Locator {
  return page.getByRole('row').filter({ has: page.getByRole('link', { name: shop.name, exact: true }) });
}

/** La riga dell'elenco delle fatture con il numero del documento. */
function invoiceRow(page: Page, documentNumber: string): Locator {
  return page.getByRole('row').filter({ hasText: documentNumber });
}

/** Un esito riuscito di un'azione del pannello (role="status"). */
function notice(page: Page, text: string): Locator {
  return page.getByRole('status').filter({ hasText: text });
}

interface ShopColumns {
  status: string;
  closed_at: Date | null;
  reopened_at: Date | null;
  keep_until: string | null;
}

/** Stato e date del negozio, con keepUntil atteso: il giorno di Roma di closed_at più closedRetentionDays. */
async function shopColumns(shop: TestShop): Promise<ShopColumns> {
  const result = await ownerPool().query<ShopColumns>(
    `SELECT status, closed_at, reopened_at,
            to_char(((closed_at AT TIME ZONE 'Europe/Rome')
                     + make_interval(days => (SELECT (value #>> '{}')::int FROM public.platform_config
                                               WHERE key = 'closedRetentionDays')))::date, 'YYYY-MM-DD') AS keep_until
       FROM public.shops WHERE id = $1::uuid`,
    [shop.id],
  );
  return result.rows[0]!;
}

/** Cerca il negozio nell'elenco con il suo sottodominio, partendo da /negozi. */
async function searchShop(page: Page, shop: TestShop): Promise<void> {
  await page.getByLabel('Cerca un negozio', { exact: true }).fill(shop.subdomain);
  await page.getByRole('button', { name: 'Cerca', exact: true }).click();
  await page.waitForURL((url) => url.pathname === '/negozi' && url.searchParams.get('q') === shop.subdomain);
}

/** Login con email e password da /accedi di app, con `next` (come in shop-access.spec.ts). */
async function signInWithPassword(page: Page, user: TestUser, next: string): Promise<void> {
  await page.goto(`${APP}/accedi?next=${encodeURIComponent(next)}`);
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByLabel('Ricordami').setChecked(false);
  await page.getByRole('button', { name: 'Entra', exact: true }).click();
}

async function sessionRows(userId: string): Promise<number> {
  const result = await ownerPool().query('SELECT 1 FROM public."session" WHERE "userId" = $1', [userId]);
  return result.rowCount ?? 0;
}

/** Le chiavi ammesse nei dati di invoicing.sdi accodati dal pannello (07 nota (10): niente sdiInvoiceId). */
const SDI_JOB_KEYS = ['shopId', 'stripeInvoiceId', 'kind', 'refundId', 'reissue'];

test.describe('negozi nel pannello', () => {
  test('ADM-004 ADM-012 ADM-010: l’amministratore apre «Negozi» dal menu, cerca il negozio per sottodominio, apre il dettaglio con le sue fatture, lo chiude con un motivo e lo vede chiuso, poi lo riapre e lo vede in prova; il registro ha shop_closed_by_admin con il motivo e shop_reopened dell’amministratore, e il titolare riceve shop-closed (senza il motivo) e shop-reopened', async ({
    browser,
  }) => {
    const { admin, page } = await adminPage(browser, 'adm-negozi');
    const shop = await newShop('e2e-chiudi', { name: `Bottega Rossi ${RUN}` });
    const decoy = await newShop('e2e-altro', { name: `Bottega Rossi altra ${RUN}` });
    const titolare = await newUser('tit-chiudi');
    await addShopOwner(ownerPool(), shop.id, titolare.id);
    const invoice = await insertSdiInvoice(ownerPool(), {
      shopId: shop.id,
      stripeInvoiceId: `in_admt03_e2e_${RUN}_sent`,
      status: 'sent',
      providerId: `fake-admt03-e2e-${RUN}-sent`,
      issuedAt: new Date(),
    });

    await page.goto(`${ADMIN_ORIGIN}/`);
    await page.getByRole('link', { name: 'Negozi', exact: true }).click();
    await page.waitForURL(`${ADMIN_ORIGIN}/negozi`);
    await expect(title(page, 'Negozi')).toBeVisible();
    await searchShop(page, shop);
    const row = shopListRow(page, shop);
    await expect(row).toBeVisible();
    await expect(row).toContainText(shop.subdomain);
    await expect(row).toContainText('in prova');
    await expect(page.getByRole('link', { name: decoy.name, exact: true }), 'la ricerca esclude gli altri').toHaveCount(
      0,
    );

    await row.getByRole('link', { name: shop.name, exact: true }).click();
    await page.waitForURL(`${ADMIN_ORIGIN}/negozi/${shop.id}`);
    await expect(title(page, shop.name)).toBeVisible();
    await expect(pageSection(page, 'Fatture')).toContainText(invoice.documentNumber);
    await expect(page.getByRole('button', { name: 'Riapri il negozio', exact: true })).toHaveCount(0);

    // Chiusura con il motivo.
    await page.getByLabel('Motivo della chiusura', { exact: true }).fill(REASON);
    await page.getByRole('button', { name: 'Chiudi il negozio', exact: true }).click();
    await expect(notice(page, 'Negozio chiuso')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
    expect(new URL(page.url()).pathname, 'resta nel dettaglio').toBe(`/negozi/${shop.id}`);
    await expect(page.getByRole('button', { name: 'Riapri il negozio', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Chiudi il negozio', exact: true })).toHaveCount(0);
    const closed = await shopColumns(shop);
    expect(closed.status).toBe('closed');
    expect(closed.closed_at).not.toBeNull();
    expect(await shopAudit(ownerPool(), shop.id, ['shop_closed_by_admin'])).toEqual([
      expect.objectContaining({
        actor_type: 'admin',
        actor_user_id: admin.id,
        object_type: 'shop',
        after: expect.objectContaining({ reason: REASON }),
      }),
    ]);
    const closedEmails = await queuedEmails(titolare.email, 'shop-closed');
    expect(closedEmails).toHaveLength(1);
    expect(closedEmails[0]!.data).toEqual({
      shopName: shop.name,
      keepUntil: closed.keep_until,
      shopUrl: `${APP}/n/${shop.subdomain}`,
    });
    expect(JSON.stringify(closedEmails[0]), 'il motivo resta nel registro, non nell’email').not.toContain(REASON);

    await page.goto(`${ADMIN_ORIGIN}/negozi?q=${encodeURIComponent(shop.subdomain)}`);
    await expect(shopListRow(page, shop)).toContainText('chiuso');
    await expect(shopListRow(page, shop)).not.toContainText('in prova');

    // Riapertura.
    await page.goto(`${ADMIN_ORIGIN}/negozi/${shop.id}`);
    await page.getByRole('button', { name: 'Riapri il negozio', exact: true }).click();
    await expect(notice(page, 'Negozio riaperto')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
    await expect(page.getByRole('button', { name: 'Chiudi il negozio', exact: true })).toBeVisible();
    const reopened = await shopColumns(shop);
    expect(reopened).toMatchObject({ status: 'trial', closed_at: null });
    expect(reopened.reopened_at).not.toBeNull();
    expect(await shopAudit(ownerPool(), shop.id, ['shop_closed_by_admin', 'shop_reopened'])).toEqual([
      expect.objectContaining({ action: 'shop_closed_by_admin', actor_type: 'admin', actor_user_id: admin.id }),
      expect.objectContaining({
        action: 'shop_reopened',
        actor_type: 'admin',
        actor_user_id: admin.id,
        object_type: 'shop',
      }),
    ]);
    const reopenedEmails = await queuedEmails(titolare.email, 'shop-reopened');
    expect(reopenedEmails.map((email) => email.data)).toEqual([
      { shopName: shop.name, shopUrl: `${APP}/n/${shop.subdomain}` },
    ]);

    await page.goto(`${ADMIN_ORIGIN}/negozi?q=${encodeURIComponent(shop.subdomain)}`);
    await expect(shopListRow(page, shop)).toContainText('in prova');
    await expect(shopListRow(page, shop)).not.toContainText('chiuso');
  });
});

test.describe('fatture nel pannello', () => {
  test('ADM-014 ADM-010: in «Fatture» il filtro error mostra la riga con «Ritenta» e senza «Riemetti», il filtro rejected la riga con «Riemetti» e senza «Ritenta»; «Ritenta» accoda invoicing.sdi con i dati della riga e scrive sdi_invoice_retry_requested, «Riemetti» accoda con reissue: true e scrive sdi_invoice_reissue_requested; la riga rejected resta nell’elenco', async ({
    browser,
  }) => {
    const { admin, page } = await adminPage(browser, 'adm-fatture');
    const shop = await newShop('e2e-fatture', { name: `Bottega Fatture ${RUN}` });
    const errorInvoiceId = `in_admt03_e2e_${RUN}_err`;
    const rejectedInvoiceId = `in_admt03_e2e_${RUN}_rej`;
    stripeInvoiceIds.push(errorInvoiceId, rejectedInvoiceId);
    const errorRow = await insertSdiInvoice(ownerPool(), {
      shopId: shop.id,
      stripeInvoiceId: errorInvoiceId,
      status: 'error',
      error: 'http_503',
    });
    const rejectedRow = await insertSdiInvoice(ownerPool(), {
      shopId: shop.id,
      stripeInvoiceId: rejectedInvoiceId,
      status: 'rejected',
      providerId: `fake-admt03-e2e-${RUN}-rej`,
      error: 'rejected',
      issuedAt: new Date(),
    });

    await page.goto(`${ADMIN_ORIGIN}/`);
    await page.getByRole('link', { name: 'Fatture', exact: true }).click();
    await page.waitForURL(`${ADMIN_ORIGIN}/fatture`);
    await expect(title(page, 'Fatture')).toBeVisible();

    // Filtro error: «Ritenta», non «Riemetti».
    await page.getByLabel('Stato', { exact: true }).selectOption('error');
    await page.getByRole('button', { name: 'Filtra', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/fatture' && url.searchParams.get('stato') === 'error');
    const failed = invoiceRow(page, errorRow.documentNumber);
    await expect(failed).toBeVisible();
    await expect(failed).toContainText(shop.name);
    await expect(failed).toContainText('http_503');
    await expect(failed.getByRole('button', { name: 'Ritenta', exact: true })).toBeVisible();
    await expect(failed.getByRole('button', { name: 'Riemetti', exact: true })).toHaveCount(0);
    await expect(invoiceRow(page, rejectedRow.documentNumber), 'il filtro esclude la rejected').toHaveCount(0);

    await failed.getByRole('button', { name: 'Ritenta', exact: true }).click();
    await expect(notice(page, 'Nuovo invio accodato')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
    const retryJobs = await queuedJobs('invoicing.sdi', 'stripeInvoiceId', errorInvoiceId);
    expect(retryJobs).toHaveLength(1);
    expect(retryJobs[0]).toMatchObject({ shopId: shop.id, stripeInvoiceId: errorInvoiceId, kind: 'invoice' });
    expect(retryJobs[0]!.refundId ?? null).toBeNull();
    expect(retryJobs[0]!.reissue ?? false, '«Ritenta» non riemette').toBe(false);
    expect(Object.keys(retryJobs[0]!).filter((key) => !SDI_JOB_KEYS.includes(key))).toEqual([]);
    const retryAudit = await shopAudit(ownerPool(), shop.id, ['sdi_invoice_retry_requested']);
    expect(retryAudit).toEqual([
      expect.objectContaining({
        actor_type: 'admin',
        actor_user_id: admin.id,
        object_type: 'sdi_invoice',
        object_id: errorRow.id,
        after: expect.objectContaining({ kind: 'invoice', stripeInvoiceId: errorInvoiceId }),
      }),
    ]);
    expect(retryAudit[0]!.user_agent, 'con lo user agent della richiesta').not.toBeNull();

    // Filtro rejected: «Riemetti», non «Ritenta».
    await page.getByLabel('Stato', { exact: true }).selectOption('rejected');
    await page.getByRole('button', { name: 'Filtra', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/fatture' && url.searchParams.get('stato') === 'rejected');
    const rejected = invoiceRow(page, rejectedRow.documentNumber);
    await expect(rejected).toBeVisible();
    await expect(rejected).toContainText(shop.name);
    await expect(rejected.getByRole('button', { name: 'Riemetti', exact: true })).toBeVisible();
    await expect(rejected.getByRole('button', { name: 'Ritenta', exact: true })).toHaveCount(0);
    await expect(invoiceRow(page, errorRow.documentNumber), 'il filtro esclude la riga error').toHaveCount(0);

    await rejected.getByRole('button', { name: 'Riemetti', exact: true }).click();
    await expect(notice(page, 'Riemissione accodata')).toBeVisible({ timeout: BOUNDARY_TIMEOUT });
    const reissueJobs = await queuedJobs('invoicing.sdi', 'stripeInvoiceId', rejectedInvoiceId);
    expect(reissueJobs).toHaveLength(1);
    expect(reissueJobs[0]).toMatchObject({
      shopId: shop.id,
      stripeInvoiceId: rejectedInvoiceId,
      kind: 'invoice',
      reissue: true,
    });
    expect(reissueJobs[0]!.refundId ?? null).toBeNull();
    expect(Object.keys(reissueJobs[0]!).filter((key) => !SDI_JOB_KEYS.includes(key))).toEqual([]);
    expect(await shopAudit(ownerPool(), shop.id, ['sdi_invoice_reissue_requested'])).toEqual([
      expect.objectContaining({
        actor_type: 'admin',
        actor_user_id: admin.id,
        object_type: 'sdi_invoice',
        object_id: rejectedRow.id,
        after: expect.objectContaining({ kind: 'invoice', stripeInvoiceId: rejectedInvoiceId }),
      }),
    ]);
    // Il lavoro non è ancora girato: la riga rejected resta com'è e nell'elenco con il filtro rejected.
    await expect(invoiceRow(page, rejectedRow.documentNumber)).toBeVisible();
    const stored = await ownerPool().query<{ status: string }>(
      'SELECT status FROM public.sdi_invoices WHERE shop_id = $1::uuid ORDER BY created_at, id',
      [shop.id],
    );
    expect(stored.rows.map((item) => item.status)).toEqual(['error', 'rejected']);
  });
});

test.describe('attività del negozio (ADM-013)', () => {
  test('ADM-013: il titolare che entra su app, apre /n/<slug> ed esce con «Esci» scrive last_activity_at anche se la sua sessione non c’è più; shops_close_inactive_trials poi azzera l’avviso di 8 giorni fa invece di chiudere il negozio, mentre chiude un negozio uguale senza accessi', async ({
    browser,
  }) => {
    const titolare = await newUser('tit-attivo');
    const shop = await newShop('e2e-attivo');
    const idle = await newShop('e2e-fermo');
    await addShopOwner(ownerPool(), shop.id, titolare.id);
    // Due negozi uguali: inattivi da 70 giorni, avvisati 8 giorni fa (00 §5: il tempo si sposta retrodatando).
    await ownerPool().query(
      `UPDATE public.shops
          SET created_at = now() - interval '70 days', last_activity_at = now() - interval '70 days',
              trial_inactivity_warned_at = now() - interval '8 days'
        WHERE id = ANY($1::uuid[])`,
      [[shop.id, idle.id]],
    );

    const context = await newContext(browser);
    const page = await context.newPage();
    // Con la sola password il titolare arriva all'attivazione (ACC-003); poi la sessione diventa forte e recente.
    await signInWithPassword(page, titolare, `/n/${shop.subdomain}`);
    await page.waitForURL((url) => url.pathname === '/attiva-accesso');
    const cookie = (await context.cookies(APP)).find((entry) => entry.name === SESSION_COOKIE);
    expect(cookie, 'cookie di sessione').toBeDefined();
    await strengthenSession(ownerPool(), sessionTokenFromCookieValue(cookie!.value));
    await page.goto(`${APP}/n/${shop.subdomain}`);
    await expect(title(page, shop.name)).toBeVisible();

    // «Esci» della sessione corrente, dalla pagina Sicurezza.
    await page.goto(`${APP}/sicurezza`);
    await page
      .getByRole('region', { name: 'Sessioni attive' })
      .getByRole('listitem')
      .filter({ hasText: /questa sessione/i })
      .getByRole('button', { name: 'Esci', exact: true })
      .click();
    await page.waitForURL((url) => url.pathname === '/accedi');
    await expect.poll(() => sessionRows(titolare.id), { message: '«Esci» chiude la sessione' }).toBe(0);

    const activity = await ownerPool().query<{ recent: boolean }>(
      `SELECT last_activity_at > now() - interval '10 minutes' AS recent FROM public.shops WHERE id = $1::uuid`,
      [shop.id],
    );
    expect(activity.rows[0]?.recent, 'last_activity_at scritta dall’accesso, e rimasta dopo l’uscita').toBe(true);

    // shops_close_inactive_trials tratta tutti i negozi del database: la chiamata sta in una transazione del
    // proprietario (anche proprietario della funzione) che si annulla sempre, e si guardano solo i due negozi.
    const client = await ownerPool().connect();
    try {
      await client.query('BEGIN');
      const rows = await client.query<{ shop_id: string; action: string }>(
        'SELECT shop_id::text AS shop_id, action FROM public.shops_close_inactive_trials(60)',
      );
      const own = rows.rows.filter((row) => row.shop_id === shop.id || row.shop_id === idle.id);
      expect(own, 'chiuso solo il negozio senza accessi').toEqual([{ shop_id: idle.id, action: 'closed' }]);
      const states = await client.query<{ id: string; status: string; warned: Date | null }>(
        `SELECT id::text AS id, status, trial_inactivity_warned_at AS warned FROM public.shops
          WHERE id = ANY($1::uuid[]) ORDER BY id`,
        [[shop.id, idle.id]],
      );
      const byId = Object.fromEntries(states.rows.map((row) => [row.id, row]));
      expect(byId[shop.id], 'avviso azzerato, negozio aperto').toMatchObject({ status: 'trial', warned: null });
      expect(byId[idle.id]?.status).toBe('closed');
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });
});

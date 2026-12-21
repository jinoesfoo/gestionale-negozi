// Il controllo dei moduli sul database vero (04 MOD-003, MOD-004, MOD-005, MOD-006 e §Funzioni; 03 ACC-010; piano di
// MOD-T03, note (3)-(9), e decisioni dell'utente del 7/12/2026: MOD-004 con un test di integrazione invece di un e2e,
// nel menu i moduli attivi e attivi in passato). Le prove passano dai wrapper veri di src/modules/access.tsx, usati qui
// con handler di prova scritti in questo file e mai sotto src/app/ (come le route e le pagine di prova di ACC-T05):
// - moduleRoute(code, handler): la route di un modulo, chiamata con una Request che porta Host, cookie e gli altri
//   header e con `{ params: Promise<{ slug }> }`; un ruolo fuori da `roles` riceve 403 ACCESS_DENIED, una scrittura
//   (metodo diverso da GET, HEAD e OPTIONS) di un modulo non scrivibile 403 MODULE_INACTIVE, altrimenti l'handler
//   riceve { ctx, module, params } e qui risponde 200 con il ruolo e lo stato del modulo;
// - modulePage(code, page): la pagina di un modulo, eseguita dentro una richiesta di prova (next/headers sostituito con
//   vi.mock: gli header stanno in un AsyncLocalStorage del test) e disegnata con renderToStaticMarkup; un ruolo fuori da
//   `roles` riceve forbidden() (403); con il modulo non attivo sopra la pagina c'è la pagina «modulo non attivo»;
// - moduleAction(code, action): l'azione di un modulo, con lo slug come primo argomento (lo lega la pagina con bind);
//   un ruolo fuori da `roles` riceve forbidden(), un modulo non scrivibile l'esito { ok: false, code:
//   'MODULE_INACTIVE', message } senza eseguire l'azione.
// next/navigation è quello vero, con __NEXT_EXPERIMENTAL_AUTH_INTERRUPTS impostata come la imposta il build con
// experimental.authInterrupts; gli esiti si leggono con gli aiuti di Next. Il modulo di prova del 403 è il manifest vero
// di `magazzino` (roles owner e manager, MOD-T01): un manifest di prova nel registro finirebbe nella tabella `modules`
// di produzione. Negozi propri con sottodominio casuale (tests/fixtures/shops.ts), cancellati per id alla fine; le
// righe di shop_modules e lo stato `suspended` li scrive il proprietario (tests/fixtures/shop-modules.ts), con gli
// omaggi (`gift`) in corso o finiti e nessuna prova (`trial`). Il file importa src/modules/access.tsx, che nasce in fase
// codice: finché manca, fallisce al caricamento.

import { getRedirectStatusCodeFromError, getURLFromRedirectError } from 'next/dist/client/components/redirect';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import {
  getAccessFallbackHTTPStatus,
  isHTTPAccessFallbackError,
} from 'next/dist/client/components/http-access-fallback/http-access-fallback';
import { Client } from 'pg';
import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import ShopLayout from '@/app/x-gestione/[slug]/layout';
import {
  hasModule,
  ModuleInactiveError,
  moduleAction,
  modulePage,
  moduleRoute,
  moduleState,
  requireModule,
} from '@/modules/access';
import { manifest as magazzino } from '@/modules/magazzino/manifest';
import { resolveShopAccess, type ShopAccessCtx } from '@/server/auth/access';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { bodyOf, changeSession, deleteQueuedEmails, signIn } from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { grantTestModule, moduleRowCount, setOpenShopStatus } from '../../fixtures/shop-modules';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  shopAudit,
  type TestShop,
} from '../../fixtures/shops';

// Gli header della richiesta in corso, per next/headers (come in shop-access.test.ts).
const requestStore = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  return new AsyncLocalStorage<Headers>();
});

vi.mock('next/headers', () => ({
  headers: async () => {
    const current = requestStore.getStore();
    if (current === undefined) throw new Error('headers() fuori dalla richiesta di prova');
    return current;
  },
}));

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const createdShopIds: string[] = [];

const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const CLIENT_IP = '198.51.100.31';
const DAY_SECONDS = 24 * 60 * 60;

// Le frasi della pagina «modulo non attivo» (piano, nota (6)).
const NOT_ACTIVE = 'Il modulo non è attivo in questo negozio.';
const ACTIVATE = 'Attiva il modulo';
const ASK_OWNER = 'Per attivarlo rivolgiti al titolare del negozio.';
const READ_ONLY_DATA = 'I dati restano consultabili qui sotto in sola lettura.';

/** Le chiamate degli handler di prova, per provare che un rifiuto non li esegue. */
const executed: string[] = [];

type Role = 'owner' | 'manager' | 'accountant';

interface Person {
  user: TestUser;
  /** La coppia `__Host-ba.session_token=<valore firmato>` di una sessione di app. */
  cookie: string;
}

let ownerPerson: Person;
let managerPerson: Person;
let accountantPerson: Person;
let outsiderPerson: Person;

/** Negozio senza righe di shop_modules: magazzino mai attivato. */
let shopNever: TestShop;
/** Negozio con un omaggio di magazzino in corso. */
let shopActive: TestShop;
/** Negozio con un omaggio di magazzino finito ieri. */
let shopExpired: TestShop;
/** Negozio `suspended` con un omaggio in corso di magazzino e uno di cassa. */
let shopSuspended: TestShop;

const people = (): Readonly<Record<Role, Person>> => ({
  owner: ownerPerson,
  manager: managerPerson,
  accountant: accountantPerson,
});

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

async function newShop(label: string): Promise<TestShop> {
  const shop = await createTestShop(owner(), label);
  createdShopIds.push(shop.id);
  return shop;
}

/** Un utente con una sessione di app: password, oppure resa passkey (il titolare, ACC-003). */
async function person(label: string, kind: 'password' | 'passkey'): Promise<Person> {
  const user = await newUser(label);
  const { cookie } = await signIn(user);
  if (kind === 'passkey') await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 0 });
  return { user, cookie };
}

/** Il titolare, il responsabile e il contabile nel negozio (l'estraneo resta fuori). */
async function staff(shop: TestShop): Promise<void> {
  await addShopOwner(owner(), shop.id, ownerPerson.user.id);
  await addShopMember(owner(), shop.id, managerPerson.user.id, 'manager');
  await addShopMember(owner(), shop.id, accountantPerson.user.id, 'accountant');
}

beforeAll(async () => {
  // Fuori dal build di Next forbidden() lancia l'errore «experimental» se manca questa variabile.
  vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
  ownerPerson = await person('mod-titolare', 'passkey');
  managerPerson = await person('mod-respons', 'password');
  accountantPerson = await person('mod-contab', 'password');
  outsiderPerson = await person('mod-estraneo', 'password');

  shopNever = await newShop('mod-nessuno');
  shopActive = await newShop('mod-omaggio');
  shopExpired = await newShop('mod-scaduto');
  shopSuspended = await newShop('mod-sospeso');
  for (const shop of [shopNever, shopActive, shopExpired, shopSuspended]) await staff(shop);

  await grantTestModule(owner(), shopActive.id, 'magazzino');
  await grantTestModule(owner(), shopExpired.id, 'magazzino', {
    startedSecondsAgo: 2 * DAY_SECONDS,
    endsInSeconds: -DAY_SECONDS,
  });
  await grantTestModule(owner(), shopSuspended.id, 'magazzino');
  await grantTestModule(owner(), shopSuspended.id, 'cassa');
  await setOpenShopStatus(owner(), shopSuspended.id, 'suspended');
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  // Membership, righe di audit_log e di shop_modules seguono in cascata; poi gli utenti.
  await deleteTestShops(owner(), createdShopIds);
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

// --- Handler di prova, definiti con i wrapper veri ---

const routeHandler =
  (code: string) =>
  async (request: Request, { ctx, module }: { ctx: ShopAccessCtx; module: unknown }): Promise<Response> => {
    executed.push(`route:${code}:${request.method}:${ctx.role}`);
    return Response.json({ ok: true, role: ctx.role, module });
  };

const magazzinoRoute = moduleRoute('magazzino', routeHandler('magazzino'));
const cassaRoute = moduleRoute('cassa', routeHandler('cassa'));
const reportRoute = moduleRoute('report', routeHandler('report'));

const magazzinoPage = modulePage('magazzino', async ({ ctx, module }) =>
  createElement(
    'p',
    { id: 'contenuto' },
    `Contenuto per ${ctx.role}, ${module.writable ? 'scrivibile' : 'sola lettura'}`,
  ),
);

const saveMagazzino = moduleAction('magazzino', async (ctx: ShopAccessCtx, value: string) => {
  executed.push(`action:magazzino:${value}:${ctx.role}`);
  return { ok: true as const, role: ctx.role, value };
});

// --- Richieste ---

/** Gli header della richiesta: Host di app, il cookie se c'è, user-agent e IP. */
function requestHeaders(cookie?: string): Headers {
  const headers = new Headers({ 'user-agent': USER_AGENT, 'x-forwarded-for': CLIENT_IP });
  headers.set('host', APP_HOST);
  if (cookie !== undefined) headers.set('cookie', cookie);
  return headers;
}

type RouteFn = (request: Request, context: { params: Promise<{ slug: string }> }) => Promise<Response>;

interface RouteOutcome {
  status: number;
  body: Record<string, unknown> | null;
}

/** Stato e corpo della route del modulo per /n/<slug>/<modulo>/api/prova, con il metodo dato. */
async function callRoute(route: RouteFn, slug: string, method: 'GET' | 'POST', cookie?: string): Promise<RouteOutcome> {
  const request = new Request(`http://${APP_HOST}/n/${slug}/modulo/api/prova`, {
    method,
    headers: requestHeaders(cookie),
    ...(method === 'POST' ? { body: '{}' } : {}),
  });
  const response = await route(request, { params: Promise.resolve({ slug }) });
  return { status: response.status, body: await bodyOf(response) };
}

type Thrown = { kind: 'redirect'; url: string; status: number } | { kind: 'http'; status: number };

/** Il rimando o lo stato di notFound() e forbidden(), letti con gli aiuti di Next; ogni altro errore risale. */
function thrownOutcome(error: unknown): Thrown {
  if (isRedirectError(error)) {
    return { kind: 'redirect', url: getURLFromRedirectError(error), status: getRedirectStatusCodeFromError(error) };
  }
  if (isHTTPAccessFallbackError(error)) return { kind: 'http', status: getAccessFallbackHTTPStatus(error) };
  throw error;
}

type PageOutcome = { kind: 'rendered'; html: string } | Thrown;

/** La pagina di prova del modulo dentro la richiesta data: l'HTML disegnato, oppure il rimando o lo stato. */
async function openPage(slug: string, cookie?: string): Promise<PageOutcome> {
  return requestStore.run(requestHeaders(cookie), async (): Promise<PageOutcome> => {
    try {
      const node: ReactNode = await magazzinoPage({
        params: Promise.resolve({ slug }),
        searchParams: Promise.resolve({}),
      });
      return { kind: 'rendered', html: renderToStaticMarkup(createElement(Fragment, null, node)) };
    } catch (error) {
      return thrownOutcome(error);
    }
  });
}

type ActionOutcome = { kind: 'returned'; value: unknown } | Thrown;

/** L'azione di prova del modulo dentro la richiesta data, con lo slug legato come primo argomento. */
async function runAction(slug: string, cookie?: string): Promise<ActionOutcome> {
  return requestStore.run(requestHeaders(cookie), async (): Promise<ActionOutcome> => {
    try {
      return { kind: 'returned', value: await saveMagazzino(slug, 'carico-1') };
    } catch (error) {
      return thrownOutcome(error);
    }
  });
}

/** Il layout vero del gestionale dentro la richiesta data, disegnato con un figlio di prova. */
async function openLayout(slug: string, cookie?: string): Promise<string> {
  return requestStore.run(requestHeaders(cookie), async () => {
    const node: ReactNode = await ShopLayout({
      children: createElement('p', null, 'Contenuto della pagina'),
      params: Promise.resolve({ slug }),
    });
    return renderToStaticMarkup(createElement(Fragment, null, node));
  });
}

/** Il contesto della richiesta con resolveShopAccess, per le funzioni che lo ricevono. */
async function contextOf(shop: TestShop, who: Person): Promise<ShopAccessCtx> {
  const result = await resolveShopAccess(requestHeaders(who.cookie), shop.subdomain);
  if (!result.ok) throw new Error(`Accesso di prova rifiutato: ${result.denial}`);
  return result.ctx;
}

// --- Esiti attesi ---

/** La risposta di un rifiuto della route: lo stato e { code, message }, con un messaggio non vuoto. */
function refused(status: number, code: string): RouteOutcome {
  return { status, body: { code, message: expect.stringMatching(/\S/) } };
}

const NOT_FOUND = refused(404, 'NOT_FOUND');
const ACCESS_DENIED = refused(403, 'ACCESS_DENIED');
const MODULE_INACTIVE = refused(403, 'MODULE_INACTIVE');
const FORBIDDEN: Thrown = { kind: 'http', status: 403 };
const PAGE_NOT_FOUND: Thrown = { kind: 'http', status: 404 };
const INACTIVE_RESULT = {
  kind: 'returned',
  value: { ok: false, code: 'MODULE_INACTIVE', message: expect.stringMatching(/\S/) },
};

const state = (active: boolean, writable: boolean, had: boolean) => ({ active, writable, hadModule: had });

function entered(role: Role, module: ReturnType<typeof state>): RouteOutcome {
  return { status: 200, body: { ok: true, role, module } };
}

/** Le righe access_denied del negozio per il modulo, scritte dall'utente. */
async function moduleDenials(shop: TestShop, who: Person, code = 'magazzino') {
  const rows = await shopAudit(owner(), shop.id, ['access_denied']);
  return rows.filter(
    (row) => row.object_type === 'module' && row.object_id === code && row.actor_user_id === who.user.id,
  );
}

/** Le righe access_denied del negozio scritte dall'utente, di qualunque oggetto. */
async function allDenials(shop: TestShop, who: Person) {
  const rows = await shopAudit(owner(), shop.id, ['access_denied']);
  return rows.filter((row) => row.actor_user_id === who.user.id);
}

const DENIAL_ROW = (who: Person, role: Role) =>
  expect.objectContaining({
    action: 'access_denied',
    actor_type: 'user',
    actor_user_id: who.user.id,
    object_type: 'module',
    object_id: 'magazzino',
    after: expect.objectContaining({ role }),
    ip: CLIENT_IP,
    user_agent: USER_AGENT,
  });

// --- Spia sulle query ---

interface SqlCall {
  text: string;
}

type QueryMethod = (this: Client, ...args: unknown[]) => unknown;

/** Il testo di una chiamata di pg.Client.prototype.query: (testo, …) o ({ text }, …). */
function sqlTextOf(args: readonly unknown[]): string {
  const [first] = args;
  if (typeof first === 'string') return first;
  const config = typeof first === 'object' && first !== null ? (first as { text?: unknown }) : {};
  return typeof config.text === 'string' ? config.text : '';
}

/** Esegue `run` registrando il testo di ogni query del processo; lo spy si chiude alla fine. */
async function withSqlLog<T>(run: () => Promise<T>): Promise<{ result: T; calls: SqlCall[] }> {
  const original = Client.prototype.query as unknown as QueryMethod;
  const calls: SqlCall[] = [];
  const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: unknown[]) {
    calls.push({ text: sqlTextOf(args) });
    return original.apply(this, args);
  } as never);
  try {
    return { result: await run(), calls };
  } finally {
    if (Object.is(Client.prototype.query, spy)) spy.mockRestore();
  }
}

const shopModuleReads = (calls: readonly SqlCall[]) => calls.filter((call) => call.text.includes('shop_modules'));

// --- Prove ---

describe('MOD-003: il ruolo del manifest decide pagine, route e azioni del modulo', () => {
  it('MOD-003: il contabile, membro attivo, riceve 403 ACCESS_DENIED dalla route di magazzino (roles owner e manager), in lettura e in scrittura, con una riga access_denied del modulo per richiesta', async () => {
    const before = (await moduleDenials(shopActive, accountantPerson)).length;
    executed.length = 0;
    expect(await callRoute(magazzinoRoute, shopActive.subdomain, 'GET', accountantPerson.cookie)).toEqual(
      ACCESS_DENIED,
    );
    expect(await callRoute(magazzinoRoute, shopActive.subdomain, 'POST', accountantPerson.cookie)).toEqual(
      ACCESS_DENIED,
    );
    expect(executed).toEqual([]);
    const rows = await moduleDenials(shopActive, accountantPerson);
    expect(rows).toHaveLength(before + 2);
    expect(rows.slice(before)).toEqual([
      DENIAL_ROW(accountantPerson, 'accountant'),
      DENIAL_ROW(accountantPerson, 'accountant'),
    ]);
  });

  it('MOD-003: il contabile riceve forbidden() (403) dalla pagina di magazzino, con la riga access_denied del modulo', async () => {
    const before = (await moduleDenials(shopActive, accountantPerson)).length;
    expect(await openPage(shopActive.subdomain, accountantPerson.cookie)).toEqual(FORBIDDEN);
    const rows = await moduleDenials(shopActive, accountantPerson);
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toEqual(DENIAL_ROW(accountantPerson, 'accountant'));
  });

  it("MOD-003: il contabile riceve forbidden() (403) dall'azione di magazzino, con la riga access_denied del modulo, e l'azione non si esegue", async () => {
    const before = (await moduleDenials(shopActive, accountantPerson)).length;
    executed.length = 0;
    expect(await runAction(shopActive.subdomain, accountantPerson.cookie)).toEqual(FORBIDDEN);
    expect(executed).toEqual([]);
    const rows = await moduleDenials(shopActive, accountantPerson);
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toEqual(DENIAL_ROW(accountantPerson, 'accountant'));
  });

  it('MOD-003: il titolare e il responsabile, elencati, arrivano al controllo di requireModule: senza righe la scrittura risponde 403 MODULE_INACTIVE e la lettura arriva all’handler, senza righe access_denied', async () => {
    for (const role of ['owner', 'manager'] as const) {
      const who = people()[role];
      executed.length = 0;
      expect(await callRoute(magazzinoRoute, shopNever.subdomain, 'POST', who.cookie), role).toEqual(MODULE_INACTIVE);
      expect(executed, role).toEqual([]);
      expect(await callRoute(magazzinoRoute, shopNever.subdomain, 'GET', who.cookie), role).toEqual(
        entered(role, state(false, false, false)),
      );
      expect(executed, role).toEqual([`route:magazzino:GET:${role}`]);
      expect(await allDenials(shopNever, who), role).toEqual([]);
    }
  });

  it('MOD-003: un modulo che elenca accountant (report) lascia passare il contabile', async () => {
    expect(await callRoute(reportRoute, shopNever.subdomain, 'GET', accountantPerson.cookie)).toEqual(
      entered('accountant', state(false, false, false)),
    );
  });

  it('MOD-003: chi non è membro riceve 404 dalla route e notFound() dalla pagina e dall’azione, prima del controllo del ruolo e senza righe access_denied', async () => {
    executed.length = 0;
    expect(await callRoute(magazzinoRoute, shopActive.subdomain, 'GET', outsiderPerson.cookie)).toEqual(NOT_FOUND);
    expect(await callRoute(magazzinoRoute, shopActive.subdomain, 'POST', outsiderPerson.cookie)).toEqual(NOT_FOUND);
    expect(await openPage(shopActive.subdomain, outsiderPerson.cookie)).toEqual(PAGE_NOT_FOUND);
    expect(await runAction(shopActive.subdomain, outsiderPerson.cookie)).toEqual(PAGE_NOT_FOUND);
    expect(executed).toEqual([]);
    expect(await allDenials(shopActive, outsiderPerson)).toEqual([]);
  });

  it('MOD-003: senza sessione la route risponde 404 e la pagina e l’azione rimandano al login del negozio', async () => {
    const login = { kind: 'redirect', url: `/accedi?next=${encodeURIComponent(`/n/${shopActive.subdomain}`)}` };
    expect(await callRoute(magazzinoRoute, shopActive.subdomain, 'GET')).toEqual(NOT_FOUND);
    expect(await openPage(shopActive.subdomain)).toEqual(expect.objectContaining(login));
    expect(await runAction(shopActive.subdomain)).toEqual(expect.objectContaining(login));
  });

  it('MOD-003: un codice che non è nel registro fa fallire la creazione di ciascun wrapper', () => {
    expect(() => moduleRoute('modulo_sconosciuto', routeHandler('x'))).toThrow();
    expect(() => modulePage('modulo_sconosciuto', async () => null)).toThrow();
    expect(() => moduleAction('modulo_sconosciuto', async () => null)).toThrow();
  });

  it('MOD-003: hasModule e moduleState leggono le righe del negozio una volta per contesto', async () => {
    const ctx = await contextOf(shopActive, ownerPerson);
    const first = await withSqlLog(async () => [
      await moduleState(ctx, 'magazzino'),
      await hasModule(ctx, 'magazzino'),
      await hasModule(ctx, 'cassa'),
      await moduleState(ctx, 'cassa'),
    ]);
    expect(first.result).toEqual([state(true, true, true), true, false, state(false, false, false)]);
    expect(shopModuleReads(first.calls)).toHaveLength(1);

    const other = await contextOf(shopActive, ownerPerson);
    const second = await withSqlLog(() => hasModule(other, 'magazzino'));
    expect(second.result).toBe(true);
    expect(shopModuleReads(second.calls)).toHaveLength(1);
  });
});

describe('MOD-004: la pagina «modulo non attivo» e le scritture di un modulo non attivo', () => {
  it('MOD-004: al titolare la pagina di un modulo mai attivato mostra in alto nome, descrizione e il collegamento «Attiva il modulo» alla pagina Abbonamento, e sotto la pagina in sola lettura', async () => {
    const outcome = await openPage(shopNever.subdomain, ownerPerson.cookie);
    expect(outcome.kind).toBe('rendered');
    const html = outcome.kind === 'rendered' ? outcome.html : '';
    expect(html).toContain(magazzino.name);
    expect(html).toContain(magazzino.description);
    expect(html).toContain(NOT_ACTIVE);
    expect(html).toMatch(new RegExp(`<a[^>]*href="/n/${shopNever.subdomain}/abbonamento"[^>]*>${ACTIVATE}</a>`));
    expect(html).not.toContain(ASK_OWNER);
    expect(html).not.toContain(READ_ONLY_DATA);
    expect(html).toContain('Contenuto per owner, sola lettura');
    expect(html.indexOf(NOT_ACTIVE)).toBeLessThan(html.indexOf('Contenuto per owner'));
  });

  it('MOD-004: al responsabile la stessa pagina mostra la descrizione e l’invito a rivolgersi al titolare, senza il collegamento per attivare', async () => {
    const outcome = await openPage(shopNever.subdomain, managerPerson.cookie);
    expect(outcome.kind).toBe('rendered');
    const html = outcome.kind === 'rendered' ? outcome.html : '';
    expect(html).toContain(magazzino.description);
    expect(html).toContain(NOT_ACTIVE);
    expect(html).toContain(ASK_OWNER);
    expect(html).not.toContain(ACTIVATE);
    expect(html).not.toContain('/abbonamento');
    expect(html).toContain('Contenuto per manager, sola lettura');
  });

  it('MOD-004: con il modulo attivo la pagina non mostra l’avviso e riceve il modulo scrivibile', async () => {
    const outcome = await openPage(shopActive.subdomain, ownerPerson.cookie);
    expect(outcome.kind).toBe('rendered');
    const html = outcome.kind === 'rendered' ? outcome.html : '';
    expect(html).not.toContain(NOT_ACTIVE);
    expect(html).not.toContain(ACTIVATE);
    expect(html).toContain('Contenuto per owner, scrivibile');
  });

  it('MOD-004: le scritture della route di un modulo non attivo rispondono 403 MODULE_INACTIVE senza eseguire l’handler; con il modulo attivo arrivano all’handler', async () => {
    executed.length = 0;
    expect(await callRoute(magazzinoRoute, shopNever.subdomain, 'POST', ownerPerson.cookie)).toEqual(MODULE_INACTIVE);
    expect(executed).toEqual([]);
    expect(await callRoute(magazzinoRoute, shopActive.subdomain, 'POST', ownerPerson.cookie)).toEqual(
      entered('owner', state(true, true, true)),
    );
    expect(executed).toEqual(['route:magazzino:POST:owner']);
  });

  it('MOD-004: l’azione di un modulo non attivo restituisce l’esito MODULE_INACTIVE senza eseguirsi; con il modulo attivo si esegue', async () => {
    executed.length = 0;
    expect(await runAction(shopNever.subdomain, ownerPerson.cookie)).toEqual(INACTIVE_RESULT);
    expect(executed).toEqual([]);
    expect(await runAction(shopActive.subdomain, ownerPerson.cookie)).toEqual({
      kind: 'returned',
      value: { ok: true, role: 'owner', value: 'carico-1' },
    });
    expect(executed).toEqual(['action:magazzino:carico-1:owner']);
  });

  it('MOD-004: requireModule con write lancia ModuleInactiveError per un modulo non scrivibile; senza write restituisce lo stato senza lanciare', async () => {
    const never = await contextOf(shopNever, ownerPerson);
    await expect(requireModule(never, 'magazzino', { write: true })).rejects.toBeInstanceOf(ModuleInactiveError);
    await expect(requireModule(never, 'magazzino', { write: false })).resolves.toEqual(state(false, false, false));
    const active = await contextOf(shopActive, ownerPerson);
    await expect(requireModule(active, 'magazzino', { write: true })).resolves.toEqual(state(true, true, true));
  });
});

describe('MOD-005: un modulo disattivato resta leggibile e rifiuta le scritture', () => {
  it('MOD-005: con l’omaggio finito la lettura della route risponde 200 e la scrittura 403 MODULE_INACTIVE', async () => {
    expect(await callRoute(magazzinoRoute, shopExpired.subdomain, 'GET', managerPerson.cookie)).toEqual(
      entered('manager', state(false, false, true)),
    );
    expect(await callRoute(magazzinoRoute, shopExpired.subdomain, 'POST', managerPerson.cookie)).toEqual(
      MODULE_INACTIVE,
    );
  });

  it('MOD-005: la pagina mostra l’avviso del modulo non attivo con la frase dei dati in sola lettura, e sotto i dati', async () => {
    const outcome = await openPage(shopExpired.subdomain, ownerPerson.cookie);
    expect(outcome.kind).toBe('rendered');
    const html = outcome.kind === 'rendered' ? outcome.html : '';
    expect(html).toContain(NOT_ACTIVE);
    expect(html).toContain(READ_ONLY_DATA);
    expect(html).toContain('Contenuto per owner, sola lettura');
  });

  it('MOD-005: l’azione restituisce MODULE_INACTIVE e la riga di shop_modules resta', async () => {
    executed.length = 0;
    expect(await runAction(shopExpired.subdomain, ownerPerson.cookie)).toEqual(INACTIVE_RESULT);
    expect(executed).toEqual([]);
    expect(await moduleRowCount(owner(), shopExpired.id, 'magazzino')).toBe(1);
  });
});

describe('MOD-006: in un negozio sospeso si scrive solo nei moduli di platform.suspendedWritableModules', () => {
  it('MOD-006: magazzino resta leggibile ma le scritture rispondono 403 MODULE_INACTIVE; cassa si scrive', async () => {
    expect(await callRoute(magazzinoRoute, shopSuspended.subdomain, 'GET', ownerPerson.cookie)).toEqual(
      entered('owner', state(true, false, true)),
    );
    expect(await callRoute(magazzinoRoute, shopSuspended.subdomain, 'POST', ownerPerson.cookie)).toEqual(
      MODULE_INACTIVE,
    );
    expect(await callRoute(cassaRoute, shopSuspended.subdomain, 'POST', managerPerson.cookie)).toEqual(
      entered('manager', state(true, true, true)),
    );
  });

  it('MOD-006: la pagina di magazzino non mostra l’avviso del modulo non attivo e riceve il modulo in sola lettura; l’azione restituisce MODULE_INACTIVE', async () => {
    const outcome = await openPage(shopSuspended.subdomain, managerPerson.cookie);
    expect(outcome.kind).toBe('rendered');
    const html = outcome.kind === 'rendered' ? outcome.html : '';
    expect(html).not.toContain(NOT_ACTIVE);
    expect(html).toContain('Contenuto per manager, sola lettura');
    expect(await runAction(shopSuspended.subdomain, managerPerson.cookie)).toEqual(INACTIVE_RESULT);
  });
});

describe('MOD-003: il menu nel layout del gestionale (ritorno al piano, nota (12))', () => {
  // Il menu ha solo voci di moduli, e nel registro di fase 0 nessun modulo ha `menu`: il layout mostra «I tuoi negozi»
  // e il contenuto, nessuna voce del negozio («Membri» resta sulla pagina iniziale, file di ACC-T05) e non legge niente.
  const shopsLink = /<a[^>]*href="\/n"[^>]*>I tuoi negozi<\/a>/;

  it('MOD-003: il titolare, il responsabile e il contabile vedono «I tuoi negozi» e il contenuto della pagina, senza voci del negozio', async () => {
    for (const role of ['owner', 'manager', 'accountant'] as const) {
      const html = await openLayout(shopActive.subdomain, people()[role].cookie);
      expect(html, role).toMatch(shopsLink);
      expect(html, role).not.toContain('Membri');
      expect(html, role).not.toContain(shopActive.subdomain);
      expect(html, role).toContain('Contenuto della pagina');
    }
  });

  it('MOD-003: chi non è membro e chi non ha una sessione non vedono voci del negozio', async () => {
    for (const cookie of [outsiderPerson.cookie, undefined]) {
      const html = await openLayout(shopActive.subdomain, cookie);
      expect(html).toMatch(shopsLink);
      expect(html).not.toContain('Membri');
      expect(html).not.toContain(shopActive.subdomain);
      expect(html).toContain('Contenuto della pagina');
    }
  });

  it('MOD-003: con il registro di fase 0 (nessun modulo con menu) il layout non controlla l’accesso e non legge shop_modules', async () => {
    const { result, calls } = await withSqlLog(() => openLayout(shopActive.subdomain, ownerPerson.cookie));
    expect(result).toContain('Contenuto della pagina');
    expect(calls.filter((call) => call.text.includes('shops_for_user'))).toEqual([]);
    expect(shopModuleReads(calls)).toEqual([]);
  });
});

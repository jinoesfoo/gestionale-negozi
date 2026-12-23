// resolveShopAccess e requireShopAccess sul database vero (03 §requireShopAccess, ACC-003, ACC-007 e ACC-010;
// 02 NEG-006, NEG-007 e §Instradamento, punto 7; 07 ADM-013; 08 OPS-020; 00 §4.6; compito ACC-T05, note (1)(h), (2),
// (3) e (10)(b) del piano). Le prove passano da tre porte:
// - resolveShopAccess(headers, slug, options), con Headers espliciti come securityPageState in security-page.test.ts:
//   { ok: true, ctx } oppure { ok: false, denial } con denial fra not_found, unauthenticated, strong_auth_required,
//   shop_closed e access_denied;
// - una route di prova, funzione async scritta qui e mai sotto src/app/, nella forma che il test di architettura
//   impone alle route (`const access = await requireShopAccess(slug, { … }, request); if (access instanceof Response)
//   return access;`), con una Request che porta Host, cookie e gli altri header: con un rifiuto risponde { code,
//   message } (not_found e unauthenticated 404 NOT_FOUND, strong_auth_required 403 STRONG_AUTH_REQUIRED, shop_closed
//   410 SHOP_CLOSED, access_denied 403 ACCESS_DENIED), altrimenti 200 con il ruolo;
// - una pagina di prova, funzione async che chiama requireShopAccess(slug, options) con gli header di next/headers,
//   sostituito con vi.mock: gli header della chiamata in corso stanno in un AsyncLocalStorage del test.
//   next/navigation è quello vero, con __NEXT_EXPERIMENTAL_AUTH_INTERRUPTS impostata come la imposta il build con
//   experimental.authInterrupts, e gli esiti si leggono con gli aiuti di Next: redirect() → 307 e l'URL esatto
//   (/accedi?next=%2Fn%2F<slug>, /attiva-accesso?next=%2Fn%2F<slug>, /n/<slug>/chiuso), notFound() → 404,
//   forbidden() → 403. Ogni altro errore risale.
// Passi (nota (3) del piano): slug nel formato di NEG-001 e host di app, altrimenti not_found; sessione di app valida
// (nessun cookie, cookie di una sessione di admin, kind enrollment e sessione scaduta per ACC-007, che si revoca,
// valgono come nessuna sessione); shops_for_user() senza i ruoli operator e ricerca dello slug, altrimenti not_found;
// trovato il negozio, shop_touch_activity anche se il passo 4 poi rifiuta; passo 4 nell'ordine ACC-003 (titolare in
// almeno un negozio, anche closed, con una sessione né passkey né password_totp), stato closed (senza allowClosed),
// matrice di ACC-010 (solo con action), con la riga access_denied del negozio scritta dopo la withUser (after { role,
// secFetchSite, secFetchMode }, ip e user-agent); se la riga non si scrive l'errore risale (OPS-020).
// Il log delle query e il guasto del registro sono spie su pg.Client.prototype.query, come in
// admin-reset-2fa.test.ts, ripristinate alla fine della chiamata e in afterEach. Negozi propri con sottodominio
// casuale (tests/fixtures/shops.ts), mai negozio-a né negozio-b; i controlli del registro filtrano il negozio del
// test. Il tempo si sposta retrodatando le righe con il proprietario (00 §5). Il file importa
// src/server/auth/access.ts, che nasce in fase codice: finché manca, fallisce al caricamento.

import { randomUUID } from 'node:crypto';
import { getRedirectStatusCodeFromError, getURLFromRedirectError } from 'next/dist/client/components/redirect';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import {
  getAccessFallbackHTTPStatus,
  isHTTPAccessFallbackError,
} from 'next/dist/client/components/http-access-fallback/http-access-fallback';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { requireShopAccess, resolveShopAccess, type ShopAccessOptions } from '@/server/auth/access';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import {
  ADMIN_HOST,
  APP_HOST,
  createTestUser,
  deleteTestUsers,
  FOREIGN_HOST,
  type TestUser,
} from '../../fixtures/auth';
import {
  bodyOf,
  changeSession,
  deleteQueuedEmails,
  platformActions,
  sessionOf,
  signIn,
} from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { FAILURE_CODE, pgFailure } from '../../fixtures/db-failure';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  lastActivityOf,
  setLastActivity,
  setMembership,
  type ShopAuditRow,
  shopAudit,
  type TestMembershipRole,
  type TestShop,
} from '../../fixtures/shops';

// Gli header della richiesta in corso, per next/headers: un AsyncLocalStorage del test, così ogni chiamata di una
// pagina di prova vede i suoi (nota (10)(b) del piano).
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

// refresh() di next/cache come spia, come nei file che provano pagine e azioni: quella vera lancia fuori da un'azione
// server (nota (1)(f) e (h) del piano).
const cacheMocks = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/cache', () => ({ refresh: cacheMocks.refresh }));

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const createdShopIds: string[] = [];

const MINUTE_SECONDS = 60;
const HOUR_SECONDS = 60 * MINUTE_SECONDS;
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
/** L'IP del client delle route di prova (x-forwarded-for, come lo scrive Caddy). */
const ROUTE_IP = '198.51.100.23';
/** L'IP del client delle pagine di prova. */
const PAGE_IP = '198.51.100.7';

type Role = 'owner' | 'manager' | 'accountant';
const ROLES: readonly Role[] = ['owner', 'manager', 'accountant'];
const ACTIONS = [
  'settings.view',
  'members.view',
  'billing.view',
  'invoices.view',
  'audit.view',
  'billing.manage',
  'members.manage',
  'settings.manage',
  'data.export',
  'terms.accept',
] as const;
type Action = (typeof ACTIONS)[number];

/**
 * La matrice di ACC-010 (03 r. 53-66), scritta per intero come oracolo indipendente dalla mappa del codice: per ogni
 * azione i ruoli ammessi. Nessuna colonna operator.
 */
const MATRIX: Readonly<Record<Action, readonly Role[]>> = {
  'settings.view': ['owner', 'manager'],
  'members.view': ['owner', 'manager'],
  'billing.view': ['owner'],
  'invoices.view': ['owner', 'accountant'],
  'audit.view': ['owner'],
  'billing.manage': ['owner'],
  'members.manage': ['owner'],
  'settings.manage': ['owner', 'manager'],
  'data.export': ['owner', 'accountant'],
  'terms.accept': ['owner'],
};

const ROLE_NAME: Readonly<Record<Role, string>> = {
  owner: 'titolare',
  manager: 'responsabile',
  accountant: 'contabile',
};

interface Cell {
  role: Role;
  action: Action;
  allowed: boolean;
  /** Il ruolo, nel nome del test. */
  who: string;
  /** L'esito atteso, nel nome del test: al più 40 caratteri, perché Vitest accorcia i valori più lunghi. */
  outcome: string;
}

/** Le 30 celle della matrice: 10 azioni per 3 ruoli. */
const CELLS: Cell[] = ROLES.flatMap((role) =>
  ACTIONS.map((action) => {
    const allowed = MATRIX[action].includes(role);
    return {
      role,
      action,
      allowed,
      who: ROLE_NAME[role],
      outcome: allowed ? '200 con il ruolo' : '403 ACCESS_DENIED e riga access_denied',
    };
  }),
);

beforeAll(() => {
  // Fuori dal build di Next forbidden() lancia l'errore «experimental» se manca questa variabile (nota (1)(h)).
  vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
});

afterEach(() => {
  // Anche dopo un test interrotto: nessuno spy di pg.Client.prototype.query resta al test successivo.
  vi.restoreAllMocks();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  // Le membership e le righe di audit_log dei negozi seguono in cascata; poi gli utenti.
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

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

/**
 * Un negozio di prova (etichetta di 1-12 caratteri fra a-z, 0-9 e «-»), cancellato alla fine. OPS-T11 (08 OPS-048):
 * ogni negozio ha anche un titolare di sfondo, un altro utente senza sessione, che ha accettato le condizioni correnti
 * (addShopOwner), così il controllo delle condizioni non blocca i casi con il solo responsabile o contabile; il blocco
 * si prova in terms-access.test.ts.
 */
async function newShop(label: string, options: { status?: 'trial' | 'closed' } = {}): Promise<TestShop> {
  const shop = await createTestShop(owner(), label, options);
  createdShopIds.push(shop.id);
  await addShopOwner(owner(), shop.id, (await newUser(`sfondo-${label}`)).id);
  return shop;
}

type TestSessionKind = 'password' | 'password_totp' | 'passkey';

interface Member {
  user: TestUser;
  /** La coppia `__Host-ba.session_token=<valore firmato>` di una sessione di app. */
  cookie: string;
  membershipId: string;
}

/**
 * Un utente nuovo con una membership attiva del ruolo dato nel negozio (i titolari con addShopOwner) e una sessione di
 * app: password, oppure resa password_totp o passkey, con l'accesso adesso, dal proprietario.
 */
async function member(
  shop: TestShop,
  label: string,
  role: TestMembershipRole,
  kind: TestSessionKind = 'password',
): Promise<Member> {
  const user = await newUser(label);
  const membershipId =
    role === 'owner'
      ? await addShopOwner(owner(), shop.id, user.id)
      : await addShopMember(owner(), shop.id, user.id, role);
  const { cookie } = await signIn(user);
  if (kind !== 'password') await changeSession(owner(), cookie, { kind, authenticatedSecondsAgo: 0 });
  return { user, cookie, membershipId };
}

// --- Richieste, route e pagine di prova ---

interface RequestCall {
  cookie?: string;
  /** L'header Host; app.localhost:3000 se manca. */
  host?: string;
  /** Altri header: user-agent, x-forwarded-for, sec-fetch-site, sec-fetch-mode. */
  headers?: Readonly<Record<string, string>>;
}

/** Gli header della richiesta: Host, il cookie se c'è e gli altri dati. */
function requestHeaders(call: RequestCall = {}): Headers {
  const headers = new Headers(call.headers);
  headers.set('host', call.host ?? APP_HOST);
  if (call.cookie !== undefined) headers.set('cookie', call.cookie);
  return headers;
}

/** resolveShopAccess con gli header della richiesta. */
function resolve(slug: string, call: RequestCall = {}, options?: ShopAccessOptions) {
  return resolveShopAccess(requestHeaders(call), slug, options);
}

/**
 * La route di prova: un route handler del gestionale ridotto alla chiamata, nella forma delle route (nota (2)(b) del
 * piano): con un rifiuto restituisce la Response di requireShopAccess, altrimenti 200 con il ruolo.
 */
async function testRoute(request: Request, slug: string, options: ShopAccessOptions = {}): Promise<Response> {
  const access = await requireShopAccess(slug, options, request);
  if (access instanceof Response) return access;
  return Response.json({ ok: true, role: access.role });
}

interface RouteOutcome {
  status: number;
  body: Record<string, unknown> | null;
}

/** Stato e corpo della route di prova di /n/<slug>/api/prova, chiamata con la richiesta data. */
async function routeOutcome(slug: string, call: RequestCall = {}, options?: ShopAccessOptions): Promise<RouteOutcome> {
  const request = new Request(`http://${call.host ?? APP_HOST}/n/${encodeURIComponent(slug)}/api/prova`, {
    headers: requestHeaders(call),
  });
  const response = await testRoute(request, slug, options);
  return { status: response.status, body: await bodyOf(response) };
}

/**
 * La pagina di prova: una pagina del gestionale ridotta alla chiamata, nella forma delle pagine (header da
 * next/headers, rifiuti lanciati con le funzioni di next/navigation); restituisce il ruolo.
 */
async function testPage(slug: string, options?: ShopAccessOptions): Promise<string> {
  const access = await requireShopAccess(slug, options);
  return access.role;
}

type PageOutcome =
  { kind: 'ok'; role: string } | { kind: 'redirect'; url: string; status: number } | { kind: 'http'; status: number };

/**
 * L'esito della pagina di prova eseguita dentro la richiesta data: il ruolo, oppure il rimando (URL e stato) o lo stato
 * di notFound() e forbidden(), letti con gli aiuti di Next (nota (1)(h) del piano). Ogni altro errore risale.
 */
async function pageOutcome(slug: string, call: RequestCall = {}, options?: ShopAccessOptions): Promise<PageOutcome> {
  try {
    const role = await requestStore.run(requestHeaders(call), () => testPage(slug, options));
    return { kind: 'ok', role };
  } catch (error) {
    if (isRedirectError(error)) {
      return {
        kind: 'redirect',
        url: getURLFromRedirectError(error),
        status: getRedirectStatusCodeFromError(error),
      };
    }
    if (isHTTPAccessFallbackError(error)) return { kind: 'http', status: getAccessFallbackHTTPStatus(error) };
    throw error;
  }
}

// --- Esiti attesi ---

const denied = (denial: string) => ({ ok: false, denial });
const NOT_FOUND = denied('not_found');
const UNAUTHENTICATED = denied('unauthenticated');

/** La risposta di un rifiuto della route: lo stato e { code, message }, con un messaggio non vuoto. */
function refused(status: number, code: string) {
  return { status, body: { code, message: expect.stringMatching(/\S/) } };
}

const ROUTE_NOT_FOUND = refused(404, 'NOT_FOUND');
const entered = (role: Role): RouteOutcome => ({ status: 200, body: { ok: true, role } });

const PAGE_NOT_FOUND: PageOutcome = { kind: 'http', status: 404 };
const PAGE_FORBIDDEN: PageOutcome = { kind: 'http', status: 403 };
const pageEntered = (role: Role): PageOutcome => ({ kind: 'ok', role });
const redirected = (url: string): PageOutcome => ({ kind: 'redirect', url, status: 307 });
/** I rimandi scritti per intero: encodeURIComponent('/n/<slug>') è %2Fn%2F<slug>. */
const toLogin = (slug: string) => redirected(`/accedi?next=%2Fn%2F${slug}`);
const toActivation = (slug: string) => redirected(`/attiva-accesso?next=%2Fn%2F${slug}`);
const toClosedPage = (slug: string) => redirected(`/n/${slug}/chiuso`);

/** Le righe access_denied del negozio scritte a nome dell'utente, eventualmente per un oggetto. */
async function accessDeniedRows(shopId: string, userId: string, objectId?: string): Promise<ShopAuditRow[]> {
  const rows = await shopAudit(owner(), shopId, ['access_denied']);
  return rows.filter((row) => row.actor_user_id === userId && (objectId === undefined || row.object_id === objectId));
}

/** La riga access_denied della matrice: object_type 'permission', object_id l'azione, after, ip e user-agent. */
function deniedRow(
  userId: string,
  action: Action,
  after: { role: Role; secFetchSite: string | null; secFetchMode: string | null },
  meta: { ip?: string; userAgent?: string } = {},
) {
  return expect.objectContaining({
    action: 'access_denied',
    actor_type: 'user',
    actor_user_id: userId,
    object_type: 'permission',
    object_id: action,
    after,
    ip: meta.ip ?? null,
    user_agent: meta.userAgent ?? null,
  });
}

/** L'ora del database (clock_timestamp), per confrontare last_activity_at senza l'orologio del processo. */
async function dbNow(): Promise<Date> {
  const result = await owner().query<{ now: Date }>('SELECT clock_timestamp() AS now');
  return result.rows[0]!.now;
}

const within = (date: Date | null, from: Date, to: Date) =>
  date !== null && date.getTime() >= from.getTime() && date.getTime() <= to.getTime();

// --- Log delle query e guasto del registro (spie su pg.Client.prototype.query) ---

interface SqlCall {
  text: string;
  values: readonly unknown[];
}

/** Testo e valori di una chiamata di pg.Client.prototype.query: (testo, valori, callback) o ({ text, values }, …). */
function sqlCallOf(args: readonly unknown[]): SqlCall {
  const [first, second] = args;
  const config = typeof first === 'object' && first !== null ? (first as { text?: unknown; values?: unknown }) : {};
  const text = typeof first === 'string' ? first : typeof config.text === 'string' ? config.text : '';
  const values = Array.isArray(second) ? second : Array.isArray(config.values) ? config.values : [];
  return { text, values };
}

/** Un valore di una query come testo, per cercarvi una stringa. */
function serialized(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Vero se la query porta la stringa nel testo o fra i valori. */
const mentions = (call: SqlCall, needle: string) =>
  call.text.includes(needle) || call.values.some((value) => serialized(value).includes(needle));

type QueryMethod = (this: Client, ...args: unknown[]) => unknown;

/**
 * Esegue `run` registrando testo e valori di ogni query del processo (pool e transazioni passano da Client.query),
 * senza cambiarle: lo spy si apre subito prima della chiamata e si chiude alla fine, solo se è ancora al suo posto.
 */
async function withSqlLog<T>(run: () => Promise<T>): Promise<{ result: T; calls: SqlCall[] }> {
  const original = Client.prototype.query as unknown as QueryMethod;
  const calls: SqlCall[] = [];
  const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: unknown[]) {
    calls.push(sqlCallOf(args));
    return original.apply(this, args);
  } as never);
  try {
    return { result: await run(), calls };
  } finally {
    if (Object.is(Client.prototype.query, spy)) spy.mockRestore();
  }
}

/**
 * Il guasto della riga access_denied (OPS-020): rifiuta, con l'errore di PostgreSQL di tests/fixtures/db-failure.ts,
 * solo la prima chiamata con audit_log nel testo e access_denied nel testo o fra i valori; le altre vanno avanti. La
 * forma con callback (pool.query di pg-pool) riceve l'errore nella callback. Lo spy si ripristina con restore() e in
 * afterEach.
 */
function failFirstAccessDeniedAudit(): { rejected: () => number; restore: () => void } {
  const original = Client.prototype.query as unknown as QueryMethod;
  let rejected = 0;
  const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: unknown[]) {
    const call = sqlCallOf(args);
    if (rejected === 0 && call.text.includes('audit_log') && mentions(call, 'access_denied')) {
      rejected += 1;
      const callback = args.find((arg): arg is (error: Error) => void => typeof arg === 'function');
      if (callback !== undefined) {
        process.nextTick(() => callback(pgFailure()));
        return undefined;
      }
      return Promise.reject(pgFailure());
    }
    return original.apply(this, args);
  } as never);
  return {
    rejected: () => rejected,
    restore: () => {
      if (Object.is(Client.prototype.query, spy)) spy.mockRestore();
    },
  };
}

describe('NEG-007: solo i membri attivi entrano nel negozio', () => {
  it('NEG-007: un utente senza membership nel negozio B riceve not_found da resolveShopAccess, 404 NOT_FOUND dalla route di prova e notFound() (404) dalla pagina di prova, e nel log delle query di ciascuna chiamata nessuna istruzione porta l’id di B nel testo o fra i valori; sul proprio negozio A entra con il contesto completo, e lì il log vede l’id di A', async () => {
    const shopA = await newShop('nonmembro-a');
    const shopB = await newShop('nonmembro-b');
    await addShopOwner(owner(), shopB.id, (await newUser('neg007-titolare-b')).id);
    const visitor = await member(shopA, 'neg007-visitatore', 'manager');
    const call = { cookie: visitor.cookie };

    const resolved = await withSqlLog(() => resolve(shopB.subdomain, call));
    expect(resolved.result, 'resolveShopAccess').toEqual(NOT_FOUND);
    const route = await withSqlLog(() => routeOutcome(shopB.subdomain, call));
    expect(route.result, 'route di prova').toEqual(ROUTE_NOT_FOUND);
    const page = await withSqlLog(() => pageOutcome(shopB.subdomain, call));
    expect(page.result, 'pagina di prova').toEqual(PAGE_NOT_FOUND);
    for (const [label, calls] of [
      ['resolveShopAccess', resolved.calls],
      ['route di prova', route.calls],
      ['pagina di prova', page.calls],
    ] as const) {
      expect(
        calls.some((query) => query.text.includes('shops_for_user')),
        `${label}: preparativi, il log registra la lettura di shops_for_user()`,
      ).toBe(true);
      expect(
        calls.filter((query) => mentions(query, shopB.id)),
        `${label}: nessuna istruzione con l’id del negozio B`,
      ).toEqual([]);
    }

    const own = await withSqlLog(() => resolve(shopA.subdomain, call));
    expect(own.result, 'sul proprio negozio').toEqual({
      ok: true,
      ctx: expect.objectContaining({
        shopId: shopA.id,
        userId: visitor.user.id,
        actor: 'user',
        readOnly: false,
        role: 'manager',
        shop: { name: shopA.name, subdomain: shopA.subdomain, status: 'trial' },
        session: { kind: 'password', authenticatedAt: expect.any(Date) },
      }),
    });
    expect(
      own.calls.some((query) => mentions(query, shopA.id)),
      'controllo del log: l’id del negozio trovato compare (shop_touch_activity)',
    ).toBe(true);
  });

  it('NEG-007: una membership disattivata dopo il login vale come nessuna membership: not_found da resolveShopAccess, 404 NOT_FOUND dalla route di prova e notFound() dalla pagina di prova; prima della disattivazione la stessa sessione entrava', async () => {
    const shop = await newShop('disattivata');
    const { cookie, membershipId } = await member(shop, 'neg007-disattivata', 'manager');
    expect(await routeOutcome(shop.subdomain, { cookie }), 'prima della disattivazione').toEqual(entered('manager'));

    await setMembership(owner(), membershipId, { active: false });
    expect(await resolve(shop.subdomain, { cookie }), 'resolveShopAccess').toEqual(NOT_FOUND);
    expect(await routeOutcome(shop.subdomain, { cookie }), 'route di prova').toEqual(ROUTE_NOT_FOUND);
    expect(await pageOutcome(shop.subdomain, { cookie }), 'pagina di prova').toEqual(PAGE_NOT_FOUND);
  });

  it('NEG-007: uno slug inesistente e gli slug fuori dal formato di NEG-001 (maiuscole, trattino in testa o in coda, 2 o 41 caratteri, spazio, trattino basso, vuoto, lo slug del proprio negozio in maiuscolo o con uno spazio in coda) danno not_found, 404 NOT_FOUND dalla route di prova e notFound() dalla pagina di prova', async () => {
    const shop = await newShop('slug');
    const { cookie } = await member(shop, 'neg007-slug', 'manager');
    const missing = `acc-t05-inesistente-${randomUUID().slice(0, 8)}`;
    const invalid = [
      'Negozio-Maiuscolo',
      '-inizia-col-trattino',
      'finisce-col-trattino-',
      'ab',
      'a'.repeat(41),
      'con spazio',
      'con_trattino_basso',
      '',
      shop.subdomain.toUpperCase(),
      `${shop.subdomain} `,
    ];
    for (const slug of [missing, ...invalid]) {
      expect(await resolve(slug, { cookie }), `resolveShopAccess ${JSON.stringify(slug)}`).toEqual(NOT_FOUND);
    }
    for (const slug of [missing, 'Negozio-Maiuscolo', shop.subdomain.toUpperCase()]) {
      expect(await routeOutcome(slug, { cookie }), `route di prova ${JSON.stringify(slug)}`).toEqual(ROUTE_NOT_FOUND);
      expect(await pageOutcome(slug, { cookie }), `pagina di prova ${JSON.stringify(slug)}`).toEqual(PAGE_NOT_FOUND);
    }
    expect(await routeOutcome(shop.subdomain, { cookie }), 'controllo positivo: lo slug giusto').toEqual(
      entered('manager'),
    );
  });

  it('NEG-007 ACC-010: una membership operator, inserita direttamente, vale come nessuna membership: not_found da resolveShopAccess (anche con un’azione), 404 NOT_FOUND dalla route di prova e notFound() dalla pagina di prova, senza righe access_denied', async () => {
    const shop = await newShop('operatore');
    const { cookie } = await member(shop, 'operatore', 'operator');
    expect(await resolve(shop.subdomain, { cookie }), 'resolveShopAccess').toEqual(NOT_FOUND);
    expect(await resolve(shop.subdomain, { cookie }, { action: 'settings.view' }), 'con un’azione').toEqual(NOT_FOUND);
    expect(await routeOutcome(shop.subdomain, { cookie }), 'route di prova').toEqual(ROUTE_NOT_FOUND);
    expect(await pageOutcome(shop.subdomain, { cookie }), 'pagina di prova').toEqual(PAGE_NOT_FOUND);
    expect(await shopAudit(owner(), shop.id), 'nessuna riga: il negozio non è stato trovato').toEqual([]);
  });
});

describe('ACC-003: i titolari entrano solo con un accesso forte', () => {
  it('ACC-003: un titolare con una sessione password riceve strong_auth_required: 403 STRONG_AUTH_REQUIRED dalla route di prova e il rimando 307 a /attiva-accesso?next=%2Fn%2F<slug> dalla pagina di prova; con una sessione password_totp (anche di 6 minuti prima: conta il metodo, non l’età) o passkey entra come titolare', async () => {
    const shop = await newShop('acc003');
    const { cookie } = await member(shop, 'acc003-titolare', 'owner');

    expect(await resolve(shop.subdomain, { cookie }), 'resolveShopAccess').toEqual(denied('strong_auth_required'));
    expect(await routeOutcome(shop.subdomain, { cookie }), 'route di prova').toEqual(
      refused(403, 'STRONG_AUTH_REQUIRED'),
    );
    expect(await pageOutcome(shop.subdomain, { cookie }), 'pagina di prova').toEqual(toActivation(shop.subdomain));

    for (const [label, kind, authenticatedSecondsAgo] of [
      ['password_totp', 'password_totp', 0],
      ['password_totp di 6 minuti prima', 'password_totp', 6 * MINUTE_SECONDS],
      ['passkey', 'passkey', 0],
    ] as const) {
      await changeSession(owner(), cookie, { kind, authenticatedSecondsAgo });
      expect(await routeOutcome(shop.subdomain, { cookie }), `route di prova, ${label}`).toEqual(entered('owner'));
      expect(await pageOutcome(shop.subdomain, { cookie }), `pagina di prova, ${label}`).toEqual(pageEntered('owner'));
    }
  });

  it('ACC-003: il titolare di un solo negozio, closed, che è responsabile del negozio chiesto riceve con una sessione password strong_auth_required (403 STRONG_AUTH_REQUIRED dalla route di prova, rimando a /attiva-accesso dalla pagina di prova); con una sessione password_totp entra come responsabile', async () => {
    const closedShop = await newShop('chiuso-tit', { status: 'closed' });
    const requested = await newShop('acc003-resp');
    const { user, cookie } = await member(requested, 'acc003-resp-titolare-chiuso', 'manager');
    await addShopOwner(owner(), closedShop.id, user.id);

    expect(await resolve(requested.subdomain, { cookie }), 'resolveShopAccess').toEqual(denied('strong_auth_required'));
    expect(await routeOutcome(requested.subdomain, { cookie }), 'route di prova').toEqual(
      refused(403, 'STRONG_AUTH_REQUIRED'),
    );
    expect(await pageOutcome(requested.subdomain, { cookie }), 'pagina di prova').toEqual(
      toActivation(requested.subdomain),
    );

    await changeSession(owner(), cookie, { kind: 'password_totp', authenticatedSecondsAgo: 0 });
    expect(await routeOutcome(requested.subdomain, { cookie }), 'con password_totp').toEqual(entered('manager'));
  });

  it('ACC-003: un responsabile che non è titolare in nessun negozio entra con una sessione password, dalla route e dalla pagina di prova', async () => {
    const shop = await newShop('solo-resp');
    const { cookie } = await member(shop, 'acc003-solo-resp', 'manager');
    expect(await routeOutcome(shop.subdomain, { cookie }), 'route di prova').toEqual(entered('manager'));
    expect(await pageOutcome(shop.subdomain, { cookie }), 'pagina di prova').toEqual(pageEntered('manager'));
  });
});

describe('ACC-010: matrice dei permessi su una route di prova', () => {
  let matrixShop: TestShop;
  const members = new Map<Role, Member>();

  beforeAll(async () => {
    matrixShop = await newShop('matrice');
    // Il titolare con una sessione forte (ACC-003); responsabile e contabile con la sola password.
    members.set('owner', await member(matrixShop, 'matrice-titolare', 'owner', 'password_totp'));
    members.set('manager', await member(matrixShop, 'matrice-resp', 'manager'));
    members.set('accountant', await member(matrixShop, 'matrice-contabile', 'accountant'));
  });

  it.each(CELLS)('ACC-010: $action per il $who sulla route di prova: $outcome', async ({ role, action, allowed }) => {
    const { user, cookie } = members.get(role)!;
    const outcome = await routeOutcome(matrixShop.subdomain, { cookie }, { action });
    const rows = await accessDeniedRows(matrixShop.id, user.id, action);
    if (allowed) {
      expect(outcome, 'ammessa: 200 con il ruolo').toEqual(entered(role));
      expect(rows, 'nessuna riga access_denied').toEqual([]);
    } else {
      expect(outcome, 'negata: 403 ACCESS_DENIED').toEqual(refused(403, 'ACCESS_DENIED'));
      expect(rows, 'una riga access_denied, con il ruolo e senza header sec-fetch-*').toEqual([
        deniedRow(user.id, action, { role, secFetchSite: null, secFetchMode: null }),
      ]);
    }
  });

  it('ACC-010: la riga access_denied porta ip (il primo indirizzo di x-forwarded-for, se valido), user-agent, secFetchSite e secFetchMode quando hanno un valore dell’elenco (same-origin e cors dalla route di prova; cross-site e navigate dalla pagina di prova, che lancia forbidden(), 403) e null per i valori fuori elenco e per un indirizzo non valido', async () => {
    const shop = await newShop('secfetch');
    const { user, cookie } = await member(shop, 'secfetch-resp', 'manager');

    const fromRoute = await routeOutcome(
      shop.subdomain,
      {
        cookie,
        headers: {
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'cors',
          'x-forwarded-for': ROUTE_IP,
          'user-agent': USER_AGENT,
        },
      },
      { action: 'billing.view' },
    );
    expect(fromRoute, 'route di prova').toEqual(refused(403, 'ACCESS_DENIED'));
    expect(await accessDeniedRows(shop.id, user.id, 'billing.view'), 'riga della route').toEqual([
      deniedRow(
        user.id,
        'billing.view',
        { role: 'manager', secFetchSite: 'same-origin', secFetchMode: 'cors' },
        { ip: ROUTE_IP, userAgent: USER_AGENT },
      ),
    ]);

    const outsideList = await routeOutcome(
      shop.subdomain,
      {
        cookie,
        headers: {
          'sec-fetch-site': 'other-site',
          'sec-fetch-mode': 'navigation',
          'x-forwarded-for': 'non-un-indirizzo',
        },
      },
      { action: 'audit.view' },
    );
    expect(outsideList, 'route di prova con valori fuori elenco').toEqual(refused(403, 'ACCESS_DENIED'));
    expect(await accessDeniedRows(shop.id, user.id, 'audit.view'), 'riga con valori fuori elenco').toEqual([
      deniedRow(user.id, 'audit.view', { role: 'manager', secFetchSite: null, secFetchMode: null }),
    ]);

    const fromPage = await pageOutcome(
      shop.subdomain,
      {
        cookie,
        headers: {
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'x-forwarded-for': `${PAGE_IP}, 203.0.113.9`,
          'user-agent': USER_AGENT,
        },
      },
      { action: 'billing.manage' },
    );
    expect(fromPage, 'pagina di prova: forbidden()').toEqual(PAGE_FORBIDDEN);
    expect(await accessDeniedRows(shop.id, user.id, 'billing.manage'), 'riga della pagina').toEqual([
      deniedRow(
        user.id,
        'billing.manage',
        { role: 'manager', secFetchSite: 'cross-site', secFetchMode: 'navigate' },
        { ip: PAGE_IP, userAgent: USER_AGENT },
      ),
    ]);
  });
});

describe('02§Instradamento: negozio closed', () => {
  let closedShop: TestShop;
  const members = new Map<Role, Member>();

  beforeAll(async () => {
    closedShop = await newShop('chiuso', { status: 'closed' });
    members.set('owner', await member(closedShop, 'chiuso-titolare', 'owner', 'password_totp'));
    members.set('manager', await member(closedShop, 'chiuso-resp', 'manager'));
    members.set('accountant', await member(closedShop, 'chiuso-contabile', 'accountant'));
  });

  it('02§Instradamento: senza allowClosed ogni ruolo riceve shop_closed: 410 SHOP_CLOSED dalla route di prova e il rimando 307 a /n/<slug>/chiuso dalla pagina di prova', async () => {
    for (const role of ROLES) {
      const { cookie } = members.get(role)!;
      expect(await resolve(closedShop.subdomain, { cookie }), `resolveShopAccess, ${role}`).toEqual(
        denied('shop_closed'),
      );
      expect(await routeOutcome(closedShop.subdomain, { cookie }), `route di prova, ${role}`).toEqual(
        refused(410, 'SHOP_CLOSED'),
      );
      expect(await pageOutcome(closedShop.subdomain, { cookie }), `pagina di prova, ${role}`).toEqual(
        toClosedPage(closedShop.subdomain),
      );
    }
  });

  it('02§Instradamento ACC-010: con { action: data.export, allowClosed: true } la route di prova entra per titolare e contabile e risponde 403 ACCESS_DENIED al responsabile, con la sua riga access_denied; con { allowClosed: true } senza azione il responsabile entra dalla route e dalla pagina di prova', async () => {
    const exportOptions = { action: 'data.export', allowClosed: true } as const;
    const manager = members.get('manager')!;
    expect(
      await routeOutcome(closedShop.subdomain, { cookie: members.get('owner')!.cookie }, exportOptions),
      'titolare',
    ).toEqual(entered('owner'));
    expect(
      await routeOutcome(closedShop.subdomain, { cookie: members.get('accountant')!.cookie }, exportOptions),
      'contabile',
    ).toEqual(entered('accountant'));
    expect(await routeOutcome(closedShop.subdomain, { cookie: manager.cookie }, exportOptions), 'responsabile').toEqual(
      refused(403, 'ACCESS_DENIED'),
    );
    expect(await accessDeniedRows(closedShop.id, manager.user.id, 'data.export'), 'riga del responsabile').toEqual([
      deniedRow(manager.user.id, 'data.export', { role: 'manager', secFetchSite: null, secFetchMode: null }),
    ]);

    expect(
      await routeOutcome(closedShop.subdomain, { cookie: manager.cookie }, { allowClosed: true }),
      'route di prova con allowClosed, senza azione',
    ).toEqual(entered('manager'));
    expect(
      await pageOutcome(closedShop.subdomain, { cookie: manager.cookie }, { allowClosed: true }),
      'pagina di prova con allowClosed, senza azione',
    ).toEqual(pageEntered('manager'));
  });

  it('02§Instradamento ACC-010: lo stato closed viene prima della matrice: un contabile con { action: members.view } senza allowClosed riceve 410 SHOP_CLOSED dalla route di prova e il rimando a /n/<slug>/chiuso dalla pagina di prova, senza righe access_denied', async () => {
    const accountant = members.get('accountant')!;
    const options = { action: 'members.view' } as const;
    expect(await resolve(closedShop.subdomain, { cookie: accountant.cookie }, options), 'resolveShopAccess').toEqual(
      denied('shop_closed'),
    );
    expect(await routeOutcome(closedShop.subdomain, { cookie: accountant.cookie }, options), 'route di prova').toEqual(
      refused(410, 'SHOP_CLOSED'),
    );
    expect(await pageOutcome(closedShop.subdomain, { cookie: accountant.cookie }, options), 'pagina di prova').toEqual(
      toClosedPage(closedShop.subdomain),
    );
    expect(await accessDeniedRows(closedShop.id, accountant.user.id), 'nessuna riga access_denied').toEqual([]);
  });
});

describe('sessione e host della richiesta', () => {
  it('ACC-007: una sessione senza «ricordami» con l’accesso di 13 ore prima vale come nessuna sessione e si revoca: la pagina di prova rimanda a /accedi?next=%2Fn%2F<slug>, la route di prova risponde 404 NOT_FOUND, resolveShopAccess restituisce unauthenticated, e ogni sessione usata non esiste più; una sessione con «ricordami» dello stesso utente entra', async () => {
    const shop = await newShop('acc007');
    const user = await newUser('acc007-resp');
    await addShopMember(owner(), shop.id, user.id, 'manager');
    const expiredCookie = async () => {
      const { cookie } = await signIn(user, { rememberMe: false });
      await changeSession(owner(), cookie, { rememberMe: false, authenticatedSecondsAgo: 13 * HOUR_SECONDS });
      return cookie;
    };

    const forPage = await expiredCookie();
    expect(await pageOutcome(shop.subdomain, { cookie: forPage }), 'pagina di prova').toEqual(toLogin(shop.subdomain));
    expect(await sessionOf(owner(), forPage), 'la sessione della pagina è revocata').toBeUndefined();

    const forRoute = await expiredCookie();
    expect(await routeOutcome(shop.subdomain, { cookie: forRoute }), 'route di prova').toEqual(ROUTE_NOT_FOUND);
    expect(await sessionOf(owner(), forRoute), 'la sessione della route è revocata').toBeUndefined();

    const forResolve = await expiredCookie();
    expect(await resolve(shop.subdomain, { cookie: forResolve }), 'resolveShopAccess').toEqual(UNAUTHENTICATED);
    expect(await sessionOf(owner(), forResolve), 'la sessione di resolveShopAccess è revocata').toBeUndefined();

    const { cookie } = await signIn(user);
    expect(await routeOutcome(shop.subdomain, { cookie }), 'controllo positivo: «ricordami»').toEqual(
      entered('manager'),
    );
  });

  it('03§requireShopAccess: con l’host di admin, quello di un negozio o uno sconosciuto, anche con una sessione valida di un membro, resolveShopAccess restituisce not_found, la route di prova risponde 404 NOT_FOUND e la pagina di prova chiama notFound(); con l’host di app la stessa sessione entra', async () => {
    const shop = await newShop('host');
    const { cookie } = await member(shop, 'host-resp', 'manager');
    for (const host of [ADMIN_HOST, FOREIGN_HOST, 'altro.example']) {
      expect(await resolve(shop.subdomain, { cookie, host }), `resolveShopAccess su ${host}`).toEqual(NOT_FOUND);
      expect(await routeOutcome(shop.subdomain, { cookie, host }), `route di prova su ${host}`).toEqual(
        ROUTE_NOT_FOUND,
      );
      expect(await pageOutcome(shop.subdomain, { cookie, host }), `pagina di prova su ${host}`).toEqual(PAGE_NOT_FOUND);
    }
    expect(await routeOutcome(shop.subdomain, { cookie }), 'controllo positivo: host di app').toEqual(
      entered('manager'),
    );
  });

  it('03§requireShopAccess: una sessione di app riscritta con kind enrollment vale come nessuna sessione: unauthenticated da resolveShopAccess, rimando a /accedi?next=%2Fn%2F<slug> dalla pagina di prova e 404 NOT_FOUND dalla route di prova', async () => {
    const shop = await newShop('enrollment');
    const { cookie } = await member(shop, 'enrollment-resp', 'manager');
    expect(await routeOutcome(shop.subdomain, { cookie }), 'preparativi: la sessione password entra').toEqual(
      entered('manager'),
    );
    await changeSession(owner(), cookie, { kind: 'enrollment', authenticatedSecondsAgo: 0 });

    expect(await resolve(shop.subdomain, { cookie }), 'resolveShopAccess').toEqual(UNAUTHENTICATED);
    expect(await pageOutcome(shop.subdomain, { cookie }), 'pagina di prova').toEqual(toLogin(shop.subdomain));
    expect(await routeOutcome(shop.subdomain, { cookie }), 'route di prova').toEqual(ROUTE_NOT_FOUND);
  });

  it('00§4.6: il cookie di una sessione nata su admin mandato su app vale come nessun cookie: la pagina di prova rimanda a /accedi?next=%2Fn%2F<slug>, la route di prova risponde 404 NOT_FOUND e resolveShopAccess restituisce unauthenticated, con le stesse risposte di una richiesta senza cookie; la sessione di admin non è toccata, e una sessione di app dello stesso utente entra', async () => {
    const shop = await newShop('cookie-admin');
    const user = await newUser('cookie-admin-resp');
    await addShopMember(owner(), shop.id, user.id, 'manager');
    const panel = await signIn(user, { host: ADMIN_HOST });
    // L'ultima attività di due minuti fa: un tocco della sessione di admin da parte delle richieste su app si vedrebbe.
    await changeSession(owner(), panel.cookie, { lastActivitySecondsAgo: 120 });
    const panelSession = await sessionOf(owner(), panel.cookie);
    expect(panelSession?.originHost, 'preparativi: la sessione è nata su admin').toBe(ADMIN_HOST);

    const withoutCookie = {
      page: await pageOutcome(shop.subdomain),
      route: await routeOutcome(shop.subdomain),
      resolve: await resolve(shop.subdomain),
    };
    expect(withoutCookie, 'senza cookie').toEqual({
      page: toLogin(shop.subdomain),
      route: ROUTE_NOT_FOUND,
      resolve: UNAUTHENTICATED,
    });
    const withPanelCookie = {
      page: await pageOutcome(shop.subdomain, { cookie: panel.cookie }),
      route: await routeOutcome(shop.subdomain, { cookie: panel.cookie }),
      resolve: await resolve(shop.subdomain, { cookie: panel.cookie }),
    };
    expect(withPanelCookie, 'con il cookie di admin, come senza cookie').toEqual(withoutCookie);
    expect(await sessionOf(owner(), panel.cookie), 'la sessione di admin esiste ancora').toEqual(panelSession);

    const { cookie } = await signIn(user);
    expect(await routeOutcome(shop.subdomain, { cookie }), 'controllo positivo: la sessione di app').toEqual(
      entered('manager'),
    );
  });
});

describe('ultima attività del negozio (shop_touch_activity)', () => {
  it('ADM-013 NEG-006 OPS-020: dopo un resolveShopAccess riuscito last_activity_at è l’ora della richiesta; una seconda chiamata nello stesso minuto non la cambia; retrodatata di 61 secondi si aggiorna di nuovo; i tocchi non scrivono righe di audit_log, né del negozio né di piattaforma', async () => {
    const shop = await newShop('tocco');
    const { user, cookie } = await member(shop, 'tocco-resp', 'manager');
    await setLastActivity(owner(), shop.id, null);
    const platformBefore = await platformActions(owner(), user.id);

    const before = await dbNow();
    expect(await resolve(shop.subdomain, { cookie }), 'primo accesso').toMatchObject({ ok: true });
    const after = await dbNow();
    const first = await lastActivityOf(owner(), shop.id);
    expect(within(first, before, after), `last_activity_at ${first?.toISOString()} scritta dal primo accesso`).toBe(
      true,
    );

    expect(await resolve(shop.subdomain, { cookie }), 'secondo accesso').toMatchObject({ ok: true });
    expect((await lastActivityOf(owner(), shop.id))?.getTime(), 'nello stesso minuto non cambia').toBe(
      first!.getTime(),
    );

    await setLastActivity(owner(), shop.id, 61);
    const beforeThird = await dbNow();
    expect(await resolve(shop.subdomain, { cookie }), 'terzo accesso').toMatchObject({ ok: true });
    const afterThird = await dbNow();
    const third = await lastActivityOf(owner(), shop.id);
    expect(
      within(third, beforeThird, afterThird),
      `last_activity_at ${third?.toISOString()} aggiornata dopo più di un minuto`,
    ).toBe(true);

    expect(await shopAudit(owner(), shop.id), 'nessuna riga di audit_log del negozio').toEqual([]);
    expect(await platformActions(owner(), user.id), 'nessuna riga di piattaforma in più').toEqual(platformBefore);
  });

  it('ADM-013 NEG-006: anche le due forme di requireShopAccess toccano il negozio: la pagina di prova e la route di prova che entrano scrivono last_activity_at con l’ora della richiesta', async () => {
    const shop = await newShop('tocco-forme');
    const { cookie } = await member(shop, 'tocco-forme-resp', 'manager');

    await setLastActivity(owner(), shop.id, null);
    const beforePage = await dbNow();
    expect(await pageOutcome(shop.subdomain, { cookie }), 'pagina di prova').toEqual(pageEntered('manager'));
    const afterPage = await dbNow();
    const page = await lastActivityOf(owner(), shop.id);
    expect(
      within(page, beforePage, afterPage),
      `last_activity_at ${page?.toISOString()} scritta dalla pagina di prova`,
    ).toBe(true);

    await setLastActivity(owner(), shop.id, null);
    const beforeRoute = await dbNow();
    expect(await routeOutcome(shop.subdomain, { cookie }), 'route di prova').toEqual(entered('manager'));
    const afterRoute = await dbNow();
    const route = await lastActivityOf(owner(), shop.id);
    expect(
      within(route, beforeRoute, afterRoute),
      `last_activity_at ${route?.toISOString()} scritta dalla route di prova`,
    ).toBe(true);
  });

  it('ADM-013 NEG-006: il tocco avviene anche quando il passo 4 poi rifiuta: un contabile con { action: members.view } riceve access_denied e last_activity_at è scritta, con la sola riga access_denied nel registro del negozio', async () => {
    const shop = await newShop('tocco-rif');
    const { user, cookie } = await member(shop, 'tocco-contabile', 'accountant');
    await setLastActivity(owner(), shop.id, null);

    const before = await dbNow();
    expect(await resolve(shop.subdomain, { cookie }, { action: 'members.view' }), 'resolveShopAccess').toEqual(
      denied('access_denied'),
    );
    const after = await dbNow();
    const touched = await lastActivityOf(owner(), shop.id);
    expect(within(touched, before, after), `last_activity_at ${touched?.toISOString()} scritta`).toBe(true);
    expect(await shopAudit(owner(), shop.id), 'solo la riga access_denied').toEqual([
      deniedRow(user.id, 'members.view', { role: 'accountant', secFetchSite: null, secFetchMode: null }),
    ]);
  });

  it('NEG-006 NEG-007: un non membro, una membership disattivata e una membership operator ricevono not_found e non scrivono last_activity_at; un membro attivo sì', async () => {
    const shop = await newShop('tocco-no');
    const elsewhere = await newShop('tocco-altro');
    const outsider = await member(elsewhere, 'tocco-estraneo', 'manager');
    const former = await member(shop, 'tocco-ex', 'manager');
    await setMembership(owner(), former.membershipId, { active: false });
    const operator = await member(shop, 'tocco-operatore', 'operator');
    await setLastActivity(owner(), shop.id, null);

    for (const [label, cookie] of [
      ['non membro', outsider.cookie],
      ['membership disattivata', former.cookie],
      ['membership operator', operator.cookie],
    ] as const) {
      expect(await resolve(shop.subdomain, { cookie }), label).toEqual(NOT_FOUND);
      expect(await lastActivityOf(owner(), shop.id), `${label}: nessuna scrittura`).toBeNull();
    }

    const active = await member(shop, 'tocco-attivo', 'accountant');
    expect(await resolve(shop.subdomain, { cookie: active.cookie }), 'membro attivo').toMatchObject({ ok: true });
    expect(await lastActivityOf(owner(), shop.id), 'controllo positivo: il membro attivo scrive').not.toBeNull();
  });
});

describe('OPS-020: la riga access_denied non scritta ferma la richiesta', () => {
  it('OPS-020: se l’inserimento della riga access_denied è rifiutato (guasto simulato su pg.Client.prototype.query, una sola istruzione rifiutata per chiamata) resolveShopAccess rifiuta con l’errore del database invece di restituire access_denied, la route di prova lancia invece di rispondere 403 e la pagina di prova lancia un errore che non è di Next (né forbidden() né un rimando); nessuna riga resta, e senza guasto la stessa chiamata scrive la riga', async () => {
    const shop = await newShop('registro');
    const { user, cookie } = await member(shop, 'registro-resp', 'manager');
    const options = { action: 'billing.manage' } as const;

    // Armato subito prima di ogni chiamata, dopo i preparativi.
    const forResolve = failFirstAccessDeniedAudit();
    try {
      await expect(resolve(shop.subdomain, { cookie }, options), 'resolveShopAccess').rejects.toMatchObject({
        code: FAILURE_CODE,
      });
    } finally {
      forResolve.restore();
    }
    expect(forResolve.rejected(), 'resolveShopAccess: una sola istruzione rifiutata').toBe(1);

    const forRoute = failFirstAccessDeniedAudit();
    try {
      await expect(routeOutcome(shop.subdomain, { cookie }, options), 'route di prova').rejects.toMatchObject({
        code: FAILURE_CODE,
      });
    } finally {
      forRoute.restore();
    }
    expect(forRoute.rejected(), 'route di prova: una sola istruzione rifiutata').toBe(1);

    // pageOutcome restituisce gli esiti di redirect(), notFound() e forbidden(): se rifiuta, l'errore non è di Next.
    const forPage = failFirstAccessDeniedAudit();
    try {
      await expect(pageOutcome(shop.subdomain, { cookie }, options), 'pagina di prova').rejects.toMatchObject({
        code: FAILURE_CODE,
      });
    } finally {
      forPage.restore();
    }
    expect(forPage.rejected(), 'pagina di prova: una sola istruzione rifiutata').toBe(1);

    expect(await accessDeniedRows(shop.id, user.id), 'nessuna riga access_denied').toEqual([]);

    expect(await resolve(shop.subdomain, { cookie }, options), 'controllo positivo, senza guasto').toEqual(
      denied('access_denied'),
    );
    expect(await accessDeniedRows(shop.id, user.id), 'la riga scritta senza guasto').toEqual([
      deniedRow(user.id, 'billing.manage', { role: 'manager', secFetchSite: null, secFetchMode: null }),
    ]);
  });
});

import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import * as proxyModule from '@/proxy';
import type { HostResolver, ResolvedHost } from '@/server/db/resolve-host';

// src/proxy.ts (02 §Instradamento per host; NEG-T04, note (2)–(6) del piano). Il proxy, nell'ordine:
// - toglie dalla richiesta x-shop-id, x-nonce e x-middleware-subrequest e scrive un x-nonce nuovo (16 byte di
//   crypto.getRandomValues, in base64); ogni strada che prosegue passa questa copia degli header all'app
//   (NextResponse.next/rewrite con `request: { headers }`), e nessun header interno va fra quelli della risposta;
// - controlla il percorso (punto 3): un `%` nel primo segmento, un segmento non decodificabile o un primo segmento
//   decodificato che inizia con `x-` danno 404; da qui ogni regola confronta segmenti decodificati interi;
// - applica NEG-011 su ogni host e ogni percorso: un metodo diverso da GET, HEAD e OPTIONS senza un Origin che coincide
//   con la richiesta (origine sola e canonica, stesso schema di request.nextUrl, stesso host con la porta) riceve 403;
//   /api/webhooks/<…> è esente solo sulla radice e su www;
// - lascia passare /api/health e /api/health/deep su ogni host, e /api/health/echo-headers solo con APP_ENV=test;
// - legge l'host solo dall'header Host (in minuscolo, senza porta) e lo confronta con PUBLIC_BASE_DOMAIN in minuscolo:
//   radice e www → /x-product (più i webhook), admin → /x-admin (più /api/auth/*), app → /x-app, /x-gestione/<slug> se
//   lo slug decodificato rispetta NEG-001 (altrimenti 404), più /api/auth/*; gli altri sottodomini riservati → 404;
// - per ogni altro host chiede il negozio a resolveHost (senza una cache sua): nessun negozio → 404; /gestione → 302
//   ad app.<dominio>/n/<sottodominio>; /api → 404; negozio closed → 404; il resto → /x-site con x-shop-id.
// Le risposte dirette (403, 404) non hanno corpo né header. Il proxy non scrive mai nel log (00 §4.2).
// Le richieste si costruiscono come le costruisce Next.js: l'URL ha l'indirizzo del server (http://localhost:3000) e
// l'host del client sta solo nell'header Host. Il proxy si prova con createProxy e un resolveHost finto; l'esportazione
// `proxy` con il resolveHost di src/server/db/resolve-host.ts, sostituito qui da vi.mock.
// Next.js legge globalThis.AsyncLocalStorage una volta sola, quando carica server/app-render/async-local-storage.js,
// che già next/server carica (NEG-T04, nota (8)(f)): vi.hoisted lo imposta prima di ogni import di questo file, perché
// Vitest esegue vi.hoisted e vi.mock prima degli import.

const mocks = vi.hoisted(() => {
  const global = globalThis as { AsyncLocalStorage?: unknown };
  global.AsyncLocalStorage = process.getBuiltinModule('node:async_hooks').AsyncLocalStorage;
  return { resolveHost: vi.fn<HostResolver>() };
});

vi.mock('@/server/db/resolve-host', () => ({ resolveHost: mocks.resolveHost }));

const { config, createProxy, proxy } = proxyModule;

/** L'indirizzo del server, che Next.js mette nell'URL della richiesta data al proxy. */
const SERVER = 'localhost:3000';

const SHOP_A: ResolvedHost = Object.freeze({
  shopId: '0193a1b2-0000-7000-8000-00000000000a',
  subdomain: 'negozio-a',
  status: 'trial',
  name: 'Negozio A',
});
const SHOP_B: ResolvedHost = Object.freeze({
  shopId: '0193a1b2-0000-7000-8000-00000000000b',
  subdomain: 'negozio-b',
  status: 'active',
  name: 'Negozio B',
});
const SHOP_CLOSED: ResolvedHost = Object.freeze({
  shopId: '0193a1b2-0000-7000-8000-00000000000c',
  subdomain: 'negozio-chiuso',
  status: 'closed',
  name: 'Negozio chiuso',
});

/** I negozi del resolveHost finto, per host già in minuscolo e senza porta. */
const SHOPS: Readonly<Record<string, ResolvedHost>> = {
  'negozio-a.localhost': SHOP_A,
  'negozio-b.localhost': SHOP_B,
  'negozio-chiuso.localhost': SHOP_CLOSED,
};

const APEX = 'localhost:3000';
const WWW = 'www.localhost:3000';
const ADMIN = 'admin.localhost:3000';
const APP = 'app.localhost:3000';
const SHOP = 'negozio-a.localhost:3000';
const CLOSED = 'negozio-chiuso.localhost:3000';
const NO_SHOP = 'inesistente.localhost:3000';
const FOREIGN = 'sconosciuto.example.com';
const LOOPBACK = '127.0.0.1:3000';
/** I sottodomini riservati che non sono admin, app o www (src/config/platform.ts). */
const OTHER_RESERVED = ['api', 'clienti', 'mail', 'status', 'test', 'static', 'cdn', 'n'].map(
  (label) => `${label}.localhost:3000`,
);
const EVERY_HOST: readonly string[] = [APEX, WWW, ADMIN, APP, ...OTHER_RESERVED, SHOP, NO_SHOP, FOREIGN, LOOPBACK];

/** Gli header interni come li manda un client che prova ad aggirare il proxy. */
const CLIENT_INTERNAL: Readonly<Record<string, string>> = {
  'x-middleware-subrequest': 'middleware:middleware:middleware:middleware:middleware',
  'x-shop-id': SHOP_B.shopId,
  'x-nonce': 'NONCE-MANDATO-DAL-CLIENT',
};
/** Il cookie della «sessione simulata» (NEG-T04, nota (5)(d)): il nome del cookie di Better Auth, un valore inventato. */
const SESSION_COOKIE = 'better-auth.session_token=sessione-simulata-neg-t04';
/** Header ordinari che il proxy deve lasciare com'erano: tutti, non un elenco scelto (nota (2)(a)). */
const CLIENT_OTHER: Readonly<Record<string, string>> = {
  origin: 'http://app.localhost:3000',
  cookie: SESSION_COOKIE,
  'x-forwarded-for': '203.0.113.7',
  'accept-language': 'it-IT',
  'content-type': 'application/x-www-form-urlencoded',
  'user-agent': 'prova-neg-t04',
};
/** Header che una risposta diretta del proxy non deve mai avere. */
const FORBIDDEN_IN_DIRECT_RESPONSES = /^(x-middleware-|x-nonce$|x-shop-id$|location$|set-cookie$)/;

interface Send {
  /** L'header Host; null per una richiesta senza Host. */
  host?: string | null;
  path: string;
  method?: string;
  headers?: Readonly<Record<string, string>>;
  /** Lo schema con cui Next.js ha ricevuto la richiesta (TLS o X-Forwarded-Proto): finisce in request.nextUrl. */
  scheme?: 'http' | 'https';
}

/** La richiesta come la dà Next.js al proxy. */
function request({ host = APP, path, method = 'GET', headers = {}, scheme = 'http' }: Send): NextRequest {
  const sent = new Headers(headers);
  if (host !== null) sent.set('host', host);
  return new NextRequest(`${scheme}://${SERVER}${path}`, { method, headers: sent });
}

interface Outcome {
  status: number;
  /** La destinazione di NextResponse.rewrite (x-middleware-rewrite), o null. */
  rewrite: URL | null;
  /** NextResponse.next (x-middleware-next). */
  next: boolean;
  location: string | null;
  /** Gli header della richiesta che arrivano all'app (x-middleware-override-headers), o null se il proxy non li dà. */
  forwarded: Map<string, string> | null;
  response: Headers;
  body: string;
}

async function inspect(response: Response): Promise<Outcome> {
  const rewrite = response.headers.get('x-middleware-rewrite');
  const override = response.headers.get('x-middleware-override-headers');
  let forwarded: Map<string, string> | null = null;
  if (override !== null) {
    forwarded = new Map();
    for (const name of override.split(',').filter((key) => key !== '')) {
      forwarded.set(name, response.headers.get(`x-middleware-request-${name}`) ?? '');
    }
  }
  return {
    status: response.status,
    rewrite: rewrite === null ? null : new URL(rewrite),
    next: response.headers.get('x-middleware-next') === '1',
    location: response.headers.get('location'),
    forwarded,
    response: response.headers,
    body: await response.text(),
  };
}

/** Un resolveHost finto con i negozi di SHOPS. */
function shops(): Mock<HostResolver> {
  return vi.fn<HostResolver>(async (host) => SHOPS[host] ?? null);
}

/** Una richiesta attraverso un proxy creato con il resolveHost dato. */
async function run(send: Send, resolver: HostResolver = shops()): Promise<Outcome> {
  return inspect(await createProxy({ resolveHost: resolver })(request(send)));
}

function where(send: Send): string {
  return `${send.method ?? 'GET'} ${send.host === null ? '(senza Host)' : (send.host ?? APP)}${send.path}`;
}

/** Il percorso (con la query) della riscrittura, o null. */
function rewrittenPath(outcome: Outcome): string | null {
  return outcome.rewrite === null ? null : outcome.rewrite.pathname + outcome.rewrite.search;
}

function expectNext(outcome: Outcome, label: string): void {
  expect(outcome.status, label).toBe(200);
  expect(outcome.next, `${label}: next`).toBe(true);
  expect(outcome.rewrite, `${label}: nessuna riscrittura`).toBeNull();
  expect(outcome.location, `${label}: nessun reindirizzamento`).toBeNull();
  expect(outcome.forwarded, `${label}: header della richiesta sostituiti`).not.toBeNull();
}

function expectRewrite(outcome: Outcome, path: string, label: string): void {
  expect(outcome.status, label).toBe(200);
  expect(rewrittenPath(outcome), `${label}: riscrittura`).toBe(path);
  expect(outcome.next, `${label}: non next`).toBe(false);
  expect(outcome.location, `${label}: nessun reindirizzamento`).toBeNull();
  expect(outcome.forwarded, `${label}: header della richiesta sostituiti`).not.toBeNull();
}

/**
 * Una risposta diretta del proxy (NEG-T04, nota (2)(i)): lo stato, nessun corpo e nessuno degli header di next, di una
 * riscrittura o di un reindirizzamento. Le intestazioni di sicurezza che OPS-T09 aggiungerà sono ammesse.
 */
function expectDirect(outcome: Outcome, status: 403 | 404, label: string): void {
  expect(outcome.status, label).toBe(status);
  expect(outcome.body, `${label}: corpo`).toBe('');
  expect(outcome.next, `${label}: non next`).toBe(false);
  expect(outcome.rewrite, `${label}: nessuna riscrittura`).toBeNull();
  expect(outcome.forwarded, `${label}: nessun header della richiesta`).toBeNull();
  for (const name of outcome.response.keys()) {
    expect(name, `${label}: header della risposta`).not.toMatch(FORBIDDEN_IN_DIRECT_RESPONSES);
  }
}

function expectRedirect(outcome: Outcome, location: string, label: string): void {
  expect(outcome.status, label).toBe(302);
  expect(outcome.location, `${label}: Location`).toBe(location);
  expect(outcome.rewrite, `${label}: nessuna riscrittura`).toBeNull();
  expect(outcome.next, `${label}: non next`).toBe(false);
  expect(outcome.forwarded, `${label}: nessun header della richiesta`).toBeNull();
  expect(outcome.body, `${label}: corpo`).toBe('');
}

function forwardedOf(outcome: Outcome, label: string): Map<string, string> {
  expect(outcome.forwarded, `${label}: header della richiesta sostituiti`).not.toBeNull();
  return outcome.forwarded ?? new Map();
}

/** Un nonce di 16 byte in base64, nell'alfabeto standard (08 §Intestazioni di sicurezza). */
function expectNonce(value: string | undefined, label: string): void {
  expect(value, `${label}: x-nonce`).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  expect(Buffer.from(value ?? '', 'base64'), `${label}: byte di x-nonce`).toHaveLength(16);
}

/** L'Origin di una richiesta http allo stesso host. */
const sameOrigin = (host: string) => `http://${host}`;

/**
 * Le proprietà di console che sono funzioni (log, info, warn, error, debug, trace, dir, table, …), tranne il
 * costruttore Console: nessun modo di scrivere con console resta fuori dalla sorveglianza.
 */
function consoleMethodNames(): string[] {
  const properties = console as unknown as Readonly<Record<string, unknown>>;
  return Object.getOwnPropertyNames(console).filter(
    (name) => name !== 'Console' && typeof properties[name] === 'function',
  );
}

/** Esegue `action` e restituisce ogni scrittura nel log: console, stdout e stderr. Alla fine rimette tutto com'era. */
async function logsDuring(action: () => Promise<void>): Promise<string[]> {
  const methods = consoleMethodNames();
  expect(methods, 'i metodi di console sorvegliati').toEqual(
    expect.arrayContaining(['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'dirxml', 'table']),
  );
  const output: string[] = [];
  const spied = console as unknown as Record<string, (...args: unknown[]) => unknown>;
  const consoleSpies = methods.map((method) =>
    vi.spyOn(spied, method).mockImplementation((...args: unknown[]) => {
      output.push(`console.${method}: ${args.map(String).join(' ')}`);
    }),
  );
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    output.push(`stdout: ${String(chunk)}`);
    return true;
  });
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    output.push(`stderr: ${String(chunk)}`);
    return true;
  });
  try {
    await action();
  } finally {
    for (const spy of consoleSpies) spy.mockRestore();
    stdout.mockRestore();
    stderr.mockRestore();
  }
  return output;
}

beforeEach(() => {
  vi.stubEnv('PUBLIC_BASE_DOMAIN', 'localhost');
  vi.stubEnv('APP_ENV', 'dev');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  mocks.resolveHost.mockReset();
});

describe('src/proxy.ts: header interni, matcher ed esportazioni', () => {
  /** Le strade che proseguono: next del punto 1, di /api/auth/* e dei webhook, e una riscrittura per area. */
  const CONTINUING: ReadonlyArray<{ host: string; path: string; rewrite?: string; shopId?: string }> = [
    { host: APEX, path: '/api/health' },
    { host: SHOP, path: '/api/health/deep' },
    { host: APP, path: '/api/auth/get-session' },
    { host: ADMIN, path: '/api/auth/get-session' },
    { host: WWW, path: '/api/webhooks/email' },
    { host: APEX, path: '/', rewrite: '/x-product' },
    { host: ADMIN, path: '/', rewrite: '/x-admin' },
    { host: APP, path: '/', rewrite: '/x-app' },
    { host: APP, path: '/n/negozio-a', rewrite: '/x-gestione/negozio-a' },
    { host: SHOP, path: '/', rewrite: '/x-site', shopId: SHOP_A.shopId },
  ];

  it("02§Instradamento: su ogni strada che prosegue il proxy toglie x-middleware-subrequest e il x-shop-id del client, scrive un x-nonce nuovo e lascia com'erano tutti gli altri header", async () => {
    for (const route of CONTINUING) {
      const send: Send = { host: route.host, path: route.path, headers: { ...CLIENT_INTERNAL, ...CLIENT_OTHER } };
      const label = where(send);
      const outcome = await run(send);
      if (route.rewrite === undefined) expectNext(outcome, label);
      else expectRewrite(outcome, route.rewrite, label);
      const forwarded = forwardedOf(outcome, label);
      expect([...forwarded.keys()], `${label}: header che arrivano all'app`).toEqual(
        expect.arrayContaining(['host', 'x-nonce', ...Object.keys(CLIENT_OTHER)]),
      );
      expect(forwarded.has('x-middleware-subrequest'), `${label}: x-middleware-subrequest`).toBe(false);
      expect(forwarded.has('x-shop-id'), `${label}: x-shop-id presente`).toBe(route.shopId !== undefined);
      expect(forwarded.get('x-shop-id'), `${label}: x-shop-id`).toBe(route.shopId);
      expectNonce(forwarded.get('x-nonce'), label);
      expect(forwarded.get('x-nonce'), `${label}: x-nonce del client`).not.toBe(CLIENT_INTERNAL['x-nonce']);
      expect(forwarded.get('host'), `${label}: host`).toBe(route.host);
      for (const [name, value] of Object.entries(CLIENT_OTHER)) {
        expect(forwarded.get(name), `${label}: ${name}`).toBe(value);
      }
      for (const name of ['x-shop-id', 'x-nonce', 'x-middleware-subrequest']) {
        expect(outcome.response.has(name), `${label}: ${name} fra gli header della risposta`).toBe(false);
      }
    }
  });

  it('02§Instradamento: x-nonce è nuovo a ogni richiesta, anche senza header interni del client', async () => {
    const proxyUnderTest = createProxy({ resolveHost: shops() });
    for (const send of [
      { host: APP, path: '/' },
      { host: SHOP, path: '/' },
      { host: APEX, path: '/api/health' },
    ] satisfies Send[]) {
      const first = forwardedOf(await inspect(await proxyUnderTest(request(send))), where(send)).get('x-nonce');
      const second = forwardedOf(await inspect(await proxyUnderTest(request(send))), where(send)).get('x-nonce');
      expectNonce(first, where(send));
      expectNonce(second, where(send));
      expect(first, `${where(send)}: due richieste`).not.toBe(second);
    }
  });

  it('02§Instradamento: x-nonce sono 16 byte di crypto.getRandomValues, in base64', async () => {
    const fill = vi
      .spyOn(globalThis.crypto, 'getRandomValues')
      .mockImplementation(((array: Uint8Array) => array.fill(0xa5)) as typeof globalThis.crypto.getRandomValues);
    const outcome = await run({ host: APP, path: '/', headers: CLIENT_INTERNAL });
    expect(fill).toHaveBeenCalled();
    expect(forwardedOf(outcome, 'app').get('x-nonce')).toBe(Buffer.alloc(16, 0xa5).toString('base64'));
  });

  it('02§Instradamento OPS-040: il matcher copre tutti i percorsi tranne /_next/static/… e /_next/image, anche /favicon.ico (una pagina HTML del 404 senza CSP, OPS-T09), qualunque header o cookie mandi il client', () => {
    const runs = (url: string) => unstable_doesMiddlewareMatch({ config, url });
    // Un matcher con has o missing (per esempio quello che salta le richieste di prefetch) lascerebbe al client la
    // scelta di saltare il proxy (NEG-T04, note (2)(j) e (8)(e)).
    const runsWithClientHeaders = (url: string) =>
      unstable_doesMiddlewareMatch({
        config,
        url,
        headers: {
          'next-router-prefetch': '1',
          'next-router-state-tree': '%5B%5D',
          purpose: 'prefetch',
          rsc: '1',
          'x-middleware-prefetch': '1',
          'x-nextjs-data': '1',
          accept: 'text/x-component',
        },
        cookies: { __prerender_bypass: '1', __next_preview_data: '1' },
      });
    for (const url of [
      '/_next/static/chunks/a.js',
      '/_next/static/css/b.css',
      '/_next/image?url=%2Flogo.png&w=64&q=75',
    ]) {
      expect(runs(url), url).toBe(false);
    }
    for (const url of [
      '/',
      '/n/negozio-a',
      '/gestione',
      '/x-admin',
      '/%78-admin',
      '/api/health',
      '/api/webhooks/email',
      '/robots.txt',
      '/_next/data/abc/x.json',
      '/_NEXT/static/a.js',
      '/_next/static',
      '/_next/staticfoo',
      '/_next/image/x',
      '/favicon.ico',
      '/favicon.icox',
    ]) {
      expect(runs(url), url).toBe(true);
      expect(runsWithClientHeaders(url), `${url}, con header e cookie del client`).toBe(true);
    }
  });

  it('02§Instradamento OPS-040: il modulo esporta proxy e createProxy come funzioni e config con il solo matcher letterale della nota (2)(j), senza l’eccezione di /favicon.ico (OPS-T09) e senza runtime', () => {
    expect(typeof proxy).toBe('function');
    expect(typeof createProxy).toBe('function');
    expect(config).toStrictEqual({ matcher: '/((?!_next/static/|_next/image$).*)' });
    expect(proxyModule).not.toHaveProperty('runtime');
  });

  it("02§Instradamento: proxy, l'esportazione che usa Next.js, chiede il negozio a resolveHost di src/server/db/resolve-host.ts", async () => {
    mocks.resolveHost.mockResolvedValue(SHOP_A);
    const outcome = await inspect(await proxy(request({ host: SHOP, path: '/' })));
    expect(mocks.resolveHost).toHaveBeenCalledTimes(1);
    expect(mocks.resolveHost).toHaveBeenCalledWith('negozio-a.localhost');
    expectRewrite(outcome, '/x-site', 'negozio-a');
    expect(forwardedOf(outcome, 'negozio-a').get('x-shop-id')).toBe(SHOP_A.shopId);
  });

  it("02§Instradamento: l'URL di una riscrittura ha l'origine di request.nextUrl, mai quella dell'header Host o di X-Forwarded-Host, e tiene la query", async () => {
    const cases: ReadonlyArray<{ send: Send; path: string; origin: string }> = [
      { send: { host: APP, path: '/invito/abc?x=1&y=due' }, path: '/x-app/invito/abc?x=1&y=due', origin: SERVER },
      { send: { host: SHOP, path: '/prodotti?pagina=2' }, path: '/x-site/prodotti?pagina=2', origin: SERVER },
      {
        send: { host: APP, path: '/n/negozio-a/ordini?stato=aperti' },
        path: '/x-gestione/negozio-a/ordini?stato=aperti',
        origin: SERVER,
      },
      { send: { host: ADMIN, path: '/?q=1', scheme: 'https' }, path: '/x-admin?q=1', origin: SERVER },
      { send: { host: APEX, path: '/prezzi?x=1' }, path: '/x-product/prezzi?x=1', origin: SERVER },
      { send: { host: WWW, path: '/' }, path: '/x-product', origin: SERVER },
    ];
    for (const { send, path, origin } of cases) {
      const label = where(send);
      const outcome = await run({ ...send, headers: { 'x-forwarded-host': 'altro.example.com' } });
      expectRewrite(outcome, path, label);
      expect(outcome.rewrite?.origin, `${label}: origine`).toBe(`${send.scheme ?? 'http'}://${origin}`);
    }
  });
});

describe('src/proxy.ts: percorsi senza riconoscimento dell’host (punto 1) e webhook', () => {
  it('02§Instradamento: /api/health e /api/health/deep proseguono su ogni host, anche senza Host, senza chiamare resolveHost', async () => {
    const resolver = shops();
    for (const host of [...EVERY_HOST, null]) {
      for (const path of ['/api/health', '/api/health/deep', '/api/health?x=1']) {
        for (const method of ['GET', 'HEAD']) {
          const send: Send = { host, path, method };
          expectNext(await run(send, resolver), where(send));
        }
      }
    }
    expect(resolver).not.toHaveBeenCalled();
  });

  it("02§Instradamento: i percorsi vicini a quelli del punto 1 seguono le regole dell'host", async () => {
    for (const path of [
      '/api/healthx',
      '/api/health/x',
      '/api/health/deep/x',
      '/api/health/echo-headersx',
      '/api/health%2Fdeep',
    ]) {
      expectRewrite(await run({ host: APP, path }), `/x-app${path}`, `app${path}`);
      expectRewrite(await run({ host: ADMIN, path }), `/x-admin${path}`, `admin${path}`);
      expectRewrite(await run({ host: APEX, path }), `/x-product${path}`, `radice${path}`);
      expectDirect(await run({ host: SHOP, path }), 404, `negozio${path}`);
      expectDirect(await run({ host: 'api.localhost:3000', path }), 404, `api${path}`);
    }
  });

  it('02§Instradamento: /api/health/echo-headers prosegue su ogni host solo con APP_ENV=test', async () => {
    const path = '/api/health/echo-headers';
    vi.stubEnv('APP_ENV', 'test');
    for (const host of [...EVERY_HOST, null]) {
      expectNext(await run({ host, path }), where({ host, path }));
    }
    for (const appEnv of ['prod', 'dev', undefined, '', 'TEST', ' test']) {
      vi.stubEnv('APP_ENV', appEnv);
      const label = `APP_ENV=${String(appEnv)}`;
      expectRewrite(await run({ host: APP, path }), `/x-app${path}`, `${label}, app`);
      expectRewrite(await run({ host: ADMIN, path }), `/x-admin${path}`, `${label}, admin`);
      expectRewrite(await run({ host: APEX, path }), `/x-product${path}`, `${label}, radice`);
      expectDirect(await run({ host: SHOP, path }), 404, `${label}, negozio`);
      expectDirect(await run({ host: null, path }), 404, `${label}, senza Host`);
    }
  });

  it('02§Instradamento: APP_ENV si legge a ogni richiesta, non quando si crea il proxy', async () => {
    const path = '/api/health/echo-headers';
    vi.stubEnv('APP_ENV', 'prod');
    const proxyUnderTest = createProxy({ resolveHost: shops() });
    const call = async () => inspect(await proxyUnderTest(request({ host: APP, path })));
    expectRewrite(await call(), `/x-app${path}`, 'creato con prod');
    vi.stubEnv('APP_ENV', 'test');
    expectNext(await call(), 'poi test');
    vi.stubEnv('APP_ENV', 'prod');
    expectRewrite(await call(), `/x-app${path}`, 'di nuovo prod');
  });

  it('02§Instradamento: /api/webhooks/<…> prosegue solo su localhost e www.localhost; altrove segue le regole dell’host', async () => {
    const resolver = shops();
    for (const host of [APEX, WWW]) {
      for (const path of [
        '/api/webhooks/email',
        '/api/webhooks/stripe',
        '/api/webhooks/a/b',
        '/api/%77ebhooks/email',
      ]) {
        expectNext(await run({ host, path }, resolver), where({ host, path }));
      }
      for (const path of ['/api/webhooks', '/api/webhooksx/a', '/api/webhooks%2Femail']) {
        expectRewrite(await run({ host, path }, resolver), `/x-product${path}`, where({ host, path }));
      }
    }
    expect(resolver).not.toHaveBeenCalled();
    const path = '/api/webhooks/email';
    expectRewrite(await run({ host: APP, path }), `/x-app${path}`, 'app');
    expectRewrite(await run({ host: ADMIN, path }), `/x-admin${path}`, 'admin');
    for (const host of [SHOP, NO_SHOP, FOREIGN, 'api.localhost:3000']) {
      expectDirect(await run({ host, path }), 404, where({ host, path }));
    }
  });
});

describe('src/proxy.ts: negozi chiusi, errori e PUBLIC_BASE_DOMAIN', () => {
  it('02§Instradamento: per un negozio closed il sito risponde 404, mentre /gestione reindirizza comunque ad app', async () => {
    for (const path of ['/', '/pagina', '/prodotti?pagina=2']) {
      expectDirect(await run({ host: CLOSED, path }), 404, `closed${path}`);
    }
    expectDirect(await run({ host: CLOSED, path: '/api/x' }), 404, 'closed/api/x');
    for (const path of ['/gestione', '/gestione/ordini']) {
      expectRedirect(await run({ host: CLOSED, path }), 'https://app.localhost/n/negozio-chiuso', `closed${path}`);
    }
  });

  it('02§Instradamento: se resolveHost fallisce il proxy fallisce con lo stesso errore, mai con un 404', async () => {
    const failure = new Error('guasto del database (prova)');
    const resolver = vi.fn<HostResolver>().mockRejectedValue(failure);
    for (const path of ['/', '/gestione', '/api/x']) {
      await expect(createProxy({ resolveHost: resolver })(request({ host: SHOP, path })), path).rejects.toBe(failure);
    }
  });

  it('02§Instradamento: senza PUBLIC_BASE_DOMAIN /api/health prosegue e le altre richieste falliscono con «Manca PUBLIC_BASE_DOMAIN.», senza chiamare resolveHost', async () => {
    for (const value of [undefined, '']) {
      vi.stubEnv('PUBLIC_BASE_DOMAIN', value);
      const resolver = shops();
      const proxyUnderTest = createProxy({ resolveHost: resolver });
      const label = `PUBLIC_BASE_DOMAIN=${String(value)}`;
      expectNext(await inspect(await proxyUnderTest(request({ host: APP, path: '/api/health' }))), label);
      for (const send of [
        { host: APP, path: '/' },
        { host: ADMIN, path: '/api/auth/get-session' },
        { host: APEX, path: '/api/webhooks/email' },
        { host: SHOP, path: '/' },
        { host: SHOP, path: '/gestione' },
      ] satisfies Send[]) {
        await expect(proxyUnderTest(request(send)), `${label}, ${where(send)}`).rejects.toThrow(
          /^Manca PUBLIC_BASE_DOMAIN\.$/,
        );
      }
      expect(resolver, label).not.toHaveBeenCalled();
    }
  });

  it('02§Instradamento: PUBLIC_BASE_DOMAIN si legge a ogni richiesta, non quando si crea il proxy', async () => {
    const resolver = shops();
    const proxyUnderTest = createProxy({ resolveHost: resolver });
    const call = async (host: string) => inspect(await proxyUnderTest(request({ host, path: '/' })));
    expectRewrite(await call(APP), '/x-app', 'con localhost');
    vi.stubEnv('PUBLIC_BASE_DOMAIN', 'example.it');
    expectRewrite(await call('app.example.it'), '/x-app', 'con example.it, app.example.it');
    expect(resolver).not.toHaveBeenCalled();
    expectDirect(await call(APP), 404, 'con example.it, app.localhost è un host qualsiasi');
    expect(resolver).toHaveBeenCalledWith('app.localhost');
  });
});

describe('src/proxy.ts: NEG-010, host e aree', () => {
  it('NEG-010: i percorsi interni, anche codificati, rispondono 404 senza riscrittura e senza resolveHost, su ogni host e con ogni metodo', async () => {
    const resolver = shops();
    const internal = [
      '/x-admin',
      '/x-admin/utenti',
      '/x-app',
      '/x-gestione/negozio-a',
      '/x-site',
      '/x-product',
      '/x-qualsiasi',
      '/%78-admin',
      '/%78-gestione/negozio-a',
      '/n/negozio-a/%2e%2e/%2e%2e/x-admin',
      '/api/auth/%2e%2e/%2e%2e/x-site',
    ];
    for (const host of [...EVERY_HOST, null]) {
      for (const path of internal) {
        const origin: Readonly<Record<string, string>> = host === null ? {} : { origin: sameOrigin(host) };
        const sends: Send[] = [
          { host, path },
          { host, path, method: 'HEAD' },
          { host, path, method: 'POST' },
          { host, path, method: 'DELETE', headers: origin },
        ];
        for (const send of sends) {
          expectDirect(await run(send, resolver), 404, where(send));
        }
      }
    }
    expect(resolver).not.toHaveBeenCalled();
    vi.stubEnv('PUBLIC_BASE_DOMAIN', undefined);
    expectDirect(await run({ host: APP, path: '/x-admin' }, resolver), 404, 'senza PUBLIC_BASE_DOMAIN');
  });

  it('NEG-010: un % nel primo segmento o un segmento non decodificabile rispondono 404 senza riscrittura', async () => {
    const resolver = shops();
    const cases: ReadonlyArray<Send> = [
      { host: APP, path: '/%6E/negozio-a' },
      { host: APP, path: '/%61pi/auth/get-session' },
      { host: APEX, path: '/%61pi/health' },
      { host: APEX, path: '/%61pi/webhooks/email' },
      { host: SHOP, path: '/%67estione' },
      { host: SHOP, path: '/%70rodotti' },
      { host: APP, path: '/n/%E0%A4%A' },
      { host: APP, path: '/n/negozio-a/%' },
      { host: SHOP, path: '/prodotti/%ZZ' },
      { host: ADMIN, path: '/utenti/%C3%28' },
    ];
    for (const send of cases) {
      expectDirect(await run(send, resolver), 404, where(send));
    }
    // Come i percorsi interni: su ogni host e con ogni metodo, prima di NEG-011 (ordine 0, 3, 2, 1, 4–7).
    for (const host of [...EVERY_HOST, null]) {
      for (const path of ['/%6E/negozio-a', '/n/%E0%A4%A', '/prodotti/%ZZ']) {
        const origin: Readonly<Record<string, string>> = host === null ? {} : { origin: sameOrigin(host) };
        const sends: Send[] = [
          { host, path },
          { host, path, method: 'HEAD' },
          { host, path, method: 'POST' },
          { host, path, method: 'DELETE', headers: origin },
        ];
        for (const send of sends) {
          expectDirect(await run(send, resolver), 404, where(send));
        }
      }
    }
    // Il controllo dell'esenzione dei webhook non decodifica da sé: un segmento non decodificabile resta un 404.
    for (const send of [
      { host: APEX, path: '/api/webhooks/%ZZ', method: 'POST' },
      { host: WWW, path: '/api/%77ebhooks/%ZZ', method: 'POST' },
      { host: APP, path: '/api/webhooks/%ZZ', method: 'POST' },
    ] satisfies Send[]) {
      expectDirect(await run(send, resolver), 404, where(send));
    }
    expect(resolver).not.toHaveBeenCalled();
  });

  it('NEG-010: su admin.localhost /api/auth/<…> prosegue e tutto il resto va in /x-admin', async () => {
    const resolver = shops();
    for (const path of ['/api/auth/get-session', '/api/auth/sign-in/email', '/api/auth/two-factor/verify-totp']) {
      expectNext(await run({ host: ADMIN, path }, resolver), `admin${path}`);
    }
    for (const [path, rewrite] of [
      ['/', '/x-admin'],
      ['/utenti?pagina=2', '/x-admin/utenti?pagina=2'],
      ['/n/negozio-a', '/x-admin/n/negozio-a'],
      ['/admin', '/x-admin/admin'],
      ['/gestione', '/x-admin/gestione'],
      ['/api/x', '/x-admin/api/x'],
      ['/api/auth', '/x-admin/api/auth'],
      ['/api/authx/a', '/x-admin/api/authx/a'],
      ['/api/auth%2F..%2Fx', '/x-admin/api/auth%2F..%2Fx'],
      ['/utenti/%2e%2e%2f%2e%2e%2fx-app', '/x-admin/utenti/%2e%2e%2f%2e%2e%2fx-app'],
    ] as const) {
      expectRewrite(await run({ host: ADMIN, path }, resolver), rewrite, `admin${path}`);
    }
    expect(resolver).not.toHaveBeenCalled();
  });

  it('NEG-010: su app.localhost /api/auth/<…> prosegue, /n/<slug> va in /x-gestione/<slug> e il resto in /x-app', async () => {
    const resolver = shops();
    for (const path of [
      '/api/auth/get-session',
      '/api/auth/sign-in/email',
      '/api/auth/passkey/verify-authentication',
    ]) {
      expectNext(await run({ host: APP, path }, resolver), `app${path}`);
    }
    for (const [path, rewrite] of [
      ['/n/negozio-a', '/x-gestione/negozio-a'],
      ['/n/negozio-a/ordini?pagina=2', '/x-gestione/negozio-a/ordini?pagina=2'],
      ['/n/negozio-a/api/exports/x', '/x-gestione/negozio-a/api/exports/x'],
      ['/n/negozio-b/chiuso', '/x-gestione/negozio-b/chiuso'],
      ['/', '/x-app'],
      ['/n', '/x-app/n'],
      ['/admin', '/x-app/admin'],
      ['/gestione', '/x-app/gestione'],
      ['/invito/x', '/x-app/invito/x'],
      ['/sicurezza', '/x-app/sicurezza'],
      ['/recupera-password', '/x-app/recupera-password'],
      ['/api/x', '/x-app/api/x'],
      ['/api/auth', '/x-app/api/auth'],
      ['/api/authx/a', '/x-app/api/authx/a'],
      ['/api/auth%2F..%2Fx', '/x-app/api/auth%2F..%2Fx'],
      ['/invito/%2e%2e%2f%2e%2e%2fx-admin', '/x-app/invito/%2e%2e%2f%2e%2e%2fx-admin'],
    ] as const) {
      expectRewrite(await run({ host: APP, path }, resolver), rewrite, `app${path}`);
    }
    expect(resolver).not.toHaveBeenCalled();
  });

  it('NEG-010: su app.localhost uno slug fuori dal formato di NEG-001 risponde 404 senza riscrittura', async () => {
    const resolver = shops();
    for (const slug of [
      'NEGOZIO-A',
      'Negozio-a',
      'ab',
      'a'.repeat(41),
      '-negozio',
      'negozio-',
      '-',
      'negozio_a',
      'negozio.a',
      'negozio%20a',
      '%2e%2e%2f',
      '..%2f',
      'a%2Fb',
      '%2e%2e%2fx-admin',
      'negozio%2Da%2F..',
    ]) {
      for (const path of [`/n/${slug}`, `/n/${slug}/ordini`]) {
        expectDirect(await run({ host: APP, path }, resolver), 404, `app${path}`);
      }
    }
    expect(resolver).not.toHaveBeenCalled();
  });

  it('NEG-010: su app.localhost uno slug valido si riscrive con lo slug decodificato e il resto del percorso com’è arrivato', async () => {
    for (const [path, rewrite] of [
      ['/n/abc', '/x-gestione/abc'],
      [`/n/${'a'.repeat(40)}`, `/x-gestione/${'a'.repeat(40)}`],
      ['/n/a-b', '/x-gestione/a-b'],
      ['/n/0-9', '/x-gestione/0-9'],
      ['/n/negozio%2Da', '/x-gestione/negozio-a'],
      ['/n/negozio%2da/ordini%20nuovi?x=1', '/x-gestione/negozio-a/ordini%20nuovi?x=1'],
      ['/n/negozio-a/a%2Fb', '/x-gestione/negozio-a/a%2Fb'],
      ['/n/negozio-a/%2e%2e%2f%2e%2e%2fx-admin', '/x-gestione/negozio-a/%2e%2e%2f%2e%2e%2fx-admin'],
      ['/n/negozio-a/%2e%2e%2fnegozio-b', '/x-gestione/negozio-a/%2e%2e%2fnegozio-b'],
    ] as const) {
      expectRewrite(await run({ host: APP, path }), rewrite, `app${path}`);
    }
  });

  it('NEG-010: /n/%2e%2e/ e /n/../ arrivano al proxy come / e vanno in /x-app, mai in /x-gestione', async () => {
    for (const path of ['/n/%2e%2e/', '/n/../', '/n/%2E%2E/', '/n/.%2e/']) {
      const outcome = await run({ host: APP, path });
      expectRewrite(outcome, '/x-app', `app${path}`);
    }
  });

  it('NEG-010: localhost e www.localhost vanno nel sito del prodotto, anche /api/auth/*; gli altri sottodomini riservati rispondono 404 senza resolveHost', async () => {
    const resolver = shops();
    for (const host of [APEX, WWW]) {
      for (const [path, rewrite] of [
        ['/', '/x-product'],
        ['/prezzi?piano=base', '/x-product/prezzi?piano=base'],
        ['/n/negozio-a', '/x-product/n/negozio-a'],
        ['/gestione', '/x-product/gestione'],
        ['/api/auth/get-session', '/x-product/api/auth/get-session'],
        ['/api/x', '/x-product/api/x'],
      ] as const) {
        expectRewrite(await run({ host, path }, resolver), rewrite, where({ host, path }));
      }
    }
    for (const host of OTHER_RESERVED) {
      for (const path of ['/', '/gestione', '/n/negozio-a', '/api/auth/get-session', '/api/webhooks/email']) {
        expectDirect(await run({ host, path }, resolver), 404, where({ host, path }));
      }
    }
    expect(resolver).not.toHaveBeenCalled();
  });

  it("NEG-010: l'host viene solo dall'header Host, in minuscolo e senza porta, mai da request.nextUrl né da X-Forwarded-Host", async () => {
    const resolver = shops();
    expectRewrite(await run({ host: 'APP.LOCALHOST:3000', path: '/' }, resolver), '/x-app', 'in maiuscolo');
    expectRewrite(await run({ host: 'app.localhost', path: '/' }, resolver), '/x-app', 'senza porta');
    expectRewrite(await run({ host: 'Admin.Localhost:8080', path: '/' }, resolver), '/x-admin', 'altra porta');
    expectRewrite(
      await run({ host: APP, path: '/', headers: { 'x-forwarded-host': 'admin.localhost:3000' } }, resolver),
      '/x-app',
      'X-Forwarded-Host di admin',
    );
    expectRewrite(
      await run({ host: ADMIN, path: '/', headers: { 'x-forwarded-host': 'app.localhost:3000' } }, resolver),
      '/x-admin',
      'X-Forwarded-Host di app',
    );
    expectRewrite(
      await run({ host: SHOP, path: '/', headers: { 'x-forwarded-host': 'app.localhost:3000' } }, resolver),
      '/x-site',
      'negozio con X-Forwarded-Host di app',
    );
    // request.nextUrl è localhost:3000, cioè la radice: senza Host la richiesta non va nel sito del prodotto.
    expectDirect(await run({ host: null, path: '/' }, resolver), 404, 'senza Host');
    expectDirect(
      await run({ host: null, path: '/', headers: { 'x-forwarded-host': 'app.localhost:3000' } }, resolver),
      404,
      'senza Host, con X-Forwarded-Host',
    );
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(resolver).toHaveBeenCalledWith('negozio-a.localhost');
  });

  it('NEG-010: PUBLIC_BASE_DOMAIN si confronta in minuscolo', async () => {
    vi.stubEnv('PUBLIC_BASE_DOMAIN', 'LocalHost');
    const resolver = shops();
    expectRewrite(await run({ host: APP, path: '/' }, resolver), '/x-app', 'app');
    expectRewrite(await run({ host: ADMIN, path: '/' }, resolver), '/x-admin', 'admin');
    expectRewrite(await run({ host: APEX, path: '/' }, resolver), '/x-product', 'radice');
    expectDirect(await run({ host: 'api.localhost:3000', path: '/' }, resolver), 404, 'api');
    expect(resolver).not.toHaveBeenCalled();
    expectRewrite(await run({ host: SHOP, path: '/' }, resolver), '/x-site', 'negozio');
  });

  it('NEG-010: un Host assente, vuoto, con il punto finale o con la porta vuota risponde 404', async () => {
    for (const host of [
      null,
      '',
      ':3000',
      'app.localhost.',
      'app.localhost.:3000',
      'app.localhost:',
      'localhost.',
      'negozio-a.localhost.',
    ]) {
      for (const path of ['/', '/gestione', '/n/negozio-a']) {
        expectDirect(await run({ host, path }), 404, where({ host, path }));
      }
    }
  });

  it('NEG-010: sul sottodominio di un negozio /gestione reindirizza (302) ad app, /api risponde 404 e il resto va nel sito con il x-shop-id del negozio', async () => {
    for (const host of [SHOP, 'Negozio-A.LocalHost:3000', 'negozio-a.localhost']) {
      for (const path of ['/gestione', '/gestione/ordini', '/gestione?da=segnalibro']) {
        expectRedirect(await run({ host, path }), 'https://app.localhost/n/negozio-a', where({ host, path }));
      }
    }
    for (const path of ['/api', '/api/x', '/api/auth/get-session', '/api/webhooks/email', '/api/health/echo-headers']) {
      expectDirect(await run({ host: SHOP, path }), 404, `negozio${path}`);
    }
    for (const [path, rewrite] of [
      ['/', '/x-site'],
      ['/admin', '/x-site/admin'],
      ['/n/negozio-a', '/x-site/n/negozio-a'],
      ['/prodotti/a?b=1', '/x-site/prodotti/a?b=1'],
      ['/gestionex', '/x-site/gestionex'],
      ['/apix', '/x-site/apix'],
      ['/contatti/api', '/x-site/contatti/api'],
      // Il resto del percorso resta com'è arrivato: decodificato, porterebbe nel pannello o nel gestionale.
      ['/prodotti/%2e%2e%2f%2e%2e%2fx-admin', '/x-site/prodotti/%2e%2e%2f%2e%2e%2fx-admin'],
      [
        '/prodotti/%2e%2e%2f%2e%2e%2fx-gestione%2fnegozio-b',
        '/x-site/prodotti/%2e%2e%2f%2e%2e%2fx-gestione%2fnegozio-b',
      ],
      ['/prodotti/a%2Fb?c=1', '/x-site/prodotti/a%2Fb?c=1'],
      ['/prodotti/maglia%20blu', '/x-site/prodotti/maglia%20blu'],
    ] as const) {
      const outcome = await run({ host: SHOP, path, headers: CLIENT_INTERNAL });
      expectRewrite(outcome, rewrite, `negozio${path}`);
      expect(forwardedOf(outcome, path).get('x-shop-id'), `negozio${path}: x-shop-id`).toBe(SHOP_A.shopId);
    }
    const other = await run({ host: 'negozio-b.localhost:3000', path: '/', headers: { 'x-shop-id': SHOP_A.shopId } });
    expectRewrite(other, '/x-site', 'negozio-b');
    expect(forwardedOf(other, 'negozio-b').get('x-shop-id'), 'negozio-b: x-shop-id').toBe(SHOP_B.shopId);
    expectRedirect(
      await run({ host: 'negozio-b.localhost:3000', path: '/gestione' }),
      'https://app.localhost/n/negozio-b',
      'negozio-b/gestione',
    );
  });

  it('NEG-010: il 302 di /gestione porta al sottodominio che restituisce resolveHost', async () => {
    const resolver = vi.fn<HostResolver>(async (host) =>
      host === 'negozio-a.localhost' ? { ...SHOP_A, subdomain: 'negozio-x' } : null,
    );
    expectRedirect(
      await run({ host: SHOP, path: '/gestione' }, resolver),
      'https://app.localhost/n/negozio-x',
      'negozio-a',
    );
  });

  it('NEG-010: resolveHost si chiama una volta per richiesta, con l’host in minuscolo e senza porta, e il proxy non tiene una cache sua', async () => {
    const resolver = shops();
    const proxyUnderTest = createProxy({ resolveHost: resolver });
    await proxyUnderTest(request({ host: SHOP, path: '/' }));
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(resolver).toHaveBeenLastCalledWith('negozio-a.localhost');
    await proxyUnderTest(request({ host: 'NEGOZIO-A.localhost:3000', path: '/gestione' }));
    expect(resolver).toHaveBeenCalledTimes(2);
    expect(resolver).toHaveBeenLastCalledWith('negozio-a.localhost');
    await proxyUnderTest(request({ host: NO_SHOP, path: '/' }));
    await proxyUnderTest(request({ host: NO_SHOP, path: '/' }));
    expect(resolver).toHaveBeenCalledTimes(4);
    expect(resolver).toHaveBeenLastCalledWith('inesistente.localhost');
    const failure = new Error('guasto del database (prova)');
    resolver.mockRejectedValueOnce(failure);
    await expect(proxyUnderTest(request({ host: SHOP, path: '/' }))).rejects.toBe(failure);
    expect(resolver).toHaveBeenCalledTimes(5);
    expectRewrite(await inspect(await proxyUnderTest(request({ host: SHOP, path: '/' }))), '/x-site', 'dopo l’errore');
    expect(resolver).toHaveBeenCalledTimes(6);
  });

  it('NEG-010: un sottodominio senza negozio, o un host di un altro dominio, risponde 404, anche su /gestione', async () => {
    for (const host of [NO_SHOP, FOREIGN, LOOPBACK, 'negozio-a.example.com']) {
      for (const path of ['/', '/gestione', '/gestione/ordini', '/api/x', '/n/negozio-a']) {
        expectDirect(await run({ host, path }), 404, where({ host, path }));
      }
    }
  });

  it('NEG-010: le aree della piattaforma rispondono solo sugli host esatti, non su host con più etichette o di un altro dominio', async () => {
    for (const host of [
      'admin.negozio-a.localhost:3000',
      'app.app.localhost:3000',
      'www.app.localhost:3000',
      'admin.example.com',
      'app.example.com',
      'www.example.com',
      'evillocalhost:3000',
      'appx.localhost:3000',
      'xadmin.localhost:3000',
    ]) {
      for (const path of ['/', '/n/negozio-a', '/api/auth/get-session', '/api/webhooks/email', '/utenti']) {
        expectDirect(await run({ host, path }), 404, where({ host, path }));
      }
    }
  });
});

describe('src/proxy.ts: NEG-011, controllo di Origin', () => {
  const MODIFYING = ['POST', 'PUT', 'PATCH', 'DELETE', 'PROPFIND'];

  it('NEG-011: POST, PUT, PATCH, DELETE e PROPFIND senza Origin rispondono 403 su ogni host, senza chiamare resolveHost', async () => {
    const resolver = shops();
    for (const method of MODIFYING) {
      for (const host of [...EVERY_HOST, null]) {
        for (const path of ['/', '/api/x', '/api/auth/sign-in/email', '/n/negozio-a/api/ordini', '/gestione']) {
          const send: Send = { host, path, method, headers: { cookie: SESSION_COOKIE } };
          expectDirect(await run(send, resolver), 403, where(send));
        }
      }
    }
    expect(resolver).not.toHaveBeenCalled();
  });

  it('NEG-011: una POST da negozio-b.localhost verso app.localhost è rifiutata (403) anche con il cookie della sessione simulata', async () => {
    for (const path of ['/api/auth/sign-in/email', '/api/x', '/n/negozio-a/api/ordini', '/']) {
      const send: Send = {
        host: APP,
        path,
        method: 'POST',
        headers: { origin: 'http://negozio-b.localhost:3000', cookie: SESSION_COOKIE },
      };
      expectDirect(await run(send), 403, where(send));
    }
  });

  it('NEG-011: un Origin vuoto, null, non interpretabile, non canonico, con un percorso, con un altro schema, host o porta, o con più valori riceve 403', async () => {
    const resolver = shops();
    for (const origin of [
      '',
      'null',
      'non-un-indirizzo',
      'app.localhost:3000',
      'http://app.localhost:3000/',
      'http://app.localhost:3000/percorso',
      'http://app.localhost:3000?x=1',
      'http://app.localhost:3000#frammento',
      'http://utente@app.localhost:3000',
      'http://APP.localhost:3000',
      'http://app.localhost:03000',
      'ftp://app.localhost:3000',
      'ws://app.localhost:3000',
      'https://app.localhost:3000',
      'http://app.localhost:3001',
      'http://app.localhost',
      'http://app.localhost.:3000',
      'http://negozio-b.localhost:3000',
      'http://admin.localhost:3000',
      'http://localhost:3000',
      'http://app.localhost:3000, http://app.localhost:3000',
    ]) {
      const send: Send = { host: APP, path: '/api/auth/sign-in/email', method: 'POST', headers: { origin } };
      expectDirect(await run(send, resolver), 403, `Origin «${origin}»`);
    }
    const shopSend: Send = {
      host: SHOP,
      path: '/contatti',
      method: 'POST',
      headers: { origin: 'https://negozio-a.localhost:3000' },
    };
    expectDirect(await run(shopSend, resolver), 403, 'negozio, Origin https su una richiesta http');
    expect(resolver).not.toHaveBeenCalled();
  });

  it("NEG-011: con un Origin che coincide con la richiesta (schema, host e porta) prosegue, anche con l'Host in maiuscolo", async () => {
    const cases: ReadonlyArray<{ send: Send; rewrite?: string }> = [
      { send: { host: APP, path: '/api/auth/sign-in/email' } },
      { send: { host: 'APP.LOCALHOST:3000', path: '/api/auth/sign-in/email' } },
      { send: { host: 'app.localhost', path: '/api/auth/sign-in/email' } },
      { send: { host: ADMIN, path: '/utenti' }, rewrite: '/x-admin/utenti' },
      { send: { host: APP, path: '/n/negozio-a/api/ordini' }, rewrite: '/x-gestione/negozio-a/api/ordini' },
      { send: { host: APEX, path: '/' }, rewrite: '/x-product' },
      { send: { host: SHOP, path: '/contatti' }, rewrite: '/x-site/contatti' },
      { send: { host: LOOPBACK, path: '/api/health' } },
    ];
    for (const { send, rewrite } of cases) {
      for (const method of MODIFYING) {
        const host = send.host ?? APP;
        const withOrigin: Send = { ...send, method, headers: { origin: sameOrigin(host.toLowerCase()) } };
        const outcome = await run(withOrigin);
        if (rewrite === undefined) expectNext(outcome, where(withOrigin));
        else expectRewrite(outcome, rewrite, where(withOrigin));
      }
    }
  });

  it('NEG-011: lo schema di Origin si confronta con quello di request.nextUrl (https dietro Caddy)', async () => {
    const secure = (host: string, origin: string): Send => ({
      host,
      path: '/api/auth/sign-in/email',
      method: 'POST',
      scheme: 'https',
      headers: { origin },
    });
    expectNext(await run(secure(APP, 'https://app.localhost:3000')), 'https, stesso schema');
    expectNext(await run(secure('app.localhost', 'https://app.localhost')), 'https senza porta');
    expectDirect(await run(secure(APP, 'http://app.localhost:3000')), 403, 'https con Origin http');
    expectDirect(await run(secure('app.localhost', 'https://app.localhost:443')), 403, 'porta predefinita scritta');
  });

  it("NEG-011: X-Forwarded-Host non conta: Origin si confronta solo con l'header Host", async () => {
    const forged: Send = {
      host: APP,
      path: '/api/auth/sign-in/email',
      method: 'POST',
      headers: { origin: 'http://negozio-b.localhost:3000', 'x-forwarded-host': 'negozio-b.localhost:3000' },
    };
    expectDirect(await run(forged), 403, 'Origin uguale a X-Forwarded-Host, diverso da Host');
    const genuine: Send = {
      host: APP,
      path: '/api/auth/sign-in/email',
      method: 'POST',
      headers: { origin: 'http://app.localhost:3000', 'x-forwarded-host': 'negozio-b.localhost:3000' },
    };
    expectNext(await run(genuine), 'Origin uguale a Host, con un X-Forwarded-Host diverso');
  });

  it('NEG-011: X-Forwarded-Proto mandato dal client non conta: lo schema è quello di request.nextUrl', async () => {
    const send = (scheme: 'http' | 'https', origin: string, forwardedProto: string): Send => ({
      host: APP,
      path: '/api/auth/sign-in/email',
      method: 'POST',
      scheme,
      headers: { origin, 'x-forwarded-proto': forwardedProto },
    });
    expectDirect(
      await run(send('http', 'https://app.localhost:3000', 'https')),
      403,
      'http, Origin e X-Forwarded-Proto https',
    );
    expectNext(await run(send('https', 'https://app.localhost:3000', 'http')), 'https, X-Forwarded-Proto http');
    expectNext(await run(send('http', 'http://app.localhost:3000', 'https')), 'http, X-Forwarded-Proto https');
  });

  it('NEG-011: GET, HEAD e OPTIONS non guardano Origin', async () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const variants: ReadonlyArray<Readonly<Record<string, string>>> = [
        {},
        { origin: 'http://negozio-b.localhost:3000' },
        { origin: 'null' },
      ];
      for (const headers of variants) {
        expectNext(await run({ host: APP, path: '/api/auth/get-session', method, headers }), `${method} app`);
        expectRewrite(await run({ host: APP, path: '/', method, headers }), '/x-app', `${method} app/`);
        expectRewrite(await run({ host: SHOP, path: '/', method, headers }), '/x-site', `${method} negozio`);
      }
    }
  });

  it('NEG-011: /api/webhooks/<…> è esente solo su localhost e www.localhost; su ogni altro host, senza Origin, riceve 403', async () => {
    const resolver = shops();
    for (const host of [APEX, WWW]) {
      for (const path of ['/api/webhooks/email', '/api/webhooks/stripe', '/api/%77ebhooks/email']) {
        const variants: ReadonlyArray<Readonly<Record<string, string>>> = [
          {},
          { origin: 'https://fornitore.example.com' },
        ];
        for (const headers of variants) {
          for (const method of ['POST', 'PUT', 'DELETE']) {
            expectNext(await run({ host, path, method, headers }, resolver), `${method} ${host}${path}`);
          }
        }
      }
    }
    for (const host of [APP, ADMIN, SHOP, NO_SHOP, FOREIGN, LOOPBACK, ...OTHER_RESERVED, null]) {
      for (const path of ['/api/webhooks/email', '/api/webhooks/stripe']) {
        expectDirect(await run({ host, path, method: 'POST' }, resolver), 403, where({ host, path, method: 'POST' }));
      }
    }
    expect(resolver).not.toHaveBeenCalled();
  });

  it('NEG-011: sulla radice /api/webhooks senza altri segmenti, /api/webhooksx e un /api/webhooks codificato in un solo segmento non sono esenti', async () => {
    for (const host of [APEX, WWW]) {
      for (const path of [
        '/api/webhooks',
        '/api/webhooksx/a',
        '/api/webhooks%2Femail',
        '/api/webhooks%2F..%2Faccount/recovery-phone',
      ]) {
        expectDirect(await run({ host, path, method: 'POST' }), 403, where({ host, path, method: 'POST' }));
      }
    }
  });

  it('NEG-011: POST /api/health senza Origin risponde 403, anche sui percorsi del punto 1; con Origin uguale prosegue', async () => {
    vi.stubEnv('APP_ENV', 'test');
    for (const host of [APEX, APP, SHOP, FOREIGN, LOOPBACK]) {
      for (const path of ['/api/health', '/api/health/deep', '/api/health/echo-headers']) {
        expectDirect(await run({ host, path, method: 'POST' }), 403, where({ host, path, method: 'POST' }));
        expectNext(
          await run({ host, path, method: 'POST', headers: { origin: sameOrigin(host) } }),
          `${where({ host, path, method: 'POST' })} con Origin`,
        );
      }
    }
  });
});

// OPS-040 (08 §Intestazioni di sicurezza; OPS-T09, note del piano): su ogni strada che prosegue (next e riscritture) il
// proxy mette la CSP con il nonce della richiesta sia fra gli header che arrivano all'app (Next.js legge il nonce da
// `content-security-policy` della richiesta e lo mette da sé sui suoi script), sia sulla risposta, insieme a
// X-Content-Type-Options, Referrer-Policy e Permissions-Policy. Il nonce della CSP è lo stesso di x-nonce. La CSP
// mandata dal client si sostituisce sempre. NODE_ENV, SENTRY_DSN, S3_ENDPOINT e S3_BUCKET si leggono a ogni
// richiesta (FON-002: niente letture all'importazione). Le risposte dirette (403, 404) e il 302 restano come in NEG-T04.
describe('src/proxy.ts: OPS-040, intestazioni di sicurezza', () => {
  const DSN = 'https://chiave-finta-ops-t09@o4500000000000001.ingest.de.sentry.io/4500000000000002';
  const PROVIDER_ENV = {
    NODE_ENV: 'production',
    SENTRY_DSN: DSN,
    S3_ENDPOINT: 'https://s3.eu-central-003.backblazeb2.com',
    S3_BUCKET: 'negozi-prova',
  } as const;
  /** La CSP attesa in produzione con PROVIDER_ENV, per il nonce dato. */
  const productionPolicy = (nonce: string) =>
    [
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https://negozi-prova.s3.eu-central-003.backblazeb2.com",
      "connect-src 'self' https://o4500000000000001.ingest.de.sentry.io",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self' https://checkout.stripe.com https://billing.stripe.com https://invoice.stripe.com",
    ].join('; ');
  const OTHER_HEADERS = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  } as const;
  /** Le strade che proseguono, come in «header interni, matcher ed esportazioni», più una pagina che non esiste. */
  const CONTINUING: ReadonlyArray<{ host: string; path: string; rewrite?: string }> = [
    { host: APEX, path: '/api/health' },
    { host: SHOP, path: '/api/health/deep' },
    { host: APP, path: '/api/auth/get-session' },
    { host: ADMIN, path: '/api/auth/get-session' },
    { host: WWW, path: '/api/webhooks/email' },
    { host: APEX, path: '/', rewrite: '/x-product' },
    { host: ADMIN, path: '/accedi', rewrite: '/x-admin/accedi' },
    { host: APP, path: '/accedi', rewrite: '/x-app/accedi' },
    { host: APP, path: '/n/negozio-a', rewrite: '/x-gestione/negozio-a' },
    { host: SHOP, path: '/', rewrite: '/x-site' },
    { host: APP, path: '/favicon.ico', rewrite: '/x-app/favicon.ico' },
    { host: SHOP, path: '/pagina-che-non-esiste', rewrite: '/x-site/pagina-che-non-esiste' },
  ];

  const stubProviderEnv = () => {
    for (const [name, value] of Object.entries(PROVIDER_ENV)) vi.stubEnv(name, value);
  };

  it('OPS-040: su ogni strada che prosegue la risposta ha la CSP con il nonce di x-nonce e le altre tre intestazioni, e la stessa CSP arriva all’app', async () => {
    stubProviderEnv();
    for (const route of CONTINUING) {
      const send: Send = { host: route.host, path: route.path, headers: CLIENT_OTHER };
      const label = where(send);
      const outcome = await run(send);
      if (route.rewrite === undefined) expectNext(outcome, label);
      else expectRewrite(outcome, route.rewrite, label);
      const forwarded = forwardedOf(outcome, label);
      const nonce = forwarded.get('x-nonce') ?? '';
      expectNonce(nonce, label);
      expect(outcome.response.get('content-security-policy'), `${label}: CSP della risposta`).toBe(
        productionPolicy(nonce),
      );
      expect(forwarded.get('content-security-policy'), `${label}: CSP della richiesta per Next.js`).toBe(
        productionPolicy(nonce),
      );
      for (const [name, value] of Object.entries(OTHER_HEADERS)) {
        expect(outcome.response.get(name), `${label}: ${name}`).toBe(value);
      }
    }
  });

  it('OPS-040: la CSP (e la CSP report-only) mandata dal client non arriva all’app: Next.js legge il nonce dalla CSP del proxy', async () => {
    stubProviderEnv();
    const clientPolicy = "script-src * 'unsafe-inline' 'nonce-SCELTO-DAL-CLIENT'";
    for (const send of [
      { host: APP, path: '/accedi' },
      { host: SHOP, path: '/' },
      { host: APEX, path: '/api/health' },
    ] satisfies Send[]) {
      const outcome = await run({
        ...send,
        headers: {
          ...CLIENT_INTERNAL,
          'content-security-policy': clientPolicy,
          'content-security-policy-report-only': clientPolicy,
        },
      });
      const forwarded = forwardedOf(outcome, where(send));
      const nonce = forwarded.get('x-nonce') ?? '';
      expect(forwarded.get('content-security-policy'), where(send)).toBe(productionPolicy(nonce));
      expect(forwarded.has('content-security-policy-report-only'), `${where(send)}: report-only`).toBe(false);
    }
  });

  it('OPS-040: il nonce della CSP è nuovo a ogni richiesta e uguale a x-nonce', async () => {
    const proxyUnderTest = createProxy({ resolveHost: shops() });
    const nonces: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const outcome = await inspect(await proxyUnderTest(request({ host: APP, path: '/accedi' })));
      const nonce = forwardedOf(outcome, 'app/accedi').get('x-nonce') ?? '';
      const policy = outcome.response.get('content-security-policy') ?? '';
      expect(policy, 'nonce della CSP').toContain(`'nonce-${nonce}'`);
      expect(policy.match(/'nonce-[^']*'/g), 'un solo nonce').toHaveLength(1);
      nonces.push(nonce);
    }
    expect(new Set(nonces).size).toBe(3);
  });

  it("OPS-040: l'ambiente si legge a ogni richiesta: 'unsafe-eval' solo con NODE_ENV=development, Sentry solo con un DSN vero", async () => {
    const proxyUnderTest = createProxy({ resolveHost: shops() });
    const policyNow = async () =>
      (await inspect(await proxyUnderTest(request({ host: APP, path: '/accedi' })))).response.get(
        'content-security-policy',
      ) ?? '';
    stubProviderEnv();
    expect(await policyNow()).not.toContain("'unsafe-eval'");
    expect(await policyNow()).toContain('https://o4500000000000001.ingest.de.sentry.io');
    vi.stubEnv('NODE_ENV', 'development');
    expect(await policyNow()).toMatch(/script-src [^;]*'unsafe-eval'/);
    vi.stubEnv('NODE_ENV', 'test');
    expect(await policyNow()).not.toContain("'unsafe-eval'");
    vi.stubEnv('SENTRY_DSN', 'placeholder-sentry-dsn');
    expect(await policyNow()).toMatch(/connect-src 'self'(;|$)/);
  });

  it('OPS-040: le risposte dirette (403, 404) e il 302 di /gestione restano senza header della richiesta, come in NEG-T04', async () => {
    stubProviderEnv();
    expectDirect(await run({ host: NO_SHOP, path: '/' }), 404, 'negozio inesistente');
    expectDirect(await run({ host: APP, path: '/x-app' }), 404, 'percorso interno');
    expectDirect(await run({ host: APP, path: '/api/x', method: 'POST' }), 403, 'POST senza Origin');
    expectRedirect(await run({ host: SHOP, path: '/gestione' }), 'https://app.localhost/n/negozio-a', '/gestione');
  });
});

describe('src/proxy.ts: log', () => {
  it('00§4.2: il proxy non scrive nulla nel log, in next, riscritture, 302, 403, 404 e con resolveHost che fallisce', async () => {
    const failure = new Error('guasto del database (prova)');
    const output = await logsDuring(async () => {
      const sends: Send[] = [
        { host: APEX, path: '/api/health', headers: { ...CLIENT_INTERNAL, ...CLIENT_OTHER } },
        { host: APP, path: '/api/auth/get-session', headers: CLIENT_OTHER },
        { host: APP, path: '/n/negozio-a/ordini', headers: CLIENT_OTHER },
        { host: SHOP, path: '/', headers: CLIENT_INTERNAL },
        { host: SHOP, path: '/gestione' },
        { host: APP, path: '/api/x', method: 'POST', headers: { cookie: SESSION_COOKIE } },
        { host: APP, path: '/n/NEGOZIO-A' },
        { host: APP, path: '/%78-admin' },
        { host: NO_SHOP, path: '/' },
        { host: null, path: '/' },
      ];
      for (const send of sends) await run(send);
      const failing = createProxy({ resolveHost: vi.fn<HostResolver>().mockRejectedValue(failure) });
      await expect(failing(request({ host: SHOP, path: '/' }))).rejects.toBe(failure);
      vi.stubEnv('PUBLIC_BASE_DOMAIN', undefined);
      await expect(createProxy({ resolveHost: shops() })(request({ host: APP, path: '/' }))).rejects.toThrow();
    });
    expect(output).toEqual([]);
  });
});

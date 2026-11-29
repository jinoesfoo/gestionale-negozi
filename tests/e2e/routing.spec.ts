import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { closeFixtureShops, fixtureShopId } from './support/fixture-shops';
import { expectArea, expectAreaNotFound, expectProxyNotFound, rawRequest, rewriteOf } from './support/raw-request';

// Instradamento per host con l'app vera (02 §Instradamento, NEG-010; NEG-T04, nota (7) del piano): `next dev` avviato
// da Playwright con APP_ENV=test e PUBLIC_BASE_DOMAIN=localhost, i negozi negozio-a e negozio-b creati dal progetto
// `fixture-shops`, così resolve_host li trova davvero. Le aree sono ancora vuote: una riscrittura si riconosce
// dall'header x-middleware-rewrite, e un 404 del proxy dal corpo vuoto (support/raw-request.ts). In locale non c'è
// Caddy: le prove degli header interni misurano solo il livello del proxy.

const APEX = 'localhost:3000';
const WWW = 'www.localhost:3000';
const ADMIN = 'admin.localhost:3000';
const APP = 'app.localhost:3000';
const SHOP_A = 'negozio-a.localhost:3000';

test.afterAll(async () => {
  await closeFixtureShops();
});

test('NEG-010: negozio-a.localhost/gestione e /gestione/ordini reindirizzano (302) a https://app.localhost/n/negozio-a', async () => {
  for (const path of ['/gestione', '/gestione/ordini']) {
    const reply = await rawRequest({ host: SHOP_A, path });
    expect(reply.status, path).toBe(302);
    expect(reply.headers.location, path).toBe('https://app.localhost/n/negozio-a');
  }
});

test('NEG-010: un sottodominio senza negozio risponde con il 404 del proxy anche su /gestione', async () => {
  const host = `inesistente-${randomBytes(4).toString('hex')}.localhost:3000`;
  expectProxyNotFound(await rawRequest({ host, path: '/gestione' }), `${host}/gestione`);
});

test('NEG-010: negozio-a.localhost/admin e /n/negozio-a rispondono 404 dentro il sito del negozio', async () => {
  expectAreaNotFound(await rawRequest({ host: SHOP_A, path: '/admin' }), '/x-site/admin', 'negozio-a/admin');
  expectAreaNotFound(
    await rawRequest({ host: SHOP_A, path: '/n/negozio-a' }),
    '/x-site/n/negozio-a',
    'negozio-a/n/negozio-a',
  );
});

test('NEG-010: negozio-a.localhost/api/auth/get-session risponde con il 404 del proxy', async () => {
  expectProxyNotFound(await rawRequest({ host: SHOP_A, path: '/api/auth/get-session' }), 'negozio-a/api/auth');
});

test('NEG-010: admin.localhost/n/negozio-a e app.localhost/admin rispondono 404 nelle loro aree', async () => {
  expectAreaNotFound(
    await rawRequest({ host: ADMIN, path: '/n/negozio-a' }),
    '/x-admin/n/negozio-a',
    'admin/n/negozio-a',
  );
  expectAreaNotFound(await rawRequest({ host: APP, path: '/admin' }), '/x-app/admin', 'app/admin');
});

test('NEG-010: i percorsi interni, anche codificati, rispondono con il 404 del proxy', async () => {
  for (const path of ['/x-gestione/negozio-a', '/%78-admin', '/%78-gestione/negozio-a']) {
    expectProxyNotFound(await rawRequest({ host: APP, path }), `app${path}`);
  }
  for (const host of [SHOP_A, ADMIN, APEX]) {
    expectProxyNotFound(await rawRequest({ host, path: '/x-site' }), `${host}/x-site`);
  }
});

test('NEG-010: i percorsi interni rispondono con il 404 del proxy anche con gli header di prefetch mandati dal client', async () => {
  // Un matcher con has o missing salterebbe il proxy per queste richieste (NEG-T04, nota (2)(j)).
  const prefetch = { 'next-router-prefetch': '1', purpose: 'prefetch', rsc: '1' };
  for (const [host, path] of [
    [APP, '/x-admin'],
    [SHOP_A, '/x-gestione/negozio-b'],
  ] as const) {
    expectProxyNotFound(await rawRequest({ host, path, headers: prefetch }), `${host}${path} con prefetch`);
  }
});

test('NEG-010: su app.localhost gli slug fuori dal formato rispondono con il 404 del proxy', async () => {
  for (const path of ['/n/NEGOZIO-A', '/n/%2e%2e%2f', '/n/..%2f']) {
    expectProxyNotFound(await rawRequest({ host: APP, path }), `app${path}`);
  }
});

test('NEG-010: app.localhost/n/%2e%2e/, mandato così, arriva come / e si riscrive in /x-app, mai in /x-gestione', async () => {
  // Lo stato non si guarda: cambierà quando /x-app avrà la sua pagina (NEG-T04, nota (9)).
  expectArea(await rawRequest({ host: APP, path: '/n/%2e%2e/' }), '/x-app', 'app/n/%2e%2e/');
});

test('NEG-010: app.localhost/n/NEGOZIO-A/ non arriva mai in /x-gestione', async () => {
  // Riceve prima il reindirizzamento della barra finale di Next.js verso /n/NEGOZIO-A (NEG-T04, nota (9)), che dipende
  // dalla configurazione di Next.js: lo stato esatto (oggi 308) non si guarda. Con la barra finale tenuta da Next.js la
  // richiesta arriverebbe al proxy, che risponde 404: in nessun caso 200.
  const reply = await rawRequest({ host: APP, path: '/n/NEGOZIO-A/' });
  expect(reply.status, 'app/n/NEGOZIO-A/').not.toBe(200);
  expect(rewriteOf(reply) ?? '', 'app/n/NEGOZIO-A/: x-middleware-rewrite').not.toMatch(/^\/x-gestione/);
});

test('NEG-010: app.localhost/n/negozio-a/ordini?pagina=2 si riscrive in /x-gestione/negozio-a/ordini?pagina=2', async () => {
  // Lo stato non si guarda: cambierà con le pagine e requireShopAccess di ACC-T05.
  expectArea(
    await rawRequest({ host: APP, path: '/n/negozio-a/ordini?pagina=2' }),
    '/x-gestione/negozio-a/ordini?pagina=2',
    'app/n/negozio-a/ordini',
  );
});

test("02§Instradamento: x-middleware-subrequest, x-shop-id e x-nonce mandati dal client non arrivano mai all'app (GET /api/health/echo-headers)", async () => {
  const sent = {
    'x-middleware-subrequest': 'middleware:middleware:middleware:middleware:middleware',
    'x-shop-id': await fixtureShopId('negozio-b'),
    'x-nonce': 'NONCE-MANDATO-DAL-CLIENT',
  };
  for (const host of [SHOP_A, APP, ADMIN, APEX, '127.0.0.1:3000']) {
    const nonces: unknown[] = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const reply = await rawRequest({ host, path: '/api/health/echo-headers', headers: sent });
      expect(reply.status, host).toBe(200);
      const echoed = JSON.parse(reply.body) as Record<string, unknown>;
      expect(echoed['x-middleware-subrequest'], `${host}: x-middleware-subrequest`).toBeNull();
      expect(echoed['x-shop-id'], `${host}: x-shop-id`).toBeNull();
      expect(typeof echoed['x-nonce'], `${host}: x-nonce`).toBe('string');
      expect(echoed['x-nonce'], `${host}: x-nonce del client`).not.toBe(sent['x-nonce']);
      nonces.push(echoed['x-nonce']);
    }
    expect(nonces[0], `${host}: x-nonce nuovo a ogni richiesta`).not.toBe(nonces[1]);
  }
});

test('02§Instradamento: /api/health risponde 200 su ogni host', async () => {
  for (const host of [
    SHOP_A,
    APP,
    ADMIN,
    APEX,
    WWW,
    'api.localhost:3000',
    'sconosciuto.example.com',
    '127.0.0.1:3000',
  ]) {
    expect((await rawRequest({ host, path: '/api/health' })).status, host).toBe(200);
  }
});

test('02§Instradamento: GET /api/webhooks/email sulla radice e su www arriva alla route, che risponde 405', async () => {
  for (const host of [APEX, WWW]) {
    expect((await rawRequest({ host, path: '/api/webhooks/email' })).status, `${host}: 405 della route`).toBe(405);
  }
});

test('02§Instradamento: GET /api/webhooks/email su app.localhost resta nell’area e su un negozio riceve il 404 del proxy', async () => {
  expectAreaNotFound(
    await rawRequest({ host: APP, path: '/api/webhooks/email' }),
    '/x-app/api/webhooks/email',
    'app/api/webhooks/email',
  );
  expectProxyNotFound(await rawRequest({ host: SHOP_A, path: '/api/webhooks/email' }), 'negozio-a/api/webhooks');
});

test('02§Instradamento: localhost/ e www.localhost/ vanno nel sito del prodotto; api.localhost/ risponde con il 404 del proxy', async () => {
  for (const host of [APEX, WWW]) {
    expectArea(await rawRequest({ host, path: '/' }), '/x-product', `${host}/`);
  }
  expectProxyNotFound(await rawRequest({ host: 'api.localhost:3000', path: '/' }), 'api.localhost/');
});

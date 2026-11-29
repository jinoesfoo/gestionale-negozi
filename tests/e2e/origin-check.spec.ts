import { expect, test } from '@playwright/test';
import { expectProxyForbidden, rawRequest, rewriteOf } from './support/raw-request';

// NEG-011 con l'app vera (02 NEG-011 e §Instradamento, punto 2; NEG-T04, note (3), (5)(d) e (7) del piano): una
// richiesta che modifica dati senza un Origin uguale alla richiesta riceve il 403 del proxy, anche con il cookie della
// «sessione simulata» (nome e valore inventati: la sessione vera arriva con ACC-T01, che ripete la prova). Fa eccezione
// /api/webhooks/<…>, solo sulla radice e su www.

const APEX = 'localhost:3000';
const WWW = 'www.localhost:3000';
const APP = 'app.localhost:3000';
const SESSION_COOKIE = 'better-auth.session_token=sessione-simulata-neg-t04';
const SIGN_IN = '/api/auth/sign-in/email';

test('NEG-011: una POST da http://negozio-b.localhost:3000 verso app.localhost/api/auth/sign-in/email riceve 403, anche con il cookie della sessione simulata', async () => {
  const reply = await rawRequest({
    host: APP,
    path: SIGN_IN,
    method: 'POST',
    headers: {
      origin: 'http://negozio-b.localhost:3000',
      cookie: SESSION_COOKIE,
      'content-type': 'application/json',
    },
    body: '{}',
  });
  expectProxyForbidden(reply, 'Origin di negozio-b');
});

test('NEG-011: POST, PUT, PATCH e DELETE senza Origin verso app.localhost/api/auth/sign-in/email ricevono 403', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    expectProxyForbidden(
      await rawRequest({ host: APP, path: SIGN_IN, method, headers: { cookie: SESSION_COOKIE } }),
      `${method} senza Origin`,
    );
  }
});

test('NEG-011: POST /api/health senza Origin riceve il 403 del proxy', async () => {
  expectProxyForbidden(await rawRequest({ host: APEX, path: '/api/health', method: 'POST' }), 'senza Origin');
});

test("NEG-011: POST /api/health con Origin uguale all'host arriva alla route, che risponde 405", async () => {
  const same = await rawRequest({
    host: APEX,
    path: '/api/health',
    method: 'POST',
    headers: { origin: 'http://localhost:3000' },
  });
  expect(same.status, 'con Origin uguale').toBe(405);
});

test('NEG-011: sulla radice e su www una POST senza Origin a /api/webhooks/<…> arriva a Next.js, senza il 403 del proxy', async () => {
  for (const host of [APEX, WWW]) {
    const reply = await rawRequest({ host, path: '/api/webhooks/prova-e2e', method: 'POST' });
    // Nessuna route per /api/webhooks/prova-e2e: risponde la pagina 404 di Next.js, che ha un corpo.
    expect(reply.status, `${host}: 404 di Next.js`).toBe(404);
    expect(reply.body, `${host}: corpo della pagina 404`).not.toBe('');
    expect(rewriteOf(reply), `${host}: x-middleware-rewrite`).toBeUndefined();
  }
});

test('NEG-011: su app.localhost una POST senza Origin a /api/webhooks/<…> riceve il 403 del proxy', async () => {
  expectProxyForbidden(
    await rawRequest({ host: APP, path: '/api/webhooks/prova-e2e', method: 'POST' }),
    'app.localhost/api/webhooks',
  );
});

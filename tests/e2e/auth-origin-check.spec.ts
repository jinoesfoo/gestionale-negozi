import { expect, test } from '@playwright/test';
import { createTestUser, deleteTestUsers, type TestUser } from '../fixtures/auth';
import { closeJobsPool, deleteQueuedEmails } from './support/jobs-pool';
import { closeOwnerPool, ownerPool } from './support/owner-pool';
import { expectProxyForbidden, type RawReply, rawRequest } from './support/raw-request';

// NEG-011 con una sessione vera (02 NEG-011; NEG-T04, nota (5)(d) del piano; 03 ACC-T01): la prova di
// tests/e2e/origin-check.spec.ts, di NEG-T04, usa un cookie di sessione simulato; ACC-T01 la ripete con una sessione
// vera. Login con password su app.localhost (utente scritto dal proprietario, tests/fixtures/auth.ts), poi una POST con
// l'Origin di negozio-b e il cookie __Host-ba.session_token riceve il 403 del proxy, e la sessione resta; con l'Origin
// di app la stessa richiesta arriva a Better Auth e chiude la sessione. Da ACC-T04 il login, da un browser nuovo,
// accoda l'email di ACC-005 (03): la fine del file la cancella con l'utente.

const APP = 'app.localhost:3000';
const SIGN_IN = '/api/auth/sign-in/email';
const JSON_TYPE = { 'content-type': 'application/json' };

/** La coppia `nome=valore` del cookie impostato dalla risposta, o undefined. */
function cookiePairOf(reply: RawReply, name: string): string | undefined {
  const header = reply.headers['set-cookie'];
  const lines = Array.isArray(header) ? header : header === undefined ? [] : [header];
  return lines.map((line) => line.split(';')[0] ?? '').find((pair) => pair.startsWith(`${name}=`));
}

test.describe('NEG-011 con una sessione vera (ACC-T01)', () => {
  let user: TestUser | undefined;

  test.beforeAll(async () => {
    user = await createTestUser(ownerPool(), 'e2e-origine');
  });

  test.afterAll(async () => {
    if (user !== undefined) {
      await deleteQueuedEmails([user.email]);
      await deleteTestUsers(ownerPool(), [user.id]);
    }
    await closeJobsPool();
    await closeOwnerPool();
  });

  test('NEG-011: con il cookie __Host-ba.session_token di una sessione vera, una POST da http://negozio-b.localhost:3000 verso app.localhost/api/auth/sign-out riceve il 403 del proxy e la sessione resta', async () => {
    const login = await rawRequest({
      host: APP,
      path: SIGN_IN,
      method: 'POST',
      headers: { origin: 'http://app.localhost:3000', ...JSON_TYPE },
      body: JSON.stringify({ email: user!.email, password: user!.password }),
    });
    expect(login.status, 'login').toBe(200);
    const cookie = cookiePairOf(login, '__Host-ba.session_token');
    expect(cookie, 'cookie __Host-ba.session_token').toBeDefined();

    const getSession = () => rawRequest({ host: APP, path: '/api/auth/get-session', headers: { cookie: cookie! } });
    const before = await getSession();
    expect(before.status, 'sessione prima').toBe(200);
    expect(JSON.parse(before.body), 'sessione prima').toMatchObject({ user: { email: user!.email } });

    const forged = await rawRequest({
      host: APP,
      path: '/api/auth/sign-out',
      method: 'POST',
      headers: { origin: 'http://negozio-b.localhost:3000', cookie: cookie!, ...JSON_TYPE },
      body: '{}',
    });
    expectProxyForbidden(forged, 'Origin di negozio-b con la sessione vera');

    const after = await getSession();
    expect(JSON.parse(after.body), 'sessione dopo il 403').toMatchObject({ user: { email: user!.email } });

    // Controllo positivo: con l'Origin di app la stessa richiesta arriva a Better Auth e chiude la sessione.
    const signOut = await rawRequest({
      host: APP,
      path: '/api/auth/sign-out',
      method: 'POST',
      headers: { origin: 'http://app.localhost:3000', cookie: cookie!, ...JSON_TYPE },
      body: '{}',
    });
    expect(signOut.status, 'sign-out con Origin di app').toBe(200);
    expect(JSON.parse((await getSession()).body), 'sessione dopo il sign-out').toBeNull();
  });
});

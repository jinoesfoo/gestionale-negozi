import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { ADMIN_HOST, APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  bodyOf,
  call,
  changeSession,
  COOKIE,
  deleteQueuedEmails,
  expiresCookie,
  sessionOf,
  setCookieLines,
  signIn,
  statusAndCode,
} from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';

// Il cookie di una sessione ripresentato sull'altro host di login (00 §4.6; 03 §Plugin `sessionPolicy`; ACC-T05, nota
// (10)(b) del piano): un cookie di app su admin, o di admin su app, non vale mai come sessione. Gli endpoint di Better
// Auth rispondono 401 FOREIGN_HOST_SESSION e fanno scadere i due cookie (__Host-ba.session_token e
// __Host-ba.session_data a Max-Age=0, con gli header Set-Cookie dentro l'APIError dell'hook), anche su un endpoint che
// su quell'host non è consentito (l'originHost si controlla prima dell'elenco per host) e anche quando la richiesta
// manda il cookie dei dati in cache; la sessione estranea non viene toccata: né revocata né aggiornata
// (lastActivityAt, retrodatata di due minuti perché un aggiornamento si veda, resta uguale, e così ogni altro campo
// della riga) e vale ancora sul proprio host. Le stesse regole per requireShopAccess, che risponde come senza sessione,
// sono in shop-access.test.ts. Questo file non dipende da moduli nuovi: prova l'hook di sessionPolicy di ACC-T03, come
// prova di regressione chiesta dal piano di ACC-T05, e passa già in fase test.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const FOREIGN_NAME = 'Nome cambiato da un altro host';

/** Gli endpoint provati con il cookie estraneo: lettura della sessione, elenco delle sessioni, scrittura, plugin. */
const REQUESTS: readonly { path: string; method: 'GET' | 'POST'; body?: unknown }[] = [
  { path: '/get-session', method: 'GET' },
  { path: '/list-sessions', method: 'GET' },
  { path: '/update-user', method: 'POST', body: { name: FOREIGN_NAME } },
  { path: '/passkey/list-user-passkeys', method: 'GET' },
];

/** Le due direzioni: l'host su cui nasce la sessione e quello su cui il cookie si ripresenta. */
const DIRECTIONS = [
  { label: 'app su admin', own: APP_HOST, foreign: ADMIN_HOST },
  { label: 'admin su app', own: ADMIN_HOST, foreign: APP_HOST },
] as const;

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

afterAll(async () => {
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

async function nameOf(userId: string): Promise<string | undefined> {
  const result = await owner().query<{ name: string }>('SELECT "name" FROM public."user" WHERE "id" = $1', [userId]);
  return result.rows[0]?.name;
}

/**
 * Manda le richieste di REQUESTS all'host estraneo con il cookie dato (più eventuali altri cookie) e controlla per
 * ciascuna 401 FOREIGN_HOST_SESSION e le righe Set-Cookie a Max-Age=0 dei due cookie della sessione.
 */
async function expectForeignResponses(host: string, cookie: string, label: string): Promise<void> {
  for (const { path, method, body } of REQUESTS) {
    const where = `${label}: ${method} ${path}`;
    const response = await call(path, { host, cookie, method, body });
    const sessionLines = setCookieLines(response, COOKIE.session);
    const dataLines = setCookieLines(response, COOKIE.sessionData);
    expect(await statusAndCode(response), where).toEqual({ status: 401, code: 'FOREIGN_HOST_SESSION' });
    expect(sessionLines.length, `${where}: Set-Cookie di ${COOKIE.session}`).toBeGreaterThan(0);
    expect(sessionLines.every(expiresCookie), `${where}: ${COOKIE.session} a Max-Age=0`).toBe(true);
    expect(dataLines.length, `${where}: Set-Cookie di ${COOKIE.sessionData}`).toBeGreaterThan(0);
    expect(dataLines.every(expiresCookie), `${where}: ${COOKIE.sessionData} a Max-Age=0`).toBe(true);
  }
}

describe('cookie di sessione ripresentato sull’altro host di login', () => {
  it('00§4.6: su admin il cookie di una sessione di app riceve 401 FOREIGN_HOST_SESSION da get-session, list-sessions, update-user e passkey/list-user-passkeys, con __Host-ba.session_token e __Host-ba.session_data a Max-Age=0; il nome non cambia', async () => {
    const user = await newUser('estraneo-su-admin');
    const { cookie } = await signIn(user);
    const name = await nameOf(user.id);

    await expectForeignResponses(ADMIN_HOST, cookie, 'cookie di app su admin');
    expect(await nameOf(user.id), 'update-user non ha scritto').toBe(name);
    expect(name, 'preparativi').not.toBe(FOREIGN_NAME);
  });

  it('00§4.6: su app il cookie di una sessione di admin riceve 401 FOREIGN_HOST_SESSION da get-session, list-sessions, update-user e passkey/list-user-passkeys, con __Host-ba.session_token e __Host-ba.session_data a Max-Age=0; il nome non cambia', async () => {
    const user = await newUser('estraneo-su-app');
    const { cookie } = await signIn(user, { host: ADMIN_HOST });
    const name = await nameOf(user.id);

    await expectForeignResponses(APP_HOST, cookie, 'cookie di admin su app');
    expect(await nameOf(user.id), 'update-user non ha scritto').toBe(name);
    expect(name, 'preparativi').not.toBe(FOREIGN_NAME);
  });

  it('00§4.6: quando la richiesta manda anche __Host-ba.session_data, la risposta 401 fa scadere i due cookie, in tutte e due le direzioni', async () => {
    for (const direction of DIRECTIONS) {
      const user = await newUser('estraneo-dati');
      const { cookie } = await signIn(user, { host: direction.own });
      await expectForeignResponses(
        direction.foreign,
        `${cookie}; ${COOKIE.sessionData}=prova`,
        `${direction.label}, con ${COOKIE.sessionData}`,
      );
    }
  });

  it('00§4.6: le richieste con il cookie estraneo non toccano la sessione (nessuna revoca, lastActivityAt retrodatata di 2 minuti e gli altri campi uguali) e la sessione vale ancora sul proprio host', async () => {
    for (const direction of DIRECTIONS) {
      const user = await newUser('estraneo-intatta');
      const { cookie } = await signIn(user, { host: direction.own });
      // Retrodatata oltre il minuto: un aggiornamento dell'ultima attività (al massimo una volta al minuto) si vedrebbe.
      await changeSession(owner(), cookie, { lastActivitySecondsAgo: 120 });
      const before = await sessionOf(owner(), cookie);
      expect(before, `${direction.label}: preparativi`).toBeDefined();

      await expectForeignResponses(direction.foreign, cookie, direction.label);
      expect(await sessionOf(owner(), cookie), `${direction.label}: la riga della sessione non cambia`).toEqual(before);

      const own = await call('/get-session', { host: direction.own, cookie });
      expect(own.status, `${direction.label}: get-session sul proprio host`).toBe(200);
      const body = (await bodyOf(own)) as { user?: { id?: unknown } } | null;
      expect(body?.user?.id, `${direction.label}: la sessione è dell’utente`).toBe(user.id);
    }
  });
});

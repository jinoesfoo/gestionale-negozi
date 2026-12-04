import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { getAuth } from '@/server/auth/auth';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { ADMIN_HOST, APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  call,
  changeSession,
  deleteLoginFailures,
  deleteQueuedEmails,
  platformAudit,
  sessionOf,
  sessionsOf,
  signIn,
  statusAndCode,
} from '../../fixtures/auth-flows';
import { withConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';

// L'elenco delle sessioni dell'utente per la pagina /sicurezza (03 ACC-006, r. 34-35, e §`sessionPolicy`, filtro di
// list-sessions, r. 116; ACC-T04b, note (1)(b), (1)(j), (3) e (12) del piano). GET /list-sessions su app si prova via
// HTTP (auth.handler, come dietro il proxy) e con auth.api.listSessions({ headers }), la chiamata della pagina. Un
// hooks.after di sessionPolicy, solo quando la risposta è un array, la sostituisce con le stesse sessioni senza il
// campo token e senza quelle che checkSessionPolicy dà per scadute (ACC-007), che Better Auth, guardando solo il suo
// expiresAt, elencherebbe ancora. Nessuna scrittura in una GET: la sessione scaduta resta nel database, con la riga
// invariata e senza session_revoked, finché qualcuno la usa. Le sessioni dell'utente nate su admin restano
// nell'elenco. Le altre risposte passano invariate: il 401 senza sessione e il 500 di un guasto dell'endpoint stesso
// (internalAdapter.listSessions che lancia, con vi.spyOn). Con session.freshAge: 0 una sessione «ricordami» nata più
// di 24 ore prima elenca le sessioni senza 403 (createdAt e authenticatedAt retrodatati con il proprietario, 00 §5; la
// chiusura per id con la stessa sessione sta in account-sessions.test.ts), e /revoke-other-sessions chiude tutte le
// altre sessioni, anche quelle di admin, e lascia la corrente. Il file non importa moduli nuovi di ACC-T04b: i casi sul
// comportamento che esiste già (la sessione «ricordami», le sessioni di admin, il 401, il 500 e /revoke-other-sessions)
// passano già nella fase test, quelli del filtro (nessun token, nessuna sessione scaduta) falliscono finché il filtro
// manca. Le richieste senza `ip` vengono dall'IP esente del limitatore (ACC-004).

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const HOUR_SECONDS = 60 * 60;

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

afterEach(() => {
  // Anche dopo un test interrotto: nessuno spy (adattatore interno di Better Auth, console) resta al test successivo.
  vi.restoreAllMocks();
});

afterAll(async () => {
  const emails = createdUsers.map((user) => user.email);
  await deleteQueuedEmails(emails);
  await deleteLoginFailures(emails);
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

type ListedSession = Record<string, unknown>;

/** Il corpo della risposta: il JSON, o il testo se non è JSON; null se è vuoto. */
async function payloadOf(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** Il codice d'errore del corpo, se c'è: per i messaggi dei controlli, senza stampare le sessioni. */
const codeOf = (payload: unknown) =>
  typeof payload === 'object' && payload !== null && !Array.isArray(payload)
    ? (payload as { code?: unknown }).code
    : undefined;

/** Le sessioni elencate: il test fallisce se il valore non è un array al primo livello. */
function asList(value: unknown, label: string): ListedSession[] {
  expect(Array.isArray(value), `${label}: un array al primo livello`).toBe(true);
  return value as ListedSession[];
}

/** GET /list-sessions via HTTP con la sessione del cookie; il test fallisce se non risponde 200 con un array. */
async function listOverHttp(cookie: string): Promise<ListedSession[]> {
  const response = await call('/list-sessions', { method: 'GET', cookie });
  const payload = await payloadOf(response);
  expect(response.status, `list-sessions via HTTP (codice ${String(codeOf(payload))})`).toBe(200);
  return asList(payload, 'list-sessions via HTTP');
}

/** auth.api.listSessions con gli header della pagina (Host di app e il cookie), come la chiama /sicurezza. */
async function listViaApi(cookie: string): Promise<ListedSession[]> {
  const listed: unknown = await getAuth().api.listSessions({ headers: new Headers({ host: APP_HOST, cookie }) });
  return asList(listed, 'auth.api.listSessions');
}

/** Gli id delle sessioni elencate, ordinati. */
const idsOf = (sessions: readonly ListedSession[]) => sessions.map((session) => session.id as string).sort();

/** L'id della sessione del cookie; il test fallisce se la riga manca. */
async function idOf(cookie: string): Promise<string> {
  const row = await sessionOf(owner(), cookie);
  expect(row, 'riga della sessione').toBeDefined();
  return row!.id;
}

/** Le righe session_revoked della sessione dell'utente (OPS-020). */
async function revokedRowsOf(userId: string, sessionId: string) {
  return (await platformAudit(owner(), userId, ['session_revoked'])).filter((row) => row.object_id === sessionId);
}

describe('list-sessions senza token', () => {
  it('ACC-006: nessuna sessione della risposta di list-sessions ha il campo token, né via HTTP né con auth.api.listSessions, e il corpo non contiene il token di nessuna sessione dell’utente, compresa quella di admin', async () => {
    const user = await newUser('elenco-senza-token');
    const current = await signIn(user);
    await signIn(user);
    await signIn(user, { host: ADMIN_HOST });
    const rows = await sessionsOf(owner(), user.id);
    expect(rows, 'preparativi: tre sessioni').toHaveLength(3);
    const expectedIds = rows.map((row) => row.id).sort();

    const lists = [
      ['via HTTP', await listOverHttp(current.cookie)],
      ['con auth.api.listSessions', await listViaApi(current.cookie)],
    ] as const;
    for (const [label, listed] of lists) {
      expect(idsOf(listed), `${label}: le tre sessioni dell’utente`).toEqual(expectedIds);
      for (const session of listed) {
        expect(Object.hasOwn(session, 'token'), `${label}: campo token della sessione ${String(session.id)}`).toBe(
          false,
        );
      }
      const text = JSON.stringify(listed);
      for (const row of rows) expect(text, `${label}: token della sessione ${row.id}`).not.toContain(row.token);
    }
  });
});

describe('sessione «ricordami» nata più di 24 ore prima', () => {
  it('ACC-006: con createdAt e authenticatedAt retrodatati di 25 ore, list-sessions risponde 200 con le sessioni dell’utente, senza il 403 di una sessione non recente (session.freshAge: 0)', async () => {
    const user = await newUser('elenco-ricordami');
    const current = await signIn(user, { rememberMe: true });
    const other = await signIn(user);
    await changeSession(owner(), current.cookie, {
      rememberMe: true,
      createdSecondsAgo: 25 * HOUR_SECONDS,
      authenticatedSecondsAgo: 25 * HOUR_SECONDS,
    });
    const response = await call('/list-sessions', { method: 'GET', cookie: current.cookie });
    const payload = await payloadOf(response);
    expect(response.status, `nessun 403 (codice ${String(codeOf(payload))})`).toBe(200);
    expect(idsOf(asList(payload, 'list-sessions'))).toEqual(
      [await idOf(current.cookie), await idOf(other.cookie)].sort(),
    );
  });
});

describe('sessioni scadute per ACC-007', () => {
  it('ACC-006 ACC-007: una sessione dell’utente scaduta per ACC-007 (senza «ricordami», login di 13 ore prima retrodatato dal proprietario, mai usata) non è elencata, né via HTTP né con auth.api.listSessions; dopo l’elenco la sua riga c’è ancora, invariata, e non ha session_revoked', async () => {
    const user = await newUser('elenco-scaduta');
    const current = await signIn(user);
    const stale = await signIn(user, { rememberMe: false });
    await changeSession(owner(), stale.cookie, { rememberMe: false, authenticatedSecondsAgo: 13 * HOUR_SECONDS });
    const currentId = await idOf(current.cookie);
    const staleId = await idOf(stale.cookie);
    // La riga prima dell'elenco, con le sue date, il tipo e «ricordami»: un filtro che la cambia senza cancellarla
    // (expiresAt portato ad adesso, lastActivityAt aggiornato) scriverebbe in una GET.
    const staleBefore = await sessionOf(owner(), stale.cookie);
    expect(staleBefore, 'preparativi: la riga scaduta').toBeDefined();

    expect(idsOf(await listOverHttp(current.cookie)), 'via HTTP: solo la sessione corrente').toEqual([currentId]);
    expect(idsOf(await listViaApi(current.cookie)), 'con auth.api.listSessions: solo la sessione corrente').toEqual([
      currentId,
    ]);
    expect(await sessionOf(owner(), stale.cookie), 'nessuna scrittura in una GET: la riga è invariata').toEqual(
      staleBefore,
    );
    expect(await revokedRowsOf(user.id, staleId), 'nessuna riga session_revoked').toEqual([]);
  });
});

describe('sessioni nate su admin', () => {
  it('ACC-006: le sessioni dell’utente nate su admin sono elencate da app, con il loro originHost', async () => {
    const user = await newUser('elenco-admin');
    const current = await signIn(user);
    const panel = await signIn(user, { host: ADMIN_HOST });
    const panelId = await idOf(panel.cookie);
    const listed = await listOverHttp(current.cookie);
    expect(idsOf(listed)).toEqual([await idOf(current.cookie), panelId].sort());
    expect(
      listed.find((session) => session.id === panelId),
      'la sessione di admin nell’elenco',
    ).toMatchObject({ originHost: ADMIN_HOST });
  });
});

describe('risposte che non sono un elenco', () => {
  it('ACC-006: senza sessione list-sessions risponde 401 UNAUTHORIZED, via HTTP e con auth.api.listSessions, come prima del filtro', async () => {
    expect(await statusAndCode(await call('/list-sessions', { method: 'GET' }))).toEqual({
      status: 401,
      code: 'UNAUTHORIZED',
    });
    await expect(
      getAuth().api.listSessions({ headers: new Headers({ host: APP_HOST }) }),
      'auth.api.listSessions senza cookie',
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it('ACC-006: un guasto dell’endpoint stesso (internalAdapter.listSessions che lancia) risponde 500 e il corpo non è un array; senza il guasto la stessa sessione elenca di nuovo', async () => {
    const user = await newUser('elenco-guasto');
    const { cookie } = await signIn(user);
    const { internalAdapter } = await getAuth().$context;
    const spy = vi
      .spyOn(internalAdapter, 'listSessions')
      .mockRejectedValueOnce(new Error('lettura delle sessioni non riuscita'));
    const { response } = await withConsole(() => call('/list-sessions', { method: 'GET', cookie }));
    expect(spy, 'la lettura dell’endpoint è stata fatta').toHaveBeenCalled();
    spy.mockRestore();

    expect(response.status).toBe(500);
    expect(Array.isArray(await payloadOf(response)), 'il corpo non è un array').toBe(false);
    expect(idsOf(await listOverHttp(cookie)), 'senza il guasto').toEqual([await idOf(cookie)]);
  });
});

describe('chiusura di tutte le altre sessioni', () => {
  it('ACC-006 OPS-020: /revoke-other-sessions da app chiude tutte le altre sessioni dell’utente, anche quelle nate su admin, ciascuna con la sua riga session_revoked, e lascia la corrente, che resta l’unica elencata', async () => {
    const user = await newUser('chiudi-le-altre');
    const current = await signIn(user);
    const other = await signIn(user);
    const panel = await signIn(user, { host: ADMIN_HOST });
    const currentId = await idOf(current.cookie);
    const otherId = await idOf(other.cookie);
    const panelId = await idOf(panel.cookie);

    const response = await call('/revoke-other-sessions', { cookie: current.cookie, body: {} });
    expect(response.status).toBe(200);
    expect((await sessionsOf(owner(), user.id)).map((row) => row.id)).toEqual([currentId]);
    const revoked = (await platformAudit(owner(), user.id, ['session_revoked'])).map((row) => row.object_id);
    expect(revoked.sort()).toEqual([otherId, panelId].sort());
    expect(idsOf(await listOverHttp(current.cookie)), 'l’elenco dopo la chiusura').toEqual([currentId]);
  });
});

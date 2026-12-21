import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { dynamic, POST, runtime } from '@/app/x-app/api/account/sessions/revoke/route';
import { getAuth } from '@/server/auth/auth';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import {
  type AccountCall,
  accountRequest,
  ADMIN_HOST,
  createTestUser,
  deleteTestUsers,
  type TestUser,
} from '../../fixtures/auth';
import {
  changeSession,
  COOKIE,
  deleteLoginFailures,
  deleteQueuedEmails,
  expiresCookie,
  type SessionRow,
  sessionOf,
  sessionTokenOf,
  setCookieLines,
  signIn,
} from '../../fixtures/auth-flows';
import { withConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';

// Chiusura di una sessione per id dalla pagina /sicurezza (03 ACC-006, r. 34-35; §Endpoint dell'account, r. 121 e
// r. 123; r. 128; OPS-020; ACC-T04b, note (4), (5) e (12) del piano). POST /api/account/sessions/revoke { sessionId } è
// un route handler del progetto su app: qui si chiama direttamente, senza il proxy, con gli header che il proxy lascia
// passare (Host, Origin, cookie, x-forwarded-for, user-agent: accountRequest di tests/fixtures/auth.ts). Passi comuni,
// nell'ordine: Host diverso da app → 404 NOT_FOUND; nessun cookie di sessione → 401 UNAUTHORIZED; sessione scaduta per
// ACC-007 o nata su un altro host → il 401 dell'hook di sessionPolicy (SESSION_EXPIRED, con la sessione scaduta revocata
// dall'hook e la sua riga session_revoked, oppure FOREIGN_HOST_SESSION, senza cancellazioni), con le righe Set-Cookie a
// Max-Age=0 dei due cookie di sessione; corpo che non è JSON → 400 INVALID_BODY. Poi: sessionId che non è una stringa
// non vuota → 400 INVALID_BODY; l'id della sessione corrente → 400 CURRENT_SESSION (la sessione in uso si chiude con
// «Esci»); nessuna sessione con quell'id e con l'utente della sessione corrente → 404 SESSION_NOT_FOUND, senza effetti;
// altrimenti la route legge il token sul server e chiude la sessione con auth.api.revokeSession({ body: { token },
// headers }): { status: true } → 200 { status: true }, { status: false } → 500 SESSION_NOT_REVOKED. La route non scrive
// righe: l'unica riga session_revoked la scrive l'hook session.delete.after dentro il contesto dell'endpoint
// /revoke-session, quindi con l'IP (x-forwarded-for) e lo user-agent della richiesta. Gli errori hanno il corpo
// { code, message }, con un messaggio in italiano; nel 500 SESSION_NOT_REVOKED nessuna riga del log porta i token,
// l'indirizzo o l'id dell'utente (00 §4.2). La route esporta runtime = 'nodejs' e dynamic = 'force-dynamic' (nota
// (4)). Una sessione password chiude anche le sessioni dell'utente nate su admin (compromesso dichiarato in r. 34). Le
// sessioni nascono con il login vero dall'IP esente; il tempo si sposta retrodatando le righe con il proprietario
// (00 §5). Il file importa la route, che nasce in fase codice: finché manca, fallisce al caricamento.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const HOUR_SECONDS = 60 * 60;
/** L'indirizzo del client della richiesta alla route (x-forwarded-for, un solo IPv4 di documentazione, come da Caddy). */
const REQUEST_IP = '203.0.113.10';
const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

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

/** POST /api/account/sessions/revoke con la chiamata data (Host di app e Origin, salvo che la chiamata dica altro). */
function revoke(request: AccountCall): Promise<Response> {
  return POST(accountRequest('/sessions/revoke', request));
}

/** La riga di session del cookie; il test fallisce se manca. */
async function rowOf(cookie: string): Promise<SessionRow> {
  const row = await sessionOf(owner(), cookie);
  expect(row, 'riga della sessione').toBeDefined();
  return row!;
}

interface RevokedRow {
  actor_type: string;
  actor_user_id: string | null;
  object_type: string | null;
  /** host(ip): l'indirizzo come lo scrive PostgreSQL, o null. */
  ip: string | null;
  user_agent: string | null;
}

/** Le righe session_revoked della sessione nel registro di piattaforma (OPS-020), nell'ordine. */
async function revokedRows(sessionId: string): Promise<RevokedRow[]> {
  const result = await owner().query<RevokedRow>(
    `SELECT actor_type, actor_user_id, object_type, host(ip) AS ip, user_agent FROM public.audit_log
      WHERE shop_id IS NULL AND action = 'session_revoked' AND object_id = $1
      ORDER BY created_at, id`,
    [sessionId],
  );
  return result.rows;
}

/** L'indirizzo nella forma in cui PostgreSQL scrive un inet, per confrontarlo con quello della riga. */
async function inetText(ip: string): Promise<string> {
  const result = await owner().query<{ ip: string }>('SELECT host($1::inet) AS ip', [ip]);
  return result.rows[0]!.ip;
}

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

/** La risposta d'errore della route: lo stato, il codice e un messaggio non vuoto (03 r. 121: { code, message }). */
async function expectError(response: Response, status: number, code: string, label: string = code): Promise<void> {
  const payload = await payloadOf(response);
  const body = (typeof payload === 'object' && payload !== null ? payload : {}) as {
    code?: unknown;
    message?: unknown;
  };
  expect({ status: response.status, code: body.code }, label).toEqual({ status, code });
  expect(typeof body.message === 'string' && body.message.trim() !== '', `${label}: il messaggio`).toBe(true);
}

/** La risposta fa scadere il cookie di sessione e quello dei dati in cache: almeno una riga ciascuno, tutte Max-Age=0. */
function expectExpiredCookies(response: Response): void {
  for (const name of [COOKIE.session, COOKIE.sessionData]) {
    const lines = setCookieLines(response, name);
    expect(lines.length, `righe Set-Cookie di ${name}`).toBeGreaterThan(0);
    expect(lines.every(expiresCookie), `${name}: Max-Age=0`).toBe(true);
  }
}

/** La chiusura per id riuscita: 200 { status: true }, senza il token della sessione chiusa nel corpo. */
async function expectRevoked(response: Response, target: SessionRow): Promise<void> {
  const text = await response.text();
  expect(response.status, 'chiusura riuscita').toBe(200);
  expect(JSON.parse(text)).toEqual({ status: true });
  expect(text, 'il token non lascia il server').not.toContain(target.token);
}

describe('chiusura di un’altra sessione per id', () => {
  it('ACC-006 OPS-020: la chiusura per id di un’altra sessione dell’utente risponde 200 { status: true }: la sessione non c’è più, la corrente resta, e c’è una sola riga session_revoked per quell’id, scritta dall’hook con l’IP e lo user-agent della richiesta', async () => {
    const user = await newUser('chiusura-per-id');
    const current = await signIn(user);
    const other = await signIn(user);
    const target = await rowOf(other.cookie);

    const response = await revoke({
      cookie: current.cookie,
      body: { sessionId: target.id },
      ip: REQUEST_IP,
      userAgent: CHROME_WINDOWS,
    });
    await expectRevoked(response, target);
    expect(await sessionOf(owner(), other.cookie), 'la sessione chiusa').toBeUndefined();
    expect(await sessionOf(owner(), current.cookie), 'la sessione corrente resta').toBeDefined();
    expect(await revokedRows(target.id)).toEqual([
      {
        actor_type: 'user',
        actor_user_id: user.id,
        object_type: 'session',
        ip: await inetText(REQUEST_IP),
        user_agent: CHROME_WINDOWS,
      },
    ]);
  });

  it('ACC-006: una sessione «ricordami» nata più di 24 ore prima (createdAt e authenticatedAt retrodatati di 25 ore) chiude per id un’altra sessione: 200, nessun 403', async () => {
    const user = await newUser('chiusura-ricordami');
    const current = await signIn(user, { rememberMe: true });
    const other = await signIn(user);
    const target = await rowOf(other.cookie);
    await changeSession(owner(), current.cookie, {
      rememberMe: true,
      createdSecondsAgo: 25 * HOUR_SECONDS,
      authenticatedSecondsAgo: 25 * HOUR_SECONDS,
    });

    await expectRevoked(await revoke({ cookie: current.cookie, body: { sessionId: target.id } }), target);
    expect(await sessionOf(owner(), other.cookie), 'la sessione chiusa').toBeUndefined();
    expect(await revokedRows(target.id)).toHaveLength(1);
  });

  it('ACC-006: una sessione password di app chiude per id una sessione dello stesso utente nata su admin (r. 34: anche quelle del pannello), con la sua riga session_revoked', async () => {
    const user = await newUser('chiusura-pannello');
    const current = await signIn(user);
    const panel = await signIn(user, { host: ADMIN_HOST });
    const target = await rowOf(panel.cookie);

    await expectRevoked(await revoke({ cookie: current.cookie, body: { sessionId: target.id } }), target);
    expect(await sessionOf(owner(), panel.cookie), 'la sessione di admin chiusa').toBeUndefined();
    expect(await sessionOf(owner(), current.cookie), 'la sessione corrente resta').toBeDefined();
    expect(await revokedRows(target.id)).toHaveLength(1);
  });
});

describe('chiusure rifiutate dalla route', () => {
  it('ACC-006: l’id di una sessione di un altro utente, o un id che non esiste, risponde 404 SESSION_NOT_FOUND e non chiude nulla', async () => {
    const user = await newUser('chiusura-altrui-a');
    const stranger = await newUser('chiusura-altrui-b');
    const current = await signIn(user);
    const foreign = await signIn(stranger);
    const foreignRow = await rowOf(foreign.cookie);

    for (const [label, sessionId] of [
      ['sessione di un altro utente', foreignRow.id],
      ['id inesistente', randomUUID()],
    ] as const) {
      await expectError(await revoke({ cookie: current.cookie, body: { sessionId } }), 404, 'SESSION_NOT_FOUND', label);
    }
    expect(await sessionOf(owner(), foreign.cookie), 'la sessione dell’altro utente resta').toBeDefined();
    expect(await sessionOf(owner(), current.cookie), 'la sessione corrente resta').toBeDefined();
    expect(await revokedRows(foreignRow.id)).toEqual([]);
  });

  it('ACC-006: l’id della sessione corrente risponde 400 CURRENT_SESSION: la sessione resta, senza session_revoked (si chiude con «Esci»)', async () => {
    const user = await newUser('chiusura-corrente');
    const current = await signIn(user);
    const currentRow = await rowOf(current.cookie);

    await expectError(
      await revoke({ cookie: current.cookie, body: { sessionId: currentRow.id } }),
      400,
      'CURRENT_SESSION',
    );
    expect(await sessionOf(owner(), current.cookie), 'la sessione corrente resta').toBeDefined();
    expect(await revokedRows(currentRow.id)).toEqual([]);
  });

  it('ACC-006: un corpo senza sessionId, con sessionId vuoto o non stringa, con il token al posto dell’id o JSON null risponde 400 INVALID_BODY e non chiude nulla', async () => {
    const user = await newUser('chiusura-corpo');
    const current = await signIn(user);
    const other = await signIn(user);
    const target = await rowOf(other.cookie);

    const cases: [string, AccountCall][] = [
      ['corpo senza sessionId', { body: {} }],
      ['sessionId vuoto', { body: { sessionId: '' } }],
      ['sessionId numero', { body: { sessionId: 42 } }],
      ['il token al posto dell’id', { body: { token: target.token } }],
      ['JSON null', { rawBody: 'null' }],
    ];
    for (const [label, request] of cases) {
      await expectError(await revoke({ cookie: current.cookie, ...request }), 400, 'INVALID_BODY', label);
    }
    expect(await sessionOf(owner(), other.cookie), 'la sessione indicata resta').toBeDefined();
    expect(await revokedRows(target.id)).toEqual([]);
  });

  it('ACC-006: un corpo che non è JSON risponde 400 INVALID_BODY e non chiude nulla', async () => {
    const user = await newUser('chiusura-non-json');
    const current = await signIn(user);
    const other = await signIn(user);
    const target = await rowOf(other.cookie);

    await expectError(await revoke({ cookie: current.cookie, rawBody: 'non json' }), 400, 'INVALID_BODY');
    expect(await sessionOf(owner(), other.cookie), 'l’altra sessione resta').toBeDefined();
    expect(await revokedRows(target.id)).toEqual([]);
  });
});

describe('passi comuni degli endpoint dell’account', () => {
  it('ACC-006: la route di chiusura per id gira su Node ed è sempre dinamica (runtime nodejs, dynamic force-dynamic)', () => {
    expect(runtime).toBe('nodejs');
    expect(dynamic).toBe('force-dynamic');
  });

  it.each([ADMIN_HOST, 'negozio-a.localhost:3000'])(
    'ACC-006: con Host %s la route risponde 404 NOT_FOUND, anche con il cookie di una sessione valida di app, e non chiude nulla',
    async (host) => {
      const user = await newUser('chiusura-host');
      const current = await signIn(user);
      const other = await signIn(user);
      const target = await rowOf(other.cookie);

      await expectError(
        await revoke({ host, cookie: current.cookie, body: { sessionId: target.id } }),
        404,
        'NOT_FOUND',
      );
      expect(await sessionOf(owner(), other.cookie), 'l’altra sessione resta').toBeDefined();
      expect(await revokedRows(target.id)).toEqual([]);
    },
  );

  it('ACC-006: senza cookie di sessione la route risponde 401 UNAUTHORIZED, anche con un corpo che non è JSON (la sessione si legge prima del corpo), e non chiude nulla', async () => {
    const user = await newUser('chiusura-senza-sessione');
    const { cookie } = await signIn(user);
    const target = await rowOf(cookie);

    await expectError(await revoke({ body: { sessionId: target.id } }), 401, 'UNAUTHORIZED', 'corpo valido');
    await expectError(await revoke({ rawBody: 'non json' }), 401, 'UNAUTHORIZED', 'corpo che non è JSON');
    expect(await sessionOf(owner(), cookie), 'la sessione indicata resta').toBeDefined();
    expect(await revokedRows(target.id)).toEqual([]);
  });

  it('ACC-006 ACC-007: con una sessione corrente scaduta per ACC-007 la route risponde 401 SESSION_EXPIRED e fa scadere i due cookie; la sessione indicata resta, senza session_revoked, mentre la scaduta è revocata dall’hook, con la sua riga session_revoked', async () => {
    const user = await newUser('chiusura-da-scaduta');
    const expired = await signIn(user, { rememberMe: false });
    const other = await signIn(user);
    const expiredRow = await rowOf(expired.cookie);
    const target = await rowOf(other.cookie);
    await changeSession(owner(), expired.cookie, {
      rememberMe: false,
      authenticatedSecondsAgo: 13 * HOUR_SECONDS,
      lastActivitySecondsAgo: 0,
    });

    const response = await revoke({
      cookie: expired.cookie,
      body: { sessionId: target.id },
      ip: REQUEST_IP,
      userAgent: CHROME_WINDOWS,
    });
    expectExpiredCookies(response);
    await expectError(response, 401, 'SESSION_EXPIRED');
    expect(await sessionOf(owner(), other.cookie), 'la sessione indicata resta').toBeDefined();
    expect(await revokedRows(target.id), 'nessuna riga per la sessione indicata').toEqual([]);
    expect(await sessionOf(owner(), expired.cookie), 'la sessione scaduta è revocata').toBeUndefined();
    expect(await revokedRows(expiredRow.id), 'una riga per la sessione scaduta').toHaveLength(1);
  });

  it('ACC-006: il cookie di una sessione nata su admin mandato con Host app riceve il 401 FOREIGN_HOST_SESSION dell’hook (originHost, ACC-T03) con i due cookie fatti scadere, e nulla è cancellato: né la sessione di admin né quella indicata', async () => {
    const user = await newUser('chiusura-sessione-estranea');
    const panel = await signIn(user, { host: ADMIN_HOST });
    const other = await signIn(user);
    const panelRow = await rowOf(panel.cookie);
    const target = await rowOf(other.cookie);

    const response = await revoke({ cookie: panel.cookie, body: { sessionId: target.id } });
    expectExpiredCookies(response);
    await expectError(response, 401, 'FOREIGN_HOST_SESSION');
    expect(await sessionOf(owner(), panel.cookie), 'la sessione di admin non è cancellata').toBeDefined();
    expect(await sessionOf(owner(), other.cookie), 'la sessione indicata resta').toBeDefined();
    expect(await revokedRows(panelRow.id)).toEqual([]);
    expect(await revokedRows(target.id)).toEqual([]);
  });
});

describe('sessione non chiusa da Better Auth', () => {
  it('ACC-006 00§4.2: se /revoke-session risponde { status: false } (internalAdapter.deleteSession che non cancella) la route risponde 500 SESSION_NOT_REVOKED: la sessione indicata resta, senza session_revoked, e nessuna riga del log porta i token, l’indirizzo o l’id dell’utente', async () => {
    const user = await newUser('chiusura-non-riuscita');
    const current = await signIn(user);
    const other = await signIn(user);
    const target = await rowOf(other.cookie);

    const { internalAdapter } = await getAuth().$context;
    const spy = vi.spyOn(internalAdapter, 'deleteSession').mockResolvedValue(undefined);
    const { response, logged } = await withConsole(() =>
      revoke({ cookie: current.cookie, body: { sessionId: target.id } }),
    );
    expect(spy, 'la chiusura tentata con il token della sessione indicata').toHaveBeenCalledWith(target.token);
    spy.mockRestore();

    await expectError(response, 500, 'SESSION_NOT_REVOKED');
    expect(await sessionOf(owner(), other.cookie), 'la sessione indicata resta').toBeDefined();
    expect(await revokedRows(target.id)).toEqual([]);
    const text = logged.all.join('\n');
    expect(text, 'nessuna riga con il token della sessione indicata').not.toContain(target.token);
    expect(text, 'nessuna riga con il token della sessione corrente').not.toContain(sessionTokenOf(current.cookie));
    expect(text.toLowerCase(), 'nessuna riga con l’indirizzo dell’utente').not.toContain(user.email.toLowerCase());
    expect(text, 'nessuna riga con l’id dell’utente').not.toContain(user.id);
  });
});

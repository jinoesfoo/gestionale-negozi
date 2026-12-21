import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { getAuth } from '@/server/auth/auth';
import { type EnforcedSession, enforceSessionPolicy } from '@/server/auth/session-policy';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import {
  ADMIN_HOST,
  APP_HOST,
  type AuthCall,
  authRequest,
  cookiePair,
  cookieValue,
  createTestUser,
  deleteTestUsers,
  FOREIGN_HOST,
  setCookies,
  type TestUser,
} from '../../fixtures/auth';
import { deleteQueuedEmails } from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';

// Better Auth con l'adattatore Drizzle sul database dei test (03 §Better Auth e §Plugin `sessionPolicy`; ACC-T01). Le
// richieste passano da auth.handler come le passa la route /api/auth/[...all] dietro il proxy, con l'header Host di
// app.localhost:3000 o admin.localhost:3000 (PUBLIC_BASE_DOMAIN=localhost in .env.test); il database è quello di
// app_user (DATABASE_URL). Gli utenti li scrive il proprietario (tests/fixtures/auth.ts); le date si retrodatano con il
// proprietario (00 §5). Il controllo dell'origine di Better Auth è acceso anche qui, dove NODE_ENV=test lo spegnerebbe.
// I login di questo file vengono da un browser nuovo (senza __Host-known): da ACC-T04 ognuno accoda l'email di ACC-005
// con l'istanza pg-boss dell'app, quindi alla fine il file cancella le email dei suoi utenti e ferma pg-boss.

const owner = () => rolePool('owner');
const SESSION_COOKIE = '__Host-ba.session_token';
const DONT_REMEMBER_COOKIE = '__Host-ba.dont_remember';
const createdUsers: TestUser[] = [];

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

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

/** La risposta di Better Auth. */
async function call(path: string, options: AuthCall = {}): Promise<Response> {
  return getAuth().handler(authRequest(path, options));
}

/** Lo stato della risposta, oppure 'eccezione' se il gestore lancia (host non ammesso, 03 §Better Auth). */
async function statusOrThrown(path: string, options: AuthCall = {}): Promise<number | 'eccezione'> {
  try {
    return (await call(path, options)).status;
  } catch {
    return 'eccezione';
  }
}

const is2xx = (status: number | 'eccezione') => typeof status === 'number' && status >= 200 && status < 300;

/** Una password casuale della lunghezza data (esadecimale: non sta negli elenchi di password trapelate). */
const randomPassword = (length: number) => randomUUID().replaceAll('-', '').slice(0, length);

async function bodyOf(response: Response): Promise<Record<string, unknown> | null> {
  const text = await response.text();
  return text === '' ? null : (JSON.parse(text) as Record<string, unknown> | null);
}

interface SignIn {
  response: Response;
  /** La coppia `__Host-ba.session_token=<valore firmato>` da rimandare nell'header Cookie. */
  cookie: string;
}

/** Login con email e password; il test fallisce se non riesce. */
async function signIn(user: TestUser, options: { rememberMe?: boolean; host?: string } = {}): Promise<SignIn> {
  const response = await call('/sign-in/email', {
    host: options.host,
    body: { email: user.email, password: user.password, rememberMe: options.rememberMe ?? true },
  });
  expect(response.status, 'login').toBe(200);
  const cookie = cookiePair(response, SESSION_COOKIE);
  expect(cookie, `cookie ${SESSION_COOKIE}`).toBeDefined();
  return { response, cookie: cookie! };
}

interface SessionRow {
  id: string;
  token: string;
  kind: string | null;
  originHost: string | null;
  rememberMe: boolean | null;
  authenticatedAt: Date | null;
  lastActivityAt: Date | null;
  passkeyId: string | null;
  fromInvite: boolean | null;
  factorEnrollUntil: Date | null;
}

/** Le righe di session dell'utente, lette dal proprietario. */
async function sessionsOf(user: TestUser): Promise<SessionRow[]> {
  const result = await owner().query<SessionRow>(
    `SELECT "id", "token", "kind", "originHost", "rememberMe", "authenticatedAt", "lastActivityAt", "passkeyId",
            "fromInvite", "factorEnrollUntil"
       FROM public."session" WHERE "userId" = $1 ORDER BY "createdAt"`,
    [user.id],
  );
  return result.rows;
}

async function countUsersWithEmail(email: string): Promise<number> {
  const result = await owner().query<{ n: number }>('SELECT count(*)::int AS n FROM public."user" WHERE "email" = $1', [
    email,
  ]);
  return result.rows[0]?.n ?? -1;
}

/** La sessione come la restituisce Better Auth per il cookie dato, o null. */
async function currentSession(cookie: string) {
  return getAuth().api.getSession({ headers: new Headers({ host: APP_HOST, cookie }) });
}

const within = (date: Date | null, fromMs: number, toMs: number) =>
  date !== null && date.getTime() >= fromMs && date.getTime() <= toMs;

describe('registrazione e password', () => {
  // Da ACC-T03 /sign-up/* non è nell'elenco consentito di nessun host (03 §Better Auth): la richiesta risponde 404
  // dall'hook prima degli endpoint, prima di arrivare al rifiuto di disableSignUp, che resta acceso (test unitario delle
  // opzioni).
  it('ACC-001: /sign-up/email risponde 404 su app e su admin e non crea nessun utente', async () => {
    for (const host of [APP_HOST, ADMIN_HOST]) {
      const email = `prova-registrazione-${randomUUID()}@prove.invalid`;
      const response = await call('/sign-up/email', {
        host,
        body: { email, password: 'una-password-lunga-e-nuova', name: 'Registrazione libera' },
      });
      expect(response.status, host).toBe(404);
      expect(await countUsersWithEmail(email), host).toBe(0);
    }
  });

  it('ACC-001: anche auth.api.signUpEmail dal server è rifiutata (404) e non crea nessun utente', async () => {
    const email = `prova-registrazione-api-${Date.now()}@prove.invalid`;
    const error: unknown = await getAuth()
      .api.signUpEmail({
        body: { email, password: 'una-password-lunga-e-nuova', name: 'Registrazione dal server' },
        headers: new Headers({ host: APP_HOST }),
      })
      .then(
        () => null,
        (reason: unknown) => reason,
      );
    const { statusCode } = (error ?? {}) as { statusCode?: number };
    expect(statusCode).toBe(404);
    expect(await countUsersWithEmail(email)).toBe(0);
  });

  it('ACC-002: /change-password rifiuta una password di 9 caratteri (PASSWORD_TOO_SHORT) e accetta una di 10', async () => {
    // Da ACC-T03 pwnedCheck chiama il servizio delle password trapelate: qui risponde «nessuna corrispondenza».
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('0000000000000000000000000000000000A:1\r\n', { status: 200 })),
    );
    const user = await newUser('lunghezza');
    const { cookie } = await signIn(user);
    const short = await call('/change-password', {
      cookie,
      body: { currentPassword: user.password, newPassword: randomPassword(9) },
    });
    expect(short.status).toBe(400);
    expect(await bodyOf(short)).toMatchObject({ code: 'PASSWORD_TOO_SHORT' });
    const enough = await call('/change-password', {
      cookie,
      body: { currentPassword: user.password, newPassword: randomPassword(10) },
    });
    expect(enough.status).toBe(200);
  });
});

describe('login e campi della sessione', () => {
  it('ACC-003 ACC-007: il login con password su app crea una sessione con kind password, originHost app, rememberMe, authenticatedAt e lastActivityAt di adesso e gli altri campi nulli', async () => {
    const user = await newUser('login');
    const before = Date.now() - 1000;
    await signIn(user, { rememberMe: true });
    const after = Date.now() + 1000;
    const [row, ...others] = await sessionsOf(user);
    expect(others).toEqual([]);
    expect(row).toMatchObject({
      kind: 'password',
      originHost: APP_HOST,
      rememberMe: true,
      passkeyId: null,
      fromInvite: null,
      factorEnrollUntil: null,
    });
    expect(within(row!.authenticatedAt, before, after), 'authenticatedAt').toBe(true);
    expect(within(row!.lastActivityAt, before, after), 'lastActivityAt').toBe(true);
  });

  it('ACC-007: senza ricordami la sessione ha rememberMe falso e la risposta imposta anche il cookie dont_remember', async () => {
    const user = await newUser('senza-ricordami');
    const { response } = await signIn(user, { rememberMe: false });
    expect((await sessionsOf(user))[0]).toMatchObject({ rememberMe: false });
    expect(cookiePair(response, DONT_REMEMBER_COOKIE)).toBeDefined();
  });

  it('ACC-T01: il login su admin crea una sessione con originHost admin', async () => {
    const user = await newUser('admin');
    await signIn(user, { host: ADMIN_HOST });
    expect((await sessionsOf(user))[0]).toMatchObject({ kind: 'password', originHost: ADMIN_HOST });
  });

  it('ACC-T01: i campi aggiuntivi mandati dal client nel login sono ignorati: la sessione ha i valori dell’hook', async () => {
    const user = await newUser('campi-login');
    const response = await call('/sign-in/email', {
      body: {
        email: user.email,
        password: user.password,
        rememberMe: true,
        kind: 'passkey',
        originHost: ADMIN_HOST,
        authenticatedAt: '2000-01-01T00:00:00.000Z',
        lastActivityAt: '2000-01-01T00:00:00.000Z',
        passkeyId: 'passkey-inventata',
        fromInvite: true,
        factorEnrollUntil: '2099-01-01T00:00:00.000Z',
      },
    });
    expect(response.status).toBe(200);
    const [row] = await sessionsOf(user);
    expect(row).toMatchObject({
      kind: 'password',
      originHost: APP_HOST,
      passkeyId: null,
      fromInvite: null,
      factorEnrollUntil: null,
    });
    expect(row!.authenticatedAt!.getFullYear()).toBeGreaterThan(2000);
    expect(row!.lastActivityAt!.getFullYear()).toBeGreaterThan(2000);
  });

  it('ACC-T01: /update-session non imposta i campi aggiuntivi della sessione: ogni tentativo è rifiutato e la riga non cambia', async () => {
    const user = await newUser('campi-update');
    const { cookie } = await signIn(user);
    // Controllo positivo: il cookie porta una sessione valida, quindi i rifiuti qui sotto non vengono da una richiesta
    // senza sessione (401) o fermata dal controllo dell'origine (403).
    const valid = await call('/get-session', { cookie });
    expect(valid.status).toBe(200);
    expect(await bodyOf(valid)).toMatchObject({ user: { email: user.email } });
    const [before] = await sessionsOf(user);
    // Da ACC-T03 /update-session non è nell'elenco consentito di nessun host (03 §Better Auth) e risponde 404 a ogni
    // tentativo, su app e su admin; che i campi siano dichiarati con input: false lo prova il test unitario di
    // sessionPolicy (in ACC-T01 l'endpoint rispondeva 400 FIELD_NOT_ALLOWED, Better Auth 1.7.29, db/schema.mjs).
    const notAllowed: Record<string, unknown>[] = [
      { kind: 'passkey' },
      { originHost: ADMIN_HOST },
      { rememberMe: true },
      { authenticatedAt: '2000-01-01T00:00:00.000Z' },
      { lastActivityAt: '2000-01-01T00:00:00.000Z' },
      { passkeyId: 'passkey-inventata' },
      { fromInvite: true },
      { factorEnrollUntil: '2099-01-01T00:00:00.000Z' },
    ];
    for (const body of [...notAllowed, { rememberMe: false }, { fromInvite: false }]) {
      const response = await call('/update-session', { cookie, body });
      expect(response.status, JSON.stringify(body)).toBe(404);
    }
    const adminSession = await signIn(user, { host: ADMIN_HOST });
    const onAdmin = await call('/update-session', {
      host: ADMIN_HOST,
      cookie: adminSession.cookie,
      body: { kind: 'x' },
    });
    expect(onAdmin.status, 'su admin').toBe(404);
    const [after] = await sessionsOf(user);
    expect(after).toEqual(before);
  });
});

describe('cookie della sessione', () => {
  // Da ACC-T04 il login imposta anche __Host-known, il browser riconosciuto di ACC-005 (03, nota (9) del piano di
  // ACC-T04): non è un cookie di Better Auth, ma ha anch'esso il prefisso __Host-, e in più SameSite=Lax.
  it('ACC-T01 ACC-005: il login imposta solo cookie __Host-ba.<nome> e __Host-known, tutti con Path=/, Secure e HttpOnly e senza Domain; __Host-known anche con SameSite=Lax', async () => {
    const user = await newUser('cookie');
    const { response } = await signIn(user, { rememberMe: false });
    const headers = setCookies(response);
    expect(headers.length).toBeGreaterThan(0);
    for (const header of headers) {
      const name = header.slice(0, header.indexOf('='));
      expect(name.startsWith('__Host-ba.') || name === '__Host-known', name).toBe(true);
      expect(header, name).toMatch(/;\s*Path=\/(;|$)/i);
      expect(header, name).toMatch(/;\s*Secure(;|$)/i);
      expect(header, name).toMatch(/;\s*HttpOnly(;|$)/i);
      expect(header, name).not.toMatch(/;\s*Domain=/i);
      if (name === '__Host-known') expect(header, name).toMatch(/;\s*SameSite=Lax(;|$)/i);
    }
  });

  it('ACC-T01: il token di una sessione valida in un cookie senza prefisso (ba.session_token, o il nome predefinito) vale come nessuna sessione', async () => {
    const user = await newUser('senza-prefisso');
    const { response } = await signIn(user);
    const value = cookieValue(response, SESSION_COOKIE)!;

    const valid = await call('/get-session', { cookie: `${SESSION_COOKIE}=${value}` });
    expect(valid.status).toBe(200);
    expect(await bodyOf(valid)).toMatchObject({ user: { email: user.email } });

    for (const name of ['ba.session_token', 'better-auth.session_token']) {
      const planted = await call('/get-session', { cookie: `${name}=${value}` });
      expect(planted.status, name).toBe(200);
      expect(await bodyOf(planted), name).toBeNull();
    }
  });
});

describe('host e origini', () => {
  it('NEG-011: una POST verso app con Origin di negozio-b è rifiutata da Better Auth con 403 e non crea sessioni', async () => {
    const user = await newUser('origine');
    const response = await call('/sign-in/email', {
      origin: `http://${FOREIGN_HOST}`,
      body: { email: user.email, password: user.password },
    });
    expect(response.status).toBe(403);
    expect(await sessionsOf(user)).toEqual([]);
  });

  it('NEG-011: con il cookie di una sessione valida, una POST con Origin di negozio-b è rifiutata con 403 e la sessione resta', async () => {
    const user = await newUser('origine-cookie');
    const { cookie } = await signIn(user);
    const response = await call('/sign-out', { cookie, origin: `http://${FOREIGN_HOST}`, body: {} });
    expect(response.status).toBe(403);
    expect(await sessionsOf(user)).toHaveLength(1);
    const accepted = await call('/sign-out', { cookie, body: {} });
    expect(accepted.status).toBe(200);
    expect(await sessionsOf(user)).toEqual([]);
  });

  it('ACC-T01: Better Auth risponde su app e su admin, e su un altro host non dà nessuna risposta 2xx e non scrive righe', async () => {
    for (const host of [APP_HOST, ADMIN_HOST]) {
      expect(await statusOrThrown('/get-session', { host }), host).toBe(200);
    }
    expect(is2xx(await statusOrThrown('/get-session', { host: FOREIGN_HOST })), 'get-session su negozio-b').toBe(false);

    const user = await newUser('host-estraneo');
    const signInForeign = await statusOrThrown('/sign-in/email', {
      host: FOREIGN_HOST,
      body: { email: user.email, password: user.password },
    });
    expect(is2xx(signInForeign), 'login su negozio-b').toBe(false);
    expect(await sessionsOf(user)).toEqual([]);
  });

  it('ACC-T01: una chiamata auth.api dal server senza header non trova il baseURL e fallisce', async () => {
    const getSession = getAuth().api.getSession as unknown as (input: object) => Promise<unknown>;
    await expect(getSession({})).rejects.toThrow();
  });
});

// Da ACC-T03 l'hook prima degli endpoint applica enforceSessionPolicy anche a get-session: qui la funzione si prova
// da sola, sulla riga letta dal proprietario, senza passare da Better Auth.
/** La sessione dell'utente (una sola) nella forma che enforceSessionPolicy riceve. */
async function policySessionOf(user: TestUser): Promise<EnforcedSession> {
  const result = await owner().query<EnforcedSession>(
    `SELECT "token", "kind", "rememberMe", "authenticatedAt", "lastActivityAt", "expiresAt"
       FROM public."session" WHERE "userId" = $1`,
    [user.id],
  );
  expect(result.rows, 'una sessione').toHaveLength(1);
  return result.rows[0]!;
}

describe('durata delle sessioni', () => {
  it('ACC-007: una sessione senza ricordami con authenticatedAt di 12 ore e 1 minuto fa è revocata, anche se la scadenza di Better Auth è più lontana', async () => {
    const user = await newUser('dodici-ore');
    const { cookie } = await signIn(user, { rememberMe: false });
    await owner().query(
      `UPDATE public."session" SET "authenticatedAt" = now() - interval '12 hours 1 minute', "lastActivityAt" = now()
        WHERE "userId" = $1`,
      [user.id],
    );
    const expires = await owner().query<{ later: boolean }>(
      'SELECT "expiresAt" > now() AS later FROM public."session" WHERE "userId" = $1',
      [user.id],
    );
    expect(expires.rows, 'la scadenza di Better Auth è ancora nel futuro').toEqual([{ later: true }]);
    const found = await policySessionOf(user);

    expect(await enforceSessionPolicy(found)).toEqual({ outcome: 'expired', touchActivity: false });
    expect(await sessionsOf(user)).toEqual([]);
    expect(await currentSession(cookie)).toBeNull();
  });

  it('ACC-007: una sessione con ricordami e ultima attività di 30 giorni e 1 minuto fa è revocata', async () => {
    const user = await newUser('trenta-giorni');
    const { cookie } = await signIn(user, { rememberMe: true });
    await owner().query(
      `UPDATE public."session" SET "lastActivityAt" = now() - interval '30 days 1 minute' WHERE "userId" = $1`,
      [user.id],
    );
    expect(await enforceSessionPolicy(await policySessionOf(user))).toEqual({
      outcome: 'expired',
      touchActivity: false,
    });
    expect(await sessionsOf(user)).toEqual([]);
    expect(await currentSession(cookie)).toBeNull();
  });

  it('ACC-007: una sessione valida con ultima attività di 2 minuti fa resta e lastActivityAt torna a adesso', async () => {
    const user = await newUser('attivita');
    await signIn(user, { rememberMe: false });
    await owner().query(
      `UPDATE public."session" SET "lastActivityAt" = now() - interval '2 minutes', "authenticatedAt" = now() - interval '1 hour'
        WHERE "userId" = $1`,
      [user.id],
    );
    const found = await policySessionOf(user);
    const before = Date.now() - 1000;
    expect(await enforceSessionPolicy(found)).toEqual({ outcome: 'ok', touchActivity: true });
    const [row] = await sessionsOf(user);
    expect(within(row!.lastActivityAt, before, Date.now() + 1000), 'lastActivityAt aggiornata').toBe(true);
  });

  it('ACC-007: una sessione valida con ultima attività di 10 secondi fa resta e lastActivityAt non cambia', async () => {
    const user = await newUser('attivita-recente');
    await signIn(user, { rememberMe: true });
    await owner().query(
      `UPDATE public."session" SET "lastActivityAt" = now() - interval '10 seconds' WHERE "userId" = $1`,
      [user.id],
    );
    const [before] = await sessionsOf(user);
    expect(await enforceSessionPolicy(await policySessionOf(user))).toEqual({ outcome: 'ok', touchActivity: false });
    const [after] = await sessionsOf(user);
    expect(after!.lastActivityAt).toEqual(before!.lastActivityAt);
  });
});

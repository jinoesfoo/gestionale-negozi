import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { getAuth } from '@/server/auth/auth';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { ADMIN_HOST, cookiePair, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  activateTotp,
  bodyOf,
  call,
  changeSession,
  COOKIE,
  deleteQueuedEmails,
  enableTotp,
  expiresCookie,
  insertPasskey,
  passkeysOf,
  platformActions,
  platformAudit,
  queuedEmails,
  sessionOf,
  sessionsOf,
  sessionTokenOf,
  setCookieLines,
  signIn,
  signInWithTotp,
  startTotpSignIn,
  statusAndCode,
  twoFactorEnabledOf,
} from '../../fixtures/auth-flows';
import { type Logged, withConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { FAILURE_CODE, withQueryFailure } from '../../fixtures/db-failure';
import { totpCode } from '../../fixtures/totp';

// L'hook di sessionPolicy prima di ogni endpoint di Better Auth e gli hook del database (03 §Better Auth, «Elenco
// consentito per host», e §Plugin `sessionPolicy`; OPS-020; ACC-T03, note (4) e (7) del piano). Ordine dei controlli:
// originHost (401 FOREIGN_HOST_SESSION con i cookie fatti scadere, anche su un endpoint non consentito su quell'host),
// poi l'elenco per host (404), poi checkSessionPolicy: una sessione scaduta si revoca; sugli endpoint di login la
// richiesta prosegue come anonima con gli header di scadenza prima del cookie nuovo, sugli altri risponde 401
// SESSION_EXPIRED. La rotazione si riconosce dal percorso: un login con il cookie di un'altra sessione nel browser non
// copia nulla. session_created e session_revoked li scrivono gli hook del database. Nota (f) della terza revisione di
// ACC-T03: un cambio di fattori senza sessione risponde 401 già nell'hook, con il messaggio del progetto, e
// verify-totp con il cookie di una sessione appena revocata per durata resta un login. Note (p) e (w) della sesta
// revisione: su app /passkey/update-passkey risponde 404, e /change-password riuscito scrive password_changed.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const EXPIRED_INTERVAL = '12 hours 1 minute';

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

afterEach(() => {
  vi.unstubAllGlobals();
  // Anche dopo un test scaduto a richiesta aperta: nessun guasto del database e nessuno spy della console resta attivo
  // al test successivo (vi.spyOn su un metodo che è già uno spy restituirebbe lo stesso spy).
  vi.restoreAllMocks();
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

const within = (date: Date | null | undefined, fromMs: number, toMs: number) =>
  date !== null && date !== undefined && date.getTime() >= fromMs && date.getTime() <= toMs;

/** Una sessione senza ricordami resa scaduta per ACC-007 (12 ore e 1 minuto dal login), con il proprietario. */
async function expire(cookie: string): Promise<void> {
  const result = await owner().query(
    `UPDATE public."session" SET "rememberMe" = false, "authenticatedAt" = now() - $2::interval, "lastActivityAt" = now()
      WHERE "token" = $1`,
    [decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1)).split('.')[0], EXPIRED_INTERVAL],
  );
  expect(result.rowCount).toBe(1);
}

/** Il servizio delle password trapelate simulato: nessuna corrispondenza. */
function stubPwnedServiceClean(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('0000000000000000000000000000000000A:1\r\n', { status: 200 })),
  );
}

describe('elenco consentito per host', () => {
  it('NEG-010: su app /update-user, /update-session, /sign-up/email, /two-factor/send-otp e /two-factor/verify-otp rispondono 404 anche con una sessione valida, e il nome non cambia', async () => {
    const user = await newUser('elenco-app');
    const { cookie } = await signIn(user);
    const cases: [string, unknown][] = [
      ['/update-user', { name: 'Nome cambiato' }],
      ['/update-session', { kind: 'passkey' }],
      ['/sign-up/email', { email: `prova-${randomUUID()}@prove.invalid`, password: 'una-password-lunga', name: 'X' }],
      ['/two-factor/send-otp', {}],
      ['/two-factor/verify-otp', { code: '123456' }],
    ];
    for (const [path, body] of cases) {
      expect((await call(path, { cookie, body })).status, path).toBe(404);
    }
    const name = await owner().query<{ name: string }>('SELECT "name" FROM public."user" WHERE "id" = $1', [user.id]);
    expect(name.rows[0]!.name).toBe('Utente elenco-app');
    // Controllo positivo: list-sessions su app risponde.
    expect((await call('/list-sessions', { cookie, method: 'GET' })).status).toBe(200);
  });

  // Nota (p) della sesta revisione di ACC-T03: su app dei /passkey/* rispondono solo i sei endpoint di login,
  // registrazione, elenco e rimozione. Il test usa la passkey dell'utente della sessione: con un id inesistente
  // l'endpoint risponderebbe già 404, ma con il codice PASSKEY_NOT_FOUND, e con la passkey di un altro utente 401.
  it('NEG-010 ACC-006: su app /passkey/update-passkey risponde 404 NOT_FOUND anche alla sessione password del proprietario della passkey, e il nome non cambia; list-user-passkeys con la stessa sessione risponde 200', async () => {
    const user = await newUser('rinomina-passkey');
    const passkey = await insertPasskey(owner(), user.id, 'Nome dato alla registrazione');
    const { cookie } = await signIn(user);
    const response = await call('/passkey/update-passkey', { cookie, body: { id: passkey.id, name: 'Nome nuovo' } });
    expect(await statusAndCode(response)).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect((await passkeysOf(owner(), user.id)).map((row) => row.name)).toEqual(['Nome dato alla registrazione']);
    // Controllo positivo: con la stessa sessione l'elenco delle passkey su app risponde.
    expect((await call('/passkey/list-user-passkeys', { cookie, method: 'GET' })).status).toBe(200);
  });

  it('NEG-010: su admin list-sessions, revoke-other-sessions, change-password, request-password-reset, passkey/list-user-passkeys e factor-enroll/request rispondono 404', async () => {
    const user = await newUser('elenco-admin');
    const { cookie } = await signIn(user, { host: ADMIN_HOST });
    const cases: [string, string, unknown][] = [
      ['/list-sessions', 'GET', undefined],
      ['/revoke-other-sessions', 'POST', {}],
      ['/change-password', 'POST', { currentPassword: user.password, newPassword: 'una-password-nuova-1' }],
      ['/request-password-reset', 'POST', { email: user.email }],
      ['/passkey/list-user-passkeys', 'GET', undefined],
      ['/factor-enroll/request', 'POST', {}],
    ];
    for (const [path, method, body] of cases) {
      expect((await call(path, { host: ADMIN_HOST, cookie, method, body })).status, path).toBe(404);
    }
    expect((await call('/get-session', { host: ADMIN_HOST, cookie })).status, 'get-session su admin').toBe(200);
  });
});

describe('sessione nata su un altro host', () => {
  it('ACC-T03: il cookie di una sessione di app ripresentato su admin riceve 401 FOREIGN_HOST_SESSION con i cookie a Max-Age=0, anche su list-sessions, che su admin non è consentito; la sessione non è revocata', async () => {
    const user = await newUser('host-estraneo');
    const { cookie } = await signIn(user);
    for (const [path, method] of [
      ['/get-session', 'GET'],
      ['/list-sessions', 'GET'],
    ] as const) {
      const response = await call(path, { host: ADMIN_HOST, cookie, method });
      expect(await statusAndCode(response), path).toEqual({ status: 401, code: 'FOREIGN_HOST_SESSION' });
      const sessionLines = setCookieLines(response, COOKIE.session);
      expect(sessionLines.length, `${path}: Set-Cookie del cookie di sessione`).toBeGreaterThan(0);
      expect(sessionLines.every(expiresCookie), `${path}: Max-Age=0`).toBe(true);
      const dataLines = setCookieLines(response, COOKIE.sessionData);
      expect(dataLines.length, `${path}: Set-Cookie del cookie dei dati in cache`).toBeGreaterThan(0);
      expect(dataLines.every(expiresCookie)).toBe(true);
    }
    expect(await sessionOf(owner(), cookie), 'la sessione di app esiste ancora').toBeDefined();
    expect((await call('/get-session', { cookie })).status, 'su app la sessione vale').toBe(200);
  });

  it('ACC-T03: il cookie di una sessione di admin ripresentato su app riceve 401 FOREIGN_HOST_SESSION', async () => {
    const user = await newUser('host-estraneo-admin');
    const { cookie } = await signIn(user, { host: ADMIN_HOST });
    expect(await statusAndCode(await call('/get-session', { cookie }))).toEqual({
      status: 401,
      code: 'FOREIGN_HOST_SESSION',
    });
  });
});

describe('sessione scaduta nell’hook prima degli endpoint', () => {
  it('ACC-007: su app revoke-session verso un’altra sessione con una sessione scaduta risponde 401 SESSION_EXPIRED con il cookie a Max-Age=0; la scaduta è revocata e l’altra esiste ancora', async () => {
    const user = await newUser('scaduta-revoke');
    const expired = await signIn(user, { rememberMe: false });
    const other = await signIn(user);
    await expire(expired.cookie);
    const otherRow = await sessionOf(owner(), other.cookie);
    const response = await call('/revoke-session', { cookie: expired.cookie, body: { token: otherRow!.token } });
    expect(await statusAndCode(response)).toEqual({ status: 401, code: 'SESSION_EXPIRED' });
    const lines = setCookieLines(response, COOKIE.session);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every(expiresCookie)).toBe(true);
    expect(await sessionOf(owner(), expired.cookie), 'la sessione scaduta è revocata').toBeUndefined();
    expect(await sessionOf(owner(), other.cookie), 'l’altra sessione esiste ancora').toBeDefined();
  });

  it('NEG-010 ACC-007: update-user, non consentito su app, risponde 404 prima del controllo della sessione scaduta e non cambia il nome', async () => {
    const user = await newUser('scaduta-update-user');
    const { cookie } = await signIn(user, { rememberMe: false });
    await expire(cookie);
    expect((await call('/update-user', { cookie, body: { name: 'Nome cambiato' } })).status).toBe(404);
    const name = await owner().query<{ name: string }>('SELECT "name" FROM public."user" WHERE "id" = $1', [user.id]);
    expect(name.rows[0]!.name).toBe('Utente scaduta-update-user');
    expect(await sessionOf(owner(), cookie), 'l’elenco viene prima: la sessione non è toccata').toBeDefined();
  });

  it('ACC-007: /sign-in/email con il cookie di una sessione scaduta e credenziali giuste risponde 200: la scaduta è revocata, il Max-Age=0 precede il cookie nuovo, e l’ultimo Set-Cookie vale alla richiesta successiva', async () => {
    const user = await newUser('scaduta-login');
    const expired = await signIn(user, { rememberMe: false });
    await expire(expired.cookie);
    const response = await call('/sign-in/email', {
      cookie: expired.cookie,
      body: { email: user.email, password: user.password, rememberMe: true },
    });
    expect(response.status).toBe(200);
    expect(await sessionOf(owner(), expired.cookie)).toBeUndefined();
    const lines = setCookieLines(response, COOKIE.session);
    expect(lines.length, 'due Set-Cookie per il cookie di sessione').toBeGreaterThanOrEqual(2);
    expect(expiresCookie(lines[0]!), 'il primo fa scadere il vecchio').toBe(true);
    const last = lines.at(-1)!;
    expect(expiresCookie(last), 'l’ultimo è il cookie nuovo').toBe(false);
    const fresh = last.split(';')[0]!;
    const session = await call('/get-session', { cookie: fresh });
    expect(await bodyOf(session)).toMatchObject({ user: { email: user.email } });
  });

  it('ACC-007: /request-password-reset con il cookie di una sessione scaduta risponde come a una richiesta anonima e revoca la sessione', async () => {
    const user = await newUser('scaduta-recupero');
    const { cookie } = await signIn(user, { rememberMe: false });
    await expire(cookie);
    const body = { email: user.email, redirectTo: '/recupera-password' };
    const anonymous = await call('/request-password-reset', { body });
    const withExpired = await call('/request-password-reset', { cookie, body });
    expect(withExpired.status).not.toBe(401);
    expect(withExpired.status).toBe(anonymous.status);
    expect(await bodyOf(withExpired)).toEqual(await bodyOf(anonymous));
    expect(await sessionOf(owner(), cookie)).toBeUndefined();
  });

  it('ACC-007 ACC-003: /two-factor/verify-totp con il cookie two_factor del login e quello di una sessione appena scaduta resta un login: la scaduta è revocata, il Max-Age=0 precede il cookie nuovo, la sessione nuova è password_totp con il ricordami del login e il TOTP non risulta attivato di nuovo', async () => {
    const user = await newUser('scaduta-verify-totp');
    const { secret } = await activateTotp(owner(), user);
    const expired = await signInWithTotp(user, secret, { rememberMe: false });
    await expire(expired.cookie);
    const pending = await startTotpSignIn(user, { rememberMe: true });
    const startedAt = Date.now();
    const response = await call('/two-factor/verify-totp', {
      cookie: `${expired.cookie}; ${pending.cookie}`,
      body: { code: totpCode(secret) },
    });
    expect(response.status).toBe(200);
    expect(await sessionOf(owner(), expired.cookie), 'la sessione scaduta è revocata').toBeUndefined();
    const lines = setCookieLines(response, COOKIE.session);
    expect(lines.length, 'due Set-Cookie per il cookie di sessione').toBeGreaterThanOrEqual(2);
    expect(expiresCookie(lines[0]!), 'il primo fa scadere il vecchio').toBe(true);
    const last = lines.at(-1)!;
    expect(expiresCookie(last), 'l’ultimo è il cookie nuovo').toBe(false);
    const fresh = await sessionOf(owner(), last.split(';')[0]!);
    expect(fresh, 'la sessione nuova').toMatchObject({ userId: user.id, kind: 'password_totp', rememberMe: true });
    expect(within(fresh?.authenticatedAt, startedAt - 1000, Date.now() + 1000), 'authenticatedAt di adesso').toBe(true);
    expect(await platformActions(owner(), user.id, ['two_factor_enabled']), 'solo l’attivazione iniziale').toHaveLength(
      1,
    );
    expect(await queuedEmails(user.email, 'factor-added'), 'solo l’email dell’attivazione iniziale').toHaveLength(1);
  });
});

describe('cambi di fattori senza sessione', () => {
  const cases: [string, string, unknown][] = [
    ['/passkey/generate-register-options', 'GET', undefined],
    ['/passkey/verify-registration', 'POST', { response: {} }],
    ['/two-factor/enable', 'POST', { password: 'una-password-qualsiasi' }],
    ['/passkey/delete-passkey', 'POST', { id: 'passkey-inesistente' }],
    ['/two-factor/disable', 'POST', { password: 'una-password-qualsiasi' }],
    ['/two-factor/generate-backup-codes', 'POST', { password: 'una-password-qualsiasi' }],
  ];

  it.each(cases)(
    'ACC-008: %s senza sessione su app riceve 401 UNAUTHORIZED dall’hook prima dell’endpoint, con il messaggio del progetto',
    async (path, method, body) => {
      const response = await call(path, { method, body });
      expect(response.status).toBe(401);
      expect(await bodyOf(response)).toMatchObject({
        code: 'UNAUTHORIZED',
        message: 'Serve una sessione: entra di nuovo.',
      });
    },
  );
});

// Nota (k) della quarta revisione di ACC-T03: un errore nella lettura della sessione dell'hook ferma la richiesta con
// 500, invece di diventare «nessuna sessione» e lasciare all'endpoint una sessione non controllata. L'errore si simula
// con una sola lettura fallita dell'adattatore interno di Better Auth (findSession): la prima della richiesta è quella
// dell'hook, e una seconda lettura, se l'endpoint la facesse, riuscirebbe.
describe('lettura della sessione che non riesce nell’hook', () => {
  /** Esegue la richiesta con la prossima lettura di una sessione dal database che fallisce. */
  async function withSessionReadFailure(request: () => Promise<Response>): Promise<Response> {
    const adapter = (await getAuth().$context).internalAdapter;
    const spy = vi
      .spyOn(adapter, 'findSession')
      .mockRejectedValueOnce(new Error('connessione al database caduta durante la lettura della sessione'));
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      return await request();
    } finally {
      // Solo se sono ancora al loro posto: dopo un test scaduto l'afterEach li ha già ripristinati, e il test
      // successivo può averne messi di suoi (tests/fixtures/console.ts).
      if (Object.is(adapter.findSession, spy)) spy.mockRestore();
      if (Object.is(console.error, quiet)) quiet.mockRestore();
    }
  }

  it('ACC-008: verify-totp con una sessione password che l’hook non riesce a leggere si ferma con 500 prima dell’endpoint: il TOTP resta spento, la sessione non cambia e non c’è riga two_factor_enabled; senza il guasto le regole rispondono 403', async () => {
    const user = await newUser('lettura-fallita-totp');
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { fromInvite: true, authenticatedSecondsAgo: 0 });
    const { secret } = await enableTotp(user, cookie);
    // La sessione non è più ammessa al primo fattore: da qui le regole di ACC-008 rifiutano l'attivazione.
    await changeSession(owner(), cookie, { fromInvite: false });
    const before = await sessionOf(owner(), cookie);

    const response = await withSessionReadFailure(() =>
      call('/two-factor/verify-totp', { cookie, body: { code: totpCode(secret) } }),
    );
    expect(response.status).toBe(500);
    expect(await twoFactorEnabledOf(owner(), user.id)).toBe(false);
    expect(await sessionOf(owner(), cookie), 'la stessa sessione, non ruotata').toMatchObject({
      id: before!.id,
      kind: 'password',
    });
    expect(await platformActions(owner(), user.id, ['two_factor_enabled'])).toEqual([]);

    const refused = await call('/two-factor/verify-totp', { cookie, body: { code: totpCode(secret) } });
    expect(await statusAndCode(refused)).toEqual({ status: 403, code: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED' });
    expect(await twoFactorEnabledOf(owner(), user.id)).toBe(false);
  });

  it('ACC-007: list-sessions con una sessione scaduta che l’hook non riesce a leggere si ferma con 500 invece di arrivare all’endpoint; senza il guasto risponde 401 SESSION_EXPIRED', async () => {
    const user = await newUser('lettura-fallita-scaduta');
    const { cookie } = await signIn(user, { rememberMe: false });
    await expire(cookie);

    const response = await withSessionReadFailure(() => call('/list-sessions', { cookie, method: 'GET' }));
    expect(response.status).toBe(500);
    expect(await sessionOf(owner(), cookie), 'la sessione non è toccata').toBeDefined();

    const refused = await call('/list-sessions', { cookie, method: 'GET' });
    expect(await statusAndCode(refused)).toEqual({ status: 401, code: 'SESSION_EXPIRED' });
  });
});

// Nota (l) della quinta revisione di ACC-T03: un errore del database non porta token, password, email né altri dati
// nei log, su nessun percorso di Better Auth (00 §4.2). Il guasto si simula nel pool dell'app (withQueryFailure di
// tests/fixtures/db-failure.ts): pool.query rifiuta, con un errore di PostgreSQL, le sole query che hanno fra i parametri
// il valore dato, così il DrizzleQueryError, con i parametri nel messaggio, nasce davvero da drizzle. Ogni chiamata dei
// metodi della console si legge come la scrive Node, con util.format dei suoi argomenti (tests/fixtures/console.ts).
describe('errori del database senza valori nel log', () => {
  /** Nessuna riga della console contiene uno dei valori dati. */
  function expectNoValues(logged: Logged, values: Record<string, string>): void {
    const text = logged.all.join('\n');
    for (const [name, value] of Object.entries(values)) expect(text, `nessuna riga con ${name}`).not.toContain(value);
  }

  it('00§4.2 ACC-007: list-sessions con una sessione che l’hook non riesce a leggere nemmeno la seconda volta risponde 500 FAILED_TO_GET_SESSION con il messaggio della nota (k); console.error scrive, nessuna riga porta il token, e senza il guasto la sessione c’è ancora', async () => {
    const user = await newUser('log-lettura');
    const { cookie } = await signIn(user);
    const token = sessionTokenOf(cookie);
    const { response, logged } = await withConsole(() =>
      withQueryFailure(
        (params) => params.includes(token),
        () => call('/list-sessions', { cookie, method: 'GET' }),
      ),
    );
    expect(response.status).toBe(500);
    expect(await bodyOf(response)).toMatchObject({
      code: 'FAILED_TO_GET_SESSION',
      message: 'Non è stato possibile leggere la sessione: riprova tra poco.',
    });
    expect(logged.errors.length, 'righe di console.error').toBeGreaterThan(0);
    expectNoValues(logged, { 'il token': token });
    expect(await sessionOf(owner(), cookie), 'la sessione c’è ancora').toBeDefined();
    expect((await call('/list-sessions', { cookie, method: 'GET' })).status, 'senza il guasto').toBe(200);
  });

  it('00§4.2: revoke-session verso un’altra sessione dello stesso utente, la cui lettura non riesce, risponde 500; console.error scrive, nessuna riga porta i token, e senza il guasto l’altra sessione c’è ancora', async () => {
    const user = await newUser('log-revoca');
    const current = await signIn(user);
    const other = await signIn(user);
    const otherToken = sessionTokenOf(other.cookie);
    const { response, logged } = await withConsole(() =>
      withQueryFailure(
        (params) => params.includes(otherToken),
        () => call('/revoke-session', { cookie: current.cookie, body: { token: otherToken } }),
      ),
    );
    expect(response.status).toBe(500);
    expect(logged.errors.length, 'righe di console.error').toBeGreaterThan(0);
    expectNoValues(logged, {
      'il token dell’altra sessione': otherToken,
      'il token della sessione corrente': sessionTokenOf(current.cookie),
    });
    expect(await sessionOf(owner(), other.cookie), 'l’altra sessione c’è ancora').toBeDefined();
  });

  it('00§4.2 ACC-007: list-sessions con il guasto sulla lettura dell’utente nel join di ripiego di findSession risponde 500 FAILED_TO_GET_SESSION; una riga di console.error cita il join di ripiego, nessuna riga porta l’id dell’utente né il token, e senza il guasto la sessione c’è ancora', async () => {
    const user = await newUser('log-join');
    const { cookie } = await signIn(user);
    const { response, logged } = await withConsole(() =>
      withQueryFailure(
        (params) => params.includes(user.id),
        () => call('/list-sessions', { cookie, method: 'GET' }),
      ),
    );
    expect(await statusAndCode(response)).toEqual({ status: 500, code: 'FAILED_TO_GET_SESSION' });
    expect(
      logged.errors.some((line) => line.includes('Failed to query fallback join for model user')),
      'la riga di console.error del join di ripiego',
    ).toBe(true);
    expectNoValues(logged, { 'l’id dell’utente': user.id, 'il token': sessionTokenOf(cookie) });
    expect(await sessionOf(owner(), cookie), 'la sessione c’è ancora').toBeDefined();
    expect((await call('/list-sessions', { cookie, method: 'GET' })).status, 'senza il guasto').toBe(200);
  });

  it('00§4.2 ACC-007: con il cookie firmato di una sessione cancellata e il guasto sulla sola seconda lettura del token la risposta è 500 FAILED_TO_GET_SESSION; una riga di console.error riporta il codice SQLSTATE del guasto, nessuna il token', async () => {
    const user = await newUser('log-cancellata');
    const { cookie } = await signIn(user);
    const token = sessionTokenOf(cookie);
    const deleted = await owner().query('DELETE FROM public."session" WHERE "token" = $1', [token]);
    expect(deleted.rowCount).toBe(1);
    let reads = 0;
    const { response, logged } = await withConsole(() =>
      withQueryFailure(
        (params) => params.includes(token) && ++reads === 2,
        () => call('/list-sessions', { cookie, method: 'GET' }),
      ),
    );
    expect(reads, 'la seconda lettura con il token c’è stata').toBeGreaterThanOrEqual(2);
    expect(await statusAndCode(response)).toEqual({ status: 500, code: 'FAILED_TO_GET_SESSION' });
    expect(
      logged.errors.some((line) => line.includes(FAILURE_CODE)),
      `una riga di console.error con il codice ${FAILURE_CODE}`,
    ).toBe(true);
    expectNoValues(logged, { 'il token': token });
  });

  it('00§4.2: con l’adattatore avvolto il controllo dello schema di Better Auth resta attivo: checkSchema del contesto è una funzione', async () => {
    expect(typeof (await getAuth().$context).checkSchema).toBe('function');
  });
});

describe('rotazione riconosciuta dal percorso', () => {
  it('ACC-003: un utente con una sessione passkey valida nel browser che fa /sign-in/email ottiene una sessione nuova password con authenticatedAt appena impostato', async () => {
    const user = await newUser('login-sopra-passkey');
    const passkey = await insertPasskey(owner(), user.id);
    const strong = await signIn(user);
    await changeSession(owner(), strong.cookie, {
      kind: 'passkey',
      authenticatedSecondsAgo: 3600,
      passkeyId: passkey.id,
    });
    const started = Date.now() - 1000;
    const { cookie } = await signIn(user, { cookie: strong.cookie, rememberMe: false });
    const row = await sessionOf(owner(), cookie);
    expect(row!.token).not.toBe((await sessionOf(owner(), strong.cookie))?.token);
    expect(row).toMatchObject({ kind: 'password', rememberMe: false, passkeyId: null, fromInvite: null });
    expect(within(row!.authenticatedAt, started, Date.now() + 1000)).toBe(true);
  });

  it('ACC-003: con la sessione dell’utente A nel browser, il login con password di B crea una sessione di B con kind password, authenticatedAt nuovo e nessun campo di A', async () => {
    const userA = await newUser('browser-a');
    const userB = await newUser('browser-b');
    const passkey = await insertPasskey(owner(), userA.id);
    const sessionA = await signIn(userA);
    await changeSession(owner(), sessionA.cookie, {
      kind: 'passkey',
      authenticatedSecondsAgo: 3600,
      passkeyId: passkey.id,
      fromInvite: true,
      factorEnrollInSeconds: 600,
    });
    const started = Date.now() - 1000;
    const { cookie } = await signIn(userB, { cookie: sessionA.cookie, rememberMe: false });
    const row = await sessionOf(owner(), cookie);
    expect(row).toMatchObject({
      userId: userB.id,
      kind: 'password',
      rememberMe: false,
      passkeyId: null,
      fromInvite: null,
      factorEnrollUntil: null,
    });
    expect(within(row!.authenticatedAt, started, Date.now() + 1000)).toBe(true);
  });

  it('ACC-003: /change-password con revokeOtherSessions da una sessione passkey crea una sessione passkey con lo stesso authenticatedAt e lo stesso passkeyId', async () => {
    stubPwnedServiceClean();
    const user = await newUser('cambio-password-passkey');
    const passkey = await insertPasskey(owner(), user.id);
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 120, passkeyId: passkey.id });
    const before = await sessionOf(owner(), cookie);
    const response = await call('/change-password', {
      cookie,
      body: { currentPassword: user.password, newPassword: `nuova-${randomUUID()}`, revokeOtherSessions: true },
    });
    expect(response.status).toBe(200);
    const rotated = cookiePair(response, COOKIE.session);
    expect(rotated).toBeDefined();
    const after = await sessionOf(owner(), rotated!);
    expect(after).toMatchObject({ kind: 'passkey', passkeyId: passkey.id, rememberMe: before!.rememberMe });
    expect(after!.authenticatedAt!.getTime()).toBe(before!.authenticatedAt!.getTime());
  });
});

describe('registro delle sessioni (OPS-020)', () => {
  it('OPS-020: il login scrive session_created con l’id della sessione; revoke-session e revoke-other-sessions scrivono session_revoked per ogni sessione chiusa', async () => {
    const user = await newUser('registro-sessioni');
    const current = await signIn(user);
    const second = await signIn(user);
    const third = await signIn(user);
    const ids = await Promise.all(
      [current, second, third].map(async ({ cookie }) => (await sessionOf(owner(), cookie))!),
    );
    const created = await platformAudit(owner(), user.id, ['session_created']);
    expect(created.map((row) => row.object_id)).toEqual(ids.map((row) => row.id));
    for (const row of created) expect(row).toMatchObject({ actor_type: 'user', object_type: 'session', shop_id: null });

    const revoke = await call('/revoke-session', { cookie: current.cookie, body: { token: ids[1]!.token } });
    expect(revoke.status).toBe(200);
    expect((await platformAudit(owner(), user.id, ['session_revoked'])).map((row) => row.object_id)).toEqual([
      ids[1]!.id,
    ]);

    const others = await call('/revoke-other-sessions', { cookie: current.cookie, body: {} });
    expect(others.status).toBe(200);
    expect((await platformAudit(owner(), user.id, ['session_revoked'])).map((row) => row.object_id).sort()).toEqual(
      [ids[1]!.id, ids[2]!.id].sort(),
    );
    expect((await sessionsOf(owner(), user.id)).map((row) => row.id)).toEqual([ids[0]!.id]);
  });
});

// Nota (w) della sesta revisione di ACC-T03: /change-password riscrive la password con l'adattatore di Better Auth, e
// la riga password_changed la scrive un hook di sessionPolicy dopo l'endpoint, solo se è riuscito, con audit_platform.
describe('cambio della password (OPS-020)', () => {
  it('OPS-020 ACC-002: /change-password riuscito scrive password_changed con autore l’utente; uno con la password attuale sbagliata non scrive nulla', async () => {
    stubPwnedServiceClean();
    const user = await newUser('cambio-password-registro');
    const { cookie } = await signIn(user);

    const refused = await call('/change-password', {
      cookie,
      body: { currentPassword: 'una-password-sbagliata', newPassword: `nuova-${randomUUID()}` },
    });
    expect(await statusAndCode(refused), 'password attuale sbagliata').toEqual({
      status: 400,
      code: 'INVALID_PASSWORD',
    });
    expect(await platformActions(owner(), user.id, ['password_changed'])).toEqual([]);

    const response = await call('/change-password', {
      cookie,
      body: { currentPassword: user.password, newPassword: `nuova-${randomUUID()}` },
    });
    expect(response.status).toBe(200);
    expect(await platformAudit(owner(), user.id, ['password_changed'])).toMatchObject([
      { actor_type: 'user', actor_user_id: user.id, object_type: 'user', object_id: user.id, shop_id: null },
    ]);
  });
});

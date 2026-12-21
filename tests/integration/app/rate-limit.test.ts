import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  activateTotp,
  call,
  changeRateLimitRow,
  deleteLoginFailures,
  deleteQueuedEmails,
  deleteRateLimitRows,
  knownDeviceCookie,
  rateLimitIp,
  rateLimitRowsOf,
  signIn,
  startTotpSignIn,
  statusAndCode,
  testIp,
  twoFactorFailuresOf,
} from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { totpCode } from '../../fixtures/totp';

// Limiti per IP di Better Auth (03 ACC-004, §Better Auth, riga `rateLimit`; ACC-T04, note (3) e (13) del piano). Il
// limitatore è acceso anche nei test e conta per IP e percorso esatto nella tabella rateLimit (chiave
// `<ip>|<percorso>`), ogni richiesta accettata, riuscita o fallita: 10 ogni 15 minuti a /sign-in/email e a ciascun
// endpoint di /two-factor/*, 5 a /request-password-reset (al posto delle regole di Better Auth, 3 ogni 10 o 60 secondi);
// sugli altri percorsi restano le regole di Better Auth (100 richieste ogni 10 secondi); i percorsi che non sono rotte
// di Better Auth, e GET /reset-password/<token>, non scrivono righe. Il 429 è quello di Better Auth: senza codice, con
// X-Retry-After contato dall'ultima richiesta accettata. Il contatore di una chiave riparte solo dopo 15 minuti senza
// richieste accettate (non è una finestra mobile), e la pulizia delle righe vecchie, che scatta quando un contatore
// riparte, ne tiene 15 minuti (regola '/__rl-window'): il tempo si sposta retrodatando lastRequest con il proprietario
// (00 §5). Le richieste senza x-forwarded-for vengono da 127.0.0.1, l'IP esente di AUTH_RATE_LIMIT_TEST_ALLOW_IP
// (.env.test, come .env.test.example): nessuna regola lo limita, e ogni prova dell'esenzione ha accanto la stessa serie
// da un IP non esente, che riceve 429, così prova che il limitatore è acceso. Gli IP non esenti sono /64 casuali del
// prefisso di documentazione 2001:db8::/32 (testIp), con le righe di rateLimit cancellate prima e dopo. I login sbagliati
// usano email sconosciute tutte diverse, così il ritardo per email (dopo 5 fallimenti) non scatta; le loro righe di
// login_failures si cancellano alla fine.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const usedEmails: string[] = [];
const usedIps: string[] = [];
/** La finestra dei limiti di /sign-in/email, /two-factor/* e /request-password-reset, in secondi. */
const WINDOW_SECONDS = 900;
const INVALID_LOGIN = { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' };
const INVALID_COOKIE = { status: 401, code: 'INVALID_TWO_FACTOR_COOKIE' };
/** Il 429 del limitatore di Better Auth: solo il messaggio, senza codice. */
const LIMITED = { status: 429, code: undefined };

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

afterAll(async () => {
  await deleteLoginFailures(usedEmails);
  for (const ip of usedIps) await deleteRateLimitRows(ip);
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

const repeat = <T>(times: number, value: T): T[] => Array.from({ length: times }, () => value);

/** Un'email sconosciuta, diversa a ogni chiamata. */
function unknownEmail(): string {
  const email = `prova-limite-${randomUUID()}@prove.invalid`;
  usedEmails.push(email);
  return email;
}

/** Un IP non esente nuovo, con le sue righe di rateLimit cancellate prima dell'uso. */
async function clientIp(): Promise<string> {
  const ip = testIp();
  usedIps.push(ip);
  await deleteRateLimitRows(ip);
  return ip;
}

/** La chiave di rateLimit dell'IP per il percorso. */
const keyOf = (ip: string, path: string) => `${rateLimitIp(ip)}|${path}`;

/** Un login con un'email sconosciuta (401), dall'IP dato o, senza, dall'IP esente. */
const wrongSignIn = (ip?: string) =>
  call('/sign-in/email', {
    ip,
    body: { email: unknownEmail(), password: 'password-sbagliata-di-prova', rememberMe: true },
  });

/** /two-factor/verify-totp senza sessione, con il cookie dato o senza. */
const verifyTotp = (ip?: string, cookie?: string, code = '123456') =>
  call('/two-factor/verify-totp', { ip, cookie, body: { code } });

/** La richiesta del link di recupero per un'email sconosciuta (200, nessun link). */
const resetRequest = (ip?: string) => call('/request-password-reset', { ip, body: { email: unknownEmail() } });

/** get-session senza cookie (200, sessione nulla). */
const getSession = (ip?: string) => call('/get-session', { ip });

/** `times` richieste una dopo l'altra. */
async function inSeries(times: number, send: () => Promise<Response>): Promise<Response[]> {
  const responses: Response[] = [];
  for (let index = 0; index < times; index++) responses.push(await send());
  return responses;
}

/** Stato e codice d'errore di ogni risposta, nell'ordine. */
const outcomes = (responses: Response[]) => Promise.all(responses.map((response) => statusAndCode(response)));

/** I secondi dell'header X-Retry-After del 429 di Better Auth. */
function retryAfterOf(response: Response): number {
  const value = response.headers.get('x-retry-after');
  expect(value, 'header X-Retry-After').not.toBeNull();
  return Number(value);
}

/** Le chiavi di rateLimit che contengono il testo dato, di qualunque IP (00 §4.3: un token non deve finirci mai). */
async function rateLimitKeysWith(text: string): Promise<string[]> {
  const result = await owner().query<{ key: string }>(
    'SELECT "key" FROM public."rateLimit" WHERE strpos("key", $1) > 0 ORDER BY "key"',
    [text],
  );
  return result.rows.map((row) => row.key);
}

/** Fa scadere la sessione provvisoria del TOTP dell'utente (riga 2fa-<id>, con valore l'id dell'utente; 00 §5). */
async function expireTwoFactorChallenge(userId: string): Promise<void> {
  const result = await owner().query(
    `UPDATE public."verification" SET "expiresAt" = now() - interval '1 minute'
      WHERE "value" = $1 AND "identifier" LIKE '2fa-%'`,
    [userId],
  );
  expect(result.rowCount, 'sessione provvisoria del TOTP').toBe(1);
}

describe('IP esente (AUTH_RATE_LIMIT_TEST_ALLOW_IP)', () => {
  it('ACC-004: 11 richieste a /sign-in/email dall’IP esente rispondono tutte 401, nessuna 429; la stessa serie da un IP non esente riceve 429 all’undicesima', async () => {
    expect(await outcomes(await inSeries(11, () => wrongSignIn()))).toEqual(repeat(11, INVALID_LOGIN));

    const ip = await clientIp();
    expect(await outcomes(await inSeries(11, () => wrongSignIn(ip)))).toEqual([...repeat(10, INVALID_LOGIN), LIMITED]);
  });

  it('ACC-004: 11 richieste a /two-factor/verify-totp dall’IP esente senza un cookie two_factor valido (sessione provvisoria scaduta), anche con il codice giusto, rispondono tutte 401 INVALID_TWO_FACTOR_COOKIE, nessuna 429, e non scrivono two_factor_failures; la stessa serie da un IP non esente riceve 429 all’undicesima', async () => {
    const user = await newUser('limite-esente-totp');
    const { secret } = await activateTotp(owner(), user);
    const { cookie } = await startTotpSignIn(user);
    await expireTwoFactorChallenge(user.id);

    const exempt = await inSeries(11, () => verifyTotp(undefined, cookie, totpCode(secret)));
    expect(await outcomes(exempt)).toEqual(repeat(11, INVALID_COOKIE));
    expect(await twoFactorFailuresOf(user.id), 'gli hook del contatore per utente non fanno nulla').toBeUndefined();

    const ip = await clientIp();
    const limited = await inSeries(11, () => verifyTotp(ip, cookie, totpCode(secret)));
    expect(await outcomes(limited)).toEqual([...repeat(10, INVALID_COOKIE), LIMITED]);
    expect(await twoFactorFailuresOf(user.id)).toBeUndefined();
  });

  it('ACC-004: 6 richieste a /request-password-reset dall’IP esente rispondono tutte 200, nessuna 429; la stessa serie da un IP non esente riceve 429 alla sesta', async () => {
    const exempt = await inSeries(6, () => resetRequest());
    expect(exempt.map((response) => response.status)).toEqual(repeat(6, 200));

    const ip = await clientIp();
    const limited = await inSeries(6, () => resetRequest(ip));
    expect(limited.map((response) => response.status)).toEqual([...repeat(5, 200), 429]);
  });

  it('ACC-004: 101 get-session simultanee senza cookie dall’IP esente rispondono tutte 200, nessuna 429; da un IP non esente, con la regola globale di Better Auth (100 richieste ogni 10 secondi), almeno una riceve 429', async () => {
    const exempt = await Promise.all(Array.from({ length: 101 }, () => getSession()));
    expect(exempt.map((response) => response.status)).toEqual(repeat(101, 200));

    const ip = await clientIp();
    const limited = (await Promise.all(Array.from({ length: 101 }, () => getSession(ip)))).map(
      (response) => response.status,
    );
    expect(
      limited.filter((status) => status !== 200 && status !== 429),
      'solo 200 e 429',
    ).toEqual([]);
    expect(limited.filter((status) => status === 429).length).toBeGreaterThanOrEqual(1);
  });
});

describe('IP non esente', () => {
  it('ACC-004: /sign-in/email da un IP non esente: le prime 10 richieste (email sconosciute) rispondono 401, l’undicesima 429 del limitatore di Better Auth, senza codice, con X-Retry-After di circa 15 minuti; il contatore resta a 10', async () => {
    const ip = await clientIp();
    expect(await outcomes(await inSeries(10, () => wrongSignIn(ip)))).toEqual(repeat(10, INVALID_LOGIN));

    const eleventh = await wrongSignIn(ip);
    expect(await statusAndCode(eleventh)).toEqual(LIMITED);
    const retryAfter = retryAfterOf(eleventh);
    expect(retryAfter).toBeGreaterThan(WINDOW_SECONDS - 60);
    expect(retryAfter).toBeLessThanOrEqual(WINDOW_SECONDS);
    expect(await rateLimitRowsOf(ip)).toMatchObject([{ key: keyOf(ip, '/sign-in/email'), count: 10 }]);
  });

  it('ACC-004: il limitatore conta anche i login riusciti: dopo 10 login riusciti dallo stesso IP non esente, l’undicesimo con la password giusta riceve 429', async () => {
    const user = await newUser('limite-login-riusciti');
    const ip = await clientIp();
    for (let attempt = 1; attempt <= 10; attempt++) await signIn(user, { ip });

    const eleventh = await call('/sign-in/email', {
      ip,
      cookie: await knownDeviceCookie(user.id),
      body: { email: user.email, password: user.password, rememberMe: true },
    });
    expect(await statusAndCode(eleventh)).toEqual(LIMITED);
    expect(await rateLimitRowsOf(ip)).toMatchObject([{ key: keyOf(ip, '/sign-in/email'), count: 10 }]);
  });

  it('ACC-004: /request-password-reset da un IP non esente: le prime 5 richieste rispondono 200 (la regola di Better Auth, 3 ogni 60 secondi, è sostituita da 5 ogni 900), la sesta 429 senza codice, con X-Retry-After di circa 15 minuti', async () => {
    const ip = await clientIp();
    const first = await inSeries(5, () => resetRequest(ip));
    expect(first.map((response) => response.status)).toEqual(repeat(5, 200));

    const sixth = await resetRequest(ip);
    expect(await statusAndCode(sixth)).toEqual(LIMITED);
    const retryAfter = retryAfterOf(sixth);
    expect(retryAfter).toBeGreaterThan(WINDOW_SECONDS - 60);
    expect(retryAfter).toBeLessThanOrEqual(WINDOW_SECONDS);
    expect(await rateLimitRowsOf(ip)).toMatchObject([{ key: keyOf(ip, '/request-password-reset'), count: 5 }]);
  });

  it('ACC-004: /two-factor/verify-totp senza cookie two_factor da un IP non esente: le prime 10 rispondono 401 INVALID_TWO_FACTOR_COOKIE, l’undicesima 429 senza codice, con X-Retry-After; /two-factor/enable dallo stesso IP non riceve 429, perché ogni endpoint del plugin ha il suo contatore', async () => {
    const ip = await clientIp();
    expect(await outcomes(await inSeries(10, () => verifyTotp(ip)))).toEqual(repeat(10, INVALID_COOKIE));

    const eleventh = await verifyTotp(ip);
    expect(await statusAndCode(eleventh)).toEqual(LIMITED);
    const retryAfter = retryAfterOf(eleventh);
    expect(retryAfter).toBeGreaterThan(WINDOW_SECONDS - 60);
    expect(retryAfter).toBeLessThanOrEqual(WINDOW_SECONDS);

    const enable = await call('/two-factor/enable', { ip, body: { password: 'password-di-prova-qualsiasi' } });
    expect(enable.status).not.toBe(429);
    expect(await rateLimitRowsOf(ip)).toMatchObject([
      { key: keyOf(ip, '/two-factor/enable'), count: 1 },
      { key: keyOf(ip, '/two-factor/verify-totp'), count: 10 },
    ]);
  });

  it('ACC-004: il contatore non è una finestra mobile: 10 richieste a /sign-in/email da un IP non esente, con lastRequest retrodatato di 10 minuti dopo ognuna, e l’undicesima riceve 429, con X-Retry-After contato dall’ultima richiesta accettata (5 minuti)', async () => {
    const ip = await clientIp();
    for (let attempt = 1; attempt <= 10; attempt++) {
      expect(await statusAndCode(await wrongSignIn(ip)), `richiesta ${attempt}`).toEqual(INVALID_LOGIN);
      await changeRateLimitRow(ip, '/sign-in/email', { lastRequestSecondsAgo: 10 * 60 });
    }

    const eleventh = await wrongSignIn(ip);
    expect(await statusAndCode(eleventh)).toEqual(LIMITED);
    const retryAfter = retryAfterOf(eleventh);
    expect(retryAfter).toBeGreaterThan(4 * 60);
    expect(retryAfter).toBeLessThanOrEqual(5 * 60);
  });

  it('ACC-004: conservazione dei contatori: la riga di /sign-in/email di 14 minuti fa sopravvive alla pulizia che scatta quando il contatore di get-session riparte (11 secondi dopo la sua ultima richiesta, dallo stesso IP), che cancella invece una riga di 16 minuti fa, e l’undicesimo tentativo in 15 minuti dallo stesso IP riceve 429', async () => {
    const ip = await clientIp();
    expect(await outcomes(await inSeries(10, () => wrongSignIn(ip)))).toEqual(repeat(10, INVALID_LOGIN));
    await changeRateLimitRow(ip, '/sign-in/email', { lastRequestSecondsAgo: 14 * 60 });
    expect(await statusAndCode(await verifyTotp(ip))).toEqual(INVALID_COOKIE);
    await changeRateLimitRow(ip, '/two-factor/verify-totp', { lastRequestSecondsAgo: 16 * 60 });
    expect((await getSession(ip)).status).toBe(200);
    await changeRateLimitRow(ip, '/get-session', { count: 5, lastRequestSecondsAgo: 11 });

    expect((await getSession(ip)).status).toBe(200);
    // count = 1: il contatore di get-session è ripartito, e con lui è scattata la pulizia.
    expect(await rateLimitRowsOf(ip)).toMatchObject([
      { key: keyOf(ip, '/get-session'), count: 1 },
      { key: keyOf(ip, '/sign-in/email'), count: 10 },
    ]);

    const eleventh = await wrongSignIn(ip);
    expect(await statusAndCode(eleventh)).toEqual(LIMITED);
    const retryAfter = retryAfterOf(eleventh);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
  });

  it('ACC-004: una GET /reset-password/<token> da un IP non esente risponde 404 e non scrive righe in rateLimit, così il token non finisce in una chiave; la POST /reset-password con il token nel corpo conta invece sotto la regola di Better Auth', async () => {
    const ip = await clientIp();
    const token = randomBytes(18).toString('base64url');
    const callback = await call(`/reset-password/${token}?callbackURL=%2Frecupera-password`, { ip, method: 'GET' });
    expect(callback.status).toBe(404);
    expect(await rateLimitRowsOf(ip)).toEqual([]);
    expect(await rateLimitKeysWith(token)).toEqual([]);

    const reset = await call('/reset-password', { ip, body: { token, newPassword: 'una-password-nuova-di-prova' } });
    expect(await statusAndCode(reset)).toEqual({ status: 400, code: 'INVALID_TOKEN' });
    expect(await rateLimitRowsOf(ip)).toMatchObject([{ key: keyOf(ip, '/reset-password'), count: 1 }]);
    expect(await rateLimitKeysWith(token)).toEqual([]);
  });

  it('ACC-004: GET /<percorso inesistente>, POST /sign-in/<segmento inesistente> e GET e POST /two-factor/<segmento inesistente> da un IP non esente rispondono 404 e non scrivono righe in rateLimit, mentre /sign-in/email dallo stesso IP ne scrive una', async () => {
    const ip = await clientIp();
    const segment = `prova-${randomUUID()}`;
    const requests: { label: string; send: () => Promise<Response> }[] = [
      { label: `GET /${segment}`, send: () => call(`/${segment}`, { ip, method: 'GET' }) },
      {
        label: `POST /sign-in/${segment}`,
        send: () =>
          call(`/sign-in/${segment}`, { ip, body: { email: unknownEmail(), password: 'password-sbagliata-di-prova' } }),
      },
      { label: `GET /two-factor/${segment}`, send: () => call(`/two-factor/${segment}`, { ip, method: 'GET' }) },
      {
        label: `POST /two-factor/${segment}`,
        send: () => call(`/two-factor/${segment}`, { ip, body: { code: '123456' } }),
      },
    ];
    for (const { label, send } of requests) expect((await send()).status, label).toBe(404);
    expect(await rateLimitRowsOf(ip)).toEqual([]);
    expect(await rateLimitKeysWith(segment)).toEqual([]);

    expect(await statusAndCode(await wrongSignIn(ip))).toEqual(INVALID_LOGIN);
    expect(await rateLimitRowsOf(ip)).toMatchObject([{ key: keyOf(ip, '/sign-in/email'), count: 1 }]);
  });
});

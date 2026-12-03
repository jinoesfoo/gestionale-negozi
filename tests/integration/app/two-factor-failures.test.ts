import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { getAuth } from '@/server/auth/auth';
import { closeDb, getPool } from '@/server/db/client';
import { enqueueEmail } from '@/server/email/enqueue';
import { getAppBoss, stopAppBoss } from '@/server/jobs/app-boss';
import { ADMIN_HOST, cookiePair, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  activateTotp,
  backdateTwoFactorFailures,
  bodyOf,
  call,
  changeSession,
  COOKIE,
  deleteLoginFailures,
  deleteQueuedEmails,
  deleteRateLimitRows,
  deviceHashOf,
  enableTotp,
  knownLoginsOf,
  newDeviceId,
  queuedEmails,
  sessionOf,
  setTwoFactorFailures,
  signIn,
  signInWithTotp,
  startTotpSignIn,
  statusAndCode,
  testIp,
  twoFactorFailuresOf,
  verificationRowsOf,
} from '../../fixtures/auth-flows';
import { withConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { FAILURE_CODE, pgFailure, withQueryFailure } from '../../fixtures/db-failure';
import { totpCode, wrongTotpCode } from '../../fixtures/totp';

// Contatore per utente dei fallimenti del secondo fattore all'accesso (03 ACC-004, §Plugin `sessionPolicy`, «Contatore
// per utente del secondo fattore», §Tabelle `two_factor_failures`; ACC-T04, nota (6) del piano). Un hook prima di
// /two-factor/verify-totp e /two-factor/verify-backup-code senza sessione autenticata (login), su app e su admin,
// ricava l'utente dal cookie firmato two_factor e dalla riga 2fa-<id> non scaduta e, come ultimo controllo prima
// dell'endpoint, riserva il tentativo con un'istruzione atomica: una richiesta rifiutata prima non conta. Dopo 5
// tentativi contati nella finestra di 24 ore ogni tentativo attende min(2^(n−5), 60) secondi dall'ultimo (altrimenti
// 429 TWO_FACTOR_SLOW_DOWN), dopo 30 è rifiutato fino alla fine della finestra (429 TWO_FACTOR_LOCKED), sempre con
// Retry-After; i rifiuti non contano e non prolungano la finestra. Al decimo tentativo contato parte, una volta per
// finestra, l'email «tentativi falliti sul secondo fattore» (modello two-factor-failures), che se non si accoda riparte
// al tentativo successivo (alerted_at). Una verifica riuscita cancella la riga; il login con password e la verify-totp
// di attivazione (con una sessione, ACC-008) non la toccano. Il blocco dell'account del plugin twoFactor è disattivato:
// lockedUntil resta nullo. Il tempo si sposta retrodatando la riga del contatore con il proprietario (00 §5), mai
// aspettando. Senza x-forwarded-for le richieste vengono dall'IP esente dei test; i tentativi da IP diversi usano IP di
// documentazione nuovi (testIp), con le loro righe di rateLimit cancellate prima e dopo. Le email si leggono dalla coda
// (lavori email.send), come negli altri test dell'area; i guasti dell'accodamento si simulano una volta sola, con un
// errore che cita l'indirizzo, come in factor-enroll.test.ts.

vi.mock('@/server/email/enqueue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/email/enqueue')>();
  return { ...actual, enqueueEmail: vi.fn(actual.enqueueEmail) };
});
vi.mock('@/server/jobs/app-boss', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/jobs/app-boss')>();
  return { ...actual, getAppBoss: vi.fn(actual.getAppBoss) };
});

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const usedIps: string[] = [];

const ALERT_TEMPLATE = 'two-factor-failures';
const RECOVERY_URL = 'http://app.localhost:3000/recupera-password';
const SECURITY_URL = 'http://app.localhost:3000/sicurezza';
const WINDOW_SECONDS = 24 * 60 * 60;
const CAUSE = 'coda dei lavori non raggiungibile';
const INVALID_CODE = { status: 401, code: 'INVALID_CODE' };
const INVALID_BACKUP_CODE = { status: 401, code: 'INVALID_BACKUP_CODE' };
const INVALID_COOKIE = { status: 401, code: 'INVALID_TWO_FACTOR_COOKIE' };

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

afterEach(() => {
  // Anche dopo un test interrotto: nessun guasto armato resta al test successivo. vi.fn(impl) torna all'implementazione
  // vera; restoreAllMocks ripristina gli spy di vi.spyOn (console, pool).
  vi.mocked(enqueueEmail).mockReset();
  vi.mocked(getAppBoss).mockReset();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await deleteLoginFailures(createdUsers.map((user) => user.email));
  for (const ip of usedIps) await deleteRateLimitRows(ip);
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

/** Un IP che il limitatore non esenta, nuovo, con le sue righe di rateLimit cancellate prima dell'uso. */
async function freshIp(): Promise<string> {
  const ip = testIp();
  usedIps.push(ip);
  await deleteRateLimitRows(ip);
  return ip;
}

/** L'attesa richiesta dopo `count` tentativi contati: min(2^(count−5), 60) secondi, da 5 tentativi in su (ACC-004). */
const waitSeconds = (count: number) => (count < 5 ? 0 : Math.min(2 ** (count - 5), 60));

/**
 * L'attesa richiesta prima del prossimo tentativo, senza aspettarla: last_failure_at della riga dell'utente retrodatato
 * di quei secondi più 1 (00 §5). Sotto i 5 tentativi contati non serve.
 */
async function skipWait(userId: string): Promise<void> {
  const row = await twoFactorFailuresOf(userId);
  if (row === undefined || row.count < 5) return;
  await backdateTwoFactorFailures(userId, { lastFailureSecondsAgo: waitSeconds(row.count) + 1 });
}

/** Un tentativo di login con un codice TOTP: login con la password giusta, poi verify-totp dallo stesso IP. */
async function totpAttempt(user: TestUser, code: string, ip?: string): Promise<Response> {
  const { cookie } = await startTotpSignIn(user, { ip });
  return call('/two-factor/verify-totp', { cookie, ip, body: { code } });
}

/** Un tentativo di login con un codice di recupero: login con la password giusta, poi verify-backup-code. */
async function backupAttempt(user: TestUser, code: string): Promise<Response> {
  const { cookie } = await startTotpSignIn(user);
  return call('/two-factor/verify-backup-code', { cookie, body: { code } });
}

interface Refusal {
  status: number;
  code: unknown;
  message: string;
  retryAfter: string | null;
}

/** Lo stato, il codice, il messaggio e l'header Retry-After della risposta (il corpo si consuma). */
async function refusalOf(response: Response): Promise<Refusal> {
  const body = await bodyOf(response).catch(() => null);
  return {
    status: response.status,
    code: body?.code,
    message: typeof body?.message === 'string' ? body.message : '',
    retryAfter: response.headers.get('retry-after'),
  };
}

/** I secondi dell'header Retry-After del rifiuto: un intero positivo. */
function retryAfterSeconds(refusal: Refusal): number {
  expect(refusal.retryAfter, 'header Retry-After con i secondi').toMatch(/^[1-9][0-9]*$/);
  return Number(refusal.retryAfter);
}

/** Il messaggio riporta quel numero di secondi (non come parte di un altro numero). */
const mentionsSeconds = (message: string, seconds: number) => new RegExp(`(^|\\D)${seconds}(\\D|$)`).test(message);

/** twoFactor.lockedUntil dell'utente: il blocco dell'account del plugin è disattivato (ACC-004). */
async function lockedUntilOf(userId: string): Promise<Date | null> {
  const result = await owner().query<{ lockedUntil: Date | null }>(
    'SELECT "lockedUntil" FROM public."twoFactor" WHERE "userId" = $1',
    [userId],
  );
  expect(result.rows, 'la riga di twoFactor dell’utente').toHaveLength(1);
  return result.rows[0]!.lockedUntil;
}

/**
 * I dati dell'email «tentativi falliti» (03, nota (b) della fase test di ACC-T04): `at` è la data ISO del tentativo che
 * l'ha accodata, fra `fromMs` e `toMs`, `attempts` i tentativi contati, e i link al recupero della password e a
 * /sicurezza.
 */
function expectAlertData(data: Record<string, unknown>, attempts: number, fromMs: number, toMs: number): void {
  expect(data).toEqual({ at: expect.any(String), attempts, recoveryUrl: RECOVERY_URL, securityUrl: SECURITY_URL });
  const at = data.at as string;
  expect(new Date(at).toISOString(), '`at` è la data ISO').toBe(at);
  expect(Date.parse(at)).toBeGreaterThanOrEqual(fromMs - 1000);
  expect(Date.parse(at)).toBeLessThanOrEqual(toMs + 1000);
}

describe('contatore per utente del secondo fattore', () => {
  it('ACC-004: 11 codici TOTP sbagliati in sessioni provvisorie diverse dall’IP esente non bloccano l’account: nessun 429, e dopo l’attesa (last_failure_at retrodatato) il codice giusto entra, la riga del contatore sparisce e twoFactor.lockedUntil resta nullo', async () => {
    const user = await newUser('undici-sbagliati');
    const { secret } = await activateTotp(owner(), user);
    for (let attempt = 1; attempt <= 11; attempt += 1) {
      await skipWait(user.id);
      expect(await statusAndCode(await totpAttempt(user, wrongTotpCode(secret))), `tentativo ${attempt}`).toEqual(
        INVALID_CODE,
      );
      expect(await twoFactorFailuresOf(user.id), `tentativo ${attempt} contato`).toMatchObject({ count: attempt });
    }
    expect(await lockedUntilOf(user.id), 'nessun blocco dell’account del plugin').toBeNull();

    await skipWait(user.id);
    const { cookie } = await signInWithTotp(user, secret);
    expect(await sessionOf(owner(), cookie)).toMatchObject({ kind: 'password_totp' });
    expect(await twoFactorFailuresOf(user.id), 'la verifica riuscita cancella la riga').toBeUndefined();
    expect(await lockedUntilOf(user.id)).toBeNull();
  });

  it('ACC-004: 31 tentativi da 31 IP diversi, ciascuno dopo un login con la password giusta e dopo l’attesa richiesta: i 30 codici sbagliati arrivano all’endpoint, il trentunesimo con il codice giusto riceve 429 TWO_FACTOR_LOCKED con Retry-After fino alla fine della finestra e un messaggio con «24 ore» e la passkey; l’email «tentativi falliti» parte una sola volta, dopo il decimo; a finestra finita (window_start retrodatato di 24 ore e 1 minuto) il codice giusto entra e cancella la riga', async () => {
    const user = await newUser('trentuno-ip');
    const { secret } = await activateTotp(owner(), user);
    const alerts = () => queuedEmails(user.email, ALERT_TEMPLATE);

    for (let attempt = 1; attempt <= 30; attempt += 1) {
      await skipWait(user.id);
      const ip = await freshIp();
      const started = Date.now();
      const response = await totpAttempt(user, wrongTotpCode(secret), ip);
      const ended = Date.now();
      expect(await statusAndCode(response), `tentativo ${attempt}`).toEqual(INVALID_CODE);
      expect(await twoFactorFailuresOf(user.id), `tentativo ${attempt} contato`).toMatchObject({ count: attempt });
      if (attempt === 9) expect(await alerts(), 'nessuna email dopo il nono tentativo').toEqual([]);
      if (attempt === 10) {
        const emails = await alerts();
        expect(emails, 'l’email dopo il decimo tentativo').toHaveLength(1);
        expect(emails[0]).toMatchObject({ to: user.email, template: ALERT_TEMPLATE });
        expect(emails[0]!.secrets, 'nessun segreto nel lavoro').toBeUndefined();
        expectAlertData(emails[0]!.data, 10, started, ended);
        expect((await twoFactorFailuresOf(user.id))!.alertedAt, 'avviso prenotato').not.toBeNull();
      }
    }
    expect(await alerts(), 'nessuna seconda email fino al trentesimo').toHaveLength(1);

    // Il trentunesimo, con il codice giusto e dopo l'attesa: il blocco non dipende né dall'attesa né dal codice.
    await skipWait(user.id);
    const before = await twoFactorFailuresOf(user.id);
    expect(before).toMatchObject({ count: 30 });
    const response = await totpAttempt(user, totpCode(secret), await freshIp());
    expect(cookiePair(response, COOKIE.session), 'nessuna sessione').toBeUndefined();
    const refused = await refusalOf(response);
    expect(refused).toMatchObject({ status: 429, code: 'TWO_FACTOR_LOCKED' });
    const seconds = retryAfterSeconds(refused);
    const remaining = (before!.windowStart.getTime() + WINDOW_SECONDS * 1000 - Date.now()) / 1000;
    expect(
      Math.abs(seconds - remaining),
      `Retry-After ${seconds}: i secondi fino alla fine della finestra`,
    ).toBeLessThan(5);
    expect(refused.message, 'il messaggio dice quanto aspettare').toContain('24 ore');
    expect(refused.message, 'e propone la passkey, che il blocco non tocca').toMatch(/passkey/i);
    expect(await twoFactorFailuresOf(user.id), 'il rifiuto non conta e non prolunga la finestra').toEqual(before);
    expect(await alerts(), 'una sola email per finestra').toHaveLength(1);

    await backdateTwoFactorFailures(user.id, { windowStartSecondsAgo: WINDOW_SECONDS + 60 });
    const { cookie } = await signInWithTotp(user, secret, { ip: await freshIp() });
    expect(await sessionOf(owner(), cookie)).toMatchObject({ kind: 'password_totp' });
    expect(await twoFactorFailuresOf(user.id), 'la verifica riuscita cancella la riga').toBeUndefined();
    expect(await alerts(), 'nessuna email nella finestra nuova').toHaveLength(1);
  });

  it('ACC-004: un tentativo prima dell’attesa, subito dopo il quinto fallimento, riceve 429 TWO_FACTOR_SLOW_DOWN con Retry-After e un messaggio con quei secondi anche con il codice giusto: non arriva all’endpoint e non cambia la riga; trascorsa l’attesa, la stessa sessione provvisoria entra', async () => {
    const user = await newUser('attesa-dopo-cinque');
    const { secret } = await activateTotp(owner(), user);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect(
        await statusAndCode(await totpAttempt(user, wrongTotpCode(secret))),
        `tentativo ${attempt}: nessuna attesa fino al quinto`,
      ).toEqual(INVALID_CODE);
    }

    const { cookie } = await startTotpSignIn(user);
    // Il quinto fallimento appena avvenuto: last_failure_at riportato ad adesso, così il tentativo cade di sicuro nel
    // secondo di attesa anche dopo il login con password che lo precede.
    await backdateTwoFactorFailures(user.id, { lastFailureSecondsAgo: 0 });
    const before = await twoFactorFailuresOf(user.id);
    expect(before).toMatchObject({ count: 5 });
    const response = await call('/two-factor/verify-totp', { cookie, body: { code: totpCode(secret) } });
    expect(cookiePair(response, COOKIE.session), 'nessuna sessione').toBeUndefined();
    const refused = await refusalOf(response);
    expect(refused).toMatchObject({ status: 429, code: 'TWO_FACTOR_SLOW_DOWN' });
    const seconds = retryAfterSeconds(refused);
    expect(seconds, 'dopo il quinto l’attesa è di 1 secondo').toBe(1);
    expect(mentionsSeconds(refused.message, seconds), `il messaggio riporta i secondi: ${refused.message}`).toBe(true);
    expect(await twoFactorFailuresOf(user.id), 'il rifiuto non cambia la riga').toEqual(before);

    await skipWait(user.id);
    const accepted = await call('/two-factor/verify-totp', { cookie, body: { code: totpCode(secret) } });
    expect(accepted.status, 'la sessione provvisoria non è stata toccata dal rifiuto').toBe(200);
    expect(cookiePair(accepted, COOKIE.session)).toBeDefined();
    expect(await twoFactorFailuresOf(user.id)).toBeUndefined();
  });

  it('ACC-004: da 11 tentativi contati l’attesa è al massimo di 60 secondi: un tentativo subito dopo riceve 429 TWO_FACTOR_SLOW_DOWN con Retry-After di 60 secondi (arrotondati per eccesso) e il messaggio li riporta; la riga non cambia', async () => {
    const user = await newUser('attesa-massima');
    const { secret } = await activateTotp(owner(), user);
    await setTwoFactorFailures(user.id, {
      count: 11,
      windowStartSecondsAgo: 600,
      lastFailureSecondsAgo: 0,
      alerted: true,
    });
    const before = await twoFactorFailuresOf(user.id);
    const refused = await refusalOf(await totpAttempt(user, totpCode(secret)));
    expect(refused).toMatchObject({ status: 429, code: 'TWO_FACTOR_SLOW_DOWN' });
    const seconds = retryAfterSeconds(refused);
    expect(seconds, 'min(2^6, 60) secondi dall’ultimo tentativo').toBeGreaterThanOrEqual(55);
    expect(seconds).toBeLessThanOrEqual(60);
    expect(mentionsSeconds(refused.message, seconds), `il messaggio riporta i secondi: ${refused.message}`).toBe(true);
    expect(await twoFactorFailuresOf(user.id)).toEqual(before);
  });

  it('ACC-004: riserva atomica: con la riga a count 29 (finestra aperta, attesa trascorsa) 20 verify-totp simultanei con un codice sbagliato e la stessa sessione provvisoria, dall’IP esente: uno solo arriva all’endpoint (401 INVALID_CODE), gli altri 19 ricevono 429 TWO_FACTOR_LOCKED con Retry-After, e la riga finisce a count 30', async () => {
    const user = await newUser('riserva-atomica');
    const { secret } = await activateTotp(owner(), user);
    const { cookie } = await startTotpSignIn(user);
    await setTwoFactorFailures(user.id, {
      count: 29,
      windowStartSecondsAgo: 3600,
      lastFailureSecondsAgo: waitSeconds(29) + 1,
      alerted: true,
    });
    // Un codice sbagliato: con quello giusto la prima richiesta arrivata cancellerebbe la riga del contatore e la
    // sessione provvisoria (03, nota (6) del piano di ACC-T04).
    const code = wrongTotpCode(secret);
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => call('/two-factor/verify-totp', { cookie, body: { code } })),
    );
    const refusals = await Promise.all(responses.map(refusalOf));
    const reached = refusals.filter((refusal) => refusal.status !== 429);
    expect(
      reached.map(({ status, code: errorCode }) => ({ status, code: errorCode })),
      'una sola richiesta arriva all’endpoint',
    ).toEqual([INVALID_CODE]);
    const locked = refusals.filter((refusal) => refusal.status === 429);
    expect(locked.map((refusal) => refusal.code)).toEqual(Array<string>(19).fill('TWO_FACTOR_LOCKED'));
    for (const refusal of locked) retryAfterSeconds(refusal);
    expect(await twoFactorFailuresOf(user.id)).toMatchObject({ count: 30 });
  });

  it('ACC-004: i codici di recupero sbagliati contano nello stesso contatore dei codici TOTP; il blocco vale anche per verify-backup-code, anche con un codice giusto, che non si consuma; a finestra finita quel codice entra e cancella la riga', async () => {
    const user = await newUser('recupero-contatore');
    const { secret, backupCodes } = await activateTotp(owner(), user);
    const wrongBackup = '00000-00000';
    expect(backupCodes).not.toContain(wrongBackup);

    expect(await statusAndCode(await backupAttempt(user, wrongBackup)), 'codice di recupero sbagliato').toEqual(
      INVALID_BACKUP_CODE,
    );
    expect(await twoFactorFailuresOf(user.id)).toMatchObject({ count: 1 });
    expect(await statusAndCode(await totpAttempt(user, wrongTotpCode(secret))), 'codice TOTP sbagliato').toEqual(
      INVALID_CODE,
    );
    expect(await twoFactorFailuresOf(user.id)).toMatchObject({ count: 2 });
    expect(await statusAndCode(await backupAttempt(user, wrongBackup)), 'di nuovo un codice di recupero').toEqual(
      INVALID_BACKUP_CODE,
    );
    expect(await twoFactorFailuresOf(user.id), 'un solo contatore per i due endpoint').toMatchObject({ count: 3 });

    await setTwoFactorFailures(user.id, {
      count: 30,
      windowStartSecondsAgo: 3600,
      lastFailureSecondsAgo: 120,
      alerted: true,
    });
    const refused = await refusalOf(await backupAttempt(user, backupCodes[0]!));
    expect(refused).toMatchObject({ status: 429, code: 'TWO_FACTOR_LOCKED' });
    retryAfterSeconds(refused);

    await backdateTwoFactorFailures(user.id, { windowStartSecondsAgo: WINDOW_SECONDS + 60 });
    const accepted = await backupAttempt(user, backupCodes[0]!);
    expect(accepted.status, 'il codice di recupero rifiutato con 429 non è stato consumato').toBe(200);
    expect(await sessionOf(owner(), cookiePair(accepted, COOKIE.session)!)).toMatchObject({ kind: 'password_totp' });
    expect(await twoFactorFailuresOf(user.id), 'la verifica riuscita cancella la riga').toBeUndefined();
  });

  it('ACC-004: il login con la password giusta non cambia la riga del contatore, né per un utente con il TOTP (risposta twoFactorRedirect) né per uno senza; nemmeno una password sbagliata la tocca', async () => {
    const user = await newUser('password-non-azzera');
    await activateTotp(owner(), user);
    await setTwoFactorFailures(user.id, { count: 7, windowStartSecondsAgo: 3600, lastFailureSecondsAgo: 120 });
    const before = await twoFactorFailuresOf(user.id);
    const { response } = await startTotpSignIn(user);
    expect(await bodyOf(response)).toMatchObject({ twoFactorRedirect: true });
    expect(await twoFactorFailuresOf(user.id), 'login con password di un utente con il TOTP').toEqual(before);

    const wrongPassword = await call('/sign-in/email', {
      body: { email: user.email, password: 'password-sbagliata-di-prova', rememberMe: true },
    });
    expect(await statusAndCode(wrongPassword)).toEqual({ status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' });
    expect(await twoFactorFailuresOf(user.id), 'password sbagliata').toEqual(before);

    const plain = await newUser('password-non-azzera-senza-totp');
    await setTwoFactorFailures(plain.id, { count: 7, windowStartSecondsAgo: 3600, lastFailureSecondsAgo: 120 });
    const plainBefore = await twoFactorFailuresOf(plain.id);
    await signIn(plain);
    expect(await twoFactorFailuresOf(plain.id), 'login con password di un utente senza TOTP').toEqual(plainBefore);
  });

  it('ACC-004: dopo 7 codici sbagliati, trascorsa l’attesa (last_failure_at retrodatato), il codice giusto entra con una sessione password_totp e cancella la riga', async () => {
    const user = await newUser('sette-poi-giusto');
    const { secret } = await activateTotp(owner(), user);
    for (let attempt = 1; attempt <= 7; attempt += 1) {
      await skipWait(user.id);
      expect(await statusAndCode(await totpAttempt(user, wrongTotpCode(secret))), `tentativo ${attempt}`).toEqual(
        INVALID_CODE,
      );
    }
    expect(await twoFactorFailuresOf(user.id)).toMatchObject({ count: 7 });

    await skipWait(user.id);
    const { cookie } = await signInWithTotp(user, secret);
    expect(await sessionOf(owner(), cookie)).toMatchObject({ kind: 'password_totp' });
    expect(await twoFactorFailuresOf(user.id), 'la verifica riuscita cancella la riga').toBeUndefined();
  });

  it('ACC-004: anche un esito diverso dal codice sbagliato resta contato: il sesto tentativo nella stessa sessione provvisoria, con il codice giusto, riceve 400 TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE e porta count a 6; con la sessione provvisoria consumata il tentativo non si conta, e un nuovo login entra', async () => {
    const user = await newUser('sesto-nella-sessione');
    const { secret } = await activateTotp(owner(), user);
    const { cookie } = await startTotpSignIn(user);
    const verify = (code: string) => call('/two-factor/verify-totp', { cookie, body: { code } });
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect(await statusAndCode(await verify(wrongTotpCode(secret))), `tentativo ${attempt}`).toEqual(INVALID_CODE);
    }
    expect(await twoFactorFailuresOf(user.id)).toMatchObject({ count: 5 });

    await skipWait(user.id);
    expect(await statusAndCode(await verify(totpCode(secret))), 'sesto tentativo nella sessione provvisoria').toEqual({
      status: 400,
      code: 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE',
    });
    expect(await twoFactorFailuresOf(user.id), 'il tentativo arrivato all’endpoint resta contato').toMatchObject({
      count: 6,
    });

    await skipWait(user.id);
    expect(await statusAndCode(await verify(totpCode(secret))), 'sessione provvisoria consumata').toEqual(
      INVALID_COOKIE,
    );
    expect(await twoFactorFailuresOf(user.id), 'senza una sessione provvisoria valida non si conta').toMatchObject({
      count: 6,
    });

    await signInWithTotp(user, secret);
    expect(await twoFactorFailuresOf(user.id)).toBeUndefined();
  });

  it('ACC-004: senza un cookie two_factor valido gli hook del contatore non fanno nulla: con il cookie non firmato o con la riga 2fa-<id> scaduta verify-totp risponde 401 INVALID_TWO_FACTOR_COOKIE e la riga del contatore non nasce', async () => {
    const user = await newUser('cookie-non-valido');
    const { secret } = await activateTotp(owner(), user);
    const { cookie } = await startTotpSignIn(user);
    const provisional = (await verificationRowsOf(user.id)).filter((row) => row.identifier.startsWith('2fa-'));
    expect(provisional, 'la riga 2fa-<id> della sessione provvisoria').toHaveLength(1);
    const identifier = provisional[0]!.identifier;

    const unsigned = await call('/two-factor/verify-totp', {
      cookie: `${COOKIE.twoFactor}=${identifier}`,
      body: { code: totpCode(secret) },
    });
    expect(await statusAndCode(unsigned), 'cookie non firmato').toEqual(INVALID_COOKIE);
    expect(await twoFactorFailuresOf(user.id)).toBeUndefined();

    const expired = await owner().query(
      `UPDATE public."verification" SET "expiresAt" = now() - interval '1 second' WHERE "identifier" = $1`,
      [identifier],
    );
    expect(expired.rowCount).toBe(1);
    const late = await call('/two-factor/verify-totp', { cookie, body: { code: totpCode(secret) } });
    expect(await statusAndCode(late), 'sessione provvisoria scaduta').toEqual(INVALID_COOKIE);
    expect(await twoFactorFailuresOf(user.id)).toBeUndefined();
  });

  it('ACC-004: una richiesta rifiutata prima dell’endpoint non conta: verify-totp con trustDevice e verify-backup-code con disableSession rispondono 400 e la riga del contatore non nasce', async () => {
    const user = await newUser('rifiuto-prima-della-riserva');
    const { secret, backupCodes } = await activateTotp(owner(), user);
    const { cookie } = await startTotpSignIn(user);
    const withTrustDevice = await call('/two-factor/verify-totp', {
      cookie,
      body: { code: wrongTotpCode(secret), trustDevice: false },
    });
    expect(await statusAndCode(withTrustDevice)).toEqual({ status: 400, code: 'TRUST_DEVICE_NOT_ALLOWED' });
    const withDisableSession = await call('/two-factor/verify-backup-code', {
      cookie,
      body: { code: backupCodes[0], disableSession: false },
    });
    expect(await statusAndCode(withDisableSession)).toEqual({ status: 400, code: 'DISABLE_SESSION_NOT_ALLOWED' });
    expect(await twoFactorFailuresOf(user.id)).toBeUndefined();
  });

  it('ACC-004: il contatore vale su entrambi gli host: i codici sbagliati del login su admin e su app contano nella stessa riga, e il blocco vale anche su admin', async () => {
    const user = await newUser('contatore-due-host');
    const { secret } = await activateTotp(owner(), user);
    const adminAttempt = async (code: string) => {
      const { cookie } = await startTotpSignIn(user, { host: ADMIN_HOST });
      return call('/two-factor/verify-totp', { host: ADMIN_HOST, cookie, body: { code } });
    };
    expect(await statusAndCode(await adminAttempt(wrongTotpCode(secret))), 'su admin').toEqual(INVALID_CODE);
    expect(await twoFactorFailuresOf(user.id)).toMatchObject({ count: 1 });
    expect(await statusAndCode(await totpAttempt(user, wrongTotpCode(secret))), 'su app').toEqual(INVALID_CODE);
    expect(await twoFactorFailuresOf(user.id), 'una sola riga per l’utente').toMatchObject({ count: 2 });

    await setTwoFactorFailures(user.id, {
      count: 30,
      windowStartSecondsAgo: 3600,
      lastFailureSecondsAgo: 120,
      alerted: true,
    });
    const refused = await refusalOf(await adminAttempt(totpCode(secret)));
    expect(refused, 'bloccato anche su admin').toMatchObject({ status: 429, code: 'TWO_FACTOR_LOCKED' });
    retryAfterSeconds(refused);
  });

  it('ACC-004 ACC-008: verify-totp con una sessione autenticata (attivazione del TOTP) non conta: un codice sbagliato non scrive la riga del contatore, e nemmeno l’attivazione riuscita', async () => {
    const user = await newUser('attivazione-non-conta');
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { fromInvite: true, authenticatedSecondsAgo: 0 });
    const { secret } = await enableTotp(user, cookie);

    const wrong = await call('/two-factor/verify-totp', { cookie, body: { code: wrongTotpCode(secret) } });
    expect(await statusAndCode(wrong)).toEqual(INVALID_CODE);
    expect(await twoFactorFailuresOf(user.id), 'codice sbagliato nell’attivazione').toBeUndefined();

    const right = await call('/two-factor/verify-totp', { cookie, body: { code: totpCode(secret) } });
    expect(right.status).toBe(200);
    expect(await twoFactorFailuresOf(user.id), 'attivazione riuscita').toBeUndefined();
  });

  it('ACC-004: quando la finestra di 24 ore è finita il tentativo successivo la fa ripartire: count 1, window_start adesso e alerted_at nullo, così l’avviso può ripartire nella finestra nuova; nessuna email', async () => {
    const user = await newUser('finestra-nuova');
    const { secret } = await activateTotp(owner(), user);
    await setTwoFactorFailures(user.id, {
      count: 9,
      windowStartSecondsAgo: WINDOW_SECONDS + 60,
      lastFailureSecondsAgo: waitSeconds(9) + 1,
      alerted: true,
    });
    const started = Date.now();
    expect(await statusAndCode(await totpAttempt(user, wrongTotpCode(secret)))).toEqual(INVALID_CODE);
    const row = await twoFactorFailuresOf(user.id);
    expect(row).toMatchObject({ count: 1, alertedAt: null });
    expect(row!.windowStart.getTime(), 'window_start della finestra nuova').toBeGreaterThanOrEqual(started - 1000);
    expect(row!.lastFailureAt.getTime()).toBeGreaterThanOrEqual(started - 1000);
    expect(await queuedEmails(user.email, ALERT_TEMPLATE)).toEqual([]);
  });

  // Note (9) e (13) del piano di ACC-T04: l'hook dopo che cancella la riga del contatore viene prima di quello di
  // ACC-005, così un errore dell'istruzione del browser nuovo (500 a sessione già creata) non salta la pulizia. Il
  // guasto colpisce solo le query con il device_hash del cookie __Host-known mandato dal test (ben formato, non in
  // known_logins: ACC-005 riusa l'identificativo), mai una condizione sull'id dell'utente.
  it('ACC-004 ACC-005: un errore dell’istruzione del browser nuovo durante un login con verify-totp dopo un tentativo fallito risponde 500, e la riga del contatore è già cancellata', async () => {
    const user = await newUser('contatore-prima-di-acc005');
    const { secret } = await activateTotp(owner(), user);
    expect(await statusAndCode(await totpAttempt(user, wrongTotpCode(secret))), 'tentativo fallito').toEqual(
      INVALID_CODE,
    );
    expect(await twoFactorFailuresOf(user.id)).toMatchObject({ count: 1 });

    const deviceId = newDeviceId();
    const { cookie } = await startTotpSignIn(user, { knownDevice: false, cookie: `${COOKIE.known}=${deviceId}` });
    const { response } = await withConsole(() =>
      withQueryFailure(
        (params) => params.includes(deviceHashOf(deviceId)),
        () => call('/two-factor/verify-totp', { cookie, body: { code: totpCode(secret) } }),
      ),
    );
    expect(response.status).toBe(500);
    expect(await twoFactorFailuresOf(user.id), 'la riga del contatore cancellata prima dell’errore').toBeUndefined();
    expect(await knownLoginsOf(user.id), 'il browser nuovo non è registrato').not.toContain(deviceHashOf(deviceId));
  });
});

describe('email «tentativi falliti sul secondo fattore» che non si accoda', () => {
  it.each([
    {
      failure: 'enqueueEmail rifiutato',
      arm: (user: TestUser) => {
        vi.mocked(enqueueEmail).mockRejectedValueOnce(new Error(`${CAUSE} (destinatario ${user.email})`));
      },
    },
    {
      failure: 'avvio di pg-boss rifiutato',
      arm: (user: TestUser) => {
        vi.mocked(getAppBoss).mockRejectedValueOnce(
          new Error(`${CAUSE}: pg-boss non parte (destinatario ${user.email})`),
        );
      },
    },
    {
      // La lettura dell'indirizzo (internalAdapter.findUserById) sta nello stesso `try` dell'accodamento (nota (6)): la
      // prima chiamata della richiesta è quella dell'hook prima, che viene prima dell'endpoint.
      failure: 'lettura dell’indirizzo rifiutata',
      arm: async (user: TestUser) => {
        const { internalAdapter } = await getAuth().$context;
        vi.spyOn(internalAdapter, 'findUserById').mockRejectedValueOnce(
          new Error(`${CAUSE}: lettura dell’utente non riuscita (indirizzo ${user.email})`),
        );
      },
    },
  ])(
    'ACC-004 00§4.2: se l’email non si accoda al decimo tentativo ($failure), il tentativo prosegue (401 INVALID_CODE), alerted_at resta nullo e il log ha la causa senza l’indirizzo; l’undicesimo, dopo l’attesa, accoda l’email con 11 tentativi e il dodicesimo non ne accoda una seconda',
    async ({ arm }) => {
      const user = await newUser('avviso-riprova');
      const { secret } = await activateTotp(owner(), user);
      await setTwoFactorFailures(user.id, {
        count: 9,
        windowStartSecondsAgo: 600,
        lastFailureSecondsAgo: waitSeconds(9) + 1,
      });

      const { cookie } = await startTotpSignIn(user);
      await arm(user);
      const { response, logged } = await withConsole(() =>
        call('/two-factor/verify-totp', { cookie, body: { code: wrongTotpCode(secret) } }),
      );
      expect(await statusAndCode(response), 'il decimo tentativo prosegue').toEqual(INVALID_CODE);
      expect(await twoFactorFailuresOf(user.id), 'avviso da rifare').toMatchObject({ count: 10, alertedAt: null });
      expect(await queuedEmails(user.email, ALERT_TEMPLATE), 'nessuna email accodata').toEqual([]);
      const causes = logged.errors.filter((line) => line.includes(CAUSE));
      expect(causes, 'una sola riga di console.error con la causa').toHaveLength(1);
      expect(causes[0], 'l’indirizzo sostituito').toContain('<indirizzo>');
      expect(logged.all.join('\n').toLowerCase(), 'nessuna riga con l’indirizzo').not.toContain(
        user.email.toLowerCase(),
      );

      await skipWait(user.id);
      const started = Date.now();
      expect(await statusAndCode(await totpAttempt(user, wrongTotpCode(secret))), 'undicesimo tentativo').toEqual(
        INVALID_CODE,
      );
      const ended = Date.now();
      const row = await twoFactorFailuresOf(user.id);
      expect(row).toMatchObject({ count: 11 });
      expect(row!.alertedAt, 'avviso prenotato').not.toBeNull();
      const emails = await queuedEmails(user.email, ALERT_TEMPLATE);
      expect(emails, 'l’email accodata all’undicesimo tentativo').toHaveLength(1);
      expectAlertData(emails[0]!.data, 11, started, ended);

      await skipWait(user.id);
      expect(await statusAndCode(await totpAttempt(user, wrongTotpCode(secret))), 'dodicesimo tentativo').toEqual(
        INVALID_CODE,
      );
      expect(await twoFactorFailuresOf(user.id)).toMatchObject({ count: 12 });
      expect(await queuedEmails(user.email, ALERT_TEMPLATE), 'una sola email per finestra').toHaveLength(1);
    },
  );
});

// La cancellazione della riga del contatore dopo una verifica riuscita (03 r. 115; nota (6) del piano di ACC-T04): se
// non riesce, solo il log, e il login resta riuscito; la riga scade con la finestra o con la pulizia notturna.
// withQueryFailure guarda solo i parametri, e l'id dell'utente è anche fra quelli delle letture di Better Auth: qui
// l'istruzione si riconosce dal testo SQL (two_factor_failures e DELETE) con l'id dell'utente fra i parametri. È
// un'istruzione della funzione `query` di src/server/db/auth-counters.ts, cioè una pool.query del pool dell'app.
describe('cancellazione della riga del contatore che non riesce', () => {
  it('ACC-004 00§4.2: se dopo un codice giusto la cancellazione della riga del contatore fallisce, il login riesce lo stesso (200 con la sessione), la riga resta con il tentativo contato e il log ha la causa senza l’indirizzo', async () => {
    const user = await newUser('cancellazione-non-riuscita');
    const { secret } = await activateTotp(owner(), user);
    expect(await statusAndCode(await totpAttempt(user, wrongTotpCode(secret))), 'primo tentativo').toEqual(
      INVALID_CODE,
    );
    expect(await twoFactorFailuresOf(user.id)).toMatchObject({ count: 1 });

    const { cookie } = await startTotpSignIn(user);
    const pool = getPool();
    const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
    let rejected = 0;
    const spy = vi.spyOn(pool, 'query').mockImplementation(((...args: unknown[]) => {
      const [first, second] = args;
      const config = typeof first === 'object' && first !== null ? (first as { text?: unknown; values?: unknown }) : {};
      const text = typeof first === 'string' ? first : typeof config.text === 'string' ? config.text : '';
      const params = Array.isArray(second) ? second : Array.isArray(config.values) ? config.values : [];
      if (/two_factor_failures/i.test(text) && /\bdelete\b/i.test(text) && params.includes(user.id)) {
        rejected += 1;
        return Promise.reject(pgFailure());
      }
      return query(...args);
    }) as never);
    let result: Awaited<ReturnType<typeof withConsole>>;
    try {
      result = await withConsole(() => call('/two-factor/verify-totp', { cookie, body: { code: totpCode(secret) } }));
    } finally {
      if (Object.is(pool.query, spy)) spy.mockRestore();
    }
    const { response, logged } = result;
    expect(rejected, 'la cancellazione è stata tentata e rifiutata').toBe(1);
    expect(response.status, 'il login riesce').toBe(200);
    expect(cookiePair(response, COOKIE.session), 'il cookie della sessione').toBeDefined();
    expect(await twoFactorFailuresOf(user.id), 'la riga resta, con il tentativo riuscito contato').toMatchObject({
      count: 2,
    });
    expect(
      logged.errors.some((line) => line.includes(FAILURE_CODE)),
      `una riga di console.error con la causa (codice ${FAILURE_CODE})`,
    ).toBe(true);
    expect(logged.all.join('\n').toLowerCase(), 'nessuna riga con l’indirizzo').not.toContain(user.email.toLowerCase());
  });
});

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { dynamic, POST, runtime } from '@/app/x-app/api/account/recovery-phone/route';
import { getAuth } from '@/server/auth/auth';
import { closeDb } from '@/server/db/client';
import { getAppBoss, stopAppBoss } from '@/server/jobs/app-boss';
import {
  type AccountCall,
  accountRequest,
  ADMIN_HOST,
  APP_HOST,
  createTestUser,
  deleteTestUsers,
  FOREIGN_HOST,
  type TestUser,
} from '../../fixtures/auth';
import {
  activateTotp,
  bodyOf,
  call,
  changeSession,
  COOKIE,
  deleteQueuedEmails,
  expireRecoveryPhoneReservation,
  expireResetLock,
  expiresCookie,
  insertPasskey,
  makePlatformAdmin,
  platformActions,
  platformAudit,
  queuedEmails,
  RECOVERY_PHONE_RESERVATION_PREFIX,
  recoveryPhoneOf,
  recoveryPhoneReservationsOf,
  RESET_LOCK_PREFIX,
  sessionOf,
  setCookieLines,
  setRecoveryPhone,
  signIn,
  startTotpSignIn,
  statusAndCode,
  writeResetLock,
} from '../../fixtures/auth-flows';
import { type Logged, withConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { withQueryFailure } from '../../fixtures/db-failure';
import { totpCode } from '../../fixtures/totp';

// Numero di telefono di recupero (03 ACC-006 r. 34-35, §Better Auth r. 105, §Endpoint dell'account r. 121-122; ACC-014
// r. 183; OPS-020; ACC-T04b, note (2), (4), (5), (7), (8) e (12) del piano). POST /api/account/recovery-phone
// { phone } è un route handler del progetto: qui si chiama direttamente con la Request che riceverebbe dietro il proxy
// (accountRequest degli aiuti, con Host, Origin e cookie), come la route del webhook in email-webhook.test.ts.
// - Passi comuni: host diverso da app → 404 NOT_FOUND; senza cookie 401 UNAUTHORIZED; sessione nata su admin o scaduta
//   per ACC-007 → il 401 dell'hook di sessionPolicy (FOREIGN_HOST_SESSION, SESSION_EXPIRED) con i cookie fatti
//   scadere; corpo che non è JSON → 400 INVALID_BODY. Gli errori hanno il corpo { code, message }.
// - Poi, nell'ordine: riga account-reset-lock: valida → 409 ACCOUNT_RESET_IN_PROGRESS; la lettura del blocco fallisce
//   chiusa: con findVerificationValue che rifiuta i soli identificatori account-reset-lock: (vi.spyOn sull'adattatore
//   interno, ripristinato dopo ogni test) la risposta è 500, mai 409 né 200, senza scritture; sessione che non è
//   passkey o password_totp con l'accesso di meno di 5 minuti (per gli amministratori della piattaforma solo passkey) →
//   403 RECENT_STRONG_AUTH_REQUIRED, prima del formato; numero che, tolti gli spazi, non è E.164
//   (^\+[1-9][0-9]{7,14}$), oppure né stringa né null → 400 INVALID_PHONE, e così un corpo JSON che non è un oggetto
//   (null, un array, una stringa, un numero), che non ha il campo phone: non INVALID_BODY, e da una sessione password
//   il 403; numero uguale a quello salvato → 200 senza scritture né riserva, anche entro il minuto da un cambio (il
//   confronto con il valore vecchio viene prima della riserva); al più un cambio al minuto per utente (riga
//   recovery-phone-changed:<id> di verification) → 429 RECOVERY_PHONE_TOO_SOON con Retry-After uguale ai secondi che
//   mancano alla scadenza della riserva, senza scritture.
// - Un cambio riuscito scrive la colonna "recoveryPhone", la riga recovery_phone_changed (autore e oggetto l'utente) e
//   accoda l'email recovery-phone-changed { at, before, after, securityUrl }, sempre con i soli numeri mascherati (`+`,
//   sette `•` e le ultime 4 cifre; null se il numero manca), e risponde 200 { recoveryPhone: <mascherato> | null }.
// - Guasti, simulati una volta sola: la scrittura del numero che non riesce dà 500 e cancella la riserva (un nuovo
//   tentativo subito dopo riesce); la riga di registro che non si scrive dà 500 a numero già cambiato, senza email; se
//   l'email non si accoda la risposta è 200, con la riga di registro e una sola riga di log con la causa, e la riserva
//   resta, perché il numero è cambiato (un secondo cambio subito dopo riceve 429). Nei log dei guasti, e in quello
//   della lettura del blocco non riuscita, mai l'indirizzo né i numeri, interi o mascherati: solo la causa.
// - Il numero salvato non esce dalle risposte di Better Auth (returned: false), né come chiave né come cifre.
// I numeri attesi, salvati e mascherati, sono scritti qui per intero, come oracolo indipendente dal codice; il tempo si
// sposta retrodatando o accorciando la riserva con il proprietario (00 §5). Le email si leggono dalla coda (lavori
// email.send).

vi.mock('@/server/jobs/app-boss', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/jobs/app-boss')>();
  return { ...actual, getAppBoss: vi.fn(actual.getAppBoss) };
});

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];

interface Phone {
  /** Come lo scrive l'utente nel campo. */
  input: string;
  /** Come si salva: senza spazi. */
  stored: string;
  /** Come si mostra e si registra: `+`, sette `•` e le ultime 4 cifre. */
  masked: string;
  /** Le cifre del numero oltre il prefisso del paese: non devono comparire in nessun dato. */
  digits: string;
}

/** Il numero della specifica, scritto con gli spazi. */
const FIRST: Phone = {
  input: '+39 333 123 4567',
  stored: '+393331234567',
  masked: '+•••••••4567',
  digits: '3331234567',
};
/** Un secondo numero, di un altro paese. */
const SECOND: Phone = { input: '+447700900123', stored: '+447700900123', masked: '+•••••••0123', digits: '7700900123' };

const TEMPLATE = 'recovery-phone-changed';
const ACTION = 'recovery_phone_changed';
const SECURITY_URL = 'http://app.localhost:3000/sicurezza';
const STALE_SECONDS = 5 * 60 + 1;
const EXPIRED_SECONDS = 12 * 60 * 60 + 60;
const MINUTE_MS = 60_000;
/** I secondi che restano alla riserva accorciata dal proprietario: meno del minuto intero. */
const SHORT_RESERVATION_SECONDS = 20;
const CAUSE = 'coda dei lavori non raggiungibile';
const LOCK_READ_FAILURE = 'lettura del blocco non riuscita';

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

afterEach(() => {
  // Anche dopo un test interrotto: nessun guasto armato resta al test successivo. vi.fn(impl) torna all'implementazione
  // vera; restoreAllMocks ripristina gli spy di vi.spyOn (send dell'istanza pg-boss dell'app, adattatore interno,
  // console, pool).
  vi.mocked(getAppBoss).mockReset();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  // Le righe della riserva e del blocco hanno come value l'id dell'utente: le cancella deleteTestUsers.
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

/** POST /api/account/recovery-phone { phone }, con il cookie dato (senza, una richiesta anonima). */
const changePhone = (cookie: string | undefined, phone: unknown, extra: AccountCall = {}): Promise<Response> =>
  POST(accountRequest('/recovery-phone', { cookie, body: { phone }, ...extra }));

/** Una sessione passkey con l'accesso completato adesso, di un utente con una passkey (scritta dal proprietario). */
async function strongSession(user: TestUser): Promise<string> {
  const passkey = await insertPasskey(owner(), user.id);
  const { cookie } = await signIn(user);
  await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 0, passkeyId: passkey.id });
  return cookie;
}

/** Accorcia la riserva del cambio del numero: scade fra i secondi dati (il tempo passa sulla riga, 00 §5). */
async function shortenRecoveryPhoneReservation(userId: string, seconds: number): Promise<void> {
  const result = await owner().query(
    `UPDATE public."verification" SET "expiresAt" = now() + make_interval(secs => $2::double precision)
      WHERE "identifier" = $1`,
    [`${RECOVERY_PHONE_RESERVATION_PREFIX}${userId}`, seconds],
  );
  expect(result.rowCount, 'riserva del cambio del numero da accorciare').toBe(1);
}

/**
 * La lettura del blocco non riesce: findVerificationValue dell'adattatore interno rifiuta i soli identificatori
 * account-reset-lock: e passa tutti gli altri alla funzione vera, come in account-reset-lock.test.ts. Va armata dopo il
 * login, perché anche la nascita di una sessione legge il blocco. Lo spy si ripristina in afterEach.
 */
async function failLockReads() {
  const { internalAdapter } = await getAuth().$context;
  const original = internalAdapter.findVerificationValue;
  return vi.spyOn(internalAdapter, 'findVerificationValue').mockImplementation(async (identifier: string) => {
    if (identifier.startsWith(RESET_LOCK_PREFIX)) throw new Error(LOCK_READ_FAILURE);
    return original(identifier);
  });
}

/** Lo stato, il codice e il messaggio di una risposta d'errore (il corpo si consuma). */
async function errorOf(response: Response): Promise<{ status: number; code: unknown; message: unknown }> {
  const body = await bodyOf(response);
  return { status: response.status, code: body?.code, message: body?.message };
}

/** Il corpo d'errore atteso: il codice e un messaggio non vuoto. */
const failure = (status: number, code: string) => ({ status, code, message: expect.stringMatching(/\S/) });

/** Le righe recovery_phone_changed dell'utente. */
const changeRows = (userId: string) => platformAudit(owner(), userId, [ACTION]);

/** La riga recovery_phone_changed attesa, con i soli numeri mascherati. */
const changeRow = (userId: string, before: string | null, after: string | null) => ({
  action: ACTION,
  actor_type: 'user',
  actor_user_id: userId,
  object_type: 'user',
  object_id: userId,
  before: { recoveryPhone: before },
  after: { recoveryPhone: after },
  shop_id: null,
});

/** I dati attesi dell'email recovery-phone-changed. */
const emailData = (before: string | null, after: string | null) => ({
  at: expect.any(String),
  before,
  after,
  securityUrl: SECURITY_URL,
});

/** Nessun cambio: il numero salvato è quello dato, e non ci sono righe recovery_phone_changed, email né riserva. */
async function expectNothingWritten(user: TestUser, stored: string | null): Promise<void> {
  expect(await recoveryPhoneOf(user.id), 'il numero salvato').toBe(stored);
  expect(await changeRows(user.id), 'nessuna riga recovery_phone_changed').toEqual([]);
  expect(await queuedEmails(user.email, TEMPLATE), 'nessuna email').toEqual([]);
  expect(await recoveryPhoneReservationsOf(user.id), 'nessuna riserva').toEqual([]);
}

/** Il testo non contiene le cifre dei numeri dati: il numero intero non esce mai (ACC-006, 00 §4.2). */
function expectNoFullNumber(text: string, label: string, ...phones: Phone[]): void {
  for (const phone of phones) expect(text, `${label}: nessun numero intero`).not.toContain(phone.digits);
}

/** Nessuna riga della console riporta l'indirizzo (in qualunque maiuscolo) né i numeri, interi o mascherati. */
function expectLogWithoutData(logged: Logged, email: string, ...phones: Phone[]): void {
  const text = logged.all.join('\n');
  expect(text.toLowerCase(), 'nessuna riga della console con l’indirizzo').not.toContain(email.toLowerCase());
  for (const phone of phones) {
    expect(text, 'nessuna riga della console con il numero intero').not.toContain(phone.digits);
    expect(text, 'nessuna riga della console con il numero mascherato').not.toContain(phone.masked);
  }
}

/** Il campo recoveryPhone e le cifre del numero non compaiono nel testo, che riguarda l'utente (non è vuoto). */
function expectPhoneHidden(text: string, user: TestUser, label: string): void {
  expect(text, `${label}: la risposta riguarda l’utente`).toContain(user.id);
  expect(text, `${label}: nessun campo recoveryPhone`).not.toContain('recoveryPhone');
  expectNoFullNumber(text, label, FIRST);
}

describe('passi comuni della route', () => {
  it('ACC-006: la route gira su Node ed è sempre dinamica (runtime nodejs, dynamic force-dynamic)', () => {
    expect(runtime).toBe('nodejs');
    expect(dynamic).toBe('force-dynamic');
  });

  it('ACC-006: su un host diverso da app (admin, un negozio) risponde 404 NOT_FOUND anche con una sessione passkey recente, e non cambia nulla', async () => {
    const user = await newUser('numero-altro-host');
    const cookie = await strongSession(user);
    for (const host of [ADMIN_HOST, FOREIGN_HOST]) {
      expect(await statusAndCode(await changePhone(cookie, FIRST.input, { host })), host).toEqual({
        status: 404,
        code: 'NOT_FOUND',
      });
    }
    await expectNothingWritten(user, null);
  });

  it('ACC-006: senza il cookie di sessione risponde 401 UNAUTHORIZED con il corpo { code, message }', async () => {
    expect(await errorOf(await changePhone(undefined, FIRST.input))).toEqual(failure(401, 'UNAUTHORIZED'));
  });

  it('ACC-006: il cookie di una sessione nata su admin, anche passkey e recente, risponde 401 FOREIGN_HOST_SESSION con i cookie fatti scadere; la sessione non è cancellata e il numero non cambia', async () => {
    const user = await newUser('numero-sessione-admin');
    const { cookie } = await signIn(user, { host: ADMIN_HOST });
    await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 0 });

    const response = await changePhone(cookie, FIRST.input);
    expect(await statusAndCode(response)).toEqual({ status: 401, code: 'FOREIGN_HOST_SESSION' });
    for (const name of [COOKIE.session, COOKIE.sessionData]) {
      const lines = setCookieLines(response, name);
      expect(lines.length, `Set-Cookie di ${name}`).toBeGreaterThan(0);
      expect(lines.every(expiresCookie), `${name} a Max-Age=0`).toBe(true);
    }
    expect(await sessionOf(owner(), cookie), 'la sessione di admin esiste ancora').toBeDefined();
    await expectNothingWritten(user, null);
  });

  it('ACC-006 ACC-007: con una sessione scaduta (senza «ricordami», accesso di 12 ore e 1 minuto fa) risponde 401 SESSION_EXPIRED con i cookie fatti scadere: l’hook revoca la sessione, con la sua riga session_revoked, e il numero non cambia', async () => {
    const user = await newUser('numero-sessione-scaduta');
    const { cookie } = await signIn(user, { rememberMe: false });
    await changeSession(owner(), cookie, {
      kind: 'passkey',
      rememberMe: false,
      authenticatedSecondsAgo: EXPIRED_SECONDS,
    });
    const session = await sessionOf(owner(), cookie);

    const response = await changePhone(cookie, FIRST.input);
    expect(await statusAndCode(response)).toEqual({ status: 401, code: 'SESSION_EXPIRED' });
    for (const name of [COOKIE.session, COOKIE.sessionData]) {
      const lines = setCookieLines(response, name);
      expect(lines.length, `Set-Cookie di ${name}`).toBeGreaterThan(0);
      expect(lines.every(expiresCookie), `${name} a Max-Age=0`).toBe(true);
    }
    expect(await sessionOf(owner(), cookie), 'la sessione scaduta è revocata').toBeUndefined();
    expect(
      (await platformAudit(owner(), user.id, ['session_revoked'])).map((row) => row.object_id),
      'la riga session_revoked della sessione scaduta',
    ).toEqual([session!.id]);
    await expectNothingWritten(user, null);
  });

  it('ACC-006: un corpo che non è JSON risponde 400 INVALID_BODY e non cambia nulla', async () => {
    const user = await newUser('numero-corpo-non-json');
    const cookie = await strongSession(user);
    const response: Response = await POST(accountRequest('/recovery-phone', { cookie, rawBody: '{non è json' }));
    expect(await errorOf(response)).toEqual(failure(400, 'INVALID_BODY'));
    await expectNothingWritten(user, null);
  });
});

describe('chi può cambiare il numero', () => {
  it('ACC-006: da una sessione password risponde 403 RECENT_STRONG_AUTH_REQUIRED, anche con un numero non valido (la sessione si controlla prima del formato) e con uno valido; nulla cambia', async () => {
    const user = await newUser('numero-sessione-password');
    const { cookie } = await signIn(user);
    expect(await errorOf(await changePhone(cookie, '3331234567')), 'numero non valido').toEqual(
      failure(403, 'RECENT_STRONG_AUTH_REQUIRED'),
    );
    expect(await errorOf(await changePhone(cookie, FIRST.input)), 'numero valido').toEqual(
      failure(403, 'RECENT_STRONG_AUTH_REQUIRED'),
    );
    await expectNothingWritten(user, null);
  });

  it.each(['password_totp', 'passkey'])(
    'ACC-006: da una sessione %s con l’accesso di più di 5 minuti fa risponde 403 RECENT_STRONG_AUTH_REQUIRED e nulla cambia; con l’accesso di adesso il cambio riesce',
    async (kind) => {
      const user = await newUser(`numero-${kind.replace('_', '-')}-vecchia`);
      const { cookie } = await signIn(user);
      await changeSession(owner(), cookie, { kind, authenticatedSecondsAgo: STALE_SECONDS });
      expect(await statusAndCode(await changePhone(cookie, FIRST.input))).toEqual({
        status: 403,
        code: 'RECENT_STRONG_AUTH_REQUIRED',
      });
      await expectNothingWritten(user, null);

      await changeSession(owner(), cookie, { authenticatedSecondsAgo: 0 });
      const response = await changePhone(cookie, FIRST.input);
      expect(response.status, 'con l’accesso di adesso').toBe(200);
      expect(await recoveryPhoneOf(user.id)).toBe(FIRST.stored);
    },
  );

  it('ACC-006: per un amministratore della piattaforma una sessione password_totp di adesso non basta (403 RECENT_STRONG_AUTH_REQUIRED, nulla cambia); una sessione passkey di adesso sì (200)', async () => {
    const user = await newUser('numero-amministratore');
    await insertPasskey(owner(), user.id);
    const { cookie } = await signIn(user);
    // activateTotp di un amministratore non riesce (ACC-008): la sessione password_totp si scrive con il proprietario.
    await changeSession(owner(), cookie, { kind: 'password_totp', authenticatedSecondsAgo: 0 });
    await makePlatformAdmin(owner(), user.id);
    expect(await statusAndCode(await changePhone(cookie, FIRST.input)), 'password_totp').toEqual({
      status: 403,
      code: 'RECENT_STRONG_AUTH_REQUIRED',
    });
    await expectNothingWritten(user, null);

    await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 0 });
    const response = await changePhone(cookie, FIRST.input);
    expect(response.status, 'passkey').toBe(200);
    expect(await bodyOf(response)).toEqual({ recoveryPhone: FIRST.masked });
    expect(await recoveryPhoneOf(user.id)).toBe(FIRST.stored);
  });

  it('ACC-006 ACC-014: con la riga account-reset-lock: valida dell’utente risponde 409 ACCOUNT_RESET_IN_PROGRESS, prima della regola della sessione (anche a una sessione password), e nulla cambia; con la riga scaduta il cambio riesce', async () => {
    const user = await newUser('numero-blocco');
    const cookie = await strongSession(user);
    const weak = await signIn(user);
    await writeResetLock(user.id);
    expect(await errorOf(await changePhone(cookie, FIRST.input)), 'sessione passkey recente').toEqual(
      failure(409, 'ACCOUNT_RESET_IN_PROGRESS'),
    );
    expect(await statusAndCode(await changePhone(weak.cookie, FIRST.input)), 'sessione password').toEqual({
      status: 409,
      code: 'ACCOUNT_RESET_IN_PROGRESS',
    });
    await expectNothingWritten(user, null);

    await expireResetLock(user.id);
    const response = await changePhone(cookie, FIRST.input);
    expect(response.status, 'con la riga scaduta').toBe(200);
    expect(await recoveryPhoneOf(user.id)).toBe(FIRST.stored);
  });

  it('ACC-014 ACC-006: con la lettura del blocco che non riesce (findVerificationValue rifiuta gli identificatori account-reset-lock:) da una sessione passkey recente la route risponde 500, non 409 né 200: il numero non cambia, nessuna riga, email o riserva, e il log non ha l’indirizzo né i numeri', async () => {
    const user = await newUser('numero-lettura-blocco');
    const cookie = await strongSession(user);
    const lookup = await failLockReads();

    const { response, logged } = await withConsole(() => changePhone(cookie, FIRST.input));
    expect(response.status, 'la lettura del blocco fallisce chiusa').toBe(500);
    expect(lookup, 'la lettura del blocco dell’utente').toHaveBeenCalledWith(`${RESET_LOCK_PREFIX}${user.id}`);
    await expectNothingWritten(user, null);
    expectLogWithoutData(logged, user.email, FIRST);
  });
});

describe('formato del numero', () => {
  const invalid: [string, unknown][] = [
    ['senza prefisso internazionale', '3331234567'],
    ['campo assente', undefined],
    ['stringa vuota', ''],
    ['solo spazi', '   '],
    ['troppo corto', '+39 333'],
    ['troppo lungo', '+39 333 123 4567 8901'],
    ['zero dopo il +', '+0393331234567'],
    ['con i trattini', '+39-333-1234567'],
    ['un numero', 393331234567],
    ['un oggetto', { phone: FIRST.stored }],
  ];

  it('ACC-006: da una sessione passkey recente un numero che, tolti gli spazi, non è E.164 (3331234567, senza prefisso), un campo assente, una stringa vuota, un numero JSON o un oggetto rispondono 400 INVALID_PHONE; nulla cambia', async () => {
    const user = await newUser('numero-non-valido');
    const cookie = await strongSession(user);
    for (const [label, phone] of invalid) {
      expect(await errorOf(await changePhone(cookie, phone)), label).toEqual(failure(400, 'INVALID_PHONE'));
    }
    await expectNothingWritten(user, null);
  });

  it('ACC-006: un corpo JSON che non è un oggetto (null, un array, una stringa, un numero) non ha il campo phone: da una sessione passkey recente risponde 400 INVALID_PHONE, non INVALID_BODY né 500; da una sessione password il corpo null riceve 403 RECENT_STRONG_AUTH_REQUIRED (il formato si controlla dopo la regola della sessione); nulla cambia', async () => {
    const user = await newUser('numero-corpo-non-oggetto');
    const cookie = await strongSession(user);
    const weak = await signIn(user);
    const bodies: [string, string][] = [
      ['JSON null', 'null'],
      ['un array', '[]'],
      ['una stringa con il numero', JSON.stringify(FIRST.stored)],
      ['un numero', '42'],
    ];
    for (const [label, rawBody] of bodies) {
      expect(await errorOf(await POST(accountRequest('/recovery-phone', { cookie, rawBody }))), label).toEqual(
        failure(400, 'INVALID_PHONE'),
      );
    }
    expect(
      await errorOf(await POST(accountRequest('/recovery-phone', { cookie: weak.cookie, rawBody: 'null' }))),
      'sessione password, corpo null',
    ).toEqual(failure(403, 'RECENT_STRONG_AUTH_REQUIRED'));
    await expectNothingWritten(user, null);
  });
});

describe('cambio del numero', () => {
  it('ACC-006 OPS-020: da una sessione passkey recente «+39 333 123 4567» si salva senza spazi (+393331234567) e la risposta è 200 { recoveryPhone: "+•••••••4567" }; una riga recovery_phone_changed con before { recoveryPhone: null } e after il numero mascherato, un’email recovery-phone-changed con before null, after mascherato, la data ISO e il link a /sicurezza, senza segreti, e la riserva recovery-phone-changed:<id> di un minuto; il numero intero non compare né nella riga, né nel lavoro, né nella risposta', async () => {
    const user = await newUser('numero-cambio');
    const cookie = await strongSession(user);
    const started = Date.now();
    const response = await changePhone(cookie, FIRST.input);
    const ended = Date.now();
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ recoveryPhone: FIRST.masked });
    expectNoFullNumber(text, 'risposta', FIRST);
    expect(await recoveryPhoneOf(user.id), 'il numero salvato, senza spazi').toBe(FIRST.stored);

    expect(await changeRows(user.id)).toEqual([changeRow(user.id, null, FIRST.masked)]);
    expectNoFullNumber(JSON.stringify(await platformAudit(owner(), user.id)), 'registro dell’utente', FIRST);

    const emails = await queuedEmails(user.email, TEMPLATE);
    expect(emails, 'una sola email recovery-phone-changed').toHaveLength(1);
    expect(emails[0]!.data).toEqual(emailData(null, FIRST.masked));
    expect(emails[0]!.secrets, 'nessun segreto').toBeUndefined();
    const at = emails[0]!.data.at as string;
    expect(new Date(at).toISOString(), 'data ISO').toBe(at);
    expect(new Date(at).getTime()).toBeGreaterThanOrEqual(started - 1_000);
    expect(new Date(at).getTime()).toBeLessThanOrEqual(ended + 1_000);
    expectNoFullNumber(JSON.stringify(await queuedEmails(user.email)), 'lavori email.send dell’utente', FIRST);

    const reservations = await recoveryPhoneReservationsOf(user.id);
    expect(reservations, 'una riserva').toHaveLength(1);
    expect(reservations[0]).toMatchObject({
      identifier: `${RECOVERY_PHONE_RESERVATION_PREFIX}${user.id}`,
      value: user.id,
    });
    const expiresAt = reservations[0]!.expiresAt.getTime();
    expect(expiresAt, 'la riserva vale un minuto').toBeGreaterThanOrEqual(started + MINUTE_MS - 2_000);
    expect(expiresAt, 'la riserva vale un minuto').toBeLessThanOrEqual(ended + MINUTE_MS + 2_000);
  });

  it('ACC-006: un secondo cambio entro un minuto risponde 429 RECOVERY_PHONE_TOO_SOON con Retry-After uguale ai secondi che mancano alla riserva (accorciata a 20 secondi: fra 15 e 20), senza scrivere né inviare nulla', async () => {
    const user = await newUser('numero-troppo-presto');
    const cookie = await strongSession(user);
    expect((await changePhone(cookie, FIRST.input)).status, 'primo cambio').toBe(200);
    // Alla riserva restano 20 secondi, non il minuto intero: un valore fisso (minIntervalSeconds, 60) o calcolato
    // sull'intervallo non passa. Fino a 5 secondi di tolleranza per la durata della richiesta.
    await shortenRecoveryPhoneReservation(user.id, SHORT_RESERVATION_SECONDS);
    const reservations = await recoveryPhoneReservationsOf(user.id);

    const response = await changePhone(cookie, SECOND.input);
    const retryAfter = response.headers.get('retry-after');
    expect(await errorOf(response)).toEqual(failure(429, 'RECOVERY_PHONE_TOO_SOON'));
    expect(retryAfter, 'Retry-After in secondi interi').toMatch(/^\d+$/);
    expect(Number(retryAfter), 'i secondi che mancano alla scadenza della riserva').toBeGreaterThanOrEqual(
      SHORT_RESERVATION_SECONDS - 5,
    );
    expect(Number(retryAfter), 'i secondi che mancano alla scadenza della riserva').toBeLessThanOrEqual(
      SHORT_RESERVATION_SECONDS,
    );

    expect(await recoveryPhoneOf(user.id), 'il numero del primo cambio').toBe(FIRST.stored);
    expect(await changeRows(user.id), 'la sola riga del primo cambio').toEqual([
      changeRow(user.id, null, FIRST.masked),
    ]);
    expect(await queuedEmails(user.email, TEMPLATE), 'la sola email del primo cambio').toHaveLength(1);
    expect(await recoveryPhoneReservationsOf(user.id), 'la riserva non cambia').toEqual(reservations);
  });

  it('ACC-006: passato il minuto (riserva retrodatata) un secondo cambio riesce, con il numero vecchio e il nuovo mascherati nella risposta, nella riga di registro e nell’email', async () => {
    const user = await newUser('numero-secondo-cambio');
    const cookie = await strongSession(user);
    expect((await changePhone(cookie, FIRST.input)).status, 'primo cambio').toBe(200);
    await expireRecoveryPhoneReservation(user.id);

    const response = await changePhone(cookie, SECOND.input);
    expect(response.status).toBe(200);
    expect(await bodyOf(response)).toEqual({ recoveryPhone: SECOND.masked });
    expect(await recoveryPhoneOf(user.id)).toBe(SECOND.stored);
    expect(await changeRows(user.id)).toEqual([
      changeRow(user.id, null, FIRST.masked),
      changeRow(user.id, FIRST.masked, SECOND.masked),
    ]);
    const emails = await queuedEmails(user.email, TEMPLATE);
    expect(emails).toHaveLength(2);
    expect(emails[1]!.data).toEqual(emailData(FIRST.masked, SECOND.masked));
    const data = JSON.stringify([await platformAudit(owner(), user.id), await queuedEmails(user.email)]);
    expectNoFullNumber(data, 'registro e lavori dell’utente', FIRST, SECOND);
    expect(await recoveryPhoneReservationsOf(user.id), 'una riserva nuova').toHaveLength(1);
  });

  it('ACC-006: null toglie il numero: colonna NULL, risposta { recoveryPhone: null }, riga recovery_phone_changed con after { recoveryPhone: null } ed email con after null', async () => {
    const user = await newUser('numero-rimosso');
    const cookie = await strongSession(user);
    await setRecoveryPhone(user.id, FIRST.stored);

    const response = await changePhone(cookie, null);
    expect(response.status).toBe(200);
    expect(await bodyOf(response)).toEqual({ recoveryPhone: null });
    expect(await recoveryPhoneOf(user.id), 'colonna NULL').toBeNull();
    expect(await changeRows(user.id)).toEqual([changeRow(user.id, FIRST.masked, null)]);
    const emails = await queuedEmails(user.email, TEMPLATE);
    expect(emails).toHaveLength(1);
    expect(emails[0]!.data).toEqual(emailData(FIRST.masked, null));
  });

  it('ACC-006: lo stesso numero già salvato, anche scritto con gli spazi, risponde 200 con il numero mascherato senza riga di registro, email né riserva; così null per chi non ha un numero', async () => {
    const user = await newUser('numero-uguale');
    const cookie = await strongSession(user);
    await setRecoveryPhone(user.id, FIRST.stored);
    const same = await changePhone(cookie, FIRST.input);
    expect(same.status).toBe(200);
    expect(await bodyOf(same)).toEqual({ recoveryPhone: FIRST.masked });
    await expectNothingWritten(user, FIRST.stored);

    const without = await newUser('numero-uguale-nessuno');
    const withoutCookie = await strongSession(without);
    const none = await changePhone(withoutCookie, null);
    expect(none.status).toBe(200);
    expect(await bodyOf(none)).toEqual({ recoveryPhone: null });
    await expectNothingWritten(without, null);
  });

  it('ACC-006: entro il minuto dal cambio, lo stesso numero rimandato (anche con gli spazi) risponde 200 con il numero mascherato e non 429: il confronto con il valore vecchio viene prima della riserva; nessuna riga, email o riserva nuova', async () => {
    const user = await newUser('numero-uguale-dopo-cambio');
    const cookie = await strongSession(user);
    expect((await changePhone(cookie, FIRST.input)).status, 'primo cambio').toBe(200);
    const reservations = await recoveryPhoneReservationsOf(user.id);

    // Come un doppio clic su «Salva»: la riserva del primo cambio è ancora valida.
    const again = await changePhone(cookie, FIRST.input);
    expect(again.status, 'lo stesso numero').toBe(200);
    expect(await bodyOf(again)).toEqual({ recoveryPhone: FIRST.masked });
    expect(await recoveryPhoneOf(user.id)).toBe(FIRST.stored);
    expect(await changeRows(user.id), 'la sola riga del primo cambio').toEqual([
      changeRow(user.id, null, FIRST.masked),
    ]);
    expect(await queuedEmails(user.email, TEMPLATE), 'la sola email del primo cambio').toHaveLength(1);
    expect(await recoveryPhoneReservationsOf(user.id), 'la riserva non cambia').toEqual(reservations);
  });

  it('ACC-006: due cambi simultanei dalla stessa sessione non passano entrambi: uno risponde 200 e l’altro 429 RECOVERY_PHONE_TOO_SOON, con una sola riga di registro e una sola email', async () => {
    const user = await newUser('numero-simultanei');
    const cookie = await strongSession(user);
    const responses = await Promise.all([changePhone(cookie, FIRST.input), changePhone(cookie, SECOND.input)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 429]);
    const winner = responses[0]!.status === 200 ? FIRST : SECOND;
    expect(await recoveryPhoneOf(user.id), 'il numero del cambio riuscito').toBe(winner.stored);
    expect(await changeRows(user.id)).toEqual([changeRow(user.id, null, winner.masked)]);
    expect(await queuedEmails(user.email, TEMPLATE)).toHaveLength(1);
  });
});

describe('guasti durante il cambio (OPS-020)', () => {
  it('ACC-006 OPS-020: se la scrittura del numero non riesce (internalAdapter.updateUser rifiuta una volta) la risposta è 500, il numero non cambia e la riserva è cancellata; un nuovo tentativo subito dopo riesce, senza 429', async () => {
    const user = await newUser('numero-scrittura-fallita');
    const cookie = await strongSession(user);
    const { internalAdapter } = await getAuth().$context;
    vi.spyOn(internalAdapter, 'updateUser').mockRejectedValueOnce(new Error('scrittura del numero non riuscita'));

    const { response, logged } = await withConsole(() => changePhone(cookie, FIRST.input));
    expect(response.status).toBe(500);
    await expectNothingWritten(user, null);
    expectLogWithoutData(logged, user.email, FIRST);

    const retry = await changePhone(cookie, FIRST.input);
    expect(retry.status, 'il nuovo tentativo').toBe(200);
    expect(await recoveryPhoneOf(user.id)).toBe(FIRST.stored);
    expect(await changeRows(user.id)).toEqual([changeRow(user.id, null, FIRST.masked)]);
    expect(await queuedEmails(user.email, TEMPLATE)).toHaveLength(1);
  });

  it('OPS-020 ACC-006: se la riga recovery_phone_changed non si scrive la risposta è 500 a numero già cambiato: nessuna riga recovery_phone_changed, nessuna email, la riserva resta, e il log non ha l’indirizzo né i numeri', async () => {
    const user = await newUser('numero-registro-fallito');
    const cookie = await strongSession(user);

    // Nella richiesta l'unica istruzione con recovery_phone_changed fra i parametri è la riga di registro.
    const { response, logged } = await withConsole(() =>
      withQueryFailure(
        (params) => params.includes(ACTION),
        () => changePhone(cookie, FIRST.input),
      ),
    );
    expect(response.status).toBe(500);
    expect(await recoveryPhoneOf(user.id), 'il numero è già cambiato').toBe(FIRST.stored);
    expect(await platformActions(owner(), user.id, [ACTION]), 'nessuna riga recovery_phone_changed').toEqual([]);
    expect(await queuedEmails(user.email, TEMPLATE), 'nessuna email').toEqual([]);
    expect(await recoveryPhoneReservationsOf(user.id), 'la riserva resta').toHaveLength(1);
    expectLogWithoutData(logged, user.email, FIRST);
  });

  it.each([
    {
      failure: 'send dell’istanza pg-boss rifiutato',
      arm: async (user: TestUser) => {
        vi.spyOn(await getAppBoss(), 'send').mockRejectedValueOnce(new Error(`${CAUSE} (destinatario ${user.email})`));
      },
    },
    {
      failure: 'avvio di pg-boss rifiutato',
      arm: async (user: TestUser) => {
        vi.mocked(getAppBoss).mockRejectedValueOnce(
          new Error(`${CAUSE}: pg-boss non parte (destinatario ${user.email})`),
        );
      },
    },
  ])(
    'ACC-006 00§4.2: se l’email non si accoda ($failure) la risposta è 200 con il numero mascherato: numero cambiato e riga recovery_phone_changed scritta, nessun lavoro email.send, una sola riga del log con la causa e nessuna con l’indirizzo o i numeri, e la riserva resta (un secondo cambio subito dopo riceve 429)',
    async ({ arm }) => {
      const user = await newUser('numero-email-non-accodata');
      const cookie = await strongSession(user);
      await arm(user);

      const { response, logged } = await withConsole(() => changePhone(cookie, FIRST.input));
      expect(response.status).toBe(200);
      expect(await bodyOf(response)).toEqual({ recoveryPhone: FIRST.masked });
      expect(await recoveryPhoneOf(user.id)).toBe(FIRST.stored);
      expect(await changeRows(user.id)).toEqual([changeRow(user.id, null, FIRST.masked)]);
      expect(await recoveryPhoneReservationsOf(user.id), 'la riserva resta: il numero è cambiato').toHaveLength(1);
      expect(await queuedEmails(user.email), 'nessun lavoro email.send').toEqual([]);
      const causes = logged.all.filter((line) => line.includes(CAUSE));
      expect(causes, 'una sola riga del log con la causa').toHaveLength(1);
      expectLogWithoutData(logged, user.email, FIRST);

      // Al contrario della riserva del link di recupero, che riguarda l'invio dell'email, questa riguarda il cambio.
      expect(await statusAndCode(await changePhone(cookie, SECOND.input)), 'un secondo cambio subito dopo').toEqual({
        status: 429,
        code: 'RECOVERY_PHONE_TOO_SOON',
      });
      expect(await recoveryPhoneOf(user.id), 'il numero del primo cambio').toBe(FIRST.stored);
    },
  );
});

describe('il numero non esce dalle risposte di Better Auth', () => {
  it('ACC-006: con un numero salvato dal proprietario, recoveryPhone non compare, né come chiave né come cifre, nelle risposte di /sign-in/email (utente senza TOTP) e /get-session né nel risultato di auth.api.getSession', async () => {
    const user = await newUser('numero-nascosto');
    await setRecoveryPhone(user.id, FIRST.stored);

    const { response, cookie } = await signIn(user);
    expectPhoneHidden(await response.text(), user, '/sign-in/email');

    const session = await call('/get-session', { cookie });
    expect(session.status).toBe(200);
    expectPhoneHidden(await session.text(), user, '/get-session');

    const found = await getAuth().api.getSession({ headers: new Headers({ host: APP_HOST, cookie }) });
    expect(found?.user.id, 'la sessione dell’utente').toBe(user.id);
    expect(Object.keys(found!.user), 'auth.api.getSession').not.toContain('recoveryPhone');
    expectPhoneHidden(JSON.stringify(found), user, 'auth.api.getSession');
  });

  it('ACC-006: con un numero salvato dal proprietario, recoveryPhone non compare, né come chiave né come cifre, nella risposta di /two-factor/verify-totp del login con password e TOTP', async () => {
    const user = await newUser('numero-nascosto-totp');
    const { secret } = await activateTotp(owner(), user);
    await setRecoveryPhone(user.id, FIRST.stored);

    const pending = await startTotpSignIn(user);
    const response = await call('/two-factor/verify-totp', {
      cookie: pending.cookie,
      body: { code: totpCode(secret) },
    });
    expect(response.status, 'verify-totp di login').toBe(200);
    expectPhoneHidden(await response.text(), user, '/two-factor/verify-totp');
  });
});

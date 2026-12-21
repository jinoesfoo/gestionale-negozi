import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { getAuth } from '@/server/auth/auth';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  activateTotp,
  call,
  changeSession,
  COOKIE,
  deleteLoginFailures,
  deleteQueuedEmails,
  enableTotp,
  expireResetLock,
  expiresCookie,
  insertPasskey,
  passkeysOf,
  platformActions,
  queuedEmails,
  RESET_LOCK_PREFIX,
  sessionOf,
  sessionsOf,
  setCookieLines,
  signIn,
  startTotpSignIn,
  statusAndCode,
  twoFactorEnabledOf,
  twoFactorRowsOf,
  type VerificationRow,
  verificationRowsOf,
  writeResetLock,
} from '../../fixtures/auth-flows';
import { type Logged, withConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { totpCode } from '../../fixtures/totp';

// Blocco dell'account durante admin:reset-2fa e quarantena dopo il comando (03 ACC-014, r. 111, r. 113 e r. 183;
// ACC-T04b, note (8) e (12) del piano). La riga di verification `account-reset-lock:<id>`, con value l'id dell'utente e
// valida 2 minuti, la scrive qui il proprietario come la scriverebbe il comando (writeResetLock degli aiuti, con il
// prefisso scritto per intero: il file non importa il codice del comando). Finché è valida:
// - nessuna sessione dell'utente nasce (databaseHooks.session.create.before): il login con la password giusta e il
//   secondo passo del TOTP, anche con il cookie two_factor ottenuto prima del blocco, rispondono 409; /sign-in/email
//   controlla la password prima del blocco, così una password sbagliata riceve ancora 401 e la reimpostazione in corso
//   non si rivela a chi non ha credenziali valide;
// - una sessione esistente dell'utente riceve 409, senza effetti, sui cambi di fattore (registrazione della passkey,
//   /two-factor/enable, l'attivazione con /two-factor/verify-totp, /passkey/delete-passkey, /two-factor/disable e
//   /two-factor/generate-backup-codes), su /change-password e su /factor-enroll/* (hook di sessionPolicy prima degli
//   endpoint), mentre /get-session risponde ancora: il blocco non si legge a ogni richiesta. Attivazione e
//   disattivazione del TOTP scrivono prima di ruotare la sessione, e la rotazione riceverebbe comunque il 409 alla
//   nascita della sessione: per questo si controlla anche che il TOTP resti com'era. L'hook legge il blocco prima delle
//   regole di ACC-008: una sessione password di un utente con una passkey, che senza blocco riceve il 403 di ACC-008,
//   con il blocco riceve 409;
// - un link di recupero valido riceve 409 su /reset-password (hook di pwnedCheck) e non si consuma: finita la
//   quarantena (riga retrodatata, 00 §5) lo stesso link imposta la password.
// Sempre 409 ACCOUNT_RESET_IN_PROGRESS. Una riga scaduta, o con il value di un altro utente, non blocca nulla
// (findVerificationValue restituisce anche le righe scadute: il controllo guarda value ed expiresAt). Il servizio delle
// password trapelate è simulato senza corrispondenze e se ne contano le interrogazioni: l'involucro dell'hash di
// pwnedCheck rilegge il blocco dopo averlo interrogato, così nei rifiuti di /change-password e /reset-password, 409 o
// 500, il servizio mai interrogato dice che la richiesta si è fermata nell'hook prima dell'endpoint; il recupero
// riuscito dopo la quarantena lo interroga (controllo positivo). La lettura del blocco fallisce chiusa: con
// findVerificationValue che rifiuta i soli identificatori account-reset-lock: (vi.spyOn sull'adattatore interno, lo
// stesso oggetto di ogni richiesta, ripristinato dopo ogni test) il login, /change-password, /reset-password e, dove
// l'hook prima degli endpoint è l'unico controllo, /factor-enroll/request e /two-factor/enable rispondono 500, mai 409,
// senza sessioni nuove, password cambiate, righe né email. I link di recupero si scrivono con createVerificationValue
// fuori da un endpoint, come in password-reset-failures.test.ts. Le richieste senza `ip` vengono dall'IP esente del
// limitatore.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const CONFIRM_LINK = /^http:\/\/app\.localhost:3000\/sicurezza\/conferma\/([A-Za-z0-9_-]{43})$/;
const LOCKED = { status: 409, code: 'ACCOUNT_RESET_IN_PROGRESS' };
const LOCK_READ_FAILURE = 'lettura del blocco non riuscita';

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

afterEach(() => {
  vi.unstubAllGlobals();
  // Anche dopo un test interrotto: la lettura del blocco in errore e gli spy della console non restano armati per il
  // test successivo.
  vi.restoreAllMocks();
});

afterAll(async () => {
  const emails = createdUsers.map((user) => user.email);
  await deleteQueuedEmails(emails);
  await deleteLoginFailures(emails);
  // Le righe di blocco hanno come value l'id di un utente del file: le cancella deleteTestUsers.
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

const newPassword = () => `nuova-${randomUUID()}`;
const signInRequest = (user: TestUser, password = user.password) =>
  call('/sign-in/email', { body: { email: user.email, password, rememberMe: true } });
const changePassword = (user: TestUser, cookie: string, password: string) =>
  call('/change-password', { cookie, body: { currentPassword: user.password, newPassword: password } });
const resetPassword = (token: string, password: string) =>
  call('/reset-password', { body: { token, newPassword: password } });

/**
 * Il servizio delle password trapelate simulato: nessuna corrispondenza, così la password nuova si accetta subito. La
 * funzione restituita registra le interrogazioni: l'involucro dell'hash di pwnedCheck lo interroga prima di rileggere il
 * blocco, un rifiuto dell'hook prima dell'endpoint mai.
 */
function stubPwnedServiceClean() {
  const service = vi.fn(async () => new Response('0000000000000000000000000000000000A:1\r\n', { status: 200 }));
  vi.stubGlobal('fetch', service);
  return service;
}

/** Il controllo del servizio non interrogato nei rifiuti di /change-password e /reset-password. */
const STOPPED_BY_HOOK =
  'il servizio delle password trapelate non è interrogato: la richiesta si ferma nell’hook prima dell’endpoint';

/** Un link di recupero dell'utente, scritto con l'adattatore interno di Better Auth fuori da un endpoint. */
async function resetToken(userId: string): Promise<string> {
  const token = randomBytes(24).toString('base64url');
  const { internalAdapter } = await getAuth().$context;
  await internalAdapter.createVerificationValue({
    identifier: `reset-password:${token}`,
    value: userId,
    expiresAt: new Date(Date.now() + 30 * 60 * 1000),
  });
  return token;
}

/** L'hash della password dell'account credential dell'utente. */
async function passwordHashOf(userId: string): Promise<string | null> {
  const result = await owner().query<{ password: string | null }>(
    `SELECT "password" FROM public."account" WHERE "userId" = $1 AND "providerId" = 'credential'`,
    [userId],
  );
  return result.rows[0]?.password ?? null;
}

/** Gli id delle sessioni dell'utente. */
const sessionIdsOf = async (userId: string) => (await sessionsOf(owner(), userId)).map((row) => row.id);

/** Le righe Set-Cookie della risposta che impostano un cookie di sessione valido (non lo fanno scadere). */
const liveSessionCookies = (response: Response) =>
  setCookieLines(response, COOKIE.session).filter((line) => !expiresCookie(line));

/** Le righe factor-enroll: dell'utente (link di conferma del primo fattore). */
async function enrollRowsOf(userId: string): Promise<VerificationRow[]> {
  return (await verificationRowsOf(userId)).filter((row) => row.identifier.startsWith('factor-enroll:'));
}

/** Il token del link dell'ultima email di conferma del primo fattore accodata per l'utente. */
async function confirmToken(user: TestUser): Promise<string> {
  const emails = await queuedEmails(user.email, 'factor-enroll-confirm');
  expect(emails.length, 'email di conferma accodata').toBeGreaterThan(0);
  const match = CONFIRM_LINK.exec(String(emails.at(-1)!.secrets?.link));
  expect(match, 'il link di conferma, nei segreti del lavoro').not.toBeNull();
  return match![1]!;
}

/** Una sessione passkey di adesso di un utente con due passkey, e le due passkey. */
async function strongSession(label: string) {
  const user = await newUser(label);
  const first = await insertPasskey(owner(), user.id, 'Prima');
  const second = await insertPasskey(owner(), user.id, 'Seconda');
  const { cookie } = await signIn(user);
  await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 0, passkeyId: first.id });
  return { user, cookie, first, second };
}

/**
 * La lettura del blocco non riesce: findVerificationValue dell'adattatore interno rifiuta i soli identificatori
 * account-reset-lock:, e passa tutti gli altri alla funzione vera (il token di /reset-password, le sessioni provvisorie
 * del TOTP). Lo spy si ripristina in afterEach.
 */
async function failLockReads() {
  const { internalAdapter } = await getAuth().$context;
  const original = internalAdapter.findVerificationValue;
  return vi.spyOn(internalAdapter, 'findVerificationValue').mockImplementation(async (identifier: string) => {
    if (identifier.startsWith(RESET_LOCK_PREFIX)) throw new Error(LOCK_READ_FAILURE);
    return original(identifier);
  });
}

/** Nessuna riga della console riporta l'indirizzo, in qualunque maiuscolo (00 §4.2). */
function expectNoAddress(logged: Logged, email: string): void {
  expect(logged.all.join('\n').toLowerCase(), 'nessuna riga della console con l’indirizzo').not.toContain(
    email.toLowerCase(),
  );
}

describe('nessuna sessione nasce durante il blocco', () => {
  it('ACC-014: con la riga account-reset-lock: valida il login con la password giusta risponde 409 ACCOUNT_RESET_IN_PROGRESS senza creare sessioni né il cookie, mentre la password sbagliata risponde ancora 401 INVALID_EMAIL_OR_PASSWORD', async () => {
    const user = await newUser('blocco-login');
    await writeResetLock(user.id);

    // La password si controlla prima del blocco: a chi non ha credenziali valide la reimpostazione non si rivela.
    const wrong = await signInRequest(user, 'una-password-sbagliata');
    expect(await statusAndCode(wrong), 'password sbagliata').toEqual({
      status: 401,
      code: 'INVALID_EMAIL_OR_PASSWORD',
    });

    const right = await signInRequest(user);
    expect(await statusAndCode(right), 'password giusta').toEqual(LOCKED);
    expect(liveSessionCookies(right), 'nessun cookie di sessione').toEqual([]);
    expect(await sessionsOf(owner(), user.id), 'nessuna sessione').toEqual([]);
    expect(await platformActions(owner(), user.id, ['session_created']), 'nessuna riga session_created').toEqual([]);
  });

  it('ACC-014: il secondo passo del TOTP, con il cookie two_factor ottenuto prima del blocco e il codice giusto, risponde 409 ACCOUNT_RESET_IN_PROGRESS senza creare la sessione', async () => {
    const user = await newUser('blocco-totp');
    const { secret } = await activateTotp(owner(), user);
    const pending = await startTotpSignIn(user);
    const before = await sessionIdsOf(user.id);

    await writeResetLock(user.id);
    const response = await call('/two-factor/verify-totp', {
      cookie: pending.cookie,
      body: { code: totpCode(secret) },
    });
    expect(await statusAndCode(response)).toEqual(LOCKED);
    expect(liveSessionCookies(response), 'nessun cookie di sessione').toEqual([]);
    expect(await sessionIdsOf(user.id), 'nessuna sessione nuova').toEqual(before);
  });

  it('ACC-014: una riga account-reset-lock: scaduta non blocca nulla: il login con la password giusta riesce', async () => {
    const user = await newUser('blocco-scaduto');
    await writeResetLock(user.id, { validForSeconds: -1 });
    const { cookie } = await signIn(user);
    expect(await sessionOf(owner(), cookie), 'la sessione nata dal login').toMatchObject({ userId: user.id });
  });

  it('ACC-014: una riga account-reset-lock:<id> con il value di un altro utente non blocca nulla: il login dell’utente dell’identificatore e quello dell’altro riescono', async () => {
    const user = await newUser('blocco-altro-value');
    const other = await newUser('blocco-altro-utente');
    await writeResetLock(user.id, { value: other.id });
    const { cookie } = await signIn(user);
    expect(await sessionOf(owner(), cookie), 'la sessione nata dal login').toMatchObject({ userId: user.id });
    const otherLogin = await signIn(other);
    expect(await sessionOf(owner(), otherLogin.cookie), 'la sessione dell’altro utente').toMatchObject({
      userId: other.id,
    });
  });
});

describe('una sessione esistente durante il blocco', () => {
  it('ACC-014: una sessione passkey recente dell’utente riceve 409 ACCOUNT_RESET_IN_PROGRESS sulla registrazione di una passkey e su /change-password, rifiutato dall’hook prima dell’endpoint (il servizio delle password trapelate non è interrogato): la password resta e non c’è password_changed; /get-session risponde ancora', async () => {
    const pwned = stubPwnedServiceClean();
    const { user, cookie } = await strongSession('blocco-sessione-forte');
    const hash = await passwordHashOf(user.id);
    await writeResetLock(user.id);

    const options = await call('/passkey/generate-register-options', { cookie, method: 'GET' });
    expect(await statusAndCode(options), 'registrazione della passkey').toEqual(LOCKED);

    pwned.mockClear();
    const change = await changePassword(user, cookie, newPassword());
    expect(await statusAndCode(change), '/change-password').toEqual(LOCKED);
    // Better Auth cifra la password nuova prima di verificare quella attuale: senza il controllo dell'hook lo stesso 409
    // arriverebbe dall'involucro dell'hash, dopo il servizio delle password trapelate.
    expect(pwned, STOPPED_BY_HOOK).not.toHaveBeenCalled();
    expect(await passwordHashOf(user.id), 'la password resta').toBe(hash);
    expect(await platformActions(owner(), user.id, ['password_changed'])).toEqual([]);

    // Il blocco si legge solo sui percorsi che cambiano fattori, password o link, non a ogni richiesta.
    expect((await call('/get-session', { cookie })).status, '/get-session').toBe(200);
  });

  it('ACC-014: da una sessione passkey recente dell’utente anche gli altri cambi di fattore rispondono 409 ACCOUNT_RESET_IN_PROGRESS: /two-factor/enable non crea la riga di twoFactor e /passkey/delete-passkey non toglie la passkey', async () => {
    const { user, cookie, first, second } = await strongSession('blocco-cambi-fattore');
    await writeResetLock(user.id);

    const enable = await call('/two-factor/enable', { cookie, body: { password: user.password } });
    expect(await statusAndCode(enable), '/two-factor/enable').toEqual(LOCKED);
    expect(await twoFactorRowsOf(owner(), user.id), 'nessuna riga di twoFactor').toEqual([]);

    const remove = await call('/passkey/delete-passkey', { cookie, body: { id: second.id } });
    expect(await statusAndCode(remove), '/passkey/delete-passkey').toEqual(LOCKED);
    expect((await passkeysOf(owner(), user.id)).map((row) => row.id).sort(), 'le due passkey restano').toEqual(
      [first.id, second.id].sort(),
    );
    expect(await platformActions(owner(), user.id, ['passkey_removed'])).toEqual([]);
  });

  it('ACC-014: da una sessione password_totp recente di un utente con TOTP e una passkey /two-factor/disable e /two-factor/generate-backup-codes rispondono 409 ACCOUNT_RESET_IN_PROGRESS: il TOTP resta attivo con la sua riga verificata, senza two_factor_disabled né backup_codes_regenerated', async () => {
    const user = await newUser('blocco-totp-attivo');
    // La sessione password_totp di adesso nata dall'attivazione; con la passkey il TOTP non è l'ultimo fattore, così
    // senza blocco ACC-008 ammetterebbe entrambe le richieste (two-factor.test.ts).
    const { cookie } = await activateTotp(owner(), user);
    await insertPasskey(owner(), user.id);
    const rows = await twoFactorRowsOf(owner(), user.id);
    expect(rows, 'la riga verificata del TOTP').toMatchObject([{ verified: true }]);
    await writeResetLock(user.id);

    // /two-factor/disable spegne il TOTP prima di ruotare la sessione: senza il controllo dell'hook il 409 della
    // rotazione arriverebbe a TOTP già spento.
    const disable = await call('/two-factor/disable', { cookie, body: { password: user.password } });
    expect(await statusAndCode(disable), '/two-factor/disable').toEqual(LOCKED);
    expect(await twoFactorEnabledOf(owner(), user.id), 'il TOTP resta attivo').toBe(true);
    expect(await twoFactorRowsOf(owner(), user.id), 'la riga verificata resta').toEqual(rows);
    expect(await platformActions(owner(), user.id, ['two_factor_disabled'])).toEqual([]);

    // /two-factor/generate-backup-codes non ruota la sessione: senza il controllo dell'hook risponderebbe 200.
    const regenerate = await call('/two-factor/generate-backup-codes', { cookie, body: { password: user.password } });
    expect(await statusAndCode(regenerate), '/two-factor/generate-backup-codes').toEqual(LOCKED);
    expect(await platformActions(owner(), user.id, ['backup_codes_regenerated'])).toEqual([]);
  });

  it('ACC-014: con l’attivazione del TOTP chiesta prima del blocco da una sessione passkey recente, /two-factor/verify-totp con il codice giusto risponde 409 ACCOUNT_RESET_IN_PROGRESS: il TOTP resta spento e la riga di twoFactor non verificata, senza two_factor_enabled', async () => {
    const { user, cookie } = await strongSession('blocco-verifica-totp');
    const { secret } = await enableTotp(user, cookie);
    const rows = await twoFactorRowsOf(owner(), user.id);
    expect(rows, 'la riga non verificata dell’attivazione').toMatchObject([{ verified: false }]);
    await writeResetLock(user.id);

    // verify-totp con una sessione accende il TOTP prima di ruotare la sessione: senza il controllo dell'hook il 409
    // della rotazione arriverebbe a TOTP già acceso.
    const response = await call('/two-factor/verify-totp', { cookie, body: { code: totpCode(secret) } });
    expect(await statusAndCode(response)).toEqual(LOCKED);
    expect(await twoFactorEnabledOf(owner(), user.id), 'il TOTP resta spento').toBe(false);
    expect(await twoFactorRowsOf(owner(), user.id), 'la riga resta non verificata').toEqual(rows);
    expect(await platformActions(owner(), user.id, ['two_factor_enabled'])).toEqual([]);
  });

  it('ACC-014 ACC-008: il blocco si controlla prima delle regole di ACC-008: da una sessione password di un utente con una passkey GET /passkey/generate-register-options risponde 403 RECENT_STRONG_AUTH_REQUIRED senza blocco e 409 ACCOUNT_RESET_IN_PROGRESS con il blocco, come /two-factor/enable, che non crea la riga di twoFactor', async () => {
    const user = await newUser('blocco-prima-acc008');
    await insertPasskey(owner(), user.id);
    const { cookie } = await signIn(user);
    const registerOptions = () => call('/passkey/generate-register-options', { cookie, method: 'GET' });

    // Senza blocco rifiutano le regole di ACC-008: con un fattore, una sessione password non ne aggiunge altri.
    expect(await statusAndCode(await registerOptions()), 'senza blocco').toEqual({
      status: 403,
      code: 'RECENT_STRONG_AUTH_REQUIRED',
    });

    // Con il blocco la risposta è il 409, non il 403 delle regole che vengono dopo.
    await writeResetLock(user.id);
    expect(await statusAndCode(await registerOptions()), 'con il blocco').toEqual(LOCKED);
    const enable = await call('/two-factor/enable', { cookie, body: { password: user.password } });
    expect(await statusAndCode(enable), '/two-factor/enable con il blocco').toEqual(LOCKED);
    expect(await twoFactorRowsOf(owner(), user.id), 'nessuna riga di twoFactor').toEqual([]);
  });

  it('ACC-014: /factor-enroll/request da una sessione password di un utente senza fattori risponde 409 ACCOUNT_RESET_IN_PROGRESS, senza riga factor-enroll: né email', async () => {
    const user = await newUser('blocco-richiesta-link');
    const { cookie } = await signIn(user);
    await writeResetLock(user.id);

    const response = await call('/factor-enroll/request', { cookie, body: {} });
    expect(await statusAndCode(response)).toEqual(LOCKED);
    expect(await enrollRowsOf(user.id), 'nessuna riga factor-enroll:').toEqual([]);
    expect(await queuedEmails(user.email, 'factor-enroll-confirm'), 'nessuna email').toEqual([]);
  });

  it('ACC-014: /factor-enroll/confirm con un link valido, chiesto prima del blocco, da una sessione password dell’utente risponde 409 ACCOUNT_RESET_IN_PROGRESS: la riga factor-enroll: resta e la sessione non riceve il permesso', async () => {
    const user = await newUser('blocco-conferma-link');
    const { cookie } = await signIn(user);
    expect((await call('/factor-enroll/request', { cookie, body: {} })).status, 'factor-enroll/request').toBe(200);
    const token = await confirmToken(user);
    const rows = await enrollRowsOf(user.id);
    expect(rows, 'la riga del link').toHaveLength(1);
    await writeResetLock(user.id);

    const response = await call('/factor-enroll/confirm', { cookie, body: { token } });
    expect(await statusAndCode(response)).toEqual(LOCKED);
    expect(await enrollRowsOf(user.id), 'la riga factor-enroll: resta').toEqual(rows);
    expect((await sessionOf(owner(), cookie))!.factorEnrollUntil, 'nessun permesso alla sessione').toBeNull();
    expect(await platformActions(owner(), user.id, ['factor_enroll_confirmed'])).toEqual([]);
  });
});

describe('recupero della password durante il blocco', () => {
  it('ACC-014 ACC-013: /reset-password con un link valido risponde 409 ACCOUNT_RESET_IN_PROGRESS, rifiutato dall’hook di pwnedCheck prima dell’endpoint (il servizio delle password trapelate non è interrogato), e la password resta, senza password_reset; finita la quarantena (riga del blocco scaduta) lo stesso link imposta la password nuova, con cui il login riesce', async () => {
    const pwned = stubPwnedServiceClean();
    const user = await newUser('blocco-recupero');
    const token = await resetToken(user.id);
    const hash = await passwordHashOf(user.id);
    await writeResetLock(user.id);
    const password = newPassword();

    pwned.mockClear();
    const refused = await resetPassword(token, password);
    expect(await statusAndCode(refused), 'durante il blocco').toEqual(LOCKED);
    // Better Auth cifra la password nuova prima di consumare il link: senza il controllo dell'hook lo stesso 409, con
    // il link intatto, arriverebbe dall'involucro dell'hash, dopo il servizio delle password trapelate.
    expect(pwned, STOPPED_BY_HOOK).not.toHaveBeenCalled();
    expect(await passwordHashOf(user.id), 'la password resta').toBe(hash);
    expect(await platformActions(owner(), user.id, ['password_reset'])).toEqual([]);

    await expireResetLock(user.id);
    expect((await resetPassword(token, password)).status, 'lo stesso link dopo la quarantena').toBe(200);
    expect(pwned, 'controllo positivo: il recupero riuscito interroga il servizio simulato').toHaveBeenCalled();
    expect(await passwordHashOf(user.id), 'la password è cambiata').not.toBe(hash);
    await signIn({ ...user, password });
  });
});

describe('lettura del blocco che non riesce', () => {
  it('ACC-014: con la lettura del blocco che non riesce il login con la password giusta risponde 500, non 409, senza creare sessioni: il controllo fallisce chiuso', async () => {
    const user = await newUser('lettura-blocco-login');
    const lookup = await failLockReads();

    const { response, logged } = await withConsole(() => signInRequest(user));
    expect(response.status).toBe(500);
    expect(lookup, 'la lettura del blocco dell’utente').toHaveBeenCalledWith(`${RESET_LOCK_PREFIX}${user.id}`);
    expect(liveSessionCookies(response), 'nessun cookie di sessione').toEqual([]);
    expect(await sessionsOf(owner(), user.id), 'nessuna sessione').toEqual([]);
    expectNoAddress(logged, user.email);
  });

  it('ACC-014: con la lettura del blocco che non riesce /change-password da una sessione esistente risponde 500, non 409, dall’hook prima dell’endpoint (il servizio delle password trapelate non è interrogato), e la password resta', async () => {
    const pwned = stubPwnedServiceClean();
    const user = await newUser('lettura-blocco-cambio');
    const { cookie } = await signIn(user);
    const hash = await passwordHashOf(user.id);
    const lookup = await failLockReads();

    pwned.mockClear();
    const { response, logged } = await withConsole(() => changePassword(user, cookie, newPassword()));
    expect(response.status).toBe(500);
    expect(lookup, 'la lettura del blocco dell’utente').toHaveBeenCalledWith(`${RESET_LOCK_PREFIX}${user.id}`);
    // L'involucro dell'hash rilegge il blocco dopo il servizio: il 500 arriverebbe anche da un hook che fallisce aperto.
    expect(pwned, STOPPED_BY_HOOK).not.toHaveBeenCalled();
    expect(await passwordHashOf(user.id), 'la password resta').toBe(hash);
    expect(await platformActions(owner(), user.id, ['password_changed'])).toEqual([]);
    expectNoAddress(logged, user.email);
  });

  it('ACC-014: con la lettura del blocco che non riesce /reset-password con un link valido risponde 500, non 409, dall’hook di pwnedCheck prima dell’endpoint (il servizio delle password trapelate non è interrogato), e la password resta', async () => {
    const pwned = stubPwnedServiceClean();
    const user = await newUser('lettura-blocco-recupero');
    const token = await resetToken(user.id);
    const hash = await passwordHashOf(user.id);
    const lookup = await failLockReads();

    pwned.mockClear();
    const { response, logged } = await withConsole(() => resetPassword(token, newPassword()));
    expect(response.status).toBe(500);
    expect(lookup, 'la lettura del blocco dell’utente').toHaveBeenCalledWith(`${RESET_LOCK_PREFIX}${user.id}`);
    // L'involucro dell'hash rilegge il blocco dopo il servizio: il 500 arriverebbe anche da un hook che fallisce aperto.
    expect(pwned, STOPPED_BY_HOOK).not.toHaveBeenCalled();
    expect(await passwordHashOf(user.id), 'la password resta').toBe(hash);
    expect(await platformActions(owner(), user.id, ['password_reset'])).toEqual([]);
    expectNoAddress(logged, user.email);
  });

  // Sui percorsi seguenti l'hook prima degli endpoint è l'unico controllo del blocco (nessun involucro dell'hash, nessuna
  // sessione che nasce): un errore della lettura trattato come «nessun blocco» li lascerebbe passare con 200.
  it('ACC-014: con la lettura del blocco che non riesce /factor-enroll/request da una sessione password di un utente senza fattori risponde 500, non 409 né 200: l’hook prima dell’endpoint fallisce chiuso, senza riga factor-enroll: né email', async () => {
    const user = await newUser('lettura-blocco-richiesta-link');
    const { cookie } = await signIn(user);
    const lookup = await failLockReads();

    const { response, logged } = await withConsole(() => call('/factor-enroll/request', { cookie, body: {} }));
    expect(response.status).toBe(500);
    expect(lookup, 'la lettura del blocco dell’utente').toHaveBeenCalledWith(`${RESET_LOCK_PREFIX}${user.id}`);
    expect(await enrollRowsOf(user.id), 'nessuna riga factor-enroll:').toEqual([]);
    expect(await queuedEmails(user.email, 'factor-enroll-confirm'), 'nessuna email').toEqual([]);
    expectNoAddress(logged, user.email);
  });

  it('ACC-014: con la lettura del blocco che non riesce /two-factor/enable da una sessione passkey recente risponde 500, non 409 né 200: l’hook prima dell’endpoint fallisce chiuso, senza la riga di twoFactor', async () => {
    const { user, cookie } = await strongSession('lettura-blocco-attiva-totp');
    const lookup = await failLockReads();

    const { response, logged } = await withConsole(() =>
      call('/two-factor/enable', { cookie, body: { password: user.password } }),
    );
    expect(response.status).toBe(500);
    expect(lookup, 'la lettura del blocco dell’utente').toHaveBeenCalledWith(`${RESET_LOCK_PREFIX}${user.id}`);
    expect(await twoFactorRowsOf(owner(), user.id), 'nessuna riga di twoFactor').toEqual([]);
    expectNoAddress(logged, user.email);
  });
});

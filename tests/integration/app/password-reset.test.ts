import { createHash, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { ADMIN_HOST, cookiePair, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  activateTotp,
  bodyOf,
  call,
  COOKIE,
  deleteLoginFailures,
  deleteQueuedEmails,
  deleteRateLimitRows,
  platformAudit,
  type QueuedEmail,
  queuedEmails,
  sessionsOf,
  setTwoFactorFailures,
  signIn,
  signInWithTotp,
  startTotpSignIn,
  statusAndCode,
  testIp,
  twoFactorEnabledOf,
  twoFactorFailuresOf,
  type VerificationRow,
  verificationRowsOf,
} from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { totpCode } from '../../fixtures/totp';

// Recupero della password (03 ACC-013, §Better Auth, `emailAndPassword` e `verification.storeIdentifier`; ACC-T04,
// note (8) e (13) del piano e note della fase test). POST /request-password-reset { email } risponde allo stesso modo
// in ogni caso. A un utente con un account credential con la password accoda l'email password-reset, con il link
// https://app.{{DOMINIO}}/recupera-password/<token> (qui http://app.localhost:3000/…) solo nei segreti cifrati del
// lavoro, e in verification scrive solo `reset-password-sha256:` seguito dallo SHA-256 in base64url di
// `reset-password:<token>`, valore l'id dell'utente, scadenza 30 minuti: l'identificatore atteso si calcola qui con la
// formula della specifica, come oracolo indipendente dal codice. Un account riceve al più un link ogni 2 minuti: la
// riserva è la riga `password-reset-sent:<id>` di verification, con valore l'id e scadenza a 2 minuti, e i test che
// chiedono due link per lo stesso utente la retrodatano (00 §5). Il link si usa con POST /reset-password
// { token, newPassword }: imposta la password (regole di ACC-002), revoca tutte le sessioni dell'utente, cancella le
// sue sessioni provvisorie del TOTP (righe 2fa-*) e gli altri suoi link, scrive password_reset nel registro di
// piattaforma e accoda l'email password-reset-done. Le email si leggono dalla coda (lavori email.send). Il servizio
// delle password trapelate è simulato con vi.stubGlobal: nessuna corrispondenza, salvo dove il test dice altro. Le
// richieste senza `ip` arrivano da 127.0.0.1, l'IP esente del limitatore (ACC-004). I guasti simulati (accodamento,
// lettura dell'account, riserva, scritture di onPasswordReset e dell'hook dopo /change-password) stanno in
// password-reset-failures.test.ts.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
/** Gli indirizzi senza utente usati dal file, per ripulire la coda anche se il codice vi accodasse qualcosa. */
const otherAddresses: string[] = [];
const usedIps: string[] = [];
const MINUTE_MS = 60_000;
const RESET_PREFIX = 'reset-password-sha256:';
const LINK = /^http:\/\/app\.localhost:3000\/recupera-password\/([A-Za-z0-9_-]+)$/;
const RECOVERY_URL = 'http://app.localhost:3000/recupera-password';
const CONFIRM_LINK = /^http:\/\/app\.localhost:3000\/sicurezza\/conferma\/([A-Za-z0-9_-]{43})$/;

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

/** Un indirizzo che non appartiene a nessun utente. */
function unknownAddress(): string {
  const email = `prova-sconosciuta-${randomUUID()}@prove.invalid`;
  otherAddresses.push(email);
  return email;
}

/** Un IP non esente nuovo, senza righe di rateLimit. */
async function freshIp(): Promise<string> {
  const ip = testIp();
  usedIps.push(ip);
  await deleteRateLimitRows(ip);
  return ip;
}

/** Il servizio delle password trapelate simulato: nessuna corrispondenza, così la nuova password è accettata subito. */
function stubPwnedServiceClean(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('0000000000000000000000000000000000A:1\r\n', { status: 200 })),
  );
}

/** Il servizio risponde con il suffisso SHA-1 della password data: trapelata. */
function stubPwnedServiceLeaking(password: string): void {
  const suffix = createHash('sha1').update(password).digest('hex').toUpperCase().slice(5);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(`${suffix}:4213\r\n`, { status: 200 })),
  );
}

beforeEach(() => {
  stubPwnedServiceClean();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await deleteQueuedEmails([...createdUsers.map((user) => user.email), ...otherAddresses]);
  await deleteLoginFailures(createdUsers.map((user) => user.email));
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  for (const ip of usedIps) await deleteRateLimitRows(ip);
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

const newPassword = () => `nuova-${randomUUID()}`;

/** L'identificatore salvato del link del token: la formula della specifica, calcolata qui. */
function storedIdentifier(token: string): string {
  return `${RESET_PREFIX}${createHash('sha256').update(`reset-password:${token}`).digest('base64url')}`;
}

/** L'identificatore della riserva dell'invio dell'utente. */
const reservationIdentifier = (userId: string) => `password-reset-sent:${userId}`;

interface Outcome {
  status: number;
  body: unknown;
}

/** POST /request-password-reset { email }, senza redirectTo come la pagina (nota (8)(e)): stato e corpo. */
async function requestReset(email: string, ip?: string): Promise<Outcome> {
  const response = await call('/request-password-reset', { ip, body: { email } });
  return { status: response.status, body: await bodyOf(response) };
}

/** POST /reset-password { token, newPassword }, senza sessione. */
function resetPassword(token: string, password: string): Promise<Response> {
  return call('/reset-password', { body: { token, newPassword: password } });
}

/** Il token del link di un'email password-reset: il link sta nei segreti, con la sua forma. */
function tokenOf(email: QueuedEmail): string {
  const link = email.secrets?.link;
  expect(typeof link, 'il link sta nei segreti cifrati del lavoro').toBe('string');
  const match = LINK.exec(link as string);
  expect(match, `forma del link: ${String(link)}`).not.toBeNull();
  return match![1]!;
}

/** I token dei link accodati all'utente, nell'ordine. */
async function linkTokens(user: TestUser): Promise<string[]> {
  return (await queuedEmails(user.email, 'password-reset')).map(tokenOf);
}

/** Chiede un link per l'utente (risposta 200, un'email password-reset in più) e ne restituisce il token. */
async function requestLink(user: TestUser): Promise<string> {
  const before = (await queuedEmails(user.email, 'password-reset')).length;
  expect((await requestReset(user.email)).status, '/request-password-reset').toBe(200);
  const tokens = await linkTokens(user);
  expect(tokens, 'un’email password-reset in più').toHaveLength(before + 1);
  return tokens.at(-1)!;
}

/** Le righe dei link di recupero dell'utente (prefisso salvato). */
async function linkRowsOf(userId: string): Promise<VerificationRow[]> {
  return (await verificationRowsOf(userId)).filter((row) => row.identifier.startsWith(RESET_PREFIX));
}

/** La riserva dell'invio dell'utente. */
async function reservationRowsOf(userId: string): Promise<VerificationRow[]> {
  return (await verificationRowsOf(userId)).filter((row) => row.identifier === reservationIdentifier(userId));
}

/** Le righe 2fa-* dell'utente: le sessioni provvisorie del TOTP, con valore l'id dell'utente. */
async function pendingTotpRowsOf(userId: string): Promise<VerificationRow[]> {
  return (await verificationRowsOf(userId)).filter((row) => row.identifier.startsWith('2fa-'));
}

/** L'identificatore della sessione provvisoria del TOTP: il valore del cookie firmato two_factor, senza la firma. */
function pendingTotpIdentifier(response: Response): string {
  const pair = cookiePair(response, COOKIE.twoFactor);
  expect(pair, `cookie ${COOKIE.twoFactor}`).toBeDefined();
  const signed = decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1));
  return signed.slice(0, signed.lastIndexOf('.'));
}

/** Quante righe di verification hanno esattamente l'identificatore dato. */
async function rowsWithIdentifier(identifier: string): Promise<number> {
  const result = await owner().query<{ n: number }>(
    'SELECT count(*)::int AS n FROM public."verification" WHERE "identifier" = $1',
    [identifier],
  );
  return result.rows[0]!.n;
}

/** Quante righe di verification contengono il testo, nell'identificatore o nel valore. */
async function verificationRowsContaining(text: string): Promise<number> {
  const result = await owner().query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public."verification"
      WHERE strpos("identifier", $1) > 0 OR strpos("value", $1) > 0`,
    [text],
  );
  return result.rows[0]!.n;
}

/** Quanti lavori email.send contengono il testo nei loro dati, come stanno in pgboss.job. */
async function emailJobsContaining(text: string): Promise<number> {
  const result = await rolePool('jobs').query<{ n: number }>(
    `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'email.send' AND strpos(data::text, $1) > 0`,
    [text],
  );
  return result.rows[0]!.n;
}

/** L'hash della password dell'account credential dell'utente. */
async function passwordHashOf(userId: string): Promise<string | null> {
  const result = await owner().query<{ password: string | null }>(
    `SELECT "password" FROM public."account" WHERE "userId" = $1 AND "providerId" = 'credential'`,
    [userId],
  );
  return result.rows[0]?.password ?? null;
}

/** La riserva dell'invio retrodatata di 2 minuti e 1 secondo: l'intervallo è passato (00 §5). */
async function backdateReservation(userId: string): Promise<void> {
  const result = await owner().query(
    `UPDATE public."verification" SET "expiresAt" = "expiresAt" - interval '121 seconds'
      WHERE "identifier" = $1 AND "value" = $2`,
    [reservationIdentifier(userId), userId],
  );
  expect(result.rowCount, 'riga password-reset-sent: da retrodatare').toBe(1);
}

/** Il link dell'utente con expiresAt retrodatato dei minuti dati (00 §5). */
async function backdateLink(userId: string, minutes: number): Promise<void> {
  const result = await owner().query(
    `UPDATE public."verification" SET "expiresAt" = "expiresAt" - make_interval(mins => $2::int)
      WHERE "value" = $1 AND "identifier" LIKE 'reset-password-sha256:%'`,
    [userId, minutes],
  );
  expect(result.rowCount, 'riga del link da retrodatare').toBe(1);
}

let linkSent: Promise<Outcome> | undefined;

/**
 * La risposta a un utente con la password, che riceve il link: il termine di paragone delle risposte che non mandano
 * nulla, chiesto una volta per file.
 */
function linkSentResponse(): Promise<Outcome> {
  linkSent ??= (async () => {
    const user = await newUser('reset-riferimento');
    const outcome = await requestReset(user.email);
    expect(outcome.status, 'risposta a un utente con la password').toBe(200);
    expect(await queuedEmails(user.email, 'password-reset'), 'il link è partito').toHaveLength(1);
    return outcome;
  })();
  return linkSent;
}

describe('richiesta del link (/request-password-reset)', () => {
  it('ACC-013 00§4.3: a un utente con la password risponde 200 come a un’email sconosciuta e accoda una sola email password-reset, con il link http://app.localhost:3000/recupera-password/<token> solo nei segreti; la riga del link in verification ha l’hash reset-password-sha256: di reset-password:<token>, valore l’id dell’utente e 30 minuti di validità, il token non compare né in verification né in pgboss.job, e il link funziona', async () => {
    const user = await newUser('reset-link');
    const started = Date.now();
    const outcome = await requestReset(user.email);
    const ended = Date.now();
    expect(outcome.status).toBe(200);
    expect(await requestReset(unknownAddress()), 'la risposta per un’email sconosciuta').toEqual(outcome);

    const emails = await queuedEmails(user.email, 'password-reset');
    expect(emails, 'una sola email password-reset').toHaveLength(1);
    expect(emails[0]!.data, 'nessun dato in chiaro').toEqual({});
    expect(emails[0]!.secrets, 'solo il link, nei segreti').toEqual({ link: expect.stringMatching(LINK) });
    const token = tokenOf(emails[0]!);

    expect(
      (await verificationRowsOf(user.id)).map((row) => row.identifier).sort(),
      'le righe dell’utente: il link, come hash, e la riserva dell’invio',
    ).toEqual([storedIdentifier(token), reservationIdentifier(user.id)].sort());
    const [row] = await linkRowsOf(user.id);
    expect(row).toMatchObject({ identifier: storedIdentifier(token), value: user.id });
    const expiresAt = row!.expiresAt.getTime();
    expect(expiresAt, 'il link vale 30 minuti').toBeGreaterThanOrEqual(started + 30 * MINUTE_MS - 2_000);
    expect(expiresAt, 'il link vale 30 minuti').toBeLessThanOrEqual(ended + 30 * MINUTE_MS + 2_000);
    expect(await verificationRowsContaining(token), 'il token in chiaro non sta in verification').toBe(0);
    expect(await emailJobsContaining(token), 'il token in chiaro non sta in pgboss.job').toBe(0);

    const password = newPassword();
    expect((await resetPassword(token, password)).status, 'il link funziona').toBe(200);
    await signIn({ ...user, password });
  });

  it('ACC-013: la richiesta per un’email sconosciuta risponde come per un utente con la password e non accoda nulla', async () => {
    const reference = await linkSentResponse();
    const email = unknownAddress();
    expect(await requestReset(email)).toEqual(reference);
    expect(await queuedEmails(email), 'nessun lavoro email.send').toEqual([]);
  });

  it.each([
    {
      account: 'senza account credential',
      prepare: (userId: string) => owner().query('DELETE FROM public."account" WHERE "userId" = $1', [userId]),
    },
    {
      account: 'con la password NULL nella riga credential',
      prepare: (userId: string) =>
        owner().query(
          `UPDATE public."account" SET "password" = NULL WHERE "userId" = $1 AND "providerId" = 'credential'`,
          [userId],
        ),
    },
  ])(
    'ACC-013: un utente $account riceve la stessa risposta di un utente con la password, senza righe di verification con il suo id (né il link né la riserva password-reset-sent:) e senza lavori email.send',
    async ({ prepare }) => {
      const reference = await linkSentResponse();
      const user = await newUser('reset-senza-password');
      expect((await prepare(user.id)).rowCount, 'account preparato con il proprietario').toBe(1);
      expect(await requestReset(user.email)).toEqual(reference);
      expect(await verificationRowsOf(user.id), 'nessuna riga di verification con il suo id').toEqual([]);
      expect(await queuedEmails(user.email), 'nessun lavoro email.send').toEqual([]);
    },
  );

  it('ACC-013: due richieste per lo stesso utente da due IP diversi, a meno di 2 minuti l’una dall’altra, ricevono la stessa risposta e accodano un solo link; la riserva password-reset-sent:<id> vale 2 minuti e il link mandato resta valido', async () => {
    const user = await newUser('reset-due-ip');
    const first = await freshIp();
    const second = await freshIp();
    const started = Date.now();
    const one = await requestReset(user.email, first);
    const ended = Date.now();
    const two = await requestReset(user.email, second);
    expect(one.status).toBe(200);
    expect(two, 'la stessa risposta').toEqual(one);

    const tokens = await linkTokens(user);
    expect(tokens, 'un solo link').toHaveLength(1);
    expect((await linkRowsOf(user.id)).map((row) => row.identifier)).toEqual([storedIdentifier(tokens[0]!)]);
    const reservations = await reservationRowsOf(user.id);
    expect(reservations, 'una sola riserva').toHaveLength(1);
    expect(reservations[0]!.value).toBe(user.id);
    const expiresAt = reservations[0]!.expiresAt.getTime();
    expect(expiresAt, 'la riserva vale 2 minuti').toBeGreaterThanOrEqual(started + 2 * MINUTE_MS - 2_000);
    expect(expiresAt, 'la riserva vale 2 minuti').toBeLessThanOrEqual(ended + 2 * MINUTE_MS + 2_000);

    const password = newPassword();
    expect((await resetPassword(tokens[0]!, password)).status, 'il link mandato prima').toBe(200);
    await signIn({ ...user, password });
  });

  it('ACC-013: dieci richieste simultanee per lo stesso utente dall’IP esente ricevono la stessa risposta e accodano una sola email; dopo l’intervallo (riserva retrodatata) un’altra richiesta riceve la stessa risposta e accoda un link nuovo', async () => {
    const user = await newUser('reset-simultanee');
    const outcomes = await Promise.all(Array.from({ length: 10 }, () => requestReset(user.email)));
    expect(outcomes[0]!.status).toBe(200);
    for (const outcome of outcomes) expect(outcome, 'risposte identiche').toEqual(outcomes[0]);
    const tokens = await linkTokens(user);
    expect(tokens, 'una sola email password-reset').toHaveLength(1);
    expect(
      (await linkRowsOf(user.id)).map((row) => row.identifier),
      'un solo link',
    ).toEqual([storedIdentifier(tokens[0]!)]);
    expect(await reservationRowsOf(user.id), 'una sola riserva').toHaveLength(1);

    await backdateReservation(user.id);
    expect(await requestReset(user.email), 'dopo l’intervallo, la stessa risposta').toEqual(outcomes[0]);
    const after = await linkTokens(user);
    expect(after, 'una seconda email password-reset').toHaveLength(2);
    expect(after[1]).not.toBe(after[0]);
    expect(
      (await linkRowsOf(user.id)).map((row) => row.identifier).sort(),
      'i due link, entrambi ancora validi fino a un reset',
    ).toEqual(after.map((token) => storedIdentifier(token)).sort());
    const renewed = await reservationRowsOf(user.id);
    expect(renewed, 'una sola riserva').toHaveLength(1);
    expect(renewed[0]!.expiresAt.getTime(), 'la riserva nuova, ancora valida').toBeGreaterThan(Date.now());
  });

  it('ACC-013 00§4.3: solo i link di recupero si salvano come hash: accanto alla riga reset-password-sha256: restano in chiaro la riga 2fa-<id> della sessione provvisoria del TOTP (l’identificatore del cookie two_factor) con la sua riga 2fa-attempts-2fa-<id>, e la riga factor-enroll:<SHA-256 del token> del link di conferma del primo fattore', async () => {
    const withTotp = await newUser('chiaro-totp');
    await activateTotp(owner(), withTotp);
    const pending = await startTotpSignIn(withTotp);
    const identifier = pendingTotpIdentifier(pending.response);
    expect(identifier).toMatch(/^2fa-./);
    const token = await requestLink(withTotp);
    const identifiers = (await verificationRowsOf(withTotp.id)).map((row) => row.identifier);
    expect(identifiers, 'la sessione provvisoria del TOTP, in chiaro').toContain(identifier);
    expect(identifiers, 'il link, come hash').toContain(storedIdentifier(token));
    expect(await rowsWithIdentifier(`2fa-attempts-${identifier}`), 'i tentativi della sessione provvisoria').toBe(1);

    const enrolling = await newUser('chiaro-factor-enroll');
    const { cookie } = await signIn(enrolling);
    expect((await call('/factor-enroll/request', { cookie, body: {} })).status, 'factor-enroll/request').toBe(200);
    const [email] = await queuedEmails(enrolling.email, 'factor-enroll-confirm');
    const match = CONFIRM_LINK.exec(String(email?.secrets?.link));
    expect(match, 'il link di conferma').not.toBeNull();
    const confirmHash = createHash('sha256').update(match![1]!).digest('hex');
    expect(
      (await verificationRowsOf(enrolling.id)).map((row) => row.identifier),
      'il link di conferma, con il suo SHA-256 esadecimale in chiaro',
    ).toEqual([`factor-enroll:${confirmHash}`]);
  });
});

describe('uso del link (/reset-password)', () => {
  it('ACC-013: il link imposta la nuova password: il login con la nuova riesce e quello con la vecchia risponde 401; il registro di piattaforma ha password_reset con autore l’utente ed è accodata una sola email password-reset-done con la data e il link a /recupera-password', async () => {
    const user = await newUser('reset-effetti');
    const token = await requestLink(user);
    const password = newPassword();
    const started = Date.now();
    expect((await resetPassword(token, password)).status).toBe(200);

    const old = await call('/sign-in/email', {
      body: { email: user.email, password: user.password, rememberMe: true },
    });
    expect(await statusAndCode(old), 'login con la vecchia password').toEqual({
      status: 401,
      code: 'INVALID_EMAIL_OR_PASSWORD',
    });
    await signIn({ ...user, password });

    expect(await platformAudit(owner(), user.id, ['password_reset'])).toMatchObject([
      { action: 'password_reset', actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
    const done = await queuedEmails(user.email, 'password-reset-done');
    expect(done, 'una sola email password-reset-done').toHaveLength(1);
    expect(done[0]!.data).toEqual({ at: expect.any(String), recoveryUrl: RECOVERY_URL });
    expect(done[0]!.secrets, 'nessun segreto: l’email di conferma non porta link con token').toBeUndefined();
    const at = done[0]!.data.at as string;
    expect(new Date(at).toISOString(), 'data ISO').toBe(at);
    expect(new Date(at).getTime()).toBeGreaterThanOrEqual(started - 1_000);
    expect(new Date(at).getTime()).toBeLessThanOrEqual(Date.now() + 1_000);
  });

  it('ACC-013: il link usato due volte fallisce la seconda con 400 INVALID_TOKEN; la password resta quella della prima volta, con una sola riga password_reset e una sola email password-reset-done', async () => {
    const user = await newUser('reset-due-volte');
    const token = await requestLink(user);
    const first = newPassword();
    expect((await resetPassword(token, first)).status, 'primo uso').toBe(200);
    expect(await statusAndCode(await resetPassword(token, newPassword())), 'secondo uso').toEqual({
      status: 400,
      code: 'INVALID_TOKEN',
    });
    await signIn({ ...user, password: first });
    expect(await platformAudit(owner(), user.id, ['password_reset'])).toHaveLength(1);
    expect(await queuedEmails(user.email, 'password-reset-done')).toHaveLength(1);
  });

  it('ACC-013: il link con expiresAt retrodatato di 31 minuti è rifiutato con 400 INVALID_TOKEN, la password resta quella di prima e non ci sono password_reset né email password-reset-done', async () => {
    const user = await newUser('reset-scaduto');
    const token = await requestLink(user);
    await backdateLink(user.id, 31);
    expect(await statusAndCode(await resetPassword(token, newPassword()))).toEqual({
      status: 400,
      code: 'INVALID_TOKEN',
    });
    await signIn(user);
    expect(await platformAudit(owner(), user.id, ['password_reset'])).toEqual([]);
    expect(await queuedEmails(user.email, 'password-reset-done')).toEqual([]);
  });

  it('ACC-013: dopo il reset le sessioni aperte prima, su app e su admin, non valgono più: l’utente non ha più sessioni e get-session con i loro cookie non trova nessuno', async () => {
    const user = await newUser('reset-sessioni');
    const remembered = await signIn(user);
    const notRemembered = await signIn(user, { rememberMe: false });
    const onAdmin = await signIn(user, { host: ADMIN_HOST });
    expect(await sessionsOf(owner(), user.id)).toHaveLength(3);

    const token = await requestLink(user);
    expect((await resetPassword(token, newPassword())).status).toBe(200);
    expect(await sessionsOf(owner(), user.id), 'tutte le sessioni dell’utente sono revocate').toEqual([]);
    const opened = [
      { cookie: remembered.cookie, host: undefined },
      { cookie: notRemembered.cookie, host: undefined },
      { cookie: onAdmin.cookie, host: ADMIN_HOST },
    ];
    for (const { cookie, host } of opened) {
      const response = await call('/get-session', { host, cookie });
      expect(await bodyOf(response), `sessione aperta prima del reset su ${host ?? 'app'}`).toBeNull();
    }
  });

  it('ACC-013 00§4.3: come token, la parte dell’identificatore salvato dopo il prefisso e l’identificatore salvato intero ricevono 400 INVALID_TOKEN, la password non cambia, e il link vero funziona ancora', async () => {
    const user = await newUser('reset-token-salvato');
    const token = await requestLink(user);
    const [row] = await linkRowsOf(user.id);
    expect(row?.identifier, 'la riga del link').toBe(storedIdentifier(token));
    const stored = row!.identifier;
    const before = await passwordHashOf(user.id);

    const forged: [string, string][] = [
      ['la parte dopo il prefisso', stored.slice(RESET_PREFIX.length)],
      ['l’identificatore salvato intero', stored],
    ];
    for (const [label, value] of forged) {
      expect(await statusAndCode(await resetPassword(value, newPassword())), label).toEqual({
        status: 400,
        code: 'INVALID_TOKEN',
      });
    }
    expect(await passwordHashOf(user.id), 'la password non cambia').toBe(before);
    expect(await platformAudit(owner(), user.id, ['password_reset'])).toEqual([]);
    expect(await queuedEmails(user.email, 'password-reset-done')).toEqual([]);
    expect(
      (await linkRowsOf(user.id)).map((link) => link.identifier),
      'il link vero resta',
    ).toEqual([stored]);

    const password = newPassword();
    expect((await resetPassword(token, password)).status, 'il link vero').toBe(200);
    await signIn({ ...user, password });
  });

  it('ACC-013: dopo il reset un altro link dell’utente, chiesto prima, è rifiutato con 400 INVALID_TOKEN, e non resta nessun link dell’utente', async () => {
    const user = await newUser('reset-altro-link');
    const earlier = await requestLink(user);
    await backdateReservation(user.id);
    const later = await requestLink(user);
    expect(later).not.toBe(earlier);
    expect((await linkRowsOf(user.id)).map((row) => row.identifier).sort(), 'due link validi prima del reset').toEqual(
      [storedIdentifier(earlier), storedIdentifier(later)].sort(),
    );

    const password = newPassword();
    expect((await resetPassword(later, password)).status).toBe(200);
    expect(await linkRowsOf(user.id), 'nessun link dell’utente resta').toEqual([]);
    expect(await statusAndCode(await resetPassword(earlier, newPassword())), 'il link chiesto prima').toEqual({
      status: 400,
      code: 'INVALID_TOKEN',
    });
    await signIn({ ...user, password });
  });

  // Le regole di ACC-002 valgono anche per il recupero, e una password rifiutata non consuma il link: la pagina
  // /recupera-password/<token> mostra il messaggio e l'utente ne sceglie un'altra (nota (8)(e) del piano).
  it('ACC-013 ACC-002: con il link una password sotto i 10 caratteri (400 PASSWORD_TOO_SHORT) e una password trapelata (400 PASSWORD_COMPROMISED) sono rifiutate, la password non cambia, e lo stesso link imposta poi una password valida', async () => {
    const user = await newUser('reset-regole');
    const token = await requestLink(user);
    const before = await passwordHashOf(user.id);

    expect(await statusAndCode(await resetPassword(token, 'corta-123')), '9 caratteri').toEqual({
      status: 400,
      code: 'PASSWORD_TOO_SHORT',
    });
    stubPwnedServiceLeaking('password1234');
    expect(await statusAndCode(await resetPassword(token, 'password1234')), 'trapelata').toEqual({
      status: 400,
      code: 'PASSWORD_COMPROMISED',
    });
    expect(await passwordHashOf(user.id), 'la password non cambia').toBe(before);

    stubPwnedServiceClean();
    const password = newPassword();
    expect((await resetPassword(token, password)).status, 'lo stesso link, con una password valida').toBe(200);
    await signIn({ ...user, password });
  });
});

describe('sessioni provvisorie del TOTP', () => {
  it('ACC-013: una sessione provvisoria del TOTP aperta prima del reset non accetta più il codice giusto (401 INVALID_TWO_FACTOR_COOKIE, nessuna sessione) e la sua riga 2fa-* non esiste più; il reset non toglie il TOTP, che il login con la nuova password chiede ancora', async () => {
    const user = await newUser('reset-totp-provvisoria');
    const { secret } = await activateTotp(owner(), user);
    const pending = await startTotpSignIn(user);
    expect(
      (await pendingTotpRowsOf(user.id)).map((row) => row.identifier),
      'la sessione provvisoria',
    ).toEqual([pendingTotpIdentifier(pending.response)]);

    const token = await requestLink(user);
    const password = newPassword();
    expect((await resetPassword(token, password)).status).toBe(200);
    expect(await pendingTotpRowsOf(user.id), 'nessuna riga 2fa-* dell’utente').toEqual([]);
    const late = await call('/two-factor/verify-totp', { cookie: pending.cookie, body: { code: totpCode(secret) } });
    expect(await statusAndCode(late), 'il codice giusto dopo il reset').toEqual({
      status: 401,
      code: 'INVALID_TWO_FACTOR_COOKIE',
    });
    expect(await sessionsOf(owner(), user.id), 'nessuna sessione nata dal codice').toEqual([]);

    expect(await twoFactorEnabledOf(owner(), user.id), 'il TOTP resta attivo').toBe(true);
    await signInWithTotp({ ...user, password }, secret);
  });

  it('ACC-013: dopo un /change-password riuscito una sessione provvisoria del TOTP aperta prima non accetta più il codice giusto (401 INVALID_TWO_FACTOR_COOKIE) e la sua riga 2fa-* non esiste più; un /change-password con la password attuale sbagliata non la tocca', async () => {
    const user = await newUser('cambio-totp-provvisoria');
    const { secret } = await activateTotp(owner(), user);
    const { cookie } = await signInWithTotp(user, secret);
    const pending = await startTotpSignIn(user);
    const identifier = pendingTotpIdentifier(pending.response);
    expect(
      (await pendingTotpRowsOf(user.id)).map((row) => row.identifier),
      'la sessione provvisoria',
    ).toEqual([identifier]);

    const refused = await call('/change-password', {
      cookie,
      body: { currentPassword: 'una-password-sbagliata', newPassword: newPassword() },
    });
    expect(await statusAndCode(refused), 'password attuale sbagliata').toEqual({
      status: 400,
      code: 'INVALID_PASSWORD',
    });
    expect(
      (await pendingTotpRowsOf(user.id)).map((row) => row.identifier),
      'dopo un cambio non riuscito la riga resta',
    ).toEqual([identifier]);

    const changed = await call('/change-password', {
      cookie,
      body: { currentPassword: user.password, newPassword: newPassword() },
    });
    expect(changed.status, '/change-password').toBe(200);
    expect(await pendingTotpRowsOf(user.id), 'nessuna riga 2fa-* dell’utente').toEqual([]);
    const late = await call('/two-factor/verify-totp', { cookie: pending.cookie, body: { code: totpCode(secret) } });
    expect(await statusAndCode(late), 'il codice giusto dopo il cambio').toEqual({
      status: 401,
      code: 'INVALID_TWO_FACTOR_COOKIE',
    });
  });
});

// Il contatore per utente del secondo fattore lo azzerano solo una verifica riuscita e admin:reset-2fa (03 ACC-004,
// r. 25; r. 115: «il recupero della password non tocca la tabella»): un reset che lo azzerasse darebbe a chi controlla
// la casella email 5 tentativi nuovi a ogni link, invece di 30 in 24 ore.
describe('contatore per utente del secondo fattore', () => {
  it('ACC-004 ACC-013: il recupero della password e /change-password non toccano la riga di two_factor_failures: dopo il reset, con la riga a 30 tentativi, anche il codice giusto riceve ancora 429 TWO_FACTOR_LOCKED e la riga resta com’era', async () => {
    const user = await newUser('reset-contatore');
    const { secret } = await activateTotp(owner(), user);
    await setTwoFactorFailures(user.id, {
      count: 30,
      windowStartSecondsAgo: 3600,
      lastFailureSecondsAgo: 120,
      alerted: true,
    });
    const before = await twoFactorFailuresOf(user.id);
    expect(before, 'la riga del contatore').toMatchObject({ count: 30 });
    const token = await requestLink(user);
    const password = newPassword();
    expect((await resetPassword(token, password)).status, 'il reset').toBe(200);
    expect(await twoFactorFailuresOf(user.id), 'la riga dopo il reset').toEqual(before);
    const pending = await startTotpSignIn({ ...user, password });
    const locked = await call('/two-factor/verify-totp', { cookie: pending.cookie, body: { code: totpCode(secret) } });
    expect(await statusAndCode(locked), 'il codice giusto con la riga a 30 tentativi').toEqual({
      status: 429,
      code: 'TWO_FACTOR_LOCKED',
    });
    expect(cookiePair(locked, COOKIE.session), 'nessuna sessione').toBeUndefined();
    expect(await twoFactorFailuresOf(user.id), 'la riga dopo il rifiuto').toEqual(before);

    // Il cambio della password, da una sessione password_totp: la riga si scrive dopo la verifica riuscita, che la
    // cancellerebbe.
    const other = await newUser('cambio-contatore');
    const { cookie } = await activateTotp(owner(), other);
    await setTwoFactorFailures(other.id, { count: 7, windowStartSecondsAgo: 3600, lastFailureSecondsAgo: 120 });
    const beforeChange = await twoFactorFailuresOf(other.id);
    const changed = await call('/change-password', {
      cookie,
      body: { currentPassword: other.password, newPassword: newPassword() },
    });
    expect(changed.status, '/change-password').toBe(200);
    expect(await twoFactorFailuresOf(other.id), 'la riga dopo il cambio').toEqual(beforeChange);
  });
});

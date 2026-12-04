import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashPassword } from 'better-auth/crypto';
import { Client } from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAdminReset2faCommand } from '@/cli/commands/admin-reset-2fa';
import { type CliCommand, type CliIo, runCli } from '@/cli/run';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { cookiePair, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  activateTotp,
  type AuditRow,
  bodyOf,
  call,
  COOKIE,
  deleteLoginFailures,
  deleteQueuedEmails,
  expireResetLock,
  insertPasskey,
  makePlatformAdmin,
  type PasskeyRow,
  passkeysOf,
  platformActions,
  platformAudit,
  queuedEmails,
  recoveryPhoneOf,
  RESET_LOCK_PREFIX,
  resetLockRows,
  type SessionRow,
  sessionOf,
  sessionsOf,
  setRecoveryPhone,
  setTwoFactorFailures,
  signIn,
  signInWithTotp,
  startTotpSignIn,
  statusAndCode,
  twoFactorEnabledOf,
  type TwoFactorFailureRow,
  twoFactorFailuresOf,
  type TwoFactorRow,
  twoFactorRowsOf,
  type VerificationRow,
  verificationRowsOf,
} from '../../fixtures/auth-flows';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import { pgFailure } from '../../fixtures/db-failure';
import { type TestEnv, validCliEnv } from '../../fixtures/env';
import { totpCode } from '../../fixtures/totp';

// Il comando admin:reset-2fa (03 ACC-014, r. 79-80, §Comando `admin:reset-2fa`, r. 182-183; OPS-020; ACC-T04b, note
// (8), (10) e (12) del piano, e note (f) e (h) di ACC-T04 nella riga di ACC-T04b). Il comando si esegue in due modi:
// - come processo figlio, come il CLI vero: `node --import tsx src/cli.ts admin:reset-2fa …` con spawnSync e il solo
//   ambiente del CLI (validCliEnv() e l'indirizzo del proprietario dei test), senza DATABASE_URL né BETTER_AUTH_SECRET:
//   la riga two_factor_reset si scrive con audit_platform nella transazione del proprietario, e un test nello stesso
//   processo, dove il setup copia DATABASE_URL, nasconderebbe l'errore (nota (f)). Ogni esecuzione sta in un `it` suo,
//   con un timeout di 40 secondi (l'attesa del comando è di 10), e controlla il codice d'uscita, il testo stampato e
//   che stderr non abbia «rifiutato», «Comando sconosciuto» né «non ancora disponibile». Le reimpostazioni riuscite
//   controllano che il blocco, rinnovato al commit dopo l'attesa vera del comando (DRAIN_MS, 10 secondi), scada non
//   prima dell'avvio più DRAIN_MS e 2 minuti, meno un secondo; la principale misura anche la durata del comando, almeno
//   DRAIN_MS (non è un'attesa del test);
// - nello stesso processo, con createAdminReset2faCommand({ wait, hash }) eseguito da runCli come fa il CLI (un errore
//   del comando diventa il codice 1 con il suo messaggio): con un'attesa nulla, oppure con un'attesa che il test tiene
//   ferma per controllare il blocco mentre il comando aspetta e per cambiarne la riga con il proprietario (cancellata,
//   scaduta, valida 4,5 secondi o 60 secondi), e con una funzione di hash che registra le chiamate al vero
//   hashPassword di better-auth/crypto (nessun vi.mock, che toccherebbe anche gli utenti di prova del file).
// Il comando scrive e committa la riga `account-reset-lock:<id>` di verification (value = id, valida 2 minuti), aspetta,
// poi in una transazione con SET LOCAL lock_timeout = '30s' controlla che la riga sia ancora valida, toglie TOTP,
// codici di recupero e passkey, mette twoFactorEnabled = false e updatedAt = now(), rende inutilizzabile la password
// (hash di una password casuale, solo se ce n'è una), cancella le righe di verification dell'utente con prefisso
// trust-device-, 2fa-, factor-enroll:, reset-password-sha256: e password-reset-sent: (le 2fa-attempts-, che hanno il
// contatore come valore, restano), le sue sessioni (senza righe session_revoked) e la sua riga di two_factor_failures,
// scrive two_factor_reset, l'unica riga di registro del comando, con after esattamente { reason }, e come ultima
// istruzione rinnova il blocco come quarantena di 2 minuti dal commit, se vale ancora più di 5 secondi. Ogni uscita
// con 1 di quel passo (riga del blocco mancante o scaduta al primo controllo, valida meno di 5 secondi al rinnovo,
// errore della transazione) cancella il blocco, lascia tutto com'era e scrive su stderr un messaggio che dice di
// rilanciare il comando, senza email, id, motivo né hash (nota (8) del piano). Non accoda email: stampa il testo da
// mandare, variante (a) per chi ha una password e non è amministratore della piattaforma (con la conferma del link
// del primo fattore, mai admin:grant), variante (b) per un amministratore. Codici d'uscita: 0 riuscito, 1 email
// sconosciuta o errore, 2 uso sbagliato, 3 utente senza password che non è amministratore. `--lookup` stampa il numero
// di recupero intero (o «nessun numero»), se c'è una password e se l'utente è amministratore, e non cambia nulla,
// anche per l'utente senza password e non amministratore, che la reimpostazione rifiuterebbe con 3.
// Il tempo si sposta cambiando la riga del blocco con il proprietario (expireResetLock, o un UPDATE mentre il comando
// aspetta, 00 §5), mai aspettando. Il servizio delle password trapelate è simulato con vi.stubGlobal, come in
// password-reset.test.ts; lo interroga solo l'involucro dell'hash di pwnedCheck, quindi un /change-password fermato
// dall'hook prima dell'endpoint non lo chiama. Le richieste senza x-forwarded-for vengono dall'IP esente 127.0.0.1. Le
// email si leggono dalla coda (lavori email.send). Alla fine il file cancella le email, le righe di login_failures, le
// righe 2fa-attempts- e gli utenti che ha creato.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
/** Le righe 2fa-attempts-<id> delle sessioni provvisorie del TOTP aperte dal file: il loro valore è un contatore. */
const attemptIdentifiers: string[] = [];

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const COMMAND = 'admin:reset-2fa';
/** Il limite di un'esecuzione del comando come processo figlio (nota (12) del piano). */
const CHILD_TIMEOUT_MS = 40_000;
/** I test con un processo figlio: più del limite dell'esecuzione, che dura almeno i 10 secondi dell'attesa. */
const CHILD_TEST_TIMEOUT_MS = 90_000;
/**
 * L'attesa del passo (ii) del comando vero, platform.twoFactorReset.drainSeconds: 10 secondi (03 r. 79 e r. 183,
 * nota (8)(ii) del piano). Scritta qui per intero, come oracolo indipendente: il valore della configurazione lo prova
 * il test unitario (tests/unit/cli/admin-reset-2fa.test.ts), e platform.twoFactorReset qui non si legge.
 */
const DRAIN_MS = 10_000;
/** La validità del blocco e della quarantena: 2 minuti (03 r. 183), con un margine per il tempo dei passi. */
const LOCK_MS = 2 * 60_000;
const LOCK_TOLERANCE_MS = 20_000;
const REASON = 'Richiamata al numero di recupero il 4/12/2026 alle 10:30, utente confermato';
const OTHER_REASON = 'Videochiamata con documento mostrato il 4/12/2026 alle 11:00';
/** Un motivo di 19 caratteri dopo trim, con spazi intorno (23 prima). */
const SHORT_REASON = '  Verifica fatta oggi  ';
const PHONE = '+393331234567';
const OTHER_PHONE = '+390612345678';
const RECOVERY_URL = 'http://app.localhost:3000/recupera-password';
const RESET_LINK = /^http:\/\/app\.localhost:3000\/recupera-password\/([A-Za-z0-9_-]+)$/;
const CONFIRM_LINK = /^http:\/\/app\.localhost:3000\/sicurezza\/conferma\/([A-Za-z0-9_-]{43})$/;
/** L'hash di hashPassword di better-auth/crypto: sale di 16 byte e chiave di 64 byte, esadecimali, `sale:chiave`. */
const HASH_FORMAT = /^[0-9a-f]{32}:[0-9a-f]{128}$/;
/** L'aggiornamento della riga di account (SQL scritto a mano o di drizzle). */
const ACCOUNT_UPDATE = /\bupdate\s+(?:"?public"?\s*\.\s*)?"?account"?\s+set\b/i;
/** I prefissi delle righe di verification dell'utente che la reimpostazione cancella (03 r. 79 e r. 183). */
const CLEARED_PREFIXES = ['trust-device-', '2fa-', 'factor-enroll:', 'reset-password-sha256:', 'password-reset-sent:'];
/** I testi di runCli e dei segnaposto che non devono comparire negli esiti attesi. */
const NOT_EXPECTED = ['rifiutato', 'Comando sconosciuto', 'non ancora disponibile'];
const IN_PROGRESS = { status: 409, code: 'ACCOUNT_RESET_IN_PROGRESS' };
const WRONG_PASSWORD = { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' };

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

/**
 * Il servizio delle password trapelate simulato: nessuna corrispondenza, così una password nuova è accettata.
 * Restituisce lo stub, per controllare se il servizio è stato interrogato.
 */
function stubPwnedServiceClean() {
  const service = vi.fn(async () => new Response('0000000000000000000000000000000000A:1\r\n', { status: 200 }));
  vi.stubGlobal('fetch', service);
  return service;
}

/** Lo stub del servizio delle password trapelate del test in corso, messo da beforeEach. */
let pwnedService: ReturnType<typeof stubPwnedServiceClean>;

beforeEach(() => {
  pwnedService = stubPwnedServiceClean();
});

afterEach(() => {
  vi.unstubAllGlobals();
  // Anche dopo un test interrotto: nessuno spy di pg.Client.prototype.query resta al test successivo.
  vi.restoreAllMocks();
});

afterAll(async () => {
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await deleteLoginFailures(createdUsers.map((user) => user.email));
  if (attemptIdentifiers.length > 0) {
    await owner().query('DELETE FROM public."verification" WHERE "identifier" = ANY($1::text[])', [attemptIdentifiers]);
  }
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

const newPassword = () => `nuova-${randomUUID()}`;

// --- Righe e stato dell'utente, letti con il proprietario ---

/** Scrive una riga di verification con il proprietario, valida per i secondi dati. */
async function insertVerification(identifier: string, value: string, validForSeconds: number): Promise<void> {
  await owner().query(
    `INSERT INTO public."verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now() + make_interval(secs => $4::double precision), now(), now())`,
    [randomUUID(), identifier, value, validForSeconds],
  );
}

/** Le righe di verification con esattamente l'identificatore dato. */
async function rowsWithIdentifier(identifier: string): Promise<VerificationRow[]> {
  const result = await owner().query<VerificationRow>(
    `SELECT "identifier", "value", "expiresAt" FROM public."verification" WHERE "identifier" = $1`,
    [identifier],
  );
  return result.rows;
}

/** Le righe 2fa-attempts- delle sessioni provvisorie del TOTP dell'utente (righe 2fa-<id> con value = id). */
async function attemptRowsOf(userId: string): Promise<VerificationRow[]> {
  const result = await owner().query<VerificationRow>(
    `SELECT a."identifier", a."value", a."expiresAt"
       FROM public."verification" AS p
       JOIN public."verification" AS a ON a."identifier" = '2fa-attempts-' || p."identifier"
      WHERE p."value" = $1 AND p."identifier" LIKE '2fa-%'
      ORDER BY a."identifier"`,
    [userId],
  );
  return result.rows;
}

interface AccountRow {
  providerId: string;
  password: string | null;
}

/** Gli account dell'utente, con l'hash della password. */
async function accountsOf(userId: string): Promise<AccountRow[]> {
  const result = await owner().query<AccountRow>(
    'SELECT "providerId", "password" FROM public."account" WHERE "userId" = $1 ORDER BY "providerId", "id"',
    [userId],
  );
  return result.rows;
}

/** L'hash della password dell'account credential dell'utente. */
async function passwordHashOf(userId: string): Promise<string | null> {
  const result = await owner().query<{ password: string | null }>(
    `SELECT "password" FROM public."account" WHERE "userId" = $1 AND "providerId" = 'credential'`,
    [userId],
  );
  return result.rows[0]?.password ?? null;
}

/** user."updatedAt" dell'utente, letto con il proprietario. */
async function userUpdatedAtOf(userId: string): Promise<Date> {
  const result = await owner().query<{ updatedAt: Date }>('SELECT "updatedAt" FROM public."user" WHERE "id" = $1', [
    userId,
  ]);
  expect(result.rows, 'la riga di user').toHaveLength(1);
  return result.rows[0]!.updatedAt;
}

/** Le righe session_revoked del registro per le sessioni date, chiunque ne sia l'autore (OPS-020). */
async function sessionRevokedCount(sessionIds: readonly string[]): Promise<number> {
  const result = await owner().query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.audit_log WHERE action = 'session_revoked' AND object_id = ANY($1::text[])`,
    [sessionIds],
  );
  return result.rows[0]!.n;
}

/** Toglie la password dell'account credential dell'utente con il proprietario (la riga resta, con NULL). */
async function removePassword(userId: string): Promise<void> {
  const result = await owner().query(
    `UPDATE public."account" SET "password" = NULL WHERE "userId" = $1 AND "providerId" = 'credential'`,
    [userId],
  );
  expect(result.rowCount, 'password tolta con il proprietario').toBe(1);
}

/** IP e user-agent delle righe di registro di piattaforma dell'utente con l'azione data. */
async function auditMetaOf(
  userId: string,
  action: string,
): Promise<{ ip: string | null; user_agent: string | null }[]> {
  const result = await owner().query<{ ip: string | null; user_agent: string | null }>(
    `SELECT host(ip) AS ip, user_agent FROM public.audit_log
      WHERE shop_id IS NULL AND actor_user_id = $1 AND action = $2`,
    [userId, action],
  );
  return result.rows;
}

/** Tutto ciò che la reimpostazione tocca, per controllare che un comando rifiutato non cambi nulla. */
interface UserState {
  verification: VerificationRow[];
  attempts: VerificationRow[];
  sessions: SessionRow[];
  passkeys: PasskeyRow[];
  twoFactor: TwoFactorRow[];
  twoFactorEnabled: boolean | null;
  twoFactorFailures: TwoFactorFailureRow | undefined;
  accounts: AccountRow[];
  audit: AuditRow[];
}

async function stateOf(userId: string): Promise<UserState> {
  return {
    verification: await verificationRowsOf(userId),
    attempts: await attemptRowsOf(userId),
    sessions: await sessionsOf(owner(), userId),
    passkeys: await passkeysOf(owner(), userId),
    twoFactor: await twoFactorRowsOf(owner(), userId),
    twoFactorEnabled: await twoFactorEnabledOf(owner(), userId),
    twoFactorFailures: await twoFactorFailuresOf(userId),
    accounts: await accountsOf(userId),
    audit: await platformAudit(owner(), userId),
  };
}

// --- Percorsi di Better Auth ---

/** /sign-in/email con la password data, senza cookie. */
function passwordLogin(user: TestUser, password: string): Promise<Response> {
  return call('/sign-in/email', { body: { email: user.email, password, rememberMe: true } });
}

/** POST /reset-password { token, newPassword }, senza sessione. */
function resetPassword(token: string, password: string): Promise<Response> {
  return call('/reset-password', { body: { token, newPassword: password } });
}

/** Le opzioni di registrazione della passkey con la sessione del cookie. */
function registerOptions(cookie: string): Promise<Response> {
  return call('/passkey/generate-register-options', { cookie, method: 'GET' });
}

/** Chiede un link di recupero per l'utente (risposta 200, un'email password-reset in più) e ne restituisce il token. */
async function requestResetLink(user: TestUser): Promise<string> {
  const before = (await queuedEmails(user.email, 'password-reset')).length;
  const response = await call('/request-password-reset', { body: { email: user.email } });
  expect(response.status, '/request-password-reset').toBe(200);
  const emails = await queuedEmails(user.email, 'password-reset');
  expect(emails, 'un’email password-reset in più').toHaveLength(before + 1);
  const link = emails.at(-1)!.secrets?.link;
  const match = RESET_LINK.exec(String(link));
  expect(match, `forma del link: ${String(link)}`).not.toBeNull();
  return match![1]!;
}

/** Chiede il link di conferma del primo fattore con la sessione del cookie, lo legge dalla coda e lo conferma. */
async function confirmFirstFactor(user: TestUser, cookie: string): Promise<void> {
  expect((await call('/factor-enroll/request', { cookie, body: {} })).status, '/factor-enroll/request').toBe(200);
  const emails = await queuedEmails(user.email, 'factor-enroll-confirm');
  expect(emails, 'un’email factor-enroll-confirm').toHaveLength(1);
  const link = emails[0]!.secrets?.link;
  const match = CONFIRM_LINK.exec(String(link));
  expect(match, `forma del link di conferma: ${String(link)}`).not.toBeNull();
  const confirmed = await call('/factor-enroll/confirm', { cookie, body: { token: match![1]! } });
  expect(confirmed.status, '/factor-enroll/confirm').toBe(200);
}

/** L'identificatore della sessione provvisoria del TOTP: il valore del cookie firmato two_factor, senza la firma. */
function pendingTotpIdentifier(response: Response): string {
  const pair = cookiePair(response, COOKIE.twoFactor);
  expect(pair, `cookie ${COOKIE.twoFactor}`).toBeDefined();
  const signed = decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1));
  return signed.slice(0, signed.lastIndexOf('.'));
}

/** Il primo passo del login con il TOTP, con la riga 2fa-attempts- registrata per la pulizia. */
async function pendingTotpSignIn(user: TestUser): Promise<{ cookie: string; identifier: string }> {
  const pending = await startTotpSignIn(user);
  const identifier = pendingTotpIdentifier(pending.response);
  attemptIdentifiers.push(`2fa-attempts-${identifier}`);
  return { cookie: pending.cookie, identifier };
}

// --- Utenti con tutte le righe che la reimpostazione tocca (03, nota (12) del piano) ---

interface PreparedUser {
  user: TestUser;
  /** L'identificatore della sessione provvisoria del TOTP aperta per ultima (riga 2fa-<20 caratteri>). */
  pendingIdentifier: string;
  /** Il token del link di recupero chiesto prima del comando. */
  resetToken: string;
}

/**
 * Un utente con il TOTP attivo, una passkey, tre sessioni (quella dell'attivazione e due login), una riga di
 * two_factor_failures, un link di recupero chiesto con /request-password-reset (righe reset-password-sha256: e
 * password-reset-sent:), una sessione provvisoria del TOTP (righe 2fa-<20 caratteri> e 2fa-attempts-2fa-…, con valore
 * il contatore) e, scritte dal proprietario, una riga trust-device- (che nel progetto non nasce mai, perché trustDevice
 * è rifiutato) e una factor-enroll: (il link di conferma del primo fattore, che a chi ha già un fattore non si manda).
 */
async function prepareUser(label: string): Promise<PreparedUser> {
  const user = await newUser(label);
  const { secret } = await activateTotp(owner(), user);
  await insertPasskey(owner(), user.id);
  await signInWithTotp(user, secret);
  await signInWithTotp(user, secret);
  // Dopo i login: una verifica riuscita cancella la riga del contatore.
  await setTwoFactorFailures(user.id, { count: 3, windowStartSecondsAgo: 600, lastFailureSecondsAgo: 120 });
  const resetToken = await requestResetLink(user);
  const { identifier } = await pendingTotpSignIn(user);
  await insertVerification(`trust-device-${randomBytes(24).toString('base64url')}`, user.id, 30 * 24 * 60 * 60);
  await insertVerification(`factor-enroll:${randomBytes(32).toString('hex')}`, user.id, 15 * 60);
  return { user, pendingIdentifier: identifier, resetToken };
}

/** Le righe preparate ci sono tutte, prima del comando. */
async function expectPreparedRows({ user, pendingIdentifier }: PreparedUser): Promise<void> {
  const identifiers = (await verificationRowsOf(user.id)).map((row) => row.identifier);
  expect(
    identifiers.filter((identifier) => /^trust-device-[A-Za-z0-9_-]{32}$/.test(identifier)),
    'una riga trust-device-<32 caratteri>',
  ).toHaveLength(1);
  expect(pendingIdentifier, 'la sessione provvisoria del TOTP').toMatch(/^2fa-[A-Za-z0-9_-]{20}$/);
  expect(
    identifiers.filter((identifier) => identifier.startsWith('2fa-')),
    'la sola riga 2fa-<20 caratteri> della sessione provvisoria',
  ).toEqual([pendingIdentifier]);
  expect(
    identifiers.filter((identifier) => /^factor-enroll:[0-9a-f]{64}$/.test(identifier)),
    'una riga factor-enroll:<hash>',
  ).toHaveLength(1);
  expect(
    identifiers.filter((identifier) => /^reset-password-sha256:[A-Za-z0-9_-]+$/.test(identifier)),
    'il link di recupero, come hash',
  ).toHaveLength(1);
  expect(identifiers, 'la riserva dell’invio del link').toContain(`password-reset-sent:${user.id}`);
  expect(
    await rowsWithIdentifier(`2fa-attempts-${pendingIdentifier}`),
    'la riga 2fa-attempts- della sessione provvisoria, con il contatore come valore',
  ).toMatchObject([{ value: '0' }]);
  expect((await sessionsOf(owner(), user.id)).length, 'almeno due sessioni').toBeGreaterThanOrEqual(2);
  expect(await passkeysOf(owner(), user.id), 'una passkey').toHaveLength(1);
  expect(await twoFactorRowsOf(owner(), user.id), 'una riga di twoFactor').toHaveLength(1);
  expect(await twoFactorEnabledOf(owner(), user.id), 'il TOTP attivo').toBe(true);
  expect(await twoFactorFailuresOf(user.id), 'la riga di two_factor_failures').toMatchObject({ count: 3 });
  expect(await resetLockRows(user.id), 'nessun blocco prima del comando').toEqual([]);
}

// --- Esiti del comando ---

/** La riga di blocco dell'utente, una sola, con value = id e scadenza a circa 2 minuti da adesso (03 r. 183). */
async function expectLockForAboutTwoMinutes(userId: string): Promise<void> {
  const locks = await resetLockRows(userId);
  expect(locks, 'una sola riga account-reset-lock: dell’utente').toHaveLength(1);
  expect(locks[0]!.value, 'value = id dell’utente').toBe(userId);
  const remaining = locks[0]!.expiresAt.getTime() - Date.now();
  expect(
    Math.abs(remaining - LOCK_MS),
    `il blocco scade fra ${Math.round(remaining / 1000)} secondi: circa 2 minuti`,
  ).toBeLessThanOrEqual(LOCK_TOLERANCE_MS);
}

/**
 * Dopo una reimpostazione riuscita come processo figlio, lanciata all'istante `started`: il blocco è stato rinnovato
 * al commit, dopo l'attesa vera, quindi scade non prima di `started` più i 10 secondi dell'attesa e i 2 minuti della
 * quarantena, meno un secondo di margine fra l'orologio del database e quello del test (nota (8)(ii) e (iii) del
 * piano). Senza il rinnovo, o senza l'attesa, scadrebbe a circa `started` più 2 minuti.
 */
async function expectLockRenewedAfterDrain(userId: string, started: number): Promise<void> {
  const locks = await resetLockRows(userId);
  expect(locks, 'una sola riga account-reset-lock: dell’utente').toHaveLength(1);
  const earliest = started + DRAIN_MS + LOCK_MS - 1_000;
  expect(
    locks[0]!.expiresAt.getTime(),
    `il blocco rinnovato dopo l’attesa scade non prima di ${new Date(earliest).toISOString()}`,
  ).toBeGreaterThanOrEqual(earliest);
}

/** L'uscita di un comando non riuscito non contiene email, id, motivo, né gli hash dati o le loro parti (00 §4.2). */
function expectOutputWithoutSecrets(output: string, user: TestUser, hashes: readonly string[]): void {
  expect(output.toLowerCase(), 'nessuna email').not.toContain(user.email.toLowerCase());
  expect(output, 'nessun id').not.toContain(user.id);
  expect(output, 'nessun motivo').not.toContain(REASON);
  for (const secret of hashes.flatMap((value) => [value, ...value.split(':')])) {
    expect(output, 'nessun hash né parti di hash').not.toContain(secret);
  }
}

/** Una sola riga two_factor_reset, con autore e oggetto l'utente e after esattamente { reason } (03 r. 183). */
async function expectResetAudit(userId: string, reason: string): Promise<void> {
  const rows = await platformAudit(owner(), userId, ['two_factor_reset']);
  expect(rows, 'una sola riga two_factor_reset').toHaveLength(1);
  expect(rows[0]).toMatchObject({
    action: 'two_factor_reset',
    actor_type: 'user',
    actor_user_id: userId,
    object_type: 'user',
    object_id: userId,
    shop_id: null,
    before: null,
  });
  expect(rows[0]!.after, 'after è esattamente { reason }').toEqual({ reason });
}

/** Variante (a) del testo dell'email (nota (8) del piano): utente con una password, non amministratore. */
function expectUserVariant(stdout: string): void {
  expect(stdout, 'variante (a): il recupero della password').toContain('Password dimenticata?');
  expect(stdout, 'variante (a): il link del recupero').toContain(RECOVERY_URL);
  // Poi l'accesso e la conferma del link del primo fattore (03 r. 183, ACC-008): «conferm…» e «link» in una frase.
  expect(stdout, 'variante (a): poi la conferma del link del primo fattore (ACC-008)').toMatch(
    /conferm[^.]*link|link[^.]*conferm/i,
  );
  expect(stdout.toLowerCase(), 'la quarantena').toContain('fra qualche minuto');
  expect(stdout.toLowerCase(), 'l’assistenza').toContain('assistenza');
  // Nota (8) del piano: il riassunto per l'operatore e il testo dell'email nominano admin:grant solo per un
  // amministratore della piattaforma, quindi nessuna parte dello stdout della variante (a) lo contiene.
  expect(stdout, 'la variante (a) non è quella degli amministratori').not.toContain('admin:grant');
}

/** Variante (b): amministratore della piattaforma; la riga del recupero per app solo se ha una password. */
function expectAdminVariant(stdout: string, { hasPassword }: { hasPassword: boolean }): void {
  expect(stdout, 'variante (b): il link della passkey del pannello con admin:grant').toContain('admin:grant');
  expect(stdout.toLowerCase(), 'la quarantena').toContain('fra qualche minuto');
  expect(stdout.toLowerCase(), 'l’assistenza').toContain('assistenza');
  if (hasPassword) {
    expect(stdout, 'variante (b) con una password: il recupero per app').toContain('Password dimenticata?');
  } else {
    expect(stdout, 'variante (b) senza password: niente recupero').not.toContain('Password dimenticata?');
  }
}

/** Il testo di --lookup: il numero intero o «nessun numero», poi la password, poi il ruolo, in quest'ordine. */
function expectLookup(stdout: string, expected: { phone: string | null; password: boolean; admin: boolean }): void {
  const phoneAt = expected.phone === null ? stdout.indexOf('nessun numero') : stdout.indexOf(expected.phone);
  expect(phoneAt, `il numero: ${expected.phone ?? '«nessun numero»'}`).toBeGreaterThanOrEqual(0);
  const yesNo = (value: boolean) => (value ? 'sì' : 'no');
  const passwordLine = `password: ${yesNo(expected.password)}`;
  const adminLine = `amministratore della piattaforma: ${yesNo(expected.admin)}`;
  const passwordAt = stdout.indexOf(passwordLine);
  const adminAt = stdout.indexOf(adminLine);
  expect(passwordAt, `«${passwordLine}» dopo il numero`).toBeGreaterThan(phoneAt);
  expect(adminAt, `«${adminLine}» dopo la password`).toBeGreaterThan(passwordAt);
  expect(stdout).not.toContain(`password: ${yesNo(!expected.password)}`);
  expect(stdout).not.toContain(`amministratore della piattaforma: ${yesNo(!expected.admin)}`);
}

// --- Il comando come processo figlio, con il solo ambiente del CLI ---

/** L'ambiente del CLI: validCliEnv() con l'indirizzo del proprietario dei test, nient'altro. */
function cliEnv(): TestEnv {
  return { ...validCliEnv(), DATABASE_OWNER_URL: testDatabaseUrl('owner') };
}

interface ChildRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** `node --import tsx src/cli.ts admin:reset-2fa <argomenti>` dalla cartella del progetto, come `pnpm cli`. */
function runChild(args: readonly string[]): ChildRun {
  const env = cliEnv();
  expect(env, 'il CLI vero non ha DATABASE_URL').not.toHaveProperty('DATABASE_URL');
  expect(env, 'né BETTER_AUTH_SECRET').not.toHaveProperty('BETTER_AUTH_SECRET');
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', COMMAND, ...args], {
    cwd: ROOT,
    // Solo le variabili del CLI, nessuna ereditata dai test.
    env: env as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: CHILD_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  expect(result.signal, `il comando è stato interrotto; stderr: ${result.stderr}`).toBeNull();
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Il codice d'uscita atteso, e nessun testo dei rifiuti di runCli o dei segnaposto. */
function expectExit(run: ChildRun, code: number): void {
  expect(run.status, `codice d’uscita\n--- stdout ---\n${run.stdout}\n--- stderr ---\n${run.stderr}`).toBe(code);
  for (const text of NOT_EXPECTED) expect(run.stderr, `stderr senza «${text}»`).not.toContain(text);
}

// --- Il comando nello stesso processo ---

/** Uscite in memoria del CLI. */
function memoryIo() {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  return { io, out: () => out.join('\n'), err: () => err.join('\n') };
}

interface InProcessRun {
  exit: Promise<number>;
  out: () => string;
  err: () => string;
}

/**
 * Esegue il comando con runCli, come il CLI: l'ambiente del CLI validato da parseCliEnv, poi
 * command.run({ name: 'admin:reset-2fa', args, env, io }) con le uscite in memoria.
 */
function startInProcess(command: CliCommand, args: readonly string[]): InProcessRun {
  const memory = memoryIo();
  const exit = runCli([COMMAND, ...args], cliEnv(), { [COMMAND]: command }, memory.io);
  return { exit, out: memory.out, err: memory.err };
}

/** Un'attesa che il test tiene ferma: segnala quando il comando la raggiunge e finisce quando il test la rilascia. */
function heldWait() {
  let reach!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const wait = vi.fn(() => {
    reach();
    return released;
  });
  return { wait, reached, release };
}

/** Aspetta che il comando arrivi all'attesa; se esce prima, il test fallisce subito, senza aspettare il timeout. */
async function untilWaiting(hold: ReturnType<typeof heldWait>, run: InProcessRun): Promise<void> {
  await Promise.race([
    hold.reached,
    run.exit.then((code) => {
      throw new Error(`il comando è uscito con ${code} prima dell’attesa: ${run.err()}`);
    }),
  ]);
}

/** Una funzione di hash per il costruttore: chiama il vero hashPassword e registra gli hash che restituisce. */
function recordingHash() {
  const hashes: string[] = [];
  const hash = vi.fn(async (password: string) => {
    const stored = await hashPassword(password);
    hashes.push(stored);
    return stored;
  });
  return { hash, hashes };
}

interface LockChange {
  /** Il cambio, nel nome del test: al più 40 caratteri, perché Vitest accorcia i valori più lunghi. */
  change: string;
  /** L'etichetta dell'utente del caso. */
  label: string;
  /** La scrittura del proprietario sulla riga del blocco, con l'identificatore come $1 (00 §5). */
  sql: string;
}

/**
 * I cambi della riga del blocco che il proprietario fa mentre il comando aspetta, uno per ramo dei due controlli del
 * passo (iii) (03 r. 183, nota (8)(iii) del piano): la riga cancellata o scaduta non passa il primo controllo
 * (SELECT … FOR UPDATE con "expiresAt" > clock_timestamp()); la riga valida per 4,5 secondi lo passa, ma non il rinnovo
 * finale, che la vuole valida per più di 5 secondi.
 */
const LOCK_CHANGES_DURING_WAIT: readonly LockChange[] = [
  {
    change: 'la riga del blocco è cancellata',
    label: 'attesa-blocco-tolto',
    sql: 'DELETE FROM public."verification" WHERE "identifier" = $1',
  },
  {
    change: 'la riga del blocco è scaduta',
    label: 'attesa-blocco-scaduto',
    sql: `UPDATE public."verification" SET "expiresAt" = now() - interval '1 second' WHERE "identifier" = $1`,
  },
  {
    change: 'la riga del blocco vale 4,5 secondi',
    label: 'attesa-blocco-breve',
    sql: `UPDATE public."verification" SET "expiresAt" = now() + interval '4.5 seconds' WHERE "identifier" = $1`,
  },
];

interface SqlCall {
  text: string;
  values: readonly unknown[];
}

/** Testo e valori di una chiamata di pg.Client.prototype.query: (testo, valori, callback) o ({ text, values }, …). */
function sqlCallOf(args: readonly unknown[]): SqlCall {
  const [first, second] = args;
  const config = typeof first === 'object' && first !== null ? (first as { text?: unknown; values?: unknown }) : {};
  const text = typeof first === 'string' ? first : typeof config.text === 'string' ? config.text : '';
  const values = Array.isArray(second) ? second : Array.isArray(config.values) ? config.values : [];
  return { text, values };
}

/** Un valore di una query come testo, per cercarvi una stringa. */
function serialized(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

type QueryMethod = (this: Client, ...args: unknown[]) => unknown;

/** Registra testo e valori di ogni query del processo (pool e transazioni passano da Client.query), senza cambiarle. */
function recordSql(): { calls: SqlCall[]; restore: () => void } {
  const original = Client.prototype.query as unknown as QueryMethod;
  const calls: SqlCall[] = [];
  const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: unknown[]) {
    calls.push(sqlCallOf(args));
    return original.apply(this, args);
  } as never);
  return {
    calls,
    restore: () => {
      if (Object.is(Client.prototype.query, spy)) spy.mockRestore();
    },
  };
}

/**
 * Il guasto della riga two_factor_reset (OPS-020): rifiuta, con l'errore di PostgreSQL di tests/fixtures/db-failure.ts,
 * solo la prima chiamata con audit_platform nel testo e two_factor_reset nel testo o fra i valori; le altre vanno avanti.
 * La forma con callback (pool.query di pg-pool) riceve l'errore nella callback. Lo spy si ripristina in afterEach.
 */
function failFirstResetAudit(): { rejected: () => number } {
  const original = Client.prototype.query as unknown as QueryMethod;
  let rejected = 0;
  vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: unknown[]) {
    const { text, values } = sqlCallOf(args);
    const isReset =
      text.includes('two_factor_reset') || values.some((value) => serialized(value).includes('two_factor_reset'));
    if (rejected === 0 && text.includes('audit_platform') && isReset) {
      rejected += 1;
      const callback = args.find((arg): arg is (error: Error) => void => typeof arg === 'function');
      if (callback !== undefined) {
        process.nextTick(() => callback(pgFailure()));
        return undefined;
      }
      return Promise.reject(pgFailure());
    }
    return original.apply(this, args);
  } as never);
  return { rejected: () => rejected };
}

describe('admin:reset-2fa come processo figlio (il CLI vero)', { timeout: CHILD_TEST_TIMEOUT_MS }, () => {
  it('ACC-014 OPS-020: la reimpostazione aspetta almeno i 10 secondi del passo (ii), toglie TOTP e passkey, mette twoFactorEnabled a false e aggiorna updatedAt, cancella le righe trust-device-, 2fa-, factor-enroll:, reset-password-sha256: e password-reset-sent: dell’utente (non la 2fa-attempts-), le sue sessioni, senza righe session_revoked, e la riga di two_factor_failures, scrive nel registro solo two_factor_reset, con after esattamente { reason }, rinnova al commit, dopo l’attesa, il blocco come quarantena di circa 2 minuti, non tocca l’utente di controllo, non accoda email e stampa la variante (a), con la conferma del link del primo fattore, senza l’hash; la vecchia password risponde 401, il link chiesto prima è rifiutato e, finita la quarantena, il recupero (ACC-013), il login senza TOTP e la registrazione della passkey dopo la conferma del link (ACC-008) riescono', async () => {
    const a = await prepareUser('reset-a');
    const b = await prepareUser('reset-b-controllo');
    await expectPreparedRows(a);
    await expectPreparedRows(b);
    const { id } = a.user;
    const attemptsBefore = await rowsWithIdentifier(`2fa-attempts-${a.pendingIdentifier}`);
    const oldHash = await passwordHashOf(id);
    const controlBefore = await stateOf(b.user.id);
    const actionsBefore = await platformActions(owner(), id);
    const sessionIdsBefore = (await sessionsOf(owner(), id)).map((session) => session.id);
    const updatedAtBefore = await userUpdatedAtOf(id);
    await deleteQueuedEmails([a.user.email, b.user.email]);

    const started = Date.now();
    const run = runChild([a.user.email, '--reason', REASON]);
    const elapsed = Date.now() - started;

    expectExit(run, 0);
    // Misura l'attesa del comando, non è un'attesa del test (00 §5).
    expect(elapsed, 'il comando aspetta i 10 secondi del passo (ii) (03 r. 79 e r. 183)').toBeGreaterThanOrEqual(
      DRAIN_MS,
    );
    expectUserVariant(run.stdout);
    expect(await twoFactorRowsOf(owner(), id), 'nessuna riga di twoFactor').toEqual([]);
    expect(await passkeysOf(owner(), id), 'nessuna passkey').toEqual([]);
    expect(await twoFactorEnabledOf(owner(), id), 'twoFactorEnabled').toBe(false);
    expect(
      (await userUpdatedAtOf(id)).getTime(),
      'user.updatedAt aggiornato dalla reimpostazione (nota (8)(iii) del piano)',
    ).toBeGreaterThan(updatedAtBefore.getTime());
    const identifiers = (await verificationRowsOf(id)).map((row) => row.identifier);
    for (const prefix of CLEARED_PREFIXES) {
      expect(
        identifiers.filter((identifier) => identifier.startsWith(prefix)),
        `nessuna riga ${prefix}* dell’utente`,
      ).toEqual([]);
    }
    expect(identifiers, 'resta solo la riga del blocco, come quarantena').toEqual([`${RESET_LOCK_PREFIX}${id}`]);
    expect(
      await rowsWithIdentifier(`2fa-attempts-${a.pendingIdentifier}`),
      'la riga 2fa-attempts-, con il contatore come valore, resta intatta',
    ).toEqual(attemptsBefore);
    expect(await sessionsOf(owner(), id), 'nessuna sessione dell’utente').toEqual([]);
    expect(
      await sessionRevokedCount(sessionIdsBefore),
      'nessuna riga session_revoked per le sessioni cancellate dal comando, di qualunque autore (nota (10))',
    ).toBe(0);
    expect(await twoFactorFailuresOf(id), 'nessuna riga di two_factor_failures').toBeUndefined();
    await expectResetAudit(id, REASON);
    expect(await platformActions(owner(), id), 'il comando scrive nel registro solo two_factor_reset').toEqual([
      ...actionsBefore,
      'two_factor_reset',
    ]);
    expect(await auditMetaOf(id, 'two_factor_reset'), 'il comando non ha IP né user-agent').toEqual([
      { ip: null, user_agent: null },
    ]);
    await expectLockForAboutTwoMinutes(id);
    await expectLockRenewedAfterDrain(id, started);
    expect(await stateOf(b.user.id), 'l’utente di controllo B non cambia').toEqual(controlBefore);
    expect(await queuedEmails(a.user.email), 'nessun lavoro email.send accodato dal comando').toEqual([]);
    expect(await queuedEmails(b.user.email), 'nemmeno per B').toEqual([]);

    const newHash = await passwordHashOf(id);
    expect(newHash, 'la password resa inutilizzabile con hashPassword').toMatch(HASH_FORMAT);
    expect(newHash, 'la password è stata sostituita').not.toBe(oldHash);
    const output = `${run.stdout}\n${run.stderr}`;
    for (const part of [newHash!, ...newHash!.split(':')]) {
      expect(output, 'nell’uscita né l’hash salvato né le sue parti').not.toContain(part);
    }

    // Durante la quarantena la vecchia password risponde 401: il controllo della password viene prima del blocco.
    expect(await statusAndCode(await passwordLogin(a.user, a.user.password)), 'vecchia password').toEqual(
      WRONG_PASSWORD,
    );
    expect(await sessionsOf(owner(), id), 'nessuna sessione dal login rifiutato').toEqual([]);

    // Fine della quarantena (00 §5: la riga del blocco retrodatata dal proprietario).
    await expireResetLock(id);
    expect(
      await statusAndCode(await passwordLogin(a.user, a.user.password)),
      'vecchia password dopo la quarantena',
    ).toEqual(WRONG_PASSWORD);
    expect(
      await statusAndCode(await resetPassword(a.resetToken, newPassword())),
      'il link di recupero chiesto prima del comando',
    ).toEqual({ status: 400, code: 'INVALID_TOKEN' });
    // La riserva dell'invio è stata cancellata dal comando: la prima richiesta dopo manda il link.
    const token = await requestResetLink(a.user);
    const password = newPassword();
    expect((await resetPassword(token, password)).status, 'il recupero della password (ACC-013)').toBe(200);
    const { response, cookie } = await signIn({ ...a.user, password });
    expect(await bodyOf(response), 'il login con la nuova password non chiede il TOTP').not.toHaveProperty(
      'twoFactorRedirect',
    );
    expect(await sessionOf(owner(), cookie), 'una sessione password').toMatchObject({ kind: 'password' });
    expect(await statusAndCode(await registerOptions(cookie)), 'registrazione della passkey prima del link').toEqual({
      status: 403,
      code: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
    });
    await confirmFirstFactor(a.user, cookie);
    expect((await registerOptions(cookie)).status, 'registrazione della passkey dopo la conferma del link').toBe(200);
  });

  it('ACC-014: --reason=<motivo> vale come --reason <motivo>: codice 0, two_factor_reset con quel motivo, passkey e sessioni tolte, blocco di circa 2 minuti rinnovato al commit dopo l’attesa di 10 secondi, variante (a) e nessuna email accodata', async () => {
    const user = await newUser('motivo-con-uguale');
    await insertPasskey(owner(), user.id);
    await signIn(user);
    await deleteQueuedEmails([user.email]);

    const started = Date.now();
    const run = runChild([user.email, `--reason=${OTHER_REASON}`]);

    expectExit(run, 0);
    expectUserVariant(run.stdout);
    await expectResetAudit(user.id, OTHER_REASON);
    expect(await passkeysOf(owner(), user.id), 'nessuna passkey').toEqual([]);
    expect(await sessionsOf(owner(), user.id), 'nessuna sessione').toEqual([]);
    await expectLockForAboutTwoMinutes(user.id);
    await expectLockRenewedAfterDrain(user.id, started);
    expect(await queuedEmails(user.email), 'nessun lavoro email.send').toEqual([]);
  });

  it('ACC-014: un amministratore della piattaforma senza password: codice 0, variante (b) con admin:grant e senza «Password dimenticata?», passkey tolta, two_factor_reset, blocco di circa 2 minuti rinnovato al commit dopo l’attesa di 10 secondi, e nessuna password creata', async () => {
    const user = await newUser('amministratore-senza-password');
    await removePassword(user.id);
    await makePlatformAdmin(owner(), user.id);
    await insertPasskey(owner(), user.id);

    const started = Date.now();
    const run = runChild([user.email, '--reason', REASON]);

    expectExit(run, 0);
    expectAdminVariant(run.stdout, { hasPassword: false });
    expect(await accountsOf(user.id), 'nessuna password creata').toEqual([
      { providerId: 'credential', password: null },
    ]);
    expect(await passkeysOf(owner(), user.id), 'nessuna passkey').toEqual([]);
    await expectResetAudit(user.id, REASON);
    await expectLockForAboutTwoMinutes(user.id);
    await expectLockRenewedAfterDrain(user.id, started);
    expect(await queuedEmails(user.email), 'nessun lavoro email.send').toEqual([]);
  });

  it('ACC-014: un utente senza password che non è amministratore della piattaforma è rifiutato con il codice 3 e un messaggio, prima di ogni modifica: nessun blocco, fattori e registro come prima', async () => {
    const user = await newUser('senza-password');
    await removePassword(user.id);
    await insertPasskey(owner(), user.id);
    const before = await stateOf(user.id);

    const run = runChild([user.email, '--reason', REASON]);

    expectExit(run, 3);
    expect(`${run.stdout}${run.stderr}`.trim(), 'un messaggio per l’operatore').not.toBe('');
    expect(await stateOf(user.id), 'nulla cambia').toEqual(before);
    expect(await resetLockRows(user.id), 'nessun blocco').toEqual([]);
  });

  it('ACC-014: --lookup stampa il numero di recupero intero, poi «password: sì» e «amministratore della piattaforma: no», esce con 0 e non cambia nulla: nessuna riga di registro, nessun blocco, sessioni, fattori e numero come prima', async () => {
    const user = await newUser('lookup-numero');
    await signIn(user);
    await insertPasskey(owner(), user.id);
    await setRecoveryPhone(user.id, PHONE);
    const before = await stateOf(user.id);

    const run = runChild([user.email, '--lookup']);

    expectExit(run, 0);
    expectLookup(run.stdout, { phone: PHONE, password: true, admin: false });
    expect(await stateOf(user.id), 'nulla cambia').toEqual(before);
    expect(await resetLockRows(user.id), 'nessun blocco').toEqual([]);
    expect(await recoveryPhoneOf(user.id), 'il numero resta').toBe(PHONE);
  });

  it('ACC-014: --lookup di un amministratore della piattaforma senza password e senza numero stampa «nessun numero», «password: no» e «amministratore della piattaforma: sì», esce con 0 e non cambia nulla', async () => {
    const user = await newUser('lookup-amministratore');
    await removePassword(user.id);
    await makePlatformAdmin(owner(), user.id);
    await insertPasskey(owner(), user.id);
    const before = await stateOf(user.id);

    const run = runChild([user.email, '--lookup']);

    expectExit(run, 0);
    expectLookup(run.stdout, { phone: null, password: false, admin: true });
    expect(await stateOf(user.id), 'nulla cambia').toEqual(before);
    expect(await resetLockRows(user.id), 'nessun blocco').toEqual([]);
  });

  it('ACC-014: --lookup di un utente senza password che non è amministratore della piattaforma (il caso che la reimpostazione rifiuta con 3, e che --lookup mostra prima) stampa il numero intero, «password: no» e «amministratore della piattaforma: no», esce con 0 e non cambia nulla: nessun blocco, numero, fattori e registro come prima', async () => {
    const user = await newUser('lookup-senza-password');
    await removePassword(user.id);
    await insertPasskey(owner(), user.id);
    await setRecoveryPhone(user.id, PHONE);
    const before = await stateOf(user.id);

    const run = runChild([user.email, '--lookup']);

    expectExit(run, 0);
    expectLookup(run.stdout, { phone: PHONE, password: false, admin: false });
    expect(await stateOf(user.id), 'nulla cambia').toEqual(before);
    expect(await resetLockRows(user.id), 'nessun blocco').toEqual([]);
    expect(await recoveryPhoneOf(user.id), 'il numero resta').toBe(PHONE);
  });

  it('ACC-014: --lookup con l’email scritta in maiuscolo trova l’utente (l’email si cerca in minuscolo) e ne stampa il numero, senza cambiare nulla', async () => {
    const user = await newUser('lookup-maiuscolo');
    await setRecoveryPhone(user.id, OTHER_PHONE);
    const before = await stateOf(user.id);

    const run = runChild([user.email.toUpperCase(), '--lookup']);

    expectExit(run, 0);
    expectLookup(run.stdout, { phone: OTHER_PHONE, password: true, admin: false });
    expect(await stateOf(user.id), 'nulla cambia').toEqual(before);
  });

  it('ACC-014: senza --reason il comando esce con 2 e un messaggio d’uso, e non cambia nulla', async () => {
    const user = await newUser('uso-senza-motivo');
    await insertPasskey(owner(), user.id);
    await signIn(user);
    const before = await stateOf(user.id);

    const run = runChild([user.email]);

    expectExit(run, 2);
    expect(run.stderr.trim(), 'un messaggio su stderr').not.toBe('');
    expect(await stateOf(user.id), 'nulla cambia: nessun blocco, nessuna riga di registro').toEqual(before);
  });

  it('ACC-014: con un motivo di 19 caratteri dopo trim (con spazi intorno) il comando esce con 2 e un messaggio d’uso, e non cambia nulla', async () => {
    expect(SHORT_REASON.trim(), 'il motivo della prova').toHaveLength(19);
    const user = await newUser('uso-motivo-corto');
    await insertPasskey(owner(), user.id);
    await signIn(user);
    const before = await stateOf(user.id);

    const run = runChild([user.email, '--reason', SHORT_REASON]);

    expectExit(run, 2);
    expect(run.stderr.trim(), 'un messaggio su stderr').not.toBe('');
    expect(await stateOf(user.id), 'nulla cambia: nessun blocco, nessuna riga di registro').toEqual(before);
  });

  it('ACC-014: un’email sconosciuta esce con 1 e «Nessun utente con questa email.» su stderr, senza blocchi né modifiche (l’utente con un’email simile non cambia)', async () => {
    const control = await newUser('email-sconosciuta-controllo');
    await insertPasskey(owner(), control.id);
    await signIn(control);
    const before = await stateOf(control.id);

    const run = runChild([`altro-${control.email}`, '--reason', REASON]);

    expectExit(run, 1);
    expect(run.stderr).toContain('Nessun utente con questa email.');
    expect(await stateOf(control.id), 'nulla cambia').toEqual(before);
  });
});

describe('admin:reset-2fa nello stesso processo (attesa e funzione di hash passate al costruttore)', () => {
  it('ACC-014: un amministratore della piattaforma con una password, con l’attesa nulla: codice 0, attesa chiamata una volta, variante (b) con admin:grant e la riga del recupero per app («Password dimenticata?»), password sostituita (la vecchia risponde 401), passkey tolta, two_factor_reset e blocco', async () => {
    const user = await newUser('amministratore-con-password');
    await insertPasskey(owner(), user.id);
    await makePlatformAdmin(owner(), user.id);
    const oldHash = await passwordHashOf(user.id);
    const wait = vi.fn(() => Promise.resolve());

    const run = startInProcess(createAdminReset2faCommand({ wait }), [user.email, '--reason', REASON]);

    expect(await run.exit, run.err()).toBe(0);
    expect(wait, 'l’attesa del passo (ii), una volta').toHaveBeenCalledTimes(1);
    expectAdminVariant(run.out(), { hasPassword: true });
    const newHash = await passwordHashOf(user.id);
    expect(newHash, 'la password resa inutilizzabile con hashPassword').toMatch(HASH_FORMAT);
    expect(newHash, 'la password è stata sostituita').not.toBe(oldHash);
    expect(await statusAndCode(await passwordLogin(user, user.password)), 'vecchia password').toEqual(WRONG_PASSWORD);
    expect(await passkeysOf(owner(), user.id), 'nessuna passkey').toEqual([]);
    await expectResetAudit(user.id, REASON);
    await expectLockForAboutTwoMinutes(user.id);
    expect(await queuedEmails(user.email), 'nessun lavoro email.send').toEqual([]);
  });

  it('ACC-014: mentre il comando aspetta, la riga account-reset-lock:<id> c’è già, con value = id e scadenza a circa 2 minuti: il login con la password giusta e il secondo passo del TOTP (con il cookie two_factor di prima) rispondono 409 ACCOUNT_RESET_IN_PROGRESS senza creare sessioni, /change-password da una sessione esistente 409 dall’hook prima dell’endpoint (il servizio delle password trapelate non è interrogato e la password resta) e /factor-enroll/request 409; rilasciata l’attesa il comando esce con 0', async () => {
    const user = await newUser('attesa-blocco');
    const { secret } = await activateTotp(owner(), user);
    const existing = await signInWithTotp(user, secret);
    const pending = await pendingTotpSignIn(user);
    const sessionIds = async () => (await sessionsOf(owner(), user.id)).map((session) => session.id);
    const sessionsBefore = await sessionIds();
    const passwordBefore = await passwordHashOf(user.id);
    const hold = heldWait();

    const run = startInProcess(createAdminReset2faCommand({ wait: hold.wait }), [user.email, '--reason', REASON]);
    try {
      await untilWaiting(hold, run);
      await expectLockForAboutTwoMinutes(user.id);

      const login = await passwordLogin(user, user.password);
      expect(cookiePair(login, COOKIE.session), 'nessun cookie di sessione').toBeUndefined();
      expect(await statusAndCode(login), 'login con la password giusta').toEqual(IN_PROGRESS);
      expect(await sessionIds(), 'nessuna sessione nuova dal login').toEqual(sessionsBefore);

      const second = await call('/two-factor/verify-totp', {
        cookie: pending.cookie,
        body: { code: totpCode(secret) },
      });
      expect(cookiePair(second, COOKIE.session), 'nessun cookie di sessione').toBeUndefined();
      expect(await statusAndCode(second), 'secondo passo del TOTP').toEqual(IN_PROGRESS);
      expect(await sessionIds(), 'nessuna sessione nuova dal secondo passo').toEqual(sessionsBefore);

      // Il servizio delle password trapelate lo interroga solo l'involucro dell'hash, che in Better Auth 1.7.29 viene
      // prima del controllo della password attuale e darebbe da solo lo stesso 409: se non è interrogato, il 409 viene
      // dall'hook prima dell'endpoint (03 r. 113 e r. 183, nota (8) del piano).
      pwnedService.mockClear();
      const change = await call('/change-password', {
        cookie: existing.cookie,
        body: { currentPassword: user.password, newPassword: newPassword() },
      });
      expect(await statusAndCode(change), '/change-password').toEqual(IN_PROGRESS);
      expect(
        pwnedService,
        'il servizio delle password trapelate non è interrogato: il 409 viene dall’hook prima dell’endpoint',
      ).not.toHaveBeenCalled();
      expect(await passwordHashOf(user.id), 'la password resta').toBe(passwordBefore);

      const enroll = await call('/factor-enroll/request', { cookie: existing.cookie, body: {} });
      expect(await statusAndCode(enroll), '/factor-enroll/request').toEqual(IN_PROGRESS);
    } finally {
      hold.release();
      await run.exit;
    }

    expect(await run.exit, run.err()).toBe(0);
    expect(hold.wait, 'l’attesa del passo (ii), una volta').toHaveBeenCalledTimes(1);
    expect(await sessionsOf(owner(), user.id), 'le sessioni tolte dalla reimpostazione').toEqual([]);
    await expectResetAudit(user.id, REASON);
    await expectLockForAboutTwoMinutes(user.id);
  });

  it('ACC-014: il blocco si rinnova al commit come quarantena di 2 minuti: se durante l’attesa il proprietario porta la scadenza della riga account-reset-lock:<id> a 60 secondi, rilasciata l’attesa il comando esce con 0, scrive two_factor_reset e la riga scade a circa 2 minuti da adesso (senza il rinnovo ne resterebbero circa 60 secondi, con un rinnovo calcolato dalla vecchia scadenza circa 180)', async () => {
    const user = await newUser('rinnovo-al-commit');
    await insertPasskey(owner(), user.id);
    await signIn(user);
    const hold = heldWait();

    const run = startInProcess(createAdminReset2faCommand({ wait: hold.wait }), [user.email, '--reason', REASON]);
    try {
      await untilWaiting(hold, run);
      const shortened = await owner().query(
        `UPDATE public."verification" SET "expiresAt" = now() + interval '60 seconds' WHERE "identifier" = $1`,
        [`${RESET_LOCK_PREFIX}${user.id}`],
      );
      expect(shortened.rowCount, 'la riga del blocco portata a 60 secondi dal proprietario (00 §5)').toBe(1);
    } finally {
      hold.release();
      await run.exit;
    }

    expect(await run.exit, run.err()).toBe(0);
    expect(hold.wait, 'l’attesa del passo (ii), una volta').toHaveBeenCalledTimes(1);
    await expectResetAudit(user.id, REASON);
    await expectLockForAboutTwoMinutes(user.id);
  });

  it.each(LOCK_CHANGES_DURING_WAIT)(
    'ACC-014 00§4.2: se durante l’attesa $change (scrittura del proprietario), il passo (iii) non va a buon fine: il comando esce con 1, scrive su stderr di rilanciarlo, senza email, id, motivo né hash nell’uscita, cancella la riga del blocco e non cambia nulla: fattori, password, sessioni, righe di verification e registro come prima, nessuna two_factor_reset',
    async ({ label, sql }) => {
      const user = await newUser(label);
      const { secret } = await activateTotp(owner(), user);
      await insertPasskey(owner(), user.id);
      await signInWithTotp(user, secret);
      const oldHash = await passwordHashOf(user.id);
      const before = await stateOf(user.id);
      const recording = recordingHash();
      const hold = heldWait();

      const command = createAdminReset2faCommand({ wait: hold.wait, hash: recording.hash });
      const run = startInProcess(command, [user.email, '--reason', REASON]);
      try {
        await untilWaiting(hold, run);
        const changed = await owner().query(sql, [`${RESET_LOCK_PREFIX}${user.id}`]);
        expect(changed.rowCount, 'la riga del blocco scritta dal comando, cambiata dal proprietario').toBe(1);
      } finally {
        hold.release();
        await run.exit;
      }

      expect(await run.exit, `${run.out()}\n${run.err()}`).toBe(1);
      expect(run.err(), 'stderr dice di rilanciare il comando (nota (8) del piano)').toMatch(/rilancia/i);
      expectOutputWithoutSecrets(`${run.out()}\n${run.err()}`, user, [oldHash!, ...recording.hashes]);
      expect(await platformAudit(owner(), user.id, ['two_factor_reset']), 'nessuna two_factor_reset').toEqual([]);
      expect(await resetLockRows(user.id), 'la riga del blocco cancellata').toEqual([]);
      expect(await stateOf(user.id), 'nulla cambia').toEqual(before);
    },
  );

  it('ACC-014 00§4.2: con una funzione di hash che registra le chiamate al vero hashPassword, il comando calcola l’hash di una sola password casuale, che non compare nell’uscita né nel testo o nei valori di nessuna query; l’hash va solo nei valori dell’aggiornamento dell’account; la transazione ha un lock_timeout di 30 secondi; subito dopo il login con quella password risponde 409 ACCOUNT_RESET_IN_PROGRESS senza sessione (la quarantena), e con il blocco scaduto entra', async () => {
    const user = await newUser('password-casuale');
    await insertPasskey(owner(), user.id);
    await signIn(user);
    const { hash, hashes } = recordingHash();
    const command = createAdminReset2faCommand({ wait: () => Promise.resolve(), hash });

    const sql = recordSql();
    const run = startInProcess(command, [user.email, '--reason', REASON]);
    const exit = await run.exit.finally(() => sql.restore());

    expect(exit, run.err()).toBe(0);
    expect(
      sql.calls.some((query) => /lock_timeout\s*(=|to)\s*'?30s'?/i.test(query.text)),
      'SET LOCAL lock_timeout di 30 secondi nella transazione della reimpostazione (nota (8)(iii) del piano)',
    ).toBe(true);
    expect(hash, 'una sola password casuale').toHaveBeenCalledTimes(1);
    const random = hash.mock.calls[0]![0];
    const stored = hashes[0]!;
    expect(random.length, 'la password casuale di 32 byte').toBeGreaterThanOrEqual(32);
    const output = `${run.out()}\n${run.err()}`;
    expect(output, 'la password casuale non si stampa').not.toContain(random);
    for (const part of [stored, ...stored.split(':')]) {
      expect(output, 'né l’hash né le sue parti').not.toContain(part);
    }
    expect(
      sql.calls.filter(
        (query) => query.text.includes(random) || query.values.some((value) => serialized(value).includes(random)),
      ),
      'la password casuale in nessuna query',
    ).toEqual([]);
    const withHash = sql.calls.filter((query) => query.values.some((value) => serialized(value).includes(stored)));
    expect(withHash.length, 'l’hash fra i valori dell’aggiornamento dell’account').toBeGreaterThan(0);
    for (const query of withHash) expect(query.text, 'solo l’aggiornamento dell’account').toMatch(ACCOUNT_UPDATE);
    expect(
      sql.calls.filter((query) => query.text.includes(stored)),
      'l’hash mai nel testo SQL',
    ).toEqual([]);
    expect(await passwordHashOf(user.id), 'l’hash salvato è quello calcolato').toBe(stored);

    expect(await statusAndCode(await passwordLogin(user, random)), 'login durante la quarantena').toEqual(IN_PROGRESS);
    expect(await sessionsOf(owner(), user.id), 'nessuna sessione').toEqual([]);
    await expireResetLock(user.id);
    const { cookie } = await signIn({ ...user, password: random });
    expect(await sessionOf(owner(), cookie), 'con il blocco scaduto il login entra').toMatchObject({
      kind: 'password',
    });
  });

  it('ACC-014 OPS-020 00§4.2: se la riga two_factor_reset non si scrive (guasto di audit_platform simulato su pg.Client.prototype.query, una sola istruzione rifiutata) il comando esce con 1 e scrive su stderr di rilanciarlo, senza email, id, motivo né hash nell’uscita; nulla cambia: twoFactor, passkey, twoFactorEnabled, password, sessioni, righe di verification e two_factor_failures come prima, nessuna two_factor_reset e nessun blocco', async () => {
    const prepared = await prepareUser('registro-non-scritto');
    await expectPreparedRows(prepared);
    const { user } = prepared;
    const before = await stateOf(user.id);
    const oldHash = await passwordHashOf(user.id);
    const recording = recordingHash();
    const command = createAdminReset2faCommand({ wait: () => Promise.resolve(), hash: recording.hash });

    // Armato subito prima dell'esecuzione, dopo i preparativi.
    const failure = failFirstResetAudit();
    const run = startInProcess(command, [user.email, '--reason', REASON]);
    const exit = await run.exit;

    expect(failure.rejected(), 'una sola istruzione rifiutata: audit_platform con two_factor_reset').toBe(1);
    expect(exit, run.err()).toBe(1);
    expect(run.err(), 'stderr dice di rilanciare il comando (nota (8) del piano)').toMatch(/rilancia/i);
    expectOutputWithoutSecrets(`${run.out()}\n${run.err()}`, user, [oldHash!, ...recording.hashes]);
    expect(await stateOf(user.id), 'nulla cambia').toEqual(before);
    expect(await resetLockRows(user.id), 'nessun blocco').toEqual([]);
    expect(await platformAudit(owner(), user.id, ['two_factor_reset']), 'nessuna two_factor_reset').toEqual([]);
  });
});

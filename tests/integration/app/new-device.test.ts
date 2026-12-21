import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { closeDb } from '@/server/db/client';
import { getAppBoss, stopAppBoss } from '@/server/jobs/app-boss';
import { ADMIN_HOST, cookieValue, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  activateTotp,
  call,
  changeSession,
  COOKIE,
  deleteLoginFailures,
  deleteQueuedEmails,
  deleteRateLimitRows,
  deviceHashOf,
  enableTotp,
  insertPasskey,
  knownLoginsOf,
  newDeviceId,
  platformActions,
  platformAudit,
  queuedEmails,
  setCookieLines,
  signIn,
  signInWithTotp,
  startTotpSignIn,
  statusAndCode,
  testIp,
  twoFactorFailuresOf,
} from '../../fixtures/auth-flows';
import { withConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { withQueryFailure } from '../../fixtures/db-failure';
import { totpCode, wrongTotpCode } from '../../fixtures/totp';

// Email per i browser nuovi (03 ACC-005, §Plugin `sessionPolicy`, §Registro delle azioni a livello di utente; ACC-T04,
// note (9), (10) e (13) del piano). Un browser è «visto» se manda il cookie __Host-known (non firmato: 32 byte casuali
// in base64url senza padding, 43 caratteri; un valore con un'altra forma vale come assente) e la coppia (utente, hash)
// è in known_logins, con device_hash = SHA-256 esadecimale della stringa (oracolo deviceHashOf degli aiuti). L'hook
// agisce solo dopo i login che terminano con una sessione definitiva (/sign-in/email, /two-factor/verify-totp senza
// sessione, /two-factor/verify-backup-code; la passkey è negli e2e, invites/accept arriva con ACC-T06): se la coppia è
// nuova, una sola istruzione la scrive con new_device_login (audit_platform, IP del client o NULL se non valido) e poi
// accoda l'email new-device-login { at, device, securityUrl } («<browser> su <sistema>» da ua-parser-js, mai lo
// user-agent grezzo); il cookie si riemette a ogni login (HttpOnly, Secure, SameSite=Lax, Path=/, 400 giorni, senza
// Domain: è per host). Le rotazioni e gli altri endpoint che emettono una sessione (attivazione del TOTP con una
// sessione, /two-factor/disable, /change-password) non sono login. L'hook è l'ultimo dopo gli endpoint: un suo errore
// (500 a sessione già creata) non salta la pulizia del contatore per utente del secondo fattore (ACC-004).
// Gli aiuti entrano di norma da un browser già noto (knownDevice): qui i login da un browser nuovo chiedono
// `knownDevice: false`, e i conteggi si misurano rispetto a prima dove i preparativi scrivono la coppia del browser noto.
// Le richieste senza `ip` vengono dall'IP esente; l'IP non esente è un /64 nuovo, con le righe di rateLimit cancellate
// prima e alla fine. Se l'email non si accoda (send di pg-boss, o già il suo avvio con getAppBoss) resta solo il log,
// senza l'indirizzo: i guasti si simulano una volta sola, con un errore che cita l'indirizzo, come in
// factor-enroll.test.ts.

vi.mock('@/server/jobs/app-boss', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/jobs/app-boss')>();
  return { ...actual, getAppBoss: vi.fn(actual.getAppBoss) };
});

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const usedIps: string[] = [];

const TEMPLATE = 'new-device-login';
const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DEVICE = 'Chrome su Windows';
const UNKNOWN_DEVICE = 'dispositivo sconosciuto';
const SECURITY_URL = 'http://app.localhost:3000/sicurezza';
const ID_FORM = /^[A-Za-z0-9_-]{43}$/;
/** 400 giorni, il massimo che better-call accetta. */
const MAX_AGE = /;\s*Max-Age=34560000(;|$)/i;

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

afterEach(() => {
  vi.unstubAllGlobals();
  // Anche dopo un test interrotto: nessun guasto armato resta al test successivo. vi.fn(impl) torna all'implementazione
  // vera; restoreAllMocks ripristina gli spy di vi.spyOn (send dell'istanza pg-boss dell'app, console, pool).
  vi.mocked(getAppBoss).mockReset();
  vi.restoreAllMocks();
});

afterAll(async () => {
  const emails = createdUsers.map((user) => user.email);
  await deleteQueuedEmails(emails);
  await deleteLoginFailures(emails);
  for (const ip of usedIps) await deleteRateLimitRows(ip);
  // known_logins e two_factor_failures seguono la cancellazione degli utenti (ON DELETE CASCADE).
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

/** Un IP non esente nuovo, con le sue righe di rateLimit cancellate prima dell'uso. */
async function freshIp(): Promise<string> {
  const ip = testIp();
  usedIps.push(ip);
  await deleteRateLimitRows(ip);
  return ip;
}

/** La coppia `__Host-known=<id>` che il browser rimanda. */
const knownCookie = (id: string) => `${COOKIE.known}=${id}`;

/** Le righe Set-Cookie di __Host-known della risposta. */
const knownLines = (response: Response) => setCookieLines(response, COOKIE.known);

/** L'identificativo dell'unico Set-Cookie __Host-known della risposta; il test fallisce se non ce n'è uno solo. */
function issuedId(response: Response): string {
  const lines = knownLines(response);
  expect(lines, `un solo Set-Cookie ${COOKIE.known}`).toHaveLength(1);
  const id = lines[0]!.split(';')[0]!.slice(COOKIE.known.length + 1);
  expect(id, 'identificativo di 32 byte in base64url senza padding').toMatch(ID_FORM);
  return id;
}

/** Le email del browser nuovo accodate per l'utente. */
const newDeviceEmails = (user: TestUser) => queuedEmails(user.email, TEMPLATE);

/** Le righe new_device_login dell'utente nel registro di piattaforma. */
const newDeviceActions = (userId: string) => platformActions(owner(), userId, ['new_device_login']);

/** Gli hash di known_logins dell'utente, ordinati. */
const knownHashes = async (userId: string) => [...(await knownLoginsOf(userId))].sort();

/** Gli hash degli identificativi dati, ordinati. */
const hashesOf = (...ids: string[]) => ids.map(deviceHashOf).sort();

/** Gli IP delle righe new_device_login dell'utente (host(ip), o null), nell'ordine. */
async function newDeviceLoginIps(userId: string): Promise<(string | null)[]> {
  const result = await owner().query<{ ip: string | null }>(
    `SELECT host(ip) AS ip FROM public.audit_log
      WHERE shop_id IS NULL AND actor_user_id = $1 AND action = 'new_device_login'
      ORDER BY created_at, id`,
    [userId],
  );
  return result.rows.map((row) => row.ip);
}

/** L'indirizzo nella forma in cui PostgreSQL scrive un inet, per confrontarlo con quello della riga. */
async function inetText(ip: string): Promise<string> {
  const result = await owner().query<{ ip: string }>('SELECT host($1::inet) AS ip', [ip]);
  return result.rows[0]!.ip;
}

/** Il servizio delle password trapelate simulato: nessuna corrispondenza (03 ACC-002). */
function stubPwnedServiceClean(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('0000000000000000000000000000000000A:1\r\n', { status: 200 })),
  );
}

describe('login con password da un browser nuovo', () => {
  it('ACC-005: il primo login da un browser nuovo accoda una sola email new-device-login con «Chrome su Windows», l’ora del login in formato ISO e il link a /sicurezza, senza lo user-agent grezzo; emette __Host-known (43 caratteri base64url, HttpOnly, Secure, SameSite=Lax, Path=/, Max-Age=34560000, senza Domain), scrive la coppia in known_logins e new_device_login con autore l’utente e l’IP del client', async () => {
    const user = await newUser('browser-nuovo');
    const ip = await freshIp();
    const started = Date.now();
    const { response } = await signIn(user, { knownDevice: false, userAgent: CHROME_WINDOWS, ip });
    const finished = Date.now();

    const id = issuedId(response);
    expect(Buffer.from(id, 'base64url'), '32 byte').toHaveLength(32);
    const line = knownLines(response)[0]!;
    expect(line).toMatch(/;\s*HttpOnly(;|$)/i);
    expect(line).toMatch(/;\s*Secure(;|$)/i);
    expect(line).toMatch(/;\s*SameSite=Lax(;|$)/i);
    expect(line).toMatch(/;\s*Path=\/(;|$)/i);
    expect(line).toMatch(MAX_AGE);
    expect(line).not.toMatch(/;\s*Domain=/i);

    expect(await knownLoginsOf(user.id), 'la coppia con lo SHA-256 dell’identificativo').toEqual([deviceHashOf(id)]);
    expect(await platformAudit(owner(), user.id, ['new_device_login'])).toMatchObject([
      { action: 'new_device_login', actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
    expect(await newDeviceLoginIps(user.id), 'l’IP del client nella riga').toEqual([await inetText(ip)]);

    const emails = await newDeviceEmails(user);
    expect(emails).toHaveLength(1);
    const email = emails[0]!;
    expect(email.data).toEqual({ at: expect.any(String), device: DEVICE, securityUrl: SECURITY_URL });
    const at = email.data.at as string;
    expect(new Date(at).toISOString(), 'data ISO').toBe(at);
    expect(new Date(at).getTime()).toBeGreaterThanOrEqual(started - 1000);
    expect(new Date(at).getTime()).toBeLessThanOrEqual(finished + 1000);
    const job = JSON.stringify(email);
    for (const raw of [CHROME_WINDOWS, 'Mozilla', '131.0.0.0']) {
      expect(job, `nessuna traccia dello user-agent grezzo (${raw})`).not.toContain(raw);
    }
  });

  it('ACC-005: il secondo login dallo stesso browser (con il cookie __Host-known) non accoda email e non scrive righe nuove, né in known_logins né new_device_login, e riemette lo stesso identificativo per altri 400 giorni', async () => {
    const user = await newUser('stesso-browser');
    const first = await signIn(user, { knownDevice: false, userAgent: CHROME_WINDOWS });
    const id = issuedId(first.response);

    const second = await signIn(user, { knownDevice: false, cookie: knownCookie(id), userAgent: CHROME_WINDOWS });
    expect(issuedId(second.response), 'lo stesso identificativo').toBe(id);
    expect(knownLines(second.response)[0]).toMatch(MAX_AGE);
    expect(await newDeviceEmails(user), 'solo l’email del primo login').toHaveLength(1);
    expect(await knownLoginsOf(user.id)).toEqual([deviceHashOf(id)]);
    expect(await newDeviceActions(user.id), 'new_device_login solo per la coppia nuova').toEqual(['new_device_login']);
  });

  it('ACC-005: lo stesso utente da un browser senza il cookie riceve un’altra email, con un identificativo nuovo e una seconda coppia in known_logins', async () => {
    const user = await newUser('senza-cookie');
    const first = await signIn(user, { knownDevice: false, userAgent: CHROME_WINDOWS });
    const firstId = issuedId(first.response);

    const second = await signIn(user, { knownDevice: false, userAgent: CHROME_WINDOWS });
    const secondId = issuedId(second.response);
    expect(secondId, 'un identificativo nuovo').not.toBe(firstId);
    expect(await newDeviceEmails(user)).toHaveLength(2);
    expect(await knownHashes(user.id)).toEqual(hashesOf(firstId, secondId));
    expect(await newDeviceActions(user.id)).toEqual(['new_device_login', 'new_device_login']);
  });

  it('ACC-005: un secondo utente sullo stesso browser (con la sessione e il cookie del primo) riceve l’email e riusa l’identificativo; il primo non riceve nulla e, quando rientra, resta riconosciuto', async () => {
    const first = await newUser('browser-condiviso-a');
    const second = await newUser('browser-condiviso-b');
    const login = await signIn(first, { knownDevice: false, userAgent: CHROME_WINDOWS });
    const id = issuedId(login.response);

    const other = await signIn(second, {
      knownDevice: false,
      cookie: `${login.cookie}; ${knownCookie(id)}`,
      userAgent: CHROME_WINDOWS,
    });
    expect(issuedId(other.response), 'lo stesso identificativo').toBe(id);
    const emails = await newDeviceEmails(second);
    expect(emails).toHaveLength(1);
    expect(emails[0]!.data).toMatchObject({ device: DEVICE, securityUrl: SECURITY_URL });
    expect(await knownLoginsOf(second.id)).toEqual([deviceHashOf(id)]);
    expect(await platformAudit(owner(), second.id, ['new_device_login'])).toMatchObject([
      { actor_type: 'user', actor_user_id: second.id, shop_id: null },
    ]);

    expect(await newDeviceEmails(first), 'nessuna email nuova per il primo').toHaveLength(1);
    expect(await knownLoginsOf(first.id)).toEqual([deviceHashOf(id)]);
    expect(await newDeviceActions(first.id)).toEqual(['new_device_login']);

    const again = await signIn(first, { knownDevice: false, cookie: knownCookie(id), userAgent: CHROME_WINDOWS });
    expect(issuedId(again.response)).toBe(id);
    expect(await newDeviceEmails(first), 'il primo resta riconosciuto').toHaveLength(1);
  });

  it('ACC-005: un __Host-known con un’altra forma vale come assente: anche con la sua coppia in known_logins, il login accoda l’email ed emette un identificativo nuovo', async () => {
    const user = await newUser('cookie-altra-forma');
    // 42 caratteri base64url: quasi un identificativo.
    const malformed = newDeviceId().slice(1);
    await owner().query('INSERT INTO public.known_logins (user_id, device_hash) VALUES ($1, $2)', [
      user.id,
      deviceHashOf(malformed),
    ]);
    const { response } = await signIn(user, {
      knownDevice: false,
      cookie: knownCookie(malformed),
      userAgent: CHROME_WINDOWS,
    });
    const id = issuedId(response);
    expect(id).not.toBe(malformed);
    expect(await newDeviceEmails(user)).toHaveLength(1);
    expect(await knownHashes(user.id)).toEqual(hashesOf(malformed, id));
    expect(await newDeviceActions(user.id)).toEqual(['new_device_login']);
  });

  it.each([
    { label: 'vuoto', userAgent: '' },
    { label: 'assente', userAgent: undefined },
  ])('ACC-005: con lo user-agent $label l’email dice «dispositivo sconosciuto»', async ({ label, userAgent }) => {
    const user = await newUser(`user-agent-${label}`);
    const { response } = await signIn(user, { knownDevice: false, userAgent });
    issuedId(response);
    const emails = await newDeviceEmails(user);
    expect(emails).toHaveLength(1);
    expect(emails[0]!.data).toEqual({ at: expect.any(String), device: UNKNOWN_DEVICE, securityUrl: SECURITY_URL });
  });

  it('ACC-005: con x-forwarded-for «non-un-ip» il login riesce (200), la coppia è in known_logins, new_device_login ha l’IP nullo e l’email è accodata', async () => {
    const user = await newUser('ip-non-valido');
    const { response } = await signIn(user, { knownDevice: false, ip: 'non-un-ip', userAgent: CHROME_WINDOWS });
    expect(response.status).toBe(200);
    const id = issuedId(response);
    expect(await knownLoginsOf(user.id)).toEqual([deviceHashOf(id)]);
    expect(await newDeviceLoginIps(user.id), 'IP non valido: NULL').toEqual([null]);
    expect(await newDeviceEmails(user)).toHaveLength(1);
  });

  const CAUSE = 'coda dei lavori non raggiungibile';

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
    'ACC-005 00§4.2: se l’email del browser nuovo non si accoda ($failure) il login riesce lo stesso, con il cookie, la coppia in known_logins e new_device_login; il log ha una sola riga con la causa e nessuna con l’indirizzo',
    async ({ arm }) => {
      const user = await newUser('email-non-accodata');
      await arm(user);
      const { response, logged } = await withConsole(() =>
        call('/sign-in/email', {
          userAgent: CHROME_WINDOWS,
          body: { email: user.email, password: user.password, rememberMe: true },
        }),
      );
      expect(response.status).toBe(200);
      const id = issuedId(response);
      expect(await knownLoginsOf(user.id)).toEqual([deviceHashOf(id)]);
      expect(await newDeviceActions(user.id)).toEqual(['new_device_login']);
      expect(await newDeviceEmails(user), 'nessuna email accodata').toEqual([]);
      const causes = logged.all.filter((line) => line.includes(CAUSE));
      expect(causes, 'una sola riga del log con la causa').toHaveLength(1);
      expect(logged.all.join('\n').toLowerCase(), 'nessuna riga con l’indirizzo').not.toContain(
        user.email.toLowerCase(),
      );
    },
  );

  it('ACC-005: il cookie è per host: il primo login su admin da un browser noto solo su app (che su admin non manda il cookie di app) accoda l’email con il link a /sicurezza di app ed emette un altro identificativo, senza Domain; poi ciascun host riconosce il proprio', async () => {
    const user = await newUser('per-host');
    const onApp = await signIn(user, { knownDevice: false, userAgent: CHROME_WINDOWS });
    const appId = issuedId(onApp.response);
    expect(await newDeviceEmails(user)).toHaveLength(1);

    const onAdmin = await signIn(user, { host: ADMIN_HOST, knownDevice: false, userAgent: CHROME_WINDOWS });
    const adminId = issuedId(onAdmin.response);
    expect(adminId, 'un identificativo per admin').not.toBe(appId);
    const line = knownLines(onAdmin.response)[0]!;
    expect(line).not.toMatch(/;\s*Domain=/i);
    expect(line).toMatch(/;\s*Path=\/(;|$)/i);
    expect(line).toMatch(MAX_AGE);
    const emails = await newDeviceEmails(user);
    expect(emails).toHaveLength(2);
    expect(emails[1]!.data).toEqual({ at: expect.any(String), device: DEVICE, securityUrl: SECURITY_URL });
    expect(await knownHashes(user.id)).toEqual(hashesOf(appId, adminId));
    expect(await newDeviceActions(user.id)).toEqual(['new_device_login', 'new_device_login']);

    await signIn(user, {
      host: ADMIN_HOST,
      knownDevice: false,
      cookie: knownCookie(adminId),
      userAgent: CHROME_WINDOWS,
    });
    await signIn(user, { knownDevice: false, cookie: knownCookie(appId), userAgent: CHROME_WINDOWS });
    expect(await newDeviceEmails(user), 'ciascun host riconosce il proprio identificativo').toHaveLength(2);
  });
});

describe('login con il secondo fattore da un browser nuovo', () => {
  it('ACC-005: con sessionPolicy dopo twoFactor in plugins[], un utente con il TOTP che dà la password giusta e un codice sbagliato non riceve l’email, né il cookie, né una riga in known_logins o new_device_login; il codice giusto subito dopo completa il login e la invia', async () => {
    const user = await newUser('totp-codice-sbagliato');
    const { secret } = await activateTotp(owner(), user);
    const before = await knownLoginsOf(user.id);

    const pending = await startTotpSignIn(user, { knownDevice: false, userAgent: CHROME_WINDOWS });
    expect(knownLines(pending.response), 'nessun cookie dopo la sola password').toEqual([]);
    const wrong = await call('/two-factor/verify-totp', {
      cookie: pending.cookie,
      userAgent: CHROME_WINDOWS,
      body: { code: wrongTotpCode(secret) },
    });
    expect(await statusAndCode(wrong)).toEqual({ status: 401, code: 'INVALID_CODE' });
    expect(knownLines(wrong), 'nessun cookie dopo il codice sbagliato').toEqual([]);
    expect(await newDeviceEmails(user)).toEqual([]);
    expect(await knownLoginsOf(user.id)).toEqual(before);
    expect(await newDeviceActions(user.id)).toEqual([]);

    const right = await call('/two-factor/verify-totp', {
      cookie: pending.cookie,
      userAgent: CHROME_WINDOWS,
      body: { code: totpCode(secret) },
    });
    expect(right.status).toBe(200);
    const id = issuedId(right);
    const emails = await newDeviceEmails(user);
    expect(emails).toHaveLength(1);
    expect(emails[0]!.data).toEqual({ at: expect.any(String), device: DEVICE, securityUrl: SECURITY_URL });
    expect(await knownHashes(user.id)).toEqual([...before, deviceHashOf(id)].sort());
    expect(await newDeviceActions(user.id)).toEqual(['new_device_login']);
  });

  it('ACC-005: il primo login con un codice di recupero da un browser nuovo accoda l’email, emette __Host-known e scrive la coppia in known_logins e new_device_login', async () => {
    const user = await newUser('recupero-browser-nuovo');
    const { backupCodes } = await activateTotp(owner(), user);
    expect(backupCodes.length).toBeGreaterThan(0);
    const before = await knownLoginsOf(user.id);

    const pending = await startTotpSignIn(user, { knownDevice: false, userAgent: CHROME_WINDOWS });
    const response = await call('/two-factor/verify-backup-code', {
      cookie: pending.cookie,
      userAgent: CHROME_WINDOWS,
      body: { code: backupCodes[0] },
    });
    expect(response.status).toBe(200);
    const id = issuedId(response);
    expect(knownLines(response)[0]).toMatch(MAX_AGE);
    const emails = await newDeviceEmails(user);
    expect(emails).toHaveLength(1);
    expect(emails[0]!.data).toEqual({ at: expect.any(String), device: DEVICE, securityUrl: SECURITY_URL });
    expect(await knownHashes(user.id)).toEqual([...before, deviceHashOf(id)].sort());
    expect(await platformAudit(owner(), user.id, ['new_device_login'])).toMatchObject([
      { actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
  });

  // Nota (9) del piano di ACC-T04: l'hook di ACC-005 è l'ultimo dopo l'endpoint, dopo quello che cancella la riga del
  // contatore per utente a verifica riuscita (ACC-004); un errore della sua istruzione (500 a sessione già creata) non
  // salta la pulizia. Il guasto colpisce solo le query con fra i parametri il device_hash del cookie mandato: un
  // identificativo ben formato che non è in known_logins, che ACC-005 riusa.
  it('ACC-004 ACC-005 00§4.2: se l’istruzione di ACC-005 fallisce in un login con verify-totp dopo un tentativo sbagliato, la risposta è 500 ma la riga di two_factor_failures è già cancellata; nessuna coppia, riga o email, nessun identificativo nel log, e il login successivo rifà il controllo', async () => {
    const user = await newUser('guasto-browser-nuovo');
    const { secret } = await activateTotp(owner(), user);
    const before = await knownLoginsOf(user.id);
    const id = newDeviceId();
    const hash = deviceHashOf(id);

    const pending = await startTotpSignIn(user, {
      knownDevice: false,
      cookie: knownCookie(id),
      userAgent: CHROME_WINDOWS,
    });
    const wrong = await call('/two-factor/verify-totp', {
      cookie: pending.cookie,
      userAgent: CHROME_WINDOWS,
      body: { code: wrongTotpCode(secret) },
    });
    expect(await statusAndCode(wrong)).toEqual({ status: 401, code: 'INVALID_CODE' });
    expect(await twoFactorFailuresOf(user.id), 'il tentativo sbagliato è contato').toMatchObject({ count: 1 });

    const { response, logged } = await withConsole(() =>
      withQueryFailure(
        (params) => params.includes(hash),
        () =>
          call('/two-factor/verify-totp', {
            cookie: pending.cookie,
            userAgent: CHROME_WINDOWS,
            body: { code: totpCode(secret) },
          }),
      ),
    );
    expect(response.status).toBe(500);
    expect(
      await twoFactorFailuresOf(user.id),
      'la riga del contatore è cancellata prima dell’hook di ACC-005',
    ).toBeUndefined();
    expect(await knownLoginsOf(user.id), 'nessuna coppia nuova').toEqual(before);
    expect(await newDeviceActions(user.id)).toEqual([]);
    expect(await newDeviceEmails(user)).toEqual([]);
    const text = logged.all.join('\n');
    expect(text, 'nessuna riga con l’identificativo').not.toContain(id);
    expect(text, 'nessuna riga con il suo hash').not.toContain(hash);
    expect(text.toLowerCase(), 'nessuna riga con l’indirizzo').not.toContain(user.email.toLowerCase());

    // Senza il guasto il login successivo dallo stesso browser rifà il controllo: email e coppia con lo stesso
    // identificativo.
    const login = await signInWithTotp(user, secret, {
      knownDevice: false,
      cookie: knownCookie(id),
      userAgent: CHROME_WINDOWS,
    });
    expect(issuedId(login.response)).toBe(id);
    expect(await newDeviceEmails(user)).toHaveLength(1);
    expect(await knownHashes(user.id)).toEqual([...before, hash].sort());
    expect(await twoFactorFailuresOf(user.id)).toBeUndefined();
  });
});

describe('sessioni emesse fuori dal login', () => {
  it('ACC-005 ACC-008: l’attivazione del TOTP (verify-totp con una sessione autenticata) da un browser senza __Host-known non accoda l’email, non emette il cookie e non scrive known_logins né new_device_login; il login successivo dallo stesso browser riceve l’email', async () => {
    const user = await newUser('attivazione-totp');
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { fromInvite: true, authenticatedSecondsAgo: 0 });
    const { secret } = await enableTotp(user, cookie);
    const before = await knownLoginsOf(user.id);

    const response = await call('/two-factor/verify-totp', {
      cookie,
      userAgent: CHROME_WINDOWS,
      body: { code: totpCode(secret) },
    });
    expect(response.status).toBe(200);
    expect(cookieValue(response, COOKIE.session), 'la verifica ruota la sessione').toBeDefined();
    expect(knownLines(response), 'nessun cookie __Host-known').toEqual([]);
    expect(await newDeviceEmails(user)).toEqual([]);
    expect(await knownLoginsOf(user.id)).toEqual(before);
    expect(await newDeviceActions(user.id)).toEqual([]);

    // Lo stesso browser, ancora senza __Host-known: il login con password e TOTP che segue è da un browser nuovo.
    const login = await signInWithTotp(user, secret, { knownDevice: false, userAgent: CHROME_WINDOWS });
    const id = issuedId(login.response);
    expect(await newDeviceEmails(user)).toHaveLength(1);
    expect(await knownHashes(user.id)).toEqual([...before, deviceHashOf(id)].sort());
  });

  it('ACC-005: /two-factor/disable da un browser senza __Host-known ruota la sessione ma non accoda l’email, non emette il cookie e non scrive known_logins né new_device_login; il login successivo dallo stesso browser la riceve', async () => {
    const user = await newUser('disattiva-browser');
    const { cookie } = await activateTotp(owner(), user);
    await insertPasskey(owner(), user.id);
    const before = await knownLoginsOf(user.id);
    const emailsBefore = (await newDeviceEmails(user)).length;
    const actionsBefore = (await newDeviceActions(user.id)).length;

    const response = await call('/two-factor/disable', {
      cookie,
      userAgent: CHROME_WINDOWS,
      body: { password: user.password },
    });
    expect(response.status).toBe(200);
    expect(cookieValue(response, COOKIE.session), 'la disattivazione ruota la sessione').toBeDefined();
    expect(knownLines(response), 'nessun cookie __Host-known').toEqual([]);
    expect(await newDeviceEmails(user)).toHaveLength(emailsBefore);
    expect(await knownLoginsOf(user.id)).toEqual(before);
    expect(await newDeviceActions(user.id)).toHaveLength(actionsBefore);

    // Lo stesso browser, ancora senza __Host-known: il login con la sola password (il TOTP è spento) è da un browser
    // nuovo.
    const login = await signIn(user, { knownDevice: false, userAgent: CHROME_WINDOWS });
    issuedId(login.response);
    expect(await newDeviceEmails(user)).toHaveLength(emailsBefore + 1);
  });

  it('ACC-005: /change-password con revokeOtherSessions: true da un browser senza __Host-known crea una sessione nuova ma non accoda l’email, non emette il cookie e non scrive known_logins né new_device_login; il login successivo dallo stesso browser la riceve', async () => {
    stubPwnedServiceClean();
    const user = await newUser('cambio-password-browser');
    const { cookie } = await signIn(user);
    const before = await knownLoginsOf(user.id);
    const password = `nuova-${randomUUID()}`;

    const response = await call('/change-password', {
      cookie,
      userAgent: CHROME_WINDOWS,
      body: { currentPassword: user.password, newPassword: password, revokeOtherSessions: true },
    });
    expect(response.status).toBe(200);
    expect(cookieValue(response, COOKIE.session), 'una sessione nuova').toBeDefined();
    expect(knownLines(response), 'nessun cookie __Host-known').toEqual([]);
    expect(await newDeviceEmails(user)).toEqual([]);
    expect(await knownLoginsOf(user.id)).toEqual(before);
    expect(await newDeviceActions(user.id)).toEqual([]);

    const login = await signIn({ ...user, password }, { knownDevice: false, userAgent: CHROME_WINDOWS });
    issuedId(login.response);
    expect(await newDeviceEmails(user)).toHaveLength(1);
  });
});

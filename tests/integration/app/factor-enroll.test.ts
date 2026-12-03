import { createHash } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { closeDb } from '@/server/db/client';
import { enqueueEmail } from '@/server/email/enqueue';
import { getAppBoss, stopAppBoss } from '@/server/jobs/app-boss';
import { ADMIN_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  call,
  changeSession,
  deleteQueuedEmails,
  insertPasskey,
  platformAudit,
  queuedEmails,
  sessionOf,
  signIn,
  statusAndCode,
} from '../../fixtures/auth-flows';
import { withConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { FAILURE_CODE, withQueryFailure } from '../../fixtures/db-failure';

// Link di conferma per il primo fattore (03 ACC-008, §Plugin `sessionPolicy`, «Link di conferma per il primo fattore»;
// ACC-T03). POST /api/auth/factor-enroll/request (solo su app, sessione password di un utente senza secondi fattori)
// accoda l'email con il link https://app.{{DOMINIO}}/sicurezza/conferma/<token> (qui http://app.localhost:3000) cifrato
// nel lavoro, e scrive in verification solo `factor-enroll:<SHA-256 esadecimale del token>`, valore l'id dell'utente,
// scadenza 15 minuti; una richiesta entro 1 minuto dalla precedente non accoda nulla. POST factor-enroll/confirm
// { token }: sessione password dello stesso utente, consumo monouso (riga assente o scaduta → 410), factorEnrollUntil =
// adesso + 10 minuti sulla sola sessione corrente, riga factor_enroll_confirmed. Le date si retrodatano con il
// proprietario (00 §5). Nota (o) della sesta revisione: se l'email non si accoda (send di pg-boss, o già il suo avvio
// con getAppBoss) la richiesta risponde 500 FACTOR_ENROLL_EMAIL_NOT_QUEUED, cancella la riga appena scritta e scrive nel
// log la causa senza l'indirizzo; i guasti si simulano una volta sola, con un errore che cita l'indirizzo dell'utente.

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
const LINK = /^http:\/\/app\.localhost:3000\/sicurezza\/conferma\/([A-Za-z0-9_-]{43})$/;
const MINUTE_MS = 60_000;
const CAUSE = 'coda dei lavori non raggiungibile';

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

afterEach(() => {
  // Anche dopo un test interrotto: nessun guasto armato resta al test successivo. vi.fn(impl) torna all'implementazione
  // vera; restoreAllMocks ripristina gli spy di vi.spyOn (send dell'istanza pg-boss dell'app, console, pool).
  vi.mocked(enqueueEmail).mockReset();
  vi.mocked(getAppBoss).mockReset();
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

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const request = (cookie: string, host?: string) => call('/factor-enroll/request', { host, cookie, body: {} });
const confirm = (cookie: string | undefined, token: string) =>
  call('/factor-enroll/confirm', { cookie, body: { token } });
const registerOptions = (cookie: string) => call('/passkey/generate-register-options', { cookie, method: 'GET' });

interface VerificationRow {
  identifier: string;
  value: string;
  expiresAt: Date;
}

async function enrollRowsOf(userId: string): Promise<VerificationRow[]> {
  const result = await owner().query<VerificationRow>(
    `SELECT "identifier", "value", "expiresAt" FROM public."verification"
      WHERE "identifier" LIKE 'factor-enroll:%' AND "value" = $1`,
    [userId],
  );
  return result.rows;
}

/** Il token del link dell'ultima email di conferma accodata per l'utente. */
async function lastToken(user: TestUser): Promise<string> {
  const emails = await queuedEmails(user.email, 'factor-enroll-confirm');
  expect(emails.length, 'email di conferma accodata').toBeGreaterThan(0);
  const link = emails.at(-1)!.secrets?.link;
  expect(typeof link, 'il link sta nei segreti cifrati').toBe('string');
  const match = LINK.exec(link as string);
  expect(match, `forma del link: ${String(link)}`).not.toBeNull();
  return match![1]!;
}

/** Un utente senza fattori con una sessione password di login, e il token del link che ha chiesto. */
async function requested(label: string): Promise<{ user: TestUser; cookie: string; token: string }> {
  const user = await newUser(label);
  const { cookie } = await signIn(user);
  expect((await request(cookie)).status, 'factor-enroll/request').toBe(200);
  return { user, cookie, token: await lastToken(user) };
}

describe('factor-enroll/request', () => {
  it('ACC-008: accoda l’email con il link cifrato nel lavoro, e in verification c’è solo l’hash del token, con l’id dell’utente e 15 minuti di validità', async () => {
    const started = Date.now();
    const { user, token } = await requested('richiesta');
    const rows = await enrollRowsOf(user.id);
    expect(rows.map((row) => row.identifier)).toEqual([`factor-enroll:${sha256(token)}`]);
    const expiresIn = rows[0]!.expiresAt.getTime() - started;
    expect(expiresIn).toBeGreaterThan(14 * MINUTE_MS);
    expect(expiresIn).toBeLessThanOrEqual(15 * MINUTE_MS + 5_000);
    const plain = await owner().query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public."verification" WHERE "identifier" LIKE $1 OR "value" LIKE $1`,
      [`%${token}%`],
    );
    expect(plain.rows[0]!.n, 'il token in chiaro non sta in verification').toBe(0);
    const jobs = await rolePool('jobs').query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'email.send' AND data::text LIKE $1`,
      [`%${token}%`],
    );
    expect(jobs.rows[0]!.n, 'il token in chiaro non sta in pgboss.job').toBe(0);
  });

  it('ACC-008: una seconda richiesta entro 1 minuto risponde allo stesso modo senza accodare una seconda email né cambiare la riga; dopo 1 minuto parte un link nuovo e il vecchio sparisce', async () => {
    const { user, cookie, token } = await requested('richiesta-ripetuta');
    const [first] = await enrollRowsOf(user.id);
    expect((await request(cookie)).status).toBe(200);
    expect(await queuedEmails(user.email, 'factor-enroll-confirm')).toHaveLength(1);
    expect(await enrollRowsOf(user.id)).toEqual([first]);

    await owner().query(
      `UPDATE public."verification" SET "createdAt" = "createdAt" - interval '61 seconds',
              "updatedAt" = "updatedAt" - interval '61 seconds'
        WHERE "identifier" LIKE 'factor-enroll:%' AND "value" = $1`,
      [user.id],
    );
    expect((await request(cookie)).status).toBe(200);
    expect(await queuedEmails(user.email, 'factor-enroll-confirm')).toHaveLength(2);
    const newToken = await lastToken(user);
    expect(newToken).not.toBe(token);
    expect((await enrollRowsOf(user.id)).map((row) => row.identifier)).toEqual([`factor-enroll:${sha256(newToken)}`]);
  });

  it('ACC-008: risponde 403 a un utente che ha già un fattore e a una sessione che non è password, e 404 su admin', async () => {
    const withFactor = await newUser('richiesta-con-passkey');
    await insertPasskey(owner(), withFactor.id);
    const { cookie } = await signIn(withFactor);
    expect((await request(cookie)).status, 'utente con una passkey').toBe(403);

    const strong = await newUser('richiesta-sessione-forte');
    const strongSession = await signIn(strong);
    await changeSession(owner(), strongSession.cookie, { kind: 'password_totp', authenticatedSecondsAgo: 10 });
    expect((await request(strongSession.cookie)).status, 'sessione password_totp').toBe(403);

    const onAdmin = await newUser('richiesta-admin');
    const adminSession = await signIn(onAdmin, { host: ADMIN_HOST });
    expect((await request(adminSession.cookie, ADMIN_HOST)).status, 'su admin').toBe(404);
    for (const user of [withFactor, strong, onAdmin]) {
      expect(await queuedEmails(user.email, 'factor-enroll-confirm'), user.email).toEqual([]);
    }
  });
});

describe('factor-enroll/request con l’email che non si accoda', () => {
  const NOT_QUEUED = { status: 500, code: 'FACTOR_ENROLL_EMAIL_NOT_QUEUED' };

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
    'ACC-008 00§4.2: se l’email del link non si accoda ($failure) factor-enroll/request risponde 500 FACTOR_ENROLL_EMAIL_NOT_QUEUED, non lascia la riga factor-enroll: né l’email, scrive nel log la causa senza l’indirizzo, e una richiesta subito dopo manda il link',
    async ({ arm }) => {
      const user = await newUser('email-non-accodata');
      const { cookie } = await signIn(user);
      await arm(user);
      const { response, logged } = await withConsole(() => request(cookie));
      expect(await statusAndCode(response)).toEqual(NOT_QUEUED);
      expect(await enrollRowsOf(user.id), 'nessuna riga factor-enroll:').toEqual([]);
      expect(await queuedEmails(user.email, 'factor-enroll-confirm'), 'nessuna email accodata').toEqual([]);
      const causes = logged.errors.filter((line) => line.includes(CAUSE));
      expect(causes, 'una sola riga di console.error con la causa').toHaveLength(1);
      expect(causes[0], 'l’indirizzo sostituito').toContain('<indirizzo>');
      expect(logged.all.join('\n').toLowerCase(), 'nessuna riga con l’indirizzo').not.toContain(
        user.email.toLowerCase(),
      );

      // La richiesta fallita non conta per il minuto: quella subito dopo accoda il link.
      expect((await request(cookie)).status, 'la richiesta subito dopo').toBe(200);
      expect(await queuedEmails(user.email, 'factor-enroll-confirm')).toHaveLength(1);
      const token = await lastToken(user);
      expect((await enrollRowsOf(user.id)).map((row) => row.identifier)).toEqual([`factor-enroll:${sha256(token)}`]);
    },
  );

  it('ACC-008 00§4.2: se l’email non si accoda e non si cancella nemmeno la riga, factor-enroll/request risponde 500 FACTOR_ENROLL_EMAIL_NOT_QUEUED, la riga resta, e il log ha la causa e il DbError senza l’indirizzo né l’identificatore della riga', async () => {
    const user = await newUser('email-e-riga');
    const { cookie } = await signIn(user);
    vi.mocked(enqueueEmail).mockRejectedValueOnce(new Error(`${CAUSE} (destinatario ${user.email})`));
    // Il guasto colpisce la sola cancellazione della riga del link (identificatore factor-enroll: e utente fra i
    // parametri): la scrittura della riga passa da una transazione con una connessione del pool, non da pool.query.
    const { response, logged } = await withConsole(() =>
      withQueryFailure(
        (params) =>
          params.includes(user.id) &&
          params.some((value) => typeof value === 'string' && value.startsWith('factor-enroll:')),
        () => request(cookie),
      ),
    );
    expect(await statusAndCode(response)).toEqual(NOT_QUEUED);
    const rows = await enrollRowsOf(user.id);
    expect(rows, 'la riga resta').toHaveLength(1);
    const causes = logged.errors.filter((line) => line.includes(CAUSE));
    expect(causes, 'una sola riga di console.error con la causa').toHaveLength(1);
    expect(causes[0], 'l’indirizzo sostituito').toContain('<indirizzo>');
    expect(
      logged.errors.some((line) => line.includes(FAILURE_CODE) && !line.includes(CAUSE)),
      `una riga di console.error con il DbError (${FAILURE_CODE}), distinta da quella della causa`,
    ).toBe(true);
    const text = logged.all.join('\n');
    expect(text.toLowerCase(), 'nessuna riga con l’indirizzo').not.toContain(user.email.toLowerCase());
    expect(text, 'nessuna riga con l’identificatore della riga').not.toContain(rows[0]!.identifier);
  });
});

describe('factor-enroll/confirm', () => {
  it('ACC-008: la conferma dalla sessione di un altro utente risponde 403 e non consuma il token', async () => {
    const { user, token } = await requested('conferma-altro-utente');
    const other = await newUser('conferma-intruso');
    const { cookie } = await signIn(other);
    expect((await confirm(cookie, token)).status).toBe(403);
    expect(await enrollRowsOf(user.id)).toHaveLength(1);
    expect((await sessionOf(owner(), cookie))!.factorEnrollUntil).toBeNull();
  });

  it('ACC-008: senza sessione la conferma risponde 401 e non consuma il token', async () => {
    const { user, token } = await requested('conferma-anonima');
    expect((await confirm(undefined, token)).status).toBe(401);
    expect(await enrollRowsOf(user.id)).toHaveLength(1);
  });

  it('ACC-008: la conferma riuscita consuma il token, imposta factorEnrollUntil a 10 minuti sulla sola sessione corrente e scrive factor_enroll_confirmed; il token usato due volte risponde 410', async () => {
    const { user, cookie, token } = await requested('conferma');
    const otherSession = await signIn(user);
    const started = Date.now();
    expect((await confirm(cookie, token)).status).toBe(200);
    expect(await enrollRowsOf(user.id)).toEqual([]);
    const until = (await sessionOf(owner(), cookie))!.factorEnrollUntil;
    expect(until, 'factorEnrollUntil sulla sessione corrente').not.toBeNull();
    expect(until!.getTime() - started).toBeGreaterThan(9 * MINUTE_MS);
    expect(until!.getTime() - started).toBeLessThanOrEqual(10 * MINUTE_MS + 5_000);
    expect((await sessionOf(owner(), otherSession.cookie))!.factorEnrollUntil, 'l’altra sessione no').toBeNull();
    expect(await platformAudit(owner(), user.id, ['factor_enroll_confirmed'])).toMatchObject([
      { actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);

    expect((await confirm(cookie, token)).status, 'secondo uso').toBe(410);
    expect(await platformAudit(owner(), user.id, ['factor_enroll_confirmed'])).toHaveLength(1);
  });

  it('ACC-008: il link scaduto (expiresAt retrodatato oltre i 15 minuti) risponde 410 e non abilita la sessione', async () => {
    const { user, cookie, token } = await requested('conferma-scaduta');
    await owner().query(
      `UPDATE public."verification" SET "expiresAt" = now() - interval '1 second'
        WHERE "identifier" LIKE 'factor-enroll:%' AND "value" = $1`,
      [user.id],
    );
    expect((await confirm(cookie, token)).status).toBe(410);
    expect((await sessionOf(owner(), cookie))!.factorEnrollUntil).toBeNull();
  });

  it('ACC-008: dopo la conferma la sessione confermata riceve le opzioni di registrazione della passkey, un’altra sessione dello stesso utente no, e la confermata perde il permesso a factorEnrollUntil passato', async () => {
    const { user, cookie, token } = await requested('conferma-registrazione');
    const otherSession = await signIn(user);
    expect(await statusAndCode(await registerOptions(cookie)), 'prima della conferma').toEqual({
      status: 403,
      code: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
    });
    expect((await confirm(cookie, token)).status).toBe(200);
    expect((await registerOptions(cookie)).status, 'sessione confermata').toBe(200);
    expect(await statusAndCode(await registerOptions(otherSession.cookie)), 'altra sessione').toEqual({
      status: 403,
      code: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
    });

    await changeSession(owner(), cookie, { factorEnrollInSeconds: -1 });
    expect(await statusAndCode(await registerOptions(cookie)), 'dopo i 10 minuti').toEqual({
      status: 403,
      code: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
    });
    await changeSession(owner(), cookie, { factorEnrollInSeconds: 60 });
    const enable = await call('/two-factor/enable', { cookie, body: { password: user.password } });
    expect(enable.status, 'la conferma vale anche per il TOTP').toBe(200);
  });
});

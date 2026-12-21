import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { getAuth } from '@/server/auth/auth';
import { reservePasswordResetEmail } from '@/server/db/auth-counters';
import { closeDb } from '@/server/db/client';
import { enqueueEmail } from '@/server/email/enqueue';
import { getAppBoss, stopAppBoss } from '@/server/jobs/app-boss';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  activateTotp,
  bodyOf,
  call,
  deleteLoginFailures,
  deleteQueuedEmails,
  platformActions,
  platformAudit,
  queuedEmails,
  sessionOf,
  signIn,
  startTotpSignIn,
  verificationRowsOf,
} from '../../fixtures/auth-flows';
import { captureConsole, type Logged, withConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { FAILURE_CODE, withQueryFailure } from '../../fixtures/db-failure';

// Guasti del recupero della password (03 ACC-013 e §Better Auth; ACC-T04, note (8)(b), (8)(c) e (13) del piano), sul
// modello di factor-enroll.test.ts. Chi riceve un link lo decide l'hook databaseHooks.verification.create.before dentro
// /request-password-reset: legge l'account credential dell'utente (findCredentialAccount) e riserva l'invio
// (reservePasswordResetEmail di auth-counters.ts, riga password-reset-sent:<id> di 2 minuti); se una delle due non
// riesce l'hook scrive nel log la causa senza l'indirizzo e non lascia nascere la riga del link, e la risposta resta
// quella di un'email sconosciuta. sendResetPassword prende da sé gli errori dell'accodamento: log senza l'indirizzo e
// riserva cancellata, così una richiesta subito dopo manda il link. onPasswordReset, dopo la scrittura della password e
// la revoca delle sessioni, cancella le righe 2fa-* e gli altri link dell'utente, scrive password_reset e accoda
// password-reset-done (se non si accoda, solo il log): se la cancellazione non riesce gli altri due passi si fanno lo
// stesso e poi l'errore risale (500); se non si scrive password_reset l'errore risale e l'email non parte. Stesso ordine
// nell'hook dopo /change-password: le righe 2fa-*, poi password_changed anche se la cancellazione non è riuscita, poi
// l'errore. Limite noto: se durante la revoca del reset una riga session_revoked non si scrive, l'endpoint esce con 500
// prima di onPasswordReset, a password già cambiata e sessioni già cancellate.
// I guasti valgono una volta sola: l'accodamento (send dell'istanza pg-boss dell'app, getAppBoss, enqueueEmail) e la
// riserva con vi.mock e importOriginal, con un errore che cita l'indirizzo; le query del pool dell'app con
// withQueryFailure, con una condizione sui parametri che distinguono ciascuna query, mai sul solo id dell'utente (la
// stessa condizione colpirebbe prima findUserById e la cancellazione delle sessioni di Better Auth). I link per
// /reset-password si scrivono con createVerificationValue fuori da un endpoint, come in pwned-check.test.ts, così l'hook
// che decide chi riceve un link non li controlla; il servizio delle password trapelate è simulato senza corrispondenze.

vi.mock('@/server/email/enqueue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/email/enqueue')>();
  return { ...actual, enqueueEmail: vi.fn(actual.enqueueEmail) };
});
vi.mock('@/server/jobs/app-boss', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/jobs/app-boss')>();
  return { ...actual, getAppBoss: vi.fn(actual.getAppBoss) };
});
vi.mock('@/server/db/auth-counters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/db/auth-counters')>();
  return { ...actual, reservePasswordResetEmail: vi.fn(actual.reservePasswordResetEmail) };
});

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
/** Il prefisso salvato dei link di recupero (verification.storeIdentifier, 03 ACC-013): mai il token. */
const LINK_PREFIX = 'reset-password-sha256:';
/** Il prefisso delle riserve dell'invio del link, `password-reset-sent:<id>` (03, nota (8)(b) del piano di ACC-T04). */
const RESERVATION_PREFIX = 'password-reset-sent:';
/** Il prefisso delle sessioni provvisorie del TOTP (righe `2fa-<id>`, con valore l'id dell'utente). */
const PENDING_TOTP_PREFIX = '2fa-';
/** platform.passwordReset.minIntervalSeconds: un link ogni 2 minuti per account (03, note della fase test, (d)). */
const RESET_INTERVAL_SECONDS = 120;
const CAUSE = 'coda dei lavori non raggiungibile';
const RESERVATION_CAUSE = 'riserva del link non riuscita';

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
  vi.mocked(reservePasswordResetEmail).mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await deleteLoginFailures(createdUsers.map((user) => user.email));
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

const newPassword = () => `nuova-${randomUUID()}`;
const requestReset = (email: string) => call('/request-password-reset', { body: { email } });
const resetPassword = (token: string, password: string) =>
  call('/reset-password', { body: { token, newPassword: password } });
const changePassword = (user: TestUser, cookie: string, password: string) =>
  call('/change-password', { cookie, body: { currentPassword: user.password, newPassword: password } });

/** Il servizio delle password trapelate simulato: nessuna corrispondenza, così la password nuova si accetta subito. */
function stubPwnedServiceClean(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('0000000000000000000000000000000000A:1\r\n', { status: 200 })),
  );
}

interface Answer {
  status: number;
  body: Record<string, unknown> | null;
}

/** Lo stato e il corpo della risposta (il corpo si consuma). */
async function answerOf(response: Response): Promise<Answer> {
  return { status: response.status, body: await bodyOf(response) };
}

/** La risposta di /request-password-reset per un'email che non esiste, con la console muta. */
async function unknownEmailAnswer(): Promise<Answer> {
  const { result } = await captureConsole(async () =>
    answerOf(await requestReset(`prova-sconosciuta-${randomUUID()}@prove.invalid`)),
  );
  return result;
}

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

/** Gli identificatori delle righe di verification dell'utente (valore = il suo id) con il prefisso dato. */
async function identifiersOf(userId: string, prefix: string): Promise<string[]> {
  return (await verificationRowsOf(userId))
    .map((row) => row.identifier)
    .filter((identifier) => identifier.startsWith(prefix));
}

/**
 * L'email del modello dato non si accoda, una volta sola, con un errore che cita l'indirizzo del destinatario; le altre
 * email si accodano con l'implementazione vera.
 */
function failEmailOnce(template: string): void {
  const real = vi.mocked(enqueueEmail).getMockImplementation();
  expect(real, 'l’implementazione vera di enqueueEmail').toBeDefined();
  let armed = true;
  vi.mocked(enqueueEmail).mockImplementation(async (boss, email, options) => {
    const name: string = email.template;
    if (armed && name === template) {
      armed = false;
      throw new Error(`${CAUSE} (destinatario ${email.to})`);
    }
    return real!(boss, email, options);
  });
}

/** Nessuna riga della console riporta l'indirizzo, in qualunque maiuscolo (00 §4.2). */
function expectNoAddress(logged: Logged, email: string): void {
  expect(logged.all.join('\n').toLowerCase(), 'nessuna riga della console con l’indirizzo').not.toContain(
    email.toLowerCase(),
  );
}

describe('/request-password-reset con l’email del link che non si accoda', () => {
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
    'ACC-013 00§4.2: se l’email del link non si accoda ($failure) la risposta è uguale a quella di un’email sconosciuta, nessun lavoro password-reset è accodato, la riserva password-reset-sent: dell’utente non resta, il log ha una sola riga con la causa e nessuna con l’indirizzo, e una richiesta subito dopo accoda il link',
    async ({ arm }) => {
      const user = await newUser('link-non-accodato');
      const unknown = await unknownEmailAnswer();
      expect(unknown.status, 'la risposta generica a un’email sconosciuta').toBe(200);

      await arm(user);
      const { response, logged } = await withConsole(() => requestReset(user.email));
      expect(await answerOf(response), 'la stessa risposta di un’email sconosciuta').toEqual(unknown);
      expect(await queuedEmails(user.email, 'password-reset'), 'nessun lavoro del link').toEqual([]);
      expect(await identifiersOf(user.id, RESERVATION_PREFIX), 'nessuna riserva dell’utente').toEqual([]);
      const causes = logged.errors.filter((line) => line.includes(CAUSE));
      expect(causes, 'una sola riga di console.error con la causa').toHaveLength(1);
      expect(causes[0], 'l’indirizzo sostituito').toContain('<indirizzo>');
      expectNoAddress(logged, user.email);

      // La richiesta che non ha accodato l'email non conta per i 2 minuti: quella subito dopo accoda il link.
      expect((await requestReset(user.email)).status, 'la richiesta subito dopo').toBe(200);
      expect(await queuedEmails(user.email, 'password-reset'), 'il link accodato').toHaveLength(1);
    },
  );
});

describe('/request-password-reset con la lettura dell’account o la riserva che non riescono', () => {
  it('ACC-013 00§4.2: con la lettura dell’account credential che non riesce la risposta è uguale a quella di un’email sconosciuta, non nasce nessuna riga di verification dell’utente né un lavoro email.send, e il log ha il guasto senza l’indirizzo', async () => {
    const user = await newUser('lettura-account-fallita');
    const unknown = await unknownEmailAnswer();
    expect(unknown.status, 'la risposta generica a un’email sconosciuta').toBe(200);

    // findCredentialAccount: l'id dell'utente e 'credential' fra i parametri (userId, providerId, accountId).
    const { response, logged } = await withConsole(() =>
      withQueryFailure(
        (params) => params.includes(user.id) && params.includes('credential'),
        () => requestReset(user.email),
      ),
    );
    expect(await answerOf(response), 'la stessa risposta di un’email sconosciuta').toEqual(unknown);
    expect(await verificationRowsOf(user.id), 'nessuna riga di verification dell’utente').toEqual([]);
    expect(await queuedEmails(user.email), 'nessun lavoro email.send').toEqual([]);
    expect(
      logged.errors.some((line) => line.includes(FAILURE_CODE)),
      `una riga di console.error con il guasto (${FAILURE_CODE})`,
    ).toBe(true);
    expectNoAddress(logged, user.email);
  });

  it('ACC-013 00§4.2: con la riserva dell’invio che non riesce una volta la risposta è uguale a quella di un’email sconosciuta, senza righe reset-password-sha256: né password-reset-sent: dell’utente né lavori email.send, e il log ha una sola riga con la causa e nessuna con l’indirizzo', async () => {
    const user = await newUser('riserva-fallita');
    const unknown = await unknownEmailAnswer();
    expect(unknown.status, 'la risposta generica a un’email sconosciuta').toBe(200);

    vi.mocked(reservePasswordResetEmail).mockRejectedValueOnce(
      new Error(`${RESERVATION_CAUSE} (destinatario ${user.email})`),
    );
    const { response, logged } = await withConsole(() => requestReset(user.email));
    expect(await answerOf(response), 'la stessa risposta di un’email sconosciuta').toEqual(unknown);
    expect(reservePasswordResetEmail, 'la riserva tentata per l’utente').toHaveBeenCalledWith(
      user.id,
      RESET_INTERVAL_SECONDS,
    );
    expect(await identifiersOf(user.id, LINK_PREFIX), 'nessun link dell’utente').toEqual([]);
    expect(await identifiersOf(user.id, RESERVATION_PREFIX), 'nessuna riserva dell’utente').toEqual([]);
    expect(await queuedEmails(user.email), 'nessun lavoro email.send').toEqual([]);
    const causes = logged.errors.filter((line) => line.includes(RESERVATION_CAUSE));
    expect(causes, 'una sola riga di console.error con la causa').toHaveLength(1);
    expectNoAddress(logged, user.email);
  });
});

describe('onPasswordReset con una scrittura o l’email di conferma che non riescono', () => {
  it('ACC-013 00§4.2: se l’email password-reset-done non si accoda il reset riesce lo stesso: password_reset è scritto, la password nuova vale, nessuna email di conferma è accodata e il log ha la causa senza l’indirizzo', async () => {
    stubPwnedServiceClean();
    const user = await newUser('conferma-non-accodata');
    const token = await resetToken(user.id);
    const password = newPassword();

    failEmailOnce('password-reset-done');
    const { response, logged } = await withConsole(() => resetPassword(token, password));
    expect(response.status).toBe(200);
    expect(enqueueEmail, 'l’email di conferma tentata').toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ to: user.email, template: 'password-reset-done' }),
    );
    expect(await platformAudit(owner(), user.id, ['password_reset'])).toMatchObject([
      { action: 'password_reset', actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
    expect(await queuedEmails(user.email, 'password-reset-done'), 'nessuna email di conferma').toEqual([]);
    const causes = logged.errors.filter((line) => line.includes(CAUSE));
    expect(causes, 'una sola riga di console.error con la causa').toHaveLength(1);
    expectNoAddress(logged, user.email);
    await signIn({ ...user, password });
  });

  it('ACC-013 OPS-020: se in onPasswordReset non riesce la cancellazione delle righe 2fa-* e degli altri link, /reset-password risponde 500, ma password_reset è scritto, l’email password-reset-done è accodata e la password nuova vale', async () => {
    stubPwnedServiceClean();
    const user = await newUser('reset-pulizia-fallita');
    const token = await resetToken(user.id);
    const password = newPassword();

    // La cancellazione ha fra i parametri i due prefissi: '2fa-%' e 'reset-password-sha256:%' (nota (8)(c)).
    const { response } = await withConsole(() =>
      withQueryFailure(
        (params) => params.includes('reset-password-sha256:%'),
        () => resetPassword(token, password),
      ),
    );
    expect(response.status).toBe(500);
    expect(await platformAudit(owner(), user.id, ['password_reset'])).toMatchObject([
      { action: 'password_reset', actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
    expect(await queuedEmails(user.email, 'password-reset-done'), 'l’email di conferma accodata').toHaveLength(1);
    await signIn({ ...user, password });
  });

  it('ACC-013 OPS-020: se in onPasswordReset non si scrive password_reset, /reset-password risponde 500: le righe 2fa-* dell’utente sono già cancellate, l’email password-reset-done non parte e la password nuova vale', async () => {
    stubPwnedServiceClean();
    const user = await newUser('reset-registro-fallito');
    await activateTotp(owner(), user);
    await startTotpSignIn(user);
    expect(
      await identifiersOf(user.id, PENDING_TOTP_PREFIX),
      'una sessione provvisoria del TOTP aperta prima del reset',
    ).not.toEqual([]);
    const token = await resetToken(user.id);
    const password = newPassword();

    const { response } = await withConsole(() =>
      withQueryFailure(
        (params) => params.includes('password_reset'),
        () => resetPassword(token, password),
      ),
    );
    expect(response.status).toBe(500);
    expect(await identifiersOf(user.id, PENDING_TOTP_PREFIX), 'le righe 2fa-* sono cancellate').toEqual([]);
    expect(await platformActions(owner(), user.id, ['password_reset'])).toEqual([]);
    expect(await queuedEmails(user.email, 'password-reset-done'), 'nessuna email di conferma').toEqual([]);
    await startTotpSignIn({ ...user, password });
  });
});

describe('hook dopo /change-password con una scrittura che non riesce', () => {
  it('ACC-013 OPS-020: se dopo /change-password non riesce la cancellazione delle righe 2fa-*, la risposta è 500, ma password_changed è scritto e la password nuova vale', async () => {
    stubPwnedServiceClean();
    const user = await newUser('cambio-pulizia-fallita');
    const { cookie } = await signIn(user);
    const password = newPassword();

    // La cancellazione dopo /change-password ha fra i parametri il solo prefisso '2fa-%' (nota (8)(c)).
    const { response } = await withConsole(() =>
      withQueryFailure(
        (params) => params.includes('2fa-%'),
        () => changePassword(user, cookie, password),
      ),
    );
    expect(response.status).toBe(500);
    expect(await platformAudit(owner(), user.id, ['password_changed'])).toMatchObject([
      { action: 'password_changed', actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
    await signIn({ ...user, password });
  });

  it('ACC-013 OPS-020: se dopo /change-password non si scrive password_changed, la risposta è 500, ma le righe 2fa-* dell’utente sono già cancellate e la password nuova vale', async () => {
    stubPwnedServiceClean();
    const user = await newUser('cambio-registro-fallito');
    const { cookie } = await activateTotp(owner(), user);
    await startTotpSignIn(user);
    expect(
      await identifiersOf(user.id, PENDING_TOTP_PREFIX),
      'una sessione provvisoria del TOTP aperta prima del cambio',
    ).not.toEqual([]);
    const password = newPassword();

    const { response } = await withConsole(() =>
      withQueryFailure(
        (params) => params.includes('password_changed'),
        () => changePassword(user, cookie, password),
      ),
    );
    expect(response.status).toBe(500);
    expect(await identifiersOf(user.id, PENDING_TOTP_PREFIX), 'le righe 2fa-* sono cancellate').toEqual([]);
    expect(await platformActions(owner(), user.id, ['password_changed'])).toEqual([]);
    await startTotpSignIn({ ...user, password });
  });
});

// Nota (8)(c) del piano di ACC-T04: le righe session_revoked della revoca al reset le scrivono gli hook
// session.delete.after, accodati senza onError ed eseguiti dopo la scrittura della password; il primo che fallisce
// salta i successivi, e runWithTransaction di resetCredentialPassword rilancia il suo errore prima di onPasswordReset.
describe('limite noto della revoca delle sessioni al reset', () => {
  it('ACC-013 OPS-020: se durante la revoca delle sessioni del reset la prima riga session_revoked non si scrive, /reset-password risponde 500 a password già cambiata: le due sessioni aperte sono cancellate, nessuna delle due ha la riga session_revoked, non c’è password_reset, l’email di conferma non parte e la password nuova vale', async () => {
    stubPwnedServiceClean();
    const user = await newUser('limite-revoca');
    const sessions = [await signIn(user), await signIn(user)];
    const ids = await Promise.all(sessions.map(async ({ cookie }) => (await sessionOf(owner(), cookie))!.id));
    const token = await resetToken(user.id);
    const password = newPassword();

    // Una volta sola, sulla prima scrittura session_revoked della richiesta.
    let failed = false;
    const { response } = await withConsole(() =>
      withQueryFailure(
        (params) => {
          if (failed || !params.includes('session_revoked')) return false;
          failed = true;
          return true;
        },
        () => resetPassword(token, password),
      ),
    );
    expect(failed, 'la prima scrittura session_revoked è fallita').toBe(true);
    expect(response.status).toBe(500);
    for (const { cookie } of sessions) {
      expect(await sessionOf(owner(), cookie), 'la sessione aperta prima è cancellata').toBeUndefined();
    }
    const revoked = (await platformAudit(owner(), user.id, ['session_revoked'])).filter((row) =>
      ids.includes(row.object_id ?? ''),
    );
    expect(revoked, 'nessuna riga session_revoked per le due sessioni').toEqual([]);
    expect(await platformActions(owner(), user.id, ['password_reset'])).toEqual([]);
    expect(await queuedEmails(user.email, 'password-reset-done'), 'nessuna email di conferma').toEqual([]);
    await signIn({ ...user, password });
  });
});

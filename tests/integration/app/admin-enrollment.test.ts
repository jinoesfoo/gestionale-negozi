import { afterAll, describe, expect, it } from 'vitest';
import { command as grantCommand } from '@/cli/commands/admin-grant';
import { type CliIo, runCli } from '@/cli/run';
import { resolveAdminAccess } from '@/server/auth/admin-access';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import {
  ADMIN_ORIGIN,
  changePlatformAdmin,
  DEV_RP_ID,
  ENROLLMENT_LINK,
  enrollmentTokenOf,
  insertEnrollmentToken,
  newEnrollmentToken,
  nominateAdmin,
} from '../../fixtures/admin';
import { ADMIN_HOST, cookiePair, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  bodyOf,
  call,
  changeSession,
  COOKIE,
  deleteQueuedEmails,
  expireResetLock,
  expiresCookie,
  passkeysOf,
  platformActions,
  sessionOf,
  sessionsOf,
  setCookieLines,
  statusAndCode,
  writeResetLock,
} from '../../fixtures/auth-flows';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import { validCliEnv } from '../../fixtures/env';
import {
  type AuthenticationOptions,
  createSoftAuthenticator,
  type RegistrationOptions,
  type SoftAuthenticator,
} from '../../fixtures/webauthn';

// Il link di registrazione della passkey dell'amministratore (07 §Area e accesso, ADM-011; 03 §Plugin `sessionPolicy`,
// ACC-008; ADM-T01, note (1), (5) e (7) del piano):
// - POST /api/auth/admin-enrollment/start { token } del plugin del progetto admin-enrollment, solo sull'host admin
//   (su app l'elenco per host risponde 404 e il link non si consuma). In una transazione di app_user
//   admin_enrollment_claim(sha256(token)), il blocco account-reset-lock:<id> e platform_admin_since(id): un token che
//   non ha la forma di 43 caratteri base64url, già usato, scaduto o inesistente → 410 ENROLLMENT_LINK_INVALID; con il
//   blocco valido la transazione si annulla (il link resta usabile) → 409 ACCOUNT_RESET_IN_PROGRESS; con l'utente non
//   più amministratore si annulla → 410. Altrimenti una sessione kind 'enrollment' (rememberMe false, authenticatedAt
//   adesso, originHost admin, passkeyId nullo) con il suo cookie, e il link usato. Nel registro di piattaforma la
//   conferma scrive solo la riga session_created della sessione nata (OPS-020, hook di sessionPolicy), nessuna email.
// - La sessione enrollment serve solo a /passkey/generate-register-options e /passkey/verify-registration (403
//   ENROLLMENT_SESSION altrove), anche dopo più di 5 minuti dalla conferma (vale 30 minuti, ACC-007). Dopo la
//   registrazione la riga della sessione non c'è più, la risposta fa scadere il cookie di sessione e il registro di
//   piattaforma ha passkey_added.
// - Le cerimonie WebAuthn si fanno con l'autenticatore software dei test (tests/fixtures/webauthn.ts), che firma per
//   l'rpID delle opzioni (in sviluppo e nei test app.localhost) con l'origine http://admin.localhost:3000; il login con
//   la passkey su admin scrive in session.passkeyId l'id della riga di passkey con credentialID = response.id, e
//   resolveAdminAccess(headers) lo accetta.
// In fase test il plugin, il modulo admin-access e la tabella non ci sono: il file fallisce al caricamento.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
/** Le email degli utenti creati da admin:grant: si cancellano alla fine, cercandoli per email. */
const commandEmails: string[] = [];

/** Il cookie della sfida WebAuthn del plugin passkey (advanced.webAuthnChallengeCookie, con il prefisso). */
const CHALLENGE_COOKIE = '__Host-ba.better-auth-passkey';
const MINUTE_SECONDS = 60;

afterAll(async () => {
  const fromCommand = await owner().query<{ id: string }>(
    'SELECT "id" FROM public."user" WHERE "email" = ANY($1::text[])',
    [commandEmails],
  );
  const ids = [...createdUsers.map((user) => user.id), ...fromCommand.rows.map((row) => row.id)];
  await deleteQueuedEmails([...createdUsers.map((user) => user.email), ...commandEmails]);
  await deleteTestUsers(owner(), ids);
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

/** Un amministratore nominato un'ora fa, con un link valido. */
async function nominatedWithLink(label: string): Promise<{ user: TestUser; token: string }> {
  const user = await newUser(label);
  await nominateAdmin(owner(), user.id, { createdSecondsAgo: 3600 });
  return { user, token: await insertEnrollmentToken(owner(), user.id) };
}

const start = (token: unknown, host: string = ADMIN_HOST, cookie?: string) =>
  call('/admin-enrollment/start', { host, cookie, body: { token } });

/** La conferma del link riuscita: il cookie della sessione enrollment. */
async function startEnrollment(token: string): Promise<string> {
  const response = await start(token);
  expect(response.status, 'admin-enrollment/start').toBe(200);
  const cookie = cookiePair(response, COOKIE.session);
  expect(cookie, `cookie ${COOKIE.session}`).toBeDefined();
  return cookie!;
}

const LINK_INVALID = { status: 410, code: 'ENROLLMENT_LINK_INVALID' };

/** Registra una passkey con la sessione del cookie, sull'host admin: la risposta di verify-registration. */
async function registerPasskey(cookie: string, authenticator: SoftAuthenticator): Promise<Response> {
  const optionsResponse = await call('/passkey/generate-register-options', {
    host: ADMIN_HOST,
    cookie,
    method: 'GET',
  });
  expect(optionsResponse.status, 'generate-register-options').toBe(200);
  const challenge = cookiePair(optionsResponse, CHALLENGE_COOKIE);
  expect(challenge, `cookie ${CHALLENGE_COOKIE}`).toBeDefined();
  const options = (await bodyOf(optionsResponse)) as unknown as RegistrationOptions;
  expect(options.rp.id, 'rpID di sviluppo e dei test').toBe(DEV_RP_ID);
  return call('/passkey/verify-registration', {
    host: ADMIN_HOST,
    cookie: `${cookie}; ${challenge!}`,
    body: { response: authenticator.register(options, ADMIN_ORIGIN), name: 'Passkey del pannello' },
  });
}

/** Login con la passkey sull'host admin: il cookie della sessione e l'id della credenziale mandato (response.id). */
async function passkeySignIn(authenticator: SoftAuthenticator): Promise<{ cookie: string; responseId: string }> {
  const optionsResponse = await call('/passkey/generate-authenticate-options', { host: ADMIN_HOST, method: 'GET' });
  expect(optionsResponse.status, 'generate-authenticate-options').toBe(200);
  const challenge = cookiePair(optionsResponse, CHALLENGE_COOKIE);
  expect(challenge, `cookie ${CHALLENGE_COOKIE}`).toBeDefined();
  const options = (await bodyOf(optionsResponse)) as unknown as AuthenticationOptions;
  const assertion = authenticator.authenticate(options, ADMIN_ORIGIN);
  const response = await call('/passkey/verify-authentication', {
    host: ADMIN_HOST,
    cookie: challenge!,
    body: { response: assertion },
  });
  expect(response.status, 'verify-authentication').toBe(200);
  const cookie = cookiePair(response, COOKIE.session);
  expect(cookie, `cookie ${COOKIE.session}`).toBeDefined();
  return { cookie: cookie!, responseId: assertion.id };
}

function adminHeaders(cookie?: string): Headers {
  const headers = new Headers({ host: ADMIN_HOST });
  if (cookie !== undefined) headers.set('cookie', cookie);
  return headers;
}

describe('POST /admin-enrollment/start', () => {
  it('ADM-011: su admin, con un link valido, risponde 200 con il cookie di una sessione enrollment senza «ricordami», nata su admin e senza passkey, e segna il link come usato', async () => {
    const { user, token } = await nominatedWithLink('link-valido');
    const before = Date.now();
    const cookie = await startEnrollment(token);
    const session = await sessionOf(owner(), cookie);
    expect(session).toMatchObject({
      userId: user.id,
      kind: 'enrollment',
      originHost: ADMIN_HOST,
      rememberMe: false,
      passkeyId: null,
    });
    expect(session!.authenticatedAt!.getTime()).toBeGreaterThanOrEqual(before - 5000);
    expect(session!.authenticatedAt!.getTime()).toBeLessThanOrEqual(Date.now() + 5000);
    expect((await enrollmentTokenOf(owner(), token))?.usedAt).toBeInstanceOf(Date);
  });

  it('ADM-011: lo stesso link una seconda volta risponde 410 ENROLLMENT_LINK_INVALID, senza una seconda sessione', async () => {
    const { user, token } = await nominatedWithLink('link-riusato');
    await startEnrollment(token);
    expect(await statusAndCode(await start(token))).toEqual(LINK_INVALID);
    expect(await sessionsOf(owner(), user.id)).toHaveLength(1);
  });

  it('ADM-011: un link scaduto risponde 410 e resta non usato; un link inesistente risponde 410', async () => {
    const user = await newUser('link-scaduto');
    await nominateAdmin(owner(), user.id);
    const expired = await insertEnrollmentToken(owner(), user.id, { expiresInSeconds: -60 });
    expect(await statusAndCode(await start(expired))).toEqual(LINK_INVALID);
    expect((await enrollmentTokenOf(owner(), expired))?.usedAt).toBeNull();
    expect(await statusAndCode(await start(newEnrollmentToken()))).toEqual(LINK_INVALID);
    expect(await sessionsOf(owner(), user.id)).toEqual([]);
  });

  it.each([
    ['di 42 caratteri', 'A'.repeat(42)],
    ['di 44 caratteri', 'A'.repeat(44)],
    ['con un carattere fuori da base64url', `${'A'.repeat(42)}+`],
    ['vuoto', ''],
    ['non una stringa', 12345],
  ])('ADM-011: un token %s risponde 410 ENROLLMENT_LINK_INVALID', async (_label, token) => {
    expect(await statusAndCode(await start(token))).toEqual(LINK_INVALID);
  });

  it('ADM-011: su app il percorso risponde 404 e il link non si consuma', async () => {
    const { user, token } = await nominatedWithLink('link-su-app');
    expect((await start(token, 'app.localhost:3000')).status).toBe(404);
    expect((await enrollmentTokenOf(owner(), token))?.usedAt).toBeNull();
    expect(await sessionsOf(owner(), user.id)).toEqual([]);
  });

  it('ADM-001 ADM-011: con la nomina revocata dopo l’emissione del link risponde 410, senza sessione, e il link resta non usato', async () => {
    const { user, token } = await nominatedWithLink('link-revocato');
    await changePlatformAdmin(owner(), user.id, { active: false });
    expect(await statusAndCode(await start(token))).toEqual(LINK_INVALID);
    expect(await sessionsOf(owner(), user.id)).toEqual([]);
    expect((await enrollmentTokenOf(owner(), token))?.usedAt).toBeNull();
  });

  it('ADM-011: il link di un utente senza riga di platform_admins risponde 410, senza sessione', async () => {
    const user = await newUser('link-non-admin');
    const token = await insertEnrollmentToken(owner(), user.id);
    expect(await statusAndCode(await start(token))).toEqual(LINK_INVALID);
    expect(await sessionsOf(owner(), user.id)).toEqual([]);
  });

  it('ADM-011 ACC-014: con il blocco di admin:reset-2fa valido risponde 409 ACCOUNT_RESET_IN_PROGRESS senza consumare il link; scaduto il blocco, lo stesso link entra', async () => {
    const { user, token } = await nominatedWithLink('link-bloccato');
    await writeResetLock(user.id);
    expect(await statusAndCode(await start(token))).toEqual({ status: 409, code: 'ACCOUNT_RESET_IN_PROGRESS' });
    expect(await sessionsOf(owner(), user.id)).toEqual([]);
    expect((await enrollmentTokenOf(owner(), token))?.usedAt).toBeNull();
    await expireResetLock(user.id);
    await startEnrollment(token);
    expect(await sessionsOf(owner(), user.id)).toMatchObject([{ kind: 'enrollment' }]);
  });

  it('ADM-011 OPS-020: la conferma scrive nel registro di piattaforma solo session_created e non accoda email', async () => {
    const { user, token } = await nominatedWithLink('link-silenzioso');
    await startEnrollment(token);
    expect(await platformActions(owner(), user.id)).toEqual(['session_created']);
    const queued = await rolePool('jobs').query(
      "SELECT 1 FROM pgboss.job WHERE name = 'email.send' AND data->>'to' = $1",
      [user.email],
    );
    expect(queued.rowCount).toBe(0);
  });
});

describe('sessione enrollment', () => {
  it('ADM-011 ACC-008: serve solo alla registrazione della passkey: /get-session, /two-factor/enable e /sign-out rispondono 403 ENROLLMENT_SESSION', async () => {
    const { token } = await nominatedWithLink('enrollment-limiti');
    const cookie = await startEnrollment(token);
    const refused = { status: 403, code: 'ENROLLMENT_SESSION' };
    expect(await statusAndCode(await call('/get-session', { host: ADMIN_HOST, cookie, method: 'GET' }))).toEqual(
      refused,
    );
    expect(
      await statusAndCode(await call('/two-factor/enable', { host: ADMIN_HOST, cookie, body: { password: 'x' } })),
    ).toEqual(refused);
    expect(await statusAndCode(await call('/sign-out', { host: ADMIN_HOST, cookie, body: {} }))).toEqual(refused);
  });

  it('ADM-011: resolveAdminAccess tratta la sessione enrollment come passkey_required', async () => {
    const { token } = await nominatedWithLink('enrollment-pannello');
    const cookie = await startEnrollment(token);
    expect(await resolveAdminAccess(adminHeaders(cookie))).toEqual({ ok: false, denial: 'passkey_required' });
  });

  it('ADM-011 ACC-008 ADM-001: dopo 6 minuti dalla conferma registra la passkey con l’autenticatore; poi la sessione enrollment non c’è più, il cookie scade, il registro ha passkey_added, e il login con la passkey su admin ha passkeyId della riga con credentialID = response.id ed entra nel pannello', async () => {
    const { user, token } = await nominatedWithLink('cerimonia');
    const cookie = await startEnrollment(token);
    await changeSession(owner(), cookie, { authenticatedSecondsAgo: 6 * MINUTE_SECONDS });
    const authenticator = createSoftAuthenticator();

    const registered = await registerPasskey(cookie, authenticator);
    expect(registered.status, 'verify-registration').toBe(200);
    const passkeys = await passkeysOf(owner(), user.id);
    expect(passkeys).toHaveLength(1);
    expect(passkeys[0]).toMatchObject({ credentialID: authenticator.credentialId, name: 'Passkey del pannello' });
    expect(await sessionsOf(owner(), user.id), 'la sessione enrollment è chiusa').toEqual([]);
    const sessionCookies = setCookieLines(registered, COOKIE.session);
    expect(sessionCookies.length, 'Set-Cookie della sessione').toBeGreaterThan(0);
    expect(sessionCookies.every(expiresCookie), 'il cookie della sessione scade').toBe(true);
    expect(await platformActions(owner(), user.id, ['passkey_added'])).toEqual(['passkey_added']);

    const { cookie: adminCookie, responseId } = await passkeySignIn(authenticator);
    const session = await sessionOf(owner(), adminCookie);
    const used = passkeys.find((row) => row.credentialID === responseId);
    expect(used, 'la passkey di response.id').toBeDefined();
    expect(session).toMatchObject({ userId: user.id, kind: 'passkey', originHost: ADMIN_HOST, passkeyId: used!.id });
    expect(await resolveAdminAccess(adminHeaders(adminCookie))).toMatchObject({ ok: true, ctx: { userId: user.id } });
  });

  it('ADM-011: dalla nomina con admin:grant al pannello: il link stampato apre la sessione enrollment, la passkey registrata entra nel pannello', async () => {
    const email = `prova-grant-cerimonia-${Date.now()}@prove.invalid`;
    commandEmails.push(email);
    const out: string[] = [];
    const err: string[] = [];
    const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
    const env = { ...validCliEnv(), DATABASE_OWNER_URL: testDatabaseUrl('owner') };
    const code = await runCli(['admin:grant', email], env, { 'admin:grant': grantCommand }, io);
    expect(code, err.join('\n')).toBe(0);
    const match = ENROLLMENT_LINK.exec(out.join('\n'));
    expect(match, out.join('\n')).not.toBeNull();

    const cookie = await startEnrollment(match![1]!);
    const authenticator = createSoftAuthenticator();
    expect((await registerPasskey(cookie, authenticator)).status, 'verify-registration').toBe(200);
    const { cookie: adminCookie } = await passkeySignIn(authenticator);
    const access = await resolveAdminAccess(adminHeaders(adminCookie));
    expect(access).toMatchObject({ ok: true });
    const session = await sessionOf(owner(), adminCookie);
    expect(access).toMatchObject({ ctx: { userId: session!.userId } });
  });

  it('ADM-011: una sessione enrollment scaduta (30 minuti dalla conferma) non registra la passkey', async () => {
    const { user, token } = await nominatedWithLink('enrollment-scaduta');
    const cookie = await startEnrollment(token);
    await changeSession(owner(), cookie, { authenticatedSecondsAgo: 31 * MINUTE_SECONDS });
    const response = await call('/passkey/generate-register-options', { host: ADMIN_HOST, cookie, method: 'GET' });
    expect(response.status).toBe(401);
    expect(await passkeysOf(owner(), user.id)).toEqual([]);
  });
});

import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { nominateAdmin, setPasskeyCreatedAt } from '../../fixtures/admin';
import { ADMIN_HOST, APP_HOST, cookiePair, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  activateTotp,
  bodyOf,
  call,
  changeSession,
  deleteQueuedEmails,
  insertPasskey,
  passkeysOf,
  signIn,
  signInWithTotp,
  statusAndCode,
} from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { addShopOwner, createTestShop, deleteTestShops } from '../../fixtures/shops';
import { createSoftAuthenticator, type RegistrationOptions, type SoftAuthenticator } from '../../fixtures/webauthn';

// La variante amministratore di ACC-008 sugli endpoint veri (03 ACC-008 e §Plugin `sessionPolicy`; 07 ADM-011;
// ADM-T01, nota (6) del piano): per le aggiunte di un fattore (/passkey/generate-register-options e
// /passkey/verify-registration per la passkey, /two-factor/enable per il TOTP), su ogni host, un amministratore della
// piattaforma con una sessione passkey recente deve aver aperto la sessione con una passkey creata dopo la nomina
// (platform_admin_since): la passkey indicata da passkeyId, letta per id e utente; passkeyId nullo, passkey mancante,
// creata prima o nello stesso istante della nomina → 403 PASSKEY_REQUIRED. Con password e TOTP un amministratore non
// aggiunge fattori (403 RECENT_STRONG_AUTH_REQUIRED, regola già in vigore); le rimozioni non guardano la data. Le
// passkey e le sessioni si scrivono con il proprietario; la registrazione ammessa (passkey creata dopo la nomina) fa la
// cerimonia intera con l'autenticatore software dei test (tests/fixtures/webauthn.ts, origine dell'host) e porta una
// passkey in più (dalla revisione di ADM-T01; la cerimonia del link è in admin-enrollment.test.ts). In fase test
// la regola non c'è: le registrazioni con una passkey vecchia rispondono 200 e le prove falliscono sugli stati.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const createdShopIds: string[] = [];

const HOUR_SECONDS = 3600;
const PASSKEY_REQUIRED = { status: 403, code: 'PASSKEY_REQUIRED' };

afterAll(async () => {
  await deleteTestShops(owner(), createdShopIds);
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

/** Un utente titolare di un negozio di prova. */
async function shopOwner(label: string): Promise<TestUser> {
  const user = await newUser(label);
  const shop = await createTestShop(owner(), label.slice(0, 12));
  createdShopIds.push(shop.id);
  await addShopOwner(owner(), shop.id, user.id);
  return user;
}

type PasskeyAge = 'after' | 'before' | 'same' | 'null';

/**
 * Un amministratore (titolare di un negozio) nominato un'ora fa, con una sessione sull'host dato resa passkey recente
 * dal proprietario: passkeyId di una passkey creata dopo la nomina, prima (due ore fa), nello stesso istante, oppure
 * nullo.
 */
async function adminSession(label: string, host: string, age: PasskeyAge): Promise<{ user: TestUser; cookie: string }> {
  const user = await shopOwner(label);
  await nominateAdmin(owner(), user.id, { createdSecondsAgo: HOUR_SECONDS });
  const passkey = await insertPasskey(owner(), user.id);
  if (age === 'before') await setPasskeyCreatedAt(owner(), passkey.id, 2 * HOUR_SECONDS);
  if (age === 'same') {
    await owner().query(
      `UPDATE public."passkey" SET "createdAt" = (SELECT created_at FROM public.platform_admins WHERE user_id = $2)
        WHERE "id" = $1`,
      [passkey.id, user.id],
    );
  }
  const { cookie } = await signIn(user, { host, rememberMe: host !== ADMIN_HOST });
  await changeSession(owner(), cookie, {
    kind: 'passkey',
    authenticatedSecondsAgo: 0,
    passkeyId: age === 'null' ? null : passkey.id,
  });
  return { user, cookie };
}

const registerOptions = (cookie: string, host: string) =>
  call('/passkey/generate-register-options', { host, cookie, method: 'GET' });

/** Il cookie della sfida WebAuthn del plugin passkey (advanced.webAuthnChallengeCookie, con il prefisso). */
const CHALLENGE_COOKIE = '__Host-ba.better-auth-passkey';

/**
 * La cerimonia di registrazione intera sull'host dato, con l'autenticatore software (origine dell'host): la risposta
 * di /passkey/verify-registration.
 */
async function registerPasskey(cookie: string, host: string, authenticator: SoftAuthenticator): Promise<Response> {
  const optionsResponse = await registerOptions(cookie, host);
  expect(optionsResponse.status, 'generate-register-options').toBe(200);
  const challenge = cookiePair(optionsResponse, CHALLENGE_COOKIE);
  expect(challenge, `cookie ${CHALLENGE_COOKIE}`).toBeDefined();
  const options = (await bodyOf(optionsResponse)) as unknown as RegistrationOptions;
  return call('/passkey/verify-registration', {
    host,
    cookie: `${cookie}; ${challenge!}`,
    body: { response: authenticator.register(options, `http://${host}`), name: 'Seconda passkey' },
  });
}
const enableTotp = (user: TestUser, cookie: string, host: string) =>
  call('/two-factor/enable', { host, cookie, body: { password: user.password } });

const HOSTS = [
  ['app', APP_HOST],
  ['admin', ADMIN_HOST],
] as const;

describe('variante amministratore di ACC-008', () => {
  it('ACC-008 ADM-011: un amministratore che è anche titolare, entrato su app con password e TOTP, non riesce a registrare una passkey', async () => {
    const user = await shopOwner('titolare-totp');
    const { secret } = await activateTotp(owner(), user);
    await nominateAdmin(owner(), user.id, { createdSecondsAgo: HOUR_SECONDS });
    const { cookie } = await signInWithTotp(user, secret);
    const response = await registerOptions(cookie, APP_HOST);
    expect(await statusAndCode(response)).toEqual({ status: 403, code: 'RECENT_STRONG_AUTH_REQUIRED' });
  });

  it.each(HOSTS)(
    'ACC-008 ADM-011: su %s una sessione passkey recente con una passkey creata prima della nomina riceve 403 PASSKEY_REQUIRED su /passkey/generate-register-options e su /two-factor/enable',
    async (label, host) => {
      const { user, cookie } = await adminSession(`prima-${label}`, host, 'before');
      expect(await statusAndCode(await registerOptions(cookie, host))).toEqual(PASSKEY_REQUIRED);
      expect(await statusAndCode(await enableTotp(user, cookie, host))).toEqual(PASSKEY_REQUIRED);
    },
  );

  it.each(HOSTS)(
    'ACC-008 ADM-011: su %s una passkey creata nello stesso istante della nomina non basta: 403 PASSKEY_REQUIRED',
    async (label, host) => {
      const { cookie } = await adminSession(`stesso-${label}`, host, 'same');
      expect(await statusAndCode(await registerOptions(cookie, host))).toEqual(PASSKEY_REQUIRED);
    },
  );

  it.each(HOSTS)(
    'ACC-008 ADM-011: su %s una sessione passkey con passkeyId nullo riceve 403 PASSKEY_REQUIRED sugli stessi endpoint',
    async (label, host) => {
      const { user, cookie } = await adminSession(`nulla-${label}`, host, 'null');
      expect(await statusAndCode(await registerOptions(cookie, host))).toEqual(PASSKEY_REQUIRED);
      expect(await statusAndCode(await enableTotp(user, cookie, host))).toEqual(PASSKEY_REQUIRED);
    },
  );

  it.each(HOSTS)(
    'ACC-008 ADM-011: su %s con una passkey creata dopo la nomina la registrazione di una passkey riesce (opzioni e verify-registration 200, una passkey in più)',
    async (label, host) => {
      const { user, cookie } = await adminSession(`dopo-${label}`, host, 'after');
      const response = await registerPasskey(cookie, host, createSoftAuthenticator());
      expect(response.status, 'verify-registration').toBe(200);
      expect(await passkeysOf(owner(), user.id)).toHaveLength(2);
    },
  );

  it('ACC-008 ADM-011: su app, con una passkey creata dopo la nomina, anche /two-factor/enable riesce', async () => {
    const { user, cookie } = await adminSession('dopo-totp', APP_HOST, 'after');
    expect((await enableTotp(user, cookie, APP_HOST)).status).toBe(200);
  });

  it('ACC-008: la passkey di un altro utente in passkeyId non vale: 403 PASSKEY_REQUIRED', async () => {
    const { cookie } = await adminSession('altrui', APP_HOST, 'after');
    const other = await newUser('altrui-altro');
    const foreign = await insertPasskey(owner(), other.id);
    await changeSession(owner(), cookie, { passkeyId: foreign.id });
    expect(await statusAndCode(await registerOptions(cookie, APP_HOST))).toEqual(PASSKEY_REQUIRED);
  });

  it('ACC-008: la rimozione di una passkey non guarda la data: con una passkey creata prima della nomina e due passkey, /passkey/delete-passkey riesce', async () => {
    const { user, cookie } = await adminSession('rimozione', APP_HOST, 'before');
    const second = await insertPasskey(owner(), user.id, 'Seconda');
    const response = await call('/passkey/delete-passkey', { cookie, body: { id: second.id } });
    expect(response.status).toBe(200);
    expect(await passkeysOf(owner(), user.id)).toHaveLength(1);
  });

  it('ACC-008: un utente che non è amministratore, con una passkey vecchia, registra una passkey come prima (opzioni 200)', async () => {
    const user = await shopOwner('non-admin');
    const passkey = await insertPasskey(owner(), user.id);
    await setPasskeyCreatedAt(owner(), passkey.id, 30 * 86_400);
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 0, passkeyId: passkey.id });
    expect((await registerOptions(cookie, APP_HOST)).status).toBe(200);
  });
});

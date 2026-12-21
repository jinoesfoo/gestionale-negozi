import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { ADMIN_HOST, cookiePair, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  bodyOf,
  call,
  changeSession,
  COOKIE,
  deleteQueuedEmails,
  insertPasskey,
  passkeysOf,
  platformActions,
  platformAudit,
  queuedEmails,
  sessionsOf,
  signIn,
  statusAndCode,
} from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';

// Regole di ACC-008 sulle passkey che non richiedono una cerimonia WebAuthn (03 ACC-008, §Plugin `sessionPolicy`;
// ACC-T03): rimozione con /passkey/delete-passkey (sessione passkey o password_totp di meno di 5 minuti, LAST_FACTOR,
// riga passkey_removed ed email a ogni rimozione riuscita), regola del primo fattore su
// /passkey/generate-register-options, rifiuto del campo createSession di /passkey/verify-registration (400
// CREATE_SESSION_NOT_ALLOWED, con qualunque valore: nel corpo grezzo dell'hook prima dell'endpoint), cookie della sfida
// con il prefisso __Host-. Le passkey e i `kind` delle sessioni si scrivono con il proprietario; la registrazione e
// l'accesso veri sono negli e2e (tests/e2e/auth-factors.spec.ts).

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const FRESH_SECONDS = 60;
const STALE_SECONDS = 5 * 60 + 1;

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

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

const deletePasskey = (cookie: string, id: string, host?: string) =>
  call('/passkey/delete-passkey', { host, cookie, body: { id } });
const registerOptions = (cookie: string, host?: string) =>
  call('/passkey/generate-register-options', { host, cookie, method: 'GET' });

describe('rimozione delle passkey', () => {
  it('ACC-008: un titolare con la sola passkey entrato con la password riceve 403 su /passkey/delete-passkey (la passkey resta) e sulla registrazione di una nuova passkey', async () => {
    const user = await newUser('passkey-con-password');
    const passkey = await insertPasskey(owner(), user.id);
    const { cookie } = await signIn(user);
    expect((await deletePasskey(cookie, passkey.id)).status).toBe(403);
    expect(await passkeysOf(owner(), user.id)).toHaveLength(1);
    expect((await registerOptions(cookie)).status).toBe(403);
    expect(await platformActions(owner(), user.id, ['passkey_removed', 'passkey_added'])).toEqual([]);
    expect(await queuedEmails(user.email, 'factor-removed')).toEqual([]);
    expect(await queuedEmails(user.email, 'factor-added'), 'la registrazione rifiutata non accoda email').toEqual([]);
  });

  it('ACC-008: con una sessione passkey di meno di 5 minuti e due passkey ne cancella una: riga passkey_removed con l’id della passkey ed email «un metodo di accesso è stato rimosso»', async () => {
    const user = await newUser('rimuovi-passkey');
    const first = await insertPasskey(owner(), user.id, 'Prima');
    const second = await insertPasskey(owner(), user.id, 'Seconda');
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, {
      kind: 'passkey',
      authenticatedSecondsAgo: FRESH_SECONDS,
      passkeyId: first.id,
    });
    const response = await deletePasskey(cookie, second.id);
    expect(response.status).toBe(200);
    expect((await passkeysOf(owner(), user.id)).map((row) => row.id)).toEqual([first.id]);
    expect(await platformAudit(owner(), user.id, ['passkey_removed'])).toMatchObject([
      { actor_type: 'user', actor_user_id: user.id, object_type: 'passkey', object_id: second.id, shop_id: null },
    ]);
    const emails = await queuedEmails(user.email, 'factor-removed');
    expect(emails).toHaveLength(1);
    expect(emails[0]!.data).toMatchObject({ method: 'passkey' });
  });

  it('ACC-008: con una sessione passkey recente e una sola passkey la cancellazione risponde 403 LAST_FACTOR, senza righe né email', async () => {
    const user = await newUser('ultima-passkey');
    const passkey = await insertPasskey(owner(), user.id);
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, {
      kind: 'passkey',
      authenticatedSecondsAgo: FRESH_SECONDS,
      passkeyId: passkey.id,
    });
    expect(await statusAndCode(await deletePasskey(cookie, passkey.id))).toEqual({ status: 403, code: 'LAST_FACTOR' });
    expect(await passkeysOf(owner(), user.id)).toHaveLength(1);
    expect(await platformActions(owner(), user.id, ['passkey_removed'])).toEqual([]);
    expect(await queuedEmails(user.email, 'factor-removed')).toEqual([]);
  });

  it('ACC-008: con una sessione passkey di più di 5 minuti la cancellazione risponde 403 e la passkey resta', async () => {
    const user = await newUser('passkey-vecchia');
    const first = await insertPasskey(owner(), user.id);
    const second = await insertPasskey(owner(), user.id);
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, {
      kind: 'passkey',
      authenticatedSecondsAgo: STALE_SECONDS,
      passkeyId: first.id,
    });
    expect((await deletePasskey(cookie, second.id)).status).toBe(403);
    expect(await passkeysOf(owner(), user.id)).toHaveLength(2);
  });

  it('ACC-008: su admin /passkey/delete-passkey di un utente non amministratore risponde 404', async () => {
    const user = await newUser('passkey-admin');
    const first = await insertPasskey(owner(), user.id);
    const second = await insertPasskey(owner(), user.id);
    const { cookie } = await signIn(user, { host: ADMIN_HOST });
    await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 10, passkeyId: first.id });
    expect((await deletePasskey(cookie, second.id, ADMIN_HOST)).status).toBe(404);
    expect(await passkeysOf(owner(), user.id)).toHaveLength(2);
  });
});

describe('registrazione della prima passkey', () => {
  it('ACC-008: un responsabile senza fattori con una sessione password di login riceve 403 FACTOR_ENROLL_CONFIRMATION_REQUIRED su /passkey/generate-register-options', async () => {
    const user = await newUser('primo-fattore-login');
    const { cookie } = await signIn(user);
    expect(await statusAndCode(await registerOptions(cookie))).toEqual({
      status: 403,
      code: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
    });
  });

  it('ACC-008: con una sessione fromInvite = true di meno di 5 minuti le opzioni di registrazione arrivano; di più di 5 minuti la risposta è 403', async () => {
    const user = await newUser('primo-fattore-invito');
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { fromInvite: true, authenticatedSecondsAgo: FRESH_SECONDS });
    const allowed = await registerOptions(cookie);
    expect(allowed.status).toBe(200);
    expect(await bodyOf(allowed)).toHaveProperty('challenge');

    await changeSession(owner(), cookie, { authenticatedSecondsAgo: STALE_SECONDS });
    expect(await statusAndCode(await registerOptions(cookie))).toEqual({
      status: 403,
      code: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
    });
  });

  it('ACC-T03: il cookie della sfida WebAuthn ha il prefisso __Host-, Path=/, Secure e HttpOnly e nessun Domain', async () => {
    const user = await newUser('cookie-sfida');
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { fromInvite: true, authenticatedSecondsAgo: 0 });
    const response = await registerOptions(cookie);
    expect(response.status).toBe(200);
    const lines = response.headers.getSetCookie();
    expect(lines.length, 'la risposta imposta il cookie della sfida').toBeGreaterThan(0);
    for (const line of lines) {
      expect(line, line.split('=')[0]).toMatch(/^__Host-ba\./);
      expect(line).toMatch(/;\s*Path=\/(;|$)/i);
      expect(line).toMatch(/;\s*Secure(;|$)/i);
      expect(line).toMatch(/;\s*HttpOnly(;|$)/i);
      expect(line).not.toMatch(/;\s*Domain=/i);
    }
  });

  it.each([true, false])(
    'ACC-003: /passkey/verify-registration con createSession = %s nel corpo risponde 400 CREATE_SESSION_NOT_ALLOWED e non crea sessioni né passkey',
    async (createSession) => {
      const user = await newUser('create-session');
      const { cookie } = await signIn(user);
      await changeSession(owner(), cookie, { fromInvite: true, authenticatedSecondsAgo: 0 });
      const options = await registerOptions(cookie);
      expect(options.status).toBe(200);
      const challenge = options.headers
        .getSetCookie()
        .map((line) => line.split(';')[0]!)
        .join('; ');
      const sessionsBefore = (await sessionsOf(owner(), user.id)).length;
      const response = await call('/passkey/verify-registration', {
        cookie: [cookie, challenge].filter((part) => part !== '').join('; '),
        body: { response: { id: 'credenziale-inventata', response: {} }, createSession },
      });
      expect(await statusAndCode(response)).toEqual({ status: 400, code: 'CREATE_SESSION_NOT_ALLOWED' });
      expect(cookiePair(response, COOKIE.session)).toBeUndefined();
      expect((await sessionsOf(owner(), user.id)).length).toBe(sessionsBefore);
      expect(await passkeysOf(owner(), user.id)).toEqual([]);
    },
  );
});

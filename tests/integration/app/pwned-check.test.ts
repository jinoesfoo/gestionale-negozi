import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { getAuth } from '@/server/auth/auth';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { ADMIN_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { bodyOf, call, deleteQueuedEmails, platformAudit, signIn, statusAndCode } from '../../fixtures/auth-flows';
import { withConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';

// Controllo delle password trapelate con fallback (03 ACC-002, §Better Auth, «Plugin», pwnedCheck; ACC-T03). Il servizio
// (api.pwnedpasswords.com, chiamato da isPasswordCompromised con il fetch globale) è simulato con vi.stubGlobal: una
// risposta che contiene il suffisso SHA-1 della password («trapelata»), una che non lo contiene, un errore di rete, o
// nessuna risposta (timeout di 3 secondi). Con il servizio non raggiungibile la password è accettata e il registro di
// piattaforma ha pwned_check_skipped con actor_user_id dell'utente: su /change-password dalla sessione, su
// /reset-password dalla riga del token in verification (letta con findVerificationValue). La riga si scrive solo se
// l'endpoint riesce. Il controllo non si esegue all'accesso. pwnedCheck è registrato dopo sessionPolicy (nota (t) della
// sesta revisione di ACC-T03): su admin /reset-password risponde 404 prima che l'hook cerchi la riga del token.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

afterEach(() => {
  vi.unstubAllGlobals();
  // Anche gli spy di vi.spyOn (la ricerca della riga del token, la console): un rifiuto simulato e mai consumato non
  // resta armato per i test successivi del file.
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

const newPassword = () => `nuova-${randomUUID()}`;
const sha1 = (text: string) => createHash('sha1').update(text).digest('hex').toUpperCase();

/** Il servizio risponde con il suffisso della password data (trapelata), più una riga che non c'entra. */
function stubServiceLeaking(password: string) {
  const fake = vi.fn(
    async () => new Response(`${sha1(password).slice(5)}:4213\r\n0123456789ABCDEF0123456789ABCDEF012:1\r\n`),
  );
  vi.stubGlobal('fetch', fake);
  return fake;
}

/** Il servizio non è raggiungibile (errore di rete). */
function stubServiceDown() {
  const fake = vi.fn(async () => {
    throw new TypeError('fetch failed');
  });
  vi.stubGlobal('fetch', fake);
  return fake;
}

/** Il servizio non risponde mai. */
function stubServiceHanging() {
  const fake = vi.fn(() => new Promise<Response>(() => undefined));
  vi.stubGlobal('fetch', fake);
  return fake;
}

/** Un token di reset per l'utente, scritto con l'adattatore interno di Better Auth come lo scrive /request-password-reset. */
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

const skippedRows = (userId: string) => platformAudit(owner(), userId, ['pwned_check_skipped']);

describe('pwnedCheck su /change-password', () => {
  it('ACC-002: password1234 è rifiutata con 400 PASSWORD_COMPROMISED e un messaggio che chiede un’altra password; la password resta quella di prima', async () => {
    const user = await newUser('trapelata');
    const fake = stubServiceLeaking('password1234');
    const { cookie } = await signIn(user);
    const response = await call('/change-password', {
      cookie,
      body: { currentPassword: user.password, newPassword: 'password1234' },
    });
    expect(response.status).toBe(400);
    const body = await bodyOf(response);
    expect(body).toMatchObject({ code: 'PASSWORD_COMPROMISED' });
    expect(String(body?.message)).toMatch(/un'altra password|un’altra password/i);
    expect(fake).toHaveBeenCalled();
    expect(await skippedRows(user.id)).toEqual([]);
    await signIn(user);
  });

  it('ACC-002: con il servizio non raggiungibile una password lunga è accettata e il registro ha pwned_check_skipped con actor_user_id dell’utente', async () => {
    const user = await newUser('servizio-giu');
    stubServiceDown();
    const { cookie } = await signIn(user);
    const password = newPassword();
    const response = await call('/change-password', {
      cookie,
      body: { currentPassword: user.password, newPassword: password },
    });
    expect(response.status).toBe(200);
    expect(await skippedRows(user.id)).toMatchObject([
      { action: 'pwned_check_skipped', actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
    await signIn({ ...user, password });
  });

  it('ACC-002: un /change-password con la password attuale sbagliata e il servizio non raggiungibile non lascia nessuna riga pwned_check_skipped', async () => {
    const user = await newUser('attuale-sbagliata');
    stubServiceDown();
    const { cookie } = await signIn(user);
    const response = await call('/change-password', {
      cookie,
      body: { currentPassword: 'non-è-la-password-giusta', newPassword: newPassword() },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await skippedRows(user.id)).toEqual([]);
  });

  it('ACC-002: con il servizio che risponde «non trapelata» la password è accettata senza righe pwned_check_skipped', async () => {
    const user = await newUser('non-trapelata');
    const fake = stubServiceLeaking('una-password-diversa-da-quella-nuova');
    const { cookie } = await signIn(user);
    const response = await call('/change-password', {
      cookie,
      body: { currentPassword: user.password, newPassword: newPassword() },
    });
    expect(response.status).toBe(200);
    expect(fake).toHaveBeenCalledTimes(1);
    expect(await skippedRows(user.id)).toEqual([]);
  });
});

describe('pwnedCheck su /reset-password', () => {
  it('ACC-002: con il servizio non raggiungibile il reset riesce e pwned_check_skipped ha come autore l’utente del token', async () => {
    const user = await newUser('reset-giu');
    stubServiceDown();
    const token = await resetToken(user.id);
    const password = newPassword();
    const response = await call('/reset-password', { body: { token, newPassword: password } });
    expect(response.status).toBe(200);
    expect(await skippedRows(user.id)).toMatchObject([{ actor_type: 'user', actor_user_id: user.id, shop_id: null }]);
    await signIn({ ...user, password });
  });

  it('ACC-002: con il servizio che non risponde il reset riesce allo scadere dei 3 secondi e scrive pwned_check_skipped', async () => {
    const user = await newUser('reset-lento');
    stubServiceHanging();
    const token = await resetToken(user.id);
    const started = Date.now();
    const response = await call('/reset-password', { body: { token, newPassword: newPassword() } });
    const elapsed = Date.now() - started;
    expect(response.status).toBe(200);
    expect(elapsed).toBeGreaterThanOrEqual(2_900);
    expect(elapsed).toBeLessThan(10_000);
    expect(await skippedRows(user.id)).toHaveLength(1);
  });

  it('ACC-002: con il servizio che risponde «trapelata» il reset è rifiutato con PASSWORD_COMPROMISED', async () => {
    const user = await newUser('reset-trapelata');
    stubServiceLeaking('password1234');
    const token = await resetToken(user.id);
    const response = await call('/reset-password', { body: { token, newPassword: 'password1234' } });
    expect(response.status).toBe(400);
    expect(await bodyOf(response)).toMatchObject({ code: 'PASSWORD_COMPROMISED' });
    expect(await skippedRows(user.id)).toEqual([]);
  });

  // Nota (n) della quinta revisione di ACC-T03: l'hook prima dell'endpoint legge il token come l'endpoint
  // (ctx.body.token || ctx.query?.token), e l'autore della riga è solo l'utente del token, mai quello di una sessione
  // presente nella stessa richiesta.
  it('ACC-002: con il servizio non raggiungibile, un token vuoto nel corpo e quello valido in ?token= il reset riesce e pwned_check_skipped ha come autore l’utente del token', async () => {
    const user = await newUser('reset-query');
    stubServiceDown();
    const token = await resetToken(user.id);
    const password = newPassword();
    const response = await call(`/reset-password?token=${token}`, { body: { token: '', newPassword: password } });
    expect(response.status).toBe(200);
    expect(await skippedRows(user.id)).toMatchObject([{ actor_type: 'user', actor_user_id: user.id, shop_id: null }]);
    await signIn({ ...user, password });
  });

  it('ACC-002: lo stesso reset con il cookie della sessione di un altro utente scrive pwned_check_skipped per l’utente del token e nessuna riga per l’altro', async () => {
    const user = await newUser('reset-token-altrui');
    const other = await newUser('reset-sessione-altrui');
    const { cookie } = await signIn(other);
    stubServiceDown();
    const token = await resetToken(user.id);
    const response = await call(`/reset-password?token=${token}`, {
      cookie,
      body: { token: '', newPassword: newPassword() },
    });
    expect(response.status).toBe(200);
    expect(await skippedRows(user.id)).toMatchObject([{ actor_type: 'user', actor_user_id: user.id, shop_id: null }]);
    expect(await skippedRows(other.id)).toEqual([]);
  });

  it('ACC-002: con un token nel corpo e un altro token valido in ?token= vale quello del corpo, come per l’endpoint: pwned_check_skipped ha come autore l’utente del token del corpo e nessuna riga va all’altro', async () => {
    const user = await newUser('reset-token-corpo');
    const other = await newUser('reset-token-query');
    stubServiceDown();
    const token = await resetToken(user.id);
    const otherToken = await resetToken(other.id);
    const password = newPassword();
    const response = await call(`/reset-password?token=${otherToken}`, { body: { token, newPassword: password } });
    expect(response.status).toBe(200);
    expect(await skippedRows(user.id)).toMatchObject([{ actor_type: 'user', actor_user_id: user.id, shop_id: null }]);
    expect(await skippedRows(other.id)).toEqual([]);
    await signIn({ ...user, password });
  });

  it('ACC-002: con un token che non esiste la richiesta fallisce e nessuna riga è scritta', async () => {
    const user = await newUser('reset-token-falso');
    stubServiceDown();
    const response = await call('/reset-password', { body: { token: 'token-inventato', newPassword: newPassword() } });
    expect(response.status).toBe(400);
    expect(await skippedRows(user.id)).toEqual([]);
  });

  // Nota (t) della sesta revisione di ACC-T03: pwnedCheck è registrato dopo sessionPolicy, e gli hook prima degli
  // endpoint girano nell'ordine dei plugin: l'hook di pwnedCheck legge la riga del token solo dopo i controlli
  // dell'host e dell'elenco consentito. La ricerca si simula in errore sull'adattatore interno, lo stesso oggetto di
  // ogni richiesta, così vale con l'identificatore in chiaro e con quello cifrato (ACC-T04).
  it('ACC-002 NEG-010: su admin /reset-password con un token risponde 404 NOT_FOUND senza cercare la riga del token, anche con la ricerca in errore', async () => {
    const user = await newUser('reset-su-admin');
    const token = await resetToken(user.id);
    const { internalAdapter } = await getAuth().$context;
    const lookup = vi
      .spyOn(internalAdapter, 'findVerificationValue')
      .mockRejectedValue(new Error('lettura di verification non riuscita'));
    const { response } = await withConsole(() =>
      call('/reset-password', { host: ADMIN_HOST, body: { token, newPassword: newPassword() } }),
    );
    expect(await statusAndCode(response)).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(lookup, 'nessuna ricerca della riga del token').not.toHaveBeenCalled();
  });
});

describe('pwnedCheck all’accesso', () => {
  it('ACC-002: il login con password non chiama il servizio delle password trapelate', async () => {
    const user = await newUser('login-senza-controllo');
    const fake = stubServiceDown();
    await signIn(user);
    expect(fake).not.toHaveBeenCalled();
  });
});

import { afterAll, describe, expect, it } from 'vitest';
import { activationState } from '@/server/auth/activation';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { ADMIN_HOST, APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  activateTotp,
  changeSession,
  deleteQueuedEmails,
  insertPasskey,
  makePlatformAdmin,
  signIn,
} from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';

// Lo stato della pagina di attivazione del secondo fattore (03 ACC-003 e ACC-008; ACC-T03, note (5) del piano e (b)
// della seconda revisione), calcolato da activationState sugli header della richiesta come fa la pagina /attiva-accesso:
// - anonymous: nessuna sessione, oppure una sessione che l'hook di sessionPolicy rifiuta con 401 (nata su admin);
// - protected: sessione passkey o password_totp;
// - enroll: sessione password ammessa al primo fattore (da invites/accept di meno di 5 minuti, o confermata dal link);
// - confirm-email: sessione password di login di un utente senza fattori;
// - sign-out-needed: sessione password di un utente che ha già un fattore;
// - admin-enrollment: sessione password di un amministratore della piattaforma senza fattori, anche se ammessa al
//   primo fattore: il suo primo fattore passa dal link di admin:grant.
// I login e le attivazioni del TOTP accodano email (il fattore aggiunto di ACC-008 e, da un browser nuovo, quella di
// ACC-005) con l'istanza pg-boss dell'app: alla fine il file cancella le email dei suoi utenti e ferma pg-boss.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];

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

/** Lo stato della pagina per il cookie dato, sull'host di app. */
const stateFor = (cookie?: string) =>
  activationState(new Headers(cookie === undefined ? { host: APP_HOST } : { host: APP_HOST, cookie }));

describe('stato della pagina di attivazione', () => {
  it('ACC-003: senza sessione, o con il cookie di una sessione nata su admin, lo stato è anonymous', async () => {
    expect(await stateFor()).toBe('anonymous');
    const user = await newUser('attivazione-admin-host');
    const { cookie } = await signIn(user, { host: ADMIN_HOST });
    expect(await stateFor(cookie)).toBe('anonymous');
  });

  it('ACC-003: con una sessione passkey o password_totp lo stato è protected', async () => {
    const withPasskey = await newUser('attivazione-passkey');
    await insertPasskey(owner(), withPasskey.id);
    const passkeySession = await signIn(withPasskey);
    await changeSession(owner(), passkeySession.cookie, { kind: 'passkey', authenticatedSecondsAgo: 10 });
    expect(await stateFor(passkeySession.cookie)).toBe('protected');

    const withTotp = await newUser('attivazione-totp');
    const { cookie } = await activateTotp(owner(), withTotp);
    expect(await stateFor(cookie)).toBe('protected');
  });

  it('ACC-003 ACC-008: una sessione password ammessa al primo fattore dà enroll; una di login di un utente senza fattori confirm-email', async () => {
    const user = await newUser('attivazione-primo-fattore');
    const invited = await signIn(user);
    await changeSession(owner(), invited.cookie, { fromInvite: true, authenticatedSecondsAgo: 10 });
    expect(await stateFor(invited.cookie)).toBe('enroll');

    const confirmed = await signIn(user);
    await changeSession(owner(), confirmed.cookie, { factorEnrollInSeconds: 300 });
    expect(await stateFor(confirmed.cookie)).toBe('enroll');

    const plain = await signIn(user);
    expect(await stateFor(plain.cookie)).toBe('confirm-email');
  });

  it('ACC-003: un utente con una passkey entrato con la sola password vede sign-out-needed (esci e rientra)', async () => {
    const user = await newUser('attivazione-esci');
    await insertPasskey(owner(), user.id);
    const { cookie } = await signIn(user);
    expect(await stateFor(cookie)).toBe('sign-out-needed');
  });

  it('ACC-003 ACC-008: un amministratore della piattaforma senza fattori con una sessione password vede admin-enrollment, anche se la sessione viene da invites/accept', async () => {
    const user = await newUser('attivazione-amministratore');
    await makePlatformAdmin(owner(), user.id);
    const plain = await signIn(user);
    expect(await stateFor(plain.cookie)).toBe('admin-enrollment');
    const invited = await signIn(user);
    await changeSession(owner(), invited.cookie, { fromInvite: true, authenticatedSecondsAgo: 10 });
    expect(await stateFor(invited.cookie)).toBe('admin-enrollment');
  });

  it('ACC-003: un amministratore della piattaforma che ha già un fattore ed entra con la sola password vede sign-out-needed', async () => {
    const user = await newUser('attivazione-amministratore-passkey');
    await makePlatformAdmin(owner(), user.id);
    await insertPasskey(owner(), user.id);
    const { cookie } = await signIn(user);
    expect(await stateFor(cookie)).toBe('sign-out-needed');
  });
});

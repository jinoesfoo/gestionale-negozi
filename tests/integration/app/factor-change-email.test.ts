import { format } from 'node:util';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { closeDb } from '@/server/db/client';
import { auditUser } from '@/server/db/platform-audit';
import { enqueueEmail } from '@/server/email/enqueue';
import { getAppBoss, stopAppBoss } from '@/server/jobs/app-boss';
import { cookiePair, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  activateTotp,
  bodyOf,
  call,
  changeSession,
  COOKIE,
  deleteQueuedEmails,
  enableTotp,
  insertPasskey,
  passkeysOf,
  platformActions,
  platformAudit,
  queuedEmails,
  sessionOf,
  signIn,
  signInWithTotp,
  twoFactorEnabledOf,
} from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { totpCode } from '../../fixtures/totp';

// Email di un cambio di fattori che non si accoda (03 ACC-008; ACC-T03, nota (i) della quarta revisione). La riga di
// registro e l'email si scrivono nell'hook dopo l'endpoint, a cambio già avvenuto: se l'accodamento non riesce
// (enqueueEmail, o già l'avvio di pg-boss con getAppBoss), la risposta resta quella dell'endpoint, la riga di registro
// c'è, l'email si perde e il log scrive l'azione e la causa senza l'indirizzo, come l'avviso del webhook di FON-T10
// (nota (5)); se invece non riesce la riga di registro (auditUser) la risposta è 500 e il cambio resta. I guasti si
// simulano una volta sola, con un errore che cita l'indirizzo dell'utente: nessuna riga della console deve riportarlo.

vi.mock('@/server/email/enqueue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/email/enqueue')>();
  return { ...actual, enqueueEmail: vi.fn(actual.enqueueEmail) };
});
vi.mock('@/server/jobs/app-boss', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/jobs/app-boss')>();
  return { ...actual, getAppBoss: vi.fn(actual.getAppBoss) };
});
vi.mock('@/server/db/platform-audit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/db/platform-audit')>();
  return { ...actual, auditUser: vi.fn(actual.auditUser) };
});

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const FRESH_SECONDS = 60;
const CAUSE = 'coda dei lavori non raggiungibile';
const CONSOLE_METHODS = ['error', 'warn', 'log', 'info'] as const;

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

afterEach(() => {
  // Anche dopo un test interrotto: nessun guasto armato e nessuno spy della console resta al test successivo.
  // vi.fn(impl) torna all'implementazione vera; restoreAllMocks ripristina gli spy di vi.spyOn.
  vi.mocked(enqueueEmail).mockReset();
  vi.mocked(getAppBoss).mockReset();
  vi.mocked(auditUser).mockReset();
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

/** La prossima email non si accoda: enqueueEmail fallisce una volta, con un errore che cita l'indirizzo. */
function failEnqueueOnce(user: TestUser): void {
  vi.mocked(enqueueEmail).mockRejectedValueOnce(new Error(`${CAUSE} (destinatario ${user.email})`));
}

/** L'avvio di pg-boss fallisce una volta, con un errore che cita l'indirizzo. */
function failBossOnce(user: TestUser): void {
  vi.mocked(getAppBoss).mockRejectedValueOnce(new Error(`${CAUSE}: pg-boss non parte (destinatario ${user.email})`));
}

interface Logged {
  /** Le righe di console.error, formattate come le scrive la console. */
  errors: string[];
  /** Tutte le righe di console.error, warn, log e info. */
  all: string[];
}

/** Esegue la richiesta con la console zittita e restituisce la risposta e le righe scritte nel frattempo. */
async function withConsole(request: () => Promise<Response>): Promise<{ response: Response; logged: Logged }> {
  const spies = CONSOLE_METHODS.map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
  try {
    const response = await request();
    const lines = spies.map((spy) =>
      spy.mock.calls.map((args: unknown[]) => (args.length === 0 ? '' : format(args[0], ...args.slice(1)))),
    );
    return { response, logged: { errors: lines[0]!, all: lines.flat() } };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

/** Una sola riga di console.error riporta la causa e cita l'azione; nessuna riga della console riporta l'indirizzo. */
function expectLoggedWithoutAddress(logged: Logged, action: string, email: string): void {
  const failures = logged.errors.filter((line) => line.includes(CAUSE));
  expect(failures, 'una riga di console.error con la causa').toHaveLength(1);
  expect(failures[0], 'la riga cita l’azione').toContain(action);
  expect(logged.all.join('\n'), 'nessuna riga della console riporta l’indirizzo').not.toContain(email);
}

/** Un utente con due passkey e una sessione passkey di meno di 5 minuti: può togliere la seconda. */
async function userWithTwoPasskeys(label: string) {
  const user = await newUser(label);
  const kept = await insertPasskey(owner(), user.id, 'Resta');
  const removed = await insertPasskey(owner(), user.id, 'Da togliere');
  const { cookie } = await signIn(user);
  await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: FRESH_SECONDS, passkeyId: kept.id });
  return { user, cookie, kept, removed };
}

describe('email di un cambio di fattori non accodata', () => {
  it('ACC-008: verify-totp che attiva il TOTP risponde 200 anche se l’email non si accoda: TOTP attivo, sessione promossa a password_totp, riga two_factor_enabled, nessuna email e il log senza l’indirizzo', async () => {
    const user = await newUser('email-non-accodata-attivazione');
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { fromInvite: true, authenticatedSecondsAgo: 0 });
    const { secret } = await enableTotp(user, cookie);

    failEnqueueOnce(user);
    const { response, logged } = await withConsole(() =>
      call('/two-factor/verify-totp', { cookie, body: { code: totpCode(secret) } }),
    );
    expect(response.status).toBe(200);
    expect(await twoFactorEnabledOf(owner(), user.id)).toBe(true);
    const rotated = cookiePair(response, COOKIE.session);
    expect(rotated, 'cookie della sessione ruotata').toBeDefined();
    expect(await sessionOf(owner(), rotated!)).toMatchObject({ kind: 'password_totp' });
    expect(await platformAudit(owner(), user.id, ['two_factor_enabled'])).toMatchObject([
      { actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
    expect(await queuedEmails(user.email, 'factor-added')).toEqual([]);
    expectLoggedWithoutAddress(logged, 'two_factor_enabled', user.email);
  });

  it('ACC-008: delete-passkey riuscito risponde 200 anche se l’email non si accoda: la passkey è tolta, riga passkey_removed, nessuna email e il log senza l’indirizzo', async () => {
    const { user, cookie, kept, removed } = await userWithTwoPasskeys('email-non-accodata-passkey');

    failEnqueueOnce(user);
    const { response, logged } = await withConsole(() =>
      call('/passkey/delete-passkey', { cookie, body: { id: removed.id } }),
    );
    expect(response.status).toBe(200);
    expect((await passkeysOf(owner(), user.id)).map((row) => row.id)).toEqual([kept.id]);
    expect(await platformAudit(owner(), user.id, ['passkey_removed'])).toMatchObject([
      { actor_type: 'user', actor_user_id: user.id, object_type: 'passkey', object_id: removed.id, shop_id: null },
    ]);
    expect(await queuedEmails(user.email, 'factor-removed')).toEqual([]);
    expectLoggedWithoutAddress(logged, 'passkey_removed', user.email);
  });

  it('ACC-008: /two-factor/disable riuscito risponde 200 anche se l’email non si accoda: TOTP spento, riga two_factor_disabled, nessuna email e il log senza l’indirizzo', async () => {
    const user = await newUser('email-non-accodata-disable');
    const { cookie } = await activateTotp(owner(), user);
    const passkey = await insertPasskey(owner(), user.id);
    await changeSession(owner(), cookie, {
      kind: 'passkey',
      authenticatedSecondsAgo: FRESH_SECONDS,
      passkeyId: passkey.id,
    });

    failEnqueueOnce(user);
    const { response, logged } = await withConsole(() =>
      call('/two-factor/disable', { cookie, body: { password: user.password } }),
    );
    expect(response.status).toBe(200);
    expect(await twoFactorEnabledOf(owner(), user.id)).toBe(false);
    expect(await platformAudit(owner(), user.id, ['two_factor_disabled'])).toMatchObject([
      { actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
    expect(await queuedEmails(user.email, 'factor-removed')).toEqual([]);
    expectLoggedWithoutAddress(logged, 'two_factor_disabled', user.email);
  });

  it('ACC-008: generate-backup-codes riuscito risponde 200 con i 10 codici nuovi anche se l’email non si accoda: riga backup_codes_regenerated, nessuna email e il log senza l’indirizzo', async () => {
    const user = await newUser('email-non-accodata-codici');
    const { secret } = await activateTotp(owner(), user);
    const { cookie } = await signInWithTotp(user, secret);
    await changeSession(owner(), cookie, { authenticatedSecondsAgo: FRESH_SECONDS });

    failEnqueueOnce(user);
    const { response, logged } = await withConsole(() =>
      call('/two-factor/generate-backup-codes', { cookie, body: { password: user.password } }),
    );
    expect(response.status).toBe(200);
    const body = await bodyOf(response);
    expect(body?.backupCodes, 'i codici nuovi nella risposta').toHaveLength(10);
    expect(await platformAudit(owner(), user.id, ['backup_codes_regenerated'])).toMatchObject([
      { actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
    expect(await queuedEmails(user.email, 'backup-codes-regenerated')).toEqual([]);
    expectLoggedWithoutAddress(logged, 'backup_codes_regenerated', user.email);
  });

  it('ACC-008: se non parte pg-boss (getAppBoss) delete-passkey riuscito risponde 200: la passkey è tolta, riga passkey_removed, nessuna email e il log senza l’indirizzo', async () => {
    const { user, cookie, kept, removed } = await userWithTwoPasskeys('pg-boss-non-parte');

    failBossOnce(user);
    const { response, logged } = await withConsole(() =>
      call('/passkey/delete-passkey', { cookie, body: { id: removed.id } }),
    );
    expect(response.status).toBe(200);
    expect((await passkeysOf(owner(), user.id)).map((row) => row.id)).toEqual([kept.id]);
    expect(await platformAudit(owner(), user.id, ['passkey_removed'])).toMatchObject([
      { object_type: 'passkey', object_id: removed.id },
    ]);
    expect(await queuedEmails(user.email, 'factor-removed')).toEqual([]);
    expectLoggedWithoutAddress(logged, 'passkey_removed', user.email);
  });

  it('OPS-020 ACC-008: se non si scrive la riga di registro, delete-passkey risponde 500 e il cambio resta: la passkey è tolta e la riga passkey_removed non c’è', async () => {
    const { user, cookie, kept, removed } = await userWithTwoPasskeys('registro-non-scritto');

    // Nella richiesta di delete-passkey l'unica riga di registro è passkey_removed: nessuna sessione nasce o finisce.
    vi.mocked(auditUser).mockRejectedValueOnce(new Error('registro delle azioni non raggiungibile'));
    const { response } = await withConsole(() => call('/passkey/delete-passkey', { cookie, body: { id: removed.id } }));
    expect(response.status).toBe(500);
    expect((await passkeysOf(owner(), user.id)).map((row) => row.id)).toEqual([kept.id]);
    expect(await platformActions(owner(), user.id, ['passkey_removed'])).toEqual([]);
  });

  it('ACC-008: il guasto simulato vale per una sola email: dopo una rimozione senza email, la rimozione seguente accoda la sua e ogni rimozione ha la sua riga', async () => {
    const user = await newUser('email-dopo-guasto');
    const kept = await insertPasskey(owner(), user.id, 'Resta');
    const first = await insertPasskey(owner(), user.id, 'Prima da togliere');
    const second = await insertPasskey(owner(), user.id, 'Seconda da togliere');
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, {
      kind: 'passkey',
      authenticatedSecondsAgo: FRESH_SECONDS,
      passkeyId: kept.id,
    });

    failEnqueueOnce(user);
    const failed = await withConsole(() => call('/passkey/delete-passkey', { cookie, body: { id: first.id } }));
    expect(failed.response.status).toBe(200);
    expect(await queuedEmails(user.email, 'factor-removed'), 'la prima rimozione resta senza email').toEqual([]);

    const response = await call('/passkey/delete-passkey', { cookie, body: { id: second.id } });
    expect(response.status).toBe(200);
    expect(await queuedEmails(user.email, 'factor-removed'), 'la seconda accoda la sua').toHaveLength(1);
    const rows = await platformAudit(owner(), user.id, ['passkey_removed']);
    expect(rows.map((row) => row.object_id).sort()).toEqual([first.id, second.id].sort());
  });
});

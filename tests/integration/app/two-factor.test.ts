import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { ADMIN_HOST, cookiePair, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  activateTotp,
  bodyOf,
  call,
  changeSession,
  COOKIE,
  deleteQueuedEmails,
  enableTotp,
  insertPasskey,
  makePlatformAdmin,
  platformActions,
  platformAudit,
  queuedEmails,
  sessionOf,
  sessionsOf,
  signIn,
  signInWithTotp,
  startTotpSignIn,
  statusAndCode,
  twoFactorEnabledOf,
  twoFactorRowsOf,
} from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { totpCode, wrongTotpCode } from '../../fixtures/totp';

// Verifica in due passaggi (TOTP e codici di recupero) con le regole di ACC-008 e la promozione sul posto di ACC-003
// (03 ACC-003, ACC-007, ACC-008, §Plugin `sessionPolicy`; ACC-T03). I codici TOTP si calcolano nel test
// (tests/fixtures/totp.ts) dal segreto restituito da /two-factor/enable; le passkey e i `kind` delle sessioni forti si
// scrivono con il proprietario (la cerimonia WebAuthn è negli e2e), come le sessioni ammesse al primo fattore: la
// sessione di invites/accept (fromInvite = true) arriva con ACC-T06, qui si imposta sulla riga (03 ACC-T03). Le email si
// leggono dalla coda (lavori email.send), le righe dal registro di piattaforma (audit_log con shop_id nullo).

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const FRESH_SECONDS = 60;
const STALE_SECONDS = 5 * 60 + 1;
const FACTOR_ACTIONS = ['two_factor_enabled', 'two_factor_disabled', 'backup_codes_regenerated'] as const;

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

const within = (date: Date | null | undefined, fromMs: number, toMs: number) =>
  date !== null && date !== undefined && date.getTime() >= fromMs && date.getTime() <= toMs;

/** Le righe trust-device-* di verification dell'utente. */
async function trustDeviceRows(userId: string): Promise<number> {
  const result = await owner().query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public."verification" WHERE "identifier" LIKE 'trust-device-%' AND "value" = $1`,
    [userId],
  );
  return result.rows[0]?.n ?? -1;
}

describe('attivazione del TOTP', () => {
  it('ACC-003 ACC-008: la sessione password ammessa al primo fattore attiva il TOTP: enable non scrive nulla, verify-totp promuove sul posto a password_totp con authenticatedAt nuovo, scrive two_factor_enabled e accoda l’email', async () => {
    const user = await newUser('attiva-totp');
    const { cookie } = await signIn(user, { rememberMe: false });
    await changeSession(owner(), cookie, { fromInvite: true, authenticatedSecondsAgo: FRESH_SECONDS });
    const before = await sessionOf(owner(), cookie);

    const { secret } = await enableTotp(user, cookie);
    expect(await twoFactorRowsOf(owner(), user.id)).toMatchObject([{ verified: false }]);
    expect(await twoFactorEnabledOf(owner(), user.id)).toBe(false);
    expect(await platformActions(owner(), user.id, FACTOR_ACTIONS), 'enable da solo').toEqual([]);
    expect(await queuedEmails(user.email, 'factor-added'), 'enable da solo').toEqual([]);

    const wrong = await call('/two-factor/verify-totp', { cookie, body: { code: wrongTotpCode(secret) } });
    expect(wrong.status, 'codice sbagliato').not.toBe(200);
    expect(await platformActions(owner(), user.id, FACTOR_ACTIONS), 'codice sbagliato').toEqual([]);
    expect(await queuedEmails(user.email, 'factor-added'), 'codice sbagliato').toEqual([]);
    expect(await sessionOf(owner(), cookie)).toMatchObject({ kind: 'password' });

    const started = Date.now() - 1000;
    const response = await call('/two-factor/verify-totp', { cookie, body: { code: totpCode(secret) } });
    expect(response.status).toBe(200);
    const rotated = cookiePair(response, COOKIE.session);
    expect(rotated, 'la verifica ruota la sessione').toBeDefined();
    const after = await sessionOf(owner(), rotated!);
    expect(after).toMatchObject({
      kind: 'password_totp',
      originHost: before!.originHost,
      rememberMe: false,
      fromInvite: null,
      factorEnrollUntil: null,
    });
    expect(within(after!.authenticatedAt, started, Date.now() + 1000), 'authenticatedAt impostato alla verifica').toBe(
      true,
    );
    expect(await sessionOf(owner(), cookie), 'la sessione password non esiste più').toBeUndefined();
    expect(await twoFactorEnabledOf(owner(), user.id)).toBe(true);
    expect(await twoFactorRowsOf(owner(), user.id)).toMatchObject([{ verified: true }]);

    expect(await platformAudit(owner(), user.id, FACTOR_ACTIONS)).toMatchObject([
      { action: 'two_factor_enabled', actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
    const emails = await queuedEmails(user.email, 'factor-added');
    expect(emails).toHaveLength(1);
    expect(emails[0]!.data).toMatchObject({ method: 'totp' });
  });

  it('ACC-003: verify-totp da una sessione passkey di un utente con passkey lascia kind passkey e copia authenticatedAt', async () => {
    const user = await newUser('totp-da-passkey');
    await insertPasskey(owner(), user.id);
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 120 });
    const before = await sessionOf(owner(), cookie);

    const { secret } = await enableTotp(user, cookie);
    const response = await call('/two-factor/verify-totp', { cookie, body: { code: totpCode(secret) } });
    expect(response.status).toBe(200);
    const after = await sessionOf(owner(), cookiePair(response, COOKIE.session)!);
    expect(after).toMatchObject({ kind: 'passkey', rememberMe: before!.rememberMe });
    expect(after!.authenticatedAt!.getTime(), 'authenticatedAt copiato').toBe(before!.authenticatedAt!.getTime());
    expect(await platformActions(owner(), user.id, FACTOR_ACTIONS)).toEqual(['two_factor_enabled']);
  });

  it('ACC-008: un utente con una passkey entrato con la sola password non attiva il TOTP: enable risponde 403 e non crea righe', async () => {
    const user = await newUser('totp-password-con-passkey');
    await insertPasskey(owner(), user.id);
    const { cookie } = await signIn(user);
    const response = await call('/two-factor/enable', { cookie, body: { password: user.password } });
    expect(response.status).toBe(403);
    expect(await twoFactorRowsOf(owner(), user.id)).toEqual([]);
  });

  it('ACC-008: un utente senza fattori con una sessione password di login riceve 403 FACTOR_ENROLL_CONFIRMATION_REQUIRED su /two-factor/enable', async () => {
    const user = await newUser('totp-senza-conferma');
    const { cookie } = await signIn(user);
    expect(
      await statusAndCode(await call('/two-factor/enable', { cookie, body: { password: user.password } })),
    ).toEqual({ status: 403, code: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED' });
    expect(await twoFactorRowsOf(owner(), user.id)).toEqual([]);
  });

  it('ACC-008: la sessione da invites/accept di più di 5 minuti non attiva più il primo fattore (403 FACTOR_ENROLL_CONFIRMATION_REQUIRED)', async () => {
    const user = await newUser('totp-invito-vecchio');
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { fromInvite: true, authenticatedSecondsAgo: STALE_SECONDS });
    expect(
      await statusAndCode(await call('/two-factor/enable', { cookie, body: { password: user.password } })),
    ).toEqual({ status: 403, code: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED' });
  });

  it('ACC-008: segreto non verificato: con una passkey, una riga di twoFactor non verificata e una sessione password, get-totp-uri risponde 404 e verify-totp con il codice giusto 403; il TOTP resta spento e la sessione password', async () => {
    const user = await newUser('segreto-non-verificato');
    await insertPasskey(owner(), user.id);
    const strong = await signIn(user);
    await changeSession(owner(), strong.cookie, { kind: 'passkey', authenticatedSecondsAgo: FRESH_SECONDS });
    const { secret } = await enableTotp(user, strong.cookie);
    expect(await twoFactorRowsOf(owner(), user.id)).toMatchObject([{ verified: false }]);

    const { cookie } = await signIn(user);
    const uri = await call('/two-factor/get-totp-uri', { cookie, body: { password: user.password } });
    expect(uri.status).toBe(404);
    expect(await bodyOf(uri), 'nessun segreto nella risposta').not.toHaveProperty('totpURI');
    const verify = await call('/two-factor/verify-totp', { cookie, body: { code: totpCode(secret) } });
    expect(verify.status).toBe(403);
    expect(await twoFactorEnabledOf(owner(), user.id)).toBe(false);
    expect(await sessionOf(owner(), cookie)).toMatchObject({ kind: 'password' });
    expect(await platformActions(owner(), user.id, FACTOR_ACTIONS)).toEqual([]);
  });

  it('ACC-008: /two-factor/get-totp-uri risponde 404 anche con una sessione passkey recente, su app e su admin', async () => {
    const user = await newUser('totp-uri');
    await insertPasskey(owner(), user.id);
    for (const host of [undefined, ADMIN_HOST]) {
      const { cookie } = await signIn(user, { host });
      await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 10 });
      const response = await call('/two-factor/get-totp-uri', { host, cookie, body: { password: user.password } });
      expect(response.status, host ?? 'app').toBe(404);
    }
  });

  // La riga resta non verificata fra i due enable: si retrodata di 10 minuti, sotto i 15 della pulizia notturna
  // auth.cleanupLoginFailures, che un altro file può lanciare in mezzo (03, nota (7) del piano di ACC-T04). enable
  // aggiorna per id la riga non verificata: lo stesso id dice che la riga è quella di prima, non una nuova creata dopo
  // una pulizia.
  it('ACC-008: pending_since nasce con l’enable e un nuovo enable sulla stessa riga non verificata (stesso id) lo riporta ad adesso', async () => {
    const user = await newUser('pending-since');
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { fromInvite: true, authenticatedSecondsAgo: 0 });
    const first = Date.now() - 1000;
    await enableTotp(user, cookie);
    const [created] = await twoFactorRowsOf(owner(), user.id);
    expect(within(created!.pendingSince, first, Date.now() + 1000), 'pending_since alla creazione').toBe(true);

    const backdated = await owner().query(
      `UPDATE public."twoFactor" SET "pending_since" = now() - interval '10 minutes' WHERE "userId" = $1`,
      [user.id],
    );
    expect(backdated.rowCount, 'riga retrodatata').toBe(1);
    const second = Date.now() - 1000;
    await enableTotp(user, cookie);
    const rows = await twoFactorRowsOf(owner(), user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id, 'la stessa riga, aggiornata dal secondo enable').toBe(created!.id);
    expect(within(rows[0]!.pendingSince, second, Date.now() + 1000), 'pending_since riportato ad adesso').toBe(true);
  });
});

describe('login con TOTP e codici di recupero', () => {
  it('ACC-003 ACC-007: il login con password e TOTP crea una sessione password_totp con authenticatedAt adesso, con e senza ricordami', async () => {
    const user = await newUser('login-totp');
    const { secret } = await activateTotp(owner(), user);
    for (const rememberMe of [true, false]) {
      const started = Date.now() - 1000;
      const { cookie, response } = await signInWithTotp(user, secret, { rememberMe });
      const row = await sessionOf(owner(), cookie);
      expect(row, `ricordami ${rememberMe}`).toMatchObject({ kind: 'password_totp', rememberMe, fromInvite: null });
      expect(within(row!.authenticatedAt, started, Date.now() + 1000)).toBe(true);
      expect(cookiePair(response, COOKIE.session)).toBeDefined();
    }
  });

  it('ACC-T03: il cookie two_factor del login si chiama __Host-ba.two_factor, con Path=/, Secure e HttpOnly e senza Domain', async () => {
    const user = await newUser('cookie-two-factor');
    await activateTotp(owner(), user);
    const { response } = await startTotpSignIn(user);
    const lines = response.headers.getSetCookie().filter((line) => line.includes('two_factor='));
    expect(lines).toHaveLength(1);
    const [line] = lines;
    expect(line).toMatch(/^__Host-ba\.two_factor=/);
    expect(line).toMatch(/;\s*Path=\/(;|$)/i);
    expect(line).toMatch(/;\s*Secure(;|$)/i);
    expect(line).toMatch(/;\s*HttpOnly(;|$)/i);
    expect(line).not.toMatch(/;\s*Domain=/i);
  });

  it('ACC-003: il login con un codice di recupero crea una sessione password_totp', async () => {
    const user = await newUser('login-recupero');
    const { backupCodes } = await activateTotp(owner(), user);
    expect(backupCodes.length).toBeGreaterThan(0);
    const { cookie } = await startTotpSignIn(user);
    const response = await call('/two-factor/verify-backup-code', { cookie, body: { code: backupCodes[0] } });
    expect(response.status).toBe(200);
    expect(await sessionOf(owner(), cookiePair(response, COOKIE.session)!)).toMatchObject({ kind: 'password_totp' });
  });

  it('OPS-020: il login con TOTP registra ogni scrittura di sessione: session_created della sessione provvisoria, session_revoked e session_created di quella definitiva', async () => {
    const user = await newUser('registro-totp');
    const { secret } = await activateTotp(owner(), user);
    const sessionActions = ['session_created', 'session_revoked'];
    const before = (await platformActions(owner(), user.id, sessionActions)).length;
    const { cookie } = await signInWithTotp(user, secret);
    expect((await platformActions(owner(), user.id, sessionActions)).slice(before)).toEqual([
      'session_created',
      'session_revoked',
      'session_created',
    ]);
    const final = await sessionOf(owner(), cookie);
    const rows = await platformAudit(owner(), user.id, ['session_created']);
    expect(rows.at(-1)).toMatchObject({ object_type: 'session', object_id: final!.id, actor_type: 'user' });
  });

  it.each([true, false])(
    'ACC-003: verify-totp e verify-backup-code con trustDevice = %s nel corpo rispondono 400 TRUST_DEVICE_NOT_ALLOWED, senza sessione nuova né riga trust-device-*',
    async (trustDevice) => {
      const user = await newUser('trust-device');
      const { secret, backupCodes } = await activateTotp(owner(), user);
      const sessionsBefore = (await sessionsOf(owner(), user.id)).length;

      const totp = await startTotpSignIn(user);
      const viaTotp = await call('/two-factor/verify-totp', {
        cookie: totp.cookie,
        body: { code: totpCode(secret), trustDevice },
      });
      expect(await statusAndCode(viaTotp)).toEqual({ status: 400, code: 'TRUST_DEVICE_NOT_ALLOWED' });
      expect(cookiePair(viaTotp, COOKIE.session)).toBeUndefined();

      const backup = await startTotpSignIn(user);
      const viaBackup = await call('/two-factor/verify-backup-code', {
        cookie: backup.cookie,
        body: { code: backupCodes[0], trustDevice },
      });
      expect(await statusAndCode(viaBackup)).toEqual({ status: 400, code: 'TRUST_DEVICE_NOT_ALLOWED' });

      expect((await sessionsOf(owner(), user.id)).length).toBe(sessionsBefore);
      expect(await trustDeviceRows(user.id)).toBe(0);
    },
  );

  it.each([true, false])(
    'ACC-003: verify-backup-code con disableSession = %s nel corpo risponde 400 DISABLE_SESSION_NOT_ALLOWED e il codice di recupero resta utilizzabile',
    async (disableSession) => {
      const user = await newUser('disable-session');
      const { backupCodes } = await activateTotp(owner(), user);
      const code = backupCodes[0];
      const first = await startTotpSignIn(user);
      const refused = await call('/two-factor/verify-backup-code', {
        cookie: first.cookie,
        body: { code, disableSession },
      });
      expect(await statusAndCode(refused)).toEqual({ status: 400, code: 'DISABLE_SESSION_NOT_ALLOWED' });

      const second = await startTotpSignIn(user);
      const accepted = await call('/two-factor/verify-backup-code', { cookie: second.cookie, body: { code } });
      expect(accepted.status, 'lo stesso codice vale ancora').toBe(200);
    },
  );

  // Nota (r) della sesta revisione di ACC-T03: verify-backup-code risponde solo senza sessione; con una sessione Better
  // Auth consumerebbe il codice fuori dal login, senza le regole di kind né il contatore per utente.
  it('ACC-003 NEG-010: verify-backup-code con la sessione password_totp di un utente con il TOTP risponde 404 NOT_FOUND e non consuma il codice, che vale poi per un login', async () => {
    const user = await newUser('recupero-con-sessione');
    const { backupCodes, cookie } = await activateTotp(owner(), user);
    const code = backupCodes[0]!;
    expect(await sessionOf(owner(), cookie)).toMatchObject({ kind: 'password_totp' });

    const refused = await call('/two-factor/verify-backup-code', { cookie, body: { code } });
    expect(await statusAndCode(refused)).toEqual({ status: 404, code: 'NOT_FOUND' });

    const login = await startTotpSignIn(user);
    const accepted = await call('/two-factor/verify-backup-code', { cookie: login.cookie, body: { code } });
    expect(accepted.status, 'lo stesso codice vale per il login').toBe(200);
    expect(await sessionOf(owner(), cookiePair(accepted, COOKIE.session)!)).toMatchObject({ kind: 'password_totp' });
  });
});

describe('codici di recupero', () => {
  it('ACC-008: /two-factor/generate-backup-codes risponde 403 da una sessione password e da una password_totp di più di 5 minuti, e riesce da una password_totp recente con riga ed email', async () => {
    const user = await newUser('rigenera-codici');
    const { secret } = await activateTotp(owner(), user);
    const { cookie } = await signInWithTotp(user, secret);
    const regenerate = () => call('/two-factor/generate-backup-codes', { cookie, body: { password: user.password } });

    await changeSession(owner(), cookie, { kind: 'password', authenticatedSecondsAgo: 10 });
    expect((await regenerate()).status, 'sessione password').toBe(403);
    await changeSession(owner(), cookie, { kind: 'password_totp', authenticatedSecondsAgo: STALE_SECONDS });
    expect((await regenerate()).status, 'password_totp di più di 5 minuti').toBe(403);
    expect(await platformActions(owner(), user.id, ['backup_codes_regenerated'])).toEqual([]);
    expect(await queuedEmails(user.email, 'backup-codes-regenerated')).toEqual([]);

    await changeSession(owner(), cookie, { authenticatedSecondsAgo: FRESH_SECONDS });
    const response = await regenerate();
    expect(response.status, 'password_totp recente').toBe(200);
    expect(await platformAudit(owner(), user.id, ['backup_codes_regenerated'])).toMatchObject([
      { actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
    expect(await queuedEmails(user.email, 'backup-codes-regenerated')).toHaveLength(1);
  });

  it('ACC-008: per un amministratore della piattaforma /two-factor/generate-backup-codes risponde 403 da una password_totp recente', async () => {
    const user = await newUser('rigenera-admin');
    const { secret } = await activateTotp(owner(), user);
    await makePlatformAdmin(owner(), user.id);
    const { cookie } = await signInWithTotp(user, secret);
    const response = await call('/two-factor/generate-backup-codes', { cookie, body: { password: user.password } });
    expect(response.status).toBe(403);
    expect(await platformActions(owner(), user.id, ['backup_codes_regenerated'])).toEqual([]);
  });
});

describe('disattivazione del TOTP', () => {
  it('ACC-008: un utente con passkey e TOTP disattiva il TOTP da una sessione passkey recente: riga two_factor_disabled ed email «un metodo di accesso è stato rimosso»', async () => {
    const user = await newUser('disattiva-totp');
    const { cookie } = await activateTotp(owner(), user);
    await insertPasskey(owner(), user.id);
    await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: FRESH_SECONDS });
    const before = await sessionOf(owner(), cookie);
    const response = await call('/two-factor/disable', { cookie, body: { password: user.password } });
    expect(response.status).toBe(200);
    expect(await twoFactorEnabledOf(owner(), user.id)).toBe(false);
    expect(await platformAudit(owner(), user.id, ['two_factor_disabled'])).toMatchObject([
      { actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
    const emails = await queuedEmails(user.email, 'factor-removed');
    expect(emails).toHaveLength(1);
    expect(emails[0]!.data).toMatchObject({ method: 'totp' });
    // La disattivazione ruota sempre la sessione (replaceSession): la nuova resta passkey con lo stesso
    // authenticatedAt e lo stesso rememberMe, e la vecchia non esiste più.
    const rotated = cookiePair(response, COOKIE.session);
    expect(rotated, 'cookie della sessione ruotata').toBeDefined();
    const after = await sessionOf(owner(), rotated!);
    expect(after).toMatchObject({ kind: 'passkey', rememberMe: before!.rememberMe });
    expect(after!.id).not.toBe(before!.id);
    expect(after!.authenticatedAt!.getTime()).toBe(before!.authenticatedAt!.getTime());
    expect(await sessionOf(owner(), cookie), 'la sessione vecchia non esiste più').toBeUndefined();
  });

  it('ACC-008: un utente con il solo TOTP riceve 403 LAST_FACTOR su /two-factor/disable da una sessione password_totp recente, senza righe né email', async () => {
    const user = await newUser('ultimo-totp');
    const { cookie } = await activateTotp(owner(), user);
    const response = await call('/two-factor/disable', { cookie, body: { password: user.password } });
    expect(await statusAndCode(response)).toEqual({ status: 403, code: 'LAST_FACTOR' });
    expect(await twoFactorEnabledOf(owner(), user.id)).toBe(true);
    expect(await platformActions(owner(), user.id, ['two_factor_disabled'])).toEqual([]);
    expect(await queuedEmails(user.email, 'factor-removed')).toEqual([]);
  });

  it('ACC-008: /two-factor/disable da una sessione passkey di più di 5 minuti risponde 403 e il TOTP resta', async () => {
    const user = await newUser('disattiva-vecchia');
    const { cookie } = await activateTotp(owner(), user);
    await insertPasskey(owner(), user.id);
    await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: STALE_SECONDS });
    const response = await call('/two-factor/disable', { cookie, body: { password: user.password } });
    expect(response.status).toBe(403);
    expect(await twoFactorEnabledOf(owner(), user.id)).toBe(true);
  });

  // Better Auth 1.7.29 risponde 200 a /two-factor/disable anche senza un TOTP attivo: la riga e l'email valgono solo per
  // una rimozione vera (03, riga di ACC-T03, note della terza revisione (e)).
  it('ACC-008: /two-factor/disable di un utente con la sola passkey, anche con una riga di twoFactor non verificata, non scrive two_factor_disabled e non accoda email', async () => {
    const user = await newUser('disattiva-senza-totp');
    await insertPasskey(owner(), user.id);
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: FRESH_SECONDS });
    await enableTotp(user, cookie);
    expect(await twoFactorRowsOf(owner(), user.id)).toMatchObject([{ verified: false }]);

    const response = await call('/two-factor/disable', { cookie, body: { password: user.password } });
    expect(response.status, 'Better Auth non rifiuta la disattivazione').toBe(200);
    expect(await twoFactorEnabledOf(owner(), user.id)).toBe(false);
    expect(await platformActions(owner(), user.id, ['two_factor_disabled'])).toEqual([]);
    expect(await queuedEmails(user.email, 'factor-removed')).toEqual([]);
  });
});

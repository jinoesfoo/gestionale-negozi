import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { command as grantCommand } from '@/cli/commands/admin-grant';
import { command as revokeCommand } from '@/cli/commands/admin-revoke';
import { type CliCommand, type CliIo, runCli } from '@/cli/run';
import { resolveAdminAccess } from '@/server/auth/admin-access';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import {
  adminFunctionsOf,
  changePlatformAdmin,
  ENROLLMENT_LINK,
  enrollmentHashOf,
  enrollmentTokensOf,
  insertEnrollmentToken,
  nominateAdmin,
  platformAdminOf,
  setPasskeyCreatedAt,
} from '../../fixtures/admin';
import { ADMIN_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  bodyOf,
  call,
  changeSession,
  deleteQueuedEmails,
  insertPasskey,
  passkeysOf,
  platformAudit,
  sessionsOf,
  signIn,
} from '../../fixtures/auth-flows';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import { type TestEnv, validCliEnv } from '../../fixtures/env';

// I comandi admin:grant e admin:revoke (07 §Area e accesso, ADM-001, ADM-011; 03 ACC-001 e §Registro, r. 126; OPS-020;
// ADM-T01, nota (3) del piano), sul modello di admin-reset-2fa.test.ts. Si eseguono in due modi:
// - come processo figlio, come il CLI vero: `node --import tsx src/cli.ts admin:grant …` con spawnSync e il solo
//   ambiente del CLI (validCliEnv() e l'indirizzo del proprietario dei test), senza DATABASE_URL né BETTER_AUTH_SECRET:
//   le righe admin_granted e admin_revoked si scrivono con audit_platform nella transazione del proprietario;
// - nello stesso processo, con il `command` del file eseguito da runCli come fa il CLI.
// admin:grant <email>, in una transazione del proprietario: l'utente con quell'email (in minuscolo) o, se manca, uno
// nuovo senza account né password (name = email, emailVerified = true); la riga di platform_admins inserita, riattivata
// con created_at = now() se era inattiva, lasciata com'è se era attiva; le passkey e le sessioni dell'utente cancellate
// (su ogni host); i link non usati dell'utente cancellati e un link nuovo (token di 32 byte in base64url, salvato solo
// come hash SHA-256, valido 30 minuti); la riga di piattaforma admin_granted con actor_type 'user', autore e oggetto
// l'utente, shop_id NULL e after { userCreated, nomination: 'new' | 'reactivated' | 'active', passkeysDeleted,
// sessionsRevoked }. Stampa su stdout il link `http://admin.localhost:3000/registra-passkey/<token>` su una riga sua,
// la validità di 30 minuti, `Passkey cancellate: <n>` e `Sessioni chiuse: <n>`; nessuna email accodata. Codice 0.
// admin:revoke <email>: con una riga attiva, active = false (created_at invariato), sessioni e link non usati
// cancellati, riga admin_revoked con after { sessionsRevoked }, stampa `Sessioni chiuse: <n>`, codice 0; senza una riga
// attiva (utente non amministratore, nomina già revocata, email sconosciuta) codice 3, un messaggio su stderr e nessuna
// scrittura. Una sessione passkey su admin che prima entrava nel pannello (resolveAdminAccess ok), dopo admin:revoke
// riceve not_found; dopo la riattivazione di una nomina inattiva, una sessione passkey su admin con una passkey creata
// prima della riattivazione riceve passkey_required (dalle due revisioni di ADM-T01). Nessun testo contiene l'id dell'utente o l'hash del token, e stderr non ha i testi dei rifiuti di runCli
// né dei segnaposto. In fase test i due comandi sono ancora i segnaposto di FON-T06 (codice 64) e la tabella
// admin_enrollment_tokens non c'è: le prove falliscono sui codici d'uscita, sulle righe e sulle importazioni.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
/** Le email degli utenti creati dal comando: si cancellano alla fine, cercandoli per email. */
const commandEmails: string[] = [];

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const CHILD_TIMEOUT_MS = 40_000;
const CHILD_TEST_TIMEOUT_MS = 90_000;
/** La validità del link: 30 minuti (07 ADM-011), con un margine per il tempo dei passi. */
const LINK_MS = 30 * 60_000;
const LINK_TOLERANCE_MS = 60_000;
const NOT_EXPECTED = ['rifiutato', 'Comando sconosciuto', 'non ancora disponibile'];
const PASSKEYS_LINE = /^Passkey cancellate: (\d+)$/m;
const SESSIONS_LINE = /^Sessioni chiuse: (\d+)$/m;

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

/** Un'email nuova, di nessun utente: la crea il comando. */
function newEmail(label: string): string {
  const email = `prova-${label}-${randomUUID().slice(0, 8)}@prove.invalid`;
  commandEmails.push(email);
  return email;
}

function cliEnv(): TestEnv {
  return { ...validCliEnv(), DATABASE_OWNER_URL: testDatabaseUrl('owner') };
}

interface Run {
  code: number | null;
  out: string;
  err: string;
}

/** `node --import tsx src/cli.ts <comando> <argomenti>` dalla cartella del progetto, come `pnpm cli`. */
function runChild(name: string, args: readonly string[]): Run {
  const env = cliEnv();
  expect(env, 'il CLI vero non ha DATABASE_URL').not.toHaveProperty('DATABASE_URL');
  expect(env, 'né BETTER_AUTH_SECRET').not.toHaveProperty('BETTER_AUTH_SECRET');
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', name, ...args], {
    cwd: ROOT,
    env: env as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: CHILD_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  expect(result.signal, `il comando è stato interrotto; stderr: ${result.stderr}`).toBeNull();
  return { code: result.status, out: result.stdout, err: result.stderr };
}

/** Il comando nello stesso processo, con runCli e le uscite in memoria. */
async function runInProcess(name: string, command: CliCommand, args: readonly string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const code = await runCli([name, ...args], cliEnv(), { [name]: command }, io);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

const grant = (email: string) => runInProcess('admin:grant', grantCommand, [email]);
const revoke = (email: string) => runInProcess('admin:revoke', revokeCommand, [email]);

/** Il codice d'uscita atteso, e nessun testo dei rifiuti di runCli o dei segnaposto. */
function expectExit(run: Run, code: number): void {
  expect(run.code, `codice d’uscita\n--- stdout ---\n${run.out}\n--- stderr ---\n${run.err}`).toBe(code);
  for (const text of NOT_EXPECTED) expect(run.err, `stderr senza «${text}»`).not.toContain(text);
}

/** Il token del link stampato da admin:grant. */
function tokenOf(run: Run): string {
  const match = ENROLLMENT_LINK.exec(run.out);
  expect(match, `il link di registrazione su una riga sua\n${run.out}`).not.toBeNull();
  return match![1]!;
}

/** Il numero stampato sulla riga data. */
function countOf(run: Run, line: RegExp): number {
  const match = line.exec(run.out);
  expect(match, `${String(line)}\n${run.out}`).not.toBeNull();
  return Number(match![1]);
}

interface UserRow {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
}

async function userByEmail(email: string): Promise<UserRow | undefined> {
  const result = await owner().query<UserRow>(
    'SELECT "id", "name", "email", "emailVerified" FROM public."user" WHERE "email" = $1',
    [email],
  );
  return result.rows[0];
}

async function accountsOf(userId: string): Promise<number> {
  const result = await owner().query('SELECT 1 FROM public."account" WHERE "userId" = $1', [userId]);
  return result.rowCount ?? 0;
}

/** /get-session con il cookie: il corpo, null se la sessione non vale più. */
async function sessionBody(cookie: string, host?: string) {
  const response = await call('/get-session', { cookie, host, method: 'GET' });
  return response.status === 200 ? bodyOf(response) : { status: response.status };
}

/** Gli header di una richiesta al pannello, con il cookie dato. */
function adminHeaders(cookie: string): Headers {
  return new Headers({ host: ADMIN_HOST, cookie });
}

/** admin_enrollment_claim da app_user, come la chiama l'app. */
async function claim(token: string): Promise<string | null> {
  const result = await rolePool('app').query<{ user_id: string | null }>(
    'SELECT public.admin_enrollment_claim($1) AS user_id',
    [enrollmentHashOf(token)],
  );
  return result.rows[0]!.user_id;
}

/** Nessun testo del comando contiene l'id dell'utente o gli hash dei link. */
async function expectNoSecrets(run: Run, userId: string): Promise<void> {
  const text = `${run.out}\n${run.err}`;
  expect(text).not.toContain(userId);
  for (const row of await enrollmentTokensOf(owner(), userId)) expect(text).not.toContain(row.tokenHash);
}

describe('admin:grant', () => {
  it(
    'ADM-011 ACC-001: come processo figlio, su un’email nuova crea l’utente senza password, lo nomina, stampa il link di 30 minuti e scrive admin_granted',
    async () => {
      const email = newEmail('grant-nuovo');
      const started = Date.now();
      const run = runChild('admin:grant', [email.toUpperCase()]);
      expectExit(run, 0);
      const user = await userByEmail(email);
      expect(user).toMatchObject({ email, name: email, emailVerified: true });
      expect(await accountsOf(user!.id), 'nessun account, quindi nessuna password').toBe(0);
      expect(await platformAdminOf(owner(), user!.id)).toMatchObject({ active: true });
      const token = tokenOf(run);
      const rows = await enrollmentTokensOf(owner(), user!.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ tokenHash: enrollmentHashOf(token), usedAt: null });
      expect(rows[0]!.expiresAt.getTime()).toBeGreaterThanOrEqual(started + LINK_MS - LINK_TOLERANCE_MS);
      expect(rows[0]!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + LINK_MS + LINK_TOLERANCE_MS);
      expect(run.out).toContain('30 minuti');
      expect(countOf(run, PASSKEYS_LINE)).toBe(0);
      expect(countOf(run, SESSIONS_LINE)).toBe(0);
      const audit = await platformAudit(owner(), user!.id, ['admin_granted']);
      expect(audit).toMatchObject([
        {
          actor_type: 'user',
          actor_user_id: user!.id,
          object_type: 'user',
          object_id: user!.id,
          shop_id: null,
          after: { userCreated: true, nomination: 'new', passkeysDeleted: 0, sessionsRevoked: 0 },
        },
      ]);
      expect(JSON.stringify(audit[0]!.after)).not.toContain(token);
      expect(JSON.stringify(audit[0]!.after)).not.toContain(enrollmentHashOf(token));
      await expectNoSecrets(run, user!.id);
    },
    CHILD_TEST_TIMEOUT_MS,
  );

  it('ADM-011: su un utente con password, passkey e sessioni su app e su admin cancella le passkey e tutte le sessioni, lo stampa, e la password resta', async () => {
    const user = await newUser('grant-esistente');
    await insertPasskey(owner(), user.id, 'Prima');
    await insertPasskey(owner(), user.id, 'Seconda');
    const onApp = await signIn(user);
    const onAdmin = await signIn(user, { host: ADMIN_HOST, rememberMe: false });
    expect(await sessionBody(onApp.cookie)).toMatchObject({ user: { id: user.id } });

    const run = await grant(user.email);
    expectExit(run, 0);
    expect(countOf(run, PASSKEYS_LINE)).toBe(2);
    expect(countOf(run, SESSIONS_LINE)).toBe(2);
    expect(await passkeysOf(owner(), user.id)).toEqual([]);
    expect(await sessionsOf(owner(), user.id)).toEqual([]);
    expect(await sessionBody(onApp.cookie), 'la sessione di app aperta prima non vale più').toBeNull();
    expect(await sessionBody(onAdmin.cookie, ADMIN_HOST), 'nemmeno quella di admin').toBeNull();
    expect(await accountsOf(user.id)).toBe(1);
    expect(await platformAudit(owner(), user.id, ['admin_granted'])).toMatchObject([
      { after: { userCreated: false, nomination: 'new', passkeysDeleted: 2, sessionsRevoked: 2 } },
    ]);
    tokenOf(run);
    await expectNoSecrets(run, user.id);
  });

  it('ADM-001 ADM-011: su una nomina inattiva con created_at vecchio la riattiva con created_at della riattivazione, platform_admin_since restituisce la nuova data e una passkey creata prima della riattivazione riceve passkey_required', async () => {
    const user = await newUser('grant-riattiva');
    await nominateAdmin(owner(), user.id, { active: false, createdSecondsAgo: 10 * 86_400 });
    const started = new Date();
    const run = await grant(user.email);
    expectExit(run, 0);
    const row = await platformAdminOf(owner(), user.id);
    expect(row?.active).toBe(true);
    expect(row!.createdAt.getTime()).toBeGreaterThanOrEqual(started.getTime() - 5000);
    expect(row!.createdAt.getTime()).toBeLessThanOrEqual(Date.now() + 5000);
    expect(await adminFunctionsOf(rolePool('app'), user.id)).toEqual({ isAdmin: true, since: row!.createdAt });
    expect(await platformAudit(owner(), user.id, ['admin_granted'])).toMatchObject([
      { after: { userCreated: false, nomination: 'reactivated' } },
    ]);

    // Una passkey di un'ora fa: dopo la nomina vecchia (10 giorni fa), ma prima della riattivazione.
    const passkey = await insertPasskey(owner(), user.id);
    await setPasskeyCreatedAt(owner(), passkey.id, 3600);
    const onAdmin = await signIn(user, { host: ADMIN_HOST, rememberMe: false });
    await changeSession(owner(), onAdmin.cookie, {
      kind: 'passkey',
      authenticatedSecondsAgo: 0,
      passkeyId: passkey.id,
    });
    expect(
      await resolveAdminAccess(adminHeaders(onAdmin.cookie)),
      'una passkey creata prima della riattivazione non vale per il pannello',
    ).toEqual({ ok: false, denial: 'passkey_required' });
  });

  it('ADM-011: su una nomina già attiva lascia created_at invariato e scrive nomination active', async () => {
    const user = await newUser('grant-attivo');
    await nominateAdmin(owner(), user.id, { createdSecondsAgo: 3 * 86_400 });
    const before = await platformAdminOf(owner(), user.id);
    const run = await grant(user.email);
    expectExit(run, 0);
    expect(await platformAdminOf(owner(), user.id)).toEqual(before);
    expect(await platformAudit(owner(), user.id, ['admin_granted'])).toMatchObject([
      { after: { userCreated: false, nomination: 'active' } },
    ]);
  });

  it('ADM-011: un secondo admin:grant annulla il link non usato del primo: un solo link valido per volta', async () => {
    const user = await newUser('grant-due-link');
    const leftover = await insertEnrollmentToken(owner(), user.id);
    const first = tokenOf(await grant(user.email));
    const second = tokenOf(await grant(user.email));
    expect(first).not.toBe(second);
    const rows = await enrollmentTokensOf(owner(), user.id);
    expect(rows.map((row) => row.tokenHash)).toEqual([enrollmentHashOf(second)]);
    expect(await claim(leftover)).toBeNull();
    expect(await claim(first)).toBeNull();
    expect(await claim(second)).toBe(user.id);
  });

  it('ADM-011: admin:grant non accoda email: il link lo manda l’operatore', async () => {
    const email = newEmail('grant-email');
    expectExit(await grant(email), 0);
    const queued = await rolePool('jobs').query(
      "SELECT 1 FROM pgboss.job WHERE name = 'email.send' AND data->>'to' = $1",
      [email],
    );
    expect(queued.rowCount).toBe(0);
  });
});

describe('admin:revoke', () => {
  it(
    'ADM-001: come processo figlio, toglie la nomina (created_at invariato), chiude le sessioni su app e su admin (la sessione passkey che entrava nel pannello non entra più), annulla il link non usato, stampa quante sessioni ha chiuso e scrive admin_revoked',
    async () => {
      const user = await newUser('revoke');
      await nominateAdmin(owner(), user.id, { createdSecondsAgo: 86_400 });
      const before = await platformAdminOf(owner(), user.id);
      const token = await insertEnrollmentToken(owner(), user.id);
      const passkey = await insertPasskey(owner(), user.id);
      const onApp = await signIn(user);
      const onAdmin = await signIn(user, { host: ADMIN_HOST, rememberMe: false });
      await changeSession(owner(), onAdmin.cookie, {
        kind: 'passkey',
        authenticatedSecondsAgo: 0,
        passkeyId: passkey.id,
      });
      expect(
        await resolveAdminAccess(adminHeaders(onAdmin.cookie)),
        'prima del comando la sessione passkey su admin entra nel pannello',
      ).toMatchObject({ ok: true, ctx: { userId: user.id } });

      const run = runChild('admin:revoke', [user.email]);
      expectExit(run, 0);
      expect(countOf(run, SESSIONS_LINE)).toBe(2);
      expect(await platformAdminOf(owner(), user.id)).toEqual({ active: false, createdAt: before!.createdAt });
      expect(await adminFunctionsOf(rolePool('app'), user.id)).toEqual({ isAdmin: false, since: null });
      expect(await sessionsOf(owner(), user.id)).toEqual([]);
      expect(
        await sessionBody(onAdmin.cookie, ADMIN_HOST),
        'la sessione di admin aperta prima non vale più',
      ).toBeNull();
      expect(
        await resolveAdminAccess(adminHeaders(onAdmin.cookie)),
        'dopo il comando la stessa sessione non entra più nel pannello',
      ).toEqual({ ok: false, denial: 'not_found' });
      expect(await sessionBody(onApp.cookie)).toBeNull();
      expect(await enrollmentTokensOf(owner(), user.id)).toEqual([]);
      expect(await claim(token)).toBeNull();
      expect(await platformAudit(owner(), user.id, ['admin_revoked'])).toMatchObject([
        {
          actor_type: 'user',
          actor_user_id: user.id,
          object_type: 'user',
          object_id: user.id,
          shop_id: null,
          after: { sessionsRevoked: 2 },
        },
      ]);
      await expectNoSecrets(run, user.id);
    },
    CHILD_TEST_TIMEOUT_MS,
  );

  it('ADM-001: un admin:grant dopo admin:revoke riattiva la riga con created_at nuovo', async () => {
    const user = await newUser('revoke-grant');
    await nominateAdmin(owner(), user.id, { createdSecondsAgo: 86_400 });
    expectExit(await revoke(user.email), 0);
    const revoked = await platformAdminOf(owner(), user.id);
    const run = await grant(user.email);
    expectExit(run, 0);
    const row = await platformAdminOf(owner(), user.id);
    expect(row?.active).toBe(true);
    expect(row!.createdAt.getTime()).toBeGreaterThan(revoked!.createdAt.getTime());
    expect(await platformAudit(owner(), user.id, ['admin_granted'])).toMatchObject([
      { after: { nomination: 'reactivated' } },
    ]);
  });

  it('ADM-001: su un utente non amministratore, su una nomina già revocata e su un’email sconosciuta termina con 3 senza scrivere nulla', async () => {
    const plain = await newUser('revoke-utente');
    const session = await signIn(plain);
    const inactive = await newUser('revoke-inattivo');
    await nominateAdmin(owner(), inactive.id, { active: false, createdSecondsAgo: 86_400 });
    const inactiveRow = await platformAdminOf(owner(), inactive.id);

    for (const email of [plain.email, inactive.email, `sconosciuto-${randomUUID()}@prove.invalid`]) {
      const run = await revoke(email);
      expectExit(run, 3);
      expect(run.err, email).toMatch(/\S/);
    }
    expect(await platformAdminOf(owner(), plain.id)).toBeUndefined();
    expect(await platformAdminOf(owner(), inactive.id)).toEqual(inactiveRow);
    expect(await sessionBody(session.cookie), 'la sessione dell’utente resta').toMatchObject({
      user: { id: plain.id },
    });
    expect(await platformAudit(owner(), plain.id, ['admin_revoked'])).toEqual([]);
    expect(await platformAudit(owner(), inactive.id, ['admin_revoked'])).toEqual([]);
  });

  it('ADM-001: dopo admin:revoke la riga di platform_admins resta, con active = false', async () => {
    const user = await newUser('revoke-riga');
    await nominateAdmin(owner(), user.id);
    await changePlatformAdmin(owner(), user.id, { createdSecondsAgo: 7200 });
    expectExit(await revoke(user.email), 0);
    expect(await platformAdminOf(owner(), user.id)).toMatchObject({ active: false });
  });
});

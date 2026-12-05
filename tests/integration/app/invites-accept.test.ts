import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { TERMS } from '@/config/terms';
import { resolveShopAccess, type ShopAccessCtx } from '@/server/auth/access';
import { deactivateMembership, memberActionMeta, updateMemberRole } from '@/server/auth/members';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import {
  APP_HOST,
  type AuthCall,
  cookiePair,
  createTestUser,
  deleteTestUsers,
  type TestUser,
} from '../../fixtures/auth';
import {
  bodyOf,
  call,
  changeSession,
  COOKIE,
  deleteQueuedEmails,
  deleteRateLimitRows,
  deviceHashOf,
  knownLoginsOf,
  platformAudit,
  queuedEmails,
  sessionOf,
  sessionsOf,
  setCookieLines,
  signIn,
  statusAndCode,
  testIp,
} from '../../fixtures/auth-flows';
import { withConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { withQueryFailure } from '../../fixtures/db-failure';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  shopAudit,
  type TestShop,
} from '../../fixtures/shops';

// Accettazione degli inviti, POST /api/auth/invites/accept (area 03: ACC-020, ACC-021, ACC-002, ACC-003, ACC-005,
// ACC-008, ACC-011 e §Plugin `invites`; area 08: OPS-048), ACC-T06, piano (7)(b), con i punti (4)(b) e (6).
// - Gli inviti si scrivono con il proprietario come li scrive invites/create: token di 32 byte casuali in base64url,
//   salvato solo come SHA-256 esadecimale in token_hash, email in minuscolo, scadenza now() + 7 giorni
//   (platform.invitationDays); la validità si legge con invitation_lookup, chiamata da app_user senza contesto di negozio.
//   Le richieste passano da auth.handler come dietro il proxy (tests/fixtures/auth.ts).
// - Ordine dei controlli dell'endpoint: invito non valido (inesistente, scaduto, accettato, di un negozio closed) → 410
//   INVITATION_INVALID; sessione di un'altra email → 409 WRONG_ACCOUNT; utente esistente senza una sessione della sua
//   email → 401 LOGIN_REQUIRED; titolare senza la versione corrente e tutte le clausole di src/config/terms.ts → 400
//   TERMS_REQUIRED; lunghezza della password dell'utente nuovo (400 PASSWORD_TOO_SHORT), prima della riserva; riserva
//   già presa da meno di 10 minuti → 409 INVITATION_IN_PROGRESS. Nessuno di questi rifiuti tocca l'invito (claimed_at
//   resta nullo) né crea l'utente. Dopo la riserva, una password trapelata (pwnedCheck, 400 PASSWORD_COMPROMISED), un
//   linkAccount che fallisce (l'utente appena creato si cancella) e un invito riletto sotto blocco e non più valido (410)
//   rimettono claimed_at a NULL.
// - Il successo crea l'utente (email dell'invito, verificata, con il nome dato), l'account credential con la password,
//   la membership con il ruolo dell'invito (o riattiva quella disattivata, dopo il blocco dei titolari attivi in ordine
//   di id, ACC-011), per il titolare la riga di terms_acceptances nella stessa transazione della membership (lo stesso
//   now() di invitations.accepted_at e memberships.created_at), le righe member_joined e, per il titolare,
//   terms_accepted, e risponde { status: true, redirect: '/n/<slug>' }. L'utente nuovo entra con una sessione password
//   con rememberMe = false, fromInvite = true e il cookie di sessione del browser (senza Max-Age né Expires); quello
//   esistente tiene la sua sessione.
// - Revoca (piano (6)): declassare o disattivare un titolare con i servizi di src/server/auth/members.ts fa scadere nella
//   stessa transazione i suoi inviti pendenti nel negozio, con una riga invitations_revoked che ne porta il numero.
// - Dopo la revisione (riga di ACC-T06, ripianificazione (R4)): l'utente nuovo lascia nel registro di piattaforma una
//   sola riga user_created (autore e oggetto l'utente, shop_id NULL, after { via: 'invite', invitationId }, IP e
//   user-agent della richiesta), scritta nella transazione della membership; l'utente esistente e un'accettazione non
//   riuscita nessuna. Un nome vuoto, di soli spazi o oltre i 100 caratteri risponde 400 INVALID_NAME prima della
//   riserva. Se la sessione dell'utente nuovo non nasce dopo il passo 6, la risposta è 200 con il rimando ad /accedi e
//   l'invito resta accettato. L'invito si rilegge sotto blocco con l'ora dell'istruzione: anche una scadenza scritta da
//   una transazione cominciata dopo quella dell'accettazione la ferma (410), e l'utente nuovo creato nel frattempo si
//   cancella. Il guasto della sessione colpisce l'inserimento in "session" (parametri con kind 'password' e originHost
//   di app, che nessuna query precedente del percorso porta insieme).
// Il servizio delle password trapelate è simulato con vi.stubGlobal come in pwned-check.test.ts; il guasto di
// linkAccount con withQueryFailure sui parametri dell'inserimento in "account" (providerId 'credential', che nessuna
// query precedente del percorso porta); le prove di blocco come in shop-members.test.ts. Negozi propri con sottodominio
// casuale, cancellati per id alla fine (inviti, accettazioni delle condizioni, membership e righe di registro del
// negozio in cascata), poi gli utenti, compresi quelli nati dall'invito, cercati per email. Il file importa
// @/config/terms e chiama l'endpoint, le tabelle e le funzioni nuove di ACC-T06: finché mancano, fallisce.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const createdShopIds: string[] = [];
/** Le email invitate di utenti che nascono dall'invito: gli utenti si cercano per email alla fine. */
const invitedEmails: string[] = [];
const usedIps: string[] = [];

const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DEVICE = 'Chrome su Windows';
const SECURITY_URL = 'http://app.localhost:3000/sicurezza';
/** L'identificativo del browser di ACC-005: 32 byte in base64url senza padding. */
const ID_FORM = /^[A-Za-z0-9_-]{43}$/;
/** Un accesso di 5 minuti e 1 secondo fa: oltre il limite di ACC-008. */
const STALE_SECONDS = 5 * 60 + 1;
/** L'IP del browser che invia le azioni dei membri (x-forwarded-for). */
const ACTION_IP = '203.0.113.45';
/** Il tempo massimo per vedere le richieste in attesa dietro il blocco del proprietario, e l'intervallo dei controlli. */
const WAIT_TIMEOUT_MS = 15_000;
const WAIT_POLL_MS = 50;
const MANAGE = { action: 'members.manage' } as const;
const NEW_NAME = 'Giulia Invitata';

const INVALID = { status: 410, code: 'INVITATION_INVALID' } as const;
const TERMS_REQUIRED = { status: 400, code: 'TERMS_REQUIRED' } as const;
const ALL_CLAUSES = TERMS.clauses.map((clause) => clause.id);

afterEach(() => {
  vi.unstubAllGlobals();
  // Anche dopo un test interrotto: nessun guasto del pool e nessuno spy della console restano al test successivo.
  vi.restoreAllMocks();
});

afterAll(async () => {
  const born = await owner().query<{ id: string }>('SELECT "id" FROM public."user" WHERE "email" = ANY($1::text[])', [
    invitedEmails,
  ]);
  // Inviti, accettazioni delle condizioni, membership e righe di audit_log dei negozi seguono la cancellazione dei negozi.
  await deleteTestShops(owner(), createdShopIds);
  await deleteTestUsers(owner(), [...createdUsers.map((user) => user.id), ...born.rows.map((row) => row.id)]);
  await deleteQueuedEmails([...createdUsers.map((user) => user.email), ...invitedEmails]);
  for (const ip of usedIps) await deleteRateLimitRows(ip);
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const sha1 = (text: string) => createHash('sha1').update(text).digest('hex').toUpperCase();
const newPassword = () => `password-invito-${randomUUID()}`;
const newToken = () => randomBytes(32).toString('base64url');
const within = (date: Date | null | undefined, fromMs: number, toMs: number) =>
  date !== null && date !== undefined && date.getTime() >= fromMs && date.getTime() <= toMs;

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

async function newShop(label: string, options: { status?: 'trial' | 'closed' } = {}): Promise<TestShop> {
  const shop = await createTestShop(owner(), label, options);
  createdShopIds.push(shop.id);
  return shop;
}

interface OwnedShop {
  shop: TestShop;
  /** Il titolare del negozio, che firma gli inviti (invited_by). */
  titolare: TestUser;
  /** L'id della sua membership. */
  membershipId: string;
}

/** Un negozio con un titolare attivo, senza sessione. */
async function shopWithOwner(label: string, options: { status?: 'trial' | 'closed' } = {}): Promise<OwnedShop> {
  const shop = await newShop(label, options);
  const titolare = await newUser(`${label}-titolare`);
  const membershipId = await addShopOwner(owner(), shop.id, titolare.id);
  return { shop, titolare, membershipId };
}

/** Un'email invitata di un utente che nascerà dall'invito (in minuscolo, come la salva invites/create). */
function newInvitedEmail(label: string): string {
  const email = `prova-invito-${label}-${randomUUID().slice(0, 8)}@prove.invalid`;
  invitedEmails.push(email);
  return email;
}

type InviteRole = 'owner' | 'manager' | 'accountant';

interface TestInvitation {
  id: string;
  /** Il token in chiaro del link: nel database c'è solo il suo SHA-256. */
  token: string;
  email: string;
  role: InviteRole;
}

/** Un invito valido 7 giorni, scritto dal proprietario come lo scrive invites/create. */
async function createInvitation(
  shop: TestShop,
  invitedBy: string,
  role: InviteRole,
  email: string,
): Promise<TestInvitation> {
  const token = newToken();
  const result = await owner().query<{ id: string }>(
    `INSERT INTO public.invitations (shop_id, email, role, token_hash, invited_by, expires_at)
     VALUES ($1::uuid, $2, $3, $4, $5, now() + interval '7 days') RETURNING id::text AS id`,
    [shop.id, email, role, sha256(token), invitedBy],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error("L'invito di prova non è stato creato.");
  return { id, token, email, role };
}

/** Cambia le date dell'invito con il proprietario (00 §5): riservato, accettato o scaduto da tanti secondi. */
async function changeInvitation(
  invitation: TestInvitation,
  change: { claimedSecondsAgo?: number; acceptedSecondsAgo?: number; expiredSecondsAgo?: number },
): Promise<void> {
  const sets: string[] = [];
  const values: unknown[] = [invitation.id];
  const add = (column: string, seconds: number | undefined) => {
    if (seconds === undefined) return;
    values.push(seconds);
    sets.push(`${column} = now() - make_interval(secs => $${values.length}::double precision)`);
  };
  add('claimed_at', change.claimedSecondsAgo);
  add('accepted_at', change.acceptedSecondsAgo);
  add('expires_at', change.expiredSecondsAgo);
  if (sets.length === 0) return;
  const result = await owner().query(`UPDATE public.invitations SET ${sets.join(', ')} WHERE id = $1::uuid`, values);
  expect(result.rowCount, 'invito da cambiare').toBe(1);
}

interface InvitationState {
  claimedAt: Date | null;
  acceptedAt: Date | null;
  expiresAt: Date;
  /** expires_at <= now(). */
  expired: boolean;
}

/** Lo stato dell'invito, letto con il proprietario. */
async function invitationOf(invitation: TestInvitation): Promise<InvitationState> {
  const result = await owner().query<InvitationState>(
    `SELECT claimed_at AS "claimedAt", accepted_at AS "acceptedAt", expires_at AS "expiresAt",
            expires_at <= now() AS expired
       FROM public.invitations WHERE id = $1::uuid`,
    [invitation.id],
  );
  expect(result.rows, 'invito di prova').toHaveLength(1);
  return result.rows[0]!;
}

/** Un invito che nessun rifiuto ha toccato: non riservato, non accettato, non scaduto. */
const UNTOUCHED = { claimedAt: null, acceptedAt: null, expired: false } as const;

/** Le righe di invitation_lookup per il token, chiamata da app_user senza contesto di negozio (la pagina dell'invito). */
async function lookupRows(token: string): Promise<unknown[]> {
  const result = await rolePool('app').query('SELECT * FROM public.invitation_lookup($1)', [sha256(token)]);
  return result.rows;
}

interface UserRow {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
}

/** Gli utenti con l'email data. */
async function usersWithEmail(email: string): Promise<UserRow[]> {
  const result = await owner().query<UserRow>(
    'SELECT "id", "name", "email", "emailVerified" FROM public."user" WHERE "email" = $1',
    [email],
  );
  return result.rows;
}

/** L'unico utente con l'email data; il test fallisce se non ce n'è uno solo. */
async function onlyUserWith(email: string): Promise<UserRow> {
  const users = await usersWithEmail(email);
  expect(users, `un solo utente con l’email invitata`).toHaveLength(1);
  return users[0]!;
}

/** Gli account dell'utente. */
async function accountsOf(
  userId: string,
): Promise<{ providerId: string; accountId: string; password: string | null }[]> {
  const result = await owner().query<{ providerId: string; accountId: string; password: string | null }>(
    'SELECT "providerId", "accountId", "password" FROM public."account" WHERE "userId" = $1',
    [userId],
  );
  return result.rows;
}

interface MembershipRow {
  id: string;
  userId: string;
  role: string;
  active: boolean;
  createdAt: Date;
}

/** Le membership del negozio, per id. */
async function membershipsOf(shop: TestShop): Promise<MembershipRow[]> {
  const result = await owner().query<MembershipRow>(
    `SELECT id::text AS id, user_id AS "userId", role, active, created_at AS "createdAt"
       FROM public.memberships WHERE shop_id = $1::uuid ORDER BY id`,
    [shop.id],
  );
  return result.rows;
}

/** Le membership dell'utente nel negozio. */
const membershipsOfUser = async (shop: TestShop, userId: string) =>
  (await membershipsOf(shop)).filter((row) => row.userId === userId);

interface TermsRow {
  userId: string;
  version: string;
  clauses: unknown;
  /** host(ip), o null. */
  ip: string | null;
  acceptedAt: Date;
}

/** Le righe di terms_acceptances del negozio. */
async function termsRowsOf(shop: TestShop): Promise<TermsRow[]> {
  const result = await owner().query<TermsRow>(
    `SELECT user_id AS "userId", version, clauses, host(ip) AS ip, accepted_at AS "acceptedAt"
       FROM public.terms_acceptances WHERE shop_id = $1::uuid ORDER BY accepted_at, id`,
    [shop.id],
  );
  return result.rows;
}

/** L'indirizzo nella forma in cui PostgreSQL scrive un inet, per confrontarlo con quello della riga. */
async function inetText(ip: string): Promise<string> {
  const result = await owner().query<{ ip: string }>('SELECT host($1::inet) AS ip', [ip]);
  return result.rows[0]!.ip;
}

/** Un IP non esente nuovo, con le sue righe di rateLimit cancellate prima dell'uso e alla fine. */
async function freshIp(): Promise<string> {
  const ip = testIp();
  usedIps.push(ip);
  await deleteRateLimitRows(ip);
  return ip;
}

interface UserCreatedRow {
  actorType: string;
  actorUserId: string | null;
  objectType: string | null;
  objectId: string | null;
  before: unknown;
  after: unknown;
  shopId: string | null;
  /** host(ip), o null. */
  ip: string | null;
  userAgent: string | null;
}

/** Le righe user_created del registro di piattaforma per l'utente o per l'invito (after.invitationId). */
async function userCreatedRows(by: { userId: string } | { invitationId: string }): Promise<UserCreatedRow[]> {
  const result = await owner().query<UserCreatedRow>(
    `SELECT actor_type AS "actorType", actor_user_id AS "actorUserId", object_type AS "objectType",
            object_id AS "objectId", before, after, shop_id AS "shopId", host(ip) AS ip, user_agent AS "userAgent"
       FROM public.audit_log
      WHERE action = 'user_created' AND ($1::text IS NULL OR actor_user_id = $1)
        AND ($2::text IS NULL OR after->>'invitationId' = $2)
      ORDER BY created_at, id`,
    ['userId' in by ? by.userId : null, 'invitationId' in by ? by.invitationId : null],
  );
  return result.rows;
}

/** Il campo terms con la versione corrente e tutte le clausole. */
const acceptedTerms = () => ({ version: TERMS.version, clauses: [...ALL_CLAUSES] });

interface AcceptBody {
  token: string;
  name?: string;
  password?: string;
  terms?: unknown;
}

/** POST /api/auth/invites/accept su app, con gli header dati (cookie, IP, user-agent). */
const accept = (body: AcceptBody, options: Omit<AuthCall, 'body'> = {}) =>
  call('/invites/accept', { ...options, body });

/** Il corpo di un utente nuovo: nome e una password lunga mai trapelata. */
const newcomer = (invitation: TestInvitation, extra: Partial<AcceptBody> = {}): AcceptBody => ({
  token: invitation.token,
  name: NEW_NAME,
  password: newPassword(),
  ...extra,
});

/** Il successo atteso: 200 con il rimando al negozio. */
async function expectJoined(response: Response, shop: TestShop): Promise<void> {
  const body = await bodyOf(response);
  expect(response.status, `invites/accept: ${JSON.stringify(body)}`).toBe(200);
  expect(body).toEqual({ status: true, redirect: `/n/${shop.subdomain}` });
}

/** Il servizio delle password trapelate senza corrispondenze (03 ACC-002). */
function stubPwnedServiceClean() {
  const fake = vi.fn(async () => new Response('0000000000000000000000000000000000A:1\r\n', { status: 200 }));
  vi.stubGlobal('fetch', fake);
  return fake;
}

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

const registerOptions = (cookie: string) => call('/passkey/generate-register-options', { cookie, method: 'GET' });

// --- Blocco dei titolari attivi (ACC-011), come in shop-members.test.ts ---

/**
 * I processi in attesa dietro il pid dato: quelli con un lock di riga non concesso (transactionid o tuple) bloccato da
 * lui e, a catena, quelli bloccati da loro.
 */
const WAITERS_SQL = `
  WITH RECURSIVE w(pid) AS (
    SELECT pid FROM pg_locks
    WHERE NOT granted AND locktype IN ('transactionid', 'tuple') AND $1 = ANY(pg_blocking_pids(pid))
    UNION
    SELECT l.pid FROM pg_locks l JOIN w ON w.pid = ANY(pg_blocking_pids(l.pid))
    WHERE NOT l.granted AND l.locktype IN ('transactionid', 'tuple')
  )
  SELECT count(DISTINCT pid)::int AS n FROM w`;

/** Aspetta, con un tempo massimo, che dietro il pid dato siano in attesa esattamente `expected` processi. */
async function waitForWaiters(pid: number, expected: number): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  for (;;) {
    const result = await owner().query<{ n: number }>(WAITERS_SQL, [pid]);
    const seen = result.rows[0]!.n;
    if (seen === expected) return;
    if (Date.now() > deadline) {
      throw new Error(
        `Dopo ${WAIT_TIMEOUT_MS} ms dietro il blocco del proprietario sono in attesa ${seen} transazioni, non ` +
          `${expected}: invites/accept non aspetta il blocco dei titolari attivi (ACC-011).`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
  }
}

/**
 * Esegue `start` mentre il proprietario tiene bloccate (FOR UPDATE, in una transazione aperta) le righe di memberships
 * date; quando dietro la sua transazione sono in attesa esattamente `waiters` processi la annulla, oppure, se è data
 * `change`, la esegue nella stessa transazione e la conferma (COMMIT); poi restituisce il risultato di `start`. Il
 * blocco si toglie anche se l'attesa fallisce, e le richieste partite finiscono prima che l'errore risalga.
 */
async function underOwnerLock<T>(
  membershipIds: readonly string[],
  waiters: number,
  start: () => Promise<T>,
  change?: (client: PoolClient) => Promise<void>,
): Promise<T> {
  const client = await owner().connect();
  let settled: Promise<{ ok: true; value: T } | { ok: false; error: unknown }> | undefined;
  let committed = false;
  try {
    await client.query('BEGIN');
    const locked = await client.query('SELECT id FROM public.memberships WHERE id = ANY($1::uuid[]) FOR UPDATE', [
      membershipIds,
    ]);
    expect(locked.rowCount, 'righe di memberships bloccate dal proprietario').toBe(membershipIds.length);
    const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    settled = start().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await waitForWaiters(pid, waiters);
    if (change !== undefined) {
      await change(client);
      await client.query('COMMIT');
      committed = true;
    }
  } finally {
    try {
      if (!committed) await client.query('ROLLBACK');
      client.release();
    } catch (error) {
      // Una connessione che non annulla la transazione si scarta: chiusa, toglie comunque i suoi blocchi.
      client.release(error instanceof Error ? error : true);
    }
    if (settled !== undefined) await settled;
  }
  const result = await settled;
  if (!result.ok) throw result.error;
  return result.value;
}

// --- Azioni dei membri (revoca degli inviti, piano (6)) ---

interface StrongOwner {
  user: TestUser;
  membershipId: string;
  cookie: string;
}

/** Un titolare attivo con una sessione forte e recente su app (password_totp, accesso adesso). */
async function strongOwner(shop: TestShop, label: string): Promise<StrongOwner> {
  const user = await newUser(label);
  const membershipId = await addShopOwner(owner(), shop.id, user.id);
  const { cookie } = await signIn(user);
  await changeSession(owner(), cookie, { kind: 'password_totp', authenticatedSecondsAgo: 0 });
  return { user, membershipId, cookie };
}

/** Gli header di un'azione server inviata da JavaScript su app. */
function actionHeaders(cookie: string): Headers {
  return new Headers({
    host: APP_HOST,
    cookie,
    'user-agent': CHROME_WINDOWS,
    'x-forwarded-for': ACTION_IP,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'cors',
  });
}

/** Il contesto con members.manage per il titolare, da resolveShopAccess; il test fallisce se manca. */
async function manageCtx(actor: StrongOwner, shop: TestShop): Promise<ShopAccessCtx> {
  const result = await resolveShopAccess(actionHeaders(actor.cookie), shop.subdomain, MANAGE);
  expect(result, 'accesso al negozio').toMatchObject({ ok: true });
  if (!result.ok) throw new Error('Accesso al negozio rifiutato.');
  return result.ctx;
}

/** I valori di `after` della riga di registro (il numero degli inviti revocati è fra questi). */
const afterValues = (after: unknown) => Object.values((after ?? {}) as Record<string, unknown>);

describe('utente nuovo', () => {
  it('ACC-021 ACC-003 ACC-008: un utente nuovo accetta un invito da responsabile con nome e password: 200 con il rimando a /n/<slug>; utente con l’email invitata verificata e il nome, account credential con la password, membership attiva da responsabile, invito accettato, riga member_joined; sessione password con rememberMe = false, fromInvite = true e originHost di app, con il cookie di sessione del browser senza Max-Age né Expires e il cookie dont_remember; la password vale per il login, e lo stesso link poi risponde 410 INVITATION_INVALID', async () => {
    const { shop, titolare } = await shopWithOwner('nuovo');
    const invitation = await createInvitation(shop, titolare.id, 'manager', newInvitedEmail('nuovo'));
    stubPwnedServiceClean();
    const body = newcomer(invitation);
    const started = Date.now() - 1000;
    const response = await accept(body);
    await expectJoined(response, shop);

    const user = await onlyUserWith(invitation.email);
    expect(user).toEqual({ id: user.id, name: NEW_NAME, email: invitation.email, emailVerified: true });
    const accounts = await accountsOf(user.id);
    expect(accounts).toEqual([{ providerId: 'credential', accountId: user.id, password: expect.any(String) }]);
    expect(accounts[0]!.password, 'la password è salvata cifrata').not.toBe(body.password);
    expect(await membershipsOfUser(shop, user.id)).toEqual([
      expect.objectContaining({ role: 'manager', active: true }),
    ]);
    const state = await invitationOf(invitation);
    expect(state.acceptedAt, 'invito accettato').toBeInstanceOf(Date);
    expect(await shopAudit(owner(), shop.id, ['member_joined'])).toEqual([
      expect.objectContaining({
        action: 'member_joined',
        actor_type: 'user',
        actor_user_id: user.id,
        after: expect.objectContaining({ role: 'manager' }),
      }),
    ]);
    expect(
      (await termsRowsOf(shop)).filter((row) => row.userId === user.id),
      'nessuna accettazione delle condizioni per un responsabile',
    ).toEqual([]);
    expect(await shopAudit(owner(), shop.id, ['terms_accepted'])).toEqual([]);

    // La sessione dell'invito.
    const sessionCookie = cookiePair(response, COOKIE.session);
    expect(sessionCookie, `cookie ${COOKIE.session}`).toBeDefined();
    const sessions = await sessionsOf(owner(), user.id);
    expect(sessions, 'una sola sessione, quella dell’invito').toHaveLength(1);
    const session = await sessionOf(owner(), sessionCookie!);
    expect(session).toMatchObject({
      userId: user.id,
      kind: 'password',
      rememberMe: false,
      fromInvite: true,
      originHost: APP_HOST,
    });
    expect(within(session!.authenticatedAt, started, Date.now() + 1000), 'authenticatedAt adesso').toBe(true);
    const lines = setCookieLines(response, COOKIE.session);
    expect(lines, `un solo Set-Cookie ${COOKIE.session}`).toHaveLength(1);
    expect(lines[0], 'cookie di sessione del browser: senza Max-Age').not.toMatch(/;\s*Max-Age=/i);
    expect(lines[0], 'cookie di sessione del browser: senza Expires').not.toMatch(/;\s*Expires=/i);
    expect(cookiePair(response, COOKIE.dontRemember), `cookie ${COOKIE.dontRemember}`).toBeDefined();

    // La password scelta vale per il login.
    await signIn({ id: user.id, email: invitation.email, password: body.password! });

    // Il link è usato.
    expect(await lookupRows(invitation.token), 'invitation_lookup non trova più l’invito').toEqual([]);
    expect(await statusAndCode(await accept(newcomer(invitation)))).toEqual(INVALID);
    expect(await usersWithEmail(invitation.email), 'nessun secondo utente').toHaveLength(1);
  });

  it('ACC-021 OPS-048: un titolare nuovo accetta con la versione corrente e tutte le clausole: membership da titolare, riga di terms_acceptances con la versione, le clausole nell’ordine di TERMS e l’IP del client, scritta nella stessa transazione della membership e dell’accettazione dell’invito (stesso now()), e le righe member_joined e terms_accepted dell’utente nuovo', async () => {
    const { shop, titolare } = await shopWithOwner('titolare');
    const invitation = await createInvitation(shop, titolare.id, 'owner', newInvitedEmail('titolare'));
    stubPwnedServiceClean();
    const ip = await freshIp();
    const response = await accept(newcomer(invitation, { terms: acceptedTerms() }), { ip });
    await expectJoined(response, shop);

    const user = await onlyUserWith(invitation.email);
    const memberships = await membershipsOfUser(shop, user.id);
    expect(memberships).toEqual([expect.objectContaining({ role: 'owner', active: true })]);
    const terms = (await termsRowsOf(shop)).filter((row) => row.userId === user.id);
    expect(terms).toEqual([
      {
        userId: user.id,
        version: TERMS.version,
        clauses: ALL_CLAUSES,
        ip: await inetText(ip),
        acceptedAt: expect.any(Date),
      },
    ]);
    const state = await invitationOf(invitation);
    expect(state.acceptedAt, 'invito accettato').toBeInstanceOf(Date);
    // Nella stessa transazione now() non cambia: accettazione delle condizioni, dell'invito e nuova membership.
    expect(terms[0]!.acceptedAt.getTime(), 'stessa transazione dell’accettazione dell’invito').toBe(
      state.acceptedAt!.getTime(),
    );
    expect(terms[0]!.acceptedAt.getTime(), 'stessa transazione della membership').toBe(
      memberships[0]!.createdAt.getTime(),
    );

    const rows = await shopAudit(owner(), shop.id, ['member_joined', 'terms_accepted']);
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'member_joined',
          actor_type: 'user',
          actor_user_id: user.id,
          after: expect.objectContaining({ role: 'owner' }),
        }),
        expect.objectContaining({ action: 'terms_accepted', actor_type: 'user', actor_user_id: user.id }),
      ]),
    );
  });

  it.each([
    ['senza il campo terms', undefined],
    ['con una versione diversa da quella corrente', { version: `${TERMS.version}-vecchia`, clauses: ALL_CLAUSES }],
    ['senza una delle clausole', { version: TERMS.version, clauses: ALL_CLAUSES.slice(1) }],
  ])(
    'ACC-021 OPS-048: un invito da titolare accettato %s risponde 400 TERMS_REQUIRED senza effetti: nessun utente, invito non riservato, nessuna membership né riga di terms_acceptances, e il servizio delle password trapelate non è chiamato',
    async (_label, terms) => {
      const { shop, titolare } = await shopWithOwner('condizioni');
      const invitation = await createInvitation(shop, titolare.id, 'owner', newInvitedEmail('condizioni'));
      const fake = stubPwnedServiceClean();
      const membershipsBefore = await membershipsOf(shop);
      const termsBefore = await termsRowsOf(shop);

      const response = await accept(newcomer(invitation, terms === undefined ? {} : { terms }));
      expect(await statusAndCode(response)).toEqual(TERMS_REQUIRED);
      expect(await usersWithEmail(invitation.email)).toEqual([]);
      expect(await invitationOf(invitation)).toMatchObject(UNTOUCHED);
      expect(await membershipsOf(shop)).toEqual(membershipsBefore);
      expect(await termsRowsOf(shop)).toEqual(termsBefore);
      expect(await shopAudit(owner(), shop.id, ['member_joined', 'terms_accepted'])).toEqual([]);
      expect(fake, 'nessuna password cifrata').not.toHaveBeenCalled();
    },
  );
});

describe('account e sessione del browser', () => {
  it('ACC-021: con la sessione di un altro utente nel browser invites/accept risponde 409 WRONG_ACCOUNT, per un’email nuova e per quella di un utente esistente, senza toccare gli inviti e senza membership per l’utente della sessione; senza quella sessione l’invito si accetta e la membership va solo all’utente dell’email invitata', async () => {
    const { shop, titolare } = await shopWithOwner('altro');
    const intruder = await newUser('altro-account');
    const { cookie } = await signIn(intruder);
    const invited = await newUser('altro-invitato');
    const forNewcomer = await createInvitation(shop, titolare.id, 'manager', newInvitedEmail('altro'));
    const forExisting = await createInvitation(shop, titolare.id, 'accountant', invited.email);
    stubPwnedServiceClean();

    expect(await statusAndCode(await accept(newcomer(forNewcomer), { cookie })), 'email nuova').toEqual({
      status: 409,
      code: 'WRONG_ACCOUNT',
    });
    expect(await statusAndCode(await accept({ token: forExisting.token }, { cookie })), 'utente esistente').toEqual({
      status: 409,
      code: 'WRONG_ACCOUNT',
    });
    expect(await invitationOf(forNewcomer)).toMatchObject(UNTOUCHED);
    expect(await invitationOf(forExisting)).toMatchObject(UNTOUCHED);
    expect(await usersWithEmail(forNewcomer.email), 'nessun utente creato').toEqual([]);
    expect(await membershipsOfUser(shop, intruder.id), 'nessuna membership per l’utente della sessione').toEqual([]);
    expect(await membershipsOfUser(shop, invited.id)).toEqual([]);

    // Dopo il sign-out della pagina dell'invito: senza sessione l'utente nuovo accetta.
    await expectJoined(await accept(newcomer(forNewcomer)), shop);
    const user = await onlyUserWith(forNewcomer.email);
    expect(
      (await membershipsOf(shop)).filter((row) => row.userId !== titolare.id).map((row) => row.userId),
      'la sola membership nuova è dell’email invitata',
    ).toEqual([user.id]);
    expect(await membershipsOfUser(shop, intruder.id)).toEqual([]);
  });

  it('ACC-021: se esiste già un utente con l’email invitata, invites/accept senza sessione risponde 401 LOGIN_REQUIRED: l’invito non è toccato, nessuna membership né sessione nuova, nome e password dell’utente non cambiano', async () => {
    const { shop, titolare } = await shopWithOwner('esistente');
    const existing = await newUser('esistente');
    const invitation = await createInvitation(shop, titolare.id, 'manager', existing.email);
    const fake = stubPwnedServiceClean();

    const response = await accept({ token: invitation.token, name: 'Nome Diverso', password: newPassword() });
    expect(await statusAndCode(response)).toEqual({ status: 401, code: 'LOGIN_REQUIRED' });
    expect(await invitationOf(invitation)).toMatchObject(UNTOUCHED);
    expect(await membershipsOfUser(shop, existing.id)).toEqual([]);
    expect(await sessionsOf(owner(), existing.id), 'nessuna sessione nuova').toEqual([]);
    expect(fake, 'nessuna password cifrata').not.toHaveBeenCalled();
    expect(await onlyUserWith(existing.email)).toMatchObject({ id: existing.id, name: 'Utente esistente' });
    await signIn(existing);
  });

  it('ACC-021: un utente esistente con una sessione della stessa email accetta l’invito: 200 con il rimando a /n/<slug>, membership attiva con il ruolo dell’invito, invito accettato e riga member_joined, senza una sessione nuova', async () => {
    const { shop, titolare } = await shopWithOwner('con-sessione');
    const existing = await newUser('con-sessione');
    const { cookie } = await signIn(existing);
    const sessionsBefore = (await sessionsOf(owner(), existing.id)).map((row) => row.id);
    const invitation = await createInvitation(shop, titolare.id, 'accountant', existing.email);

    await expectJoined(await accept({ token: invitation.token }, { cookie }), shop);
    expect(await membershipsOfUser(shop, existing.id)).toEqual([
      expect.objectContaining({ role: 'accountant', active: true }),
    ]);
    expect((await invitationOf(invitation)).acceptedAt, 'invito accettato').toBeInstanceOf(Date);
    expect(
      (await sessionsOf(owner(), existing.id)).map((row) => row.id),
      'l’utente esistente tiene la sua sessione',
    ).toEqual(sessionsBefore);
    expect(await shopAudit(owner(), shop.id, ['member_joined'])).toEqual([
      expect.objectContaining({
        actor_type: 'user',
        actor_user_id: existing.id,
        after: expect.objectContaining({ role: 'accountant' }),
      }),
    ]);
    expect(await usersWithEmail(existing.email), 'nessun utente nuovo').toHaveLength(1);
  });

  it('ACC-021 ACC-011: un utente con una membership disattivata nel negozio accetta un invito da responsabile: invites/accept aspetta il blocco dei titolari attivi e poi riattiva la stessa membership con il ruolo dell’invito (una sola riga), con la riga member_joined', async () => {
    const { shop, titolare, membershipId } = await shopWithOwner('riattiva');
    const member = await newUser('riattiva');
    const oldMembershipId = await addShopMember(owner(), shop.id, member.id, 'accountant', { active: false });
    const { cookie } = await signIn(member);
    const invitation = await createInvitation(shop, titolare.id, 'manager', member.email);

    const response = await underOwnerLock([membershipId], 1, () => accept({ token: invitation.token }, { cookie }));
    await expectJoined(response, shop);
    expect(await membershipsOfUser(shop, member.id), 'la stessa membership, riattivata').toEqual([
      expect.objectContaining({ id: oldMembershipId, role: 'manager', active: true }),
    ]);
    expect((await invitationOf(invitation)).acceptedAt).toBeInstanceOf(Date);
    expect(await shopAudit(owner(), shop.id, ['member_joined'])).toEqual([
      expect.objectContaining({
        actor_type: 'user',
        actor_user_id: member.id,
        after: expect.objectContaining({ role: 'manager' }),
      }),
    ]);
  });
});

describe('validità e riserva del link', () => {
  it('ACC-020: un token sconosciuto, un invito scaduto e un invito di un negozio chiuso rispondono 410 INVITATION_INVALID senza creare l’utente né riservare l’invito', async () => {
    const { shop, titolare } = await shopWithOwner('scaduto');
    const expired = await createInvitation(shop, titolare.id, 'manager', newInvitedEmail('scaduto'));
    await changeInvitation(expired, { expiredSecondsAgo: 1 });
    const closed = await shopWithOwner('chiuso', { status: 'closed' });
    const inClosedShop = await createInvitation(closed.shop, closed.titolare.id, 'manager', newInvitedEmail('chiuso'));
    stubPwnedServiceClean();

    const unknown = newToken();
    expect(await statusAndCode(await accept({ token: unknown, name: NEW_NAME, password: newPassword() }))).toEqual(
      INVALID,
    );
    for (const [label, invitation] of [
      ['scaduto', expired],
      ['negozio chiuso', inClosedShop],
    ] as const) {
      expect(await lookupRows(invitation.token), `${label}: invitation_lookup`).toEqual([]);
      expect(await statusAndCode(await accept(newcomer(invitation))), label).toEqual(INVALID);
      expect(await invitationOf(invitation), label).toMatchObject({ claimedAt: null, acceptedAt: null });
      expect(await usersWithEmail(invitation.email), label).toEqual([]);
    }
  });

  it('ACC-020: un invito riservato da meno di 10 minuti risponde 409 INVITATION_IN_PROGRESS senza creare l’utente; riservato da più di 10 minuti si accetta', async () => {
    const { shop, titolare } = await shopWithOwner('riservato');
    const invitation = await createInvitation(shop, titolare.id, 'accountant', newInvitedEmail('riservato'));
    stubPwnedServiceClean();

    await changeInvitation(invitation, { claimedSecondsAgo: 60 });
    expect(await statusAndCode(await accept(newcomer(invitation)))).toEqual({
      status: 409,
      code: 'INVITATION_IN_PROGRESS',
    });
    expect(await usersWithEmail(invitation.email)).toEqual([]);
    expect((await invitationOf(invitation)).acceptedAt).toBeNull();

    await changeInvitation(invitation, { claimedSecondsAgo: 11 * 60 });
    await expectJoined(await accept(newcomer(invitation)), shop);
    const user = await onlyUserWith(invitation.email);
    expect(await membershipsOfUser(shop, user.id)).toEqual([
      expect.objectContaining({ role: 'accountant', active: true }),
    ]);
  });

  it('ACC-020: due accettazioni simultanee dello stesso invito da parte di un utente nuovo, con nomi diversi: una sola riesce (200), l’altra riceve 409 INVITATION_IN_PROGRESS, 410 INVITATION_INVALID o 401 LOGIN_REQUIRED; un solo utente, con il nome di chi ha vinto, una sola membership e una sola sessione', async () => {
    const { shop, titolare } = await shopWithOwner('simultanee');
    const invitation = await createInvitation(shop, titolare.id, 'manager', newInvitedEmail('simultanee'));
    stubPwnedServiceClean();
    const names = ['Primo Tentativo', 'Secondo Tentativo'] as const;

    const responses = await Promise.all(names.map((name) => accept(newcomer(invitation, { name }))));
    const statuses = responses.map((response) => response.status);
    expect(
      statuses.filter((status) => status === 200),
      `una sola risposta 200: ${statuses.join(', ')}`,
    ).toHaveLength(1);
    const winner = statuses.indexOf(200);
    const loser = await statusAndCode(responses[1 - winner]!);
    expect([
      { status: 409, code: 'INVITATION_IN_PROGRESS' },
      { status: 410, code: 'INVITATION_INVALID' },
      { status: 401, code: 'LOGIN_REQUIRED' },
    ]).toContainEqual(loser);

    const user = await onlyUserWith(invitation.email);
    expect(user.name, 'il nome di chi ha vinto').toBe(names[winner]);
    expect(await membershipsOfUser(shop, user.id)).toEqual([
      expect.objectContaining({ role: 'manager', active: true }),
    ]);
    expect(await sessionsOf(owner(), user.id)).toHaveLength(1);
    expect((await invitationOf(invitation)).acceptedAt).toBeInstanceOf(Date);
    expect(await shopAudit(owner(), shop.id, ['member_joined'])).toHaveLength(1);
  });
});

describe('nome dell’utente nuovo', () => {
  it('ACC-021: un nome mancante, vuoto, di soli spazi o di 101 caratteri risponde 400 INVALID_NAME prima della riserva: nessun utente e invito non toccato; un nome di 100 caratteri con spazi ai lati si accetta e si salva senza gli spazi', async () => {
    const { shop, titolare } = await shopWithOwner('nome');
    const invitation = await createInvitation(shop, titolare.id, 'manager', newInvitedEmail('nome'));
    const fake = stubPwnedServiceClean();
    for (const [label, name] of [
      ['mancante', undefined],
      ['vuoto', ''],
      ['di soli spazi', '   '],
      ['di 101 caratteri', 'n'.repeat(101)],
    ] as const) {
      const response = await accept(newcomer(invitation, { name }));
      expect(await statusAndCode(response), label).toEqual({ status: 400, code: 'INVALID_NAME' });
      expect(await usersWithEmail(invitation.email), `${label}: nessun utente`).toEqual([]);
      expect(await invitationOf(invitation), `${label}: invito non toccato`).toMatchObject(UNTOUCHED);
    }
    expect(fake, 'il servizio delle password trapelate non è chiamato').not.toHaveBeenCalled();

    const longest = 'n'.repeat(100);
    await expectJoined(await accept(newcomer(invitation, { name: `  ${longest}  ` })), shop);
    expect((await onlyUserWith(invitation.email)).name).toBe(longest);
  });
});

describe('password dell’utente nuovo', () => {
  it('ACC-002: una password di 9 caratteri risponde 400 PASSWORD_TOO_SHORT prima della riserva: nessun utente, invito non toccato, il servizio delle password trapelate non è chiamato', async () => {
    const { shop, titolare } = await shopWithOwner('corta');
    const invitation = await createInvitation(shop, titolare.id, 'manager', newInvitedEmail('corta'));
    const fake = stubPwnedServiceClean();

    const response = await accept(newcomer(invitation, { password: 'corta-123' }));
    expect(await statusAndCode(response)).toEqual({ status: 400, code: 'PASSWORD_TOO_SHORT' });
    expect(await usersWithEmail(invitation.email)).toEqual([]);
    expect(await invitationOf(invitation)).toMatchObject(UNTOUCHED);
    expect(fake).not.toHaveBeenCalled();
  });

  it('ACC-002: la password trapelata password1234 è rifiutata con 400 PASSWORD_COMPROMISED, senza utente né membership e con l’invito di nuovo libero; un nuovo tentativo con un’altra password riesce', async () => {
    const { shop, titolare } = await shopWithOwner('trapelata');
    const invitation = await createInvitation(shop, titolare.id, 'manager', newInvitedEmail('trapelata'));
    const fake = stubServiceLeaking('password1234');
    const membershipsBefore = await membershipsOf(shop);

    const response = await accept(newcomer(invitation, { password: 'password1234' }));
    expect(await statusAndCode(response)).toEqual({ status: 400, code: 'PASSWORD_COMPROMISED' });
    expect(fake).toHaveBeenCalled();
    expect(await usersWithEmail(invitation.email)).toEqual([]);
    expect(await invitationOf(invitation), 'invito di nuovo libero').toMatchObject(UNTOUCHED);
    expect(await membershipsOf(shop)).toEqual(membershipsBefore);

    await expectJoined(await accept(newcomer(invitation)), shop);
    await onlyUserWith(invitation.email);
  });

  it('ACC-002: con il servizio delle password trapelate non raggiungibile l’accettazione di un utente nuovo, senza sessione, con una password lunga riesce e il registro di piattaforma ha pwned_check_skipped con actor_user_id dell’utente appena creato', async () => {
    const { shop, titolare } = await shopWithOwner('servizio-giu');
    const invitation = await createInvitation(shop, titolare.id, 'manager', newInvitedEmail('servizio-giu'));
    const fake = stubServiceDown();

    await expectJoined(await accept(newcomer(invitation)), shop);
    expect(fake).toHaveBeenCalled();
    const user = await onlyUserWith(invitation.email);
    expect(await platformAudit(owner(), user.id, ['pwned_check_skipped'])).toMatchObject([
      { action: 'pwned_check_skipped', actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
  });

  it('ACC-021: se linkAccount fallisce dopo createUser la risposta è 500, l’utente appena creato è cancellato, nessuna membership e l’invito torna libero; un nuovo tentativo riesce con l’account credential', async () => {
    const { shop, titolare } = await shopWithOwner('link-fallito');
    const invitation = await createInvitation(shop, titolare.id, 'manager', newInvitedEmail('link-fallito'));
    stubPwnedServiceClean();
    const membershipsBefore = await membershipsOf(shop);

    // Il guasto colpisce l'inserimento dell'account (providerId 'credential' fra i parametri), dopo createUser.
    const { response } = await withConsole(() =>
      withQueryFailure(
        (params) => params.includes('credential'),
        () => accept(newcomer(invitation)),
      ),
    );
    expect(response.status).toBe(500);
    expect(await usersWithEmail(invitation.email), 'l’utente appena creato è cancellato').toEqual([]);
    expect(await invitationOf(invitation), 'invito di nuovo libero').toMatchObject(UNTOUCHED);
    expect(await membershipsOf(shop)).toEqual(membershipsBefore);

    await expectJoined(await accept(newcomer(invitation)), shop);
    const user = await onlyUserWith(invitation.email);
    expect(await accountsOf(user.id)).toEqual([
      { providerId: 'credential', accountId: user.id, password: expect.any(String) },
    ]);
  });
});

describe('registro di piattaforma e sessione dell’utente nuovo (OPS-020)', () => {
  it('OPS-020 ACC-021: l’utente nuovo nato dall’invito ha nel registro di piattaforma una sola riga user_created, con autore e oggetto l’utente, shop_id NULL, after { via: invite, invitationId } e l’IP e lo user-agent della richiesta; l’utente esistente che accetta con la sua sessione non ne ha', async () => {
    const { shop, titolare } = await shopWithOwner('user-created');
    const invitation = await createInvitation(shop, titolare.id, 'manager', newInvitedEmail('user-created'));
    stubPwnedServiceClean();
    const ip = await freshIp();
    await expectJoined(await accept(newcomer(invitation), { ip, userAgent: CHROME_WINDOWS }), shop);
    const user = await onlyUserWith(invitation.email);
    expect(await userCreatedRows({ userId: user.id })).toEqual([
      {
        actorType: 'user',
        actorUserId: user.id,
        objectType: 'user',
        objectId: user.id,
        before: null,
        after: { via: 'invite', invitationId: invitation.id },
        shopId: null,
        ip: await inetText(ip),
        userAgent: CHROME_WINDOWS,
      },
    ]);

    const existing = await newUser('user-created-esistente');
    const { cookie } = await signIn(existing);
    const second = await createInvitation(shop, titolare.id, 'accountant', existing.email);
    await expectJoined(await accept({ token: second.token }, { cookie }), shop);
    expect(await userCreatedRows({ userId: existing.id }), 'utente esistente').toEqual([]);
    expect(await userCreatedRows({ invitationId: second.id }), 'invito dell’utente esistente').toEqual([]);
  });

  it('ACC-021 OPS-020: se la sessione dell’utente nuovo non nasce dopo l’accettazione (guasto sull’inserimento in session), invites/accept risponde 200 con il rimando ad /accedi?next=%2Fn%2F<slug> e senza cookie di sessione; invito accettato, membership attiva, riga user_created, causa nel log senza l’indirizzo, e il login con la password scelta riesce', async () => {
    const { shop, titolare } = await shopWithOwner('sess-mancata');
    const invitation = await createInvitation(shop, titolare.id, 'manager', newInvitedEmail('sessione-mancata'));
    stubPwnedServiceClean();
    const body = newcomer(invitation);

    // Il guasto colpisce l'inserimento della sessione: kind 'password' e originHost di app fra i parametri.
    const { response, logged } = await withConsole(() =>
      withQueryFailure(
        (params) => params.includes('password') && params.includes(APP_HOST),
        () => accept(body),
      ),
    );
    expect(setCookieLines(response, COOKIE.session), 'nessun cookie di sessione').toEqual([]);
    expect({ status: response.status, body: await bodyOf(response) }).toEqual({
      status: 200,
      body: { status: true, redirect: `/accedi?next=${encodeURIComponent(`/n/${shop.subdomain}`)}` },
    });

    const user = await onlyUserWith(invitation.email);
    expect(await sessionsOf(owner(), user.id), 'nessuna sessione').toEqual([]);
    expect((await invitationOf(invitation)).acceptedAt, 'invito accettato').toBeInstanceOf(Date);
    expect(await membershipsOfUser(shop, user.id)).toEqual([
      expect.objectContaining({ role: 'manager', active: true }),
    ]);
    expect(await userCreatedRows({ userId: user.id }), 'riga user_created').toHaveLength(1);
    expect(logged.errors.length, 'la causa nel log').toBeGreaterThan(0);
    expect(
      logged.all.filter((line) => line.toLowerCase().includes(invitation.email)),
      'nessun indirizzo nel log',
    ).toEqual([]);

    // Il rimando porta al login: la password scelta vale.
    await signIn({ id: user.id, email: invitation.email, password: body.password! });
  });
});

describe('primo accesso dall’invito', () => {
  it('ACC-005: il primo accesso da un invito, da un browser senza __Host-known, accoda per l’utente nuovo una sola email new-device-login con «Chrome su Windows» e il link a /sicurezza, emette __Host-known e scrive la coppia in known_logins con la riga new_device_login', async () => {
    const { shop, titolare } = await shopWithOwner('browser');
    const invitation = await createInvitation(shop, titolare.id, 'manager', newInvitedEmail('browser'));
    stubPwnedServiceClean();

    const response = await accept(newcomer(invitation), { userAgent: CHROME_WINDOWS });
    await expectJoined(response, shop);
    const user = await onlyUserWith(invitation.email);

    const lines = setCookieLines(response, COOKIE.known);
    expect(lines, `un solo Set-Cookie ${COOKIE.known}`).toHaveLength(1);
    const id = lines[0]!.split(';')[0]!.slice(COOKIE.known.length + 1);
    expect(id, 'identificativo di 32 byte in base64url senza padding').toMatch(ID_FORM);
    expect(await knownLoginsOf(user.id)).toEqual([deviceHashOf(id)]);
    const emails = await queuedEmails(invitation.email, 'new-device-login');
    expect(emails).toHaveLength(1);
    expect(emails[0]!.data).toEqual({ at: expect.any(String), device: DEVICE, securityUrl: SECURITY_URL });
    expect(await platformAudit(owner(), user.id, ['new_device_login'])).toMatchObject([
      { action: 'new_device_login', actor_type: 'user', actor_user_id: user.id, shop_id: null },
    ]);
  });

  it('ACC-008: con la sessione nata da invites/accept il titolare nuovo, senza fattori, ottiene le opzioni di registrazione della passkey senza link di conferma; una sessione di login con password dello stesso utente, e la sessione dell’invito dopo più di 5 minuti, ricevono 403 FACTOR_ENROLL_CONFIRMATION_REQUIRED', async () => {
    const { shop, titolare } = await shopWithOwner('passkey');
    const invitation = await createInvitation(shop, titolare.id, 'owner', newInvitedEmail('passkey'));
    stubPwnedServiceClean();
    const body = newcomer(invitation, { terms: acceptedTerms() });

    const response = await accept(body);
    await expectJoined(response, shop);
    const sessionCookie = cookiePair(response, COOKIE.session);
    const dontRemember = cookiePair(response, COOKIE.dontRemember);
    expect(sessionCookie, `cookie ${COOKIE.session}`).toBeDefined();
    expect(dontRemember, `cookie ${COOKIE.dontRemember}`).toBeDefined();
    // I due cookie che il browser rimanda.
    const browserCookie = `${sessionCookie!}; ${dontRemember!}`;

    const allowed = await registerOptions(browserCookie);
    const options = await bodyOf(allowed);
    expect(allowed.status, `opzioni di registrazione: ${JSON.stringify(options)}`).toBe(200);
    expect(options).toHaveProperty('challenge');

    const user = await onlyUserWith(invitation.email);
    const login = await signIn({ id: user.id, email: invitation.email, password: body.password! });
    expect((await sessionOf(owner(), login.cookie))?.fromInvite ?? null, 'il login non viene dall’invito').toBeNull();
    expect(await statusAndCode(await registerOptions(login.cookie)), 'sessione di login').toEqual({
      status: 403,
      code: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
    });

    await changeSession(owner(), sessionCookie!, { authenticatedSecondsAgo: STALE_SECONDS });
    expect(await statusAndCode(await registerOptions(browserCookie)), 'sessione dell’invito dopo 5 minuti').toEqual({
      status: 403,
      code: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
    });
  });
});

describe('revoca degli inviti di un titolare (piano (6))', () => {
  it('ACC-011 ACC-020: un titolare declassato da un altro titolare con updateMemberRole: i suoi inviti pendenti nel negozio scadono (invitation_lookup non li trova, invites/accept risponde 410 INVITATION_INVALID) con una sola riga invitations_revoked che ne conta 2; restano validi l’invito di un altro titolare e quello dello stesso titolare in un altro negozio, e l’invito già accettato non cambia', async () => {
    const shop = await newShop('revoca-ruolo');
    const elsewhereShop = await newShop('revoca-altro');
    const actor = await strongOwner(shop, 'revoca-attore');
    const demoted = await newUser('revoca-declassato');
    const demotedMembershipId = await addShopOwner(owner(), shop.id, demoted.id);
    await addShopOwner(owner(), elsewhereShop.id, demoted.id);

    const pendingOwner = await createInvitation(shop, demoted.id, 'owner', newInvitedEmail('revoca-titolare'));
    const pendingAccountant = await createInvitation(shop, demoted.id, 'accountant', newInvitedEmail('revoca-cont'));
    const accepted = await createInvitation(shop, demoted.id, 'manager', newInvitedEmail('revoca-accettato'));
    await changeInvitation(accepted, { claimedSecondsAgo: 3600, acceptedSecondsAgo: 3600 });
    const fromActor = await createInvitation(shop, actor.user.id, 'manager', newInvitedEmail('revoca-attore'));
    const elsewhere = await createInvitation(elsewhereShop, demoted.id, 'manager', newInvitedEmail('revoca-altrove'));
    const acceptedBefore = await invitationOf(accepted);

    const ctx = await manageCtx(actor, shop);
    expect(
      await updateMemberRole(
        ctx,
        { membershipId: demotedMembershipId, role: 'manager' },
        memberActionMeta(actionHeaders(actor.cookie)),
      ),
    ).toEqual({ ok: true, self: false });

    for (const invitation of [pendingOwner, pendingAccountant]) {
      expect(await lookupRows(invitation.token), `${invitation.role}: invitation_lookup`).toEqual([]);
      expect(await invitationOf(invitation), `${invitation.role}: scaduto`).toMatchObject({
        claimedAt: null,
        acceptedAt: null,
        expired: true,
      });
    }
    expect(await lookupRows(fromActor.token), 'l’invito di un altro titolare resta valido').toHaveLength(1);
    expect(await lookupRows(elsewhere.token), 'l’invito in un altro negozio resta valido').toHaveLength(1);
    expect(await invitationOf(accepted), 'l’invito accettato non cambia').toEqual(acceptedBefore);

    const revoked = await shopAudit(owner(), shop.id, ['invitations_revoked']);
    expect(revoked).toHaveLength(1);
    expect(revoked[0]).toMatchObject({
      action: 'invitations_revoked',
      actor_type: 'user',
      actor_user_id: actor.user.id,
    });
    expect(afterValues(revoked[0]!.after), 'il numero degli inviti revocati').toContain(2);
    expect(await shopAudit(owner(), elsewhereShop.id, ['invitations_revoked'])).toEqual([]);

    stubPwnedServiceClean();
    expect(await statusAndCode(await accept(newcomer(pendingAccountant)))).toEqual(INVALID);
    expect(await usersWithEmail(pendingAccountant.email)).toEqual([]);
  });

  it('ACC-011 ACC-020: un titolare disattivato da un altro titolare con deactivateMembership: il suo invito pendente nel negozio scade con una riga invitations_revoked che ne conta 1, e invites/accept risponde 410; l’invito di chi agisce resta valido', async () => {
    const shop = await newShop('revoca-dis');
    const actor = await strongOwner(shop, 'disatt-attore');
    const deactivated = await newUser('disatt-titolare');
    const deactivatedMembershipId = await addShopOwner(owner(), shop.id, deactivated.id);
    const pending = await createInvitation(shop, deactivated.id, 'manager', newInvitedEmail('disatt'));
    const fromActor = await createInvitation(shop, actor.user.id, 'accountant', newInvitedEmail('disatt-attore'));

    const ctx = await manageCtx(actor, shop);
    expect(
      await deactivateMembership(
        ctx,
        { membershipId: deactivatedMembershipId },
        memberActionMeta(actionHeaders(actor.cookie)),
      ),
    ).toEqual({ ok: true, self: false });

    expect(await lookupRows(pending.token)).toEqual([]);
    expect(await invitationOf(pending)).toMatchObject({ claimedAt: null, acceptedAt: null, expired: true });
    expect(await lookupRows(fromActor.token)).toHaveLength(1);
    const revoked = await shopAudit(owner(), shop.id, ['invitations_revoked']);
    expect(revoked).toHaveLength(1);
    expect(revoked[0]).toMatchObject({ actor_type: 'user', actor_user_id: actor.user.id });
    expect(afterValues(revoked[0]!.after), 'il numero degli inviti revocati').toContain(1);

    stubPwnedServiceClean();
    expect(await statusAndCode(await accept(newcomer(pending)))).toEqual(INVALID);
    expect(await usersWithEmail(pending.email)).toEqual([]);
  });

  it('ACC-020 ACC-011: un invito che scade mentre invites/accept aspetta il blocco dei titolari attivi viene riletto sotto blocco: 410 INVITATION_INVALID, nessuna membership né riga member_joined, e l’invito non accettato torna libero', async () => {
    const { shop, titolare, membershipId } = await shopWithOwner('riletto');
    const member = await newUser('riletto');
    const { cookie } = await signIn(member);
    const invitation = await createInvitation(shop, titolare.id, 'manager', member.email);

    const response = await underOwnerLock(
      [membershipId],
      1,
      () => accept({ token: invitation.token }, { cookie }),
      async (client) => {
        // La revoca, nella transazione che tiene il blocco dei titolari (come quella di changeMembership).
        const result = await client.query(
          `UPDATE public.invitations SET expires_at = now() - interval '1 minute' WHERE id = $1::uuid`,
          [invitation.id],
        );
        expect(result.rowCount, 'invito revocato dal proprietario').toBe(1);
      },
    );
    expect(await statusAndCode(response)).toEqual(INVALID);
    expect(await membershipsOfUser(shop, member.id)).toEqual([]);
    expect(await shopAudit(owner(), shop.id, ['member_joined'])).toEqual([]);
    expect(await invitationOf(invitation)).toMatchObject({ claimedAt: null, acceptedAt: null, expired: true });
  });

  it('ACC-021 ACC-011: un utente nuovo il cui invito scade mentre invites/accept aspetta il blocco dei titolari attivi riceve 410 INVITATION_INVALID: l’utente appena creato è cancellato, l’invito non accettato torna libero, nessuna membership né riga member_joined o user_created', async () => {
    const { shop, titolare, membershipId } = await shopWithOwner('nuovo-rilet');
    const invitation = await createInvitation(shop, titolare.id, 'manager', newInvitedEmail('nuovo-riletto'));
    stubPwnedServiceClean();
    const membershipsBefore = await membershipsOf(shop);

    const response = await underOwnerLock(
      [membershipId],
      1,
      () => accept(newcomer(invitation)),
      async (client) => {
        const result = await client.query(
          `UPDATE public.invitations SET expires_at = now() - interval '1 minute' WHERE id = $1::uuid`,
          [invitation.id],
        );
        expect(result.rowCount, 'invito revocato dal proprietario').toBe(1);
      },
    );
    expect(await statusAndCode(response)).toEqual(INVALID);
    expect(await usersWithEmail(invitation.email), 'l’utente appena creato è cancellato').toEqual([]);
    expect(await membershipsOf(shop)).toEqual(membershipsBefore);
    expect(await shopAudit(owner(), shop.id, ['member_joined'])).toEqual([]);
    expect(await userCreatedRows({ invitationId: invitation.id }), 'nessuna riga user_created').toEqual([]);
    expect(await invitationOf(invitation)).toMatchObject({ claimedAt: null, acceptedAt: null, expired: true });
  });

  it('ACC-020 ACC-011: un invito fatto scadere da una transazione che prende il blocco dei titolari prima di invites/accept ma con expires_at a un istante successivo all’inizio della transazione dell’accettazione viene riletto con l’ora dell’istruzione: 410 INVITATION_INVALID, nessuna membership né riga member_joined', async () => {
    const { shop, titolare, membershipId } = await shopWithOwner('riletto-dopo');
    const member = await newUser('riletto-dopo');
    const { cookie } = await signIn(member);
    const invitation = await createInvitation(shop, titolare.id, 'manager', member.email);

    const response = await underOwnerLock(
      [membershipId],
      1,
      () => accept({ token: invitation.token }, { cookie }),
      async (client) => {
        // Come una revoca cominciata dopo la transazione dell'accettazione, che già aspetta il blocco: la scadenza è
        // l'ora di adesso, successiva al now() di quella transazione.
        const result = await client.query(
          'UPDATE public.invitations SET expires_at = clock_timestamp() WHERE id = $1::uuid',
          [invitation.id],
        );
        expect(result.rowCount, 'invito revocato dal proprietario').toBe(1);
      },
    );
    expect(await statusAndCode(response)).toEqual(INVALID);
    expect(await membershipsOfUser(shop, member.id)).toEqual([]);
    expect(await shopAudit(owner(), shop.id, ['member_joined'])).toEqual([]);
    expect(await invitationOf(invitation)).toMatchObject({ claimedAt: null, acceptedAt: null, expired: true });
  });
});

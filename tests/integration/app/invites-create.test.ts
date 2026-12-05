import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { closeDb } from '@/server/db/client';
import { getAppBoss, stopAppBoss } from '@/server/jobs/app-boss';
import { ADMIN_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  bodyOf,
  call,
  changeSession,
  deleteQueuedEmails,
  makePlatformAdmin,
  type QueuedEmail,
  queuedEmails,
  signIn,
  statusAndCode,
} from '../../fixtures/auth-flows';
import { withConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  type ShopAuditRow,
  shopAudit,
  type TestMembershipRole,
  type TestShop,
} from '../../fixtures/shops';

// POST /api/auth/invites/create { slug, email, role } del plugin invites (03 §Plugin `invites`, ACC-010, ACC-011,
// ACC-020, ACC-022, ACC-003; 00 §4.3; 08 OPS-020), ACC-T06, piano (7)(b) e punti (4)(a), (8)(b):
// - chi può invitare: come prima istruzione resolveShopAccess(ctx.headers, slug, { action: 'members.manage' }) con il
//   rifiuto tradotto da denialApiError: senza sessione 401 UNAUTHORIZED; negozio che non esiste, o di cui non si è
//   membri attivi, 404 NOT_FOUND; negozio closed 410 SHOP_CLOSED (mai allowClosed); titolare con una sessione password
//   403 STRONG_AUTH_REQUIRED (ACC-003); responsabile e contabile 403 ACCESS_DENIED con la riga access_denied di
//   members.manage nel negozio, scritta da resolveShopAccess come in shop-access.test.ts; su admin.localhost:3000
//   l'endpoint non risponde: 404 con la sessione del pannello (elenco degli host di sessionPolicy), 401
//   FOREIGN_HOST_SESSION con quella di app (l'originHost si controlla prima dell'elenco, foreign-host-cookie.test.ts);
// - corpo: ruolo fuori da owner, manager e accountant 400 INVALID_ROLE; email non valida 400 INVALID_EMAIL; l'email si
//   salva senza spazi ai lati e in minuscolo;
// - ACC-011: con il ruolo owner serve un accesso forte recente (passkey, oppure password_totp per chi non è
//   amministratore della piattaforma, da meno di 5 minuti), altrimenti 403 RECENT_STRONG_AUTH_REQUIRED senza righe né
//   email; la stessa sessione non recente invita manager e accountant; la scrittura dell'invito blocca per primi i
//   titolari attivi e rilegge chi invita (revisione di ACC-T06, punto medio 1): un titolare declassato o disattivato
//   mentre la sua richiesta aspetta quel blocco riceve 403 ACCESS_DENIED, con la riga access_denied di members.manage
//   (ruolo letto sotto blocco, null per una membership non più attiva), senza inviti né email (come le azioni dei
//   membri in shop-members.test.ts);
// - ACC-022: l'email di un membro attivo del negozio 409 ALREADY_MEMBER; quella di un membro disattivato o di un altro
//   negozio si invita;
// - riuscita: 200 { status: true }, mai il token; una riga di invitations (ruolo, email, invited_by, token_hash di 64
//   cifre esadecimali, expires_at a 7 giorni dall'ora del database, claimed_at e accepted_at nulli); la riga
//   member_invited del negozio (object_type invitation, object_id l'id dell'invito, con ruolo ed email); un lavoro
//   email.send del modello invitation all'indirizzo invitato, con { shopName, roleLabel } nei dati e il link
//   http://app.localhost:3000/invito/<token> solo nei segreti cifrati, con SHA-256(token) = token_hash; il token non
//   compare in chiaro né in invitations, né nel lavoro, né nel registro (00 §4.3);
// - un nuovo invito alla stessa email nello stesso negozio fa scadere il precedente (piano (8)(b)): expires_at <= now()
//   e invitation_lookup del vecchio hash senza righe; l'invito della stessa email in un altro negozio resta valido;
// - se l'email d'invito non si accoda (piano (4)(a) e (8)(d)), dopo il commit: 500 INVITE_EMAIL_NOT_QUEUED senza
//   l'errore originale nella risposta, come factor-enroll/request; la riga dell'invito resta, senza email, la causa
//   va nel log senza l'indirizzo (00 §4.2), e il prossimo invito alla stessa email la fa scadere e manda il link.
//   Il guasto si simula come in factor-enroll.test.ts: send dell'istanza pg-boss dell'app rifiutato, o getAppBoss
//   rifiutato (vi.fn con l'implementazione vera, rimessa dopo ogni test).
// Le richieste passano da auth.handler come dietro il proxy (tests/fixtures/auth-flows.ts). Le sessioni nascono dal
// login con password e il proprietario le rende passkey o password_totp e ne retrodata authenticatedAt (00 §5). I negozi
// hanno sottodominio casuale e si cancellano per id alla fine, con inviti, membership e righe di registro in cascata;
// poi le email accodate (degli utenti e degli indirizzi invitati) e gli utenti. In fase test il plugin e la tabella non
// esistono ancora: le richieste rispondono 404 (endpoint sconosciuto) e le letture di invitations falliscono (42P01).

vi.mock('@/server/jobs/app-boss', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/jobs/app-boss')>();
  return { ...actual, getAppBoss: vi.fn(actual.getAppBoss) };
});

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const createdShopIds: string[] = [];
const invitedEmails: string[] = [];

const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
/** Un accesso di 6 minuti fa: oltre i 5 minuti dell'accesso recente (platform.factors.recentAuthMinutes). */
const STALE_SECONDS = 6 * 60;
/** La validità dell'invito (ACC-020: 7 giorni), scritta qui come oracolo indipendente da platform.invitationDays. */
const INVITATION_SECONDS = 7 * 86_400;
/** La tolleranza sull'ora di scadenza, rispetto all'ora del database letta subito dopo la richiesta. */
const EXPIRY_TOLERANCE_SECONDS = 60;
/** Il link dell'email: il token è di 32 byte in base64url (43 caratteri). */
const LINK = /^http:\/\/app\.localhost:3000\/invito\/([A-Za-z0-9_-]{43})$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
/** Il tempo massimo per vedere le richieste in attesa dietro il blocco del proprietario, e l'intervallo dei controlli. */
const WAIT_TIMEOUT_MS = 15_000;
const WAIT_POLL_MS = 50;

type InviteRole = 'owner' | 'manager' | 'accountant';
/** I ruoli in italiano dell'email (dati del modello invitation: roleLabel). */
const ROLE_LABEL: Readonly<Record<InviteRole, string>> = {
  owner: 'Titolare',
  manager: 'Responsabile',
  accountant: 'Contabile',
};

afterEach(() => {
  // Anche dopo un test interrotto: nessun guasto armato resta al test successivo. vi.fn(impl) torna all'implementazione
  // vera; restoreAllMocks ripristina lo spy di send dell'istanza pg-boss dell'app.
  vi.mocked(getAppBoss).mockReset();
  vi.restoreAllMocks();
});

afterAll(async () => {
  // Inviti, membership e righe di audit_log dei negozi seguono in cascata; poi le email e gli utenti.
  await deleteTestShops(owner(), createdShopIds);
  await deleteQueuedEmails([...invitedEmails, ...createdUsers.map((user) => user.email)]);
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

async function newShop(label: string, options: { name?: string; status?: 'trial' | 'closed' } = {}): Promise<TestShop> {
  const shop = await createTestShop(owner(), label, options);
  createdShopIds.push(shop.id);
  return shop;
}

/** Un indirizzo da invitare che non è di nessun utente; le sue email accodate si cancellano alla fine. */
function newEmail(label: string): string {
  const email = `invito-${label}-${randomUUID().slice(0, 8)}@prove.invalid`;
  invitedEmails.push(email);
  return email;
}

/** La sessione di un membro: password (quella del login con email e password) o forte, con l'accesso di tanti secondi fa. */
type SessionSetup = { kind: 'password' } | { kind: 'passkey' | 'password_totp'; authenticatedSecondsAgo: number };

const PASSWORD: SessionSetup = { kind: 'password' };
const RECENT_PASSKEY: SessionSetup = { kind: 'passkey', authenticatedSecondsAgo: 0 };
const STALE_PASSKEY: SessionSetup = { kind: 'passkey', authenticatedSecondsAgo: STALE_SECONDS };

interface Member {
  user: TestUser;
  /** La coppia `__Host-ba.session_token=<valore firmato>` della sua sessione su app. */
  cookie: string;
}

/** La sessione su app di un utente: login con password, poi resa passkey o password_totp dal proprietario. */
async function sessionFor(user: TestUser, session: SessionSetup): Promise<string> {
  const { cookie } = await signIn(user);
  if (session.kind !== 'password') {
    await changeSession(owner(), cookie, {
      kind: session.kind,
      authenticatedSecondsAgo: session.authenticatedSecondsAgo,
    });
  }
  return cookie;
}

/** Un utente nuovo con una membership attiva nel negozio (i titolari con addShopOwner) e una sessione su app. */
async function member(
  shop: TestShop,
  label: string,
  role: TestMembershipRole,
  session: SessionSetup = RECENT_PASSKEY,
): Promise<Member> {
  const user = await newUser(label);
  if (role === 'owner') await addShopOwner(owner(), shop.id, user.id);
  else await addShopMember(owner(), shop.id, user.id, role);
  return { user, cookie: await sessionFor(user, session) };
}

interface InviteBody {
  slug: string;
  email: string;
  role: string;
}

/** POST /api/auth/invites/create con la sessione del cookie (se c'è), su app salvo un altro host. */
function invite(cookie: string | undefined, body: InviteBody, host?: string): Promise<Response> {
  return call('/invites/create', { host, cookie, userAgent: USER_AGENT, body });
}

/** Un invito riuscito: 200 con il corpo { status: true } e nient'altro (mai il token). */
async function expectInvited(response: Response, label: string): Promise<void> {
  const body = await bodyOf(response);
  expect({ status: response.status, body }, label).toEqual({ status: 200, body: { status: true } });
}

interface InvitationRow {
  id: string;
  shop_id: string;
  email: string;
  role: string;
  token_hash: string;
  invited_by: string;
  expires_at: Date;
  claimed_at: Date | null;
  accepted_at: Date | null;
  /** Secondi che mancano alla scadenza, rispetto a now() della lettura. */
  expires_in: number;
}

/** Gli inviti del negozio, eventualmente per un'email, in ordine di creazione, letti dal proprietario. */
async function invitationsOf(shopId: string, email?: string): Promise<InvitationRow[]> {
  const result = await owner().query<InvitationRow>(
    `SELECT id::text AS id, shop_id::text AS shop_id, email, role, token_hash, invited_by, expires_at, claimed_at,
            accepted_at, extract(epoch FROM expires_at - now())::float8 AS expires_in
       FROM public.invitations
      WHERE shop_id = $1::uuid AND ($2::text IS NULL OR email = $2)
      ORDER BY created_at, id`,
    [shopId, email ?? null],
  );
  return result.rows;
}

/** Le email d'invito accodate per l'indirizzo, in ordine di accodamento. */
const invitationEmails = (to: string) => queuedEmails(to, 'invitation');

/** Il token del link dell'email d'invito, che sta solo nei segreti cifrati del lavoro. */
function tokenOf(email: QueuedEmail): string {
  const link = email.secrets?.link;
  expect(typeof link, 'il link sta nei segreti cifrati').toBe('string');
  const match = LINK.exec(link as string);
  expect(match, `forma del link: ${String(link)}`).not.toBeNull();
  return match![1]!;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** invitation_lookup(hash) da app_user senza contesto, come la pagina di invito. */
async function lookup(
  hash: string,
): Promise<{ invitation_id: string; shop_id: string; email: string; role: string }[]> {
  const result = await rolePool('app').query<{ invitation_id: string; shop_id: string; email: string; role: string }>(
    'SELECT invitation_id::text AS invitation_id, shop_id::text AS shop_id, email, role FROM public.invitation_lookup($1)',
    [hash],
  );
  return result.rows;
}

/** Le righe member_invited del negozio. */
const memberInvitedOf = (shop: TestShop) => shopAudit(owner(), shop.id, ['member_invited']);

/** Le righe access_denied del negozio scritte a nome dell'utente. */
async function accessDeniedOf(shop: TestShop, userId: string): Promise<ShopAuditRow[]> {
  return (await shopAudit(owner(), shop.id, ['access_denied'])).filter((row) => row.actor_user_id === userId);
}

/** La riga access_denied della matrice per members.manage, scritta da resolveShopAccess (nessun header sec-fetch-*). */
const deniedRow = (userId: string, role: InviteRole) =>
  expect.objectContaining({
    action: 'access_denied',
    actor_type: 'user',
    actor_user_id: userId,
    object_type: 'permission',
    object_id: 'members.manage',
    after: { role, secFetchSite: null, secFetchMode: null },
    user_agent: USER_AGENT,
  });

/** Nessun effetto dell'invito rifiutato: nessuna riga di invitations né member_invited, nessuna email accodata. */
async function expectNoInvitation(shop: TestShop, email: string, label: string): Promise<void> {
  expect(await invitationsOf(shop.id, email), `${label}: righe di invitations`).toEqual([]);
  expect(await memberInvitedOf(shop), `${label}: righe member_invited`).toEqual([]);
  expect(await invitationEmails(email), `${label}: email accodate`).toEqual([]);
}

describe('invites/create: chi può invitare', () => {
  it('ACC-010: il responsabile e il contabile ricevono 403 ACCESS_DENIED con la riga access_denied di members.manage nel negozio, senza inviti né email; il titolare con una sessione forte invita', async () => {
    const shop = await newShop('ruoli');
    const titolare = await member(shop, 'ruoli-titolare', 'owner', RECENT_PASSKEY);
    const denied = [
      { role: 'manager' as const, member: await member(shop, 'ruoli-resp', 'manager', PASSWORD) },
      { role: 'accountant' as const, member: await member(shop, 'ruoli-cont', 'accountant', PASSWORD) },
    ];
    for (const { role, member: who } of denied) {
      const email = newEmail(`negato-${role}`);
      const response = await invite(who.cookie, { slug: shop.subdomain, email, role: 'accountant' });
      expect(await statusAndCode(response), role).toEqual({ status: 403, code: 'ACCESS_DENIED' });
      expect(await accessDeniedOf(shop, who.user.id), `${role}: riga access_denied`).toEqual([
        deniedRow(who.user.id, role),
      ]);
      await expectNoInvitation(shop, email, role);
    }

    const email = newEmail('ruoli-ok');
    await expectInvited(await invite(titolare.cookie, { slug: shop.subdomain, email, role: 'manager' }), 'titolare');
    expect(await invitationsOf(shop.id, email), 'invito del titolare').toHaveLength(1);
    expect(await accessDeniedOf(shop, titolare.user.id), 'nessuna riga access_denied del titolare').toEqual([]);
  });

  it('ACC-003: un titolare con una sessione password riceve 403 STRONG_AUTH_REQUIRED, senza inviti, email né righe access_denied', async () => {
    const shop = await newShop('password');
    const titolare = await member(shop, 'password-titolare', 'owner', PASSWORD);
    const email = newEmail('password');
    const response = await invite(titolare.cookie, { slug: shop.subdomain, email, role: 'manager' });
    expect(await statusAndCode(response)).toEqual({ status: 403, code: 'STRONG_AUTH_REQUIRED' });
    await expectNoInvitation(shop, email, 'sessione password');
    expect(await shopAudit(owner(), shop.id, ['access_denied']), 'righe access_denied').toEqual([]);
  });

  it('ACC-010: senza sessione 401 UNAUTHORIZED; con un negozio che non esiste, di cui non si è membri o con la membership disattivata 404 NOT_FOUND; nessun invito né email', async () => {
    const shop = await newShop('estranei');
    const email = newEmail('estranei');

    const anonymous = await invite(undefined, { slug: shop.subdomain, email, role: 'manager' });
    expect(await statusAndCode(anonymous), 'senza sessione').toEqual({ status: 401, code: 'UNAUTHORIZED' });

    // Titolare con una sessione forte, ma di un altro negozio.
    const stranger = await member(await newShop('estranei-b'), 'estranei-altro', 'owner', RECENT_PASSKEY);
    const notMember = await invite(stranger.cookie, { slug: shop.subdomain, email, role: 'manager' });
    expect(await statusAndCode(notMember), 'non membro').toEqual({ status: 404, code: 'NOT_FOUND' });

    const missing = `acc-t06-nessuno-${randomBytes(4).toString('hex')}`;
    const unknownShop = await invite(stranger.cookie, { slug: missing, email, role: 'manager' });
    expect(await statusAndCode(unknownShop), 'negozio inesistente').toEqual({ status: 404, code: 'NOT_FOUND' });

    const former = await newUser('estranei-ex');
    await addShopMember(owner(), shop.id, former.id, 'manager', { active: false });
    const formerResponse = await invite(await sessionFor(former, RECENT_PASSKEY), {
      slug: shop.subdomain,
      email,
      role: 'manager',
    });
    expect(await statusAndCode(formerResponse), 'membership disattivata').toEqual({ status: 404, code: 'NOT_FOUND' });

    await expectNoInvitation(shop, email, 'rifiutati');
    expect(await shopAudit(owner(), shop.id, ['access_denied']), 'righe access_denied').toEqual([]);
  });

  it('ACC-010: su un negozio closed invites/create risponde 410 SHOP_CLOSED anche al titolare, senza inviti né email', async () => {
    const shop = await newShop('chiuso', { status: 'closed' });
    const titolare = await member(shop, 'chiuso-titolare', 'owner', RECENT_PASSKEY);
    const email = newEmail('chiuso');
    const response = await invite(titolare.cookie, { slug: shop.subdomain, email, role: 'manager' });
    expect(await statusAndCode(response)).toEqual({ status: 410, code: 'SHOP_CLOSED' });
    await expectNoInvitation(shop, email, 'negozio closed');
  });

  it('ACC-010: su admin.localhost:3000 invites/create non risponde: 404 con la sessione del pannello, 401 FOREIGN_HOST_SESSION con quella di app, senza inviti né email', async () => {
    const shop = await newShop('admin');
    const titolare = await member(shop, 'admin-titolare', 'owner', RECENT_PASSKEY);
    const panel = await signIn(titolare.user, { host: ADMIN_HOST });
    const email = newEmail('admin');
    const body = { slug: shop.subdomain, email, role: 'manager' };
    const onPanel = await invite(panel.cookie, body, ADMIN_HOST);
    expect(onPanel.status, 'sessione del pannello').toBe(404);
    // La sessione di app su admin: l'originHost si controlla prima dell'elenco per host (foreign-host-cookie.test.ts).
    const withAppSession = await invite(titolare.cookie, body, ADMIN_HOST);
    expect(await statusAndCode(withAppSession), 'sessione di app').toEqual({
      status: 401,
      code: 'FOREIGN_HOST_SESSION',
    });
    await expectNoInvitation(shop, email, 'su admin');
  });
});

describe('invites/create: corpo della richiesta', () => {
  it('ACC-020: un ruolo fuori da owner, manager e accountant (operator, admin) risponde 400 INVALID_ROLE senza inviti né email', async () => {
    const shop = await newShop('ruolo');
    const titolare = await member(shop, 'ruolo-titolare', 'owner', RECENT_PASSKEY);
    const email = newEmail('ruolo');
    for (const role of ['operator', 'admin']) {
      const response = await invite(titolare.cookie, { slug: shop.subdomain, email, role });
      expect(await statusAndCode(response), role).toEqual({ status: 400, code: 'INVALID_ROLE' });
    }
    await expectNoInvitation(shop, email, 'ruolo non valido');
  });

  it('ACC-020: un’email non valida risponde 400 INVALID_EMAIL senza inviti né email', async () => {
    const shop = await newShop('email');
    const titolare = await member(shop, 'email-titolare', 'owner', RECENT_PASSKEY);
    for (const email of ['non-una-email', 'manca-il-dominio@', 'due@@prove.invalid', 'con spazio@prove.invalid']) {
      const response = await invite(titolare.cookie, { slug: shop.subdomain, email, role: 'manager' });
      expect(await statusAndCode(response), email).toEqual({ status: 400, code: 'INVALID_EMAIL' });
    }
    expect(await invitationsOf(shop.id), 'righe di invitations').toEqual([]);
    expect(await memberInvitedOf(shop), 'righe member_invited').toEqual([]);
  });

  it('ACC-020: l’email si salva senza spazi ai lati e in minuscolo, e l’email d’invito parte a quell’indirizzo', async () => {
    const shop = await newShop('normalizza');
    const titolare = await member(shop, 'normalizza-tit', 'owner', RECENT_PASSKEY);
    const email = newEmail('normalizza');
    const written = `  ${email.toUpperCase()}\t`;
    await expectInvited(
      await invite(titolare.cookie, { slug: shop.subdomain, email: written, role: 'manager' }),
      'invito',
    );
    expect((await invitationsOf(shop.id)).map((row) => row.email)).toEqual([email]);
    expect((await invitationEmails(email)).map((queued) => queued.to)).toEqual([email]);
  });
});

describe('invites/create: invito riuscito', () => {
  it('ACC-020: risponde 200 { status: true } e scrive una riga di invitations con ruolo, email, invited_by, token_hash SHA-256 esadecimale, scadenza a 7 giorni dall’ora del database, claimed_at e accepted_at nulli, e la riga member_invited del negozio', async () => {
    const shop = await newShop('riuscito');
    const titolare = await member(shop, 'riuscito-tit', 'owner', STALE_PASSKEY);
    const email = newEmail('riuscito');
    await expectInvited(await invite(titolare.cookie, { slug: shop.subdomain, email, role: 'manager' }), 'invito');

    const rows = await invitationsOf(shop.id);
    expect(rows).toEqual([
      {
        id: expect.any(String),
        shop_id: shop.id,
        email,
        role: 'manager',
        token_hash: expect.stringMatching(SHA256_HEX),
        invited_by: titolare.user.id,
        expires_at: expect.any(Date),
        claimed_at: null,
        accepted_at: null,
        expires_in: expect.any(Number),
      },
    ]);
    const [row] = rows;
    expect(row!.expires_in, 'scadenza non oltre 7 giorni').toBeLessThanOrEqual(INVITATION_SECONDS);
    expect(row!.expires_in, 'scadenza a 7 giorni').toBeGreaterThan(INVITATION_SECONDS - EXPIRY_TOLERANCE_SECONDS);

    const audit = await memberInvitedOf(shop);
    expect(audit).toEqual([
      expect.objectContaining({
        action: 'member_invited',
        actor_type: 'user',
        actor_user_id: titolare.user.id,
        object_type: 'invitation',
        object_id: row!.id,
      }),
    ]);
    // Ruolo ed email dell'invito (piano (4)(a)).
    const after = JSON.stringify(audit[0]!.after);
    expect(after, 'after di member_invited').toContain(email);
    expect(after, 'after di member_invited').toContain('"manager"');
  });

  it('ACC-020 00§4.3: accoda un lavoro email.send del modello invitation all’indirizzo invitato, con nome del negozio e ruolo nei dati e il link /invito/<token> solo nei segreti cifrati; SHA-256(token) è token_hash e invitation_lookup lo trova', async () => {
    const shop = await newShop('email-ok', { name: 'Ferramenta Invitante' });
    const titolare = await member(shop, 'email-ok-tit', 'owner', RECENT_PASSKEY);
    const email = newEmail('email-ok');
    await expectInvited(await invite(titolare.cookie, { slug: shop.subdomain, email, role: 'manager' }), 'invito');

    const emails = await invitationEmails(email);
    expect(emails, 'una sola email d’invito').toHaveLength(1);
    const [queued] = emails;
    expect(queued!.to).toBe(email);
    expect(queued!.data, 'dati in chiaro: nome del negozio e ruolo, senza link').toEqual({
      shopName: 'Ferramenta Invitante',
      roleLabel: ROLE_LABEL.manager,
    });
    expect(queued!.secrets, 'segreti cifrati: il solo link').toEqual({ link: expect.stringMatching(LINK) });
    const token = tokenOf(queued!);

    const [row] = await invitationsOf(shop.id, email);
    expect(row!.token_hash, 'token_hash = SHA-256 esadecimale del token del link').toBe(sha256(token));
    expect(await lookup(sha256(token)), 'il link porta all’invito').toEqual([
      { invitation_id: row!.id, shop_id: shop.id, email, role: 'manager' },
    ]);
  });

  it('00§4.3 ACC-020: il token del link non compare in chiaro nella risposta, in invitations, nel lavoro email.send né nel registro del negozio', async () => {
    const shop = await newShop('in-chiaro');
    const titolare = await member(shop, 'in-chiaro-tit', 'owner', RECENT_PASSKEY);
    const email = newEmail('in-chiaro');
    const response = await invite(titolare.cookie, { slug: shop.subdomain, email, role: 'accountant' });
    const text = await response.text();
    expect(response.status, text).toBe(200);
    const token = tokenOf((await invitationEmails(email))[0]!);
    expect(text, 'corpo della risposta').not.toContain(token);
    expect(JSON.stringify(Array.from(response.headers.entries())), 'header della risposta').not.toContain(token);

    const inTable = await owner().query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.invitations AS i WHERE row_to_json(i)::text LIKE $1`,
      [`%${token}%`],
    );
    expect(inTable.rows[0]!.n, 'il token in chiaro non sta in invitations').toBe(0);
    const inJobs = await rolePool('jobs').query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'email.send' AND data::text LIKE $1`,
      [`%${token}%`],
    );
    expect(inJobs.rows[0]!.n, 'il token in chiaro non sta in pgboss.job').toBe(0);
    expect(JSON.stringify(await shopAudit(owner(), shop.id)), 'registro del negozio').not.toContain(token);
  });
});

describe('ACC-011: inviti con il ruolo owner', () => {
  it('ACC-011: con una sessione passkey di 6 minuti fa un invito owner risponde 403 RECENT_STRONG_AUTH_REQUIRED senza inviti, righe member_invited né email, e la stessa sessione invita manager e accountant', async () => {
    const shop = await newShop('own-vecchio');
    const titolare = await member(shop, 'owner-vecchio-t', 'owner', STALE_PASSKEY);
    const ownerEmail = newEmail('owner-vecchio');
    const refused = await invite(titolare.cookie, { slug: shop.subdomain, email: ownerEmail, role: 'owner' });
    expect(await statusAndCode(refused)).toEqual({ status: 403, code: 'RECENT_STRONG_AUTH_REQUIRED' });
    await expectNoInvitation(shop, ownerEmail, 'owner con un accesso non recente');

    for (const role of ['manager', 'accountant'] as const) {
      const email = newEmail(`vecchio-${role}`);
      await expectInvited(await invite(titolare.cookie, { slug: shop.subdomain, email, role }), role);
      expect(
        (await invitationsOf(shop.id, email)).map((row) => row.role),
        role,
      ).toEqual([role]);
    }
    expect(await invitationsOf(shop.id, ownerEmail), 'nessun invito owner').toEqual([]);
  });

  it('ACC-011: con una sessione passkey recente l’invito owner riesce, con il ruolo owner nella riga e Titolare nell’email', async () => {
    const shop = await newShop('own-recente');
    const titolare = await member(shop, 'owner-recente-t', 'owner', RECENT_PASSKEY);
    const email = newEmail('owner-recente');
    await expectInvited(await invite(titolare.cookie, { slug: shop.subdomain, email, role: 'owner' }), 'owner');
    expect((await invitationsOf(shop.id, email)).map((row) => row.role)).toEqual(['owner']);
    expect((await invitationEmails(email)).map((queued) => queued.data.roleLabel)).toEqual([ROLE_LABEL.owner]);
  });

  it('ACC-011: con una sessione password_totp recente un titolare che non è amministratore della piattaforma invita un titolare, mentre un amministratore della piattaforma riceve 403 RECENT_STRONG_AUTH_REQUIRED', async () => {
    const shop = await newShop('owner-totp');
    const titolare = await member(shop, 'owner-totp-t', 'owner', {
      kind: 'password_totp',
      authenticatedSecondsAgo: 0,
    });
    const email = newEmail('owner-totp');
    await expectInvited(await invite(titolare.cookie, { slug: shop.subdomain, email, role: 'owner' }), 'non admin');

    const adminShop = await newShop('owner-admin');
    const amministratore = await member(adminShop, 'owner-admin-t', 'owner', {
      kind: 'password_totp',
      authenticatedSecondsAgo: 0,
    });
    await makePlatformAdmin(owner(), amministratore.user.id);
    const adminEmail = newEmail('owner-admin');
    const refused = await invite(amministratore.cookie, {
      slug: adminShop.subdomain,
      email: adminEmail,
      role: 'owner',
    });
    expect(await statusAndCode(refused)).toEqual({ status: 403, code: 'RECENT_STRONG_AUTH_REQUIRED' });
    await expectNoInvitation(adminShop, adminEmail, 'amministratore con password_totp');
  });
});

// --- Blocco dei titolari attivi (ACC-011), come in invites-accept.test.ts e shop-members.test.ts ---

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
          `${expected}: invites/create non aspetta il blocco dei titolari attivi (ACC-011).`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
  }
}

/**
 * Esegue `start` mentre il proprietario tiene bloccate (FOR UPDATE, in una transazione aperta) le righe di memberships
 * date; quando dietro la sua transazione sono in attesa esattamente `waiters` processi esegue `change` nella stessa
 * transazione e la conferma (COMMIT); poi restituisce il risultato di `start`. Il blocco si toglie anche se l'attesa
 * fallisce, e le richieste partite finiscono prima che l'errore risalga.
 */
async function underOwnerLock<T>(
  membershipIds: readonly string[],
  waiters: number,
  start: () => Promise<T>,
  change: (client: PoolClient) => Promise<void>,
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
    await change(client);
    await client.query('COMMIT');
    committed = true;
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

/** L'id della membership dell'utente nel negozio, letto dal proprietario. */
async function membershipIdOf(shop: TestShop, userId: string): Promise<string> {
  const result = await owner().query<{ id: string }>(
    'SELECT id::text AS id FROM public.memberships WHERE shop_id = $1::uuid AND user_id = $2',
    [shop.id, userId],
  );
  expect(result.rows, 'una membership').toHaveLength(1);
  return result.rows[0]!.id;
}

describe('ACC-011: chi invita perde il ruolo di titolare mentre aspetta il blocco dei titolari', () => {
  it('ACC-011 ACC-010: un titolare declassato a responsabile da un altro titolare mentre il suo invito owner aspetta il blocco dei titolari attivi riceve 403 ACCESS_DENIED, con la riga access_denied di members.manage e il ruolo manager, senza inviti, righe member_invited né email', async () => {
    const shop = await newShop('declassato');
    const invitante = await member(shop, 'declassato-t', 'owner', RECENT_PASSKEY);
    const altro = await member(shop, 'declassato-altro', 'owner', RECENT_PASSKEY);
    const invitanteId = await membershipIdOf(shop, invitante.user.id);
    const altroId = await membershipIdOf(shop, altro.user.id);
    const email = newEmail('declassato');

    const response = await underOwnerLock(
      [invitanteId, altroId],
      1,
      () => invite(invitante.cookie, { slug: shop.subdomain, email, role: 'owner' }),
      async (client) => {
        await client.query(`UPDATE public.memberships SET role = 'manager' WHERE id = $1::uuid`, [invitanteId]);
      },
    );

    expect(await statusAndCode(response)).toEqual({ status: 403, code: 'ACCESS_DENIED' });
    expect(await accessDeniedOf(shop, invitante.user.id), 'riga access_denied').toEqual([
      deniedRow(invitante.user.id, 'manager'),
    ]);
    await expectNoInvitation(shop, email, 'titolare declassato');
  });

  it('ACC-011 ACC-010: un titolare disattivato da un altro titolare mentre il suo invito aspetta il blocco dei titolari attivi riceve 403 ACCESS_DENIED, con la riga access_denied di members.manage e il ruolo null, senza inviti, righe member_invited né email', async () => {
    const shop = await newShop('disattivato');
    const invitante = await member(shop, 'disattivato-t', 'owner', RECENT_PASSKEY);
    const altro = await member(shop, 'disattivato-altro', 'owner', RECENT_PASSKEY);
    const invitanteId = await membershipIdOf(shop, invitante.user.id);
    const altroId = await membershipIdOf(shop, altro.user.id);
    const email = newEmail('disattivato');

    const response = await underOwnerLock(
      [invitanteId, altroId],
      1,
      () => invite(invitante.cookie, { slug: shop.subdomain, email, role: 'manager' }),
      async (client) => {
        await client.query('UPDATE public.memberships SET active = false WHERE id = $1::uuid', [invitanteId]);
      },
    );

    expect(await statusAndCode(response)).toEqual({ status: 403, code: 'ACCESS_DENIED' });
    expect(await accessDeniedOf(shop, invitante.user.id), 'riga access_denied').toEqual([
      expect.objectContaining({
        action: 'access_denied',
        actor_type: 'user',
        actor_user_id: invitante.user.id,
        object_type: 'permission',
        object_id: 'members.manage',
        after: { role: null, secFetchSite: null, secFetchMode: null },
        user_agent: USER_AGENT,
      }),
    ]);
    await expectNoInvitation(shop, email, 'titolare disattivato');
  });
});

describe('ACC-022: email già membro', () => {
  it('ACC-022: l’email di un membro attivo del negozio, anche in maiuscolo e con spazi, e quella di chi invita rispondono 409 ALREADY_MEMBER senza inviti né email', async () => {
    const shop = await newShop('gia-membro');
    const titolare = await member(shop, 'gia-membro-t', 'owner', RECENT_PASSKEY);
    const active = await newUser('gia-membro-attivo');
    await addShopMember(owner(), shop.id, active.id, 'accountant');

    for (const [label, email] of [
      ['membro attivo', ` ${active.email.toUpperCase()} `],
      ['chi invita', titolare.user.email],
    ] as const) {
      const response = await invite(titolare.cookie, { slug: shop.subdomain, email, role: 'manager' });
      expect(await statusAndCode(response), label).toEqual({ status: 409, code: 'ALREADY_MEMBER' });
    }
    expect(await invitationsOf(shop.id), 'righe di invitations').toEqual([]);
    expect(await memberInvitedOf(shop), 'righe member_invited').toEqual([]);
    expect(await invitationEmails(active.email), 'email al membro attivo').toEqual([]);
    expect(await invitationEmails(titolare.user.email), 'email a chi invita').toEqual([]);
  });

  it('ACC-022: l’email di un membro disattivato del negozio e quella di un membro di un altro negozio si invitano', async () => {
    const shop = await newShop('ex-membro');
    const titolare = await member(shop, 'ex-membro-t', 'owner', RECENT_PASSKEY);
    const former = await newUser('ex-membro');
    await addShopMember(owner(), shop.id, former.id, 'manager', { active: false });
    const elsewhere = await newUser('altro-negozio');
    await addShopMember(owner(), (await newShop('ex-membro-b')).id, elsewhere.id, 'manager');

    for (const [label, user] of [
      ['membro disattivato', former],
      ['membro di un altro negozio', elsewhere],
    ] as const) {
      await expectInvited(
        await invite(titolare.cookie, { slug: shop.subdomain, email: user.email, role: 'manager' }),
        label,
      );
      expect(await invitationsOf(shop.id, user.email), label).toHaveLength(1);
      expect(await invitationEmails(user.email), `${label}: email`).toHaveLength(1);
    }
  });
});

describe('invites/create: un solo invito valido per email e negozio', () => {
  it('ACC-020: un nuovo invito alla stessa email nello stesso negozio fa scadere il precedente (expires_at <= now(), invitation_lookup del vecchio hash senza righe), mentre l’invito della stessa email in un altro negozio resta valido', async () => {
    const shopA = await newShop('ripetuto-a');
    const shopB = await newShop('ripetuto-b');
    const titolare = await member(shopA, 'ripetuto-t', 'owner', RECENT_PASSKEY);
    await addShopOwner(owner(), shopB.id, titolare.user.id);
    const email = newEmail('ripetuto');

    await expectInvited(await invite(titolare.cookie, { slug: shopA.subdomain, email, role: 'manager' }), 'A, primo');
    await expectInvited(await invite(titolare.cookie, { slug: shopB.subdomain, email, role: 'manager' }), 'B');
    await expectInvited(
      await invite(titolare.cookie, { slug: shopA.subdomain, email, role: 'accountant' }),
      'A, nuovo',
    );

    const emails = await invitationEmails(email);
    expect(emails, 'tre email d’invito').toHaveLength(3);
    const [firstA, inB, secondA] = emails.map(tokenOf).map(sha256);

    const rowsA = await invitationsOf(shopA.id, email);
    expect(
      rowsA.map((row) => ({ hash: row.token_hash, role: row.role, expired: row.expires_in <= 0 })),
      'inviti del negozio A',
    ).toEqual([
      { hash: firstA, role: 'manager', expired: true },
      { hash: secondA, role: 'accountant', expired: false },
    ]);
    expect(rowsA[0]!.accepted_at, 'il vecchio invito non è accettato').toBeNull();
    expect(await lookup(firstA!), 'vecchio link di A').toEqual([]);
    expect(await lookup(secondA!), 'nuovo link di A').toEqual([
      { invitation_id: rowsA[1]!.id, shop_id: shopA.id, email, role: 'accountant' },
    ]);
    const rowsB = await invitationsOf(shopB.id, email);
    expect(rowsB.map((row) => row.token_hash)).toEqual([inB]);
    expect(rowsB[0]!.expires_in, 'l’invito di B resta valido').toBeGreaterThan(0);
    expect(await lookup(inB!), 'link di B').toEqual([
      { invitation_id: rowsB[0]!.id, shop_id: shopB.id, email, role: 'manager' },
    ]);
  });
});

describe('invites/create con l’email che non si accoda', () => {
  /** La causa del guasto simulato, con l'indirizzo invitato: nel log deve comparire senza l'indirizzo. */
  const CAUSE = 'coda dei lavori non raggiungibile';

  it.each([
    {
      failure: 'send dell’istanza pg-boss rifiutato',
      arm: async (email: string) => {
        vi.spyOn(await getAppBoss(), 'send').mockRejectedValueOnce(new Error(`${CAUSE} (destinatario ${email})`));
      },
    },
    {
      failure: 'avvio di pg-boss rifiutato',
      arm: async (email: string) => {
        vi.mocked(getAppBoss).mockRejectedValueOnce(new Error(`${CAUSE}: pg-boss non parte (destinatario ${email})`));
      },
    },
  ])(
    'ACC-020 00§4.2: se l’email d’invito non si accoda ($failure) invites/create risponde 500 INVITE_EMAIL_NOT_QUEUED senza l’errore originale, l’invito resta senza email, il log ha la causa senza l’indirizzo, e un nuovo invito alla stessa email fa scadere quello rimasto e manda il link',
    async ({ arm }) => {
      const shop = await newShop('non-accod');
      const titolare = await member(shop, 'nonacc-tit', 'owner', RECENT_PASSKEY);
      const email = newEmail('non-accodata');
      await arm(email);
      const { response, logged } = await withConsole(() =>
        invite(titolare.cookie, { slug: shop.subdomain, email, role: 'manager' }),
      );
      const body = await bodyOf(response);
      expect({ status: response.status, code: body?.code }).toEqual({ status: 500, code: 'INVITE_EMAIL_NOT_QUEUED' });
      expect(JSON.stringify(body), 'la risposta non ha l’errore originale').not.toContain(CAUSE);
      expect(JSON.stringify(body).toLowerCase(), 'la risposta non ha l’indirizzo').not.toContain(email);

      // Piano (8)(d): la riga scritta prima del commit resta, valida ma senza email.
      const left = await invitationsOf(shop.id, email);
      expect(left, 'la riga dell’invito resta').toHaveLength(1);
      expect(left[0]!.expires_in, 'l’invito rimasto non è scaduto').toBeGreaterThan(0);
      expect(await invitationEmails(email), 'nessuna email accodata').toEqual([]);

      const causes = logged.errors.filter((line) => line.includes(CAUSE));
      expect(causes, 'una sola riga di console.error con la causa').toHaveLength(1);
      expect(causes[0], 'l’indirizzo sostituito').toContain('<indirizzo>');
      expect(logged.all.join('\n').toLowerCase(), 'nessuna riga con l’indirizzo').not.toContain(email);

      // Il prossimo invito alla stessa email fa scadere quello rimasto (piano (8)(b)) e accoda il link nuovo.
      await expectInvited(
        await invite(titolare.cookie, { slug: shop.subdomain, email, role: 'manager' }),
        'il nuovo invito',
      );
      const rows = await invitationsOf(shop.id, email);
      expect(rows, 'il vecchio invito e il nuovo').toHaveLength(2);
      expect(rows[0]!.expires_in, 'l’invito senza email è scaduto').toBeLessThanOrEqual(0);
      expect(rows[1]!.expires_in, 'il nuovo invito è valido').toBeGreaterThan(0);
      const queued = await invitationEmails(email);
      expect(queued, 'una sola email accodata, quella del nuovo invito').toHaveLength(1);
      expect(sha256(tokenOf(queued[0]!)), 'il link è quello del nuovo invito').toBe(rows[1]!.token_hash);
    },
  );
});

import { getRedirectStatusCodeFromError, getURLFromRedirectError } from 'next/dist/client/components/redirect';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import {
  getAccessFallbackHTTPStatus,
  isHTTPAccessFallbackError,
} from 'next/dist/client/components/http-access-fallback/http-access-fallback';
import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { changeMemberRole, deactivateMember } from '@/app/x-gestione/[slug]/membri/actions';
import MembersPage from '@/app/x-gestione/[slug]/membri/page';
import { resolveShopAccess, type ShopAccessCtx, type ShopAccessOptions } from '@/server/auth/access';
import { deactivateMembership, memberActionMeta, membersPageState, updateMemberRole } from '@/server/auth/members';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { changeSession, deleteQueuedEmails, makePlatformAdmin, signIn } from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  membershipOf,
  setMembership,
  shopAudit,
  type TestMembershipRole,
  type TestShop,
} from '../../fixtures/shops';

// La pagina dei membri e le sue azioni server (area 03: ACC-010, ACC-011 e ACC-003; area 02: NEG-007; ACC-T05, note
// (2), (3), (8) e (10)(b) del piano). Si provano la pagina vera (src/app/x-gestione/[slug]/membri/page.tsx, chiamata
// come funzione con params come Promise), le azioni vere changeMemberRole e deactivateMember
// (src/app/x-gestione/[slug]/membri/actions.ts, chiamate come le chiama React: slug, stato, FormData) e i servizi di
// src/server/auth/members.ts (membersPageState, updateMemberRole, deactivateMembership, memberActionMeta), con i
// contesti presi da resolveShopAccess su Headers espliciti.
// - next/headers è sostituito: headers() restituisce gli header della chiamata in corso, tenuti in un AsyncLocalStorage
//   del test, così valgono anche per le azioni eseguite in parallelo; next/cache è sostituito con refresh come spia;
//   next/navigation resta quello vero, con __NEXT_EXPERIMENTAL_AUTH_INTERRUPTS impostata come la imposta il build con
//   experimental.authInterrupts (senza, forbidden() lancia l'errore «experimental»). Gli esiti di redirect(),
//   notFound() e forbidden() si leggono con gli aiuti di Next (isRedirectError, getURLFromRedirectError,
//   getRedirectStatusCodeFromError, isHTTPAccessFallbackError, getAccessFallbackHTTPStatus): redirect → 307 e l'URL
//   esatto, forbidden → 403. Ogni altro errore risale e fa fallire il test.
// - Pagina: membersPageState elenca tutte le membership del negozio, operatori e disattivati compresi, prima le attive,
//   poi per nome e poi per email (nomi scritti dal proprietario, con due omonimi), con canManage = members.manage;
//   il contabile che apre la pagina riceve forbidden() e lascia la riga access_denied di members.view.
// - Azioni: per prima cosa requireShopAccess(slug, { action: 'members.manage' }) (responsabile e contabile ricevono
//   forbidden() con la riga access_denied, un titolare con una sessione password il rimando ad /attiva-accesso di
//   ACC-003), poi l'input (INVALID_INPUT), poi il servizio, in una withShop che blocca per primi i titolari attivi in
//   ordine di id, ricontrolla chi agisce (declassato o disattivato nel frattempo: access_denied con il ruolo letto dopo
//   il blocco), blocca la membership indicata dello stesso negozio (MEMBER_NOT_FOUND), non scrive nulla se nulla cambia,
//   chiede l'accesso forte recente per ogni modifica che tocca il ruolo di titolare (RECENT_STRONG_AUTH_REQUIRED; per
//   gli amministratori della piattaforma solo passkey), rifiuta di togliere l'ultimo titolare attivo (LAST_OWNER) e
//   scrive la modifica con la riga member_role_changed o member_deactivated (IP e user-agent della richiesta). Un
//   successo sulla propria membership rimanda a /n (disattivazione) o a /n/<slug> (cambio di ruolo); gli altri successi
//   chiamano refresh() e restituiscono { ok: true }. I messaggi d'errore attesi sono scritti qui per intero.
// - ACC-011, quattro prove deterministiche: il proprietario apre una transazione che blocca righe di memberships e legge
//   il proprio pid; le azioni partono in parallelo e un'altra connessione del proprietario aspetta, con un tempo massimo,
//   che i processi in attesa dietro quel pid (lock di riga non concessi, transactionid e tuple, e pg_blocking_pids,
//   anche a catena) siano quanti attesi; poi ROLLBACK, oppure, nella quarta, una modifica e COMMIT (chi agisce viene
//   disattivato mentre aspetta). Un'azione che non blocca tutti i titolari attivi non aspetta e la prova fallisce; le
//   azioni partite finiscono sempre prima che la prova prosegua o fallisca.
// Il tempo si sposta retrodatando authenticatedAt della sessione con il proprietario (00 §5). I negozi sono propri, con
// sottodominio casuale (tests/fixtures/shops.ts), e si cancellano per id alla fine con le loro membership e righe di
// registro; poi gli utenti. Il file importa @/server/auth/access, @/server/auth/members e le pagine e le azioni di
// src/app/x-gestione/[slug]/membri/, che nascono in fase codice: finché mancano, fallisce al caricamento.

const requestStore = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  return new AsyncLocalStorage<Headers>();
});

vi.mock('next/headers', () => ({
  headers: async () => {
    const current = requestStore.getStore();
    if (current === undefined) throw new Error('headers() fuori dalla richiesta di prova');
    return current;
  },
}));

const cacheMocks = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/cache', () => ({ refresh: cacheMocks.refresh }));

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const createdShopIds: string[] = [];

const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
/** L'IP del browser che apre la pagina (x-forwarded-for). */
const PAGE_IP = '198.51.100.21';
/** L'IP del browser che invia le azioni (x-forwarded-for): diverso, così le righe dicono da quale richiesta vengono. */
const ACTION_IP = '203.0.113.45';
/** Un accesso di 6 minuti fa: oltre i 5 minuti dell'accesso recente (platform.factors.recentAuthMinutes). */
const STALE_SECONDS = 6 * 60;
/** Il tempo massimo per vedere le azioni in attesa dietro il blocco del proprietario, e l'intervallo dei controlli. */
const WAIT_TIMEOUT_MS = 15_000;
const WAIT_POLL_MS = 50;

const VIEW = { action: 'members.view' } as const;
const MANAGE = { action: 'members.manage' } as const;
const MEMBER_ACTIONS = ['member_role_changed', 'member_deactivated'] as const;

/** L'esito di una chiamata: il valore restituito, oppure il redirect o lo stato HTTP lanciati da next/navigation. */
type Outcome =
  | { kind: 'value'; value: unknown }
  | { kind: 'redirect'; url: string; status: number }
  | { kind: 'http'; status: number };

const OK: Outcome = { kind: 'value', value: { ok: true } };
const FORBIDDEN: Outcome = { kind: 'http', status: 403 };
const redirectTo = (url: string): Outcome => ({ kind: 'redirect', url, status: 307 });
const failure = (code: string, message: string): Outcome => ({ kind: 'value', value: { ok: false, code, message } });

const LAST_OWNER = failure(
  'LAST_OWNER',
  'Il negozio deve avere almeno un titolare attivo: nomina prima un altro titolare.',
);
const MEMBER_NOT_FOUND = failure('MEMBER_NOT_FOUND', 'Membro non trovato: ricarica la pagina.');
const RECENT_STRONG_AUTH_REQUIRED = failure(
  'RECENT_STRONG_AUTH_REQUIRED',
  "Per cambiare un titolare esci e rientra con la passkey o con l'app di autenticazione.",
);
const INVALID_INPUT = failure('INVALID_INPUT', 'Dati non validi: ricarica la pagina e riprova.');

/** La sessione di un membro: password (quella del login con email e password) o forte, con l'accesso di tanti secondi fa. */
type SessionSetup = { kind: 'password' } | { kind: 'passkey' | 'password_totp'; authenticatedSecondsAgo: number };

const STRONG: SessionSetup = { kind: 'password_totp', authenticatedSecondsAgo: 0 };
const PASSWORD: SessionSetup = { kind: 'password' };

interface Member {
  user: TestUser;
  membershipId: string;
}

interface SignedMember extends Member {
  /** La coppia `__Host-ba.session_token=<valore firmato>` della sua sessione su app. */
  cookie: string;
}

beforeAll(() => {
  vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
});

afterEach(() => {
  cacheMocks.refresh.mockClear();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  // Le membership e le righe di audit_log dei negozi seguono la cancellazione dei negozi.
  await deleteTestShops(owner(), createdShopIds);
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

async function newShop(label: string): Promise<TestShop> {
  const shop = await createTestShop(owner(), label);
  createdShopIds.push(shop.id);
  return shop;
}

/** Un utente nuovo con una membership nel negozio (i titolari con addShopOwner), senza sessione. */
async function addMember(
  shop: TestShop,
  label: string,
  role: TestMembershipRole,
  options: { active?: boolean } = {},
): Promise<Member> {
  const user = await newUser(label);
  const membershipId =
    role === 'owner'
      ? await addShopOwner(owner(), shop.id, user.id)
      : await addShopMember(owner(), shop.id, user.id, role, options);
  if (role === 'owner' && options.active === false) await setMembership(owner(), membershipId, { active: false });
  return { user, membershipId };
}

/** Un membro attivo con una sessione su app: di predefinito forte e recente (password_totp, accesso adesso). */
async function newMember(
  shop: TestShop,
  label: string,
  role: TestMembershipRole,
  session: SessionSetup = STRONG,
): Promise<SignedMember> {
  const member = await addMember(shop, label, role);
  const { cookie } = await signIn(member.user);
  if (session.kind !== 'password') {
    await changeSession(owner(), cookie, {
      kind: session.kind,
      authenticatedSecondsAgo: session.authenticatedSecondsAgo,
    });
  }
  return { ...member, cookie };
}

/** Scrive il nome dell'utente con il proprietario. */
async function renameUser(userId: string, name: string): Promise<void> {
  const result = await owner().query('UPDATE public."user" SET "name" = $2 WHERE "id" = $1', [userId, name]);
  expect(result.rowCount, 'utente da rinominare').toBe(1);
}

/** Gli header della richiesta di una pagina su app (navigazione dallo stesso sito). */
function pageHeaders(cookie: string): Headers {
  return new Headers({
    host: APP_HOST,
    cookie,
    'user-agent': USER_AGENT,
    'x-forwarded-for': PAGE_IP,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'navigate',
  });
}

/** Gli header della richiesta di un'azione server inviata da JavaScript su app. */
function actionHeaders(cookie: string): Headers {
  return new Headers({
    host: APP_HOST,
    cookie,
    'user-agent': USER_AGENT,
    'x-forwarded-for': ACTION_IP,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'cors',
  });
}

/** La riga after di access_denied attesa per una richiesta con gli header dati sopra (role null: membro disattivato). */
const deniedAfter = (role: string | null, mode: 'navigate' | 'cors') => ({
  role,
  secFetchSite: 'same-origin',
  secFetchMode: mode,
});

/**
 * Esegue `run` con gli header dati come richiesta in corso e ne restituisce l'esito: il valore, oppure il redirect
 * (URL e stato) o lo stato di notFound()/forbidden(). Ogni altro errore risale.
 */
async function outcomeOf(headers: Headers, run: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { kind: 'value', value: await requestStore.run(headers, run) };
  } catch (error) {
    if (isRedirectError(error)) {
      return { kind: 'redirect', url: getURLFromRedirectError(error), status: getRedirectStatusCodeFromError(error) };
    }
    if (isHTTPAccessFallbackError(error)) return { kind: 'http', status: getAccessFallbackHTTPStatus(error) };
    throw error;
  }
}

type Fields = Readonly<Record<string, string | Blob>>;

function formOf(fields: Fields): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  return form;
}

/** changeMemberRole come la chiama React: slug legato con bind, stato precedente, FormData del modulo. */
const changeRole = (actor: SignedMember, shop: TestShop, fields: Fields) =>
  outcomeOf(actionHeaders(actor.cookie), () => changeMemberRole(shop.subdomain, null, formOf(fields)));

/** deactivateMember come la chiama React. */
const deactivate = (actor: SignedMember, shop: TestShop, fields: Fields) =>
  outcomeOf(actionHeaders(actor.cookie), () => deactivateMember(shop.subdomain, null, formOf(fields)));

/** La pagina vera dei membri, chiamata come la chiama Next, con params come Promise. */
const openMembersPage = (actor: SignedMember, shop: TestShop) =>
  outcomeOf(pageHeaders(actor.cookie), () => MembersPage({ params: Promise.resolve({ slug: shop.subdomain }) }));

/** Il contesto del negozio per il membro, da resolveShopAccess con gli header della pagina; il test fallisce se manca. */
async function contextOf(actor: SignedMember, shop: TestShop, options?: ShopAccessOptions): Promise<ShopAccessCtx> {
  const result = await resolveShopAccess(pageHeaders(actor.cookie), shop.subdomain, options);
  expect(result, 'accesso al negozio').toMatchObject({ ok: true });
  if (!result.ok) throw new Error('Accesso al negozio rifiutato.');
  return result.ctx;
}

interface MembershipState {
  id: string;
  role: string;
  active: boolean;
}

/** Tutte le membership del negozio, per id: il confronto prima e dopo prova che non è cambiato nulla. */
async function membershipsOf(shop: TestShop): Promise<MembershipState[]> {
  const result = await owner().query<MembershipState>(
    'SELECT id::text AS id, role, active FROM public.memberships WHERE shop_id = $1::uuid ORDER BY id',
    [shop.id],
  );
  return result.rows;
}

/** Il numero dei titolari attivi del negozio. */
async function activeOwnersOf(shop: TestShop): Promise<number> {
  const result = await owner().query<{ n: number }>(
    "SELECT count(*)::int AS n FROM public.memberships WHERE shop_id = $1::uuid AND role = 'owner' AND active",
    [shop.id],
  );
  return result.rows[0]!.n;
}

/** Le righe member_role_changed e member_deactivated del negozio, nell'ordine. */
const memberChangesOf = (shop: TestShop) => shopAudit(owner(), shop.id, MEMBER_ACTIONS);

/** Le righe access_denied del negozio, nell'ordine. */
const accessDeniedOf = (shop: TestShop) => shopAudit(owner(), shop.id, ['access_denied']);

/**
 * I processi in attesa dietro il pid dato: quelli con un lock di riga non concesso (l'attesa della transazione che
 * tiene la riga, transactionid, o del lock della tupla, tuple) bloccato da lui e, a catena, quelli bloccati da loro
 * (il secondo di due aspetta il lock di tupla del primo, non il pid del proprietario).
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
          `${expected}: le azioni non aspettano il blocco dei titolari attivi (ACC-011).`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
  }
}

/**
 * Esegue `start` mentre il proprietario tiene bloccate (FOR UPDATE, in una transazione aperta) le righe di memberships
 * date; quando dietro la sua transazione sono in attesa esattamente `waiters` processi la annulla, oppure, se è data
 * `change`, la esegue nella stessa transazione e la conferma (COMMIT); poi restituisce il risultato di `start`. Il
 * blocco si toglie anche se l'attesa fallisce, e le azioni partite finiscono prima che l'errore risalga.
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
    // Tolto il blocco, le azioni partite finiscono: nessuna resta a metà dopo la prova, anche se l'attesa è fallita.
    if (settled !== undefined) await settled;
  }
  const result = await settled;
  if (!result.ok) throw result.error;
  return result.value;
}

const isOk = (outcome: Outcome) => outcome.kind === 'value';

describe('pagina dei membri', () => {
  it('ACC-010: membersPageState dà al titolare tutti i membri del negozio, operatori e disattivati compresi, prima gli attivi e poi per nome ed email, con canManage vero; al responsabile lo stesso elenco con canManage falso', async () => {
    const shop = await newShop('elenco');
    const titolare = await newMember(shop, 'elenco-c', 'owner');
    const responsabile = await newMember(shop, 'elenco-d', 'manager', PASSWORD);
    const contabile = await addMember(shop, 'elenco-b', 'accountant');
    // Lo stesso nome del contabile, con un'email che viene dopo la sua (prova-elenco-f-… dopo prova-elenco-b-…).
    const omonimo = await addMember(shop, 'elenco-f', 'accountant');
    const operatore = await addMember(shop, 'elenco-e', 'operator');
    // Il primo per nome, ma disattivato: viene dopo tutti gli attivi.
    const disattivato = await addMember(shop, 'elenco-a', 'manager', { active: false });
    // Un membro di un altro negozio non compare.
    await addMember(await newShop('elenco-altro'), 'elenco-g', 'manager');
    const names: ReadonlyArray<[Member, string]> = [
      [titolare, 'Carla Titolare'],
      [responsabile, 'Dario Responsabile'],
      [contabile, 'Bianca Rossi'],
      [omonimo, 'Bianca Rossi'],
      [operatore, 'Elena Operatrice'],
      [disattivato, 'Anna Disattivata'],
    ];
    for (const [member, name] of names) await renameUser(member.user.id, name);

    const row = (member: Member, name: string, role: TestMembershipRole, active = true) => ({
      membershipId: member.membershipId,
      name,
      email: member.user.email,
      role,
      active,
    });
    const expected = [
      row(contabile, 'Bianca Rossi', 'accountant'),
      row(omonimo, 'Bianca Rossi', 'accountant'),
      row(titolare, 'Carla Titolare', 'owner'),
      row(responsabile, 'Dario Responsabile', 'manager'),
      row(operatore, 'Elena Operatrice', 'operator'),
      row(disattivato, 'Anna Disattivata', 'manager', false),
    ];
    expect(await membersPageState(await contextOf(titolare, shop, VIEW)), 'titolare').toEqual({
      members: expected,
      canManage: true,
    });
    expect(await membersPageState(await contextOf(responsabile, shop, VIEW)), 'responsabile').toEqual({
      members: expected,
      canManage: false,
    });
  });

  it('ACC-010: la pagina vera dei membri si apre per il titolare e per il responsabile senza righe access_denied; il contabile riceve forbidden() (403) e lascia la riga access_denied di members.view', async () => {
    const shop = await newShop('pagina');
    const titolare = await newMember(shop, 'pagina-titolare', 'owner');
    const responsabile = await newMember(shop, 'pagina-responsabile', 'manager', PASSWORD);
    const contabile = await newMember(shop, 'pagina-contabile', 'accountant', PASSWORD);

    expect(await openMembersPage(titolare, shop), 'titolare').toEqual({ kind: 'value', value: expect.anything() });
    expect(await openMembersPage(responsabile, shop), 'responsabile').toEqual({
      kind: 'value',
      value: expect.anything(),
    });
    expect(await accessDeniedOf(shop), 'nessuna riga access_denied per titolare e responsabile').toEqual([]);

    expect(await openMembersPage(contabile, shop), 'contabile').toEqual(FORBIDDEN);
    expect(await accessDeniedOf(shop)).toContainEqual(
      expect.objectContaining({
        action: 'access_denied',
        actor_type: 'user',
        actor_user_id: contabile.user.id,
        object_type: 'permission',
        object_id: 'members.view',
        after: deniedAfter('accountant', 'navigate'),
        ip: PAGE_IP,
        user_agent: USER_AGENT,
      }),
    );
  });
});

describe('azioni dei membri: permessi', () => {
  it('ACC-010: il titolare, con un accesso forte recente, cambia il ruolo di un membro e ne disattiva un altro: esito { ok: true }, refresh() e le righe member_role_changed e member_deactivated con IP e user-agent', async () => {
    const shop = await newShop('azioni');
    const titolare = await newMember(shop, 'azioni-titolare', 'owner');
    const responsabile = await addMember(shop, 'azioni-responsabile', 'manager');
    const contabile = await addMember(shop, 'azioni-contabile', 'accountant');

    expect(await changeRole(titolare, shop, { membershipId: responsabile.membershipId, role: 'accountant' })).toEqual(
      OK,
    );
    expect(cacheMocks.refresh).toHaveBeenCalledTimes(1);
    expect(await membershipOf(owner(), responsabile.membershipId)).toEqual({ role: 'accountant', active: true });

    expect(await deactivate(titolare, shop, { membershipId: contabile.membershipId })).toEqual(OK);
    expect(cacheMocks.refresh).toHaveBeenCalledTimes(2);
    expect(await membershipOf(owner(), contabile.membershipId)).toEqual({ role: 'accountant', active: false });

    const common = { actor_type: 'user', actor_user_id: titolare.user.id, ip: ACTION_IP, user_agent: USER_AGENT };
    expect(await memberChangesOf(shop)).toEqual([
      {
        ...common,
        action: 'member_role_changed',
        object_type: 'membership',
        object_id: responsabile.membershipId,
        before: { role: 'manager' },
        after: { role: 'accountant' },
      },
      {
        ...common,
        action: 'member_deactivated',
        object_type: 'membership',
        object_id: contabile.membershipId,
        before: { active: true },
        after: { active: false },
      },
    ]);
    expect(await accessDeniedOf(shop)).toEqual([]);
  });

  it('ACC-010: responsabile e contabile ricevono forbidden() (403) da changeMemberRole e da deactivateMember, senza modifiche, con la riga access_denied di members.manage e il loro ruolo in after.role', async () => {
    const shop = await newShop('negate');
    await addMember(shop, 'negate-titolare', 'owner');
    const responsabile = await newMember(shop, 'negate-responsabile', 'manager', PASSWORD);
    const contabile = await newMember(shop, 'negate-contabile', 'accountant', PASSWORD);
    const bersaglio = await addMember(shop, 'negate-bersaglio', 'manager');
    const before = await membershipsOf(shop);

    for (const [member, role] of [
      [responsabile, 'manager'],
      [contabile, 'accountant'],
    ] as const) {
      expect(
        await changeRole(member, shop, { membershipId: bersaglio.membershipId, role: 'accountant' }),
        `${role}: cambio di ruolo`,
      ).toEqual(FORBIDDEN);
      expect(
        await deactivate(member, shop, { membershipId: bersaglio.membershipId }),
        `${role}: disattivazione`,
      ).toEqual(FORBIDDEN);
      expect(await accessDeniedOf(shop), `${role}: riga access_denied`).toContainEqual(
        expect.objectContaining({
          action: 'access_denied',
          actor_type: 'user',
          actor_user_id: member.user.id,
          object_type: 'permission',
          object_id: 'members.manage',
          after: deniedAfter(role, 'cors'),
          ip: ACTION_IP,
          user_agent: USER_AGENT,
        }),
      );
    }
    expect(await membershipsOf(shop), 'nessuna membership cambiata').toEqual(before);
    expect(await memberChangesOf(shop)).toEqual([]);
    expect(cacheMocks.refresh).not.toHaveBeenCalled();
  });

  it('ACC-010: chi agisce, declassato dal proprietario dopo aver ottenuto il contesto, riceve dai servizi { ok: false, code: access_denied, role: manager }; disattivato, role null; nessuna modifica e nessuna riga', async () => {
    const shop = await newShop('contesto');
    const titolare = await newMember(shop, 'contesto-titolare', 'owner');
    await addMember(shop, 'contesto-altro', 'owner');
    const bersaglio = await addMember(shop, 'contesto-bersaglio', 'manager');
    const ctx = await contextOf(titolare, shop, MANAGE);
    const meta = memberActionMeta(actionHeaders(titolare.cookie));

    await setMembership(owner(), titolare.membershipId, { role: 'manager' });
    const demoted = await membershipsOf(shop);
    expect(await updateMemberRole(ctx, { membershipId: bersaglio.membershipId, role: 'accountant' }, meta)).toEqual({
      ok: false,
      code: 'access_denied',
      role: 'manager',
    });
    expect(await deactivateMembership(ctx, { membershipId: bersaglio.membershipId }, meta)).toEqual({
      ok: false,
      code: 'access_denied',
      role: 'manager',
    });
    expect(await membershipsOf(shop), 'dopo il declassamento').toEqual(demoted);

    await setMembership(owner(), titolare.membershipId, { role: 'owner', active: false });
    const deactivated = await membershipsOf(shop);
    expect(await updateMemberRole(ctx, { membershipId: bersaglio.membershipId, role: 'accountant' }, meta)).toEqual({
      ok: false,
      code: 'access_denied',
      role: null,
    });
    expect(await deactivateMembership(ctx, { membershipId: bersaglio.membershipId }, meta)).toEqual({
      ok: false,
      code: 'access_denied',
      role: null,
    });
    expect(await membershipsOf(shop), 'dopo la disattivazione').toEqual(deactivated);
    expect(await membershipOf(owner(), bersaglio.membershipId)).toEqual({ role: 'manager', active: true });
    expect(await memberChangesOf(shop)).toEqual([]);
    expect(await accessDeniedOf(shop), 'i servizi non scrivono la riga access_denied').toEqual([]);
  });
});

describe('azioni concorrenti sui titolari', () => {
  it('ACC-011: con la riga di un terzo titolare bloccata dal proprietario, la disattivazione di un titolare aspetta il blocco di tutti i titolari attivi e, tolto il blocco, riesce', async () => {
    const shop = await newShop('blocco-uno');
    const a = await newMember(shop, 'blocco-a', 'owner');
    const b = await addMember(shop, 'blocco-b', 'owner');
    const c = await addMember(shop, 'blocco-c', 'owner');

    const [outcome] = await underOwnerLock([c.membershipId], 1, () =>
      Promise.all([deactivate(a, shop, { membershipId: b.membershipId })]),
    );
    expect(outcome).toEqual(OK);
    expect(await membershipOf(owner(), b.membershipId)).toEqual({ role: 'owner', active: false });
    expect(await activeOwnersOf(shop)).toBe(2);
    expect(await memberChangesOf(shop)).toEqual([
      expect.objectContaining({
        action: 'member_deactivated',
        actor_user_id: a.user.id,
        object_id: b.membershipId,
        before: { active: true },
        after: { active: false },
      }),
    ]);
    expect(cacheMocks.refresh).toHaveBeenCalledTimes(1);
  });

  it('ACC-011: due titolari che si declassano a vicenda nello stesso momento: uno riesce, l’altro, ormai responsabile, riceve forbidden() (403) con la riga access_denied di members.manage e after.role manager; resta un solo titolare attivo e una sola riga member_role_changed', async () => {
    const shop = await newShop('blocco-due');
    const a = await newMember(shop, 'reciproco-a', 'owner');
    const b = await newMember(shop, 'reciproco-b', 'owner');

    const outcomes = await underOwnerLock([a.membershipId, b.membershipId], 2, () =>
      Promise.all([
        changeRole(a, shop, { membershipId: b.membershipId, role: 'manager' }),
        changeRole(b, shop, { membershipId: a.membershipId, role: 'manager' }),
      ]),
    );
    expect(outcomes).toHaveLength(2);
    expect(outcomes).toEqual(expect.arrayContaining([OK, FORBIDDEN]));
    const [winner, loser] = isOk(outcomes[0]) ? [a, b] : [b, a];

    expect(await membershipOf(owner(), winner.membershipId), 'chi ha vinto').toEqual({ role: 'owner', active: true });
    expect(await membershipOf(owner(), loser.membershipId), 'chi è stato declassato').toEqual({
      role: 'manager',
      active: true,
    });
    expect(await activeOwnersOf(shop)).toBe(1);
    expect(await memberChangesOf(shop)).toEqual([
      expect.objectContaining({
        action: 'member_role_changed',
        actor_user_id: winner.user.id,
        object_id: loser.membershipId,
        before: { role: 'owner' },
        after: { role: 'manager' },
      }),
    ]);
    expect(await accessDeniedOf(shop)).toContainEqual(
      expect.objectContaining({
        actor_user_id: loser.user.id,
        object_type: 'permission',
        object_id: 'members.manage',
        after: deniedAfter('manager', 'cors'),
      }),
    );
    expect(cacheMocks.refresh).toHaveBeenCalledTimes(1);
  });

  it('ACC-011: due titolari che si declassano ciascuno da sé nello stesso momento: uno è rimandato a /n/<slug>, l’altro riceve LAST_OWNER; resta un solo titolare attivo, una sola riga member_role_changed e nessuna riga access_denied; poi l’unico titolare che si disattiva o si declassa riceve LAST_OWNER senza scritture', async () => {
    const shop = await newShop('blocco-tre');
    const a = await newMember(shop, 'se-stesso-a', 'owner');
    const b = await newMember(shop, 'se-stesso-b', 'owner');

    const outcomes = await underOwnerLock([a.membershipId, b.membershipId], 2, () =>
      Promise.all([
        changeRole(a, shop, { membershipId: a.membershipId, role: 'manager' }),
        changeRole(b, shop, { membershipId: b.membershipId, role: 'manager' }),
      ]),
    );
    const home = redirectTo(`/n/${shop.subdomain}`);
    expect(outcomes).toHaveLength(2);
    expect(outcomes).toEqual(expect.arrayContaining([home, LAST_OWNER]));
    const [demoted, remaining] = outcomes[0].kind === 'redirect' ? [a, b] : [b, a];

    expect(await membershipOf(owner(), demoted.membershipId)).toEqual({ role: 'manager', active: true });
    expect(await membershipOf(owner(), remaining.membershipId)).toEqual({ role: 'owner', active: true });
    expect(await activeOwnersOf(shop)).toBe(1);
    expect(await memberChangesOf(shop)).toEqual([
      expect.objectContaining({
        action: 'member_role_changed',
        actor_user_id: demoted.user.id,
        object_id: demoted.membershipId,
        before: { role: 'owner' },
        after: { role: 'manager' },
      }),
    ]);
    expect(await accessDeniedOf(shop)).toEqual([]);

    // In sequenza: l'unico titolare attivo non può togliersi.
    const snapshot = await membershipsOf(shop);
    expect(await deactivate(remaining, shop, { membershipId: remaining.membershipId }), 'disattivazione').toEqual(
      LAST_OWNER,
    );
    expect(
      await changeRole(remaining, shop, { membershipId: remaining.membershipId, role: 'accountant' }),
      'declassamento',
    ).toEqual(LAST_OWNER);
    expect(await membershipsOf(shop)).toEqual(snapshot);
    expect(await memberChangesOf(shop)).toHaveLength(1);
    expect(await accessDeniedOf(shop)).toEqual([]);
    expect(cacheMocks.refresh).not.toHaveBeenCalled();
  });

  it('ACC-010 ACC-011: un titolare disattivato dal proprietario mentre la sua azione aspetta il blocco dei titolari riceve forbidden() (403), con la riga access_denied di members.manage e after.role null, senza modifiche', async () => {
    const shop = await newShop('blocco-null');
    const a = await newMember(shop, 'blocco-null-a', 'owner');
    const b = await addMember(shop, 'blocco-null-b', 'owner');
    const bersaglio = await addMember(shop, 'blocco-null-m', 'manager');

    const [outcome] = await underOwnerLock(
      [a.membershipId, b.membershipId],
      1,
      () => Promise.all([changeRole(a, shop, { membershipId: bersaglio.membershipId, role: 'accountant' })]),
      async (client) => {
        const result = await client.query('UPDATE public.memberships SET active = false WHERE id = $1::uuid', [
          a.membershipId,
        ]);
        expect(result.rowCount, 'membership di chi agisce disattivata').toBe(1);
      },
    );
    expect(outcome).toEqual(FORBIDDEN);
    expect(await membershipOf(owner(), bersaglio.membershipId)).toEqual({ role: 'manager', active: true });
    expect(await memberChangesOf(shop)).toEqual([]);
    expect(await accessDeniedOf(shop)).toEqual([
      {
        action: 'access_denied',
        actor_type: 'user',
        actor_user_id: a.user.id,
        object_type: 'permission',
        object_id: 'members.manage',
        before: null,
        after: deniedAfter(null, 'cors'),
        ip: ACTION_IP,
        user_agent: USER_AGENT,
      },
    ]);
    expect(cacheMocks.refresh).not.toHaveBeenCalled();
  });
});

describe('accesso forte recente per le modifiche dei titolari', () => {
  it.each(['passkey', 'password_totp'] as const)(
    'ACC-011: un titolare con una sessione %s di 6 minuti fa riceve RECENT_STRONG_AUTH_REQUIRED, senza scritture, se declassa o disattiva un altro titolare, promuove un responsabile a titolare, si declassa o si disattiva; cambiare un responsabile in contabile riesce',
    async (kind) => {
      const shop = await newShop(kind === 'passkey' ? 'vecchia-pk' : 'vecchia-totp');
      const titolare = await newMember(shop, `vecchia-${kind}`, 'owner', {
        kind,
        authenticatedSecondsAgo: STALE_SECONDS,
      });
      const altro = await addMember(shop, `vecchia-${kind}-altro`, 'owner');
      const responsabile = await addMember(shop, `vecchia-${kind}-resp`, 'manager');
      const before = await membershipsOf(shop);

      const attempts: ReadonlyArray<[string, () => Promise<Outcome>]> = [
        [
          'declassare un altro titolare',
          () => changeRole(titolare, shop, { membershipId: altro.membershipId, role: 'manager' }),
        ],
        ['disattivare un altro titolare', () => deactivate(titolare, shop, { membershipId: altro.membershipId })],
        [
          'promuovere un responsabile a titolare',
          () => changeRole(titolare, shop, { membershipId: responsabile.membershipId, role: 'owner' }),
        ],
        [
          'declassare sé stesso',
          () => changeRole(titolare, shop, { membershipId: titolare.membershipId, role: 'accountant' }),
        ],
        ['disattivare sé stesso', () => deactivate(titolare, shop, { membershipId: titolare.membershipId })],
      ];
      for (const [label, attempt] of attempts) expect(await attempt(), label).toEqual(RECENT_STRONG_AUTH_REQUIRED);
      expect(await membershipsOf(shop), 'nessuna membership cambiata').toEqual(before);
      expect(await memberChangesOf(shop)).toEqual([]);
      expect(cacheMocks.refresh).not.toHaveBeenCalled();

      expect(
        await changeRole(titolare, shop, { membershipId: responsabile.membershipId, role: 'accountant' }),
        'da responsabile a contabile',
      ).toEqual(OK);
      expect(await membershipOf(owner(), responsabile.membershipId)).toEqual({ role: 'accountant', active: true });
      expect(await memberChangesOf(shop)).toEqual([
        expect.objectContaining({
          action: 'member_role_changed',
          actor_user_id: titolare.user.id,
          object_id: responsabile.membershipId,
          before: { role: 'manager' },
          after: { role: 'accountant' },
        }),
      ]);
    },
  );

  it.each(['passkey', 'password_totp'] as const)(
    'ACC-011: il solo titolare, con una sessione %s recente, promuove un responsabile a titolare: { ok: true }, refresh(), due titolari attivi e la riga member_role_changed da manager a owner con IP e user-agent',
    async (kind) => {
      const shop = await newShop(kind === 'passkey' ? 'promo-pk' : 'promo-totp');
      const titolare = await newMember(shop, `promo-${kind}`, 'owner', { kind, authenticatedSecondsAgo: 0 });
      const responsabile = await addMember(shop, `promo-${kind}-resp`, 'manager');

      expect(await changeRole(titolare, shop, { membershipId: responsabile.membershipId, role: 'owner' })).toEqual(OK);
      expect(cacheMocks.refresh).toHaveBeenCalledTimes(1);
      expect(await membershipOf(owner(), responsabile.membershipId)).toEqual({ role: 'owner', active: true });
      expect(await activeOwnersOf(shop)).toBe(2);
      expect(await memberChangesOf(shop)).toEqual([
        {
          action: 'member_role_changed',
          actor_type: 'user',
          actor_user_id: titolare.user.id,
          object_type: 'membership',
          object_id: responsabile.membershipId,
          before: { role: 'manager' },
          after: { role: 'owner' },
          ip: ACTION_IP,
          user_agent: USER_AGENT,
        },
      ]);
      expect(await accessDeniedOf(shop)).toEqual([]);
    },
  );

  it('ACC-011: un amministratore della piattaforma titolare del negozio riceve RECENT_STRONG_AUTH_REQUIRED con una sessione password_totp recente, e con una passkey recente declassa un altro titolare', async () => {
    const shop = await newShop('admin-piatt');
    const amministratore = await newMember(shop, 'admin-piattaforma', 'owner');
    await makePlatformAdmin(owner(), amministratore.user.id);
    const altro = await addMember(shop, 'admin-piattaforma-altro', 'owner');

    expect(await changeRole(amministratore, shop, { membershipId: altro.membershipId, role: 'manager' })).toEqual(
      RECENT_STRONG_AUTH_REQUIRED,
    );
    expect(await membershipOf(owner(), altro.membershipId)).toEqual({ role: 'owner', active: true });
    expect(await memberChangesOf(shop)).toEqual([]);

    await changeSession(owner(), amministratore.cookie, { kind: 'passkey', authenticatedSecondsAgo: 0 });
    expect(await changeRole(amministratore, shop, { membershipId: altro.membershipId, role: 'manager' })).toEqual(OK);
    expect(await membershipOf(owner(), altro.membershipId)).toEqual({ role: 'manager', active: true });
    expect(await memberChangesOf(shop)).toEqual([
      expect.objectContaining({
        action: 'member_role_changed',
        actor_user_id: amministratore.user.id,
        object_id: altro.membershipId,
        before: { role: 'owner' },
        after: { role: 'manager' },
      }),
    ]);
  });

  it('ACC-003 ACC-011: un titolare con una sessione password è rimandato da changeMemberRole e da deactivateMember a /attiva-accesso?next=/n/<slug>, senza modifiche', async () => {
    const shop = await newShop('password');
    const titolare = await newMember(shop, 'password-titolare', 'owner', PASSWORD);
    const altro = await addMember(shop, 'password-altro', 'owner');
    const responsabile = await addMember(shop, 'password-resp', 'manager');
    const before = await membershipsOf(shop);
    const activation = redirectTo(`/attiva-accesso?next=${encodeURIComponent(`/n/${shop.subdomain}`)}`);

    expect(
      await changeRole(titolare, shop, { membershipId: responsabile.membershipId, role: 'accountant' }),
      'responsabile in contabile',
    ).toEqual(activation);
    expect(
      await changeRole(titolare, shop, { membershipId: altro.membershipId, role: 'manager' }),
      'declassamento di un titolare',
    ).toEqual(activation);
    expect(await deactivate(titolare, shop, { membershipId: responsabile.membershipId }), 'disattivazione').toEqual(
      activation,
    );
    expect(await membershipsOf(shop)).toEqual(before);
    expect(await memberChangesOf(shop)).toEqual([]);
    expect(cacheMocks.refresh).not.toHaveBeenCalled();
  });
});

describe('input del client', () => {
  it('NEG-007: l’id di una membership di un altro negozio dà MEMBER_NOT_FOUND al cambio di ruolo e alla disattivazione, senza scritture in nessuno dei due negozi', async () => {
    const shop = await newShop('input-a');
    const other = await newShop('input-b');
    const titolare = await newMember(shop, 'input-titolare', 'owner');
    await addMember(other, 'input-estraneo-tit', 'owner');
    const estraneo = await addMember(other, 'input-estraneo', 'manager');
    const beforeShop = await membershipsOf(shop);
    const beforeOther = await membershipsOf(other);

    expect(
      await changeRole(titolare, shop, { membershipId: estraneo.membershipId, role: 'accountant' }),
      'cambio di ruolo',
    ).toEqual(MEMBER_NOT_FOUND);
    expect(await deactivate(titolare, shop, { membershipId: estraneo.membershipId }), 'disattivazione').toEqual(
      MEMBER_NOT_FOUND,
    );
    expect(await membershipsOf(shop), 'negozio di chi agisce').toEqual(beforeShop);
    expect(await membershipsOf(other), 'altro negozio').toEqual(beforeOther);
    expect(await memberChangesOf(shop)).toEqual([]);
    expect(await shopAudit(owner(), other.id, [...MEMBER_ACTIONS, 'access_denied']), 'altro negozio').toEqual([]);
    expect(cacheMocks.refresh).not.toHaveBeenCalled();
  });

  it('ACC-010: un ruolo operator, sconosciuto o dato come file, un ruolo mancante nel cambio di ruolo e un id di membership mancante o che non è un UUID in minuscolo danno INVALID_INPUT, senza scritture', async () => {
    const shop = await newShop('input-dati');
    const titolare = await newMember(shop, 'dati-titolare', 'owner');
    const responsabile = await addMember(shop, 'dati-resp', 'manager');
    const id = responsabile.membershipId;
    const before = await membershipsOf(shop);

    const attempts: ReadonlyArray<[string, () => Promise<Outcome>]> = [
      ['ruolo operator', () => changeRole(titolare, shop, { membershipId: id, role: 'operator' })],
      ['ruolo sconosciuto', () => changeRole(titolare, shop, { membershipId: id, role: 'superuser' })],
      [
        'ruolo dato come file',
        () => changeRole(titolare, shop, { membershipId: id, role: new File(['accountant'], 'ruolo.txt') }),
      ],
      ['ruolo mancante', () => changeRole(titolare, shop, { membershipId: id })],
      ['id che non è un UUID', () => changeRole(titolare, shop, { membershipId: 'non-un-uuid', role: 'accountant' })],
      ['id in maiuscolo', () => changeRole(titolare, shop, { membershipId: id.toUpperCase(), role: 'accountant' })],
      ['id mancante', () => changeRole(titolare, shop, { role: 'accountant' })],
      ['disattivazione con un id che non è un UUID', () => deactivate(titolare, shop, { membershipId: 'non-un-uuid' })],
      ['disattivazione con un id in maiuscolo', () => deactivate(titolare, shop, { membershipId: id.toUpperCase() })],
      ['disattivazione senza id', () => deactivate(titolare, shop, {})],
    ];
    for (const [label, attempt] of attempts) expect(await attempt(), label).toEqual(INVALID_INPUT);
    expect(await membershipsOf(shop)).toEqual(before);
    expect(await memberChangesOf(shop)).toEqual([]);
    expect(cacheMocks.refresh).not.toHaveBeenCalled();
  });

  it('ACC-010: il cambio di ruolo di un membro disattivato dà MEMBER_NOT_FOUND, senza scritture', async () => {
    const shop = await newShop('input-spento');
    const titolare = await newMember(shop, 'spento-titolare', 'owner');
    const disattivato = await addMember(shop, 'spento-membro', 'manager', { active: false });

    expect(await changeRole(titolare, shop, { membershipId: disattivato.membershipId, role: 'accountant' })).toEqual(
      MEMBER_NOT_FOUND,
    );
    expect(await membershipOf(owner(), disattivato.membershipId)).toEqual({ role: 'manager', active: false });
    expect(await memberChangesOf(shop)).toEqual([]);
    expect(cacheMocks.refresh).not.toHaveBeenCalled();
  });

  it('ACC-010: la doppia disattivazione dello stesso membro riesce due volte e lascia una sola riga member_deactivated', async () => {
    const shop = await newShop('input-doppia');
    const titolare = await newMember(shop, 'doppia-titolare', 'owner');
    const contabile = await addMember(shop, 'doppia-contabile', 'accountant');

    expect(await deactivate(titolare, shop, { membershipId: contabile.membershipId }), 'prima').toEqual(OK);
    expect(await deactivate(titolare, shop, { membershipId: contabile.membershipId }), 'seconda').toEqual(OK);
    expect(await membershipOf(owner(), contabile.membershipId)).toEqual({ role: 'accountant', active: false });
    expect(await memberChangesOf(shop)).toEqual([
      expect.objectContaining({ action: 'member_deactivated', object_id: contabile.membershipId }),
    ]);
  });

  it('ACC-010: il cambio verso lo stesso ruolo riesce senza scritture e senza righe di registro', async () => {
    const shop = await newShop('input-uguale');
    const titolare = await newMember(shop, 'uguale-titolare', 'owner');
    const responsabile = await addMember(shop, 'uguale-resp', 'manager');
    const altro = await addMember(shop, 'uguale-altro', 'owner');

    expect(
      await changeRole(titolare, shop, { membershipId: responsabile.membershipId, role: 'manager' }),
      'responsabile',
    ).toEqual(OK);
    expect(await changeRole(titolare, shop, { membershipId: altro.membershipId, role: 'owner' }), 'titolare').toEqual(
      OK,
    );
    expect(await membershipOf(owner(), responsabile.membershipId)).toEqual({ role: 'manager', active: true });
    expect(await membershipOf(owner(), altro.membershipId)).toEqual({ role: 'owner', active: true });
    expect(await memberChangesOf(shop)).toEqual([]);
  });

  it('ACC-010: la disattivazione di sé stessi, con un altro titolare attivo, rimanda a /n e scrive una riga member_deactivated', async () => {
    const shop = await newShop('input-via');
    const titolare = await newMember(shop, 'via-titolare', 'owner');
    await addMember(shop, 'via-altro', 'owner');

    expect(await deactivate(titolare, shop, { membershipId: titolare.membershipId })).toEqual(redirectTo('/n'));
    expect(await membershipOf(owner(), titolare.membershipId)).toEqual({ role: 'owner', active: false });
    expect(await memberChangesOf(shop)).toEqual([
      expect.objectContaining({
        action: 'member_deactivated',
        actor_user_id: titolare.user.id,
        object_type: 'membership',
        object_id: titolare.membershipId,
        before: { active: true },
        after: { active: false },
      }),
    ]);
    expect(await accessDeniedOf(shop)).toEqual([]);
  });

  it('ACC-010: il declassamento di sé stessi, con un altro titolare attivo, rimanda a /n/<slug>, scrive una riga member_role_changed e nessuna riga access_denied', async () => {
    const shop = await newShop('input-giu');
    const titolare = await newMember(shop, 'giu-titolare', 'owner');
    await addMember(shop, 'giu-altro', 'owner');

    expect(await changeRole(titolare, shop, { membershipId: titolare.membershipId, role: 'accountant' })).toEqual(
      redirectTo(`/n/${shop.subdomain}`),
    );
    expect(await membershipOf(owner(), titolare.membershipId)).toEqual({ role: 'accountant', active: true });
    expect(await memberChangesOf(shop)).toEqual([
      expect.objectContaining({
        action: 'member_role_changed',
        actor_user_id: titolare.user.id,
        object_type: 'membership',
        object_id: titolare.membershipId,
        before: { role: 'owner' },
        after: { role: 'accountant' },
      }),
    ]);
    expect(await accessDeniedOf(shop)).toEqual([]);
  });
});

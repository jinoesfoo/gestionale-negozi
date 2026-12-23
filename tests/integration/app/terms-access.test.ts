import { randomUUID } from 'node:crypto';
import { getRedirectStatusCodeFromError, getURLFromRedirectError } from 'next/dist/client/components/redirect';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import {
  getAccessFallbackHTTPStatus,
  isHTTPAccessFallbackError,
} from 'next/dist/client/components/http-access-fallback/http-access-fallback';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { acceptTerms } from '@/app/x-gestione/[slug]/condizioni/actions';
import TermsPage from '@/app/x-gestione/[slug]/condizioni/page';
import { platform } from '@/config/platform';
import { TERMS } from '@/config/terms';
import { requireShopAccess, resolveShopAccess, type ShopAccessOptions } from '@/server/auth/access';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { bodyOf, changeSession, deleteQueuedEmails, signIn } from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { insertSubscriptionRow } from '../../fixtures/shop-billing';
import {
  addShopMember,
  createTestShop,
  deleteTestShops,
  setMembership,
  shopAudit,
  type TestShop,
} from '../../fixtures/shops';

// Il controllo delle condizioni accettate in requireShopAccess, la pagina /n/<slug>/condizioni e la sua azione di
// accettazione, sul database vero (08 OPS-048; 03 §requireShopAccess, passo 4, e ACC-010 `terms.accept`; 02
// §Instradamento, punto 7; 05 BIL-003; OPS-T11, note del piano e piano rivisto del 23/12/2026).
// Regola (scritta in modo identico in 08 OPS-048 e in 03): il negozio è sbloccato se la versione corrente di
// src/config/terms.ts è stata accettata da almeno una membership che è OGGI owner e attiva nel negozio. Ordine del passo
// 4: ACC-003, stato closed, condizioni, matrice ACC-010. Senza accettazione: resolveShopAccess → { ok: false, denial:
// 'terms_required' } per ogni ruolo, senza riga access_denied; le route rispondono 403 TERMS_REQUIRED; le pagine
// reindirizzano (307) a /n/<slug>/condizioni. Il controllo non vale per i negozi closed (resta raggiungibile
// l'esportazione con allowClosed) e si salta con allowTermsPending, che lascia in vigore ACC-003, closed e la matrice.
// Pagina /n/<slug>/condizioni (requireShopAccess(slug, { allowTermsPending: true })), disegnata con
// renderToStaticMarkup:
// - titolare, condizioni da accettare: <h1> con TERMS.title, la versione, il titolo di ogni sezione, il fornitore (nome
//   e partita IVA di platform.invoicing.issuer), i collegamenti alle tre pagine pubbliche del sito del prodotto
//   (http://localhost:3000/condizioni, /privacy e /sub-responsabili con PUBLIC_BASE_DOMAIN=localhost), una casella per
//   clausola (name="clause", value = id, con il testo della clausola) e il pulsante «Accetta le condizioni»; con un
//   cliente Stripe del negozio anche il pulsante «Disdici o gestisci il pagamento» (portale, BIL-003), senza no;
// - responsabile e contabile: «Chiedi al titolare di accettare le nuove condizioni», i collegamenti, nessuna casella né
//   pulsante di accettazione o del portale;
// - condizioni già accettate: «Le condizioni del servizio in vigore sono già state accettate» e il collegamento a
//   /n/<slug>, senza caselle.
// Azione acceptTerms(slug, stato, FormData) (condizioni/actions.ts, 'use server', legata allo slug con bind e usata con
// useActionState): requireShopAccess(slug, { action: 'terms.accept', allowTermsPending: true }) per prima cosa
// (responsabile e contabile: forbidden() con la riga access_denied, object_id 'terms.accept', nulla scritto); poi le
// caselle `clause` con checkTermsAcceptance (mancanti o sconosciute: { ok: false, code: 'TERMS_REQUIRED', message },
// nulla scritto); poi, in una withShop, la riga di terms_acceptances (versione corrente, clausole nell'ordine di TERMS,
// ip dal primo indirizzo di x-forwarded-for) e la riga terms_accepted del registro (object_type 'terms', object_id la
// versione, after { version, clauses }), come l'invito; infine redirect 307 a /n/<slug>.
// next/headers e next/cache sono sostituiti come in shop-access.test.ts e billing-pages.test.ts. Negozi propri con
// sottodominio casuale, cancellati alla fine con membership, accettazioni e registro. In fase test il rifiuto, l'opzione,
// la pagina e l'azione non esistono: il file fallisce al caricamento.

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

const cacheMocks = vi.hoisted(() => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('next/cache', () => ({ refresh: cacheMocks.refresh, revalidatePath: cacheMocks.revalidatePath }));

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const createdShopIds: string[] = [];

const PAGE_IP = '198.51.100.41';
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const OLD_VERSION = `${TERMS.version}-vecchia`;
const PRODUCT_LINKS = [
  'http://localhost:3000/condizioni',
  'http://localhost:3000/privacy',
  'http://localhost:3000/sub-responsabili',
];

beforeAll(() => {
  vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
  vi.stubEnv('PUBLIC_BASE_DOMAIN', 'localhost');
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  vi.unstubAllEnvs();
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

async function newShop(label: string, options: { status?: 'trial' | 'closed' } = {}): Promise<TestShop> {
  const shop = await createTestShop(owner(), label, options);
  createdShopIds.push(shop.id);
  return shop;
}

type Role = 'owner' | 'manager' | 'accountant';

interface Member {
  user: TestUser;
  cookie: string;
  membershipId: string;
}

/**
 * Un utente nuovo con una membership attiva del ruolo dato, SENZA accettazione delle condizioni (le scrive accept), e
 * una sessione di app: passkey per il titolare (ACC-003), password per gli altri, salvo `kind`.
 */
async function member(
  shop: TestShop,
  label: string,
  role: Role,
  kind: 'password' | 'passkey' = role === 'owner' ? 'passkey' : 'password',
): Promise<Member> {
  const user = await createTestUser(owner(), `ops-t11-${label}`);
  createdUsers.push(user);
  const membershipId = await addShopMember(owner(), shop.id, user.id, role);
  const { cookie } = await signIn(user);
  if (kind !== 'password') await changeSession(owner(), cookie, { kind, authenticatedSecondsAgo: 0 });
  return { user, cookie, membershipId };
}

/** Un'accettazione della versione data, con tutte le clausole, scritta dal proprietario. */
async function accept(shop: TestShop, who: Member, version: string = TERMS.version): Promise<void> {
  await owner().query(
    `INSERT INTO public.terms_acceptances (shop_id, user_id, version, clauses) VALUES ($1::uuid, $2, $3, $4::jsonb)`,
    [shop.id, who.user.id, version, JSON.stringify(TERMS.clauses.map((clause) => clause.id))],
  );
}

interface AcceptanceRow {
  user_id: string;
  version: string;
  clauses: unknown;
  ip: string | null;
}

async function acceptances(shop: TestShop): Promise<AcceptanceRow[]> {
  const result = await owner().query<AcceptanceRow>(
    `SELECT user_id, version, clauses, host(ip) AS ip FROM public.terms_acceptances WHERE shop_id = $1::uuid
     ORDER BY accepted_at, id`,
    [shop.id],
  );
  return result.rows;
}

function requestHeaders(cookie: string): Headers {
  return new Headers({
    host: APP_HOST,
    cookie,
    'user-agent': USER_AGENT,
    'x-forwarded-for': PAGE_IP,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'cors',
  });
}

function resolve(slug: string, who: Member, options?: ShopAccessOptions) {
  return resolveShopAccess(requestHeaders(who.cookie), slug, options);
}

/** La route di prova, nella forma delle route del gestionale. */
async function routeOutcome(
  shop: TestShop,
  who: Member,
  options: ShopAccessOptions = {},
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const request = new Request(`http://${APP_HOST}/n/${shop.subdomain}/api/prova`, {
    headers: requestHeaders(who.cookie),
  });
  const access = await requireShopAccess(shop.subdomain, options, request);
  const response = access instanceof Response ? access : Response.json({ ok: true, role: access.role });
  return { status: response.status, body: await bodyOf(response) };
}

type Outcome<T> =
  { kind: 'ok'; value: T } | { kind: 'redirect'; url: string; status: number } | { kind: 'http'; status: number };

/** Esegue la funzione dentro la richiesta del membro e legge redirect(), notFound() e forbidden() di Next. */
async function outcomeOf<T>(who: Member, run: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { kind: 'ok', value: await requestStore.run(requestHeaders(who.cookie), run) };
  } catch (error) {
    if (isRedirectError(error)) {
      return { kind: 'redirect', url: getURLFromRedirectError(error), status: getRedirectStatusCodeFromError(error) };
    }
    if (isHTTPAccessFallbackError(error)) return { kind: 'http', status: getAccessFallbackHTTPStatus(error) };
    throw error;
  }
}

/** Una pagina di prova del gestionale: requireShopAccess con le opzioni date, poi il ruolo. */
const testPage = (shop: TestShop, who: Member, options?: ShopAccessOptions) =>
  outcomeOf(who, async () => (await requireShopAccess(shop.subdomain, options)).role);

/** La pagina vera delle condizioni, disegnata. */
const termsPage = (shop: TestShop, who: Member) =>
  outcomeOf(who, async () =>
    renderToStaticMarkup(await TermsPage({ params: Promise.resolve({ slug: shop.subdomain }) })),
  );

/** L'azione vera di accettazione, come la chiama React: slug legato, stato precedente, FormData del modulo. */
function acceptAs(shop: TestShop, who: Member, clauses: readonly string[]) {
  const form = new FormData();
  for (const clause of clauses) form.append('clause', clause);
  return outcomeOf(who, () => acceptTerms.bind(null, shop.subdomain)(undefined as never, form));
}

const ALL_CLAUSES = TERMS.clauses.map((clause) => clause.id);

/** Il testo visibile dell'HTML: senza tag, con le entità più comuni decodificate e gli spazi compattati. */
function visibleText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

const compact = (text: string) => text.replace(/\s+/g, ' ').trim();

const issuer = platform.invoicing.issuer;
const ISSUER_NAME = issuer.companyName ?? `${issuer.firstName ?? ''} ${issuer.lastName ?? ''}`.trim();

const TERMS_REQUIRED_ROUTE = {
  status: 403,
  body: { code: 'TERMS_REQUIRED', message: expect.stringMatching(/\S/) },
};
const denied = (denial: string) => ({ ok: false, denial });

describe('requireShopAccess: il blocco del negozio senza le condizioni accettate', () => {
  it('OPS-048: senza nessuna accettazione della versione corrente, titolare, responsabile e contabile ricevono terms_required, la route 403 TERMS_REQUIRED e la pagina il redirect 307 a /n/<slug>/condizioni', async () => {
    const shop = await newShop('t11-blocco');
    const members = {
      owner: await member(shop, 'blo-tit', 'owner'),
      manager: await member(shop, 'blo-resp', 'manager'),
      accountant: await member(shop, 'blo-cont', 'accountant'),
    };
    for (const [role, who] of Object.entries(members)) {
      expect(await resolve(shop.subdomain, who), role).toEqual(denied('terms_required'));
      expect(await routeOutcome(shop, who), role).toEqual(TERMS_REQUIRED_ROUTE);
      expect(await testPage(shop, who), role).toEqual({
        kind: 'redirect',
        url: `/n/${shop.subdomain}/condizioni`,
        status: 307,
      });
    }
    expect(await shopAudit(owner(), shop.id, ['access_denied'])).toEqual([]);
  });

  it('OPS-048: un titolare che ha accettato solo una versione precedente non sblocca il negozio (un cambio di version in terms.ts richiede di nuovo l’accettazione)', async () => {
    const shop = await newShop('t11-vecchia');
    const titolare = await member(shop, 'vec-tit', 'owner');
    const responsabile = await member(shop, 'vec-resp', 'manager');
    await accept(shop, titolare, OLD_VERSION);
    expect(await resolve(shop.subdomain, titolare)).toEqual(denied('terms_required'));
    expect(await resolve(shop.subdomain, responsabile)).toEqual(denied('terms_required'));
  });

  it('OPS-048: l’accettazione della versione corrente di un solo titolare sblocca il negozio per tutti, anche per un secondo titolare che non ha accettato', async () => {
    const shop = await newShop('t11-sblocco');
    const primo = await member(shop, 'sbl-tit1', 'owner');
    const secondo = await member(shop, 'sbl-tit2', 'owner');
    const responsabile = await member(shop, 'sbl-resp', 'manager');
    const contabile = await member(shop, 'sbl-cont', 'accountant');
    await accept(shop, primo);
    for (const [who, role] of [
      [primo, 'owner'],
      [secondo, 'owner'],
      [responsabile, 'manager'],
      [contabile, 'accountant'],
    ] as const) {
      expect(await resolve(shop.subdomain, who), role).toEqual({ ok: true, ctx: expect.objectContaining({ role }) });
    }
    expect(await routeOutcome(shop, responsabile)).toEqual({ status: 200, body: { ok: true, role: 'manager' } });
  });

  it.each([
    ['declassato a responsabile', { role: 'manager' as const }],
    ['disattivato', { active: false }],
  ])(
    'OPS-048: se l’unico titolare che ha accettato viene %s, il negozio torna bloccato per gli altri membri',
    async (_label, change) => {
      const shop = await newShop('t11-perso');
      const titolare = await member(shop, `per-tit-${randomUUID().slice(0, 4)}`, 'owner');
      const altro = await member(shop, `per-tit2-${randomUUID().slice(0, 4)}`, 'owner');
      const contabile = await member(shop, `per-cont-${randomUUID().slice(0, 4)}`, 'accountant');
      await accept(shop, titolare);
      expect(await resolve(shop.subdomain, contabile)).toEqual({ ok: true, ctx: expect.objectContaining({}) });
      await setMembership(owner(), titolare.membershipId, change);
      expect(await resolve(shop.subdomain, contabile)).toEqual(denied('terms_required'));
      expect(await resolve(shop.subdomain, altro)).toEqual(denied('terms_required'));
    },
  );

  it('OPS-048 ACC-010: le condizioni vengono prima della matrice: su un negozio bloccato il contabile con billing.view riceve terms_required, non access_denied, e nessuna riga access_denied', async () => {
    const shop = await newShop('t11-ordine');
    const contabile = await member(shop, 'ord-cont', 'accountant');
    await member(shop, 'ord-tit', 'owner');
    expect(await resolve(shop.subdomain, contabile, { action: 'billing.view' })).toEqual(denied('terms_required'));
    expect(await routeOutcome(shop, contabile, { action: 'billing.view' })).toEqual(TERMS_REQUIRED_ROUTE);
    expect(await shopAudit(owner(), shop.id, ['access_denied'])).toEqual([]);
  });

  it('OPS-048 ACC-003: ACC-003 viene prima delle condizioni: un titolare con una sessione password riceve strong_auth_required', async () => {
    const shop = await newShop('t11-acc003');
    const titolare = await member(shop, 'a3-tit', 'owner', 'password');
    expect(await resolve(shop.subdomain, titolare)).toEqual(denied('strong_auth_required'));
  });

  it('OPS-048 02§Instradamento: un negozio closed senza accettazione: senza allowClosed shop_closed (redirect a /chiuso), con allowClosed e data.export il titolare entra, senza TERMS_REQUIRED', async () => {
    const shop = await newShop('t11-chiuso', { status: 'closed' });
    const titolare = await member(shop, 'chi-tit', 'owner');
    const contabile = await member(shop, 'chi-cont', 'accountant');
    expect(await resolve(shop.subdomain, titolare)).toEqual(denied('shop_closed'));
    expect(await testPage(shop, titolare)).toEqual({
      kind: 'redirect',
      url: `/n/${shop.subdomain}/chiuso`,
      status: 307,
    });
    for (const who of [titolare, contabile]) {
      expect(await resolve(shop.subdomain, who, { allowClosed: true, action: 'data.export' })).toEqual({
        ok: true,
        ctx: expect.objectContaining({ shopId: shop.id }),
      });
      expect((await routeOutcome(shop, who, { allowClosed: true, action: 'data.export' })).status).toBe(200);
    }
  });

  it('OPS-048: allowTermsPending salta solo le condizioni: sul negozio bloccato ogni ruolo entra; con terms.accept responsabile e contabile ricevono access_denied con la riga, il titolare entra', async () => {
    const shop = await newShop('t11-pending');
    const titolare = await member(shop, 'pen-tit', 'owner');
    const responsabile = await member(shop, 'pen-resp', 'manager');
    const contabile = await member(shop, 'pen-cont', 'accountant');
    for (const [who, role] of [
      [titolare, 'owner'],
      [responsabile, 'manager'],
      [contabile, 'accountant'],
    ] as const) {
      expect(await resolve(shop.subdomain, who, { allowTermsPending: true }), role).toEqual({
        ok: true,
        ctx: expect.objectContaining({ role }),
      });
    }
    const options = { action: 'terms.accept', allowTermsPending: true } as const;
    expect(await resolve(shop.subdomain, titolare, options)).toEqual({
      ok: true,
      ctx: expect.objectContaining({ role: 'owner' }),
    });
    expect(await resolve(shop.subdomain, responsabile, options)).toEqual(denied('access_denied'));
    expect(await resolve(shop.subdomain, contabile, options)).toEqual(denied('access_denied'));
    const rows = await shopAudit(owner(), shop.id, ['access_denied']);
    expect(rows.map((row) => [row.actor_user_id, row.object_id])).toEqual([
      [responsabile.user.id, 'terms.accept'],
      [contabile.user.id, 'terms.accept'],
    ]);
  });

  it('OPS-048: allowTermsPending non salta ACC-003 né lo stato closed', async () => {
    const aperto = await newShop('t11-pen-a3');
    const debole = await member(aperto, 'pa3-tit', 'owner', 'password');
    expect(await resolve(aperto.subdomain, debole, { allowTermsPending: true })).toEqual(
      denied('strong_auth_required'),
    );
    const chiuso = await newShop('t11-pen-chi', { status: 'closed' });
    const titolare = await member(chiuso, 'pch-tit', 'owner');
    expect(await resolve(chiuso.subdomain, titolare, { allowTermsPending: true })).toEqual(denied('shop_closed'));
  });
});

describe('/n/<slug>/condizioni: la pagina', () => {
  it('OPS-048 OPS-047: al titolare con le condizioni da accettare mostra testo, versione, sezioni, fornitore, collegamenti alle pagine pubbliche, una casella per clausola e «Accetta le condizioni», senza il portale se il negozio non ha un cliente Stripe', async () => {
    const shop = await newShop('t11-pag-tit');
    const titolare = await member(shop, 'pag-tit', 'owner');
    const outcome = await termsPage(shop, titolare);
    expect(outcome.kind).toBe('ok');
    const html = outcome.kind === 'ok' ? outcome.value : '';
    const text = visibleText(html);
    expect(html).toMatch(new RegExp(`<h1[^>]*>${escapeRegExp(TERMS.title)}</h1>`));
    expect(text).toContain(TERMS.version);
    for (const section of TERMS.sections) expect(text, section.title).toContain(compact(section.title));
    expect(text).toContain(ISSUER_NAME);
    expect(text).toContain(issuer.vatNumber);
    for (const link of PRODUCT_LINKS) expect(html, link).toContain(`href="${link}"`);
    for (const clause of TERMS.clauses) {
      expect(html, clause.id).toMatch(
        new RegExp(`<input[^>]*type="checkbox"[^>]*name="clause"[^>]*value="${escapeRegExp(clause.id)}"`),
      );
      expect(text, clause.id).toContain(compact(clause.text));
    }
    expect(text).toContain('Accetta le condizioni');
    expect(text).not.toContain('Disdici o gestisci il pagamento');
  });

  it('BIL-003 OPS-048: con un cliente Stripe del negozio il titolare vede anche «Disdici o gestisci il pagamento» (il portale resta aperto senza accettazione)', async () => {
    const shop = await newShop('t11-pag-port');
    const titolare = await member(shop, 'pport-tit', 'owner');
    await insertSubscriptionRow(owner(), shop.id, { customerId: `cus_ops_t11_${randomUUID().slice(0, 8)}` });
    const outcome = await termsPage(shop, titolare);
    expect(outcome.kind).toBe('ok');
    expect(visibleText(outcome.kind === 'ok' ? outcome.value : '')).toContain('Disdici o gestisci il pagamento');
  });

  it.each(['manager', 'accountant'] as const)(
    'OPS-048: a %s mostra «Chiedi al titolare di accettare le nuove condizioni» e i collegamenti, senza caselle, senza accettazione e senza portale',
    async (role) => {
      const shop = await newShop('t11-pag-alt');
      await member(shop, `palt-tit-${role}`, 'owner');
      const who = await member(shop, `palt-${role}`, role);
      await insertSubscriptionRow(owner(), shop.id, { customerId: `cus_ops_t11_${randomUUID().slice(0, 8)}` });
      const outcome = await termsPage(shop, who);
      expect(outcome.kind).toBe('ok');
      const html = outcome.kind === 'ok' ? outcome.value : '';
      const text = visibleText(html);
      expect(text).toContain('Chiedi al titolare di accettare le nuove condizioni');
      for (const link of PRODUCT_LINKS) expect(html, link).toContain(`href="${link}"`);
      expect(html).not.toMatch(/type="checkbox"/);
      expect(text).not.toContain('Accetta le condizioni');
      expect(text).not.toContain('Disdici o gestisci il pagamento');
    },
  );

  it('OPS-048: con le condizioni già accettate la pagina lo dice e porta al gestionale, senza caselle', async () => {
    const shop = await newShop('t11-pag-gia');
    const titolare = await member(shop, 'pgia-tit', 'owner');
    await accept(shop, titolare);
    const outcome = await termsPage(shop, titolare);
    expect(outcome.kind).toBe('ok');
    const html = outcome.kind === 'ok' ? outcome.value : '';
    expect(visibleText(html)).toContain('Le condizioni del servizio in vigore sono già state accettate');
    expect(html).toContain(`href="/n/${shop.subdomain}"`);
    expect(html).not.toMatch(/type="checkbox"/);
  });
});

describe('/n/<slug>/condizioni: l’azione di accettazione', () => {
  it('OPS-048: il titolare accetta con tutte le clausole: riga di terms_acceptances con versione, clausole e IP, riga terms_accepted nel registro, redirect 307 a /n/<slug>, e il negozio è sbloccato per gli altri ruoli', async () => {
    const shop = await newShop('t11-acc-ok');
    const titolare = await member(shop, 'aok-tit', 'owner');
    const responsabile = await member(shop, 'aok-resp', 'manager');
    expect(await resolve(shop.subdomain, responsabile)).toEqual(denied('terms_required'));

    expect(await acceptAs(shop, titolare, [...ALL_CLAUSES].reverse())).toEqual({
      kind: 'redirect',
      url: `/n/${shop.subdomain}`,
      status: 307,
    });
    expect(await acceptances(shop)).toEqual([
      { user_id: titolare.user.id, version: TERMS.version, clauses: ALL_CLAUSES, ip: PAGE_IP },
    ]);
    const audit = await shopAudit(owner(), shop.id, ['terms_accepted']);
    expect(audit).toEqual([
      expect.objectContaining({
        actor_type: 'user',
        actor_user_id: titolare.user.id,
        object_type: 'terms',
        object_id: TERMS.version,
        after: { version: TERMS.version, clauses: ALL_CLAUSES },
        ip: PAGE_IP,
      }),
    ]);
    expect(await resolve(shop.subdomain, responsabile)).toEqual({
      ok: true,
      ctx: expect.objectContaining({ role: 'manager' }),
    });
  });

  it('OPS-048: senza tutte le clausole, o con una clausola sconosciuta, l’azione risponde TERMS_REQUIRED con un messaggio e non scrive nulla', async () => {
    const shop = await newShop('t11-acc-man');
    const titolare = await member(shop, 'aman-tit', 'owner');
    for (const clauses of [ALL_CLAUSES.slice(1), [], [...ALL_CLAUSES, 'clausola-inventata']]) {
      expect(await acceptAs(shop, titolare, clauses), clauses.join(',')).toEqual({
        kind: 'ok',
        value: { ok: false, code: 'TERMS_REQUIRED', message: expect.stringMatching(/\S/) },
      });
    }
    expect(await acceptances(shop)).toEqual([]);
    expect(await shopAudit(owner(), shop.id, ['terms_accepted'])).toEqual([]);
  });

  it.each(['manager', 'accountant'] as const)(
    'OPS-048 ACC-010: %s che chiama l’azione riceve forbidden() (403) con la riga access_denied di terms.accept, senza righe in terms_acceptances',
    async (role) => {
      const shop = await newShop('t11-acc-no');
      await member(shop, `ano-tit-${role}`, 'owner');
      const who = await member(shop, `ano-${role}`, role);
      expect(await acceptAs(shop, who, ALL_CLAUSES)).toEqual({ kind: 'http', status: 403 });
      expect(await acceptances(shop)).toEqual([]);
      const rows = await shopAudit(owner(), shop.id, ['access_denied']);
      expect(rows).toEqual([
        expect.objectContaining({ actor_user_id: who.user.id, object_type: 'permission', object_id: 'terms.accept' }),
      ]);
      expect(await resolve(shop.subdomain, who)).toEqual(denied('terms_required'));
    },
  );
});

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Il controllo d'accesso al gestionale di un negozio (03 §requireShopAccess, ACC-003, ACC-007, ACC-010; 02 NEG-007 e
// §Instradamento, punto 7; 07 ADM-013; 08 OPS-020; ACC-T05, note (2) e (3) del piano). Ogni pagina, route e azione
// server sotto src/app/x-gestione/[slug]/ chiama requireShopAccess da sé (il layout non è un confine di sicurezza: lo
// controlla tests/architecture/access-boundary.test.ts).
// - resolveShopAccess(headers, slug, options) esegue i passi e restituisce { ok: true, ctx } oppure { ok: false,
//   denial }, senza mai lanciare le funzioni di Next: (1) slug nel formato di NEG-001 e host di app, altrimenti
//   not_found; (2) una sessione valida di app (readAppSession), altrimenti unauthenticated; (3) in una sola withUser
//   shops_for_user() e la ricerca del negozio fra le membership attive, senza operator (decideShopAccess), poi, trovato
//   il negozio, shop_touch_activity; prima nessuna query con il contesto del negozio; (4) dopo il commit, nell'ordine,
//   ACC-003, lo stato closed (senza allowClosed), le condizioni del servizio e la matrice di ACC-010 (solo con action),
//   con la riga access_denied scritta in una withShop a sé.
// - Le condizioni (08 OPS-048; OPS-T11, note del piano): decideShopAccess non le conosce. Se la sua decisione è riuscita
//   oppure è access_denied della matrice (cioè ACC-003 e closed sono passati), il negozio non è closed e non c'è
//   allowTermsPending, una withShop a sé legge ownerAcceptedTerms con la versione corrente di src/config/terms.ts:
//   senza accettazione il rifiuto è terms_required, senza riga access_denied e senza guardare la matrice.
//   allowTermsPending (solo la pagina delle condizioni con la sua azione e la route del portale di Stripe, test di
//   architettura) salta solo questo controllo, e non si combina con allowClosed.
// - requireShopAccess(slug, options) per pagine e azioni server: legge gli header di next/headers e traduce il rifiuto
//   con throwDenial (con loginNext nel next del login, OPS-T08); requireShopAccess(slug, options, request) per i route
//   handler: restituisce il contesto oppure la Response del rifiuto (`if (access instanceof Response) return access;`).
// - Una sola tabella dei rifiuti (DENIALS) per denialResponse (route), denialApiError (endpoint di Better Auth,
//   ACC-T06) e throwDenial (pagine e azioni): fuori da questo file nessuno switch sui rifiuti.
// allowClosed lo passano solo le pagine e le route dell'esportazione e della pagina di chiusura (test di architettura).
import { TERMS } from '@/config/terms';
import { APIError, isAPIError } from 'better-auth/api';
import { sql } from 'drizzle-orm';
import { headers as requestHeaders } from 'next/headers';
import { forbidden, notFound, redirect } from 'next/navigation';
import { audit } from '@/server/audit';
import { ownerAcceptedTerms } from '@/server/db/billing-checkout';
import { type ShopCtx, withShop, withUser } from '@/server/db/context';
import { validIp } from '@/server/db/platform-audit';
import { getAuth } from './auth';
import { authHostKind, loginHosts } from './host-endpoints';
import { can, isShopRole, type ShopAction, type ShopRole } from './permissions';
import { requestMeta } from './request-meta';
import { checkSessionPolicy, enforceSessionPolicy } from './session-policy';

/** I rifiuti di requireShopAccess. */
export type ShopDenial =
  'not_found' | 'unauthenticated' | 'strong_auth_required' | 'shop_closed' | 'terms_required' | 'access_denied';

/** Le opzioni di requireShopAccess: sempre scritte come oggetto letterale (test di architettura). */
export interface ShopAccessOptions {
  /** L'azione di ACC-010 da controllare (passo 4, la matrice). */
  action?: ShopAction;
  /** Ammette un negozio closed: solo la pagina di chiusura e l'esportazione (02 §Instradamento, punto 7). */
  allowClosed?: boolean;
  /**
   * Salta il controllo delle condizioni accettate (08 OPS-048): solo la pagina /n/<slug>/condizioni con la sua azione e
   * la route del portale di Stripe (05 BIL-003). Non si combina con allowClosed.
   */
  allowTermsPending?: boolean;
  /**
   * La pagina del negozio a cui il login e l'attivazione riportano, aggiunta a /n/<slug> nel next (solo pagine; 03, nota
   * (2) di ACC-T05, corretta; 08, note del piano di OPS-T08, decisione 11): il collegamento dell'email «esportazione
   * pronta» porta a /n/<slug>/esporta anche dopo l'accesso. Solo come letterale di LOGIN_NEXT_PAGES (test di architettura).
   */
  loginNext?: ShopLoginNext;
}

/** Le pagine ammesse come loginNext (OPS-T08, decisione 11). */
export const LOGIN_NEXT_PAGES = ['/esporta', '/registro'] as const;
export type ShopLoginNext = (typeof LOGIN_NEXT_PAGES)[number];

/** Una riga di shops_for_user(). */
export type ShopForUserRow = {
  shop_id: string;
  name: string;
  subdomain: string;
  role: string;
  status: string;
};

/** Il negozio trovato fra le membership attive dell'utente. */
export interface MemberShop {
  shopId: string;
  name: string;
  subdomain: string;
  role: ShopRole;
  status: string;
}

export type ShopAccessDecision =
  | { ok: true; shop: MemberShop }
  | { ok: false; denial: 'not_found' }
  | { ok: false; denial: 'strong_auth_required' | 'shop_closed' | 'access_denied'; shop: MemberShop };

export interface ShopAccessInput {
  rows: readonly ShopForUserRow[];
  slug: string;
  sessionKind: string;
  action?: ShopAction | undefined;
  allowClosed?: boolean | undefined;
}

/** Il contesto restituito: lo ShopCtx di withShop (che ignora i campi in più) con il ruolo, il negozio e la sessione. */
export interface ShopAccessCtx extends ShopCtx {
  userId: string;
  actor: 'user';
  readOnly: false;
  role: ShopRole;
  shop: { name: string; subdomain: string; status: string };
  /** Il metodo e l'ora dell'accesso: servono alla regola sui titolari (checkOwnerChange). */
  session: { kind: string; authenticatedAt: Date };
}

export type ShopAccessResult = { ok: true; ctx: ShopAccessCtx } | { ok: false; denial: ShopDenial };

/** NEG-001: [a-z0-9-]{3,40}, senza trattino iniziale o finale; lo stesso vincolo CHECK di shops.subdomain. */
const SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

/** Vero se il valore è una stringa nel formato degli slug dei negozi (NEG-001). */
export function isShopSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG.test(value);
}

const isStrongSession = (kind: string) => kind === 'passkey' || kind === 'password_totp';

/**
 * Passi 3 e 4, funzione pura: il negozio con subdomain === slug fra le righe con un ruolo di SHOP_ROLES (operator no),
 * altrimenti not_found; poi ACC-003 (titolare in almeno una delle righe, anche di un negozio closed, con una sessione
 * né passkey né password_totp), lo stato closed senza allowClosed e la matrice (solo con action).
 */
export function decideShopAccess({
  rows,
  slug,
  sessionKind,
  action,
  allowClosed,
}: ShopAccessInput): ShopAccessDecision {
  const memberRows = rows.filter((row) => isShopRole(row.role));
  const found = typeof slug === 'string' ? memberRows.find((row) => row.subdomain === slug) : undefined;
  if (found === undefined) return { ok: false, denial: 'not_found' };
  const shop: MemberShop = {
    shopId: found.shop_id,
    name: found.name,
    subdomain: found.subdomain,
    role: found.role as ShopRole,
    status: found.status,
  };
  if (!isStrongSession(sessionKind) && memberRows.some((row) => row.role === 'owner')) {
    return { ok: false, denial: 'strong_auth_required', shop };
  }
  if (shop.status === 'closed' && allowClosed !== true) return { ok: false, denial: 'shop_closed', shop };
  if (action !== undefined && !can(shop.role, action)) return { ok: false, denial: 'access_denied', shop };
  return { ok: true, shop };
}

// --- La tabella dei rifiuti ---

interface DenialEntry {
  status: number;
  code: string;
  message: string;
}

const NOT_FOUND: DenialEntry = { status: 404, code: 'NOT_FOUND', message: 'Negozio non trovato.' };

/** Codice, stato e messaggio di ogni rifiuto, per le route; unauthenticated vale come un negozio non trovato. */
const DENIALS: Readonly<Record<ShopDenial, DenialEntry>> = {
  not_found: NOT_FOUND,
  unauthenticated: NOT_FOUND,
  strong_auth_required: {
    status: 403,
    code: 'STRONG_AUTH_REQUIRED',
    message: "Per entrare come titolare serve l'accesso con la passkey o con l'app di autenticazione.",
  },
  shop_closed: {
    status: 410,
    code: 'SHOP_CLOSED',
    message: "Il negozio è chiuso: resta disponibile solo l'esportazione dei dati.",
  },
  terms_required: {
    status: 403,
    code: 'TERMS_REQUIRED',
    message: 'Prima di continuare un titolare del negozio deve accettare le condizioni del servizio in vigore.',
  },
  access_denied: { status: 403, code: 'ACCESS_DENIED', message: 'Il tuo ruolo non permette questa operazione.' },
};

/** Negli endpoint di Better Auth unauthenticated è il 401 degli altri endpoint senza sessione. */
const API_UNAUTHENTICATED: DenialEntry = { status: 401, code: 'UNAUTHORIZED', message: 'Accedi per continuare.' };

/** Lo stato HTTP come lo nomina better-call. */
const API_STATUS = { 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 410: 'GONE' } as const;

/** La risposta di un route handler per il rifiuto: lo stato e { code, message }. */
export function denialResponse(denial: ShopDenial): Response {
  const { status, code, message } = DENIALS[denial];
  return Response.json({ code, message }, { status });
}

/** L'APIError di un endpoint di Better Auth per il rifiuto (ACC-T06): come la route, tranne unauthenticated (401). */
export function denialApiError(denial: ShopDenial): APIError {
  const { status, code, message } = denial === 'unauthenticated' ? API_UNAUTHENTICATED : DENIALS[denial];
  return new APIError(API_STATUS[status as keyof typeof API_STATUS], { code, message });
}

/**
 * Il rifiuto per pagine e azioni server, con le funzioni di next/navigation: notFound() (404), il rimando al login o
 * all'attivazione con next = /n/<slug> (seguito da loginNext, se è una delle pagine ammesse), il rimando alla pagina
 * di chiusura, il rimando alla pagina delle condizioni (per ogni ruolo: la pagina dice a ciascuno cosa fare),
 * forbidden() (403).
 */
export function throwDenial(denial: ShopDenial, slug: string, loginNext?: ShopLoginNext): never {
  const page = loginNext !== undefined && LOGIN_NEXT_PAGES.includes(loginNext) ? loginNext : '';
  const next = encodeURIComponent(`/n/${slug}${page}`);
  if (denial === 'not_found') notFound();
  if (denial === 'unauthenticated') redirect(`/accedi?next=${next}`);
  if (denial === 'strong_auth_required') redirect(`/attiva-accesso?next=${next}`);
  if (denial === 'shop_closed') redirect(`/n/${slug}/chiuso`);
  if (denial === 'terms_required') redirect(`/n/${slug}/condizioni`);
  forbidden();
}

// --- Host e sessione di app ---

/** PUBLIC_BASE_DOMAIN in minuscolo, letto quando serve. */
function baseDomain(): string {
  const value = process.env.PUBLIC_BASE_DOMAIN;
  if (value === undefined || value === '') throw new Error('Manca PUBLIC_BASE_DOMAIN.');
  return value.toLowerCase();
}

/** Vero se l'header Host è quello di app (con la porta 3000 in sviluppo). */
export function isAppHost(host: string | null): boolean {
  return host !== null && authHostKind(host, baseDomain()) === 'app';
}

/** Vero se l'header Host è quello del pannello, admin (con la porta 3000 in sviluppo; ADM-T01). */
export function isAdminHost(host: string | null): boolean {
  return host !== null && authHostKind(host, baseDomain()) === 'admin';
}

/** Perché manca una sessione valida: requireShopAccess non lo distingue, requireAdmin (ADM-T01) sì. */
export type AppSessionAbsence = 'none' | 'foreign' | 'expired' | 'enrollment';

/** La sessione valida: passkeyId è la passkey del login con passkey (03 §Better Auth), null negli altri casi. */
export type AppSessionResult =
  | { ok: true; userId: string; kind: string; authenticatedAt: Date; passkeyId: string | null }
  | { ok: false; reason: AppSessionAbsence };

/** L'host di login della sessione attesa: app per il gestionale e il selettore, admin per il pannello (ADM-T01). */
export type SessionHost = 'app' | 'admin';

/** I campi della sessione di sessionPolicy che servono qui. */
interface PolicyFields {
  token: string;
  kind?: string | null;
  originHost?: string | null;
  passkeyId?: string | null;
  rememberMe?: boolean | null;
  authenticatedAt?: Date | string | null;
  lastActivityAt?: Date | string | null;
}

const toDate = (value: Date | string | null | undefined) => new Date(value ?? Number.NaN);

/** Il motivo dell'assenza per un rifiuto dell'hook di sessionPolicy, oppure null se l'errore va rilanciato. */
function absenceOf(error: unknown): AppSessionAbsence | null {
  if (!isAPIError(error)) return null;
  const code = (error.body as { code?: unknown } | undefined)?.code;
  if (error.statusCode === 401) {
    return code === 'FOREIGN_HOST_SESSION' ? 'foreign' : code === 'SESSION_EXPIRED' ? 'expired' : 'none';
  }
  if (error.statusCode === 403 && code === 'ENROLLMENT_SESSION') return 'enrollment';
  return null;
}

/** La sessione letta da Better Auth: l'hook di sessionPolicy rifiuta con 401 una sessione estranea o scaduta. */
async function loadSession(headers: Headers) {
  try {
    return { found: await getAuth().api.getSession({ headers }), absence: null };
  } catch (error) {
    const absence = absenceOf(error);
    if (absence === null) throw error;
    return { found: null, absence };
  }
}

/**
 * La sessione valida della richiesta nata sull'host atteso (passo 1 di §requireShopAccess, r. 113; da ADM-T01 anche
 * passo 2 di requireAdmin, nota (7) del piano): auth.api.getSession, senza disableRefresh, dove il 401 dell'hook e il
 * 403 ENROLLMENT_SESSION valgono come sessione assente e ogni altro errore risale; poi originHost uguale all'host
 * atteso, kind diverso da enrollment e checkSessionPolicy: una sessione scaduta si revoca con enforceSessionPolicy. Con
 * una sessione valida non si scrive nulla: lastActivityAt l'ha già aggiornata l'hook. L'host della richiesta lo
 * controlla chi chiama, prima.
 */
export async function readHostSession(headers: Headers, expected: SessionHost): Promise<AppSessionResult> {
  const { found, absence } = await loadSession(headers);
  if (found === null) return { ok: false, reason: absence ?? 'none' };
  const session = found.session as typeof found.session & PolicyFields;
  if (session.originHost?.toLowerCase() !== loginHosts(baseDomain())[expected]) return { ok: false, reason: 'foreign' };
  const kind = session.kind ?? '';
  if (kind === 'enrollment') return { ok: false, reason: 'enrollment' };
  const policy = {
    kind,
    rememberMe: session.rememberMe === true,
    authenticatedAt: toDate(session.authenticatedAt),
    lastActivityAt: toDate(session.lastActivityAt),
  };
  if (checkSessionPolicy(policy, new Date()).outcome === 'expired') {
    await enforceSessionPolicy({ ...policy, token: session.token });
    return { ok: false, reason: 'expired' };
  }
  return {
    ok: true,
    userId: found.user.id,
    kind,
    authenticatedAt: policy.authenticatedAt,
    passkeyId: session.passkeyId ?? null,
  };
}

/** La sessione valida di app (requireShopAccess e il selettore /n): readHostSession con l'host di app. */
export function readAppSession(headers: Headers): Promise<AppSessionResult> {
  return readHostSession(headers, 'app');
}

// --- Registro ---

const SEC_FETCH_SITES = new Set(['cross-site', 'same-site', 'same-origin', 'none']);
const SEC_FETCH_MODES = new Set(['navigate', 'no-cors', 'cors', 'same-origin', 'websocket']);

/** I dati della richiesta per le righe di registro del gestionale: IP valido, user-agent e i due sec-fetch-* noti. */
export interface AccessAuditMeta {
  ip: string | null;
  userAgent: string | null;
  secFetchSite: string | null;
  secFetchMode: string | null;
}

function knownValue(value: string | null, known: ReadonlySet<string>): string | null {
  return value !== null && known.has(value) ? value : null;
}

/**
 * IP (il primo di X-Forwarded-For, se è un indirizzo valido), user-agent e sec-fetch-site e sec-fetch-mode solo con un
 * valore dell'elenco noto: una navigazione partita da un altro sito può far nascere una riga a nome di chi la subisce,
 * e il registro lo mostra.
 */
export function accessAuditMeta(headers: Headers): AccessAuditMeta {
  const meta = requestMeta({ headers });
  return {
    ip: validIp(meta.ip),
    userAgent: meta.userAgent,
    secFetchSite: knownValue(headers.get('sec-fetch-site'), SEC_FETCH_SITES),
    secFetchMode: knownValue(headers.get('sec-fetch-mode'), SEC_FETCH_MODES),
  };
}

export interface AccessDeniedEntry {
  objectType: string;
  objectId: string;
  /** Il ruolo da scrivere al posto di ctx.role; null per una membership non più attiva. */
  role?: string | null;
}

/**
 * Scrive la riga access_denied del negozio, in una withShop a sé: after { role, secFetchSite, secFetchMode }, IP e
 * user-agent. Un errore della scrittura risale e la richiesta non prosegue (OPS-020). La usano il passo 4 e le azioni
 * dei membri (ACC-011); da MOD-T03 i wrapper dei moduli.
 */
export async function recordAccessDenied(
  ctx: ShopAccessCtx,
  headers: Headers,
  entry: AccessDeniedEntry,
): Promise<void> {
  const { ip, userAgent, secFetchSite, secFetchMode } = accessAuditMeta(headers);
  const role = entry.role === undefined ? ctx.role : entry.role;
  await withShop(ctx, (tx) =>
    audit(tx, {
      actorType: 'user',
      action: 'access_denied',
      objectType: entry.objectType,
      objectId: entry.objectId,
      after: { role, secFetchSite, secFetchMode },
      ip,
      userAgent,
    }),
  );
}

// --- Il nucleo ---

/** Il contesto del negozio trovato per la sessione valida. */
function shopContext(
  shop: MemberShop,
  session: { userId: string; kind: string; authenticatedAt: Date },
): ShopAccessCtx {
  return {
    shopId: shop.shopId,
    userId: session.userId,
    actor: 'user',
    readOnly: false,
    role: shop.role,
    shop: { name: shop.name, subdomain: shop.subdomain, status: shop.status },
    session: { kind: session.kind, authenticatedAt: session.authenticatedAt },
  };
}

/**
 * Le condizioni del passo 4 (08 OPS-048): vero per un negozio closed (resta solo l'esportazione) e con
 * allowTermsPending; altrimenti, in una withShop di sola lettura, se un titolare attivo ha accettato la versione corrente.
 */
async function termsSatisfied(
  shop: MemberShop,
  session: { userId: string; kind: string; authenticatedAt: Date },
  options: ShopAccessOptions,
): Promise<boolean> {
  if (shop.status === 'closed' || options.allowTermsPending === true) return true;
  const ctx = { ...shopContext(shop, session), readOnly: true };
  return withShop(ctx, (tx) => ownerAcceptedTerms(tx, shop.shopId, TERMS.version));
}

/** I passi di §requireShopAccess sugli header dati (nota (3) del piano); non lancia mai le funzioni di Next. */
export async function resolveShopAccess(
  headers: Headers,
  slug: string,
  options: ShopAccessOptions = {},
): Promise<ShopAccessResult> {
  if (options.allowTermsPending === true && options.allowClosed === true) {
    throw new Error('allowTermsPending e allowClosed non si usano insieme (03 §requireShopAccess).');
  }
  if (!isShopSlug(slug) || !isAppHost(headers.get('host'))) return { ok: false, denial: 'not_found' };
  const current = await readAppSession(headers);
  if (!current.ok) return { ok: false, denial: 'unauthenticated' };
  const decision = await withUser(current.userId, async (tx) => {
    const rows = await tx.execute<ShopForUserRow>(
      sql`SELECT shop_id::text AS shop_id, name, subdomain, role, status FROM public.shops_for_user()`,
    );
    const decided = decideShopAccess({
      rows: rows.rows,
      slug,
      sessionKind: current.kind,
      action: options.action,
      allowClosed: options.allowClosed,
    });
    // Il tocco avviene a ogni negozio trovato, anche se il passo 4 poi rifiuta (ADM-013).
    if ('shop' in decided) {
      await tx.execute(sql`SELECT public.shop_touch_activity(${decided.shop.shopId}::uuid)`);
    }
    return decided;
  });
  if (!decision.ok && decision.denial === 'not_found') return { ok: false, denial: 'not_found' };
  // Le condizioni dopo ACC-003 e closed, prima della matrice: anche un access_denied passa di qui.
  if (
    (decision.ok || decision.denial === 'access_denied') &&
    !(await termsSatisfied(decision.shop, current, options))
  ) {
    return { ok: false, denial: 'terms_required' };
  }
  if (decision.ok) return { ok: true, ctx: shopContext(decision.shop, current) };
  if (decision.denial === 'access_denied' && options.action !== undefined) {
    await recordAccessDenied(shopContext(decision.shop, current), headers, {
      objectType: 'permission',
      objectId: options.action,
    });
  }
  return { ok: false, denial: decision.denial };
}

/** Pagine e azioni server: il contesto, oppure il rifiuto lanciato con le funzioni di next/navigation. */
export async function requireShopAccess(slug: string, options?: ShopAccessOptions): Promise<ShopAccessCtx>;
/** Route handler: il contesto, oppure la Response del rifiuto. */
export async function requireShopAccess(
  slug: string,
  options: ShopAccessOptions,
  request: Request,
): Promise<ShopAccessCtx | Response>;
export async function requireShopAccess(
  slug: string,
  options: ShopAccessOptions = {},
  request?: Request,
): Promise<ShopAccessCtx | Response> {
  if (request !== undefined) {
    const result = await resolveShopAccess(request.headers, slug, options);
    return result.ok ? result.ctx : denialResponse(result.denial);
  }
  const result = await resolveShopAccess(await requestHeaders(), slug, options);
  if (!result.ok) throwDenial(result.denial, slug, options.loginNext);
  return result.ctx;
}

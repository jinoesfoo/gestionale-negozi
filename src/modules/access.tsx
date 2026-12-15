// Il controllo dei moduli per pagine, route e azioni del gestionale (04 MOD-003…MOD-006 e §Funzioni; MOD-T03, note
// (3), (4) e (5) del piano). Solo server.
// - moduleState(ctx, code) e hasModule(ctx, code): lo stato del modulo nel negozio del contesto di requireShopAccess.
//   Le righe di shop_modules del negozio si leggono con una sola query in una withShop in sola lettura, una volta per
//   contesto: una WeakMap con chiave il contesto conserva la promessa (cache() di React non ricorda nulla nei route
//   handler e nelle azioni server). `now` è l'ora dell'app al momento del calcolo.
// - requireModule(ctx, code, { write }): lo stato; con write e il modulo non scrivibile lancia ModuleInactiveError.
// - moduleRoute, moduleAction e modulePage: i wrapper dei punti d'ingresso di un modulo. Ordine comune:
//   requireShopAccess senza opzioni, poi il ruolo in manifest.roles (altrimenti la riga access_denied del modulo e il
//   rifiuto access_denied), poi lo stato del modulo. Il manifest si cerca quando il wrapper si crea: un codice che non
//   è nel registro lancia già al caricamento del file. moduleRoute e moduleAction catturano solo ModuleInactiveError,
//   lanciato da un requireModule con write dentro l'handler o l'azione, e lo trasformano nel rifiuto MODULE_INACTIVE
//   (403 nella route, esito nell'azione: 04 §Funzioni); ogni altro errore, compresi redirect, notFound e forbidden di
//   Next, risale così com'è.
// Il test di architettura (tests/architecture/access-boundary.test.ts) ammette i tre wrapper nei file di
// src/app/x-gestione/[slug]/ solo importati da qui, con un codice del registro scritto come letterale e la funzione
// scritta lì.
import { eq } from 'drizzle-orm';
import { headers as requestHeaders } from 'next/headers';
import type { ReactNode } from 'react';
import {
  denialResponse,
  recordAccessDenied,
  requireShopAccess,
  type ShopAccessCtx,
  throwDenial,
} from '@/server/auth/access';
import { can } from '@/server/auth/permissions';
import { billingNoticeFor } from '@/server/billing/shop-pages';
import { withShop } from '@/server/db/context';
import { shopModules } from '@/server/db/schema';
import { BillingNoticeBanner } from '@/app/x-gestione/[slug]/billing-notice';
import { ModuleInactive } from './module-inactive';
import { MODULES } from './registry';
import { type ModuleRow, type ModuleState, moduleStateOf } from './state';
import type { ModuleManifest } from './types';

export type { ModuleState } from './state';

// --- Lettura dello stato ---

/** Le righe di shop_modules del negozio, una promessa per contesto. */
const shopRows = new WeakMap<ShopAccessCtx, Promise<readonly ModuleRow[]>>();

/** Il manifest del codice; un codice che non è nel registro è un errore di programmazione. */
function manifestOf(code: string): ModuleManifest {
  const manifest = MODULES.find((entry) => entry.code === code);
  if (manifest === undefined) throw new Error(`Il modulo ${code} non è nel registro dei moduli.`);
  return manifest;
}

/** Tutte le righe di shop_modules del negozio, in una withShop in sola lettura. */
function readShopRows(ctx: ShopAccessCtx): Promise<readonly ModuleRow[]> {
  return withShop({ ...ctx, readOnly: true }, (tx) =>
    tx
      .select({
        moduleCode: shopModules.moduleCode,
        source: shopModules.source,
        startsAt: shopModules.startsAt,
        endsAt: shopModules.endsAt,
      })
      .from(shopModules)
      .where(eq(shopModules.shopId, ctx.shopId)),
  );
}

/** Le righe del negozio del contesto, lette una volta; una lettura fallita non resta nella cache. */
function rowsOf(ctx: ShopAccessCtx): Promise<readonly ModuleRow[]> {
  const cached = shopRows.get(ctx);
  if (cached !== undefined) return cached;
  const rows = readShopRows(ctx);
  shopRows.set(ctx, rows);
  rows.catch(() => {
    if (shopRows.get(ctx) === rows) shopRows.delete(ctx);
  });
  return rows;
}

/** Lo stato del modulo nel negozio del contesto: attivo, scrivibile, attivo almeno una volta. */
export async function moduleState(ctx: ShopAccessCtx, code: string): Promise<ModuleState> {
  manifestOf(code);
  const rows = await rowsOf(ctx);
  const own = rows.filter((row) => row.moduleCode === code);
  return moduleStateOf(own, ctx.shop.status, new Date());
}

/** Vero se il modulo è attivo nel negozio del contesto (MOD-002, MOD-006). */
export async function hasModule(ctx: ShopAccessCtx, code: string): Promise<boolean> {
  return (await moduleState(ctx, code)).active;
}

/** Lanciato da requireModule con `write` quando il modulo non è scrivibile. */
export class ModuleInactiveError extends Error {
  readonly code = 'MODULE_INACTIVE';

  constructor(
    readonly moduleCode: string,
    readonly state: ModuleState,
  ) {
    super(inactiveMessage(state));
    this.name = 'ModuleInactiveError';
  }
}

/**
 * Lo stato del modulo; con `write: true` e il modulo non scrivibile lancia ModuleInactiveError. Senza `write` non lancia
 * mai, perché i dati di un modulo non attivo restano leggibili (MOD-004, MOD-005).
 */
export async function requireModule(
  ctx: ShopAccessCtx,
  code: string,
  options: { write?: boolean } = {},
): Promise<ModuleState> {
  const state = await moduleState(ctx, code);
  if (options.write === true && !state.writable) throw new ModuleInactiveError(code, state);
  return state;
}

// --- Rifiuti ---

/**
 * Il messaggio di una scrittura rifiutata, con cosa è successo e cosa fare (00 §7): il modulo non è attivo, oppure il
 * negozio è sospeso per un pagamento non riuscito (MOD-006, BIL-011).
 */
function inactiveMessage(state: ModuleState): string {
  return state.active
    ? 'Il negozio è sospeso per un pagamento non riuscito: in questo modulo i dati si possono solo consultare. ' +
        'Il titolare del negozio può regolare il pagamento dalla pagina Abbonamento.'
    : 'Il modulo non è attivo in questo negozio: i dati si possono solo consultare. ' +
        'Il titolare del negozio può attivarlo dalla pagina Abbonamento.';
}

/** Il rifiuto MODULE_INACTIVE di un errore lanciato dall'handler o dall'azione; ogni altro errore si rilancia. */
function inactiveStateOf(error: unknown): ModuleState {
  if (error instanceof ModuleInactiveError) return error.state;
  throw error;
}

/** L'esito di un'azione rifiutata perché il modulo non è scrivibile. */
export interface ModuleInactiveResult {
  ok: false;
  code: 'MODULE_INACTIVE';
  message: string;
}

function inactiveResult(state: ModuleState): ModuleInactiveResult {
  return { ok: false, code: 'MODULE_INACTIVE', message: inactiveMessage(state) };
}

/** La risposta di una route per una scrittura rifiutata: 403 { code, message }, come denialResponse. */
function inactiveResponse(state: ModuleState): Response {
  return Response.json({ code: 'MODULE_INACTIVE', message: inactiveMessage(state) }, { status: 403 });
}

/** Vero se il ruolo del contesto è fra quelli del manifest. */
function roleAllowed(manifest: ModuleManifest, ctx: ShopAccessCtx): boolean {
  return manifest.roles.includes(ctx.role);
}

/** La riga access_denied del negozio per il modulo (MOD-003). */
function recordModuleDenied(ctx: ShopAccessCtx, headers: Headers, code: string): Promise<void> {
  return recordAccessDenied(ctx, headers, { objectType: 'module', objectId: code });
}

// --- Wrapper ---

/** I parametri di percorso di un punto d'ingresso del gestionale: almeno lo slug del negozio. */
export type ShopParams = { slug: string };

/** I parametri di ricerca di una pagina, come li passa Next.js. */
export type PageSearchParams = Record<string, string | string[] | undefined>;

/** Quello che ricevono l'handler di una route e la pagina di un modulo, oltre alla richiesta. */
export interface ModuleEntry<P extends ShopParams> {
  ctx: ShopAccessCtx;
  module: ModuleState;
  params: P;
}

/** Ogni metodo diverso da GET, HEAD e OPTIONS è una scrittura. */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * La route di un modulo. Un ruolo fuori da `roles` riceve 403 ACCESS_DENIED; una scrittura con il modulo non scrivibile
 * 403 MODULE_INACTIVE; poi l'handler, con il contesto, lo stato del modulo e i parametri. Un ModuleInactiveError
 * lanciato dall'handler diventa anche lui 403 MODULE_INACTIVE.
 */
export function moduleRoute<P extends ShopParams = ShopParams>(
  code: string,
  handler: (request: Request, entry: ModuleEntry<P>) => Promise<Response>,
): (request: Request, context: { params: Promise<P> }) => Promise<Response> {
  const manifest = manifestOf(code);
  return async (request, context) => {
    const params = await context.params;
    const access = await requireShopAccess(params.slug, {}, request);
    if (access instanceof Response) return access;
    if (!roleAllowed(manifest, access)) {
      await recordModuleDenied(access, request.headers, code);
      return denialResponse('access_denied');
    }
    const state = await requireModule(access, code);
    if (!READ_METHODS.has(request.method.toUpperCase()) && !state.writable) return inactiveResponse(state);
    try {
      return await handler(request, { ctx: access, module: state, params });
    } catch (error) {
      return inactiveResponse(inactiveStateOf(error));
    }
  };
}

/**
 * L'azione server di un modulo, con lo slug come primo argomento (lo lega la pagina con bind). Un ruolo fuori da
 * `roles` riceve forbidden() dopo la riga access_denied; con il modulo non scrivibile l'azione non si esegue e l'esito
 * è MODULE_INACTIVE, un valore che la pagina mostra; poi l'azione, con il contesto. Un ModuleInactiveError lanciato
 * dall'azione dà lo stesso esito.
 */
export function moduleAction<A extends unknown[], R>(
  code: string,
  action: (ctx: ShopAccessCtx, ...args: A) => Promise<R>,
): (slug: string, ...args: A) => Promise<R | ModuleInactiveResult> {
  const manifest = manifestOf(code);
  return async (slug, ...args) => {
    const ctx = await requireShopAccess(slug);
    if (!roleAllowed(manifest, ctx)) {
      await recordModuleDenied(ctx, await requestHeaders(), code);
      throwDenial('access_denied', ctx.shop.subdomain);
    }
    const state = await requireModule(ctx, code);
    if (!state.writable) return inactiveResult(state);
    try {
      return await action(ctx, ...args);
    } catch (error) {
      return inactiveResult(inactiveStateOf(error));
    }
  };
}

/**
 * La pagina di un modulo. Un ruolo fuori da `roles` riceve forbidden() dopo la riga access_denied. Con il modulo non
 * attivo disegna in alto la pagina «modulo non attivo» (MOD-004) e sotto la pagina del modulo, che riceve lo stato e
 * mostra i dati in sola lettura. La pagina del modulo è attesa qui: l'albero restituito non ha componenti asincroni.
 */
export function modulePage<P extends ShopParams = ShopParams>(
  code: string,
  page: (entry: ModuleEntry<P> & { searchParams: PageSearchParams }) => Promise<ReactNode>,
): (props: { params: Promise<P>; searchParams: Promise<PageSearchParams> }) => Promise<ReactNode> {
  const manifest = manifestOf(code);
  return async function ModulePage({ params: paramsPromise, searchParams: searchParamsPromise }) {
    const params = await paramsPromise;
    const ctx = await requireShopAccess(params.slug);
    if (!roleAllowed(manifest, ctx)) {
      await recordModuleDenied(ctx, await requestHeaders(), code);
      throwDenial('access_denied', ctx.shop.subdomain);
    }
    const state = await requireModule(ctx, code);
    const content = await page({ ctx, module: state, params, searchParams: await searchParamsPromise });
    // BIL-T07: il banner di fatturazione in cima alla pagina del modulo (05 BIL-010, BIL-011).
    const banner = (
      <BillingNoticeBanner
        notice={await billingNoticeFor(ctx)}
        slug={ctx.shop.subdomain}
        canViewBilling={can(ctx.role, 'billing.view')}
      />
    );
    if (state.active) {
      return (
        <>
          {banner}
          {content}
        </>
      );
    }
    return (
      <>
        {banner}
        <ModuleInactive manifest={manifest} slug={ctx.shop.subdomain} role={ctx.role} hadModule={state.hadModule} />
        {content}
      </>
    );
  };
}

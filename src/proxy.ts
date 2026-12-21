// L'instradamento per host (02 §Instradamento per host; NEG-010, NEG-011; NEG-T04, note (2) e (3) del piano). Ogni
// richiesta, tranne i file statici di Next.js (matcher), passa di qui, in quest'ordine (nota al punto 3):
// 0. una copia degli header della richiesta senza x-shop-id, x-nonce e x-middleware-subrequest, con un x-nonce nuovo:
//    ogni strada che prosegue la passa all'app (request: { headers }), e nessun header interno va nella risposta;
// 3. i controlli sul percorso, che da qui in avanti si confronta a segmenti decodificati interi;
// 2. NEG-011, il controllo di Origin, su ogni host e prima di resolveHost;
// 1. /api/health, /api/health/deep e, con APP_ENV=test, /api/health/echo-headers su ogni host;
// 4–7. l'host (solo dall'header Host): le aree della piattaforma, poi resolveHost per i negozi.
// I 404 e i 403 del proxy non hanno corpo. All'importazione il file non legge process.env (FON-002) e non scrive mai
// nel log (00 §4.2); un errore di resolveHost risale (Next.js risponde 500), mai un 404 (nota (5)(b)).
import { type NextRequest, NextResponse } from 'next/server';
import { platform } from '@/config/platform';
import { type HostResolver, resolveHost } from '@/server/db/resolve-host';

export interface ProxyDeps {
  /** Il negozio di un host (NEG-T02): il proxy lo chiama una volta per richiesta e non tiene una cache sua (punto 5). */
  resolveHost: HostResolver;
}

/** Gli header interni che il client non può mandare (punto 0): il proxy imposta solo x-shop-id e x-nonce. */
const INTERNAL_HEADERS = ['x-shop-id', 'x-nonce', 'x-middleware-subrequest'] as const;

/** I metodi che non modificano dati, esclusi da NEG-011. */
const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Uno slug nel formato di NEG-001, la stessa espressione di src/server/db/resolve-host.ts. */
const SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

/** La porta alla fine dell'header Host. */
const PORT = /:\d+$/;

/** Il nonce della richiesta: 16 byte casuali in base64 (08 §Intestazioni di sicurezza). */
function createNonce(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
}

/** Una risposta del proxy senza corpo e senza header: uguale in ogni caso (nota (2)(i)). */
function reject(status: 403 | 404): NextResponse {
  return new NextResponse(null, { status });
}

/** PUBLIC_BASE_DOMAIN in minuscolo, letto quando serve: lo schema di env.ts lo porta in minuscolo solo nella sua copia. */
function baseDomain(): string {
  const value = process.env.PUBLIC_BASE_DOMAIN;
  if (value === undefined || value === '') throw new Error('Manca PUBLIC_BASE_DOMAIN.');
  return value.toLowerCase();
}

/**
 * I segmenti decodificati del percorso (punto 3), oppure null per un 404: un `%` nel primo segmento grezzo, un
 * segmento che decodeURIComponent rifiuta, un primo segmento che inizia con `x-` (i percorsi interni). Il percorso
 * grezzo è request.nextUrl.pathname, che Next.js ha già analizzato con new URL (segmenti `.` e `..` risolti).
 */
function decodedSegments(pathname: string): string[] | null {
  const raw = pathname.split('/').slice(1);
  if ((raw[0] ?? '').includes('%')) return null;
  const segments: string[] = [];
  for (const segment of raw) {
    try {
      segments.push(decodeURIComponent(segment));
    } catch {
      return null;
    }
  }
  if ((segments[0] ?? '').startsWith('x-')) return null;
  return segments;
}

/** L'header Host in minuscolo e senza porta, oppure null se manca: mai request.nextUrl né X-Forwarded-Host. */
function hostOf(request: NextRequest): string | null {
  const value = request.headers.get('host');
  if (value === null) return null;
  const host = value.toLowerCase().replace(PORT, '');
  return host === '' ? null : host;
}

/**
 * NEG-011: Origin è un'origine sola nella forma canonica (niente `null`, percorsi, credenziali o più valori), con lo
 * schema della richiesta come lo vede Next.js (http: o https:) e lo stesso host, porta compresa, dell'header Host.
 */
function originMatches(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (origin === null || origin === '' || host === null || host === '') return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.protocol !== request.nextUrl.protocol) return false;
  return url.host === host.toLowerCase();
}

/** `/api/webhooks/<almeno un segmento>`. */
function isWebhook(segments: readonly string[]): boolean {
  return segments.length >= 3 && segments[0] === 'api' && segments[1] === 'webhooks';
}

/** `/api/auth/<almeno un segmento>`. */
function isAuth(segments: readonly string[]): boolean {
  return segments.length >= 3 && segments[0] === 'api' && segments[1] === 'auth';
}

/** Punto 1: i percorsi che proseguono su ogni host, anche senza Host. APP_ENV si legge a ogni richiesta. */
function isHostIndependent(segments: readonly string[]): boolean {
  if (segments[0] !== 'api' || segments[1] !== 'health') return false;
  if (segments.length === 2) return true;
  if (segments.length !== 3) return false;
  return segments[2] === 'deep' || (segments[2] === 'echo-headers' && process.env.APP_ENV === 'test');
}

/** La radice di `{{DOMINIO}}` o `www.{{DOMINIO}}`, gli unici host dove si servono i webhook (punto 1). */
function isProductHost(host: string | null, domain: string): boolean {
  return host === domain || host === `www.${domain}`;
}

/** Prosegue con gli header della copia: senza, all'app arriverebbero quelli del client (nota (8)(c)). */
function forward(headers: Headers): NextResponse {
  return NextResponse.next({ request: { headers } });
}

/**
 * Una riscrittura interna: request.nextUrl con il solo percorso cambiato, così l'origine è quella del server e la query
 * resta (nota (2)(h)).
 */
function rewrite(request: NextRequest, headers: Headers, pathname: string): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  return NextResponse.rewrite(url, { request: { headers } });
}

/** Il percorso com'è arrivato dentro l'area; `/` va nella radice dell'area. */
function toArea(request: NextRequest, headers: Headers, area: string): NextResponse {
  const pathname = request.nextUrl.pathname;
  return rewrite(request, headers, pathname === '/' ? area : `${area}${pathname}`);
}

/** Il proxy con le sue dipendenze: la fabbrica serve ai test, come createHostResolver di NEG-T02. */
export function createProxy(deps: ProxyDeps): (request: NextRequest) => Promise<NextResponse> {
  return async (request) => {
    // Punto 0.
    const headers = new Headers(request.headers);
    for (const name of INTERNAL_HEADERS) headers.delete(name);
    headers.set('x-nonce', createNonce());

    // Punto 3.
    const segments = decodedSegments(request.nextUrl.pathname);
    if (segments === null) return reject(404);

    // Punto 2 (NEG-011). L'eccezione dei webhook vale solo sulla radice e su www.
    if (!SAFE_METHODS.has(request.method)) {
      const exempt = isWebhook(segments) && isProductHost(hostOf(request), baseDomain());
      if (!exempt && !originMatches(request)) return reject(403);
    }

    // Punto 1.
    if (isHostIndependent(segments)) return forward(headers);

    // Punto 4: le aree della piattaforma, solo sugli host esatti.
    const host = hostOf(request);
    if (host === null) return reject(404);
    const domain = baseDomain();
    if (isProductHost(host, domain)) {
      return isWebhook(segments) ? forward(headers) : toArea(request, headers, '/x-product');
    }
    if (host === `admin.${domain}`) {
      return isAuth(segments) ? forward(headers) : toArea(request, headers, '/x-admin');
    }
    if (host === `app.${domain}`) {
      if (isAuth(segments)) return forward(headers);
      if (segments[0] === 'n' && segments.length >= 2) {
        // Lo slug decodificato, se rispetta NEG-001; il resto del percorso com'è arrivato.
        const slug = segments[1] ?? '';
        if (!SLUG.test(slug)) return reject(404);
        const rawSlug = request.nextUrl.pathname.split('/')[2] ?? '';
        const rest = request.nextUrl.pathname.slice(`/n/${rawSlug}`.length);
        return rewrite(request, headers, `/x-gestione/${slug}${rest}`);
      }
      return toArea(request, headers, '/x-app');
    }
    if (platform.reservedSubdomains.some((label) => host === `${label}.${domain}`)) return reject(404);

    // Punti 5–7: il negozio del sottodominio.
    const shop = await deps.resolveHost(host);
    if (shop === null) return reject(404);
    // Qualunque sia lo stato: su app il titolare di un negozio closed raggiunge ancora chiusura ed esportazione.
    if (segments[0] === 'gestione') return NextResponse.redirect(`https://app.${domain}/n/${shop.subdomain}`, 302);
    if (segments[0] === 'api') return reject(404);
    if (shop.status === 'closed') return reject(404);
    headers.set('x-shop-id', shop.shopId);
    return toArea(request, headers, '/x-site');
  };
}

export const proxy = createProxy({ resolveHost });

// Un letterale, come vuole la build di Next.js: salta solo /_next/static/…, /_next/image e /favicon.ico (nota (8)(e)).
export const config = { matcher: '/((?!_next/static/|_next/image$|favicon\\.ico$).*)' };

// Limitatore per IP di Better Auth (03 ACC-004, §Better Auth, riga `rateLimit`; ACC-T04, nota (3) del piano e note
// della fase test, (a) e (i)). Better Auth usa la prima chiave di customRules, nell'ordine di Object.keys, che
// corrisponde al percorso della richiesta (`resolveRateLimitConfig`, dist/api/rate-limiter/index.mjs), e una regola
// funzione riceve (request, currentRule), dove currentRule è la regola che Better Auth ha già calcolato; `false` esce
// prima del conteggio, senza scrivere righe. Il limitatore gira in `onRequest`, prima del router: per questo le regole
// che contano rispondono `false` ai percorsi che non sono rotte di Better Auth (altrimenti ogni
// `/api/auth/<qualsiasi>` scriverebbe una riga `<ip>|<percorso>`, che '/__rl-window' conserva 15 minuti) e
// '/reset-password/*' è `false` (il token di GET /reset-password/<token> finirebbe in chiaro in rateLimit.key, 00 §4.3).
// Le rotte sono i `path` stringa degli endpoint di auth.api, che auth.ts registra subito dopo betterAuth(): il confronto
// è esatto, quindi le rotte con parametri (/reset-password/:token, /callback/:id) non corrispondono mai. Finché le rotte
// non sono registrate, ogni percorso vale come una rotta, come fa Better Auth: mai un percorso vero senza limite.
// L'IP dei test (AUTH_RATE_LIMIT_TEST_ALLOW_IP, accettata dallo schema solo fuori dalla produzione vera) non ha limiti.
import { getIP, normalizeIP } from '@better-auth/core/utils/ip';
import { normalizePathname } from '@better-auth/core/utils/url';
import type { BetterAuthOptions, BetterAuthRateLimitOptions } from 'better-auth';
import { platform } from '@/config/platform';

/** Il prefisso degli endpoint di Better Auth (il percorso della richiesta si calcola come lo calcola Better Auth). */
const AUTH_BASE_PATH = '/api/auth';

/** La parte delle opzioni di Better Auth con advanced.ipAddress, quella che options.ts passa anche a Better Auth. */
export type IpAddressOptions = Pick<BetterAuthOptions, 'advanced'>;

interface RateRule {
  window: number;
  max: number;
}

/** La funzione che dà le rotte registrate, oppure null prima della registrazione. */
export type AuthRoutes = () => ReadonlySet<string> | null;

let authRoutes: ReadonlySet<string> | null = null;

/**
 * Registra le rotte di Better Auth: i `path` stringa degli endpoint di auth.api (gli endpoint solo lato server, come
 * setPassword, non ne hanno). Una nuova registrazione sostituisce la precedente.
 */
export function registerAuthRoutes(api: object): void {
  const paths = new Set<string>();
  for (const endpoint of Object.values(api) as unknown[]) {
    if ((typeof endpoint !== 'function' && typeof endpoint !== 'object') || endpoint === null) continue;
    const path: unknown = (endpoint as { path?: unknown }).path;
    if (typeof path === 'string') paths.add(path);
  }
  authRoutes = paths;
}

/** Le rotte registrate da registerAuthRoutes, oppure null prima della registrazione. */
export function registeredAuthRoutes(): ReadonlySet<string> | null {
  return authRoutes;
}

/**
 * Vero se la richiesta viene dall'IP di AUTH_RATE_LIMIT_TEST_ALLOW_IP, letta a ogni chiamata senza spazi ai lati: l'IP
 * della richiesta si legge come lo legge Better Auth per la chiave (getIP con le stesse options: IPv4 intero, IPv6 per
 * il suo /64) e si confronta con il valore normalizzato allo stesso modo. Senza la variabile, o con la variabile vuota,
 * nessun IP è esente (normalizeIP lancerebbe con un valore assente, e le regole girano in onRequest).
 */
export function isTestAllowedIp(request: Request, options: IpAddressOptions): boolean {
  const allowed = process.env.AUTH_RATE_LIMIT_TEST_ALLOW_IP?.trim();
  if (!allowed) return false;
  const ip = getIP(request, options);
  if (ip === null) return false;
  return ip === normalizeIP(allowed, { ipv6Subnet: options.advanced?.ipAddress?.ipv6Subnet });
}

/**
 * Il limitatore per le opzioni date (options.advanced.ipAddress è quella che legge anche Better Auth): acceso in ogni
 * ambiente, con i contatori nella tabella rateLimit e le regole nell'ordine che conta per Better Auth.
 */
export function authRateLimit(
  options: IpAddressOptions,
  routes: AuthRoutes = registeredAuthRoutes,
): BetterAuthRateLimitOptions {
  const isRoute = (request: Request): boolean => {
    const known = routes();
    return known === null || known.has(normalizePathname(request.url, AUTH_BASE_PATH));
  };
  /** Una regola di platform.rateLimit, senza limite per l'IP dei test. */
  const limited =
    (rule: RateRule) =>
    (request: Request): RateRule | false =>
      isTestAllowedIp(request, options) ? false : { window: rule.window, max: rule.max };
  const signIn = limited(platform.rateLimit.signIn);
  const twoFactor = limited(platform.rateLimit.twoFactor);
  const passwordReset = limited(platform.rateLimit.passwordReset);
  const longestWindow = Math.max(...Object.values(platform.rateLimit).map((rule) => rule.window));
  return {
    enabled: true,
    storage: 'database',
    customRules: {
      '/sign-in/email': signIn,
      // Ogni endpoint del plugin a un solo segmento, ciascuno con il proprio contatore, al posto della regola del plugin.
      '/two-factor/*': (request) => (isRoute(request) ? twoFactor(request) : false),
      '/request-password-reset': passwordReset,
      '/reset-password/*': false,
      // Mai una rotta: la sua finestra, la più lunga di platform.rateLimit, porta a 15 minuti la pulizia di rateLimit.
      '/__rl-window': { window: longestWindow, max: 1 },
      // Gli altri percorsi: le regole di Better Auth, solo per le sue rotte.
      '/**': (request, currentRule) => (isTestAllowedIp(request, options) || !isRoute(request) ? false : currentRule),
    },
  };
}

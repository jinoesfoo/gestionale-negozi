import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { platform } from '@/config/platform';
import { authRateLimit, isTestAllowedIp } from '@/server/auth/rate-limit';

// Limitatore per IP di Better Auth (03 ACC-004, §Better Auth, riga `rateLimit`; ACC-T04, nota (3) del piano e note della
// fase test, (a)). authRateLimit(options, routes?) restituisce { enabled: true, storage: 'database', customRules }, con
// le regole in quest'ordine, perché Better Auth usa la prima chiave che corrisponde al percorso: '/sign-in/email',
// '/two-factor/*' e '/request-password-reset' sono funzioni (false per l'IP esente, altrimenti i valori di
// platform.rateLimit); '/reset-password/*' è false (il token di GET /reset-password/<token> finirebbe nella chiave
// `<ip>|<percorso>`); '/__rl-window' è la regola semplice { window: 900, max: 1 }, che porta a 15 minuti la pulizia
// delle righe di rateLimit; '/**' restituisce false per l'IP esente e per i percorsi che non sono rotte di Better Auth,
// altrimenti la regola ricevuta come secondo argomento. Anche '/two-factor/*' restituisce false per un segmento che non
// è una rotta. Le rotte sono i `path` stringa degli endpoint di auth.api, registrati da auth.ts con registerAuthRoutes
// e letti a ogni richiesta; `routes` è la funzione che le dà (null prima della registrazione: allora ogni percorso vale
// come una rotta, come fa Better Auth). L'IP esente è AUTH_RATE_LIMIT_TEST_ALLOW_IP, letta a ogni chiamata senza spazi
// ai lati e confrontata con getIP(request, options) dopo normalizeIP: IPv4 intero, IPv6 per /64. Le richieste portano un
// solo indirizzo in x-forwarded-for, come le scrive Caddy.

const VARIABLE = 'AUTH_RATE_LIMIT_TEST_ALLOW_IP';
/** La parte delle opzioni di Better Auth con advanced.ipAddress, come la passa options.ts (nota (a)). */
const OPTIONS = { advanced: { ipAddress: { ipAddressHeaders: ['x-forwarded-for'] } } };
/** L'IP esente di .env.test.example. */
const ALLOWED = '127.0.0.1';
/** Un client qualsiasi, mai esente in questi test (indirizzo di documentazione). */
const CLIENT = '203.0.113.7';
/** La regola che Better Auth passa come secondo argomento: valori di prova, diversi da ogni regola vera. */
const RECEIVED = { window: 37, max: 41 };
const SIGN_IN = { window: 900, max: 10 };
const TWO_FACTOR = { window: 900, max: 10 };
const PASSWORD_RESET = { window: 900, max: 5 };
/** normalizeIP('2001:db8:1:2::1'): il prefisso /64, nella forma che Better Auth usa nella chiave. */
const NORMALIZED_64 = '2001:0db8:0001:0002:0000:0000:0000:0000';
/** normalizeIP('::1'): il valore alternativo del commento di .env.test.example. */
const NORMALIZED_LOOPBACK = '0000:0000:0000:0000:0000:0000:0000:0000';
const KEYS = ['/sign-in/email', '/two-factor/*', '/request-password-reset', '/reset-password/*', '/__rl-window', '/**'];

/** Percorsi veri di auth.api in Better Auth 1.7.29, comprese le due rotte con parametri. */
const ROUTES = new Set<string>([
  '/sign-in/email',
  '/sign-in/social',
  '/get-session',
  '/change-password',
  '/request-password-reset',
  '/reset-password',
  '/reset-password/:token',
  '/callback/:id',
  '/two-factor/enable',
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
]);
const registered = () => ROUTES;
const unregistered = () => null;

interface RateRule {
  window: number;
  max: number;
}
type RuleFunction = (request: Request, currentRule: RateRule) => RateRule | false | Promise<RateRule | false>;
type CustomRule = RateRule | false | RuleFunction;
type RateLimitModule = typeof import('@/server/auth/rate-limit');

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** Una richiesta a /api/auth<path> dall'IP dato, con un solo indirizzo in x-forwarded-for. */
function requestFrom(ip: string, path = '/sign-in/email'): Request {
  return new Request(`http://app.localhost:3000/api/auth${path}`, { headers: { 'x-forwarded-for': ip } });
}

/** Le regole personalizzate restituite da authRateLimit, per chiave. */
function rulesOf(limit: { customRules?: unknown }): Record<string, CustomRule | undefined> {
  return limit.customRules as Record<string, CustomRule | undefined>;
}

/** Il risultato della regola funzione `key` per una richiesta da `ip` a `path`, con RECEIVED come regola ricevuta. */
async function ruleResult(
  rules: Record<string, CustomRule | undefined>,
  key: string,
  ip: string,
  path: string,
): Promise<RateRule | false> {
  const rule = rules[key];
  if (typeof rule !== 'function') throw new Error(`La regola ${key} non è una funzione.`);
  return rule(requestFrom(ip, path), RECEIVED);
}

/** Un endpoint come quelli di auth.api in 1.7.29: una funzione, con `path` se è servito via HTTP. */
const endpoint = (path?: string) => Object.assign(async () => undefined, { path });

/** Un auth.api ridotto: endpoint serviti via HTTP, anche con parametri, e i tre solo lato server, senza `path`. */
const API = {
  signInEmail: endpoint('/sign-in/email'),
  getSession: endpoint('/get-session'),
  verifyTOTP: endpoint('/two-factor/verify-totp'),
  enableTwoFactor: endpoint('/two-factor/enable'),
  requestPasswordReset: endpoint('/request-password-reset'),
  resetPassword: endpoint('/reset-password'),
  requestPasswordResetCallback: endpoint('/reset-password/:token'),
  callbackOAuth: endpoint('/callback/:id'),
  setPassword: endpoint(),
  generateTOTP: endpoint(),
  viewBackupCodes: endpoint(),
};
const API_PATHS = [
  '/sign-in/email',
  '/get-session',
  '/two-factor/verify-totp',
  '/two-factor/enable',
  '/request-password-reset',
  '/reset-password',
  '/reset-password/:token',
  '/callback/:id',
];

/**
 * registerAuthRoutes del modulo dato con un'api ridotta: il parametro ha il tipo di auth.api, che ha molti più
 * endpoint, e qui contano solo i loro `path`.
 */
function register(module: RateLimitModule, api: Record<string, unknown>): void {
  module.registerAuthRoutes(api as unknown as Parameters<RateLimitModule['registerAuthRoutes']>[0]);
}

describe('authRateLimit', () => {
  it('ACC-004: il limitatore è acceso, su database, con le regole personalizzate nell’ordine /sign-in/email, /two-factor/*, /request-password-reset, /reset-password/*, /__rl-window, /**', () => {
    for (const routes of [registered, unregistered]) {
      const limit = authRateLimit(OPTIONS, routes);
      expect(limit).toMatchObject({ enabled: true, storage: 'database' });
      expect(Object.keys(rulesOf(limit))).toEqual(KEYS);
    }
  });

  it('ACC-004: le regole dei percorsi reali e /** sono funzioni, /reset-password/* è false e /__rl-window è la regola semplice di 900 secondi con un solo tentativo, la finestra più lunga di platform.rateLimit', () => {
    const rules = rulesOf(authRateLimit(OPTIONS, registered));
    for (const key of ['/sign-in/email', '/two-factor/*', '/request-password-reset', '/**']) {
      expect(rules[key], key).toBeTypeOf('function');
    }
    expect(rules['/reset-password/*']).toBe(false);
    expect(rules['/__rl-window']).toEqual({ window: 900, max: 1 });
    const longest = Math.max(...Object.values(platform.rateLimit).map((rule) => rule.window));
    expect(longest, 'la finestra più lunga di platform.rateLimit').toBe(900);
  });

  it('ACC-004: con un IP non esente /sign-in/email dà 10 richieste ogni 900 secondi e /request-password-reset 5 ogni 900 (platform.rateLimit), al posto della regola ricevuta da Better Auth', async () => {
    vi.stubEnv(VARIABLE, ALLOWED);
    expect(platform.rateLimit.signIn).toEqual(SIGN_IN);
    expect(platform.rateLimit.passwordReset).toEqual(PASSWORD_RESET);
    for (const routes of [registered, unregistered]) {
      const rules = rulesOf(authRateLimit(OPTIONS, routes));
      expect(await ruleResult(rules, '/sign-in/email', CLIENT, '/sign-in/email')).toEqual(SIGN_IN);
      expect(await ruleResult(rules, '/request-password-reset', CLIENT, '/request-password-reset')).toEqual(
        PASSWORD_RESET,
      );
    }
  });

  it('ACC-004: /two-factor/* con un IP non esente dà 10 richieste ogni 900 secondi a ogni rotta del plugin e false a un segmento che non è una rotta; senza rotte registrate dà 10 ogni 900 secondi a ogni percorso', async () => {
    vi.stubEnv(VARIABLE, ALLOWED);
    expect(platform.rateLimit.twoFactor).toEqual(TWO_FACTOR);
    const unknown = `/two-factor/prova-${randomUUID()}`;
    const withRoutes = rulesOf(authRateLimit(OPTIONS, registered));
    for (const path of ['/two-factor/verify-totp', '/two-factor/verify-backup-code', '/two-factor/enable']) {
      expect(await ruleResult(withRoutes, '/two-factor/*', CLIENT, path), path).toEqual(TWO_FACTOR);
    }
    expect(await ruleResult(withRoutes, '/two-factor/*', CLIENT, unknown), unknown).toBe(false);
    const withoutRoutes = rulesOf(authRateLimit(OPTIONS, unregistered));
    for (const path of ['/two-factor/verify-totp', unknown]) {
      expect(await ruleResult(withoutRoutes, '/two-factor/*', CLIENT, path), path).toEqual(TWO_FACTOR);
    }
  });

  it('ACC-004: /** con un IP non esente restituisce la regola ricevuta da Better Auth per una rotta registrata, e false per /callback/google (le rotte con parametri non corrispondono mai) e per un percorso che non è una rotta; senza rotte registrate, la regola ricevuta per ogni percorso', async () => {
    vi.stubEnv(VARIABLE, ALLOWED);
    const unknown = `/prova-${randomUUID()}`;
    const unknownSignIn = `/sign-in/prova-${randomUUID()}`;
    const withRoutes = rulesOf(authRateLimit(OPTIONS, registered));
    for (const path of ['/get-session', '/change-password', '/reset-password']) {
      expect(await ruleResult(withRoutes, '/**', CLIENT, path), path).toEqual(RECEIVED);
    }
    for (const path of ['/callback/google', unknown, unknownSignIn]) {
      expect(await ruleResult(withRoutes, '/**', CLIENT, path), path).toBe(false);
    }
    const withoutRoutes = rulesOf(authRateLimit(OPTIONS, unregistered));
    for (const path of ['/get-session', '/callback/google', unknown, unknownSignIn]) {
      expect(await ruleResult(withoutRoutes, '/**', CLIENT, path), path).toEqual(RECEIVED);
    }
  });

  it('ACC-004: con l’IP esente ogni regola funzione restituisce false (nessun limite), con e senza rotte registrate, per 127.0.0.1 e per ::1 con il valore normalizzato del commento di .env.test.example', async () => {
    const cases = [
      ['/sign-in/email', '/sign-in/email'],
      ['/two-factor/*', '/two-factor/verify-totp'],
      ['/request-password-reset', '/request-password-reset'],
      ['/**', '/get-session'],
    ] as const;
    for (const [value, client] of [
      [ALLOWED, ALLOWED],
      [NORMALIZED_LOOPBACK, '::1'],
    ] as const) {
      vi.stubEnv(VARIABLE, value);
      for (const routes of [registered, unregistered]) {
        const rules = rulesOf(authRateLimit(OPTIONS, routes));
        for (const [key, path] of cases) {
          expect(await ruleResult(rules, key, client, path), `${key} da ${client}`).toBe(false);
        }
      }
    }
  });

  it('ACC-004: senza la variabile, o con la variabile vuota o di soli spazi, nessun IP è esente e nessuna regola lancia: anche 127.0.0.1 riceve i limiti', async () => {
    for (const value of [undefined, '', '   ']) {
      vi.stubEnv(VARIABLE, value);
      const rules = rulesOf(authRateLimit(OPTIONS, registered));
      const label = JSON.stringify(value);
      expect(await ruleResult(rules, '/sign-in/email', ALLOWED, '/sign-in/email'), label).toEqual(SIGN_IN);
      expect(await ruleResult(rules, '/two-factor/*', ALLOWED, '/two-factor/verify-totp'), label).toEqual(TWO_FACTOR);
      expect(await ruleResult(rules, '/request-password-reset', ALLOWED, '/request-password-reset'), label).toEqual(
        PASSWORD_RESET,
      );
      expect(await ruleResult(rules, '/**', ALLOWED, '/get-session'), label).toEqual(RECEIVED);
    }
  });

  it('ACC-004: le regole leggono l’IP con le options date, come la chiave di Better Auth: con ipAddressHeaders [x-real-ip] conta x-real-ip, non x-forwarded-for', async () => {
    const realIp = { advanced: { ipAddress: { ipAddressHeaders: ['x-real-ip'] } } };
    vi.stubEnv(VARIABLE, '198.51.100.9');
    const request = new Request('http://app.localhost:3000/api/auth/sign-in/email', {
      headers: { 'x-real-ip': '198.51.100.9', 'x-forwarded-for': CLIENT },
    });
    const signInRule = (options: typeof OPTIONS) => rulesOf(authRateLimit(options, registered))['/sign-in/email'];
    for (const [options, expected] of [
      [realIp, false],
      [OPTIONS, SIGN_IN],
    ] as const) {
      const rule = signInRule(options);
      if (typeof rule !== 'function') throw new Error('La regola /sign-in/email non è una funzione.');
      expect(await rule(request, RECEIVED), options.advanced.ipAddress.ipAddressHeaders[0]).toEqual(expected);
    }
  });
});

describe('isTestAllowedIp', () => {
  it('ACC-004: senza AUTH_RATE_LIMIT_TEST_ALLOW_IP restituisce false, anche per 127.0.0.1, e non lancia', () => {
    vi.stubEnv(VARIABLE, undefined);
    expect(() => isTestAllowedIp(requestFrom(ALLOWED), OPTIONS)).not.toThrow();
    expect(isTestAllowedIp(requestFrom(ALLOWED), OPTIONS)).toBe(false);
  });

  it('ACC-004: con la variabile vuota o di soli spazi restituisce false', () => {
    for (const value of ['', '   ']) {
      vi.stubEnv(VARIABLE, value);
      expect(isTestAllowedIp(requestFrom(ALLOWED), OPTIONS), JSON.stringify(value)).toBe(false);
    }
  });

  it('ACC-004: il valore vale senza spazi ai lati e si legge a ogni chiamata: « 127.0.0.1 » esenta una richiesta da 127.0.0.1, finché la variabile c’è', () => {
    vi.stubEnv(VARIABLE, ' 127.0.0.1 ');
    expect(isTestAllowedIp(requestFrom(ALLOWED), OPTIONS)).toBe(true);
    vi.stubEnv(VARIABLE, undefined);
    expect(isTestAllowedIp(requestFrom(ALLOWED), OPTIONS)).toBe(false);
  });

  it('ACC-004: un indirizzo IPv4 si confronta intero: con 127.0.0.1 non sono esenti 127.0.0.2 né 203.0.113.7', () => {
    vi.stubEnv(VARIABLE, ALLOWED);
    for (const client of ['127.0.0.2', CLIENT]) {
      expect(isTestAllowedIp(requestFrom(client), OPTIONS), client).toBe(false);
    }
  });

  it('ACC-004: un indirizzo IPv6 vale per il suo /64: con la forma normalizzata (normalizeIP) e con la forma compressa sono esenti 2001:db8:1:2::abcd e 2001:db8:1:2::1, non 2001:db8:1:3::1', () => {
    for (const value of [NORMALIZED_64, '2001:db8:1:2::1']) {
      vi.stubEnv(VARIABLE, value);
      expect(isTestAllowedIp(requestFrom('2001:db8:1:2::abcd'), OPTIONS), value).toBe(true);
      expect(isTestAllowedIp(requestFrom('2001:db8:1:2::1'), OPTIONS), value).toBe(true);
      expect(isTestAllowedIp(requestFrom('2001:db8:1:3::1'), OPTIONS), value).toBe(false);
    }
  });

  it('ACC-004: con il valore normalizzato di ::1 (alternativa di .env.test.example) è esente una richiesta da ::1 e non una da 127.0.0.1', () => {
    vi.stubEnv(VARIABLE, NORMALIZED_LOOPBACK);
    expect(isTestAllowedIp(requestFrom('::1'), OPTIONS)).toBe(true);
    expect(isTestAllowedIp(requestFrom(ALLOWED), OPTIONS)).toBe(false);
  });

  it('ACC-004: l’IP si legge con le options date (advanced.ipAddress.ipAddressHeaders), come la chiave di Better Auth', () => {
    vi.stubEnv(VARIABLE, '198.51.100.9');
    const request = new Request('http://app.localhost:3000/api/auth/sign-in/email', {
      headers: { 'x-real-ip': '198.51.100.9', 'x-forwarded-for': CLIENT },
    });
    expect(isTestAllowedIp(request, { advanced: { ipAddress: { ipAddressHeaders: ['x-real-ip'] } } })).toBe(true);
    expect(isTestAllowedIp(request, OPTIONS)).toBe(false);
  });
});

describe('registro delle rotte', () => {
  it('ACC-004: prima della registrazione registeredAuthRoutes() è null; registerAuthRoutes(api) registra i path stringa degli endpoint, senza quelli solo lato server, e una nuova registrazione sostituisce la precedente', async () => {
    vi.resetModules();
    const fresh = await import('@/server/auth/rate-limit');
    expect(fresh.registeredAuthRoutes()).toBeNull();
    register(fresh, API);
    expect(fresh.registeredAuthRoutes()).toEqual(new Set(API_PATHS));
    register(fresh, { getSession: endpoint('/get-session'), setPassword: endpoint() });
    expect(fresh.registeredAuthRoutes()).toEqual(new Set(['/get-session']));
  });

  it('ACC-004: authRateLimit senza routes legge il registro del modulo a ogni richiesta: regole create prima della registrazione trattano ogni percorso come una rotta, e dopo registerAuthRoutes solo i path registrati', async () => {
    vi.stubEnv(VARIABLE, ALLOWED);
    vi.resetModules();
    const fresh = await import('@/server/auth/rate-limit');
    const rules = rulesOf(fresh.authRateLimit(OPTIONS));
    const unknown = `/prova-${randomUUID()}`;
    const unknownTwoFactor = `/two-factor/prova-${randomUUID()}`;
    expect(await ruleResult(rules, '/**', CLIENT, unknown), 'prima della registrazione').toEqual(RECEIVED);
    expect(await ruleResult(rules, '/two-factor/*', CLIENT, unknownTwoFactor), 'prima della registrazione').toEqual(
      TWO_FACTOR,
    );

    register(fresh, API);
    expect(await ruleResult(rules, '/**', CLIENT, unknown)).toBe(false);
    expect(await ruleResult(rules, '/**', CLIENT, '/get-session')).toEqual(RECEIVED);
    expect(await ruleResult(rules, '/two-factor/*', CLIENT, unknownTwoFactor)).toBe(false);
    expect(await ruleResult(rules, '/two-factor/*', CLIENT, '/two-factor/verify-totp')).toEqual(TWO_FACTOR);
  });
});

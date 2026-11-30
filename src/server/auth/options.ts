// Opzioni di Better Auth (03 §Better Auth; ACC-T01), senza segreto e senza adattatore: li aggiunge auth.ts, così questa
// funzione pura si prova senza database (tests/unit/server/auth/options.test.ts).
// - baseURL dinamico sui soli host di login app e admin, risolto a ogni richiesta dall'header Host (trustedProxyHeaders
//   resta spento: Caddy inoltra Host invariato). Con PUBLIC_BASE_DOMAIN=localhost, cioè in sviluppo, nei test locali e
//   in CI qualunque sia APP_ENV, le varianti http con la porta 3000; altrimenti https.
// - trustedOrigins: le origini dei due host. Il controllo dell'origine e quello CSRF del primo login sono accesi in modo
//   esplicito: Better Auth li spegnerebbe da sé con NODE_ENV=test.
// - Registrazione libera chiusa (ACC-001), password di almeno 10 caratteri (ACC-002), sessioni di 30 giorni senza
//   controllo di sessione recente (freshAge 0); le durate di ACC-007 le applica sessionPolicy.
// - Cookie con il prefisso __Host-: useSecureCookies spento (altrimenti __Secure- si sommerebbe al nome) e ogni nome
//   scritto per intero, con secure; better-call impone Path=/ e toglie Domain ai nomi __Host-.
// - rateLimit su database (crea la tabella rateLimit; le regole arrivano con ACC-T04); telemetria spenta.
import type { BetterAuthOptions } from 'better-auth';
import { SESSION_EXPIRES_IN_SECONDS, sessionPolicy } from './session-policy';

export interface AuthOptionsInput {
  /** PUBLIC_BASE_DOMAIN: il dominio della piattaforma, oppure localhost. */
  publicBaseDomain: string;
}

/** I cookie di Better Auth usati in ACC-T01 (quelli dei plugin arrivano con i plugin, ACC-T03). */
const COOKIES = ['session_token', 'session_data', 'account_data', 'dont_remember'] as const;

/** La porta del server di sviluppo e di quello degli e2e. */
const LOCAL_PORT = 3000;

function cookieOptions() {
  return Object.fromEntries(COOKIES.map((name) => [name, { name: `__Host-ba.${name}`, attributes: { secure: true } }]));
}

/** Le opzioni di Better Auth per il dominio dato. */
export function authOptions({ publicBaseDomain }: AuthOptionsInput) {
  const domain = publicBaseDomain.toLowerCase();
  const local = domain === 'localhost';
  const protocol: 'http' | 'https' = local ? 'http' : 'https';
  const hosts = local
    ? [`app.localhost:${LOCAL_PORT}`, `admin.localhost:${LOCAL_PORT}`]
    : [`app.${domain}`, `admin.${domain}`];
  return {
    baseURL: { allowedHosts: hosts, protocol },
    trustedOrigins: hosts.map((host) => `${protocol}://${host}`),
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 10 },
    session: { expiresIn: SESSION_EXPIRES_IN_SECONDS, freshAge: 0 },
    rateLimit: { storage: 'database' },
    advanced: {
      useSecureCookies: false,
      disableOriginCheck: false,
      disableCSRFCheck: false,
      trustedProxyHeaders: false,
      cookies: cookieOptions(),
    },
    telemetry: { enabled: false },
    plugins: [sessionPolicy()],
  } satisfies BetterAuthOptions;
}

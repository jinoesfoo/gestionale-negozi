// Opzioni di Better Auth (03 §Better Auth; ACC-T01 e ACC-T03), senza segreto e senza adattatore: li aggiunge auth.ts,
// così questa funzione pura si prova senza database (tests/unit/server/auth/options.test.ts).
// - baseURL dinamico sui soli host di login app e admin, risolto a ogni richiesta dall'header Host (trustedProxyHeaders
//   resta spento: Caddy inoltra Host invariato). Con PUBLIC_BASE_DOMAIN=localhost, cioè in sviluppo, nei test locali e
//   in CI qualunque sia APP_ENV, le varianti http con la porta 3000; altrimenti https.
// - trustedOrigins: le origini dei due host. Il controllo dell'origine e quello CSRF del primo login sono accesi in modo
//   esplicito: Better Auth li spegnerebbe da sé con NODE_ENV=test.
// - Registrazione libera chiusa (ACC-001), password di almeno 10 caratteri (ACC-002), sessioni di 30 giorni senza
//   controllo di sessione recente (freshAge 0); le durate di ACC-007 le applica sessionPolicy.
// - Cookie con il prefisso __Host-: useSecureCookies spento (altrimenti __Secure- si sommerebbe al nome) e ogni nome
//   scritto per intero, con secure; better-call impone Path=/ e toglie Domain ai nomi __Host-. Valgono anche per i
//   cookie dei plugin: two_factor e trust_device di twoFactor, e quello della sfida WebAuthn della passkey (la chiave è
//   il suo advanced.webAuthnChallengeCookie, predefinito better-auth-passkey).
// - Plugin, in quest'ordine (ACC-T03): twoFactor senza blocco dell'account (ACC-004), senza OTP per email e senza
//   attivazione senza verifica; passkey con rpID del dominio, origini fisse dei due host e verifica dell'utente
//   obbligatoria (ACC-008); pwnedCheck (ACC-002); sessionPolicy per ultimo, perché i suoi hook dopo gli endpoint
//   devono vedere ctx.context.newSession già sistemata da twoFactor (03 §Better Auth).
// - rateLimit su database (crea la tabella rateLimit; le regole arrivano con ACC-T04); telemetria spenta.
import { passkey } from '@better-auth/passkey';
import type { BetterAuthOptions } from 'better-auth';
import { twoFactor } from 'better-auth/plugins';
import { platform } from '@/config/platform';
import { loginHosts } from './host-endpoints';
import { pwnedCheck } from './pwned-check';
import { SESSION_EXPIRES_IN_SECONDS, sessionPolicy } from './session-policy';

export interface AuthOptionsInput {
  /** PUBLIC_BASE_DOMAIN: il dominio della piattaforma, oppure localhost. */
  publicBaseDomain: string;
}

/** Il nome del cookie della sfida WebAuthn del plugin passkey (advanced.webAuthnChallengeCookie). */
const PASSKEY_CHALLENGE_COOKIE = 'better-auth-passkey';

/** I cookie di Better Auth e dei plugin, tutti con il prefisso __Host-. */
const COOKIES = [
  'session_token',
  'session_data',
  'account_data',
  'dont_remember',
  'two_factor',
  'trust_device',
  PASSKEY_CHALLENGE_COOKIE,
] as const;

function cookieOptions() {
  return Object.fromEntries(COOKIES.map((name) => [name, { name: `__Host-ba.${name}`, attributes: { secure: true } }]));
}

/** Le opzioni di Better Auth per il dominio dato. */
export function authOptions({ publicBaseDomain }: AuthOptionsInput) {
  const domain = publicBaseDomain.toLowerCase();
  const { app, admin, protocol } = loginHosts(domain);
  const hosts = [app, admin];
  const origins = hosts.map((host) => `${protocol}://${host}`);
  return {
    baseURL: { allowedHosts: hosts, protocol },
    trustedOrigins: origins,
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
    plugins: [
      twoFactor({ issuer: platform.productName, accountLockout: { enabled: false } }),
      passkey({
        // Con localhost Chromium rifiuta rpID 'localhost' su app.localhost (non è un dominio registrabile): in
        // sviluppo e nei test vale l'host di app, l'unico su cui ACC-T03 registra passkey (03, nota della fase codice).
        rpID: domain === 'localhost' ? app.replace(/:\d+$/, '') : domain,
        rpName: platform.productName,
        origin: origins,
        authenticatorSelection: { userVerification: 'required' },
        advanced: { webAuthnChallengeCookie: PASSKEY_CHALLENGE_COOKIE },
      }),
      pwnedCheck(),
      sessionPolicy({ publicBaseDomain: domain }),
    ],
  } satisfies BetterAuthOptions;
}

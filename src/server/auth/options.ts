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
//   obbligatoria (ACC-008); sessionPolicy dopo i due, perché i suoi hook dopo gli endpoint devono vedere
//   ctx.context.newSession già sistemata da twoFactor (03 §Better Auth); pwnedCheck (ACC-002) per ultimo, perché anche
//   gli hook prima degli endpoint girano nell'ordine dei plugin, e il suo su /reset-password deve leggere la riga del
//   token solo dopo i controlli dell'host e dell'elenco consentito di sessionPolicy (03, riga di ACC-T03, nota (t)
//   della sesta revisione); invites (ACC-T06) dopo pwnedCheck: non ha hook, e i suoi endpoint non dipendono
//   dall'ordine (03 §Better Auth, «e i plugin del progetto `invites` e `sessionPolicy`»); admin-enrollment (ADM-T01,
//   07 nota (5) del piano) dopo invites, con il solo endpoint /admin-enrollment/start, senza hook.
// - Limitatore per IP acceso in ogni ambiente, su database, con le regole di rate-limit.ts (ACC-004, ACC-T04); l'IP del
//   client si legge dal solo x-forwarded-for, che Caddy sovrascrive. Telemetria spenta.
// - Recupero della password (ACC-013, ACC-T04): link di 30 minuti, salvato come hash (verification.storeIdentifier),
//   solo a chi ha una password e al più uno ogni 2 minuti per account (databaseHooks.verification.create.before), revoca
//   di tutte le sessioni al reset e onPasswordReset (password-reset.ts). findMany carica fino a 1000 righe, così la
//   revoca delle sessioni passa dagli hook anche oltre le 100 del limite predefinito.
// - Nessun dato nei log di Better Auth (00 §4.2; 03, riga di ACC-T03, nota (l) della quinta revisione): le tracce
//   OpenTelemetry di Better Auth sono spente, perché registrano l'errore grezzo dell'adattatore, con i parametri della
//   query, prima dell'involucro di auth-adapter.ts (con un raccoglitore registrato, come quello di Sentry di OPS-T04,
//   porterebbero il token fuori dal server); il logger scrive di ogni log il messaggio e, degli argomenti, solo gli
//   Error, perché il join di ripiego della factory degli adattatori scrive il `where` della query, cioè l'id di un
//   utente.
// - Numero di telefono di recupero (ACC-T04b): il campo aggiuntivo recoveryPhone di user, con la colonna scritta a mano
//   in src/server/db/schema/auth.ts (il controllo dello schema di Better Auth vuole entrambi).
// - Registrazione della passkey (ACC-T04b, note (6) e (8) del piano): registration.afterVerification, subito prima che
//   la passkey si scriva, rilegge il blocco di admin:reset-2fa dell'utente (409 ACCOUNT_RESET_IN_PROGRESS; una lettura
//   non riuscita ferma la registrazione, che Better Auth chiude con 500) e poi dà alla passkey il nome del dispositivo
//   dallo user-agent della richiesta («<browser> su <sistema>» di describeDevice), che Better Auth usa solo se il
//   client non ne manda uno.
import { passkey } from '@better-auth/passkey';
import type { BetterAuthOptions } from 'better-auth';
import { twoFactor } from 'better-auth/plugins';
import { platform } from '@/config/platform';
import { adminEnrollment } from './admin-enrollment';
import { loginHosts } from './host-endpoints';
import { invites } from './invites';
import { describeDevice } from './new-device';
import { beforeResetLinkCreate, passwordResetCallbacks, RESET_STORE_IDENTIFIER } from './password-reset';
import { pwnedCheck } from './pwned-check';
import { authRateLimit } from './rate-limit';
import { requestHeader } from './request-meta';
import { assertNoAccountResetLock } from './reset-lock';
import { SESSION_EXPIRES_IN_SECONDS, sessionPolicy } from './session-policy';

/** L'IP del client: il solo x-forwarded-for, che Caddy sovrascrive con l'indirizzo del client (03 §Better Auth). */
const IP_ADDRESS = { ipAddressHeaders: ['x-forwarded-for'] };

/** La durata del link di recupero della password, in secondi: 30 minuti (ACC-013). */
const RESET_PASSWORD_TOKEN_EXPIRES_IN_SECONDS = platform.passwordResetLinkMinutes * 60;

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

/**
 * Il logger.log di Better Auth (il filtro del livello lo applica Better Auth prima di chiamarlo): il messaggio così
 * com'è, perché può essere un Error (/list-sessions scrive così l'errore del database) e la console deve mostrarne le
 * proprietà, come il codice SQLSTATE; degli argomenti solo gli Error, perché gli altri possono portare dati (il
 * `where` del join di ripiego, con l'id di un utente). Un messaggio di testo passa da '%s', così un % che contiene non
 * diventa un segnaposto della console.
 */
function logWithoutData(level: 'debug' | 'info' | 'warn' | 'error', message: unknown, ...args: unknown[]): void {
  const errors = args.filter((arg) => arg instanceof Error);
  const write = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  if (typeof message === 'string') write('%s', message, ...errors);
  else write(message, ...errors);
}

/** Le opzioni di Better Auth per il dominio dato. */
export function authOptions({ publicBaseDomain }: AuthOptionsInput) {
  const domain = publicBaseDomain.toLowerCase();
  const { app, admin, protocol } = loginHosts(domain);
  const hosts = [app, admin];
  const origins = hosts.map((host) => `${protocol}://${host}`);
  const { sendResetPassword, onPasswordReset } = passwordResetCallbacks(domain);
  return {
    baseURL: { allowedHosts: hosts, protocol },
    trustedOrigins: origins,
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 10,
      sendResetPassword,
      resetPasswordTokenExpiresIn: RESET_PASSWORD_TOKEN_EXPIRES_IN_SECONDS,
      revokeSessionsOnPasswordReset: true,
      onPasswordReset,
    },
    session: { expiresIn: SESSION_EXPIRES_IN_SECONDS, freshAge: 0 },
    // Il numero di telefono di recupero (03 r. 105, ACC-T04b): mai dai corpi degli endpoint (input: false), mai nelle
    // risposte né in session.user (returned: false); si scrive con internalAdapter.updateUser e si legge con findUserById.
    user: { additionalFields: { recoveryPhone: { type: 'string', required: false, input: false, returned: false } } },
    verification: { storeIdentifier: RESET_STORE_IDENTIFIER },
    databaseHooks: { verification: { create: { before: beforeResetLinkCreate } } },
    rateLimit: authRateLimit({ advanced: { ipAddress: IP_ADDRESS } }),
    advanced: {
      useSecureCookies: false,
      disableOriginCheck: false,
      disableCSRFCheck: false,
      trustedProxyHeaders: false,
      ipAddress: IP_ADDRESS,
      cookies: cookieOptions(),
      database: { defaultFindManyLimit: 1000 },
    },
    telemetry: { enabled: false },
    experimental: { instrumentation: { enabled: false } },
    logger: { log: logWithoutData },
    plugins: [
      twoFactor({ issuer: platform.productName, accountLockout: { enabled: false } }),
      passkey({
        // Con localhost Chromium rifiuta rpID 'localhost' su app.localhost (non è un dominio registrabile): in
        // sviluppo e nei test vale l'host di app, l'unico su cui ACC-T03 registra passkey (03, nota della fase codice).
        rpID: domain === 'localhost' ? app.replace(/:\d+$/, '') : domain,
        rpName: platform.productName,
        origin: origins,
        authenticatorSelection: { userVerification: 'required' },
        registration: {
          // Prima il blocco di admin:reset-2fa dell'utente, poi il nome del dispositivo dallo user-agent.
          afterVerification: async ({ ctx, user }) => {
            await assertNoAccountResetLock(ctx.context.internalAdapter, user.id);
            return { name: describeDevice(requestHeader(ctx, 'user-agent')) };
          },
        },
        advanced: { webAuthnChallengeCookie: PASSKEY_CHALLENGE_COOKIE },
      }),
      sessionPolicy({ publicBaseDomain: domain }),
      pwnedCheck(),
      invites({ publicBaseDomain: domain }),
      adminEnrollment(),
    ],
  } satisfies BetterAuthOptions;
}

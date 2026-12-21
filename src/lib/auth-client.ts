// Il client di Better Auth delle pagine di app (03 §Better Auth; ACC-T03): stessa origine della pagina (/api/auth),
// con i client dei plugin twoFactor e passkey. Si usa solo nei componenti client.
// Con catchAllError (03, riga di ACC-T03, nota (m) della quinta revisione) una chiamata che non arriva al server non
// lancia più un'eccezione, che le pagine non intercettano: restituisce un errore con stato 500 e senza codice, e la
// pagina mostra il messaggio del servizio. Vale per tutto il client, $fetch dei plugin compreso; con un errore di rete
// gli atomi useAuthQuery dei plugin restano in caricamento senza errore (ACC-T03 non li usa; nota nella riga di
// ACC-T04). L'opzione sta solo nel tipo CreateFetchOption, non in quello delle fetchOptions: da qui la costante.
import { passkeyClient } from '@better-auth/passkey/client';
import { createAuthClient, type CreateFetchOption } from 'better-auth/client';
import { twoFactorClient } from 'better-auth/client/plugins';

const FETCH_OPTIONS: CreateFetchOption = { catchAllError: true };

export const authClient = createAuthClient({
  fetchOptions: FETCH_OPTIONS,
  plugins: [twoFactorClient(), passkeyClient()],
});

/**
 * I messaggi in italiano per i codici d'errore di Better Auth, dei suoi plugin e di SimpleWebAuthn nel browser (00 §7):
 * Better Auth risponde in inglese, quindi il suo messaggio non si mostra mai.
 */
const MESSAGES: Readonly<Record<string, string>> = {
  INVALID_EMAIL_OR_PASSWORD: 'Email o password non corrette.',
  INVALID_PASSWORD: 'Password non corretta.',
  INVALID_CODE: "Codice non valido: controlla che l'ora del telefono sia giusta e riprova.",
  INVALID_BACKUP_CODE: 'Codice di recupero non valido o già usato.',
  INVALID_TWO_FACTOR_COOKIE: 'Il tempo per inserire il codice è scaduto: rientra con email e password.',
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: 'Troppi tentativi: rientra con email e password.',
  TOTP_ALREADY_ENABLED: "L'app di autenticazione è già attiva su questo account.",
  UNAUTHORIZED: 'La sessione non è più valida: entra di nuovo.',
  AUTH_CANCELLED: 'Accesso con la passkey annullato.',
  REGISTRATION_CANCELLED: 'Registrazione della passkey annullata.',
  ERROR_CEREMONY_ABORTED: 'Operazione annullata.',
  PREVIOUSLY_REGISTERED: 'Questa passkey è già registrata.',
  ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED: 'Questa passkey è già registrata.',
  FAILED_TO_VERIFY_REGISTRATION:
    'Registrazione della passkey non riuscita: il dispositivo deve chiedere impronta, volto o PIN.',
  AUTHENTICATION_FAILED: 'Accesso con la passkey non riuscito: il dispositivo deve chiedere impronta, volto o PIN.',
  PASSKEY_NOT_FOUND: 'Passkey non riconosciuta: entra con email e password.',
  CHALLENGE_NOT_FOUND: 'Il tempo per completare la passkey è scaduto: riprova.',
  // Il recupero della password (ACC-013; riga di ACC-T04, nota (8)(e) del piano): il link già usato o scaduto, e le
  // regole di ACC-002 sulla lunghezza, che valgono per ogni password nuova (minPasswordLength 10 di emailAndPassword;
  // 128 è il massimo predefinito di Better Auth, maxPasswordLength).
  INVALID_TOKEN: 'Il link non è più valido: è già stato usato oppure è scaduto. Chiedine uno nuovo.',
  PASSWORD_TOO_SHORT: 'La password è troppo corta: deve avere almeno 10 caratteri.',
  PASSWORD_TOO_LONG: 'La password è troppo lunga: deve avere al massimo 128 caratteri.',
  // Il 500 della sessione che il server non riesce a leggere (nota (k)): con il messaggio inglese di Better Auth o con
  // quello del progetto, il testo è questo.
  FAILED_TO_GET_SESSION: 'Non è stato possibile leggere la sessione: riprova tra poco.',
  // L'errore che il client della passkey scrive da sé, con stato 500, quando il browser non registra la passkey
  // (WebAuthn assente, registrazione non completata); mai una risposta del server.
  UNKNOWN_ERROR:
    "Questo browser non è riuscito a registrare la passkey: aggiornalo o prova con un altro browser, oppure usa un'app di autenticazione.",
  // La chiusura di una sessione per id non riuscita (03 r. 123; nota (6) del piano di ACC-T04b): Better Auth ha
  // risposto { status: false } e POST /api/account/sessions/revoke risponde 500 SESSION_NOT_REVOKED.
  SESSION_NOT_REVOKED: 'La sessione non è stata chiusa: riprova.',
};

/** Il messaggio di un guasto del servizio: stato da 500 in su, 502–504 del proxy o chiamata che non arriva al server. */
const SERVICE_DOWN = 'Il servizio non risponde: controlla la connessione e riprova tra poco.';
const TOO_MANY_ATTEMPTS = 'Troppi tentativi: riprova fra qualche minuto.';

/** I codici che con uno stato da 500 in su mostrano il loro testo invece del messaggio del servizio. */
const SERVER_ERROR_CODES: ReadonlySet<string> = new Set([
  'FAILED_TO_GET_SESSION',
  'UNKNOWN_ERROR',
  'SESSION_NOT_REVOKED',
]);

/**
 * I codici degli errori del progetto (session-policy.ts, factor-enroll.ts, pwned-check.ts, two-factor-failures.ts e,
 * da ACC-T04b, gli endpoint dell'account di account.ts e il blocco di admin:reset-2fa di reset-lock.ts): il loro
 * messaggio è già in italiano e dice cosa fare, quindi si mostra così com'è. I 429 del contatore per utente del secondo
 * fattore (ACC-004; riga di ACC-T04, nota (6) del piano e nota (c) della fase test) e quello del cambio del numero di
 * recupero (RECOVERY_PHONE_TOO_SOON, 03 r. 122) dicono quanto aspettare: «Troppi tentativi…» resta per i 429 senza un
 * codice noto, come quelli del limitatore di Better Auth.
 */
const PROJECT_CODES = new Set([
  'FOREIGN_HOST_SESSION',
  'SESSION_EXPIRED',
  'ENROLLMENT_SESSION',
  'TRUST_DEVICE_NOT_ALLOWED',
  'DISABLE_SESSION_NOT_ALLOWED',
  'CREATE_SESSION_NOT_ALLOWED',
  'RECENT_STRONG_AUTH_REQUIRED',
  'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
  'LAST_FACTOR',
  'FACTOR_ENROLL_NOT_NEEDED',
  'FACTOR_ENROLL_PASSWORD_SESSION_REQUIRED',
  'FACTOR_ENROLL_LINK_INVALID',
  'FACTOR_ENROLL_OTHER_USER',
  'PASSWORD_COMPROMISED',
  'TWO_FACTOR_SLOW_DOWN',
  'TWO_FACTOR_LOCKED',
  // Endpoint dell'account (03 r. 121-123) e blocco di admin:reset-2fa (r. 183; nota (6) del piano di ACC-T04b).
  'INVALID_BODY',
  'INVALID_PHONE',
  'CURRENT_SESSION',
  'SESSION_NOT_FOUND',
  'RECOVERY_PHONE_TOO_SOON',
  'ACCOUNT_RESET_IN_PROGRESS',
  // Inviti (03 §Plugin `invites`; ACC-T06, piano (4)(d)): i rifiuti di denialApiError su invites/create, i codici del
  // corpo e dell'accettazione. INVITE_EMAIL_NOT_QUEUED, con 500, mostra il messaggio del servizio.
  'NOT_FOUND',
  'STRONG_AUTH_REQUIRED',
  'SHOP_CLOSED',
  'ACCESS_DENIED',
  'INVALID_ROLE',
  'INVALID_EMAIL',
  'ALREADY_MEMBER',
  'INVITATION_INVALID',
  'WRONG_ACCOUNT',
  'LOGIN_REQUIRED',
  'TERMS_REQUIRED',
  'INVALID_NAME',
  'INVITATION_IN_PROGRESS',
  // Pannello (07 ADM-011; ADM-T01): il link di registrazione della passkey non più valido e la variante amministratore
  // di ACC-008 (passkey registrata prima della nomina).
  'ENROLLMENT_LINK_INVALID',
  'PASSKEY_REQUIRED',
]);

/** Il testo di un codice noto: un codice di Better Auth, dei plugin o del browser, o un codice del progetto. */
function knownCodeMessage(code: string | undefined, message: string | undefined): string | undefined {
  if (code === undefined) return undefined;
  const known = MESSAGES[code];
  if (known !== undefined) return known;
  const text = message?.trim();
  return PROJECT_CODES.has(code) && text !== undefined && text !== '' ? text : undefined;
}

/**
 * Il messaggio da mostrare per un errore del client, in italiano (03, riga di ACC-T03, nota (m) della quinta revisione,
 * che aggiorna la (d)), in quest'ordine: con uno stato da 500 in su il messaggio del servizio, anche se il codice è
 * noto, tranne FAILED_TO_GET_SESSION, UNKNOWN_ERROR e SESSION_NOT_REVOKED; poi il testo di un codice noto; poi, con
 * 429, i troppi tentativi; altrimenti il testo di riserva della pagina. Il client di Better Auth mette lo stato in ogni
 * errore; le pagine passano { code, message, status } anche per le risposte di /api/account/*.
 */
export function errorMessage(
  error: { message?: string; code?: string; status?: number } | null | undefined,
  fallback: string,
): string {
  const code = error?.code;
  const status = error?.status;
  if (status !== undefined && status >= 500 && (code === undefined || !SERVER_ERROR_CODES.has(code))) {
    return SERVICE_DOWN;
  }
  const known = knownCodeMessage(code, error?.message);
  if (known !== undefined) return known;
  if (status === 429) return TOO_MANY_ATTEMPTS;
  return fallback;
}

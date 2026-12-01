// Il client di Better Auth delle pagine di app (03 §Better Auth; ACC-T03): stessa origine della pagina (/api/auth),
// con i client dei plugin twoFactor e passkey. Si usa solo nei componenti client.
import { passkeyClient } from '@better-auth/passkey/client';
import { createAuthClient } from 'better-auth/client';
import { twoFactorClient } from 'better-auth/client/plugins';

export const authClient = createAuthClient({ plugins: [twoFactorClient(), passkeyClient()] });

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
};

/**
 * I codici degli errori del progetto (session-policy.ts, factor-enroll.ts, pwned-check.ts): il loro messaggio è già in
 * italiano e dice cosa fare, quindi si mostra così com'è.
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
]);

/** Il messaggio da mostrare per un errore del client: in italiano, con il testo di riserva per i codici sconosciuti. */
export function errorMessage(error: { message?: string; code?: string } | null | undefined, fallback: string): string {
  const code = error?.code;
  if (code === undefined) return fallback;
  const known = MESSAGES[code];
  if (known !== undefined) return known;
  const message = error?.message?.trim();
  if (PROJECT_CODES.has(code) && message !== undefined && message !== '') return message;
  return fallback;
}

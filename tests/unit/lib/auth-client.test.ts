import { describe, expect, it } from 'vitest';
import { errorMessage } from '@/lib/auth-client';

// I messaggi d'errore delle pagine di login e di attivazione (00 §7: interfaccia in italiano, messaggi che dicono cosa
// fare; 03 ACC-T03, note della seconda revisione (d)). Better Auth risponde in inglese: per i suoi codici, per quelli
// dei plugin e per quelli del browser le pagine mostrano un testo del progetto; per i codici del progetto il loro
// messaggio, già in italiano; per un codice sconosciuto, o senza codice, il testo di riserva della pagina.

const FALLBACK = 'Testo di riserva della pagina.';

describe('errorMessage', () => {
  it.each([
    ['INVALID_EMAIL_OR_PASSWORD', 'Invalid email or password', 'Email o password non corrette.'],
    ['INVALID_PASSWORD', 'Invalid password', 'Password non corretta.'],
    ['INVALID_BACKUP_CODE', 'Invalid backup code', 'Codice di recupero non valido o già usato.'],
    [
      'INVALID_TWO_FACTOR_COOKIE',
      'Invalid two factor cookie',
      'Il tempo per inserire il codice è scaduto: rientra con email e password.',
    ],
  ])(
    'ACC-003: il codice %s di Better Auth mostra un testo italiano, mai il messaggio inglese',
    (code, message, text) => {
      expect(errorMessage({ code, message }, FALLBACK)).toBe(text);
    },
  );

  it('ACC-003 ACC-008: ogni codice di Better Auth, dei plugin e del browser ha un testo italiano diverso dal messaggio del server', () => {
    const codes = [
      'INVALID_CODE',
      'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE',
      'TOTP_ALREADY_ENABLED',
      'UNAUTHORIZED',
      'AUTH_CANCELLED',
      'REGISTRATION_CANCELLED',
      'ERROR_CEREMONY_ABORTED',
      'PREVIOUSLY_REGISTERED',
      'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED',
      'FAILED_TO_VERIFY_REGISTRATION',
      'AUTHENTICATION_FAILED',
      'PASSKEY_NOT_FOUND',
      'CHALLENGE_NOT_FOUND',
    ];
    for (const code of codes) {
      const text = errorMessage({ code, message: 'English message from the server' }, FALLBACK);
      expect(text, code).not.toBe('English message from the server');
      expect(text, code).not.toBe(FALLBACK);
    }
  });

  it.each([
    'LAST_FACTOR',
    'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
    'RECENT_STRONG_AUTH_REQUIRED',
    'PASSWORD_COMPROMISED',
    'SESSION_EXPIRED',
    'FACTOR_ENROLL_LINK_INVALID',
  ])('ACC-008: per il codice del progetto %s si mostra il suo messaggio, già in italiano', (code) => {
    const message = 'Messaggio italiano del progetto, che dice cosa fare.';
    expect(errorMessage({ code, message }, FALLBACK)).toBe(message);
  });

  it('ACC-003: un codice sconosciuto, un errore senza codice o un codice del progetto senza messaggio mostrano il testo di riserva', () => {
    expect(errorMessage({ code: 'SOMETHING_NEW', message: 'Something went wrong' }, FALLBACK)).toBe(FALLBACK);
    expect(errorMessage({ message: 'Too many requests' }, FALLBACK)).toBe(FALLBACK);
    expect(errorMessage(null, FALLBACK)).toBe(FALLBACK);
    expect(errorMessage(undefined, FALLBACK)).toBe(FALLBACK);
    expect(errorMessage({ code: 'LAST_FACTOR', message: '  ' }, FALLBACK)).toBe(FALLBACK);
  });
});

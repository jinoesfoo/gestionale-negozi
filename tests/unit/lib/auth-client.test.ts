import { describe, expect, it } from 'vitest';
import { errorMessage } from '@/lib/auth-client';

// I messaggi d'errore delle pagine di login e di attivazione (00 §7: interfaccia in italiano, messaggi che dicono cosa
// fare; 03 ACC-T03, note della seconda revisione (d)). Better Auth risponde in inglese: per i suoi codici, per quelli
// dei plugin e per quelli del browser le pagine mostrano un testo del progetto; per i codici del progetto il loro
// messaggio, già in italiano; per un codice sconosciuto, o senza codice, il testo di riserva della pagina. Lo stato
// della risposta viene prima (nota (m) della quinta revisione, che aggiorna la (d); describe «errorMessage con lo stato
// della risposta»): da 500 in su il messaggio del servizio anche per un codice noto, tranne FAILED_TO_GET_SESSION e
// UNKNOWN_ERROR, e con 429 un codice non noto mostra i troppi tentativi. I test del primo describe sono senza stato.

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
      'FAILED_TO_GET_SESSION',
      'UNKNOWN_ERROR',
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

// Nota (m) della quinta revisione di ACC-T03 (aggiorna la nota (d)): il messaggio si sceglie anche con lo stato della
// risposta, che il client di Better Auth mette in ogni errore, in quest'ordine. Con uno stato da 500 in su il messaggio
// del servizio, anche se il codice è noto, tranne FAILED_TO_GET_SESSION (nota (k)) e UNKNOWN_ERROR (errore del browser
// nel client della passkey), che mostrano il loro testo; poi un codice noto con il suo testo, come prima; poi il 429 con
// «Troppi tentativi…»; altrimenti il testo di riserva della pagina. Così un guasto del server, un 502–504 del proxy o
// una chiamata che non arriva al server non danno la colpa ai dati inseriti né al dispositivo.

const SERVICE_DOWN = 'Il servizio non risponde: controlla la connessione e riprova tra poco.';
const TOO_MANY_ATTEMPTS = 'Troppi tentativi: riprova fra qualche minuto.';
const REGISTRATION_FAILED =
  'Registrazione della passkey non riuscita: il dispositivo deve chiedere impronta, volto o PIN.';
const COMPROMISED = "Questa password compare negli elenchi di password trapelate in rete: scegli un'altra password.";

/** L'errore del client di Better Auth: lo stato della risposta, il codice e il messaggio, quando ci sono. */
const failure = (status: number, code?: string, message?: string) => ({ status, code, message });

describe('errorMessage con lo stato della risposta', () => {
  it.each([500, 502, 503])('ACC-003: uno stato %i senza codice mostra il messaggio del servizio', (status) => {
    expect(errorMessage(failure(status), FALLBACK)).toBe(SERVICE_DOWN);
  });

  it('ACC-003: un 500 con un codice sconosciuto (FAILED_TO_CREATE_VERIFICATION) mostra il messaggio del servizio', () => {
    const error = failure(500, 'FAILED_TO_CREATE_VERIFICATION', 'Failed to create verification');
    expect(errorMessage(error, FALLBACK)).toBe(SERVICE_DOWN);
  });

  it('ACC-003 ACC-008: FAILED_TO_VERIFY_REGISTRATION con 500 (eccezione nel salvataggio della passkey) mostra il messaggio del servizio', () => {
    const error = failure(500, 'FAILED_TO_VERIFY_REGISTRATION', 'Failed to verify registration');
    expect(errorMessage(error, FALLBACK)).toBe(SERVICE_DOWN);
  });

  it('ACC-003 ACC-008: FAILED_TO_VERIFY_REGISTRATION con 400 (verifica WebAuthn non riuscita) mostra il suo testo', () => {
    const error = failure(400, 'FAILED_TO_VERIFY_REGISTRATION', 'Failed to verify registration');
    expect(errorMessage(error, FALLBACK)).toBe(REGISTRATION_FAILED);
  });

  it('ACC-007: FAILED_TO_GET_SESSION con 500 e il messaggio inglese di Better Auth mostra il suo testo italiano', () => {
    const error = failure(500, 'FAILED_TO_GET_SESSION', 'Failed to get session');
    expect(errorMessage(error, FALLBACK)).toBe('Non è stato possibile leggere la sessione: riprova tra poco.');
  });

  it('ACC-003 ACC-008: UNKNOWN_ERROR del client della passkey, con 500 e il messaggio del browser, mostra il suo testo', () => {
    const error = failure(500, 'UNKNOWN_ERROR', 'WebAuthn is not supported in this browser');
    expect(errorMessage(error, FALLBACK)).toBe(
      "Questo browser non è riuscito a registrare la passkey: aggiornalo o prova con un altro browser, oppure usa un'app di autenticazione.",
    );
  });

  it('ACC-002 ACC-003: un codice del progetto con il suo messaggio (PASSWORD_COMPROMISED) e lo stato 500 mostra il messaggio del servizio', () => {
    expect(errorMessage(failure(500, 'PASSWORD_COMPROMISED', COMPROMISED), FALLBACK)).toBe(SERVICE_DOWN);
  });

  it('ACC-003: un codice del progetto con il suo messaggio e lo stato 429 mostra il suo messaggio, non quello dei troppi tentativi', () => {
    expect(errorMessage(failure(429, 'PASSWORD_COMPROMISED', COMPROMISED), FALLBACK)).toBe(COMPROMISED);
  });

  it('ACC-003: un 429 senza codice o con un codice sconosciuto mostra «Troppi tentativi: riprova fra qualche minuto.»', () => {
    expect(errorMessage(failure(429), FALLBACK)).toBe(TOO_MANY_ATTEMPTS);
    expect(errorMessage(failure(429, 'RATE_LIMITED', 'Too many requests'), FALLBACK)).toBe(TOO_MANY_ATTEMPTS);
  });

  it('ACC-003: un codice sconosciuto con 400 mostra il testo di riserva', () => {
    expect(errorMessage(failure(400, 'SOMETHING_NEW', 'Something went wrong'), FALLBACK)).toBe(FALLBACK);
  });
});

// I 429 del contatore per utente del secondo fattore (03 ACC-004 e §Plugin `sessionPolicy`; riga di ACC-T04: nota della
// quinta revisione di ACC-T03, nota (6) del piano e nota (c) della fase test). L'hook prima di verify-totp e
// verify-backup-code risponde 429 con un codice del progetto, TWO_FACTOR_SLOW_DOWN o TWO_FACTOR_LOCKED, e un messaggio
// italiano che dice quanto aspettare (per il blocco: 24 ore, oppure l'accesso con la passkey, che il blocco non tocca).
// I due codici stanno in PROJECT_CODES: la pagina mostra quel messaggio e non «Troppi tentativi…», che resta per i 429
// senza un codice noto, come quelli del limitatore di Better Auth; senza messaggio valgono le stesse riserve degli
// altri codici del progetto.

const COUNTER_MESSAGES: [string, string][] = [
  ['TWO_FACTOR_SLOW_DOWN', 'Troppi codici sbagliati: riprova fra 16 secondi.'],
  [
    'TWO_FACTOR_LOCKED',
    'Troppi codici sbagliati: il codice si potrà usare di nuovo fra 24 ore. Intanto puoi entrare con la passkey.',
  ],
];

describe('errorMessage per i 429 del contatore del secondo fattore', () => {
  it.each(COUNTER_MESSAGES)(
    'ACC-004: il codice %s con il suo messaggio italiano e lo stato 429 mostra il suo messaggio, non «Troppi tentativi: riprova fra qualche minuto.»',
    (code, message) => {
      expect(errorMessage(failure(429, code, message), FALLBACK)).toBe(message);
    },
  );

  it.each(COUNTER_MESSAGES)(
    'ACC-004: %s è un codice del progetto: senza stato mostra il suo messaggio, e senza messaggio (assente o vuoto) ricade come gli altri codici del progetto, «Troppi tentativi…» con 429 e il testo di riserva senza stato',
    (code, message) => {
      expect(errorMessage({ code, message }, FALLBACK), 'senza stato').toBe(message);
      expect(errorMessage(failure(429, code), FALLBACK), '429 senza messaggio').toBe(TOO_MANY_ATTEMPTS);
      expect(errorMessage(failure(429, code, '  '), FALLBACK), '429 con il messaggio vuoto').toBe(TOO_MANY_ATTEMPTS);
      expect(errorMessage({ code }, FALLBACK), 'senza stato né messaggio').toBe(FALLBACK);
    },
  );
});

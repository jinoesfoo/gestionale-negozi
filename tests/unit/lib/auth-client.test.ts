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

// I codici degli endpoint dell'account e del blocco di admin:reset-2fa (03 §Endpoint dell'account, r. 121-123; ACC-006
// e ACC-014; nota (6) del piano di ACC-T04b). La pagina /sicurezza li riceve da POST /api/account/sessions/revoke e da
// POST /api/account/recovery-phone, con un fetch che passa { code, message, status } a errorMessage, e il 409
// ACCOUNT_RESET_IN_PROGRESS anche dagli endpoint di Better Auth durante un admin:reset-2fa. Sono codici del progetto
// (PROJECT_CODES): con lo stato che hanno davvero (400, 404, 409, 429) la pagina mostra il messaggio del server, già in
// italiano, e con 429 non «Troppi tentativi…», perché RECOVERY_PHONE_TOO_SOON dice quanto aspettare. SESSION_NOT_REVOKED
// arriva con 500 (Better Auth ha risposto { status: false }): sta anche in SERVER_ERROR_CODES, con il suo testo in
// MESSAGES, perché errorMessage mostra il messaggio del servizio per ogni 5xx fuori da quell'elenco.

const ACCOUNT_CODES: [code: string, status: number, message: string][] = [
  ['INVALID_BODY', 400, 'La richiesta non è valida: ricarica la pagina e riprova.'],
  ['INVALID_PHONE', 400, 'Il numero deve iniziare con il prefisso internazionale, per esempio +39 333 123 4567.'],
  ['CURRENT_SESSION', 400, 'Questa è la sessione che stai usando: per chiuderla usa «Esci».'],
  ['SESSION_NOT_FOUND', 404, 'La sessione non esiste più: ricarica la pagina.'],
  [
    'ACCOUNT_RESET_IN_PROGRESS',
    409,
    'I metodi di accesso di questo account sono in reimpostazione: riprova più tardi.',
  ],
  ['RECOVERY_PHONE_TOO_SOON', 429, 'Hai appena cambiato il numero: riprova fra 42 secondi.'],
];

const SESSION_NOT_REVOKED = 'La sessione non è stata chiusa: riprova.';

describe('errorMessage per gli endpoint dell’account e il blocco di admin:reset-2fa', () => {
  it.each(ACCOUNT_CODES)(
    'ACC-006 ACC-014: il codice del progetto %s con il suo stato vero (%i) mostra il messaggio del server',
    (code, status, message) => {
      expect(errorMessage(failure(status, code, message), FALLBACK)).toBe(message);
    },
  );

  it.each(ACCOUNT_CODES)(
    'ACC-006 ACC-014: %s è un codice del progetto: senza stato mostra il messaggio del server, e senza messaggio il testo di riserva',
    (code, _status, message) => {
      expect(errorMessage({ code, message }, FALLBACK), 'senza stato').toBe(message);
      expect(errorMessage({ code }, FALLBACK), 'senza stato né messaggio').toBe(FALLBACK);
    },
  );

  it('ACC-006: RECOVERY_PHONE_TOO_SOON con 429 mostra il suo messaggio, non «Troppi tentativi: riprova fra qualche minuto.»', () => {
    const message = 'Hai appena cambiato il numero: riprova fra 42 secondi.';
    const text = errorMessage(failure(429, 'RECOVERY_PHONE_TOO_SOON', message), FALLBACK);
    expect(text).toBe(message);
    expect(text).not.toBe(TOO_MANY_ATTEMPTS);
  });

  it('ACC-006: SESSION_NOT_REVOKED con 500 mostra il suo testo, «La sessione non è stata chiusa: riprova.», e non il messaggio del servizio', () => {
    const text = errorMessage(failure(500, 'SESSION_NOT_REVOKED', 'Messaggio del server.'), FALLBACK);
    expect(text).toBe(SESSION_NOT_REVOKED);
    expect(text).not.toBe(SERVICE_DOWN);
    expect(errorMessage(failure(500, 'SESSION_NOT_REVOKED'), FALLBACK), '500 senza messaggio').toBe(
      SESSION_NOT_REVOKED,
    );
    expect(errorMessage({ code: 'SESSION_NOT_REVOKED' }, FALLBACK), 'senza stato').toBe(SESSION_NOT_REVOKED);
  });

  it('ACC-006 ACC-014: con uno stato da 500 in su i codici dell’account diversi da SESSION_NOT_REVOKED mostrano il messaggio del servizio', () => {
    for (const [code, , message] of ACCOUNT_CODES) {
      expect(errorMessage(failure(500, code, message), FALLBACK), code).toBe(SERVICE_DOWN);
    }
  });
});

// I codici degli endpoint degli inviti (03 ACC-010, ACC-020, ACC-021, ACC-022, r. 171-177; riga di ACC-T06, piano
// (4)(d)): il modulo di invito della pagina dei membri riceve da POST /api/auth/invites/create i rifiuti di
// denialApiError (404 NOT_FOUND, 403 STRONG_AUTH_REQUIRED, 410 SHOP_CLOSED, 403 ACCESS_DENIED) e i codici del controllo
// del corpo e dei membri; la pagina /invito/<token> riceve da POST /api/auth/invites/accept quelli dell'accettazione.
// Sono codici del progetto: con il loro stato vero la pagina mostra il messaggio del server, già in italiano.
// INVITE_EMAIL_NOT_QUEUED arriva con 500 e mostra il messaggio del servizio, come FACTOR_ENROLL_EMAIL_NOT_QUEUED.

const INVITE_CODES: [code: string, status: number, message: string][] = [
  ['NOT_FOUND', 404, 'Negozio non trovato.'],
  [
    'STRONG_AUTH_REQUIRED',
    403,
    "Per entrare come titolare serve l'accesso con la passkey o con l'app di autenticazione.",
  ],
  ['SHOP_CLOSED', 410, "Il negozio è chiuso: resta disponibile solo l'esportazione dei dati."],
  ['ACCESS_DENIED', 403, 'Il tuo ruolo non permette questa operazione.'],
  ['INVALID_ROLE', 400, 'Scegli il ruolo fra Titolare, Responsabile e Contabile.'],
  ['INVALID_EMAIL', 400, "L'indirizzo email non è valido: controllalo e riprova."],
  ['ALREADY_MEMBER', 409, 'Questa persona è già un membro attivo del negozio.'],
  ['INVITATION_INVALID', 410, "L'invito non è più valido: chiedine uno nuovo a chi te l'ha mandato."],
  ['WRONG_ACCOUNT', 409, "L'invito è per un altro indirizzo email: esci e apri di nuovo il link."],
  ['LOGIN_REQUIRED', 401, "Hai già un account: entra per accettare l'invito."],
  ['TERMS_REQUIRED', 400, 'Per accettare l’invito come titolare spunta tutte le condizioni del servizio.'],
  ['INVITATION_IN_PROGRESS', 409, "L'invito è già in fase di accettazione: riprova fra qualche secondo."],
];

describe('errorMessage per gli endpoint degli inviti', () => {
  it.each(INVITE_CODES)(
    'ACC-010 ACC-020 ACC-021 ACC-022: il codice del progetto %s con il suo stato vero (%i) mostra il messaggio del server',
    (code, status, message) => {
      expect(errorMessage(failure(status, code, message), FALLBACK)).toBe(message);
    },
  );

  it.each(INVITE_CODES)(
    'ACC-020 ACC-021: %s è un codice del progetto: senza stato mostra il messaggio del server, e senza messaggio il testo di riserva',
    (code, _status, message) => {
      expect(errorMessage({ code, message }, FALLBACK), 'senza stato').toBe(message);
      expect(errorMessage({ code }, FALLBACK), 'senza stato né messaggio').toBe(FALLBACK);
    },
  );

  it('ACC-020: INVITE_EMAIL_NOT_QUEUED con 500 mostra il messaggio del servizio', () => {
    const error = failure(500, 'INVITE_EMAIL_NOT_QUEUED', "L'email d'invito non è partita: riprova.");
    expect(errorMessage(error, FALLBACK)).toBe(SERVICE_DOWN);
  });
});

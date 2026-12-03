// Scritture di servizio esenti dal registro delle azioni (08 OPS-020): contatori e date tecniche che non sono azioni di
// una persona. Nasce in FON-T10 con il primo helper audit(); ogni area aggiunge qui le proprie, con il motivo, quando
// scrive la funzione o il lavoro (per esempio `stripe_event_record`, le prenotazioni di `trials_ending`,
// `shop_touch_activity`). A FON-T10 nessuna scrittura esente esiste ancora (nota (6) del piano): le scritture di questo
// compito (esclusioni dal webhook delle email) si registrano con `email_suppressed`. Le prime voci le aggiunge ACC-T01.

export interface AuditExemption {
  /** La funzione di piattaforma, la tabella o il lavoro che scrive. */
  readonly write: string;
  /** Perché non è un'azione da registrare. */
  readonly reason: string;
}

export const AUDIT_EXEMPT: readonly AuditExemption[] = [
  // ACC-T01 (03 §Plugin `sessionPolicy`, ACC-007).
  {
    write: 'session.lastActivityAt (enforceSessionPolicy, src/server/auth/session-policy.ts)',
    reason: "Data tecnica dell'ultima attività della sessione, aggiornata al massimo una volta al minuto (ACC-007).",
  },
  // ACC-T03 (03 §Plugin `sessionPolicy`, hook dopo /passkey/verify-authentication).
  {
    write: 'session.passkeyId (hook dopo /passkey/verify-authentication, src/server/auth/session-policy.ts)',
    reason:
      'Annota sulla sessione appena creata la passkey usata per il login; la creazione è già registrata con ' +
      'session_created.',
  },
  // ACC-T03 (03 §Plugin `sessionPolicy`, «Link di conferma per il primo fattore»).
  {
    write: 'verification, righe factor-enroll: (factor-enroll/request, src/server/auth/factor-enroll.ts)',
    reason:
      'Il link di conferma del primo fattore è solo una richiesta: la riga di registro la scrive la conferma ' +
      '(factor_enroll_confirmed). Vale anche per la cancellazione della riga di una richiesta la cui email non si ' +
      'accoda (deleteFactorEnrollRow).',
  },
  // ACC-T03, nota (q) della sesta revisione (03, riga di ACC-T03; 08 OPS-020): le altre scritture di Better Auth e
  // degli hook senza riga propria.
  {
    write: 'session.kind e session.authenticatedAt (promozione dopo /passkey/verify-registration, session-policy.ts)',
    reason: "Parte dell'aggiunta della passkey, registrata prima con passkey_added.",
  },
  {
    write: 'session.expiresAt e session.updatedAt (rinnovo della sessione di Better Auth in getSession)',
    reason:
      'Data tecnica, al più una volta al giorno (updateAge): come lastActivityAt tiene viva la sessione attiva ' +
      '(ACC-007).',
  },
  {
    write: 'passkey.counter (/passkey/verify-authentication di @better-auth/passkey)',
    reason: 'Contatore di WebAuthn aggiornato a ogni login con passkey; il login è già registrato con session_created.',
  },
  {
    write: 'twoFactor.backupCodes al login con un codice di recupero (/two-factor/verify-backup-code)',
    reason: "Il codice usato si toglie dall'elenco; il login è già registrato con session_created.",
  },
  {
    write: 'twoFactor, riga non verificata scritta o riscritta da /two-factor/enable',
    reason:
      "Un'attivazione iniziata, non ancora un fattore: l'attivazione la registra /two-factor/verify-totp con " +
      'two_factor_enabled, mai enable (ACC-008).',
  },
  {
    write:
      'twoFactor, righe non verificate cancellate alla registrazione di una passkey (deleteUnverifiedTwoFactor) e da ' +
      '/two-factor/disable quando il TOTP non era attivo (con user.twoFactorEnabled riscritto a false)',
    reason:
      'Nessun fattore cambia: la registrazione è registrata con passkey_added, e la rotazione della sessione di ' +
      '/two-factor/disable con session_created e session_revoked.',
  },
  {
    write:
      'verification, righe delle sfide WebAuthn (/passkey/generate-register-options e ' +
      'generate-authenticate-options) e della sessione provvisoria del login con TOTP (2fa-*, 2fa-attempts-*)',
    reason:
      'Sfide e contatori monouso del login o della registrazione: il login è registrato con session_created, la ' +
      'registrazione con passkey_added.',
  },
  {
    write: 'verification, righe scadute cancellate da Better Auth in findVerificationValue',
    reason:
      'Pulizia delle righe scadute di ogni tipo, al più una volta al minuto per processo (altrimenti quelle ' +
      "dell'identificatore cercato).",
  },
  // ACC-T01 (03 §Better Auth: rateLimit con storage 'database'; le regole arrivano con ACC-T04).
  {
    write: 'rateLimit (limitatore di Better Auth)',
    reason: 'Contatori delle richieste per indirizzo e percorso, scritti dal limitatore (ACC-004).',
  },
];

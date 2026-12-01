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
      '(factor_enroll_confirmed).',
  },
  // ACC-T01 (03 §Better Auth: rateLimit con storage 'database'; le regole arrivano con ACC-T04).
  {
    write: 'rateLimit (limitatore di Better Auth)',
    reason: 'Contatori delle richieste per indirizzo e percorso, scritti dal limitatore (ACC-004).',
  },
];

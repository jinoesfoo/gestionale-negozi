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
  // ACC-T04 (03, nota (11) del piano di ACC-T04; 08 OPS-020).
  {
    write:
      'verification, righe dei link di recupero della password (reset-password-sha256:, scritte da ' +
      '/request-password-reset, consumate da /reset-password e, per gli altri link dell’utente, cancellate da ' +
      'onPasswordReset, src/server/auth/password-reset.ts)',
    reason:
      'Il link è solo una richiesta di recupero: il recupero avvenuto lo registra onPasswordReset con password_reset ' +
      '(ACC-013).',
  },
  {
    write:
      'verification, riserve dell’invio del link di recupero (password-reset-sent:, scritte dall’hook ' +
      'verification.create.before e cancellate se l’email non si accoda, password-reset.ts)',
    reason: 'Data tecnica del limite di un link ogni 2 minuti per account (ACC-013), non un’azione di una persona.',
  },
  {
    write:
      'verification, cancellazione delle sessioni provvisorie del TOTP (2fa-*) dell’utente in onPasswordReset, ' +
      'nell’hook dopo /change-password (session-policy.ts) e in admin:reset-2fa (src/server/db/two-factor-reset.ts)',
    reason:
      'Pulizia che accompagna il cambio della password, registrato con password_reset o password_changed (ACC-013, ' +
      'ACC-002), o la reimpostazione del secondo fattore, registrata con two_factor_reset (ACC-014).',
  },
  {
    write: 'known_logins (hook dopo i login, src/server/auth/new-device.ts)',
    reason:
      'Elenco tecnico dei browser già visti; il primo login da un browser nuovo è registrato con new_device_login ' +
      'nella stessa istruzione (ACC-005).',
  },
  {
    write:
      'login_failures (righe scritte e cancellate dagli hook di /sign-in/email, src/server/auth/login-failures.ts, e ' +
      'cancellate da auth.cleanupLoginFailures)',
    reason: 'Contatore tecnico dei login con password falliti, per il ritardo per email (ACC-004).',
  },
  {
    write:
      'two_factor_failures (riga scritta e cancellata dagli hook del secondo fattore all’accesso, compreso alerted_at, ' +
      'src/server/auth/two-factor-failures.ts, e cancellata da auth.cleanupLoginFailures e da admin:reset-2fa)',
    reason:
      'Contatore tecnico dei tentativi sul secondo fattore, per l’attesa e il blocco (ACC-004); la cancellazione di ' +
      'admin:reset-2fa è registrata con two_factor_reset (ACC-014).',
  },
  {
    write: 'twoFactor, righe non verificate cancellate da two_factor_purge_unverified() (auth.cleanupLoginFailures)',
    reason: 'Pulizia delle attivazioni del TOTP iniziate e mai concluse: nessun fattore cambia (ACC-008).',
  },
  // ACC-T04b (03, nota (10) del piano di ACC-T04b; 08 OPS-020). Il numero di recupero (user.recoveryPhone) non è
  // esente: il cambio si registra con recovery_phone_changed.
  {
    write:
      'admin:reset-2fa (src/server/db/two-factor-reset.ts): righe di twoFactor e passkey cancellate, ' +
      'user.twoFactorEnabled e user.updatedAt, password dell’account credential sostituita, righe trust-device-*, ' +
      '2fa-*, factor-enroll:*, reset-password-sha256:* e password-reset-sent:* dell’utente in verification, righe di ' +
      'session (che per questo non hanno session_revoked) e riga di two_factor_failures',
    reason:
      'Parti della reimpostazione del secondo fattore, registrata nella stessa transazione del proprietario con ' +
      'two_factor_reset, motivo compreso (ACC-014).',
  },
  {
    write:
      'verification, riga account-reset-lock: di admin:reset-2fa (scritta prima dell’attesa, rinnovata come ' +
      'quarantena dalla reimpostazione e lasciata scadere, cancellata solo se la reimpostazione non riesce), e i cambi ' +
      'a metà delle richieste fermate con 409 ACCOUNT_RESET_IN_PROGRESS mentre il blocco vale (per esempio ' +
      '/two-factor/disable, l’attivazione del TOTP, /change-password con revokeOtherSessions)',
    reason:
      'Blocco tecnico del comando, non un’azione di una persona; i cambi lasciati a metà dalle richieste fermate li ' +
      'copre la reimpostazione riuscita con two_factor_reset (ACC-014).',
  },
  {
    write:
      'verification, riserve del cambio del numero di recupero (recovery-phone-changed:, scritte da ' +
      'reserveRecoveryPhoneChange e cancellate da releaseRecoveryPhoneChange se la scrittura del numero non riesce, ' +
      'src/server/db/auth-counters.ts, per POST /api/account/recovery-phone)',
    reason:
      'Data tecnica del limite di un cambio al minuto per utente (ACC-006): la riga di registro la scrive il cambio, ' +
      'recovery_phone_changed.',
  },
  // ACC-T05 (02 §Funzioni di piattaforma; 07 ADM-013; nota (4) del piano di ACC-T05).
  {
    write: 'shops.last_activity_at (shop_touch_activity, chiamata da requireShopAccess in src/server/auth/access.ts)',
    reason:
      'Data tecnica dell’ultima attività nel gestionale, scritta al più una volta al minuto per l’inattività dei ' +
      'negozi in prova (ADM-013), non un’azione di una persona.',
  },
  // ACC-T06 (03 §Plugin `invites`, r. 174 e 176; 02 §Funzioni di piattaforma; punto (2)(d) del piano di ACC-T06).
  {
    write:
      'invitations.claimed_at (scritta da invitation_claim, chiamata da invites/accept, e rimessa a NULL da ' +
      "un'accettazione non riuscita, src/server/auth/invites.ts)",
    reason:
      "Riserva tecnica dell'invito per 10 minuti, contro le accettazioni simultanee (ACC-020): la riga di registro la " +
      "scrive l'accettazione completata, con member_joined.",
  },
  // ACC-T06, ripianificazione dopo la revisione (R2) (03 §Registro delle azioni a livello di utente; 08 OPS-020).
  {
    write:
      'user e account (credential con la password), inserimenti di createUser e linkAccount in invites/accept ' +
      '(src/server/auth/invites.ts)',
    reason:
      "Parte della creazione dell'utente dall'invito, registrata con user_created nella transazione della membership.",
  },
  {
    write:
      "user e account, cancellazione dell'utente creato da un'accettazione non riuscita (deleteUser in undoAccept, " +
      'src/server/auth/invites.ts)',
    reason:
      "Annulla una creazione mai diventata visibile, che per questo non ha user_created: l'utente non è mai entrato.",
  },
  // ADM-T01 (07 §Area e accesso, ADM-001, ADM-011; 03 §Registro delle azioni a livello di utente; nota (11) del piano).
  {
    write:
      'user, platform_admins, passkey, session e admin_enrollment_tokens scritti da admin:grant ' +
      '(src/server/db/admin-grants.ts, con il client del proprietario)',
    reason:
      "Parte della nomina, registrata con admin_granted nella stessa transazione: la riga porta l'utente creato, la " +
      'nomina nuova, riattivata o già attiva e il numero di passkey e di sessioni cancellate.',
  },
  {
    write:
      'platform_admins.active, session e admin_enrollment_tokens scritti da admin:revoke ' +
      '(src/server/db/admin-grants.ts, con il client del proprietario)',
    reason:
      'Parte della revoca, registrata con admin_revoked nella stessa transazione, con il numero di sessioni chiuse.',
  },
  {
    write:
      'admin_enrollment_tokens.used_at (admin_enrollment_claim, chiamata da /admin-enrollment/start in ' +
      'src/server/auth/admin-enrollment.ts)',
    reason:
      'Il link si consuma aprendo la sessione enrollment, già registrata con session_created; la passkey registrata ' +
      'con quella sessione si registra con passkey_added.',
  },
  // MOD-T02 (04 MOD-008; 02 trials_ending; nota (2) del piano).
  {
    write: 'shop_modules.trial_reminder_sent_at (trials_ending, lavoro modules.trialReminders)',
    reason:
      'Prenotazione tecnica del promemoria della prova, perché parta una sola volta: non è un’azione di una persona ' +
      'e non cambia i moduli del negozio.',
  },
  // BIL-T02 (05 §Endpoint; 08 OPS-020; nota «Funzioni» del piano).
  {
    write:
      'stripe_events, riga inserita da stripe_event_record (webhook di Stripe, src/app/api/webhooks/stripe/route.ts)',
    reason:
      'Ricevuta tecnica dell’evento di Stripe, con solo id, tipo e cliente: gli effetti sul negozio li registra ' +
      'billing.sync con billing_state_changed.',
  },
  {
    write:
      'subscriptions, riga creata o aggiornata da billing_attach_checkout (cliente Stripe e sessione del Checkout, ' +
      'POST /n/<slug>/api/billing/checkout)',
    reason:
      'Parte dell’avvio del Checkout, registrato nella stessa transazione con checkout_started (piano, moduli e id ' +
      'della sessione).',
  },
  // BIL-T05 (05 §Lavoro `billing.sync`; 08 OPS-020; nota «Funzioni» del piano).
  {
    write:
      'subscriptions e colonne di stato di shops, aggiornate da billing_apply_state (lavoro billing.sync, ' +
      'src/server/billing/sync.ts)',
    reason:
      'Copia dello stato letto da Stripe: un cambio di stato del negozio si registra nella stessa transazione con ' +
      'billing_state_changed; gli altri campi (date, piano, periodo) sono la rilettura di Stripe.',
  },
  {
    write: 'shop_modules, righe plan e purchase scritte da billing_sync_modules (lavoro billing.sync)',
    reason:
      'Conseguenza delle voci dell’abbonamento Stripe, che le azioni del titolare o dell’amministratore cambiano e ' +
      'registrano a parte (Checkout, moduli, cambio di piano); la sincronizzazione le copia soltanto.',
  },
  {
    write:
      'stripe_events, campi ricavati, tentativi e segni scritti da stripe_events_mark, stripe_events_set_customer e ' +
      'stripe_events_exhausted (lavori billing.sync e billing.events.retry)',
    reason:
      'Stato tecnico dell’elaborazione degli eventi di Stripe, in una tabella di piattaforma senza dati dei negozi: ' +
      'gli effetti sul negozio li registra billing.sync con billing_state_changed.',
  },
  // BIL-T07 (05 BIL-010 e §Test; 00 R-DATI-5; 08 OPS-020; note del piano).
  {
    write:
      'shops.failure_reminder_sent_at, riservata da billing_apply_state per il secondo avviso prima della sospensione ' +
      '(lavoro billing.sync)',
    reason:
      'Riserva tecnica dell’invio di un’email, senza cambio di stato: lo stato del negozio resta payment_failed e il ' +
      'cambio successivo si registra con billing_state_changed.',
  },
  {
    write:
      'subscriptions, cliente salvato da billing_attach_checkout nel comando billing:test-clock-customer ' +
      '(src/cli/commands/billing-test-clock-customer.ts)',
    reason:
      'Registrato nella stessa transazione con la riga di piattaforma billing_test_clock_customer_created (cliente e ' +
      'test clock).',
  },
  {
    write:
      'subscriptions (cliente, abbonamento, sessione aperta, campi dell’abbonamento e date di pagamento azzerati), ' +
      'shops (stato senza abbonamento con billing_apply_state) e shop_modules (righe plan e purchase chiuse con ' +
      'billing_sync_modules) dal comando billing:reset-customer (src/cli/commands/billing-reset-customer.ts)',
    reason:
      'Registrato nella stessa transazione con la riga di piattaforma billing_customer_reset (cliente, abbonamento e ' +
      'stato del negozio di prima, stato di dopo; correzione 3 della terza revisione di BIL-T07).',
  },
  // BIL-T09 (05 BIL-013 e note del piano, decisioni 1 e 2; 02 shops_to_purge e shops_purge_notice_release; 08 OPS-020).
  {
    write:
      'shops.purge_notice_sent_at, prenotata da shops_to_purge per l’avviso prima della cancellazione (lavoro ' +
      'shops.purge)',
    reason:
      'Riserva tecnica dell’invio degli avvisi, senza cambio di stato del negozio: la cancellazione si registra con ' +
      'la riga di piattaforma shop_purged.',
  },
  {
    write:
      'shops.purge_notice_sent_at, azzerata da shops_purge_notice_release quando un avviso non si accoda (lavoro ' +
      'shops.purge)',
    reason: 'Rilascio della stessa riserva, perché l’avviso si riprovi al giro dopo: nessun cambio di stato.',
  },
  // BIL-T11 (05 BIL-016 e §Fattura elettronica; 08 OPS-020; note del piano, requisiti coperti).
  {
    write:
      'sdi_invoices, riga queued inserita da billing.sync (passo 6) e contatore sdi_document_counters ' +
      '(sdi_document_number_next)',
    reason:
      'Prenotazione tecnica del documento da emettere: l’emissione riuscita si registra con sdi_invoice_issued ' +
      '(lavoro invoicing.sdi).',
  },
  {
    write:
      'sdi_invoices, cambi di stato tecnici: error con il codice (invoicing.sdi), accepted (invoicing.pollStatus) e ' +
      'la riga queued di una riemissione',
    reason:
      'Stati di lavorazione del documento verso il fornitore SDI; si registrano l’emissione riuscita ' +
      '(sdi_invoice_issued) e il rifiuto (sdi_invoice_rejected).',
  },
  {
    write: 'sdi_invoices.files_saved_at, scritta una volta da invoicing.pollStatus (piano rivisto di BIL-T11, R4)',
    reason:
      'Segno tecnico del salvataggio di PDF e XML del documento nell’archivio della piattaforma: il documento è già ' +
      'registrato con sdi_invoice_issued.',
  },
  // ADM-T03 (07 ADM-013; 02 shops_close_inactive_trials; 08 OPS-020; nota (3) del piano).
  {
    write:
      'shops.trial_inactivity_warned_at, azzerata da shops_close_inactive_trials quando l’ultima attività del negozio ' +
      'è più recente dell’avviso (lavoro shops.closeInactiveTrials)',
    reason:
      'Rilascio tecnico della prenotazione dell’avviso di inattività dopo un accesso al gestionale o una riapertura: ' +
      'l’avviso e la chiusura si registrano con shop_inactivity_warned e shop_closed_inactive, la riapertura con ' +
      'shop_reopened, e l’accesso è la data tecnica di shop_touch_activity.',
  },
  // OPS-T08 (08 OPS-020, OPS-023, OPS-030, OPS-031; note del piano, requisiti coperti).
  {
    write:
      'exports, cambi di stato tecnici: running, ready con chiave, dimensione e scadenza, failed (lavoro ' +
      'exports.build) ed expired o failed (lavoro exports.cleanup)',
    reason:
      'Stati di lavorazione dell’esportazione: la richiesta e il download si registrano con export_requested ed ' +
      'export_downloaded.',
  },
  {
    write: 'audit_log.ip, azzerato da audit_redact_old_ips dopo 90 giorni (lavoro audit.redactIps)',
    reason: 'Oscuramento tecnico degli indirizzi IP vecchi (OPS-023): nessuna azione di una persona.',
  },
  {
    write:
      'oggetti dell’archivio dei file: lo ZIP caricato da exports.build e le versioni cancellate da exports.build ' +
      '(negozio cancellato durante la costruzione), exports.cleanup e shops.purge (seconda cancellazione)',
    reason:
      'Scritture nell’archivio, non nel database: seguono gli stati di exports e la cancellazione del negozio, ' +
      'registrata con shop_purged.',
  },
];

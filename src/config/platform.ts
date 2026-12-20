// Valori di configurazione della piattaforma e segnaposto del prodotto (specs/README.md,
// «Convenzioni di scrittura»). Nessun segreto: i segreti stanno solo nelle variabili d'ambiente.
// Il dominio di ciascun ambiente sta in PUBLIC_BASE_DOMAIN; qui c'è il dominio principale.
// Dopo FON-T01 ogni compito cambia solo la riga della propria chiave.

export const platform = {
  /** {{PRODOTTO}}: nome del prodotto. */
  productName: 'foondaco',
  /** {{SLUG}}: nome breve senza spazi. */
  slug: 'foondaco',
  /** {{DOMINIO}}: dominio principale (produzione). */
  domain: 'foondaco.com',

  /** Contatto dell'assistenza, per esempio nella pagina «Nessun negozio» del selettore /n (03 §Selettore). */
  supportEmail: 'assistenza@foondaco.com',

  /** Sottodomini che un negozio non può prendere; il CHECK su `shops` li replica (02 NEG-001). */
  reservedSubdomains: ['admin', 'app', 'clienti', 'www', 'api', 'mail', 'status', 'test', 'static', 'cdn', 'n'],

  // --- Ciclo di vita del negozio (02, 05); migrate.ts li copia in platform_config (NEG-T01) ---
  /** Giorni di tolleranza dopo un pagamento fallito prima della sospensione (05). */
  graceDays: 7,
  /** Giorni in `suspended` prima dell'annullamento e della chiusura (05). */
  suspendedDaysBeforeClose: 60,
  /** Giorni in `closed`, con la sola esportazione, prima della cancellazione dei dati (05). */
  closedRetentionDays: 30,
  /** Giorni di conservazione dei file di esportazione (02, 08 OPS-031). */
  exportRetentionDays: 7,
  /** Giorni di inattività dopo i quali un negozio in prova senza abbonamento si chiude (07 ADM-013). */
  trialInactiveDaysBeforeClose: 60,

  // --- Moduli (04) ---
  /** Durata predefinita della prova di un modulo concessa dall'amministratore (MOD-007). */
  moduleTrialDays: 14,
  /** Moduli scrivibili mentre il negozio è sospeso (MOD-006). */
  suspendedWritableModules: ['cassa'],

  // --- Fatturazione (05) ---
  /** Anni di conservazione di `issued_invoices_archive` (nessuna cancellazione automatica in fase 0). */
  issuedInvoicesRetentionYears: 10,
  invoicing: {
    /** Dicitura del regime forfettario sulle fatture [VERIFICA con il commercialista, 05]. */
    regime: "Operazione senza applicazione dell'IVA ai sensi dell'art. 1, commi 54-89, L. 190/2014",
    /** Importo oltre il quale si applica la marca da bollo (77,47 €). */
    bolloThresholdCents: 7747,
    /** Importo della marca da bollo (2,00 €). */
    bolloCents: 200,
    /**
     * La piattaforma come cedente nelle fatture elettroniche (05, note del piano di BIL-T11, decisione 8): denominazione
     * (oppure nome e cognome di una persona fisica, con companyName nullo), P.IVA, codice fiscale, sede in Italia e regime
     * fiscale (RF19, forfettario). I valori li dà l'utente: con CAMBIA l'adattatore del fornitore reale non invia
     * nulla (il fornitore finto sì). Fino all'apertura della partita IVA (gennaio 2027) partita IVA e codice fiscale
     * sono provvisori, fatti di soli zeri: l'adattatore li accetta solo nel sandbox (note della fase codice di BIL-T11).
     */
    issuer: {
      companyName: null as string | null,
      firstName: 'Piero Maria' as string | null,
      lastName: 'Giuliani' as string | null,
      vatNumber: '00000000000',
      taxCode: '00000000000',
      street: 'Via Tommaso Maestrelli, 26',
      zip: '00142',
      city: 'Roma',
      province: 'RM',
      regime: 'RF19',
    },
  },

  // --- Accesso (03 ACC-004) ---
  /** Limiti per IP delle richieste agli endpoint di accesso (finestra in secondi). */
  rateLimit: {
    signIn: { window: 900, max: 10 },
    twoFactor: { window: 900, max: 10 },
    passwordReset: { window: 900, max: 5 },
  },
  /** Ritardo dei login con password per email: dopo delayAfter fallimenti in windowMinutes, min(2^(n−4), max) s. */
  loginFailures: {
    delayAfter: 5,
    windowMinutes: 15,
    maxDelaySeconds: 30,
  },
  /** Recupero della password (03 ACC-013): al più un link ogni minIntervalSeconds per account. */
  passwordReset: {
    minIntervalSeconds: 120,
  },
  /** Validità del link di recupero della password (03 ACC-013, resetPasswordTokenExpiresIn di Better Auth). */
  passwordResetLinkMinutes: 30,
  /** Tentativi falliti del secondo fattore, per utente, in una finestra che parte dal primo fallimento. */
  twoFactorFailures: {
    /** Dopo questi tentativi ogni nuovo tentativo attende min(2^(n−5), maxDelaySeconds) secondi. */
    slowdownAfter: 5,
    maxDelaySeconds: 60,
    /** Al tentativo numero alertEmailAt parte l'email all'utente, una volta per finestra. */
    alertEmailAt: 10,
    /** Oltre questi tentativi ogni tentativo è rifiutato fino alla fine della finestra. */
    lockAfter: 30,
    windowHours: 24,
  },

  /** Secondi fattori (03 ACC-008). */
  factors: {
    /** Un fattore si aggiunge o si toglie con un accesso completato da meno di questi minuti. */
    recentAuthMinutes: 5,
    /** Validità del link di conferma del primo fattore (factor-enroll). */
    enrollLinkMinutes: 15,
    /** Durata del permesso dato alla sessione dal link confermato (factorEnrollUntil). */
    enrollWindowMinutes: 10,
    /** Intervallo minimo fra due richieste del link di conferma dello stesso utente. */
    enrollRequestIntervalSeconds: 60,
  },
  /** Timeout del controllo delle password trapelate (03 ACC-002): oltre, la password si accetta. */
  pwnedCheckTimeoutMs: 3000,
  /** Numero di telefono di recupero (03 ACC-006 e r. 122): al più un cambio ogni minIntervalSeconds per utente. */
  recoveryPhone: { minIntervalSeconds: 60 },
  /** admin:reset-2fa (03 ACC-014 e r. 183): validità del blocco dell'account e attesa delle richieste già partite. */
  twoFactorReset: { lockMinutes: 2, drainSeconds: 10 },
  /** Validità del link d'invito di un membro (03 ACC-020). */
  invitationDays: 7,

  // --- Pannello (07 ADM-009) ---
  /**
   * URL del progetto nel pannello Sentry (non il DSN); se assente la pagina Sistema non mostra il link. Il progetto
   * javascript-nextjs dell'organizzazione foondaco (OPS-T04, 08 OPS-012).
   */
  sentryProjectUrl: 'https://foondaco.sentry.io/projects/javascript-nextjs/' as string | undefined,
} as const;

export type Platform = typeof platform;

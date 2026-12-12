import { describe, expect, it } from 'vitest';
import { TEMPLATE_NAMES, renderEmail } from '@/server/email/templates';

// Modelli delle email in italiano (01 FON-T10, src/server/email/templates/): ogni modello dà oggetto, testo semplice e
// HTML. Nell'HTML ogni valore è scritto con i caratteri speciali sostituiti, così un indirizzo o un link non diventano
// codice. In FON-T10 nascono l'avviso di indirizzo escluso (FON-011) e il modello di prova (email di prova di DOM-012
// e test dei segreti cifrati); gli altri li aggiungono le aree che li usano.

describe('modelli delle email', () => {
  it('FON-011 ACC-008 ACC-004 ACC-005 ACC-013 ACC-006 ACC-020 MOD-008 BIL-018 BIL-006 BIL-010 BIL-011 BIL-014: esistono i modelli email-suppressed e prova, quelli dei secondi fattori di ACC-T03, quelli di ACC-T04, quello del numero di recupero di ACC-T04b, quello dell’invito di ACC-T06, il promemoria della prova di MOD-T02, l’avviso di fatturazione di BIL-T05 e le quattro email ai titolari di BIL-T07', () => {
    expect([...TEMPLATE_NAMES].sort()).toEqual(
      [
        'backup-codes-regenerated',
        'billing-alert',
        'email-suppressed',
        'factor-added',
        'factor-enroll-confirm',
        'factor-removed',
        'invitation',
        'new-device-login',
        'password-reset',
        'password-reset-done',
        'payment-failed',
        'payment-failed-reminder',
        'payment-restored',
        'prova',
        'recovery-phone-changed',
        'shop-suspended',
        'trial-ending',
        'two-factor-failures',
      ].sort(),
    );
  });

  it('FON-011: l’avviso di indirizzo escluso nomina l’indirizzo e il motivo, in italiano', () => {
    const bounce = renderEmail('email-suppressed', { data: { email: 'rimbalzo@example.com', reason: 'bounce' } });
    expect(bounce.subject).toContain('rimbalzo@example.com');
    expect(bounce.text).toContain('rimbalzo@example.com');
    expect(bounce.text).toContain('rimbalzo definitivo');
    expect(bounce.html).toContain('rimbalzo@example.com');

    const complaint = renderEmail('email-suppressed', { data: { email: 'spam@example.com', reason: 'complaint' } });
    expect(complaint.text).toContain('segnalazione di spam');
  });

  it('FON-011: il testo semplice non contiene marcatori HTML', () => {
    const email = renderEmail('email-suppressed', { data: { email: 'rimbalzo@example.com', reason: 'bounce' } });
    expect(email.text).not.toMatch(/<[a-z/][^>]*>/i);
    expect(email.html).toMatch(/<[a-z][^>]*>/i);
  });

  it('00§4.3: il modello di prova mostra il link facoltativo, nell’HTML con i caratteri speciali sostituiti', () => {
    const link = 'https://app.localhost/invito/abc?x=1&y="2"<3>';
    const email = renderEmail('prova', { data: {}, secrets: { link } });
    expect(email.subject.length).toBeGreaterThan(0);
    expect(email.text).toContain(link);
    expect(email.html).not.toContain(link);
    expect(email.html).toContain('&amp;');
    expect(email.html).toContain('&quot;');
    expect(email.html).toContain('&lt;3&gt;');
    expect(email.html).not.toContain('<3>');
  });

  it('00§4.3: senza link il modello di prova non scrive valori vuoti', () => {
    const email = renderEmail('prova', { data: {} });
    for (const part of [email.subject, email.text, email.html]) {
      expect(part).not.toContain('undefined');
      expect(part).not.toContain('null');
    }
  });

  // ACC-T03 (03 ACC-008 e §Plugin `sessionPolicy`): il link di conferma del primo fattore (il link è un segreto), e gli
  // avvisi di metodo di accesso aggiunto, rimosso e di codici di recupero rigenerati, con data e ora (fuso di Roma) e il
  // link alla pagina /sicurezza.
  const SECURITY_URL = 'https://app.esempio.it/sicurezza';
  const AT = '2026-11-30T12:00:00.000Z';

  it('ACC-008: il link di conferma del primo fattore sta nel testo, vale 15 minuti, e nell’HTML ha i caratteri speciali sostituiti', () => {
    const link = 'https://app.esempio.it/sicurezza/conferma/abc_DEF-123?x=1&y=2';
    const email = renderEmail('factor-enroll-confirm', { data: {}, secrets: { link } });
    expect(email.subject.length).toBeGreaterThan(0);
    expect(email.text).toContain(link);
    expect(email.text).toContain('15 minuti');
    expect(email.html).toContain('&amp;');
    expect(email.html).not.toContain(link);
  });

  it('ACC-008: l’avviso di metodo aggiunto dice quale metodo, data e ora di Roma e il link a /sicurezza', () => {
    const passkey = renderEmail('factor-added', { data: { method: 'passkey', at: AT, securityUrl: SECURITY_URL } });
    expect(passkey.subject).toMatch(/metodo di accesso è stato aggiunto/i);
    expect(passkey.text).toMatch(/passkey/i);
    expect(passkey.text).toContain('30/11/2026');
    expect(passkey.text).toContain('13:00');
    expect(passkey.text).toContain(SECURITY_URL);
    const totp = renderEmail('factor-added', { data: { method: 'totp', at: AT, securityUrl: SECURITY_URL } });
    expect(totp.text).toMatch(/app di autenticazione/i);
  });

  it('ACC-008: l’avviso di metodo rimosso dice quale metodo, data e ora e il link a /sicurezza', () => {
    const email = renderEmail('factor-removed', { data: { method: 'totp', at: AT, securityUrl: SECURITY_URL } });
    expect(email.subject).toMatch(/metodo di accesso è stato rimosso/i);
    expect(email.text).toMatch(/app di autenticazione/i);
    expect(email.text).toContain('30/11/2026');
    expect(email.text).toContain(SECURITY_URL);
  });

  it('ACC-008: l’avviso dei codici di recupero rigenerati dice data, ora e il link a /sicurezza', () => {
    const email = renderEmail('backup-codes-regenerated', { data: { at: AT, securityUrl: SECURITY_URL } });
    expect(email.subject).toMatch(/codici di recupero sono stati rigenerati/i);
    expect(email.text).toContain('30/11/2026');
    expect(email.text).toContain(SECURITY_URL);
    expect(email.text).not.toMatch(/<[a-z/][^>]*>/i);
  });

  // ACC-T04 (03 ACC-004, ACC-005, ACC-013; note della fase test (b)): l'email del browser nuovo, quella dei tentativi
  // falliti sul secondo fattore, il link di recupero della password (un segreto: arriva in `secrets`) e la conferma del
  // recupero. `at` è la data ISO, scritta nel fuso di Roma come in factor-changes.ts («il 30/11/2026 alle 13:00»: la CI
  // gira in UTC); i link sono quelli di app (/sicurezza, /recupera-password).
  const RECOVERY_URL = 'https://app.esempio.it/recupera-password';
  const ROME_AT = 'il 30/11/2026 alle 13:00';

  it('ACC-005: l’email del browser nuovo dice il dispositivo, data e ora di Roma, e di chiudere le sessioni dalla pagina Sicurezza, con il link, se non è stato l’utente', () => {
    const email = renderEmail('new-device-login', {
      data: { at: AT, device: 'Chrome su Windows', securityUrl: SECURITY_URL },
    });
    expect(email.subject.length).toBeGreaterThan(0);
    expect(email.text).toContain('Chrome su Windows');
    expect(email.text).toContain(ROME_AT);
    expect(email.text).toContain('Sicurezza');
    expect(email.text).toMatch(/chiud/i);
    expect(email.text).toMatch(/sessioni/i);
    expect(email.text).toContain(SECURITY_URL);
    expect(email.html).toContain('Chrome su Windows');
    expect(email.html).toContain(SECURITY_URL);
  });

  it('ACC-005: nell’email del browser nuovo data e ora sono quelle di Roma anche con l’ora legale, al cambio di giorno', () => {
    const email = renderEmail('new-device-login', {
      data: { at: '2026-07-15T22:30:00.000Z', device: 'Firefox su Linux', securityUrl: SECURITY_URL },
    });
    expect(email.text).toContain('il 16/07/2026 alle 00:30');
  });

  it('ACC-005: nell’HTML dell’email del browser nuovo il dispositivo ha i caratteri speciali sostituiti', () => {
    const device = 'Browser <script>alert("x")</script> & co';
    const email = renderEmail('new-device-login', { data: { at: AT, device, securityUrl: SECURITY_URL } });
    expect(email.text).toContain(device);
    expect(email.html).not.toContain(device);
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co');
  });

  it('ACC-004: l’email dei tentativi falliti sul secondo fattore dice data e ora di Roma, il numero di tentativi, di cambiare la password con il link del recupero e il link a Sicurezza', () => {
    const email = renderEmail('two-factor-failures', {
      data: { at: AT, attempts: 17, recoveryUrl: RECOVERY_URL, securityUrl: SECURITY_URL },
    });
    expect(email.subject).toMatch(/tentativi falliti/i);
    expect(email.text).toContain(ROME_AT);
    expect(email.text).toMatch(/\b17\b/);
    expect(email.text).toMatch(/tentativ/i);
    expect(email.text).toMatch(/password/i);
    expect(email.text).toContain(RECOVERY_URL);
    expect(email.text).toContain(SECURITY_URL);
    expect(email.html).toContain(RECOVERY_URL);
    expect(email.html).toContain(SECURITY_URL);
  });

  it('ACC-013: l’email del link di recupero ha il link nel testo, dice che vale 30 minuti, e nell’HTML ha i caratteri speciali sostituiti', () => {
    const link = 'https://app.esempio.it/recupera-password/abc_DEF-123?x=1&y="2"<3>';
    const email = renderEmail('password-reset', { data: {}, secrets: { link } });
    expect(email.subject.length).toBeGreaterThan(0);
    expect(email.text).toContain(link);
    expect(email.text).toContain('30 minuti');
    expect(email.html).toContain('30 minuti');
    expect(email.html).not.toContain(link);
    expect(email.html).toContain('&amp;');
    expect(email.html).toContain('&quot;');
    expect(email.html).toContain('&lt;3&gt;');
    expect(email.html).not.toContain('<3>');
  });

  it('ACC-013: l’email di conferma del recupero dice data e ora di Roma e, come rimedio, il link per un nuovo recupero e l’assistenza', () => {
    const email = renderEmail('password-reset-done', { data: { at: AT, recoveryUrl: RECOVERY_URL } });
    expect(email.subject.length).toBeGreaterThan(0);
    expect(email.text).toContain(ROME_AT);
    expect(email.text).toContain(RECOVERY_URL);
    expect(email.text).toMatch(/assistenza/i);
    expect(email.html).toContain(RECOVERY_URL);
  });

  it('ACC-004 ACC-005 ACC-013: i modelli di ACC-T04 non scrivono undefined, null né NaN, e il loro testo semplice non ha marcatori HTML', () => {
    const emails = {
      'new-device-login': renderEmail('new-device-login', {
        data: { at: AT, device: 'Chrome su Windows', securityUrl: SECURITY_URL },
      }),
      'two-factor-failures': renderEmail('two-factor-failures', {
        data: { at: AT, attempts: 10, recoveryUrl: RECOVERY_URL, securityUrl: SECURITY_URL },
      }),
      'password-reset': renderEmail('password-reset', {
        data: {},
        secrets: { link: 'https://app.esempio.it/recupera-password/abc_DEF-123' },
      }),
      'password-reset-done': renderEmail('password-reset-done', { data: { at: AT, recoveryUrl: RECOVERY_URL } }),
    };
    for (const [template, email] of Object.entries(emails)) {
      for (const [part, value] of Object.entries(email)) {
        // Con i confini di parola: «nulla» o «annullare» non sono valori vuoti.
        expect(value, `${template}, ${part}`).not.toMatch(/\b(undefined|null|NaN)\b/);
      }
      expect(email.text, `${template}: testo semplice`).not.toMatch(/<[a-z/][^>]*>/i);
      expect(email.html, `${template}: HTML`).toMatch(/<[a-z][^>]*>/i);
    }
  });

  // ACC-T04b (03 ACC-006, r. 34 e r. 122; nota (7) del piano): l'email del numero di telefono di recupero cambiato,
  // accodata dopo la scrittura del numero e della riga recovery_phone_changed. I dati sono { at, before, after,
  // securityUrl }: data e ora del cambio (ISO, scritte nel fuso di Roma come nelle altre email), il numero vecchio e il
  // nuovo già mascherati (maskPhone: + seguito da sette • e dalle ultime 4 cifre), o null per un numero assente, che il
  // modello scrive «nessuno» al posto del numero (la parola compare più volte che nell'email con i due numeri: non
  // basta che stia nel testo fisso), e il link a /sicurezza. Se non è stato l'utente, l'email dice di contattare
  // l'assistenza. Il modello scrive i numeri così come li riceve: il numero intero non arriva mai al lavoro email.send.
  // L'ordine e le etichette del numero vecchio e del nuovo non si controllano: la specifica non li fissa.
  const OLD_MASKED = '+•••••••1234';
  const NEW_MASKED = '+•••••••4567';

  /** L'email del numero di recupero cambiato, con il numero vecchio e il nuovo dati. */
  const recoveryPhoneChanged = (before: string | null, after: string | null) =>
    renderEmail('recovery-phone-changed', { data: { at: AT, before, after, securityUrl: SECURITY_URL } });

  /** Quante volte la parola compare nel testo. */
  const occurrences = (text: string, word: string): number => text.split(word).length - 1;

  it('ACC-006: l’email del numero di recupero cambiato ha un oggetto che nomina il numero di recupero', () => {
    const email = recoveryPhoneChanged(OLD_MASKED, NEW_MASKED);
    expect(email.subject.trim().length).toBeGreaterThan(0);
    expect(email.subject).toMatch(/numero/i);
    expect(email.subject).toMatch(/recupero/i);
  });

  it('ACC-006: l’email del numero di recupero cambiato dice data e ora di Roma, il numero vecchio e il nuovo mascherati così come sono, il link a /sicurezza e di contattare l’assistenza', () => {
    const email = recoveryPhoneChanged(OLD_MASKED, NEW_MASKED);
    for (const [part, value] of [
      ['testo', email.text],
      ['HTML', email.html],
    ] as const) {
      expect(value, part).toContain(ROME_AT);
      expect(value, part).toContain(OLD_MASKED);
      expect(value, part).toContain(NEW_MASKED);
      expect(value, part).toContain(SECURITY_URL);
      expect(value, part).toMatch(/assistenza/i);
    }
  });

  it('ACC-006: nell’email del numero di recupero un numero assente (null) è «nessuno», sia il vecchio sia il nuovo: la parola compare più volte che nell’email con i due numeri, quindi sta al posto del numero e non viene dal testo fisso', () => {
    const added = recoveryPhoneChanged(null, NEW_MASKED);
    expect(added.text).toContain('nessuno');
    expect(added.text).toContain(NEW_MASKED);
    expect(added.html).toContain('nessuno');
    expect(added.html).toContain(NEW_MASKED);
    const removed = recoveryPhoneChanged(OLD_MASKED, null);
    expect(removed.text).toContain('nessuno');
    expect(removed.text).toContain(OLD_MASKED);
    expect(removed.html).toContain('nessuno');
    expect(removed.html).toContain(OLD_MASKED);

    // Un modello che per null scrive una stringa vuota passerebbe i controlli qui sopra se la parola fosse già nel suo
    // testo fisso: il conteggio lo distingue, e ammette che il valore assente compaia in più punti.
    const both = recoveryPhoneChanged(OLD_MASKED, NEW_MASKED);
    for (const [variant, email] of [
      ['senza il numero vecchio', added],
      ['senza il numero nuovo', removed],
    ] as const) {
      for (const part of ['text', 'html'] as const) {
        expect(
          occurrences(email[part], 'nessuno'),
          `${variant}, ${part}: «nessuno» al posto del numero assente`,
        ).toBeGreaterThan(occurrences(both[part], 'nessuno'));
      }
    }
  });

  it('ACC-006: l’email del numero di recupero non scrive undefined, null né NaN, anche con un numero assente, e il suo testo semplice non ha marcatori HTML', () => {
    const emails = {
      'entrambi i numeri': recoveryPhoneChanged(OLD_MASKED, NEW_MASKED),
      'senza il numero vecchio': recoveryPhoneChanged(null, NEW_MASKED),
      'senza il numero nuovo': recoveryPhoneChanged(OLD_MASKED, null),
    };
    for (const [variant, email] of Object.entries(emails)) {
      for (const [part, value] of Object.entries(email)) {
        // Con i confini di parola: «nulla» o «annullare» non sono valori vuoti.
        expect(value, `${variant}, ${part}`).not.toMatch(/\b(undefined|null|NaN)\b/);
      }
      expect(email.text, `${variant}: testo semplice`).not.toMatch(/<[a-z/][^>]*>/i);
      expect(email.html, `${variant}: HTML`).toMatch(/<[a-z][^>]*>/i);
    }
  });

  // ACC-T06 (03 ACC-020; nota (4) del piano): l'email d'invito. I dati sono { shopName, roleLabel }: il nome
  // del negozio e il ruolo già in italiano (Titolare, Responsabile, Contabile); il link /invito/<token> è un segreto
  // (00 §4.3) e arriva solo in `secrets`, cifrato nel lavoro email.send. L'invito vale platform.invitationDays giorni (7).
  const INVITE_LINK = 'https://app.esempio.it/invito/abc_DEF-123?x=1&y="2"<3>';

  it('ACC-020 00§4.3: l’email d’invito nomina il negozio e il ruolo, ha il link nel testo, dice che vale 7 giorni, e nell’HTML il link ha i caratteri speciali sostituiti', () => {
    const email = renderEmail('invitation', {
      data: { shopName: 'Ferramenta Rossi', roleLabel: 'Responsabile' },
      secrets: { link: INVITE_LINK },
    });
    expect(email.subject).toContain('Ferramenta Rossi');
    for (const [part, value] of [
      ['testo', email.text],
      ['HTML', email.html],
    ] as const) {
      expect(value, part).toContain('Ferramenta Rossi');
      expect(value, part).toContain('Responsabile');
      expect(value, part).toContain('7 giorni');
    }
    expect(email.text).toContain(INVITE_LINK);
    expect(email.html).not.toContain(INVITE_LINK);
    expect(email.html).toContain('&amp;');
    expect(email.html).toContain('&quot;');
    expect(email.html).toContain('&lt;3&gt;');
    expect(email.html).not.toContain('<3>');
  });

  it('ACC-020: nell’HTML dell’email d’invito il nome del negozio ha i caratteri speciali sostituiti', () => {
    const shopName = 'Bottega <b>"Rossi"</b> & figli';
    const email = renderEmail('invitation', {
      data: { shopName, roleLabel: 'Titolare' },
      secrets: { link: 'https://app.esempio.it/invito/abc' },
    });
    expect(email.text).toContain(shopName);
    expect(email.html).not.toContain(shopName);
    expect(email.html).not.toContain('<b>');
    expect(email.html).toContain('Bottega &lt;b&gt;&quot;Rossi&quot;&lt;/b&gt; &amp; figli');
  });

  it('ACC-020: l’email d’invito non scrive undefined, null né NaN, e il suo testo semplice non ha marcatori HTML', () => {
    const email = renderEmail('invitation', {
      data: { shopName: 'Ferramenta Rossi', roleLabel: 'Contabile' },
      secrets: { link: 'https://app.esempio.it/invito/abc_DEF-123' },
    });
    for (const [part, value] of Object.entries(email)) {
      // Con i confini di parola: «nulla» o «annullare» non sono valori vuoti.
      expect(value, part).not.toMatch(/\b(undefined|null|NaN)\b/);
    }
    expect(email.text).not.toMatch(/<[a-z/][^>]*>/i);
    expect(email.html).toMatch(/<[a-z][^>]*>/i);
  });

  // MOD-T02 (04 MOD-008, MOD-005; note (4) e (5) del piano): il promemoria della prova che sta per finire, a ciascun
  // titolare. I dati sono { shopName, moduleName, endsAt, billingUrl }: il nome del negozio, il nome del modulo dal
  // registro, la fine della prova (ISO) e il link alla pagina Abbonamento del negozio. Nessun segreto.
  const TRIAL = {
    shopName: 'Ferramenta Rossi',
    moduleName: 'Magazzino AI',
    // 14:00 UTC del 9/12/2026 = 15:00 a Roma (ora solare).
    endsAt: '2026-12-09T14:00:00.000Z',
    billingUrl: 'https://app.esempio.it/n/ferramenta-rossi/abbonamento',
  };

  it('MOD-008: l’oggetto del promemoria della prova nomina il modulo e dice che la prova sta per finire', () => {
    const email = renderEmail('trial-ending', { data: TRIAL });
    expect(email.subject).toBe('La prova di Magazzino AI sta per finire');
  });

  it('MOD-008 MOD-005: il promemoria della prova nomina modulo e negozio, dice data e ora di Roma della fine, ha il link alla pagina Abbonamento e dice che, se non si attiva il modulo, i dati restano leggibili ed esportabili', () => {
    const email = renderEmail('trial-ending', { data: TRIAL });
    for (const [part, value] of [
      ['testo', email.text],
      ['HTML', email.html],
    ] as const) {
      expect(value, part).toContain('Magazzino AI');
      expect(value, part).toContain('Ferramenta Rossi');
      expect(value, part).toContain('il 09/12/2026 alle 15:00');
      expect(value, part).toContain(TRIAL.billingUrl);
      expect(value, part).toContain('Abbonamento');
      expect(value, part).toMatch(/leggibili ed esportabili/);
    }
  });

  it('MOD-008: nell’HTML del promemoria della prova il nome del negozio, il nome del modulo e il link hanno i caratteri speciali sostituiti', () => {
    const shopName = 'Bottega <b>"Rossi"</b> & figli';
    const billingUrl = 'https://app.esempio.it/n/bottega/abbonamento?x=1&y="2"<3>';
    const email = renderEmail('trial-ending', { data: { ...TRIAL, shopName, moduleName: 'Modulo <i>', billingUrl } });
    expect(email.text).toContain(shopName);
    expect(email.text).toContain(billingUrl);
    expect(email.html).not.toContain(shopName);
    expect(email.html).not.toContain('<b>');
    expect(email.html).not.toContain('<i>');
    expect(email.html).not.toContain('<3>');
    expect(email.html).toContain('Bottega &lt;b&gt;&quot;Rossi&quot;&lt;/b&gt; &amp; figli');
    expect(email.html).toContain('Modulo &lt;i&gt;');
    expect(email.html).toContain('&lt;3&gt;');
  });

  it('MOD-008: il promemoria della prova non scrive undefined, null né NaN, e il suo testo semplice non ha marcatori HTML', () => {
    const email = renderEmail('trial-ending', { data: TRIAL });
    for (const [part, value] of Object.entries(email)) {
      // Con i confini di parola: «nulla» o «annullare» non sono valori vuoti.
      expect(value, part).not.toMatch(/\b(undefined|null|NaN)\b/);
    }
    expect(email.text).not.toMatch(/<[a-z/][^>]*>/i);
    expect(email.html).toMatch(/<[a-z][^>]*>/i);
  });

  // L'avviso di fatturazione ad ADMIN_ALERT_EMAIL (05 BIL-018 e §Lavoro `billing.sync`; nota «Codice» del piano di
  // BIL-T05): un modello per tutti i tipi di avviso, con il tipo, gli id di eventi, cliente, abbonamento e contestazione
  // (mai importi né dati personali) e, per una contestazione, il link alla contestazione nel Dashboard di Stripe.
  const BILLING_ALERT_KINDS = [
    'dispute_opened',
    'dispute_unexpected_status',
    'dispute_late_win',
    'multiple_subscriptions',
    'event_expired',
    'customer_metadata_mismatch',
    'closed_shop_canceled',
    'closed_shop_cancel_failed',
    'events_exhausted',
  ] as const;

  it('BIL-018: l’avviso di una contestazione aperta nomina la contestazione e il cliente e ha il link alla contestazione nel Dashboard di Stripe', () => {
    const email = renderEmail('billing-alert', {
      data: { kind: 'dispute_opened', customerId: 'cus_123', disputeId: 'dp_456', eventIds: ['evt_789'] },
    });
    expect(email.subject).toMatch(/contestazione/i);
    expect(email.text).toContain('dp_456');
    expect(email.text).toContain('cus_123');
    expect(email.text).toContain('https://dashboard.stripe.com/disputes/dp_456');
  });

  // Correzione 5 della revisione di BIL-T05 (05 passo 6): dopo l'ultimo tentativo di annullare l'abbonamento di un
  // negozio closed l'avviso chiede di annullarlo a mano, con il link all'abbonamento nel Dashboard di Stripe.
  it('BIL-008: l’avviso dell’annullamento non riuscito nomina abbonamento e cliente, chiede l’annullamento a mano e ha il link all’abbonamento nel Dashboard di Stripe', () => {
    const email = renderEmail('billing-alert', {
      data: { kind: 'closed_shop_cancel_failed', customerId: 'cus_123', subscriptionId: 'sub_456' },
    });
    expect(email.text).toContain('sub_456');
    expect(email.text).toContain('cus_123');
    expect(email.text).toMatch(/a mano/i);
    expect(email.text).toContain('https://dashboard.stripe.com/subscriptions/sub_456');
  });

  it('BIL-006: l’avviso degli eventi esauriti elenca gli id degli eventi', () => {
    const email = renderEmail('billing-alert', {
      data: { kind: 'events_exhausted', eventIds: ['evt_a', 'evt_b'] },
    });
    expect(email.text).toContain('evt_a');
    expect(email.text).toContain('evt_b');
  });

  it('BIL-006 BIL-018: ogni tipo di avviso ha un oggetto suo, non scrive undefined, null né NaN anche senza i dati facoltativi, il testo semplice non ha marcatori HTML e nell’HTML gli id hanno i caratteri speciali sostituiti', () => {
    const subjects = new Set<string>();
    for (const kind of BILLING_ALERT_KINDS) {
      const bare = renderEmail('billing-alert', { data: { kind } });
      subjects.add(bare.subject);
      for (const part of [bare.subject, bare.text, bare.html]) {
        expect(part, kind).not.toMatch(/undefined|null|NaN/);
      }
      expect(bare.text, kind).not.toMatch(/<[a-z/][^>]*>/i);
      const odd = renderEmail('billing-alert', { data: { kind, customerId: 'cus_<b>', eventIds: ['evt_<i>'] } });
      expect(odd.html, kind).not.toContain('cus_<b>');
      expect(odd.html, kind).toContain('cus_&lt;b&gt;');
    }
    expect(subjects.size).toBe(BILLING_ALERT_KINDS.length);
  });

  // BIL-T07 (05 BIL-010, BIL-011, BIL-014; note del piano): le quattro email ai titolari attivi, accodate da billing.sync
  // dopo il commit, con il link alla pagina Abbonamento del negozio. I dati sono { shopName, billingUrl } e, per le due
  // email della tolleranza, suspendsAt (ISO), la data in cui il negozio sarà sospeso. Nessun segreto.
  const BILLING = {
    shopName: 'Ferramenta Rossi',
    billingUrl: 'https://app.esempio.it/n/ferramenta-rossi/abbonamento',
    // 9:00 UTC del 18/12/2026 = 10:00 a Roma (ora solare).
    suspendsAt: '2026-12-18T09:00:00.000Z',
  };
  const OWNER_EMAILS = [
    ['payment-failed', { data: BILLING }],
    ['payment-failed-reminder', { data: BILLING }],
    ['shop-suspended', { data: { shopName: BILLING.shopName, billingUrl: BILLING.billingUrl } }],
    ['payment-restored', { data: { shopName: BILLING.shopName, billingUrl: BILLING.billingUrl } }],
  ] as const;

  it('BIL-010: l’email del pagamento non riuscito nomina il negozio, dice data e ora di Roma della sospensione e ha il link alla pagina Abbonamento', () => {
    const email = renderEmail('payment-failed', { data: BILLING });
    expect(email.subject).toContain('Ferramenta Rossi');
    expect(email.subject).toMatch(/pagamento/i);
    for (const [part, value] of [
      ['testo', email.text],
      ['HTML', email.html],
    ] as const) {
      expect(value, part).toContain('Ferramenta Rossi');
      expect(value, part).toContain('il 18/12/2026 alle 10:00');
      expect(value, part).toMatch(/sospes/);
      expect(value, part).toContain(BILLING.billingUrl);
      expect(value, part).toContain('Abbonamento');
    }
  });

  it('BIL-010 MOD-006: il secondo avviso ha un oggetto diverso dal primo e dice di nuovo data e ora della sospensione, quali moduli resteranno usabili e che gli altri saranno in sola lettura, con il link', () => {
    const first = renderEmail('payment-failed', { data: BILLING });
    const reminder = renderEmail('payment-failed-reminder', { data: BILLING });
    expect(reminder.subject).not.toBe(first.subject);
    expect(reminder.subject).toContain('Ferramenta Rossi');
    expect(reminder.text).toContain('il 18/12/2026 alle 10:00');
    expect(reminder.text).toContain(BILLING.billingUrl);
    // I moduli che resteranno usabili vengono da platform.suspendedWritableModules (correzione 2 della seconda
    // revisione di BIL-T07).
    // Correzione 7 della terza revisione: la frase intera di modulesWhileSuspended.
    expect(reminder.text).toContain('resterà usabile solo il modulo Cassa, gli altri moduli saranno in sola lettura');
  });

  it('BIL-011 MOD-006: l’email della sospensione nomina il negozio, dice che resta usabile solo il modulo Cassa (da platform.suspendedWritableModules) e che gli altri moduli, non le pagine del negozio, sono in sola lettura, e ha il link alla pagina Abbonamento', () => {
    const email = renderEmail('shop-suspended', {
      data: { shopName: BILLING.shopName, billingUrl: BILLING.billingUrl },
    });
    expect(email.subject).toContain('Ferramenta Rossi');
    expect(email.subject).toMatch(/sospeso/);
    expect(email.text).toContain('resta usabile solo il modulo Cassa, gli altri moduli sono in sola lettura');
    expect(email.text).not.toContain('il resto');
    expect(email.text).toContain(BILLING.billingUrl);
  });

  it('BIL-014: l’email del pagamento tornato a posto nomina il negozio e dice che è di nuovo attivo, con il link', () => {
    const email = renderEmail('payment-restored', {
      data: { shopName: BILLING.shopName, billingUrl: BILLING.billingUrl },
    });
    expect(email.subject).toContain('Ferramenta Rossi');
    expect(email.text).toMatch(/di nuovo attivo/);
    expect(email.text).toContain(BILLING.billingUrl);
  });

  it('BIL-010 BIL-011 BIL-014: le quattro email hanno oggetti diversi, non scrivono undefined, null né NaN, il testo semplice non ha marcatori HTML e nell’HTML il nome del negozio ha i caratteri speciali sostituiti', () => {
    const subjects = new Set<string>();
    for (const [name, input] of OWNER_EMAILS) {
      const email = renderEmail(name, input as never);
      subjects.add(email.subject);
      for (const [part, value] of Object.entries(email)) {
        expect(value, `${name} ${part}`).not.toMatch(/\b(undefined|null|NaN)\b/);
      }
      expect(email.text, name).not.toMatch(/<[a-z/][^>]*>/i);
      const odd = renderEmail(name, { data: { ...input.data, shopName: 'Bottega <b>"Rossi"</b>' } } as never);
      expect(odd.html, name).not.toContain('<b>');
      expect(odd.html, name).toContain('Bottega &lt;b&gt;&quot;Rossi&quot;&lt;/b&gt;');
    }
    expect(subjects.size).toBe(OWNER_EMAILS.length);
  });

  it('FON-011: un modello sconosciuto è un errore', () => {
    expect(() => renderEmail('sconosciuto' as never, { data: {} } as never)).toThrow(/sconosciuto/);
  });
});

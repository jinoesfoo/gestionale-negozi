import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { platform } from '@/config/platform';
import { TEMPLATE_NAMES, renderEmail } from '@/server/email/templates';
import { SHOPS_PURGE_CRON } from '@/server/jobs/shops-purge';

// Modelli delle email in italiano (01 FON-T10, src/server/email/templates/): ogni modello dà oggetto, testo semplice e
// HTML. Nell'HTML ogni valore è scritto con i caratteri speciali sostituiti, così un indirizzo o un link non diventano
// codice. In FON-T10 nascono l'avviso di indirizzo escluso (FON-011) e il modello di prova (email di prova di DOM-012
// e test dei segreti cifrati); gli altri li aggiungono le aree che li usano.

describe('modelli delle email', () => {
  it('FON-011 ACC-008 ACC-004 ACC-005 ACC-013 ACC-006 ACC-020 MOD-008 BIL-018 BIL-006 BIL-010 BIL-011 BIL-014 BIL-013 BIL-016 ADM-012 ADM-013 OPS-030: esistono i modelli email-suppressed e prova, quelli dei secondi fattori di ACC-T03, quelli di ACC-T04, quello del numero di recupero di ACC-T04b, quello dell’invito di ACC-T06, il promemoria della prova di MOD-T02, l’avviso di fatturazione di BIL-T05, le quattro email ai titolari di BIL-T07, i due avvisi della cancellazione dei negozi di BIL-T09, l’avviso della fattura elettronica di BIL-T11 e le quattro email ai titolari di ADM-T03', () => {
    expect([...TEMPLATE_NAMES].sort()).toEqual(
      [
        'backup-codes-regenerated',
        'billing-alert',
        'email-suppressed',
        'export-failed',
        'export-ready',
        'factor-added',
        'factor-enroll-confirm',
        'factor-removed',
        'invitation',
        'invoicing-alert',
        'new-device-login',
        'password-reset',
        'password-reset-done',
        'payment-failed',
        'payment-failed-reminder',
        'payment-restored',
        'prova',
        'recovery-phone-changed',
        'shop-closed',
        'shop-closed-inactive',
        'shop-inactivity-warning',
        'shop-purge-alert',
        'shop-purge-notice',
        'shop-reopened',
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
    // BIL-T11 (05 BIL-016; note del piano, decisioni 10, 12 e 13).
    'invoice_not_issued',
    'document_rejected_only',
    'invoice_amount_mismatch',
    'refund_failed_after_credit_note',
    // Piano rivisto di BIL-T11, R14: un documento che non si compone.
    'document_not_composed',
  ] as const;

  it('BIL-016: l’avviso di un documento che non si compone (document_not_composed) nomina fattura Stripe, rimborso, motivo ed evento, e dice di emettere il documento a mano (R14)', () => {
    const email = renderEmail('billing-alert', {
      data: {
        kind: 'document_not_composed',
        customerId: 'cus_123',
        invoiceId: 'in_456',
        refundId: 're_789',
        reason: 'lines_total_mismatch',
        eventIds: ['evt_000'],
      },
    });
    expect(email.text).toContain('in_456');
    expect(email.text).toContain('re_789');
    expect(email.text).toContain('lines_total_mismatch');
    expect(email.text).toContain('evt_000');
    expect(email.text).toMatch(/a mano/i);
    const odd = renderEmail('billing-alert', { data: { kind: 'document_not_composed', reason: 'motivo-<x>' } });
    expect(odd.html).not.toContain('motivo-<x>');
  });

  it('BIL-016: l’avviso di una nota di credito in attesa della fattura (invoice_not_issued) nomina gli eventi e la fattura Stripe, dice che la nota si emette quando la fattura elettronica è emessa e ha il link alla fattura nel Dashboard di Stripe', () => {
    const email = renderEmail('billing-alert', {
      data: { kind: 'invoice_not_issued', customerId: 'cus_123', invoiceId: 'in_456', eventIds: ['evt_789'] },
    });
    expect(email.subject).toMatch(/nota di credito/i);
    expect(email.text).toContain('evt_789');
    expect(email.text).toContain('in_456');
    expect(email.text).toContain('https://dashboard.stripe.com/invoices/in_456');
  });

  it('BIL-016: l’avviso di un documento con sole righe scartate (document_rejected_only) nomina la fattura o il rimborso e dice di usare «riemetti» nel pannello dopo aver corretto la causa', () => {
    const email = renderEmail('billing-alert', {
      data: { kind: 'document_rejected_only', customerId: 'cus_123', invoiceId: 'in_456', refundId: 're_789' },
    });
    expect(email.text).toContain('in_456');
    expect(email.text).toContain('re_789');
    expect(email.text).toMatch(/riemetti/i);
  });

  it('BIL-016: l’avviso dell’importo pagato diverso dal totale (invoice_amount_mismatch) nomina la fattura, dice che si è fatturato il totale e chiede di sentire il commercialista, con il link alla fattura nel Dashboard di Stripe', () => {
    const email = renderEmail('billing-alert', {
      data: { kind: 'invoice_amount_mismatch', customerId: 'cus_123', invoiceId: 'in_456' },
    });
    expect(email.text).toContain('in_456');
    expect(email.text).toMatch(/commercialista/i);
    expect(email.text).toContain('https://dashboard.stripe.com/invoices/in_456');
  });

  it('BIL-016: l’avviso del rimborso fallito dopo la nota di credito nomina il rimborso, dice che la nota di credito è già stata emessa e ha il link al rimborso nel Dashboard di Stripe', () => {
    const email = renderEmail('billing-alert', {
      data: { kind: 'refund_failed_after_credit_note', customerId: 'cus_123', refundId: 're_789', eventIds: ['evt_1'] },
    });
    expect(email.text).toContain('re_789');
    expect(email.text).toMatch(/nota di credito/i);
    expect(email.text).toContain('https://dashboard.stripe.com/refunds/re_789');
  });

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
      const odd = renderEmail('billing-alert', {
        data: { kind, customerId: 'cus_<b>', eventIds: ['evt_<i>'], invoiceId: 'in_<u>', refundId: 're_<s>' },
      });
      expect(odd.html, kind).not.toContain('cus_<b>');
      expect(odd.html, kind).toContain('cus_&lt;b&gt;');
    }
    expect(subjects.size).toBe(BILLING_ALERT_KINDS.length);
  });

  // L'avviso della fattura elettronica ad ADMIN_ALERT_EMAIL (05 BIL-016 e §Fattura elettronica; note del piano di
  // BIL-T11, decisioni 5, 6 e 13): lo accodano invoicing.sdi, invoicing.pollStatus e la segnalazione giornaliera di
  // billing.events.retry. Solo id, numeri e stati dei documenti, mai importi né dati dei negozi (00 §4.2). I dati sono
  // { kind, shopId?, sdiInvoiceId?, sdiInvoiceIds?, documentNumber?, stripeInvoiceId?, refundId?, reason? }.
  const INVOICING_ALERT_KINDS = ['sdi_rejected', 'rejected_only', 'row_missing', 'stale_daily'] as const;

  it('BIL-016: l’avviso di un documento scartato (sdi_rejected) nomina riga, numero del documento e motivo, e dice di correggere la causa e di usare «riemetti» entro 5 giorni dallo scarto, per tenere numero e data', () => {
    const email = renderEmail('invoicing-alert', {
      data: {
        kind: 'sdi_rejected',
        shopId: 'negozio-1',
        sdiInvoiceId: 'riga-1',
        documentNumber: '12',
        stripeInvoiceId: 'in_456',
        reason: 'invoice-error',
      },
    });
    expect(email.subject).toMatch(/scartat/i);
    expect(email.text).toContain('riga-1');
    expect(email.text).toContain('12');
    expect(email.text).toContain('invoice-error');
    expect(email.text).toMatch(/riemetti/i);
    expect(email.text).toMatch(/5 giorni/);
  });

  it('BIL-016: la segnalazione giornaliera (stale_daily) elenca gli id delle righe in errore o scartate da più di un giorno', () => {
    const email = renderEmail('invoicing-alert', {
      data: { kind: 'stale_daily', sdiInvoiceIds: ['riga-a', 'riga-b'] },
    });
    expect(email.text).toContain('riga-a');
    expect(email.text).toContain('riga-b');
  });

  it('BIL-016: dal piano rivisto di BIL-T11 (R4) la segnalazione giornaliera elenca a parte, in filesMissingIds, le righe emesse senza i file salvati nell’archivio, e dice di controllare l’archivio; anche senza righe in errore', () => {
    const both = renderEmail('invoicing-alert', {
      data: { kind: 'stale_daily', sdiInvoiceIds: ['riga-a'], filesMissingIds: ['riga-f1', 'riga-f2'] },
    });
    expect(both.text).toContain('riga-a');
    expect(both.text).toContain('riga-f1');
    expect(both.text).toContain('riga-f2');
    expect(both.text).toMatch(/archivio/i);
    const onlyFiles = renderEmail('invoicing-alert', {
      data: { kind: 'stale_daily', filesMissingIds: ['riga-f3'] },
    });
    expect(onlyFiles.text).toContain('riga-f3');
    expect(onlyFiles.text).not.toMatch(/undefined|null|NaN/);
    const odd = renderEmail('invoicing-alert', { data: { kind: 'stale_daily', filesMissingIds: ['riga-<f>'] } });
    expect(odd.html).not.toContain('riga-<f>');
  });

  it('BIL-016: gli avvisi del lavoro invoicing.sdi senza riga da emettere (rejected_only, row_missing) nominano il documento Stripe', () => {
    for (const kind of ['rejected_only', 'row_missing'] as const) {
      const email = renderEmail('invoicing-alert', {
        data: { kind, shopId: 'negozio-1', stripeInvoiceId: 'in_456', refundId: 're_789' },
      });
      expect(email.text, kind).toContain('in_456');
      expect(email.text, kind).toContain('re_789');
    }
  });

  it('BIL-016: ogni tipo di avviso della fattura elettronica ha un oggetto suo, non scrive undefined, null né NaN anche senza i dati facoltativi, il testo semplice non ha marcatori HTML e nell’HTML gli id hanno i caratteri speciali sostituiti', () => {
    const subjects = new Set<string>();
    for (const kind of INVOICING_ALERT_KINDS) {
      const bare = renderEmail('invoicing-alert', { data: { kind } });
      subjects.add(bare.subject);
      for (const part of [bare.subject, bare.text, bare.html]) {
        expect(part, kind).not.toMatch(/undefined|null|NaN/);
      }
      expect(bare.text, kind).not.toMatch(/<[a-z/][^>]*>/i);
      const odd = renderEmail('invoicing-alert', {
        data: { kind, sdiInvoiceId: 'riga-<b>', sdiInvoiceIds: ['riga-<i>'], stripeInvoiceId: 'in_<u>' },
      });
      expect(odd.html, kind).not.toContain('riga-<b>');
      expect(odd.html, kind).not.toContain('riga-<i>');
      expect(odd.html, kind).not.toContain('in_<u>');
    }
    expect(subjects.size).toBe(INVOICING_ALERT_KINDS.length);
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

  // BIL-T09 (05 BIL-013; decisione 12 del piano): l'avviso della cancellazione a ogni titolare attivo, 3 giorni prima,
  // e gli avvisi ad ADMIN_ALERT_EMAIL. I dati dell'avviso ai titolari sono { shopName, purgeOn, shopUrl }: il nome del
  // negozio, il giorno della cancellazione (una data YYYY-MM-DD, scritta gg/mm/aaaa qualunque sia il fuso del processo)
  // e il link /n/<sottodominio>, che porta alla pagina del negozio chiuso (l'esportazione arriva con OPS-T08).
  // Nessun segreto. L'avviso all'amministratore ha due tipi: purge_notice (un'email per negozio: id, sottodominio e
  // giorno) e purge_failed (una per giro: per ogni negozio non riuscito una riga con id, passo in italiano e codice
  // d'errore, più che cosa controllare); mai nomi di persone né indirizzi. L'avviso ai titolari e purge_notice scrivono
  // il giorno con l'ora del giro di shops.purge, «a partire dalle 3:00 del gg/mm/aaaa» (correzioni della revisione del
  // 13/12/2026, punto 1): il lavoro gira alle 3:00 di Roma, e un negozio si cancella a partire da quell'ora. L'ora si
  // legge qui da SHOPS_PURGE_CRON, che i modelli non importano: se la pianificazione cambia, i test dei due avvisi
  // falliscono finché il testo non cambia con lei.
  // Casi aggiunti in fase test il 14/12/2026, dopo una rilettura dei test che cercava comportamenti senza un test:
  // - oggetto e prima frase dei due avvisi sono fissati per intero, come nelle correzioni della revisione (punto 1):
  //   l'avviso ai titolari nomina anche gli account delle persone del negozio che non fanno parte di altri negozi e il
  //   prodotto, purge_notice dice che cosa si cancella (righe nel database, tutte le versioni dei file nell'archivio,
  //   utenti rimasti senza altri negozi) e ha tre paragrafi, l'ultimo «Non serve nessun intervento…»;
  // - nell'avviso ai titolari il link sta nel solo paragrafo che dice che nella pagina del negozio c'è il contatto
  //   dell'assistenza, e nell'HTML è un collegamento <a href>; «i dati non si potranno più recuperare» è una frase
  //   intera, con la negazione; l'esportazione non compare in nessuna parte (oggetto, testo, HTML) e in nessuna forma
  //   (esporta-, scaric-, download), finché OPS-T08 non aggiunge la sua frase;
  // - un giorno della cancellazione che non è AAAA-MM-GG (un istante ISO, gg/mm/aaaa, cifre senza zero, mese o giorno
  //   00 od oltre misura, uno spazio prima o uno dopo, testo vuoto) è un RangeError nei due avvisi, e un tipo di avviso
  //   all'amministratore che non esiste è un errore: in tutti e due i casi il messaggio, che finisce nel log di
  //   email.send, non riporta il valore;
  // - in purge_failed oggetto e prima frase contano i negozi, al singolare con uno solo; seguono le righe dei negozi,
  //   nell'ordine degli errori, poi il «che cosa controllare» una volta sola per ogni passo non riuscito, nell'ordine
  //   del lavoro, anche con più negozi allo stesso passo; il passo avviso, e solo lui, dice di controllare
  //   purge_notice_sent_at e di azzerarlo con shops_purge_notice_release; ciascuno degli altri passi dice in che stato
  //   resta il negozio (non toccato; il database intatto e una parte dei file forse già cancellata; i file cancellati e
  //   le righe ancora nel database) e dove guardare (il Dashboard di Stripe, le variabili S3_, il log del database).
  // I testi attesi hanno gli apostrofi dei modelli: tipografici (’) negli avvisi all'amministratore, diritti (') in
  // quello ai titolari, dove nell'HTML diventano &#39;.
  const PURGE_NOTICE = {
    shopName: 'Ferramenta Rossi',
    purgeOn: '2027-01-05',
    shopUrl: 'https://app.esempio.it/n/ferramenta-rossi',
  };
  const PURGED_SHOP = '01937f10-0000-7000-8000-00000000000a';
  const NOTICE_ALERT = {
    kind: 'purge_notice',
    shopId: PURGED_SHOP,
    subdomain: 'ferramenta-rossi',
    purgeOn: '2027-01-05',
  } as const;
  const PURGE_FAILURES = [
    { shopId: '01937f10-0000-7000-8000-0000000000a1', step: 'notice', code: 'ECONNREFUSED' },
    { shopId: '01937f10-0000-7000-8000-0000000000a2', step: 'subscription', code: 'past_due' },
    { shopId: '01937f10-0000-7000-8000-0000000000a3', step: 'files', code: 'AccessDenied' },
    { shopId: '01937f10-0000-7000-8000-0000000000a4', step: 'database', code: '55000' },
  ] as const;
  /** Il passo di ogni errore, come lo scrive l'avviso purge_failed. */
  const STEP_NAMES = { notice: 'avviso', subscription: 'abbonamento', files: 'file', database: 'database' } as const;

  /** L'avviso purge_failed con un solo negozio non riuscito (PURGED_SHOP), al passo e con il codice dati. */
  const singleFailure = (step: keyof typeof STEP_NAMES, code = 'X1') =>
    renderEmail('shop-purge-alert', {
      data: { kind: 'purge_failed', failures: [{ shopId: PURGED_SHOP, step, code }] },
    });

  /**
   * I paragrafi «che cosa controllare» del testo di un avviso purge_failed: cominciano con «Passo <nome>:», mentre le
   * righe dei negozi cominciano con «Negozio» e la prima frase con «Il lavoro».
   */
  const checkParagraphs = (text: string) => text.split('\n\n').filter((part) => part.startsWith('Passo '));

  /** «Passo <nome>», la parte di un paragrafo «che cosa controllare» prima dei due punti. */
  const checkStep = (part: string) => part.slice(0, part.indexOf(':'));

  /**
   * L'ora del giro di una pianificazione «minuto ora * * *», scritta H:MM come negli avvisi: «0 3 * * *» dà «3:00».
   * Minuto e ora devono essere numeri fissi: con «*», «/», «,» o «-» il giro non ha un'ora sola da scrivere.
   */
  function cronHour(cron: string): string {
    const [minute = '', hour = ''] = cron.trim().split(/\s+/);
    const fixed = /^\d{1,2}$/;
    if (!fixed.test(minute) || !fixed.test(hour) || Number(minute) > 59 || Number(hour) > 23) {
      throw new Error(
        `La pianificazione ${cron} non ha un minuto e un'ora fissi: gli avvisi non hanno un'ora da scrivere.`,
      );
    }
    return `${Number(hour)}:${String(Number(minute)).padStart(2, '0')}`;
  }

  it('BIL-013: l’oggetto dell’avviso di cancellazione ai titolari nomina il negozio e il giorno della cancellazione (gg/mm/aaaa)', () => {
    const email = renderEmail('shop-purge-notice', { data: PURGE_NOTICE });
    expect(email.subject).toContain('Ferramenta Rossi');
    expect(email.subject).toContain('05/01/2027');
  });

  it('BIL-013: l’avviso di cancellazione dice che il negozio è chiuso, che dati e file saranno cancellati quel giorno, con il link alla pagina del negozio, e che dopo la cancellazione i dati non si recuperano; non promette l’esportazione dei dati', () => {
    const email = renderEmail('shop-purge-notice', { data: PURGE_NOTICE });
    for (const [part, value] of [
      ['testo', email.text],
      ['HTML', email.html],
    ] as const) {
      expect(value, part).toContain('Ferramenta Rossi');
      expect(value, part).toContain('05/01/2027');
      expect(value, part).toContain(PURGE_NOTICE.shopUrl);
    }
    expect(email.text).toMatch(/\bchiuso\b/);
    expect(email.text).toMatch(/\bdati\b/);
    expect(email.text).toMatch(/\bfile\b/);
    expect(email.text).toMatch(/cancellat/);
    expect(email.text).toMatch(/recuper/);
    // Da OPS-T08 la pagina del negozio chiuso ha il collegamento all'esportazione, e l'avviso la nomina (caso qui sotto).
    expect(email.text).toMatch(/esportazione/i);
  });

  // Aggiunti in fase test il 14/12/2026, dopo una rilettura dei test che cercava comportamenti senza un test: il caso
  // qui sopra cerca solo parole («chiuso», «cancellat», «recuper»…), vere anche con una frase tolta, con il senso
  // rovesciato o con il link scritto come testo semplice.
  it('BIL-013: l’avviso ai titolari ha l’oggetto e la prima frase delle correzioni della revisione del 13/12/2026 (punto 1): dati e file cancellati a partire dalle <ora> del giorno, insieme agli account delle persone del negozio che non fanno parte di altri negozi', () => {
    const hour = cronHour(SHOPS_PURGE_CRON);
    const email = renderEmail('shop-purge-notice', { data: PURGE_NOTICE });
    expect(email.subject).toBe(
      `I dati del negozio Ferramenta Rossi saranno cancellati a partire dalle ${hour} del 05/01/2027`,
    );
    const first =
      `Il negozio Ferramenta Rossi su ${platform.productName} è chiuso: a partire dalle ${hour} del 05/01/2027 i ` +
      'suoi dati e i suoi file saranno cancellati, insieme agli account delle persone del negozio che non fanno ' +
      'parte di altri negozi.';
    expect(email.text.split('\n\n')[0]).toBe(first);
    // Nella frase non ci sono caratteri che escapeHtml sostituisce.
    expect(email.html).toContain(`<p>${first}</p>`);
  });

  it('BIL-013: nell’avviso ai titolari il link alla pagina del negozio sta nel paragrafo che dice che lì c’è il contatto dell’assistenza, e nell’HTML è un collegamento <a href>', () => {
    const email = renderEmail('shop-purge-notice', { data: PURGE_NOTICE });
    const withLink = email.text.split('\n\n').filter((part) => part.includes(PURGE_NOTICE.shopUrl));
    expect(withLink).toHaveLength(1);
    expect(withLink[0]).toMatch(/pagina del negozio/);
    expect(withLink[0]).toMatch(/assistenza/);
    // Nell'HTML si legge il contenuto di ciascun paragrafo <p>…</p>, per elemento e non per riga: il caso non dipende
    // da come la cornice va a capo. La riga del prodotto in fondo ha uno stile (<p style=…>) e non conta; l'oggetto,
    // nel <title>, non ha il link. Il link di PURGE_NOTICE non ha caratteri da sostituire.
    const htmlParagraphs = [...email.html.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((match) => match[1] ?? '');
    const withAnchor = htmlParagraphs.filter((part) => part.includes(PURGE_NOTICE.shopUrl));
    expect(withAnchor).toHaveLength(1);
    const anchor = `<a href="${PURGE_NOTICE.shopUrl}">${PURGE_NOTICE.shopUrl}</a>`;
    expect(withAnchor[0]?.endsWith(` ${anchor}`), withAnchor[0]).toBe(true);
    // Prima del collegamento solo testo, con «assistenza»: l'apostrofo diritto di «dell'assistenza» nell'HTML diventa
    // &#39;, quindi si cerca solo la parola.
    expect(withAnchor[0]).toMatch(/^[^<]*assistenza[^<]*<a href="/);
  });

  it('BIL-013: l’avviso ai titolari dice, con una frase intera e con la negazione, che dopo la cancellazione i dati non si potranno più recuperare, nel testo e nell’HTML', () => {
    const email = renderEmail('shop-purge-notice', { data: PURGE_NOTICE });
    const sentence = 'Dopo la cancellazione i dati non si potranno più recuperare.';
    expect(email.text.split('\n\n')).toContain(sentence);
    expect(email.html).toContain(`<p>${sentence}</p>`);
  });

  // OPS-T08 (05 BIL-013; 08 §Esportazione e nota di BIL-T09; note del piano di OPS-T08, decisione 9): l'avviso ai
  // titolari dice, in un paragrafo suo prima di quello con il link, fino a quando si può scaricare l'esportazione, con
  // l'ora del giro di shops.purge e il giorno della cancellazione. Il collegamento resta /n/<sottodominio>, che per un
  // negozio chiuso porta alla pagina di chiusura, con «Esporta i dati».
  it('BIL-013 OPS-030: l’avviso ai titolari ha il paragrafo «Fino a prima delle <ora> del gg/mm/aaaa puoi scaricare l’esportazione completa dei dati dalla pagina del negozio.», prima di quello con il link, nel testo e nell’HTML', () => {
    const hour = cronHour(SHOPS_PURGE_CRON);
    const email = renderEmail('shop-purge-notice', { data: PURGE_NOTICE });
    const sentence = `Fino a prima delle ${hour} del 05/01/2027 puoi scaricare l'esportazione completa dei dati dalla pagina del negozio.`;
    const paragraphs = email.text.split('\n\n');
    expect(paragraphs).toContain(sentence);
    const withLink = paragraphs.findIndex((part) => part.includes(PURGE_NOTICE.shopUrl));
    expect(paragraphs.indexOf(sentence)).toBeLessThan(withLink);
    expect(email.html).toContain(`<p>${sentence.replace("'", '&#39;')}</p>`);
    // L'oggetto resta quello di BIL-T09.
    expect(email.subject).not.toMatch(/esporta/i);
  });

  it.each([
    ['2027-01-05', '05/01/2027'],
    ['2026-12-31', '31/12/2026'],
    ['2027-03-28', '28/03/2027'],
  ])(
    'BIL-013: nell’avviso di cancellazione il giorno %s si scrive %s, nell’oggetto e nel testo',
    (purgeOn, written) => {
      const email = renderEmail('shop-purge-notice', { data: { ...PURGE_NOTICE, purgeOn } });
      expect(email.subject).toContain(written);
      expect(email.text).toContain(written);
    },
  );

  it.each(['America/Los_Angeles', 'Pacific/Kiritimati'])(
    'BIL-013: il giorno della cancellazione degli avvisi non dipende dal fuso del processo (%s)',
    (timeZone) => {
      vi.stubEnv('TZ', timeZone);
      try {
        const notice = renderEmail('shop-purge-notice', { data: PURGE_NOTICE });
        const alert = renderEmail('shop-purge-alert', { data: NOTICE_ALERT });
        for (const part of [notice.subject, notice.text, alert.subject, alert.text]) {
          expect(part).toContain('05/01/2027');
        }
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  // Aggiunto in fase test il 14/12/2026 (stessa rilettura): la guardia del giorno della cancellazione, che nessun caso
  // provava. Oggi purge_on arriva da to_char(…, 'YYYY-MM-DD'); un valore in un'altra forma scriverebbe un giorno
  // sbagliato (una Date serializzata in JSON, «2027-01-04T23:00:00.000Z», è la mezzanotte di Roma del 05/01 scritta in
  // UTC: senza l'ancora di fine la guardia la prenderebbe e l'avviso direbbe 04/01/2027). È un RangeError, in entrambi
  // gli avvisi (purge_notice passa da purgeStart), e il messaggio, che finisce nel log di email.send e nell'esito del
  // lavoro, non riporta il valore. La guardia controlla la forma, non il calendario: «2027-02-30» passa, e qui non c'è.
  // Mese e giorno fuori misura dai due lati (00, oltre 12 o 31): una guardia con due cifre qualsiasi li prenderebbe. Lo
  // spazio sta da un lato solo, in due casi: senza l'ancora d'inizio passerebbe il primo, senza quella di fine il
  // secondo, e un modello che togliesse gli spazi prima del controllo li lascerebbe passare tutti e due.
  const BAD_DAYS: [label: string, purgeOn: string][] = [
    ['un istante ISO (la mezzanotte di Roma del 05/01 scritta in UTC)', '2027-01-04T23:00:00.000Z'],
    ['una data gg/mm/aaaa', '05/01/2027'],
    ['mese e giorno senza zero', '2027-1-5'],
    ['un mese oltre il 12', '2027-13-05'],
    ['un mese 00', '2027-00-05'],
    ['un giorno oltre il 31', '2027-01-32'],
    ['un giorno 00', '2027-01-00'],
    ['uno spazio prima', ' 2027-01-05'],
    ['uno spazio dopo', '2027-01-05 '],
    ['un testo vuoto', ''],
  ];

  it.each(BAD_DAYS)(
    'BIL-013: un giorno della cancellazione non nella forma AAAA-MM-GG (%s) è un RangeError senza il valore nel messaggio, nell’avviso ai titolari e nell’avviso purge_notice',
    (_label, purgeOn) => {
      const renders = {
        'shop-purge-notice': () => renderEmail('shop-purge-notice', { data: { ...PURGE_NOTICE, purgeOn } }),
        'shop-purge-alert': () => renderEmail('shop-purge-alert', { data: { ...NOTICE_ALERT, purgeOn } }),
      };
      for (const [template, render] of Object.entries(renders)) {
        let thrown: unknown;
        try {
          render();
        } catch (error) {
          thrown = error;
        }
        expect(thrown, template).toBeInstanceOf(RangeError);
        expect((thrown as Error).message, template).toMatch(/AAAA-MM-GG/);
        if (purgeOn.trim() !== '') expect((thrown as Error).message, template).not.toContain(purgeOn.trim());
      }
    },
  );

  it('BIL-013: nell’HTML dell’avviso di cancellazione il nome del negozio e il link hanno i caratteri speciali sostituiti', () => {
    const shopName = 'Bottega <b>"Rossi"</b> & figli';
    const shopUrl = 'https://app.esempio.it/n/bottega?x=1&y="2"<3>';
    const email = renderEmail('shop-purge-notice', { data: { ...PURGE_NOTICE, shopName, shopUrl } });
    expect(email.text).toContain(shopName);
    expect(email.text).toContain(shopUrl);
    expect(email.html).not.toContain(shopName);
    expect(email.html).not.toContain('<b>');
    expect(email.html).not.toContain('<3>');
    expect(email.html).toContain('Bottega &lt;b&gt;&quot;Rossi&quot;&lt;/b&gt; &amp; figli');
    expect(email.html).toContain('https://app.esempio.it/n/bottega?x=1&amp;y=&quot;2&quot;&lt;3&gt;');
  });

  it('BIL-013: l’avviso purge_notice all’amministratore ha nell’oggetto sottodominio e giorno della cancellazione (gg/mm/aaaa), e nel testo id del negozio, sottodominio e giorno', () => {
    const email = renderEmail('shop-purge-alert', { data: NOTICE_ALERT });
    expect(email.subject).toContain('ferramenta-rossi');
    expect(email.subject).toContain('05/01/2027');
    for (const [part, value] of [
      ['testo', email.text],
      ['HTML', email.html],
    ] as const) {
      expect(value, part).toContain(PURGED_SHOP);
      expect(value, part).toContain('ferramenta-rossi');
      expect(value, part).toContain('05/01/2027');
    }
    expect(email.text).toMatch(/cancell/i);
  });

  // Aggiunto in fase test il 14/12/2026 (stessa rilettura): il caso qui sopra controlla solo id, sottodominio, giorno e
  // «cancell», veri anche con un oggetto qualunque o con la frase ridotta a «sarà cancellato».
  it('BIL-013: l’avviso purge_notice all’amministratore ha l’oggetto e la prima frase delle correzioni della revisione del 13/12/2026 (punto 1): righe nel database, tutte le versioni dei file nell’archivio e utenti rimasti senza altri negozi', () => {
    const hour = cronHour(SHOPS_PURGE_CRON);
    const email = renderEmail('shop-purge-alert', { data: NOTICE_ALERT });
    expect(email.subject).toBe(`Negozio ferramenta-rossi: cancellazione a partire dalle ${hour} del 05/01/2027`);
    // «nell’archivio» con l’apostrofo tipografico (U+2019), come nel modello e nella specifica: escapeHtml non lo
    // sostituisce, mentre uno diritto nell'HTML diventerebbe &#39;.
    const first =
      `Il negozio chiuso ferramenta-rossi sarà cancellato a partire dalle ${hour} del 05/01/2027: le sue righe nel ` +
      'database, tutte le versioni dei suoi file nell’archivio e gli utenti rimasti senza altri negozi.';
    const parts = email.text.split('\n\n');
    expect(parts[0]).toBe(first);
    expect(email.html).toContain(`<p>${first}</p>`);
    // Dopo la riga con id e sottodominio, il terzo e ultimo paragrafo dice che non serve nessun intervento.
    expect(parts).toHaveLength(3);
    expect(parts[2]).toMatch(/^Non serve nessun intervento/);
  });

  it.each([
    ['l’avviso ai titolari', () => renderEmail('shop-purge-notice', { data: PURGE_NOTICE })],
    ['l’avviso purge_notice all’amministratore', () => renderEmail('shop-purge-alert', { data: NOTICE_ALERT })],
  ])(
    'BIL-013: %s scrive «a partire dalle <ora> del 05/01/2027», con l’ora del giro letta da SHOPS_PURGE_CRON (H:MM), nell’oggetto, nel testo e nell’HTML, e in ciascuna di queste parti ogni «05/01/2027» è preceduto da «<ora> del »',
    (_template, render) => {
      const hour = cronHour(SHOPS_PURGE_CRON);
      const email = render();
      for (const [part, value] of [
        ['oggetto', email.subject],
        ['testo', email.text],
        ['HTML', email.html],
      ] as const) {
        expect(value, part).toContain(`a partire dalle ${hour} del 05/01/2027`);
        // Nessun «il 05/01/2027» rimasto: ogni volta che compare, il giorno porta l'ora del giro.
        expect(occurrences(value, '05/01/2027'), part).toBe(occurrences(value, `${hour} del 05/01/2027`));
      }
    },
  );

  // Aggiunto in fase test dopo una rilettura indipendente dei test (05 BIL-T09, correzioni della revisione del
  // 13/12/2026, punto 3): l'ora è quella fissa del giro, non un istante. Un'ora calcolata da un istante con uno scarto
  // fisso, o con il fuso del processo, darebbe 3:00 il 05/01/2027 e un'altra ora con l'ora legale o in un altro fuso.
  it.each([
    ['shop-purge-notice', '2027-03-28', '28/03/2027'],
    ['shop-purge-notice', '2027-07-05', '05/07/2027'],
    ['shop-purge-alert', '2027-03-28', '28/03/2027'],
    ['shop-purge-alert', '2027-07-05', '05/07/2027'],
  ] as const)(
    'BIL-013: %s con il giorno %s scrive «a partire dalle <ora> del %s» anche con l’ora legale e qualunque sia il fuso del processo: l’ora è quella fissa del giro, non calcolata da un istante',
    (template, purgeOn, written) => {
      const hour = cronHour(SHOPS_PURGE_CRON);
      for (const timeZone of [undefined, 'America/Los_Angeles', 'Pacific/Kiritimati']) {
        if (timeZone !== undefined) vi.stubEnv('TZ', timeZone);
        try {
          // L'email si rende dopo aver cambiato il fuso del processo.
          const email =
            template === 'shop-purge-notice'
              ? renderEmail('shop-purge-notice', { data: { ...PURGE_NOTICE, purgeOn } })
              : renderEmail('shop-purge-alert', { data: { ...NOTICE_ALERT, purgeOn } });
          for (const [part, value] of [
            ['oggetto', email.subject],
            ['testo', email.text],
            ['HTML', email.html],
          ] as const) {
            const where = `${timeZone ?? 'fuso del processo'}, ${part}`;
            expect(value, where).toContain(`a partire dalle ${hour} del ${written}`);
            expect(occurrences(value, written), where).toBe(occurrences(value, `${hour} del ${written}`));
          }
        } finally {
          vi.unstubAllEnvs();
        }
      }
    },
  );

  // Aggiunto in fase test dopo una rilettura indipendente dei test: la regola è del punto 1 delle correzioni («i
  // modelli non dipendono dai lavori»), e il testo delle email non la mostra. Gli import si leggono con TypeScript,
  // come nei test di architettura: i commenti che citano src/server/jobs/ non contano.
  it('BIL-013: i modelli delle email non importano dai lavori (src/server/jobs/): l’ora degli avvisi non si legge da SHOPS_PURGE_CRON nel modello', () => {
    const dir = join(import.meta.dirname, '..', '..', '..', '..', 'src', 'server', 'email', 'templates');
    const files = readdirSync(dir).filter((name) => /\.tsx?$/.test(name));
    const imports = new Map(
      files.map((name) => [
        name,
        ts.preProcessFile(readFileSync(join(dir, name), 'utf8'), true, true).importedFiles.map((file) => file.fileName),
      ]),
    );
    // Il controllo non passa a vuoto: legge i modelli degli avvisi e trova i loro import.
    expect(files).toEqual(expect.arrayContaining(['shop-purge-notice.ts', 'shop-purge-alert.ts']));
    expect(imports.get('shop-purge-notice.ts')).toContain('./compose');
    expect(imports.get('shop-purge-alert.ts')).toContain('./shop-purge-notice');
    const fromJobs = [...imports].flatMap(([name, specifiers]) =>
      specifiers
        .filter((specifier) => specifier.split('/').includes('jobs'))
        .map((specifier) => `${name}: ${specifier}`),
    );
    expect(fromJobs).toEqual([]);
  });

  it('BIL-013: l’avviso purge_failed dice nell’oggetto quante cancellazioni non sono riuscite e ha una riga per negozio con id, passo in italiano (avviso, abbonamento, file, database) e codice d’errore, più che cosa controllare', () => {
    const email = renderEmail('shop-purge-alert', { data: { kind: 'purge_failed', failures: PURGE_FAILURES } });
    expect(email.subject).toMatch(/\b4\b/);
    expect(email.subject).toMatch(/cancell/i);
    const lines = email.text.split('\n');
    for (const failure of PURGE_FAILURES) {
      const own = lines.filter((line) => line.includes(failure.shopId));
      expect(own, `una riga per ${failure.shopId}`).toHaveLength(1);
      expect(own[0], failure.step).toContain(STEP_NAMES[failure.step]);
      expect(own[0], failure.step).toContain(failure.code);
      expect(email.html).toContain(failure.shopId);
      expect(email.html).toContain(failure.code);
    }
    expect(email.text).toMatch(/controll/i);

    const single = renderEmail('shop-purge-alert', { data: { kind: 'purge_failed', failures: [PURGE_FAILURES[2]] } });
    expect(single.subject).toMatch(/\b1\b/);
    expect(single.text).toContain(PURGE_FAILURES[2].shopId);
  });

  // Aggiunti in fase test il 14/12/2026 (stessa rilettura): il caso qui sopra ha un negozio per passo, già nell'ordine
  // del lavoro, e cerca solo «controll»: non distingue un controllo per passo da uno per errore o dai quattro sempre
  // presenti, non guarda il singolare e non dice che cosa contiene ciascun controllo.
  it('BIL-013: nell’avviso purge_failed il «che cosa controllare» compare una volta sola per ciascun passo non riuscito, nell’ordine del lavoro, dopo le righe dei negozi (nell’ordine degli errori), anche con più negozi allo stesso passo e con gli errori in un altro ordine; oggetto e prima frase contano i negozi, al singolare con uno solo', () => {
    const failures = [
      { shopId: '01937f10-0000-7000-8000-0000000000b1', step: 'database', code: '55P03' },
      { shopId: '01937f10-0000-7000-8000-0000000000b2', step: 'files', code: 'SlowDown' },
      { shopId: '01937f10-0000-7000-8000-0000000000b3', step: 'database', code: 'P0002' },
      { shopId: '01937f10-0000-7000-8000-0000000000b4', step: 'notice', code: 'Error' },
    ] as const;
    const email = renderEmail('shop-purge-alert', { data: { kind: 'purge_failed', failures } });
    const paragraphs = email.text.split('\n\n');
    expect(email.subject).toBe('Negozi chiusi: 4 cancellazioni non riuscite');
    expect(paragraphs[0]).toBe('Il lavoro shops.purge non è riuscito ad avvisare o a cancellare 4 negozi chiusi.');
    expect(paragraphs.slice(1, 5)).toEqual(
      failures.map(
        (failure) => `Negozio ${failure.shopId}: passo ${STEP_NAMES[failure.step]}, codice ${failure.code}.`,
      ),
    );
    // Poi i controlli, e nient'altro: il passo abbonamento non è fallito e non ha il suo.
    expect(paragraphs.slice(5).map(checkStep)).toEqual(['Passo avviso', 'Passo file', 'Passo database']);

    for (const step of ['notice', 'subscription', 'files', 'database'] as const) {
      const single = singleFailure(step);
      expect(single.subject, step).toBe('Negozi chiusi: 1 cancellazione non riuscita');
      expect(single.text.split('\n\n')[0], step).toBe(
        'Il lavoro shops.purge non è riuscito ad avvisare o a cancellare 1 negozio chiuso.',
      );
      expect(checkParagraphs(single.text).map(checkStep), step).toEqual([`Passo ${STEP_NAMES[step]}`]);
    }
  });

  it('BIL-013: nell’avviso purge_failed il passo avviso dice come rimediare a un avviso rimasto prenotato: controllare purge_notice_sent_at del negozio e azzerarlo con shops_purge_notice_release; gli altri passi non lo dicono', () => {
    const email = singleFailure('notice', 'ECONNREFUSED');
    const check = checkParagraphs(email.text).find((part) => part.startsWith('Passo avviso:'));
    expect(check).toBeDefined();
    expect(check).toContain('purge_notice_sent_at');
    expect(check).toContain('shops_purge_notice_release');
    // «_» non è fra i caratteri che escapeHtml sostituisce.
    expect(email.html).toContain('purge_notice_sent_at');
    expect(email.html).toContain('shops_purge_notice_release');
    for (const step of ['subscription', 'files', 'database'] as const) {
      const other = singleFailure(step);
      expect(other.text, step).not.toContain('purge_notice_sent_at');
      expect(other.text, step).not.toContain('shops_purge_notice_release');
    }
  });

  // Il passo avviso ha il caso qui sopra; per gli altri tre le frasi chiave del loro «che cosa controllare»: in che
  // stato resta il negozio (che cosa è già cancellato e che cosa no) e dove guardare. Nessuna ha caratteri che
  // escapeHtml sostituisce.
  it.each([
    ['subscription', ['il negozio non è stato toccato', 'Dashboard di Stripe']],
    [
      'files',
      ['il database del negozio non è stato toccato', 'una parte dei file potrebbe essere già cancellata', 'S3_'],
    ],
    [
      'database',
      [
        'i file del negozio sono stati cancellati',
        'le righe del negozio sono ancora nel database',
        'il log del worker e quello del database',
      ],
    ],
  ] as const)(
    'BIL-013: nell’avviso purge_failed il «che cosa controllare» del passo %s dice all’amministratore in che stato resta il negozio e dove guardare, nel testo e nell’HTML',
    (step, phrases) => {
      const email = singleFailure(step);
      const checks = checkParagraphs(email.text);
      expect(checks).toHaveLength(1);
      for (const phrase of phrases) {
        expect(checks[0], phrase).toContain(phrase);
        expect(email.html, phrase).toContain(phrase);
      }
    },
  );

  it('BIL-013: gli avvisi all’amministratore non contengono indirizzi email, e i due tipi hanno oggetti diversi', () => {
    const notice = renderEmail('shop-purge-alert', { data: NOTICE_ALERT });
    const failed = renderEmail('shop-purge-alert', { data: { kind: 'purge_failed', failures: PURGE_FAILURES } });
    expect(notice.subject).not.toBe(failed.subject);
    for (const [kind, email] of [
      ['purge_notice', notice],
      ['purge_failed', failed],
    ] as const) {
      for (const [part, value] of Object.entries(email)) expect(value, `${kind}, ${part}`).not.toContain('@');
    }
  });

  it('BIL-013: nell’HTML dell’avviso purge_failed il codice d’errore ha i caratteri speciali sostituiti', () => {
    const code = '<b>Rifiutato</b>&';
    const email = renderEmail('shop-purge-alert', {
      data: { kind: 'purge_failed', failures: [{ shopId: PURGED_SHOP, step: 'database', code }] },
    });
    expect(email.text).toContain(code);
    expect(email.html).not.toContain('<b>');
    expect(email.html).toContain('&lt;b&gt;Rifiutato&lt;/b&gt;&amp;');
  });

  it('BIL-013: l’avviso ai titolari e i due avvisi all’amministratore non scrivono undefined, null né NaN, e il loro testo semplice non ha marcatori HTML', () => {
    const emails = {
      'shop-purge-notice': renderEmail('shop-purge-notice', { data: PURGE_NOTICE }),
      'shop-purge-alert purge_notice': renderEmail('shop-purge-alert', { data: NOTICE_ALERT }),
      'shop-purge-alert purge_failed': renderEmail('shop-purge-alert', {
        data: { kind: 'purge_failed', failures: PURGE_FAILURES },
      }),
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

  // Aggiunto in fase test il 14/12/2026 (stessa rilettura): il ramo default di shop-purge-alert, per dati arrivati dal
  // lavoro email.send con un tipo che non esiste. Lo switch copre già tutti i tipi, quindi senza quel ramo il typecheck
  // resta verde e il modello restituirebbe undefined senza errore.
  it('BIL-013: un avviso all’amministratore di un tipo che non esiste è un errore, senza il tipo nel messaggio', () => {
    for (const data of [{ kind: 'purge_done_x7' }, {}]) {
      const where = JSON.stringify(data);
      let thrown: unknown;
      try {
        renderEmail('shop-purge-alert', { data } as never);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, where).toBeInstanceOf(Error);
      expect((thrown as Error).message, where).toMatch(/sconosciuto/);
      expect((thrown as Error).message, where).not.toContain('purge_done_x7');
    }
  });

  // ADM-T03 (07 ADM-012 e ADM-013; note (6) del piano e (d) della fase test, 17/12/2026): quattro email a ciascun
  // titolare attivo del negozio, senza segreti (i link portano a pagine che richiedono il login).
  // - shop-closed (chiusura dal pannello) con { shopName, keepUntil, shopUrl }: il negozio è chiuso, i dati restano fino
  //   al giorno keepUntil (il giorno di Roma di closed_at + closedRetentionDays, AAAA-MM-GG, scritto gg/mm/aaaa) e poi
  //   si cancellano, e per riaprirlo si scrive all'assistenza (platform.supportEmail), con il link al negozio
  //   (<app>/n/<sottodominio>). Il motivo della chiusura NON c'è: i dati non hanno il campo e resta nel registro
  //   (scelta dell'utente, 17/12/2026); un motivo passato comunque nei dati non compare;
  // - shop-closed-inactive (chiusura del lavoro shops.closeInactiveTrials) con gli stessi dati: chiuso per inattività,
  //   con la stessa parte sui dati e sull'assistenza; oggetto diverso da shop-closed;
  // - shop-reopened con { shopName, shopUrl }: il negozio è di nuovo aperto, in prova, con il link;
  // - shop-inactivity-warning con { shopName, closeOn, shopUrl } (closeOn è il giorno di Roma dell'avviso più 7 giorni,
  //   AAAA-MM-GG): se non viene usato il negozio sarà chiuso dal gg/mm/aaaa, e basta entrare nel gestionale (il link)
  //   per tenerlo aperto.
  // Un giorno (keepUntil, closeOn) non nella forma AAAA-MM-GG è un RangeError con «AAAA-MM-GG» nel messaggio e senza il
  // valore, come nell'avviso di cancellazione di BIL-T09; il giorno si scrive gg/mm/aaaa qualunque sia il fuso.
  const SHOP_URL = 'https://app.esempio.it/n/ferramenta-rossi';
  const CLOSED = { shopName: 'Ferramenta Rossi', keepUntil: '2027-01-16', shopUrl: SHOP_URL };
  const REOPENED = { shopName: 'Ferramenta Rossi', shopUrl: SHOP_URL };
  const WARNING = { shopName: 'Ferramenta Rossi', closeOn: '2026-12-24', shopUrl: SHOP_URL };

  /** Le quattro email di ADM-T03 con i dati d'esempio. */
  const adminShopEmails = () => ({
    'shop-closed': renderEmail('shop-closed', { data: CLOSED }),
    'shop-closed-inactive': renderEmail('shop-closed-inactive', { data: CLOSED }),
    'shop-reopened': renderEmail('shop-reopened', { data: REOPENED }),
    'shop-inactivity-warning': renderEmail('shop-inactivity-warning', { data: WARNING }),
  });

  it('ADM-012: l’email della chiusura dal pannello (shop-closed) nomina il negozio, dice che è chiuso, che i dati restano fino al gg/mm/aaaa e poi si cancellano, e ha il link al negozio', () => {
    const email = renderEmail('shop-closed', { data: CLOSED });
    expect(email.subject).toContain('Ferramenta Rossi');
    expect(email.subject).toMatch(/chius/);
    for (const [part, value] of [
      ['testo', email.text],
      ['HTML', email.html],
    ] as const) {
      expect(value, part).toContain('Ferramenta Rossi');
      expect(value, part).toContain('16/01/2027');
      expect(value, part).toContain(SHOP_URL);
      expect(value, part).toContain(platform.supportEmail);
    }
    expect(email.text).toMatch(/\bchiuso\b/);
    expect(email.text).toMatch(/\bdati\b/);
    expect(email.text).toMatch(/cancellat/);
    expect(email.text).not.toMatch(/inattiv/);
  });

  it('ADM-012: nell’email di chiusura l’indirizzo dell’assistenza (platform.supportEmail) sta nel paragrafo che dice come riaprire il negozio', () => {
    for (const template of ['shop-closed', 'shop-closed-inactive'] as const) {
      const email = renderEmail(template, { data: CLOSED });
      const withSupport = email.text.split('\n\n').filter((part) => part.includes(platform.supportEmail));
      expect(withSupport, template).toHaveLength(1);
      expect(withSupport[0], template).toMatch(/riapr/);
    }
  });

  it('ADM-012: l’email di chiusura non contiene mai un motivo: i dati non hanno il campo, e un motivo passato comunque non compare in nessuna parte', () => {
    const reason = 'Richiesta riservata del titolare 4815';
    const email = renderEmail('shop-closed', { data: { ...CLOSED, reason } } as never);
    for (const [part, value] of Object.entries(email)) {
      expect(value, part).not.toContain(reason);
      expect(value, part).not.toMatch(/\bmotiv/i);
    }
    expect(email).toEqual(renderEmail('shop-closed', { data: CLOSED }));
  });

  it('ADM-013: l’email della chiusura per inattività (shop-closed-inactive) dice che il negozio è stato chiuso per inattività, con la stessa parte sui dati (fino al gg/mm/aaaa, poi cancellati), il link e l’assistenza; l’oggetto è diverso da quello della chiusura dal pannello', () => {
    const email = renderEmail('shop-closed-inactive', { data: CLOSED });
    expect(email.subject).toContain('Ferramenta Rossi');
    expect(email.subject).not.toBe(renderEmail('shop-closed', { data: CLOSED }).subject);
    for (const [part, value] of [
      ['testo', email.text],
      ['HTML', email.html],
    ] as const) {
      expect(value, part).toContain('Ferramenta Rossi');
      expect(value, part).toContain('16/01/2027');
      expect(value, part).toContain(SHOP_URL);
      expect(value, part).toContain(platform.supportEmail);
    }
    expect(email.text).toMatch(/\bchiuso\b/);
    expect(email.text).toMatch(/inattivit/);
    expect(email.text).toMatch(/cancellat/);
  });

  it('ADM-012: l’email della riapertura (shop-reopened) nomina il negozio, dice che è di nuovo aperto, in prova, e ha il link al negozio', () => {
    const email = renderEmail('shop-reopened', { data: REOPENED });
    expect(email.subject).toContain('Ferramenta Rossi');
    for (const [part, value] of [
      ['testo', email.text],
      ['HTML', email.html],
    ] as const) {
      expect(value, part).toContain('Ferramenta Rossi');
      expect(value, part).toContain(SHOP_URL);
    }
    expect(email.text).toMatch(/\baperto\b/);
    expect(email.text).toMatch(/\bprova\b/);
    expect(email.html).toContain(`<a href="${SHOP_URL}">`);
  });

  it('ADM-013: l’avviso di inattività (shop-inactivity-warning) dice che, se non viene usato, il negozio sarà chiuso dal gg/mm/aaaa, e che basta entrare nel gestionale dal link per tenerlo aperto', () => {
    const email = renderEmail('shop-inactivity-warning', { data: WARNING });
    expect(email.subject).toContain('Ferramenta Rossi');
    for (const [part, value] of [
      ['testo', email.text],
      ['HTML', email.html],
    ] as const) {
      expect(value, part).toContain('Ferramenta Rossi');
      expect(value, part).toContain('24/12/2026');
      expect(value, part).toContain(SHOP_URL);
    }
    expect(email.text).toMatch(/chius/);
    expect(email.text).toMatch(/gestionale/);
    expect(email.html).toContain(`<a href="${SHOP_URL}">`);
  });

  it.each([
    ['2027-01-16', '16/01/2027'],
    ['2026-12-31', '31/12/2026'],
    ['2027-03-28', '28/03/2027'],
  ])('ADM-012 ADM-013: il giorno %s si scrive %s nel testo delle email di chiusura e dell’avviso', (day, written) => {
    const emails = [
      renderEmail('shop-closed', { data: { ...CLOSED, keepUntil: day } }),
      renderEmail('shop-closed-inactive', { data: { ...CLOSED, keepUntil: day } }),
      renderEmail('shop-inactivity-warning', { data: { ...WARNING, closeOn: day } }),
    ];
    for (const email of emails) expect(email.text).toContain(written);
  });

  it.each(['America/Los_Angeles', 'Pacific/Kiritimati'])(
    'ADM-012 ADM-013: il giorno delle email di chiusura e dell’avviso non dipende dal fuso del processo (%s)',
    (timeZone) => {
      vi.stubEnv('TZ', timeZone);
      try {
        expect(renderEmail('shop-closed', { data: CLOSED }).text).toContain('16/01/2027');
        expect(renderEmail('shop-closed-inactive', { data: CLOSED }).text).toContain('16/01/2027');
        expect(renderEmail('shop-inactivity-warning', { data: WARNING }).text).toContain('24/12/2026');
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.each(BAD_DAYS)(
    'ADM-012 ADM-013: un giorno non nella forma AAAA-MM-GG (%s) è un RangeError senza il valore nel messaggio, nelle email di chiusura e nell’avviso',
    (_label, day) => {
      const renders = {
        'shop-closed': () => renderEmail('shop-closed', { data: { ...CLOSED, keepUntil: day } }),
        'shop-closed-inactive': () => renderEmail('shop-closed-inactive', { data: { ...CLOSED, keepUntil: day } }),
        'shop-inactivity-warning': () => renderEmail('shop-inactivity-warning', { data: { ...WARNING, closeOn: day } }),
      };
      for (const [template, render] of Object.entries(renders)) {
        let thrown: unknown;
        try {
          render();
        } catch (error) {
          thrown = error;
        }
        expect(thrown, template).toBeInstanceOf(RangeError);
        expect((thrown as Error).message, template).toMatch(/AAAA-MM-GG/);
        if (day.trim() !== '') expect((thrown as Error).message, template).not.toContain(day.trim());
      }
    },
  );

  it('ADM-012 ADM-013: nell’HTML delle quattro email il nome del negozio e il link hanno i caratteri speciali sostituiti', () => {
    const shopName = 'Bottega <b>"Rossi"</b> & figli';
    const shopUrl = 'https://app.esempio.it/n/bottega?x=1&y="2"<3>';
    const emails = {
      'shop-closed': renderEmail('shop-closed', { data: { ...CLOSED, shopName, shopUrl } }),
      'shop-closed-inactive': renderEmail('shop-closed-inactive', { data: { ...CLOSED, shopName, shopUrl } }),
      'shop-reopened': renderEmail('shop-reopened', { data: { shopName, shopUrl } }),
      'shop-inactivity-warning': renderEmail('shop-inactivity-warning', { data: { ...WARNING, shopName, shopUrl } }),
    };
    for (const [template, email] of Object.entries(emails)) {
      expect(email.text, template).toContain(shopName);
      expect(email.text, template).toContain(shopUrl);
      expect(email.html, template).not.toContain(shopName);
      expect(email.html, template).not.toContain('<b>');
      expect(email.html, template).not.toContain('<3>');
      expect(email.html, template).toContain('Bottega &lt;b&gt;&quot;Rossi&quot;&lt;/b&gt; &amp; figli');
      expect(email.html, template).toContain('https://app.esempio.it/n/bottega?x=1&amp;y=&quot;2&quot;&lt;3&gt;');
    }
  });

  it('ADM-012 ADM-013: le quattro email hanno oggetti diversi, non scrivono undefined, null né NaN, il testo semplice non ha marcatori HTML e l’HTML sì', () => {
    const emails = adminShopEmails();
    const subjects = Object.values(emails).map((email) => email.subject);
    expect(new Set(subjects).size).toBe(subjects.length);
    for (const [template, email] of Object.entries(emails)) {
      for (const [part, value] of Object.entries(email)) {
        // Con i confini di parola: «nulla» o «annullare» non sono valori vuoti.
        expect(value, `${template}, ${part}`).not.toMatch(/\b(undefined|null|NaN)\b/);
      }
      expect(email.text, `${template}: testo semplice`).not.toMatch(/<[a-z/][^>]*>/i);
      expect(email.html, `${template}: HTML`).toMatch(/<[a-z][^>]*>/i);
    }
  });

  // OPS-T08 (08 OPS-030, §Esportazione; note del piano, decisione 6 (i)): le due email del lavoro exports.build, solo a
  // chi ha chiesto l'esportazione (se è ancora un membro attivo con data.export), senza segreti: il link porta alla
  // pagina /n/<sottodominio>/esporta, che richiede il login, e il file si scarica da lì con un link firmato di 15
  // minuti, mai nell'email.
  // - export-ready con { shopName, exportsUrl, expiresAt }: l'esportazione dei dati del negozio è pronta, si scarica
  //   dalla pagina (il link) fino a expiresAt (data ISO, scritta con when(): «il gg/mm/aaaa alle HH:MM» di Roma), poi
  //   si cancella;
  // - export-failed con { shopName, exportsUrl }: l'esportazione non è riuscita e si può chiedere di nuovo dalla pagina
  //   (il link).
  const EXPORTS_URL = 'https://app.esempio.it/n/ferramenta-rossi/esporta';
  const READY = { shopName: 'Ferramenta Rossi', exportsUrl: EXPORTS_URL, expiresAt: '2026-12-28T03:10:00.000Z' };
  const FAILED = { shopName: 'Ferramenta Rossi', exportsUrl: EXPORTS_URL };

  it('OPS-030: l’email export-ready nomina il negozio (anche nell’oggetto), dice che l’esportazione è pronta, ha il link alla pagina di esportazione e dice fino a quando si scarica, il gg/mm/aaaa alle HH:MM di Roma', () => {
    const email = renderEmail('export-ready', { data: READY });
    expect(email.subject).toContain('Ferramenta Rossi');
    expect(email.subject).toMatch(/esportazione/i);
    expect(email.subject).toMatch(/pronta/i);
    for (const [part, value] of [
      ['testo', email.text],
      ['HTML', email.html],
    ] as const) {
      expect(value, part).toContain('Ferramenta Rossi');
      expect(value, part).toContain(EXPORTS_URL);
      // Le 03:10 UTC del 28/12 sono le 04:10 di Roma (ora solare).
      expect(value, part).toContain('il 28/12/2026 alle 04:10');
    }
    expect(email.text).toMatch(/pronta/);
    expect(email.text).toMatch(/scaric/);
    const htmlAnchor = `<a href="${EXPORTS_URL}">${EXPORTS_URL}</a>`;
    expect(email.html).toContain(htmlAnchor);
  });

  // Piano rivisto di OPS-T08 dopo la prima revisione (08, 22/12/2026, R2): per un negozio chiuso il lavoro passa anche
  // purgeAt (data ISO delle 3:00 di Roma del giorno più vicino in cui il negozio può essere cancellato). Se purgeAt
  // viene prima di expiresAt, l'email non promette la scadenza: dice che il negozio è chiuso e che il file si scarica
  // fino a prima delle 3:00 di quel giorno, quando i dati del negozio e il file saranno cancellati. Altrimenti il testo è
  // quello di sempre.
  it('OPS-031 BIL-013: export-ready con purgeAt prima di expiresAt dice che il negozio è chiuso e che il file si scarica fino a prima delle 3:00 del gg/mm/aaaa di Roma, quando dati e file saranno cancellati; la scadenza non compare', () => {
    // Le 02:00 UTC del 24/12 sono le 3:00 di Roma (ora solare).
    const email = renderEmail('export-ready', { data: { ...READY, purgeAt: '2026-12-24T02:00:00.000Z' } });
    for (const [part, value] of [
      ['testo', email.text],
      ['HTML', email.html],
    ] as const) {
      expect(value, part).toContain('Ferramenta Rossi');
      expect(value, part).toContain(EXPORTS_URL);
      expect(value, part).toContain('prima delle 3:00 del 24/12/2026');
      expect(value, part).not.toContain('il 28/12/2026 alle 04:10');
    }
    expect(email.text).toMatch(/chius/);
    expect(email.text).toMatch(/cancellat/);
    expect(email.subject).toBe(renderEmail('export-ready', { data: READY }).subject);

    // Ora legale: le 01:00 UTC del 24/07 sono le 3:00 di Roma.
    const summer = renderEmail('export-ready', {
      data: { ...READY, expiresAt: '2026-07-28T10:00:00.000Z', purgeAt: '2026-07-24T01:00:00.000Z' },
    });
    expect(summer.text).toContain('prima delle 3:00 del 24/07/2026');
  });

  it('OPS-031: export-ready con purgeAt dopo expiresAt, o uguale, è identica a quella senza purgeAt', () => {
    const plain = renderEmail('export-ready', { data: READY });
    for (const purgeAt of ['2027-01-05T02:00:00.000Z', READY.expiresAt]) {
      expect(renderEmail('export-ready', { data: { ...READY, purgeAt } }), purgeAt).toEqual(plain);
    }
  });

  it('OPS-031: export-ready con purgeAt che non è una data ISO è un errore, come per expiresAt', () => {
    expect(() => renderEmail('export-ready', { data: { ...READY, purgeAt: 'domani' } })).toThrow(RangeError);
  });

  it('OPS-030: l’email export-failed nomina il negozio (anche nell’oggetto), dice che l’esportazione non è riuscita e che si può chiedere di nuovo dalla pagina, con il link', () => {
    const email = renderEmail('export-failed', { data: FAILED });
    expect(email.subject).toContain('Ferramenta Rossi');
    expect(email.subject).toMatch(/esportazione/i);
    expect(email.text).toContain('Ferramenta Rossi');
    expect(email.text).toMatch(/non è riuscita/);
    expect(email.text).toMatch(/di nuovo/);
    expect(email.text).toContain(EXPORTS_URL);
    expect(email.html).toContain(`<a href="${EXPORTS_URL}">${EXPORTS_URL}</a>`);
    expect(email.subject).not.toBe(renderEmail('export-ready', { data: READY }).subject);
  });

  it('OPS-030: nelle due email dell’esportazione il nome del negozio e il link hanno nell’HTML i caratteri speciali sostituiti; nessuna scrive undefined, null né NaN, e il testo semplice non ha marcatori HTML', () => {
    const shopName = 'Bottega <b>"Rossi"</b> & figli';
    const exportsUrl = 'https://app.esempio.it/n/bottega/esporta?x=1&y="2"<3>';
    const emails = {
      'export-ready': renderEmail('export-ready', { data: { ...READY, shopName, exportsUrl } }),
      'export-failed': renderEmail('export-failed', { data: { shopName, exportsUrl } }),
    };
    for (const [template, email] of Object.entries(emails)) {
      expect(email.text, template).toContain(shopName);
      expect(email.html, template).not.toContain('<b>');
      expect(email.html, template).toContain('Bottega &lt;b&gt;&quot;Rossi&quot;&lt;/b&gt; &amp; figli');
      expect(email.html, template).toContain(
        'https://app.esempio.it/n/bottega/esporta?x=1&amp;y=&quot;2&quot;&lt;3&gt;',
      );
      for (const [part, value] of Object.entries(email)) {
        expect(value, `${template}, ${part}`).not.toMatch(/\b(undefined|null|NaN)\b/);
      }
      // Il nome del negozio contiene apposta <b>: i marcatori si cercano nel resto del testo.
      expect(email.text.replaceAll(shopName, ''), template).not.toMatch(/<[a-z/][^>]*>/i);
    }
  });

  it('FON-011: un modello sconosciuto è un errore', () => {
    expect(() => renderEmail('sconosciuto' as never, { data: {} } as never)).toThrow(/sconosciuto/);
  });
});

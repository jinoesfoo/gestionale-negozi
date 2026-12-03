import { describe, expect, it } from 'vitest';
import { TEMPLATE_NAMES, renderEmail } from '@/server/email/templates';

// Modelli delle email in italiano (01 FON-T10, src/server/email/templates/): ogni modello dà oggetto, testo semplice e
// HTML. Nell'HTML ogni valore è scritto con i caratteri speciali sostituiti, così un indirizzo o un link non diventano
// codice. In FON-T10 nascono l'avviso di indirizzo escluso (FON-011) e il modello di prova (email di prova di DOM-012
// e test dei segreti cifrati); gli altri li aggiungono le aree che li usano.

describe('modelli delle email', () => {
  it('FON-011 ACC-008: esistono i modelli email-suppressed e prova, e quelli dei secondi fattori di ACC-T03', () => {
    expect([...TEMPLATE_NAMES].sort()).toEqual(
      [
        'backup-codes-regenerated',
        'email-suppressed',
        'factor-added',
        'factor-enroll-confirm',
        'factor-removed',
        'prova',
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

  it('FON-011: un modello sconosciuto è un errore', () => {
    expect(() => renderEmail('sconosciuto' as never, { data: {} } as never)).toThrow(/sconosciuto/);
  });
});

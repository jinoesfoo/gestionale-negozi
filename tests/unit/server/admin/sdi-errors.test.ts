import { describe, expect, it } from 'vitest';
import { sdiErrorLabel } from '@/server/admin/sdi-errors';

// L'errore di una fattura elettronica nell'elenco del pannello (07 ADM-014; ADM-T03, note (10) del piano e (b) della
// fase test, 17/12/2026), funzione pura di src/server/admin/sdi-errors.ts: sdiErrorLabel(codice) dà null per null,
// altrimenti un testo italiano che contiene il codice salvato in sdi_invoices.error così com'è, con una spiegazione
// breve per i codici noti del fornitore e dello SDI: http_<n>, network, timeout, not_configured, issuer_placeholder,
// unknown_state, bad_response, not_found («rifiutato dal fornitore o documento non trovato», nota di BIL-T11 in 05) ed
// error:<codice SDI>. Un codice sconosciuto (anche unknown, quello di providerErrorCode) ha un testo generico con il
// codice. In fase test il modulo non esiste: il file fallisce al caricamento.

const KNOWN = [
  'http_402',
  'http_500',
  'network',
  'timeout',
  'not_configured',
  'issuer_placeholder',
  'unknown_state',
  'bad_response',
  'not_found',
  'error:00404',
];

/** Il testo con il codice sostituito da un segnaposto: la spiegazione, senza il codice. */
function explanation(code: string): string {
  const label = sdiErrorLabel(code);
  expect(label, code).not.toBeNull();
  return label!.split(code).join('<codice>');
}

describe('sdiErrorLabel', () => {
  it('ADM-014: nessun errore (null) non ha testo', () => {
    expect(sdiErrorLabel(null)).toBeNull();
  });

  it.each(KNOWN)('ADM-014: il codice noto %s ha un testo che lo contiene, con una spiegazione', (code) => {
    const label = sdiErrorLabel(code);
    expect(label).toEqual(expect.any(String));
    expect(label).toContain(code);
    expect(label!.length).toBeGreaterThan(code.length + 10);
    expect(label).not.toMatch(/\b(undefined|null|NaN)\b/);
    expect(label).not.toMatch(/<[a-z/][^>]*>/i);
  });

  it.each(KNOWN)('ADM-014: la spiegazione del codice noto %s non è quella generica dei codici sconosciuti', (code) => {
    expect(explanation(code)).not.toBe(explanation('zz_codice_nuovo'));
  });

  it('ADM-014: not_found dice «non trovato», come la nota di BIL-T11', () => {
    expect(sdiErrorLabel('not_found')).toMatch(/non trovato/);
  });

  it('ADM-014: un codice error:<codice SDI> nomina lo SDI', () => {
    expect(sdiErrorLabel('error:00404')).toMatch(/SDI/);
  });

  it.each(['zz_codice_nuovo', 'unknown', 'ECONNRESET'])(
    'ADM-014: un codice sconosciuto (%s) ha comunque un testo che lo contiene',
    (code) => {
      const label = sdiErrorLabel(code);
      expect(label).toContain(code);
      expect(label!.length).toBeGreaterThan(code.length);
    },
  );
});

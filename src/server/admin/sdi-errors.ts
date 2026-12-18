// L'errore di una fattura elettronica negli elenchi del pannello (07 ADM-014; ADM-T03, note (10) del piano e (b) della
// fase test, 17/12/2026; 05 §Fattura elettronica e nota di BIL-T11 su not_found). Funzione pura: il codice salvato in
// sdi_invoices.error resta sempre nel testo, così com'è, con una spiegazione breve per i codici noti del fornitore e
// dello SDI; un codice sconosciuto ha un testo generico.

/** Le spiegazioni dei codici fissi del fornitore (src/server/invoicing/). */
const KNOWN: ReadonlyMap<string, string> = new Map([
  ['network', 'il fornitore non è raggiungibile in rete'],
  ['timeout', 'il fornitore non ha risposto in tempo'],
  ['not_configured', 'il fornitore della fattura elettronica non è configurato'],
  ['issuer_placeholder', 'i dati dell’emittente sono ancora segnaposto'],
  ['unknown_state', 'il fornitore ha dato uno stato del documento non riconosciuto'],
  ['bad_response', 'la risposta del fornitore non è valida'],
  ['not_found', 'rifiutato dal fornitore o documento non trovato'],
]);

const HTTP = /^http_\d{3}$/;
const SDI = /^error:(.+)$/;

/** Il testo dell'errore con il codice salvato; null senza errore. */
export function sdiErrorLabel(code: string | null): string | null {
  if (code === null) return null;
  const known = KNOWN.get(code);
  if (known !== undefined) return `${capitalize(known)} (${code}).`;
  if (HTTP.test(code)) return `Il fornitore ha risposto con un errore HTTP (${code}).`;
  if (SDI.test(code)) return `Scartata dallo SDI con un codice di errore (${code}).`;
  return `Errore non riconosciuto (${code}).`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

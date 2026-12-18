// I messaggi degli esiti delle azioni del pannello (07 ADM-005, ADM-012, ADM-014; ADM-T03, note (9), (10), (11) del
// piano e (b), (g), (i) della fase test, 17/12/2026). Ogni azione server, dopo requireAdmin(), rimanda alla sua pagina con
// `esito=<codice>`; la pagina passa il valore ad adminNotice e la vista mostra il testo in role="status" (ok) o
// role="alert" (error). Un codice fuori dall'elenco, anche il nome di una proprietà di Object, non ha messaggio. I testi
// non contengono valori.

export interface AdminNotice {
  kind: 'ok' | 'error';
  text: string;
}

const ok = (text: string): AdminNotice => ({ kind: 'ok', text });
const error = (text: string): AdminNotice => ({ kind: 'error', text });

const NOTICES: ReadonlyMap<string, AdminNotice> = new Map([
  // Riusciti.
  ['modulo-dato', ok('Modulo dato al negozio.')],
  ['modulo-tolto', ok('Modulo tolto: la prova o l’omaggio finisce adesso.')],
  ['piano-cambiato', ok('Piano cambiato su Stripe: il dettaglio si aggiorna appena Stripe conferma la modifica.')],
  ['chiuso', ok('Negozio chiuso.')],
  ['riaperto', ok('Negozio riaperto: torna in prova.')],
  ['invito-reinviato', ok('Invito reinviato al titolare: il link precedente non vale più.')],
  ['tentativo-accodato', ok('Nuovo invio accodato.')],
  ['riemissione-accodata', ok('Riemissione accodata.')],
  // Non riusciti.
  [
    'email-non-accodata',
    error('Azione eseguita, ma l’email non è stata accodata: controlla la coda dei lavori nella pagina Sistema.'),
  ],
  ['negozio-non-trovato', error('Negozio non trovato.')],
  ['negozio-chiuso', error('Il negozio è chiuso: riaprilo prima di dare un modulo.')],
  ['modulo-non-valido', error('Scegli un modulo vendibile dall’elenco.')],
  ['scadenza-non-valida', error('La scadenza dell’omaggio non è valida: scegli un giorno da oggi in poi.')],
  ['richiesta-non-valida', error('Richiesta non valida: ricarica la pagina e riprova.')],
  ['modulo-attivo', error('Il modulo è già attivo per questo negozio.')],
  ['prova-usata', error('Questo negozio ha già usato la prova di questo modulo.')],
  ['niente-da-togliere', error('Questo modulo non ha una prova o un omaggio attivo da togliere.')],
  ['motivo-non-valido', error('Il motivo della chiusura deve avere da 10 a 500 caratteri.')],
  ['gia-chiuso', error('Il negozio è già chiuso.')],
  [
    'non-riapribile',
    error('Il negozio non si può riaprire: non è chiuso, oppure il tempo di conservazione dei dati è finito.'),
  ],
  ['senza-abbonamento', error('Il negozio non ha un abbonamento in corso.')],
  ['stesso-piano', error('Il negozio ha già questo piano.')],
  ['prezzo-non-configurato', error('Il listino non ha il prezzo corrente di questo piano.')],
  ['stripe-non-configurato', error('I pagamenti non sono configurati: manca la chiave di Stripe.')],
  ['stripe-non-raggiungibile', error('Stripe non ha risposto come atteso: riprova tra qualche minuto.')],
  ['fattura-non-trovata', error('Fattura non trovata.')],
  ['stato-cambiato', error('Lo stato della fattura è cambiato: ricarica la pagina.')],
  ['gia-riemessa', error('Questa fattura è già stata riemessa.')],
  ['coda-non-disponibile', error('La coda dei lavori non è raggiungibile: riprova tra qualche minuto.')],
  ['titolare-attivo', error('Il negozio ha già un titolare attivo: non c’è un invito da reinviare.')],
  ['nessun-invito', error('Il negozio non ha un invito del titolare da reinviare.')],
]);

/** Il messaggio dell'esito; null per un codice sconosciuto o mancante. */
export function adminNotice(code: unknown): AdminNotice | null {
  if (typeof code !== 'string') return null;
  const notice = NOTICES.get(code);
  return notice === undefined ? null : { ...notice };
}

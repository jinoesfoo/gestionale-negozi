// Il numero di telefono di recupero (03 ACC-006, r. 34-35; §Better Auth, r. 105; §Endpoint dell'account, r. 122;
// ACC-014, r. 79; ACC-T04b, nota (7) del piano e nota (a) della fase test): le funzioni pure uniche per la route
// POST /api/account/recovery-phone, la pagina /sicurezza, la riga recovery_phone_changed e l'email
// recovery-phone-changed.
// - normalizeRecoveryPhone: da una stringa toglie ogni spazio (\s: spazi, tabulazioni, a capo, spazi non separabili) e
//   vuole quello che resta in formato E.164, ^\+[1-9][0-9]{7,14}$; null è la rimozione del numero; ogni altro valore
//   (campo assente, numero, booleano, stringa vuota o di soli spazi, oggetto, elenco) non è valido, e la route risponde
//   400 INVALID_PHONE.
// - maskPhone: il numero mascherato, l'unico che esce dal server (risposta, pagina, riga di registro, email): `+`, sette
//   `•` (U+2022) e le ultime 4 cifre, sempre della stessa lunghezza, così non rivela quante cifre ha il numero. Il numero
//   intero resta nella colonna "recoveryPhone", che legge per la richiamata solo `admin:reset-2fa --lookup`.

/** Il formato E.164 del numero, dopo aver tolto gli spazi. */
const E164 = /^\+[1-9][0-9]{7,14}$/;

/** Le sette `•` del numero mascherato. */
const MASK = '•'.repeat(7);

/** Le cifre visibili del numero mascherato. */
const VISIBLE_DIGITS = 4;

export type NormalizedRecoveryPhone = { valid: true; phone: string | null } | { valid: false };

/** Il numero da salvare: E.164 senza spazi, oppure null per la rimozione; ogni altro valore non è valido. */
export function normalizeRecoveryPhone(input: unknown): NormalizedRecoveryPhone {
  if (input === null) return { valid: true, phone: null };
  if (typeof input !== 'string') return { valid: false };
  const phone = input.replace(/\s/g, '');
  return E164.test(phone) ? { valid: true, phone } : { valid: false };
}

/**
 * Il numero mascherato, per esempio +•••••••4567: `+`, sette `•` e le ultime 4 cifre. La lunghezza è fissa anche per un
 * valore salvato che non fosse E.164 (le cifre mancanti diventano `•`).
 */
export function maskPhone(phone: string): string {
  const last = phone.replace(/\D/g, '').slice(-VISIBLE_DIGITS).padStart(VISIBLE_DIGITS, '•');
  return `+${MASK}${last}`;
}

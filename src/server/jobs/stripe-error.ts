// L'errore di un lavoro da lasciare a pg-boss (05 §Lavoro `billing.sync`, passo 8; correzione 12 della seconda revisione
// di BIL-T05; punto 2 della quarta revisione di BIL-T11; 00 §4.2): pg-boss salva l'errore del lavoro fallito in
// pgboss.job.output con tutti i suoi campi, e quello di Stripe porta la risposta, le intestazioni, l'id della richiesta e
// un messaggio con gli id. Un errore di Stripe (`type` che comincia con «Stripe», il nome della classe dell'errore in
// stripe-node) diventa un errore nuovo con il solo tipo e il codice; gli altri restano come sono. Lo usano i gestori di
// billing.sync e di invoicing.sdi.

/** Un identificativo che si può scrivere: solo lettere, cifre e «_». */
const SAFE_NAME = /^[A-Za-z0-9_]+$/;

/** L'errore ripulito, con il nome della coda nel messaggio. */
export function publicStripeError(queue: string, error: unknown): unknown {
  const { type, code } = (error ?? {}) as { type?: unknown; code?: unknown };
  if (typeof type !== 'string' || !type.startsWith('Stripe')) return error;
  const detail = [type, code].filter((part) => typeof part === 'string' && SAFE_NAME.test(part)).join(', ');
  return new Error(`${queue}: errore di Stripe${detail === '' ? '' : ` (${detail})`}`);
}

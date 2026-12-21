/** Il messaggio di un errore qualsiasi, per i log (chi lo scrive si assicura che non porti valori o dati personali). */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Il messaggio d'errore per il log, senza l'indirizzo email dato, in qualunque maiuscolo (00 §4.2). Lo usano gli hook
 * di sessionPolicy e factor-enroll/request quando un'email non si accoda (03, riga di ACC-T03, note (i) della quarta
 * revisione e (o) della sesta).
 */
export function withoutAddress(error: unknown, email: string): string {
  const message = errorMessage(error);
  if (email === '') return message;
  return message.replace(new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '<indirizzo>');
}

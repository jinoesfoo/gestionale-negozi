// L'errore di prova di Sentry (08 OPS-012; OPS-T04, note del piano del 17/12/2026, «Prove dal vivo», e C15 del
// collaudo). Lo lanciano /api/health/deep?sentry=prova (app) e il segnale SIGUSR2 (worker). Il messaggio contiene
// apposta un'email, un numero di 6 cifre e un percorso /invito/<token> finti: in Sentry devono arrivare come
// [filtrato], così la prova dal vivo mostra che i filtri di src/lib/sentry-scrub.ts funzionano davvero.

/** I valori finti del messaggio: nessuno è un dato reale. */
export const SENTRY_TEST_VALUES = {
  email: 'mario.rossi@example.com',
  number: '123456',
  token: 'tokendiprova',
} as const;

/** Da dove parte la prova: l'app (indirizzo del controllo approfondito) o il worker (SIGUSR2). */
export type SentryTestSource = 'app' | 'worker';

/** L'errore di prova, con un messaggio diverso per l'app e per il worker. */
export function sentryTestError(source: SentryTestSource): Error {
  const { email, number, token } = SENTRY_TEST_VALUES;
  const error = new Error(`Prova di Sentry (${source}, OPS-T04): ${email}, codice ${number}, /invito/${token}`);
  error.name = 'SentryTestError';
  return error;
}

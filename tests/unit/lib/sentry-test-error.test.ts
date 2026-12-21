import { describe, expect, it } from 'vitest';
import { SENTRY_TEST_VALUES, sentryTestError } from '@/lib/sentry-test-error';

// L'errore di prova di Sentry (08 OPS-012; OPS-T04, note del piano del 17/12/2026, «Prove dal vivo», e C15 del
// collaudo): lo lanciano /api/health/deep?sentry=prova (app) e il segnale SIGUSR2 (worker). Il messaggio contiene
// apposta un'email, un numero di 6 cifre e un percorso /invito/<token>: in Sentry devono comparire come [filtrato],
// così la prova dal vivo mostra che i filtri funzionano.

describe('sentryTestError', () => {
  it('OPS-012: il messaggio contiene un’email, un numero di 6 cifre e un percorso /invito/<token>, e dice da dove viene', () => {
    expect(SENTRY_TEST_VALUES.email).toMatch(/^[^@\s]+@[^@\s]+\.[a-z]+$/);
    expect(SENTRY_TEST_VALUES.number).toMatch(/^\d{6}$/);
    for (const source of ['app', 'worker'] as const) {
      const error = sentryTestError(source);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain(SENTRY_TEST_VALUES.email);
      expect(error.message).toContain(SENTRY_TEST_VALUES.number);
      expect(error.message).toContain(`/invito/${SENTRY_TEST_VALUES.token}`);
      expect(error.message).toContain(source);
    }
    expect(sentryTestError('app').message).not.toBe(sentryTestError('worker').message);
  });
});

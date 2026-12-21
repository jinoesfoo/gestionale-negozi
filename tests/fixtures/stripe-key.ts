// La regola della chiave Stripe dei test (01 §CI/CD, riga 152), senza Vitest: la usano describeStripe di
// tests/fixtures/stripe.ts (Vitest) e gli end-to-end di Playwright, dove describe.skipIf non esiste (BIL-T06, nota del
// piano e anticipi di BIL-T01, riga 779). Con il segnaposto i test Stripe si saltano; con una chiave sk_test_ girano
// contro la sandbox della postazione; ogni altro valore, anche assente o vuoto, è un errore che nomina la variabile e il
// file, mai il valore: un test non gira mai su una chiave reale.
import { isPlaceholder } from '../../src/config/env';

/** «skip» con il segnaposto, «run» con una chiave sk_test_; ogni altro valore è un errore. */
export function stripeTestKeyMode(value: string | undefined): 'skip' | 'run' {
  if (isPlaceholder(value)) return 'skip';
  if (value !== undefined && value.startsWith('sk_test_')) return 'run';
  throw new Error(
    'STRIPE_SECRET_KEY di .env.test deve essere il segnaposto («placeholder…») oppure una chiave sk_test_ della ' +
      'sandbox Stripe di questa postazione: con qualsiasi altro valore i test Stripe non girano.',
  );
}

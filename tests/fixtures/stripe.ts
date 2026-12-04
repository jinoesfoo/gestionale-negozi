// Aiuto dei test che parlano con la sandbox Stripe (01 §CI/CD, riga 152; 05 BIL-T01). File condiviso fra le due
// postazioni: lo crea BIL-T01, lo usano anche BIL-T05, BIL-T06 e BIL-T07 (docs/due-postazioni.md, «Proprietà dei
// file»). I test Stripe stanno in tests/integration/**, i soli che caricano .env.test.
//
// Con il segnaposto di .env.test (in CI, o in una postazione senza sandbox) il gruppo si salta, e la ::notice di
// FON-T08 conta i test saltati; con una chiave sk_test_ gira contro la sandbox della postazione. Ogni altro valore,
// anche assente o vuoto, ferma subito il file con un errore che nomina la variabile e il file, mai il valore: un test
// non gira mai su una chiave reale.
import { describe } from 'vitest';
import { isPlaceholder } from '@/config/env';

/** «skip» con il segnaposto, «run» con una chiave sk_test_; ogni altro valore è un errore. */
export function stripeTestKeyMode(value: string | undefined): 'skip' | 'run' {
  if (isPlaceholder(value)) return 'skip';
  if (value !== undefined && value.startsWith('sk_test_')) return 'run';
  throw new Error(
    'STRIPE_SECRET_KEY di .env.test deve essere il segnaposto («placeholder…») oppure una chiave sk_test_ della ' +
      'sandbox Stripe di questa postazione: con qualsiasi altro valore i test Stripe non girano.',
  );
}

/** Un gruppo di test che parla con la sandbox Stripe della postazione (01 §CI/CD). */
export function describeStripe(name: string, body: () => void): void {
  describe.skipIf(stripeTestKeyMode(process.env.STRIPE_SECRET_KEY) === 'skip')(name, body);
}

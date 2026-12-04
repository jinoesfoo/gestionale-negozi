// Il client Stripe della piattaforma (05 riga 122, BIL-001; note del piano di BIL-T01). La versione API è fissata a
// quella del pacchetto installato (stripe 23.2.0): un cambio di versione è un compito a parte, che riallinea anche la
// versione predefinita delle sandbox e degli endpoint dei webhook. Con la 23.2.0 stampare il client mostra la chiave
// (PR #2940 di stripe-node): il client, le risposte di Stripe e `lastResponse` non si stampano né si registrano mai.
import Stripe from 'stripe';

export const STRIPE_API_VERSION: Stripe.LatestApiVersion = '2026-11-18.endive';

/** Un client Stripe con la versione API fissata, due nuovi tentativi, 30 secondi di attesa e senza telemetria. */
export function createStripeClient(key: string): Stripe {
  return new Stripe(key, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: 30_000,
    telemetry: false,
  });
}

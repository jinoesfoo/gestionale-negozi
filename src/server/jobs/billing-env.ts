// Le dipendenze dei lavori di Stripe dal processo del worker (05 §Lavoro `billing.sync` e §Lavori periodici; BIL-T05):
// il client Stripe con STRIPE_SECRET_KEY e l'indirizzo degli avvisi ADMIN_ALERT_EMAIL, tutte e due nello schema del
// worker (src/config/env.ts), che le controlla all'avvio. Il client si crea al primo uso e si riusa. Gli errori
// nominano la variabile, mai il valore.
import { createStripeClient } from '@/server/billing/stripe-client';
import type { BillingStripe } from '@/server/billing/billing-stripe';

let client: BillingStripe | null = null;

/** Il client Stripe del worker. */
export function workerStripe(): BillingStripe {
  if (client === null) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (key === undefined || key === '') throw new Error('Manca STRIPE_SECRET_KEY.');
    client = createStripeClient(key);
  }
  return client;
}

/** L'indirizzo degli avvisi di fatturazione. */
export function adminAlertEmail(): string {
  const value = process.env.ADMIN_ALERT_EMAIL;
  if (value === undefined || value === '') throw new Error('Manca ADMIN_ALERT_EMAIL.');
  return value;
}

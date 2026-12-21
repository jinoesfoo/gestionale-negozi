import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION, createStripeClient } from '@/server/billing/stripe-client';

// BIL-001 (00 §1, «Versione API fissata nel client»; 05, note del piano di BIL-T01): il client Stripe del progetto
// fissa la versione API di stripe 23.2.0 e le opzioni scelte nel piano. Costruire il client non chiama la rete.

describe('Client Stripe del progetto', () => {
  it('BIL-001: la versione API fissata è 2026-11-18.endive, la stessa della libreria installata', () => {
    expect(STRIPE_API_VERSION).toBe('2026-11-18.endive');
    expect(STRIPE_API_VERSION).toBe(Stripe.API_VERSION);
  });

  it('BIL-001: il client usa la versione fissata, due tentativi, 30 secondi per richiesta e niente telemetria', () => {
    const client = createStripeClient('sk_test_VALORE-PROVA');
    expect(client).toBeInstanceOf(Stripe);
    expect(client.getApiField('version')).toBe(STRIPE_API_VERSION);
    expect(client.getMaxNetworkRetries()).toBe(2);
    expect(client.getApiField('timeout')).toBe(30000);
    expect(client.getTelemetryEnabled()).toBe(false);
  });
});

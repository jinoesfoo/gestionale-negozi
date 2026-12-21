import { describe, expect, it } from 'vitest';
import { stripeTestKeyMode } from '../../fixtures/stripe';

// BIL-001 (05, note del piano di BIL-T01; 01 §CI/CD, riga 152): i test Stripe del listino girano solo con una chiave
// sk_test_ della sandbox della postazione, si saltano con il segnaposto e si fermano con ogni altro valore.

describe('describeStripe: quale chiave fa girare i test Stripe', () => {
  it('BIL-001: con il segnaposto di .env.test i test Stripe si saltano', () => {
    expect(stripeTestKeyMode('placeholder-stripe-secret')).toBe('skip');
  });

  it('BIL-001: con una chiave sk_test_ i test Stripe girano', () => {
    expect(stripeTestKeyMode('sk_test_VALORE-PROVA')).toBe('run');
  });

  it('BIL-001: una chiave assente, vuota, reale o di un altro tipo ferma i test con un errore che nomina STRIPE_SECRET_KEY e .env.test, mai il valore', () => {
    for (const value of [undefined, '', 'sk_live_VALORE-PROVA', 'rk_test_VALORE-PROVA', 'CAMBIA-chiave']) {
      let message = '';
      try {
        stripeTestKeyMode(value);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain('STRIPE_SECRET_KEY');
      expect(message).toContain('.env.test');
      if (value) expect(message).not.toContain(value);
    }
  });
});

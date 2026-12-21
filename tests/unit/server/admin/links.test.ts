import { describe, expect, it } from 'vitest';
import { stripeCustomerUrl } from '@/server/admin/links';

// Il link al cliente su Stripe nel dettaglio di un negozio del pannello (07 ADM-006; ADM-T03, note (12) del piano e (b)
// della fase test, 17/12/2026), funzione pura di src/server/admin/links.ts: stripeCustomerUrl(customerId,
// STRIPE_SECRET_KEY) dà https://dashboard.stripe.com/test/customers/<id> con una chiave di prova (sk_test_…), un
// segnaposto o nessuna chiave (vuota o mancante), e https://dashboard.stripe.com/customers/<id>, senza /test, solo con
// una chiave reale (sk_live_…). L'id è codificato per un indirizzo (encodeURIComponent). In fase test il modulo non
// esiste: il file fallisce al caricamento.

describe('stripeCustomerUrl', () => {
  it.each([
    ['una chiave di prova', 'sk_test_51ProvaChiave'],
    ['un segnaposto', 'placeholder-stripe-secret'],
    ['una chiave vuota', ''],
    ['nessuna chiave', undefined],
  ])('ADM-006: con %s il link porta al cliente nei dati di prova del Dashboard (/test/customers)', (_label, key) => {
    expect(stripeCustomerUrl('cus_Prova123', key)).toBe('https://dashboard.stripe.com/test/customers/cus_Prova123');
  });

  it('ADM-006: con una chiave reale (sk_live_) il link porta al cliente senza /test', () => {
    expect(stripeCustomerUrl('cus_Prova123', 'sk_live_51ChiaveReale')).toBe(
      'https://dashboard.stripe.com/customers/cus_Prova123',
    );
  });

  it('ADM-006: l’id del cliente è codificato per l’indirizzo', () => {
    expect(stripeCustomerUrl('cus_a/b?c=d#e', 'sk_test_51ProvaChiave')).toBe(
      'https://dashboard.stripe.com/test/customers/cus_a%2Fb%3Fc%3Dd%23e',
    );
  });
});

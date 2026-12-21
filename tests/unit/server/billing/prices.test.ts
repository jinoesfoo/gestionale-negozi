import { describe, expect, it } from 'vitest';
import { currentPriceId, PriceNotConfiguredError } from '@/server/billing/prices';
import { FakeShopBillingStripe } from '../../../fixtures/shop-billing-fake';

// Il prezzo corrente di un piano o di un modulo (05 BIL-001: la lookup_key serve solo a scegliere il prezzo corrente
// quando si crea una voce nuova; usata da Checkout, cambio di piano e acquisto di un modulo: BIL-002, BIL-003, BIL-004;
// note del piano di BIL-T06, «Scelte del piano»; anticipi di BIL-T01, righe 162 e 275). currentPriceId chiede a Stripe
// `prices.list({ lookup_keys: [<chiave>], active: true, expand: ['data.product'] })` e vuole esattamente un prezzo con il
// prodotto attivo; altrimenti lancia PriceNotConfiguredError, con un messaggio che nomina la chiave e dice di eseguire
// stripe:seed. Il modulo src/server/billing/prices.ts nasce in fase codice: finché manca, il file fallisce al caricamento.

type PriceStripe = Parameters<typeof currentPriceId>[0];

const stripeOf = (fake: FakeShopBillingStripe) => fake.client() as unknown as PriceStripe;

describe('currentPriceId (BIL-002, BIL-003, BIL-004)', () => {
  it('BIL-002: il prezzo corrente del piano si cerca per lookup_key fra i prezzi attivi, con il prodotto espanso', async () => {
    const fake = new FakeShopBillingStripe();
    expect(await currentPriceId(stripeOf(fake), 'plan', 'bottega')).toBe(fake.currentPrice('plan', 'bottega').id);
    expect(fake.callsOf('prices.list')).toEqual([
      [{ lookup_keys: ['plan_bottega_monthly'], active: true, expand: ['data.product'] }],
    ]);
  });

  it('BIL-004: il prezzo corrente di un modulo acquistabile si cerca con la sua lookup_key', async () => {
    const fake = new FakeShopBillingStripe();
    expect(await currentPriceId(stripeOf(fake), 'module', 'whatsapp')).toBe(fake.currentPrice('module', 'whatsapp').id);
    expect(fake.callsOf('prices.list')).toEqual([
      [{ lookup_keys: ['module_whatsapp_monthly'], active: true, expand: ['data.product'] }],
    ]);
  });

  it('BIL-003: senza un prezzo attivo con la lookup_key il listino non è configurato (eseguire stripe:seed)', async () => {
    const fake = new FakeShopBillingStripe();
    fake.removeCurrentPrice('plan', 'professionale');
    const error = await currentPriceId(stripeOf(fake), 'plan', 'professionale').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PriceNotConfiguredError);
    expect((error as Error).message).toContain('plan_professionale_monthly');
    expect((error as Error).message).toContain('stripe:seed');
  });

  it('BIL-003: un prezzo attivo su un prodotto archiviato non vale come prezzo corrente', async () => {
    const fake = new FakeShopBillingStripe();
    fake.archivedProducts.add('prod_bottega');
    await expect(currentPriceId(stripeOf(fake), 'plan', 'bottega')).rejects.toBeInstanceOf(PriceNotConfiguredError);
  });

  it('BIL-004: due prezzi attivi con la stessa lookup_key non si scelgono a caso', async () => {
    const fake = new FakeShopBillingStripe();
    fake.addPrice('module', 'sito');
    await expect(currentPriceId(stripeOf(fake), 'module', 'sito')).rejects.toBeInstanceOf(PriceNotConfiguredError);
  });
});

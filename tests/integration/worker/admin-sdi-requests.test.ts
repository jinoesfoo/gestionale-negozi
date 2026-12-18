import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@/server/db/client';
import { type InvoicingSdiDeps, runInvoicingSdi } from '@/server/invoicing/issue';
import { createFakeInvoicingProvider } from '@/server/invoicing/providers/fake';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { insertSdiInvoice, sdiInvoicesOf, type SdiRow } from '../../fixtures/sdi-invoices';
import { COMPLETE_FISCAL_DATA, setFiscalData } from '../../fixtures/shop-billing';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';
import { FakeStripe } from '../../fixtures/stripe-fake';

// «Ritenta» e «riemetti» del pannello eseguiti dal worker (07 ADM-014; 05 §Fattura elettronica, passi 2–4; 00
// R-DATI-9; ADM-T03, nota (10) del piano). Il pannello accoda invoicing.sdi con i dati esatti della riga, senza
// sdiInvoiceId: { shopId, stripeInvoiceId, kind } per «ritenta» (solo righe error), con in più reissue: true per
// «riemetti» (solo righe rejected); refundId solo per le note di credito. Qui quei dati arrivano a runInvoicingSdi di
// src/server/invoicing/issue.ts con il pool del processo (app_worker), il fornitore finto e il client Stripe finto:
// - «ritenta» su una riga error emette quella stessa riga, con la sua chiave (l'id della riga), che passa a sent con
//   error nullo, senza righe nuove;
// - «riemetti» su una fattura rejected inserisce una riga nuova con un id nuovo (una chiave nuova), con numero e data
//   del documento della rejected, e la emette; la rejected resta identica (R-DATI-9); un secondo «riemetti» uguale non
//   crea una terza riga né una seconda emissione (already_issued).
// È la copertura di ADM-014 dal lato del worker: il lavoro c'è da BIL-T11, e queste prove ne fissano il comportamento con
// i dati che manda il pannello. Negozi e righe hanno un suffisso casuale; i negozi con righe di sdi_invoices si
// cancellano alla fine con purge_shop (deleteTestShops).

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const ADMIN_ALERTS = `avvisi-adm-t03-sdi-${RUN}@prove.invalid`;
const shops: TestShop[] = [];
let counter = 0;

afterAll(async () => {
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await closeRolePools();
  await closeDb();
});

function fakeBoss() {
  const sent: { name: string; data: Record<string, unknown> }[] = [];
  return {
    sent,
    send: async (name: string, data: object) => {
      sent.push({ name, data: data as Record<string, unknown> });
      return `job-${sent.length}`;
    },
  };
}

interface Setup {
  shop: TestShop;
  customerId: string;
  stripe: FakeStripe;
  provider: ReturnType<typeof createFakeInvoicingProvider>;
  deps: InvoicingSdiDeps;
  rows(): Promise<SdiRow[]>;
}

/** Un negozio con dati fiscali completi, il suo cliente Stripe e il fornitore finto. */
async function setup(): Promise<Setup> {
  counter += 1;
  const shop = await createTestShop(owner(), `sdi-adm-${counter}`);
  shops.push(shop);
  await setFiscalData(owner(), shop.id, COMPLETE_FISCAL_DATA);
  const customerId = `cus_admt03_sdi_${RUN}_${counter}`;
  await owner().query('INSERT INTO public.subscriptions (shop_id, stripe_customer_id) VALUES ($1::uuid, $2)', [
    shop.id,
    customerId,
  ]);
  const stripe = new FakeStripe();
  stripe.addCustomer(customerId, shop.id);
  const provider = createFakeInvoicingProvider();
  return {
    shop,
    customerId,
    stripe,
    provider,
    deps: { provider, stripe, boss: fakeBoss(), adminAlertEmail: ADMIN_ALERTS },
    rows: () => sdiInvoicesOf(owner(), shop.id),
  };
}

describe('invoicing.sdi con i dati del pannello (ADM-014)', () => {
  it('ADM-014: «ritenta» su una riga error: il lavoro con i dati del pannello { shopId, stripeInvoiceId, kind } (senza sdiInvoiceId) emette la stessa riga con la sua chiave, che passa a sent con error nullo, senza righe nuove', async () => {
    const s = await setup();
    const stripeInvoiceId = `in_admt03_${RUN}_retry`;
    const failed = await insertSdiInvoice(owner(), {
      shopId: s.shop.id,
      stripeInvoiceId,
      status: 'error',
      error: 'http_503',
      createdMinutesAgo: 30,
    });

    const result = await runInvoicingSdi(s.deps, { shopId: s.shop.id, stripeInvoiceId, kind: 'invoice' });
    expect(result).toMatchObject({ outcome: 'issued', sdiInvoiceId: failed.id });
    expect(s.provider.issued.map((item) => item.idempotencyKey)).toEqual([failed.id]);
    const rows = await s.rows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: failed.id,
      status: 'sent',
      error: null,
      documentNumber: failed.documentNumber,
      providerId: s.provider.issued[0]?.providerId,
    });
  });

  it('ADM-014: «riemetti» su una fattura rejected: il lavoro con i dati del pannello { shopId, stripeInvoiceId, kind, reissue: true } inserisce una riga nuova con un nuovo id, con numero e data della rejected, e la emette con la chiave nuova; la rejected resta identica; un secondo «riemetti» uguale non crea una terza riga né una seconda emissione', async () => {
    const s = await setup();
    const stripeInvoiceId = `in_admt03_${RUN}_reissue`;
    s.stripe.addInvoice({
      id: stripeInvoiceId,
      customer: s.customerId,
      status: 'paid',
      total: 4900,
      amountPaid: 4900,
    });
    const rejected = await insertSdiInvoice(owner(), {
      shopId: s.shop.id,
      stripeInvoiceId,
      status: 'rejected',
      providerId: `fake-admt03-${RUN}`,
      error: 'rejected',
      issuedAt: new Date(Date.now() - 60 * 60 * 1000),
      createdMinutesAgo: 120,
    });
    const job = { shopId: s.shop.id, stripeInvoiceId, kind: 'invoice' as const, reissue: true };

    expect(await runInvoicingSdi(s.deps, job)).toMatchObject({ outcome: 'issued' });
    const rows = await s.rows();
    expect(rows).toHaveLength(2);
    expect(
      rows.find((row) => row.id === rejected.id),
      'la riga rejected resta com’era',
    ).toEqual(rejected);
    const reissued = rows.find((row) => row.id !== rejected.id)!;
    expect(reissued).toMatchObject({
      stripeInvoiceId,
      kind: 'invoice',
      status: 'sent',
      documentNumber: rejected.documentNumber,
      documentDate: rejected.documentDate,
    });
    expect(s.provider.issued.map((item) => item.idempotencyKey)).toEqual([reissued.id]);

    expect(await runInvoicingSdi(s.deps, job)).toMatchObject({ outcome: 'already_issued' });
    expect(await s.rows()).toHaveLength(2);
    expect(s.provider.issued).toHaveLength(1);
  });
});

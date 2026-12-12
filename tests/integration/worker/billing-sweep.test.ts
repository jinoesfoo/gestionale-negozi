import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { runBillingSweep } from '@/server/billing/sweep';
import { closeDb } from '@/server/db/client';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { createTestShop, deleteTestShops, setShopStatus, type TestShop } from '../../fixtures/shops';
import { FakeStripe } from '../../fixtures/stripe-fake';

// La funzione di piattaforma shops_in_billing_sweep() e il controllo orario billing.sweep sul database vero (05
// §Lavori periodici, BIL-011, BIL-012; 02 §Funzioni di piattaforma, righe 116 e 144; NEG-006: il compito che crea la
// funzione prova che esiste e si comporta come descritto; note del piano di BIL-T07).
// - shops_in_billing_sweep(): una riga (shop_id, stripe_customer_id, stripe_subscription_id, suspended_at) per ogni
//   negozio payment_failed o suspended, con il cliente e l'abbonamento della riga di subscriptions (nulli se mancano);
//   esclusi solo i negozi is_test con purge_requested_at impostato (un is_test senza, come quello del collaudo, entra).
//   La chiama app_worker (W), senza contesto di negozio.
// - runBillingSweep con le righe vere (deps senza `rows`) e la soglia vera di platform_config (deps senza
//   `suspendedDaysBeforeClose`, 60 giorni): accoda billing.sync forzato per ogni riga e annulla prima su Stripe
//   l'abbonamento dei sospesi oltre la soglia. Il database è condiviso con gli altri file di test, quindi le prove
//   guardano solo i negozi di questo file: il client Stripe e pg-boss sono finti, e le righe degli altri negozi non
//   toccano nulla fuori dal processo.
// Negozi e clienti portano un suffisso casuale di questo file e si cancellano alla fine. La funzione nasce con la
// migrazione 0034 e il modulo src/server/billing/sweep.ts in fase codice: finché mancano, le prove falliscono.

const owner = () => rolePool('owner');
const worker = () => rolePool('worker');
const RUN = randomBytes(4).toString('hex');
const DAY = 24 * 60 * 60 * 1000;
const shops: TestShop[] = [];
let counter = 0;

afterAll(async () => {
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await closeDb();
  await closeRolePools();
});

interface Shop {
  shop: TestShop;
  customerId: string | null;
  subscriptionId: string | null;
}

/** Un negozio nello stato dato, con la riga di subscriptions (se `subscription` non è false) e la data di sospensione. */
async function shopIn(
  status: 'trial' | 'active' | 'payment_failed' | 'suspended' | 'closed',
  options: { subscription?: boolean; suspendedDaysAgo?: number; isTest?: boolean; purgeRequested?: boolean } = {},
): Promise<Shop> {
  counter += 1;
  const shop = await createTestShop(owner(), `sw-${counter}`);
  shops.push(shop);
  if (status === 'closed') await setShopStatus(owner(), shop.id, 'closed');
  else {
    await owner().query(
      `UPDATE public.shops SET status = $2, status_changed_at = now(),
              grace_started_at = CASE WHEN $2 IN ('payment_failed', 'suspended') THEN now() - interval '8 days' END,
              suspended_at = CASE WHEN $2 = 'suspended'
                                  THEN now() - make_interval(days => $3::int) END
        WHERE id = $1::uuid`,
      [shop.id, status, options.suspendedDaysAgo ?? 1],
    );
  }
  if (options.isTest === true || options.purgeRequested === true) {
    await owner().query(
      `UPDATE public.shops SET is_test = true,
              purge_requested_at = CASE WHEN $2 THEN now() END WHERE id = $1::uuid`,
      [shop.id, options.purgeRequested === true],
    );
  }
  if (options.subscription === false) return { shop, customerId: null, subscriptionId: null };
  const customerId = `cus_bilt07_sweep_${RUN}_${counter}`;
  const subscriptionId = `sub_bilt07_sweep_${RUN}_${counter}`;
  await owner().query(
    `INSERT INTO public.subscriptions (shop_id, stripe_customer_id, stripe_subscription_id, stripe_status)
     VALUES ($1::uuid, $2, $3, 'past_due')`,
    [shop.id, customerId, subscriptionId],
  );
  return { shop, customerId, subscriptionId };
}

interface SweepRow {
  shop_id: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  suspended_at: Date | null;
}

/** Le righe di shops_in_billing_sweep() chiamata da app_worker, solo per i negozi di questo file. */
async function sweepRows(): Promise<Map<string, SweepRow>> {
  const result = await worker().query<SweepRow>(
    `SELECT shop_id::text AS shop_id, stripe_customer_id, stripe_subscription_id, suspended_at
       FROM public.shops_in_billing_sweep()`,
  );
  const ids = new Set(shops.map((shop) => shop.id));
  return new Map(result.rows.filter((row) => ids.has(row.shop_id)).map((row) => [row.shop_id, row]));
}

describe('shops_in_billing_sweep() (BIL-011, BIL-012, NEG-006)', () => {
  it('BIL-011: restituisce i negozi payment_failed e suspended con cliente, abbonamento e data di sospensione, e nessun altro stato', async () => {
    const failed = await shopIn('payment_failed');
    const suspended = await shopIn('suspended', { suspendedDaysAgo: 3 });
    const bare = await shopIn('payment_failed', { subscription: false });
    const others = [await shopIn('trial'), await shopIn('active'), await shopIn('closed')];

    const rows = await sweepRows();
    expect(rows.get(failed.shop.id)).toEqual({
      shop_id: failed.shop.id,
      stripe_customer_id: failed.customerId,
      stripe_subscription_id: failed.subscriptionId,
      suspended_at: null,
    });
    const suspendedRow = rows.get(suspended.shop.id)!;
    expect(suspendedRow).toMatchObject({
      stripe_customer_id: suspended.customerId,
      stripe_subscription_id: suspended.subscriptionId,
    });
    expect(Math.round((Date.now() - suspendedRow.suspended_at!.getTime()) / DAY)).toBe(3);
    expect(rows.get(bare.shop.id)).toEqual({
      shop_id: bare.shop.id,
      stripe_customer_id: null,
      stripe_subscription_id: null,
      suspended_at: null,
    });
    for (const other of others) expect(rows.has(other.shop.id), other.shop.subdomain).toBe(false);
  });

  it('BIL-011: esclude solo i negozi is_test con purge_requested_at; un is_test senza (come quello del collaudo) entra', async () => {
    const purged = await shopIn('payment_failed', { purgeRequested: true });
    const collaudo = await shopIn('payment_failed', { isTest: true });
    const rows = await sweepRows();
    expect(rows.has(purged.shop.id)).toBe(false);
    expect(rows.has(collaudo.shop.id)).toBe(true);
  });

  it('NEG-006: app_user non la può eseguire (42501)', async () => {
    await expect(rolePool('app').query('SELECT * FROM public.shops_in_billing_sweep()')).rejects.toMatchObject({
      code: '42501',
    });
  });

  // Correzione 1 della revisione di BIL-T07 (migrazione 0035): computeBillingState non azzera suspended_at quando un
  // negozio passa da suspended a payment_failed; la funzione restituisce suspended_at solo per i suspended.
  it('BIL-012: per un negozio payment_failed con suspended_at rimasto da una sospensione precedente la riga ha suspended_at nullo', async () => {
    const back = await shopIn('payment_failed');
    await owner().query(`UPDATE public.shops SET suspended_at = now() - interval '61 days' WHERE id = $1::uuid`, [
      back.shop.id,
    ]);
    expect((await sweepRows()).get(back.shop.id)).toMatchObject({
      stripe_customer_id: back.customerId,
      suspended_at: null,
    });
  });
});

describe('billing.sweep sui negozi veri (BIL-011, BIL-012)', () => {
  it('BIL-011 BIL-012: accoda billing.sync forzato per i negozi in tolleranza o sospesi e annulla prima su Stripe l’abbonamento dei sospesi da più di 60 giorni, mai quello di un negozio tornato in tolleranza', async () => {
    const failed = await shopIn('payment_failed');
    const recent = await shopIn('suspended', { suspendedDaysAgo: 30 });
    const old = await shopIn('suspended', { suspendedDaysAgo: 61 });
    const active = await shopIn('active');
    // Correzione 1 della revisione: tornato in payment_failed con suspended_at di una sospensione precedente.
    const back = await shopIn('payment_failed');
    await owner().query(`UPDATE public.shops SET suspended_at = now() - interval '61 days' WHERE id = $1::uuid`, [
      back.shop.id,
    ]);
    const stripe = new FakeStripe();
    for (const entry of [recent, old, back]) {
      stripe.addSubscription({
        id: entry.subscriptionId!,
        customer: entry.customerId!,
        status: 'past_due',
        created: new Date(Date.now() - 120 * DAY),
        items: [{ id: `si_${entry.subscriptionId}`, product: 'prod_bottega' }],
      });
    }
    const sent: { name: string; data: Record<string, unknown> }[] = [];
    const boss = {
      send: async (name: string, data: object) => {
        sent.push({ name, data: data as Record<string, unknown> });
        return 'job';
      },
    };

    await runBillingSweep({ stripe, boss });

    const mine = new Set([failed, recent, old, active, back].map((entry) => entry.customerId));
    const syncs = sent
      .filter((job) => job.name === 'billing.sync' && mine.has(job.data.customerId as string))
      .map((job) => job.data);
    expect(syncs).toEqual(
      expect.arrayContaining([
        { customerId: failed.customerId, force: true },
        { customerId: recent.customerId, force: true },
        { customerId: old.customerId, force: true },
        { customerId: back.customerId, force: true },
      ]),
    );
    expect(syncs).toHaveLength(4);
    expect(stripe.callsTo(`subscriptions.cancel:${old.subscriptionId}`)).toHaveLength(1);
    expect(stripe.callsTo(`subscriptions.cancel:${recent.subscriptionId}`)).toEqual([]);
    expect(stripe.callsTo(`subscriptions.cancel:${failed.subscriptionId}`)).toEqual([]);
    expect(stripe.callsTo(`subscriptions.cancel:${back.subscriptionId}`)).toEqual([]);
  });

  it('BIL-012: un negozio sospeso da più di 60 giorni con l’abbonamento tornato active su Stripe (pagamento non ancora sincronizzato) non viene annullato e riceve la sincronizzazione (correzione 4 della terza revisione)', async () => {
    const paid = await shopIn('suspended', { suspendedDaysAgo: 61 });
    const stripe = new FakeStripe();
    stripe.addSubscription({
      id: paid.subscriptionId!,
      customer: paid.customerId!,
      status: 'active',
      created: new Date(Date.now() - 120 * DAY),
      items: [{ id: `si_${paid.subscriptionId}`, product: 'prod_bottega' }],
    });
    const sent: { name: string; data: Record<string, unknown> }[] = [];
    const boss = {
      send: async (name: string, data: object) => {
        sent.push({ name, data: data as Record<string, unknown> });
        return 'job';
      },
    };

    await runBillingSweep({ stripe, boss });

    expect(stripe.callsTo(`subscriptions.retrieve:${paid.subscriptionId}`)).toHaveLength(1);
    expect(stripe.callsTo(`subscriptions.cancel:${paid.subscriptionId}`)).toEqual([]);
    expect(sent.filter((job) => job.name === 'billing.sync' && job.data.customerId === paid.customerId)).toEqual([
      { name: 'billing.sync', data: { customerId: paid.customerId, force: true } },
    ]);
  });
});

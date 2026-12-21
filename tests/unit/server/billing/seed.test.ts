import { describe, expect, it } from 'vitest';
import { seedStripe } from '@/server/billing/seed';

// BIL-001 e BIL-003 (05, riga 9 e §Impostazioni, corrette dal piano di BIL-T01; note del piano): seedStripe(stripe,
// plans) crea e riallinea prodotti, prezzi e configurazione del portale senza duplicati. Qui gira contro un client
// Stripe finto, in memoria, che imita le sole chiamate del seed; la stessa prova contro la sandbox vera sta in
// tests/integration/app/stripe-seed.test.ts. Gli errori del finto hanno il codice di Stripe in `code` e un messaggio
// che non lo contiene: il seed li deve riconoscere dal codice, mai dal testo.

type Params = Record<string, unknown>;

interface FakeProduct {
  id: string;
  object: 'product';
  name: string;
  active: boolean;
  metadata: Record<string, string>;
  default_price: string | null;
}

interface FakePrice {
  id: string;
  object: 'price';
  product: string;
  currency: string;
  unit_amount: number;
  type: 'recurring';
  recurring: { interval: string; interval_count: number; usage_type: string };
  lookup_key: string | null;
  metadata: Record<string, string>;
  active: boolean;
}

interface FakePortal {
  id: string;
  object: 'billing_portal.configuration';
  active: boolean;
  is_default: boolean;
  name: string | null;
  metadata: Record<string, string>;
  features: unknown;
}

interface Write {
  method: string;
  id?: string;
  params: Params;
}

function stripeError(code: string, statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { type: 'StripeInvalidRequestError', code, statusCode });
}

/** Stripe finto in memoria: prodotti, prezzi e configurazioni del portale, con il registro delle scritture. */
class FakeStripe {
  readonly products = new Map<string, FakeProduct>();
  prices: FakePrice[] = [];
  portals: FakePortal[] = [];
  readonly writes: Write[] = [];
  readonly priceListCalls: Params[] = [];
  readonly retrieveFailures = new Map<string, Error>();
  private counter = 0;

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}_finto_${String(this.counter)}`;
  }

  readonly client = {
    products: {
      retrieve: async (id: string): Promise<FakeProduct> => {
        await Promise.resolve();
        const failure = this.retrieveFailures.get(id);
        if (failure) throw failure;
        const product = this.products.get(id);
        if (!product) throw stripeError('resource_missing', 404, 'Prodotto inesistente (risposta finta).');
        return structuredClone(product);
      },
      create: async (params: Params): Promise<FakeProduct> => {
        await Promise.resolve();
        this.writes.push({ method: 'products.create', params });
        const id = String(params.id);
        if (this.products.has(id)) throw stripeError('resource_already_exists', 400, 'Già presente (risposta finta).');
        const product: FakeProduct = {
          id,
          object: 'product',
          name: String(params.name),
          active: true,
          metadata: { ...((params.metadata as Record<string, string> | undefined) ?? {}) },
          default_price: null,
        };
        this.products.set(id, product);
        return structuredClone(product);
      },
      update: async (id: string, params: Params): Promise<FakeProduct> => {
        await Promise.resolve();
        this.writes.push({ method: 'products.update', id, params });
        const product = this.products.get(id);
        if (!product) throw stripeError('resource_missing', 404, 'Prodotto inesistente (risposta finta).');
        if (typeof params.name === 'string') product.name = params.name;
        if (typeof params.active === 'boolean') product.active = params.active;
        if (typeof params.default_price === 'string') product.default_price = params.default_price;
        if (params.metadata) Object.assign(product.metadata, params.metadata);
        return structuredClone(product);
      },
    },
    prices: {
      list: async (params: Params): Promise<{ object: 'list'; data: FakePrice[]; has_more: boolean; url: string }> => {
        await Promise.resolve();
        this.priceListCalls.push(params);
        const keys = params.lookup_keys as string[] | undefined;
        const data = this.prices.filter(
          (price) =>
            (keys === undefined || (price.lookup_key !== null && keys.includes(price.lookup_key))) &&
            (params.active === undefined || price.active === params.active) &&
            (params.product === undefined || price.product === params.product),
        );
        return { object: 'list', data: structuredClone(data), has_more: false, url: '/v1/prices' };
      },
      create: async (params: Params): Promise<FakePrice> => {
        await Promise.resolve();
        this.writes.push({ method: 'prices.create', params });
        const key = (params.lookup_key as string | undefined) ?? null;
        if (key !== null) {
          const holder = this.prices.find((price) => price.lookup_key === key);
          if (holder && params.transfer_lookup_key !== true) {
            throw stripeError('lookup_key_in_use', 400, 'Chiave già usata (risposta finta).');
          }
          if (holder) holder.lookup_key = null;
        }
        const recurring = params.recurring as { interval: string; interval_count?: number };
        const price: FakePrice = {
          id: this.nextId('price'),
          object: 'price',
          product: String(params.product),
          currency: String(params.currency),
          unit_amount: Number(params.unit_amount),
          type: 'recurring',
          recurring: {
            interval: recurring.interval,
            interval_count: recurring.interval_count ?? 1,
            usage_type: 'licensed',
          },
          lookup_key: key,
          metadata: { ...((params.metadata as Record<string, string> | undefined) ?? {}) },
          active: true,
        };
        this.prices.push(price);
        return structuredClone(price);
      },
      update: async (id: string, params: Params): Promise<FakePrice> => {
        await Promise.resolve();
        this.writes.push({ method: 'prices.update', id, params });
        const price = this.prices.find((p) => p.id === id);
        if (!price) throw stripeError('resource_missing', 404, 'Prezzo inesistente (risposta finta).');
        if (typeof params.active === 'boolean') price.active = params.active;
        if (params.metadata) Object.assign(price.metadata, params.metadata);
        return structuredClone(price);
      },
    },
    billingPortal: {
      configurations: {
        list: (params: Params) => {
          this.writes.push({ method: 'portal.list', params });
          const items = structuredClone(this.portals);
          const page = {
            object: 'list' as const,
            data: items,
            has_more: false,
            url: '/v1/billing_portal/configurations',
          };
          return {
            then: <T>(resolve: (value: typeof page) => T, reject?: (reason: unknown) => T) =>
              Promise.resolve(page).then(resolve, reject),
            autoPagingToArray: async ({ limit }: { limit: number }) => {
              await Promise.resolve();
              return items.slice(0, limit);
            },
            async *[Symbol.asyncIterator]() {
              await Promise.resolve();
              yield* items;
            },
          };
        },
        create: async (params: Params): Promise<FakePortal> => {
          await Promise.resolve();
          this.writes.push({ method: 'portal.create', params });
          const portal: FakePortal = {
            id: this.nextId('bpc'),
            object: 'billing_portal.configuration',
            active: true,
            is_default: false,
            name: (params.name as string | undefined) ?? null,
            metadata: { ...((params.metadata as Record<string, string> | undefined) ?? {}) },
            features: params.features,
          };
          this.portals.push(portal);
          return structuredClone(portal);
        },
        update: async (id: string, params: Params): Promise<FakePortal> => {
          await Promise.resolve();
          this.writes.push({ method: 'portal.update', id, params });
          const portal = this.portals.find((p) => p.id === id);
          if (!portal) throw stripeError('resource_missing', 404, 'Configurazione inesistente (risposta finta).');
          if (typeof params.active === 'boolean') portal.active = params.active;
          if (params.features) portal.features = params.features;
          if (params.metadata) Object.assign(portal.metadata, params.metadata);
          if (typeof params.name === 'string') portal.name = params.name;
          return structuredClone(portal);
        },
      },
    },
  };

  /** Le scritture fatte dopo la posizione indicata, senza le letture del portale. */
  writesSince(start: number): Write[] {
    return this.writes.slice(start).filter((w) => w.method !== 'portal.list');
  }
}

const LISTINO = {
  plans: [
    { code: 'piano_a', name: 'Piano A', monthlyCents: 4900, modules: ['cassa'] },
    { code: 'piano_b', name: 'Piano B', monthlyCents: 7900, modules: ['cassa', 'report'] },
  ],
  purchasableModules: [{ code: 'modulo_x', name: 'Modulo X', monthlyCents: 1500 }],
};

const PORTAL_FEATURES = {
  payment_method_update: { enabled: true },
  invoice_history: { enabled: true },
  subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none' },
  subscription_update: { enabled: false },
  subscription_pause: { enabled: false },
  customer_update: { enabled: false },
};

type SeedClient = Parameters<typeof seedStripe>[0];
type SeedListino = Parameters<typeof seedStripe>[1];

function seed(fake: FakeStripe, listino: SeedListino = LISTINO) {
  return seedStripe(fake.client as unknown as SeedClient, listino);
}

function withAmount(code: string, monthlyCents: number): SeedListino {
  return {
    plans: LISTINO.plans.map((p) => (p.code === code ? { ...p, monthlyCents } : p)),
    purchasableModules: LISTINO.purchasableModules.map((m) => (m.code === code ? { ...m, monthlyCents } : m)),
  };
}

function priceWithKey(fake: FakeStripe, key: string): FakePrice | undefined {
  return fake.prices.find((p) => p.lookup_key === key);
}

describe('seedStripe: prodotti e prezzi', () => {
  it('BIL-001: su Stripe vuoto crea un prodotto prod_<code> e un prezzo mensile in euro con lookup_key e metadata.code per ogni voce', async () => {
    const fake = new FakeStripe();
    const summary = await seed(fake);

    expect([...fake.products.keys()]).toEqual(['prod_piano_a', 'prod_piano_b', 'prod_modulo_x']);
    expect(fake.products.get('prod_piano_a')).toMatchObject({
      name: 'Piano A',
      active: true,
      metadata: { code: 'piano_a' },
    });
    expect(fake.products.get('prod_modulo_x')).toMatchObject({
      name: 'Modulo X',
      active: true,
      metadata: { code: 'modulo_x' },
    });

    const expected = [
      ['plan_piano_a_monthly', 'prod_piano_a', 4900, 'piano_a'],
      ['plan_piano_b_monthly', 'prod_piano_b', 7900, 'piano_b'],
      ['module_modulo_x_monthly', 'prod_modulo_x', 1500, 'modulo_x'],
    ] as const;
    expect(fake.prices).toHaveLength(3);
    for (const [key, product, amount, code] of expected) {
      expect(priceWithKey(fake, key)).toMatchObject({
        product,
        currency: 'eur',
        unit_amount: amount,
        recurring: { interval: 'month', interval_count: 1 },
        metadata: { code },
        active: true,
      });
    }

    expect(summary.products.created).toEqual(['prod_piano_a', 'prod_piano_b', 'prod_modulo_x']);
    expect([...summary.prices.created].sort()).toEqual(fake.prices.map((p) => p.id).sort());
    expect(summary.prices.archived).toEqual([]);
  });

  it('BIL-001: una seconda esecuzione non crea né cambia prodotti e prezzi', async () => {
    const fake = new FakeStripe();
    await seed(fake);
    const start = fake.writes.length;
    const summary = await seed(fake);

    const writes = fake.writesSince(start).filter((w) => !w.method.startsWith('portal.'));
    expect(writes).toEqual([]);
    expect(fake.products.size).toBe(3);
    expect(fake.prices).toHaveLength(3);
    expect(summary.products).toEqual({
      created: [],
      updated: [],
      unchanged: ['prod_piano_a', 'prod_piano_b', 'prod_modulo_x'],
    });
    expect(summary.prices.created).toEqual([]);
    expect(summary.prices.updated).toEqual([]);
    expect(summary.prices.archived).toEqual([]);
    expect(summary.prices.unchanged).toHaveLength(3);
  });

  it('BIL-001: un importo cambiato crea un prezzo nuovo con la stessa lookup_key sullo stesso prodotto e archivia il vecchio', async () => {
    const fake = new FakeStripe();
    await seed(fake);
    const old = priceWithKey(fake, 'plan_piano_a_monthly');
    if (!old) throw new Error('prezzo iniziale mancante');
    const start = fake.writes.length;
    const summary = await seed(fake, withAmount('piano_a', 5900));

    const writes = fake.writesSince(start).filter((w) => !w.method.startsWith('portal.'));
    const createIndex = writes.findIndex((w) => w.method === 'prices.create');
    expect(writes[createIndex]?.params).toMatchObject({
      product: 'prod_piano_a',
      currency: 'eur',
      unit_amount: 5900,
      recurring: { interval: 'month' },
      lookup_key: 'plan_piano_a_monthly',
      transfer_lookup_key: true,
      metadata: { code: 'piano_a' },
    });
    const archiveIndex = writes.findIndex(
      (w) => w.method === 'prices.update' && w.id === old.id && w.params.active === false,
    );
    expect(archiveIndex).toBeGreaterThan(createIndex);

    const current = priceWithKey(fake, 'plan_piano_a_monthly');
    expect(current).toMatchObject({
      product: 'prod_piano_a',
      unit_amount: 5900,
      active: true,
      metadata: { code: 'piano_a' },
    });
    const archived = fake.prices.find((p) => p.id === old.id);
    expect(archived).toMatchObject({ product: 'prod_piano_a', lookup_key: null, active: false });
    expect(summary.prices.created).toEqual([current?.id]);
    expect(summary.prices.archived).toEqual([old.id]);
    expect(writes.filter((w) => w.method === 'prices.create')).toHaveLength(1);
  });

  it('BIL-001: se il prodotto ha come default_price il prezzo vecchio, prima lo sposta sul nuovo e poi archivia il vecchio', async () => {
    const fake = new FakeStripe();
    await seed(fake);
    const old = priceWithKey(fake, 'plan_piano_a_monthly');
    const product = fake.products.get('prod_piano_a');
    if (!old || !product) throw new Error('listino iniziale mancante');
    product.default_price = old.id;
    const start = fake.writes.length;
    await seed(fake, withAmount('piano_a', 5900));

    const writes = fake.writesSince(start);
    const current = priceWithKey(fake, 'plan_piano_a_monthly');
    const moveIndex = writes.findIndex(
      (w) => w.method === 'products.update' && w.id === 'prod_piano_a' && w.params.default_price === current?.id,
    );
    const archiveIndex = writes.findIndex(
      (w) => w.method === 'prices.update' && w.id === old.id && w.params.active === false,
    );
    expect(moveIndex).toBeGreaterThanOrEqual(0);
    expect(archiveIndex).toBeGreaterThan(moveIndex);
    expect(fake.products.get('prod_piano_a')?.default_price).toBe(current?.id);
  });

  it('BIL-001: un prezzo archiviato con la lookup_key e lo stesso importo si riattiva e riceve metadata.code, senza prezzi nuovi', async () => {
    const fake = new FakeStripe();
    await seed(fake);
    const price = priceWithKey(fake, 'plan_piano_b_monthly');
    if (!price) throw new Error('prezzo mancante');
    price.active = false;
    price.metadata = {};
    const start = fake.writes.length;
    const summary = await seed(fake);

    expect(fake.writesSince(start).filter((w) => w.method === 'prices.create')).toEqual([]);
    expect(fake.prices.find((p) => p.id === price.id)).toMatchObject({ active: true, metadata: { code: 'piano_b' } });
    expect(summary.prices.updated).toEqual([price.id]);
    expect(fake.prices).toHaveLength(3);
  });

  it('BIL-001: un prodotto archiviato o con un nome diverso si aggiorna, senza crearne un altro', async () => {
    const fake = new FakeStripe();
    await seed(fake);
    const pianoA = fake.products.get('prod_piano_a');
    const moduloX = fake.products.get('prod_modulo_x');
    if (!pianoA || !moduloX) throw new Error('prodotti mancanti');
    pianoA.active = false;
    moduloX.name = 'Nome vecchio';
    const start = fake.writes.length;
    const summary = await seed(fake);

    expect(fake.writesSince(start).filter((w) => w.method === 'products.create')).toEqual([]);
    expect(fake.products.get('prod_piano_a')?.active).toBe(true);
    expect(fake.products.get('prod_modulo_x')?.name).toBe('Modulo X');
    expect([...summary.products.updated].sort()).toEqual(['prod_modulo_x', 'prod_piano_a']);
    expect(summary.products.unchanged).toEqual(['prod_piano_b']);
  });

  it('BIL-001: una lookup_key che sta su un prezzo di un altro prodotto ferma lo script con un errore che la nomina, senza creare prezzi', async () => {
    const fake = new FakeStripe();
    await seed(fake);
    const price = priceWithKey(fake, 'plan_piano_a_monthly');
    if (!price) throw new Error('prezzo mancante');
    price.product = 'prod_altro';
    const start = fake.writes.length;

    await expect(seed(fake)).rejects.toThrow('plan_piano_a_monthly');
    expect(fake.writesSince(start).filter((w) => w.method === 'prices.create')).toEqual([]);
  });

  it('BIL-001: le lookup_key si cercano a gruppi di al massimo 10', async () => {
    const fake = new FakeStripe();
    const plans = Array.from({ length: 12 }, (_, i) => ({
      code: `piano_${String(i + 1).padStart(2, '0')}`,
      name: `Piano ${String(i + 1)}`,
      monthlyCents: 1000 + i,
      modules: ['cassa'],
    }));
    await seed(fake, { plans, purchasableModules: [] });

    const asked = fake.priceListCalls.flatMap((call) => (call.lookup_keys as string[] | undefined) ?? []);
    for (const call of fake.priceListCalls) {
      expect(((call.lookup_keys as string[] | undefined) ?? []).length).toBeLessThanOrEqual(10);
    }
    for (const plan of plans) expect(asked).toContain(`plan_${plan.code}_monthly`);
  });

  it('BIL-001: un errore di Stripe diverso da resource_missing nella lettura di un prodotto ferma lo script senza creare il prodotto', async () => {
    const fake = new FakeStripe();
    fake.retrieveFailures.set('prod_piano_a', stripeError('api_key_expired', 401, 'No such product: prod_piano_a'));

    await expect(seed(fake)).rejects.toMatchObject({ code: 'api_key_expired' });
    expect(fake.writes.filter((w) => w.method === 'products.create' && w.params.id === 'prod_piano_a')).toEqual([]);
  });
});

describe('seedStripe: configurazione del portale', () => {
  it('BIL-001 e BIL-003: su Stripe vuoto crea una configurazione del portale con solo metodo di pagamento, fatture e annullamento a fine periodo', async () => {
    const fake = new FakeStripe();
    const summary = await seed(fake);

    const creates = fake.writes.filter((w) => w.method === 'portal.create');
    expect(creates).toHaveLength(1);
    expect(creates[0]?.params).toMatchObject({ metadata: { seed: 'portal' }, name: 'stripe:seed' });
    expect(creates[0]?.params.features).toEqual(PORTAL_FEATURES);
    expect(summary.portal).toEqual({ id: fake.portals[0]?.id, action: 'created' });
  });

  it('BIL-001: una seconda esecuzione aggiorna la stessa configurazione con lo stesso corpo e active: true, senza crearne un’altra', async () => {
    const fake = new FakeStripe();
    const first = await seed(fake);
    const start = fake.writes.length;
    const second = await seed(fake);

    const portalWrites = fake.writesSince(start).filter((w) => w.method.startsWith('portal.'));
    expect(portalWrites.map((w) => w.method)).toEqual(['portal.update']);
    expect(portalWrites[0]?.id).toBe(first.portal.id);
    expect(portalWrites[0]?.params).toMatchObject({ active: true, metadata: { seed: 'portal' }, name: 'stripe:seed' });
    expect(portalWrites[0]?.params.features).toEqual(PORTAL_FEATURES);
    expect(second.portal).toEqual({ id: first.portal.id, action: 'updated' });
    expect(fake.portals).toHaveLength(1);
  });

  it('BIL-001: una configurazione del seed disattivata, con funzioni diverse, si ritrova e si riattiva con il corpo giusto', async () => {
    const fake = new FakeStripe();
    fake.portals.push({
      id: 'bpc_disattivata',
      object: 'billing_portal.configuration',
      active: false,
      is_default: false,
      name: 'stripe:seed',
      metadata: { seed: 'portal' },
      features: { subscription_update: { enabled: true } },
    });
    const summary = await seed(fake);

    expect(fake.writes.filter((w) => w.method === 'portal.create')).toEqual([]);
    expect(fake.portals[0]).toMatchObject({ id: 'bpc_disattivata', active: true, features: PORTAL_FEATURES });
    expect(summary.portal).toEqual({ id: 'bpc_disattivata', action: 'updated' });
  });

  it('BIL-001: le configurazioni senza metadata.seed = portal non contano: senza quella del seed se ne crea una, e le altre restano come sono', async () => {
    const fake = new FakeStripe();
    const dashboard: FakePortal = {
      id: 'bpc_dashboard',
      object: 'billing_portal.configuration',
      active: true,
      is_default: true,
      name: null,
      metadata: {},
      features: { subscription_update: { enabled: true } },
    };
    fake.portals.push(structuredClone(dashboard));
    const summary = await seed(fake);

    expect(fake.writes.filter((w) => w.method === 'portal.update')).toEqual([]);
    expect(fake.portals[0]).toEqual(dashboard);
    expect(summary.portal.action).toBe('created');
    expect(summary.portal.id).not.toBe('bpc_dashboard');
  });

  it('BIL-001: due configurazioni con metadata.seed = portal fermano lo script con un errore che ne nomina gli id, senza creare né aggiornare configurazioni', async () => {
    const fake = new FakeStripe();
    for (const id of ['bpc_uno', 'bpc_due']) {
      fake.portals.push({
        id,
        object: 'billing_portal.configuration',
        active: true,
        is_default: false,
        name: 'stripe:seed',
        metadata: { seed: 'portal' },
        features: PORTAL_FEATURES,
      });
    }

    const run = seed(fake);
    await expect(run).rejects.toThrow('bpc_uno');
    await expect(run).rejects.toThrow('bpc_due');
    expect(fake.writes.filter((w) => w.method === 'portal.create' || w.method === 'portal.update')).toEqual([]);
  });
});

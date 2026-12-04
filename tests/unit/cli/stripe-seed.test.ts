import { describe, expect, it, vi } from 'vitest';
import { command, runStripeSeed } from '@/cli/commands/stripe-seed';
import { notYetAvailable, type CliCommandContext } from '@/cli/run';
import { parseCliEnv } from '@/config/env';
import { plans, purchasableModules } from '@/config/plans';
import { validCliEnv } from '../../fixtures/env';

// BIL-001 (05 e 01, riga 114; note del piano di BIL-T01): il comando stripe:seed [--live]. Senza --live usa
// STRIPE_SECRET_KEY, solo sk_test_ senza CAMBIA; con --live solo STRIPE_LIVE_SECRET_KEY, sk_live_ senza CAMBIA. Non
// stampa mai le chiavi né il testo libero degli errori di Stripe; alla fine stampa la riga
// STRIPE_PORTAL_CONFIGURATION_ID=<id>. Client e seed arrivano come dipendenze finte: nessuna chiamata di rete.

type Deps = Parameters<typeof runStripeSeed>[1];

const TEST_KEY = 'sk_test_VALORE-PROVA-SEED';
const LIVE_KEY = 'sk_live_VALORE-PROVA-SEED';

const SUMMARY = {
  products: { created: ['prod_bottega'], updated: [], unchanged: ['prod_professionale'] },
  prices: { created: ['price_finto_1'], updated: [], archived: [], unchanged: ['price_finto_2'] },
  portal: { id: 'bpc_prova', action: 'created' as const },
};

function memoryIo() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (line: string) => out.push(line), err: (line: string) => err.push(line) }, out, err };
}

function context(args: string[], extra: Record<string, string>) {
  const { io, out, err } = memoryIo();
  const ctx: CliCommandContext = { name: 'stripe:seed', args, env: parseCliEnv({ ...validCliEnv(), ...extra }), io };
  return { ctx, out, err };
}

function fakeDeps(seedResult: () => Promise<unknown> = () => Promise.resolve(SUMMARY)) {
  const client = { finto: true };
  const createClient = vi.fn<(key: string) => typeof client>(() => client);
  const seed = vi.fn<(client: unknown, listino: unknown) => Promise<unknown>>(() => seedResult());
  return { deps: { createClient, seed } as unknown as Deps, createClient, seed, client };
}

describe('stripe:seed senza --live', () => {
  it('BIL-001: con una chiave sk_test_ semina il listino di plans.ts, stampa STRIPE_PORTAL_CONFIGURATION_ID ed esce con 0', async () => {
    const { ctx, out, err } = context([], { STRIPE_SECRET_KEY: TEST_KEY });
    const fake = fakeDeps();

    expect(await runStripeSeed(ctx, fake.deps)).toBe(0);
    expect(fake.createClient).toHaveBeenCalledWith(TEST_KEY);
    expect(fake.seed).toHaveBeenCalledTimes(1);
    const [client, listino] = fake.seed.mock.calls[0] ?? [];
    expect(client).toBe(fake.client);
    expect(listino).toMatchObject({ plans, purchasableModules });
    expect(out).toContain('STRIPE_PORTAL_CONFIGURATION_ID=bpc_prova');
    for (const line of [...out, ...err]) expect(line).not.toContain(TEST_KEY);
  });

  it('BIL-001: una chiave mancante, segnaposto, reale o con CAMBIA esce con 1, nomina STRIPE_SECRET_KEY e non crea il client', async () => {
    const cases: Record<string, string>[] = [
      {},
      { STRIPE_SECRET_KEY: 'placeholder-stripe-secret' },
      { STRIPE_SECRET_KEY: LIVE_KEY },
      { STRIPE_SECRET_KEY: 'sk_test_CAMBIA' },
    ];
    for (const extra of cases) {
      const { ctx, out, err } = context([], extra);
      const fake = fakeDeps();
      expect(await runStripeSeed(ctx, fake.deps)).toBe(1);
      expect(fake.createClient).not.toHaveBeenCalled();
      expect(err.join('\n')).toContain('STRIPE_SECRET_KEY');
      const value = extra.STRIPE_SECRET_KEY;
      if (value) for (const line of [...out, ...err]) expect(line).not.toContain(value);
    }
  });

  it('BIL-001: senza --live la chiave reale STRIPE_LIVE_SECRET_KEY non si usa mai', async () => {
    const { ctx } = context([], { STRIPE_SECRET_KEY: TEST_KEY, STRIPE_LIVE_SECRET_KEY: LIVE_KEY });
    const fake = fakeDeps();

    expect(await runStripeSeed(ctx, fake.deps)).toBe(0);
    expect(fake.createClient).toHaveBeenCalledWith(TEST_KEY);
    expect(fake.createClient).not.toHaveBeenCalledWith(LIVE_KEY);
  });

  it('BIL-001: un argomento diverso da --live esce con 1 senza creare il client', async () => {
    for (const args of [['--prova'], ['bottega'], ['--live', '--live']]) {
      const { ctx } = context(args, { STRIPE_SECRET_KEY: TEST_KEY, STRIPE_LIVE_SECRET_KEY: LIVE_KEY });
      const fake = fakeDeps();
      expect(await runStripeSeed(ctx, fake.deps)).toBe(1);
      expect(fake.createClient).not.toHaveBeenCalled();
    }
  });
});

describe('stripe:seed --live', () => {
  it('BIL-001: con --live usa solo STRIPE_LIVE_SECRET_KEY sk_live_ ed esce con 0 senza stamparla', async () => {
    const { ctx, out, err } = context(['--live'], { STRIPE_SECRET_KEY: TEST_KEY, STRIPE_LIVE_SECRET_KEY: LIVE_KEY });
    const fake = fakeDeps();

    expect(await runStripeSeed(ctx, fake.deps)).toBe(0);
    expect(fake.createClient).toHaveBeenCalledWith(LIVE_KEY);
    expect(fake.createClient).not.toHaveBeenCalledWith(TEST_KEY);
    expect(out).toContain('STRIPE_PORTAL_CONFIGURATION_ID=bpc_prova');
    for (const line of [...out, ...err]) expect(line).not.toContain(LIVE_KEY);
  });

  it('BIL-001: con --live una chiave mancante, di test o con CAMBIA esce con 1, nomina STRIPE_LIVE_SECRET_KEY e ricorda read -rs ed export, mai il valore', async () => {
    const cases: Record<string, string>[] = [
      {},
      { STRIPE_LIVE_SECRET_KEY: TEST_KEY },
      { STRIPE_LIVE_SECRET_KEY: 'sk_live_CAMBIA' },
    ];
    for (const extra of cases) {
      const { ctx, out, err } = context(['--live'], { STRIPE_SECRET_KEY: TEST_KEY, ...extra });
      const fake = fakeDeps();
      expect(await runStripeSeed(ctx, fake.deps)).toBe(1);
      expect(fake.createClient).not.toHaveBeenCalled();
      const text = err.join('\n');
      expect(text).toContain('STRIPE_LIVE_SECRET_KEY');
      expect(text).toContain('read -rs');
      expect(text).toContain('export');
      const value = extra.STRIPE_LIVE_SECRET_KEY;
      if (value) for (const line of [...out, ...err]) expect(line).not.toContain(value);
    }
  });
});

describe('stripe:seed: errori di Stripe e comando registrato', () => {
  it('BIL-001: un errore di Stripe esce con 1 e stampa tipo, codice, parametro e id della richiesta, senza il testo del messaggio', async () => {
    const failure = Object.assign(new Error('Testo libero di Stripe con dati riservati'), {
      type: 'StripeInvalidRequestError',
      code: 'resource_missing',
      param: 'id',
      requestId: 'req_PROVA123',
    });
    const { ctx, out, err } = context([], { STRIPE_SECRET_KEY: TEST_KEY });
    const fake = fakeDeps(() => Promise.reject(failure));

    expect(await runStripeSeed(ctx, fake.deps)).toBe(1);
    const text = err.join('\n');
    for (const part of ['StripeInvalidRequestError', 'resource_missing', 'id', 'req_PROVA123'])
      expect(text).toContain(part);
    for (const line of [...out, ...err]) expect(line).not.toContain('Testo libero');
  });

  it('BIL-001: il comando registrato non è più il segnaposto e controlla la chiave prima di qualsiasi chiamata', async () => {
    expect(command.run).not.toBe(notYetAvailable);
    expect(command.description).toContain('--live');
    const { ctx, err } = context([], {});
    expect(await command.run(ctx)).toBe(1);
    expect(err.join('\n')).toContain('STRIPE_SECRET_KEY');
  });
});

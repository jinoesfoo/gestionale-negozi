import { afterEach, describe, expect, it, vi } from 'vitest';
import { placeholderShop } from '@/app/x-site/placeholder-shop';
import type { HostResolver, ResolvedHost } from '@/server/db/resolve-host';

// La decisione della pagina segnaposto del sito di un negozio (02 §Instradamento, punto 6; NEG-T04, nota (4) del
// piano; nota (14) di NEG-T02). src/app/x-site/page.tsx la chiama con gli header della richiesta e con il nome mostra
// il titolo, con null chiama notFound(). placeholderShop(requestHeaders, resolve = resolveHost):
// - senza x-shop-id o senza Host (un valore vuoto vale come assente) restituisce null, senza chiamare il risolutore;
// - altrimenti chiama il risolutore una volta, con l'header Host (la seconda chiamata dopo quella del proxy), e
//   restituisce il nome solo se il negozio ha lo stesso shopId di x-shop-id e non è closed; altrimenti null, così la
//   pagina non mostra mai il nome di un negozio diverso da quello deciso dal proxy;
// - gli errori del risolutore risalgono.
// Il risolutore predefinito è resolveHost di src/server/db/resolve-host.ts, sostituito qui da vi.mock.

const mocks = vi.hoisted(() => ({ resolveHost: vi.fn<HostResolver>() }));

vi.mock('@/server/db/resolve-host', () => ({ resolveHost: mocks.resolveHost }));

const SHOP_A: ResolvedHost = Object.freeze({
  shopId: '0193a1b2-0000-7000-8000-00000000000a',
  subdomain: 'negozio-a',
  status: 'trial',
  name: 'Negozio A',
});
const SHOP_B: ResolvedHost = Object.freeze({
  shopId: '0193a1b2-0000-7000-8000-00000000000b',
  subdomain: 'negozio-b',
  status: 'active',
  name: 'Negozio B',
});

const HOST = 'negozio-a.localhost:3000';
/** L'host che riceve il risolutore: com'è arrivato, oppure già in minuscolo e senza porta. */
const HOST_ARGUMENT = expect.stringMatching(/^negozio-a\.localhost(:3000)?$/);

function headers(values: Readonly<Record<string, string>>): Headers {
  return new Headers(values);
}

afterEach(() => {
  mocks.resolveHost.mockReset();
});

describe('src/app/x-site/placeholder-shop.ts', () => {
  it('02§Instradamento: con x-shop-id uguale al negozio della seconda chiamata a resolveHost, e il negozio non closed, restituisce il nome', async () => {
    for (const status of ['trial', 'active', 'payment_processing', 'payment_failed', 'suspended']) {
      const resolve = vi.fn<HostResolver>().mockResolvedValue({ ...SHOP_A, status });
      const name = await placeholderShop(headers({ host: HOST, 'x-shop-id': SHOP_A.shopId }), resolve);
      expect(name, status).toBe('Negozio A');
    }
  });

  it("02§Instradamento: chiama il risolutore una volta, con l'header Host della richiesta (con la porta o senza: resolveHost la toglie da sé)", async () => {
    const resolve = vi.fn<HostResolver>().mockResolvedValue(SHOP_A);
    await placeholderShop(headers({ host: HOST, 'x-shop-id': SHOP_A.shopId }), resolve);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith(HOST_ARGUMENT);
  });

  it('02§Instradamento: se la seconda chiamata dà null, un altro negozio o un negozio closed restituisce null', async () => {
    const cases: ReadonlyArray<{ label: string; found: ResolvedHost | null }> = [
      { label: 'nessun negozio', found: null },
      { label: 'un altro negozio', found: SHOP_B },
      { label: 'lo stesso negozio, closed', found: { ...SHOP_A, status: 'closed' } },
      { label: 'un altro negozio, closed', found: { ...SHOP_B, status: 'closed' } },
    ];
    for (const { label, found } of cases) {
      const resolve = vi.fn<HostResolver>().mockResolvedValue(found);
      expect(await placeholderShop(headers({ host: HOST, 'x-shop-id': SHOP_A.shopId }), resolve), label).toBeNull();
      expect(resolve, label).toHaveBeenCalledTimes(1);
    }
  });

  it('02§Instradamento: con un x-shop-id diverso dal negozio dell’host restituisce null', async () => {
    const resolve = vi.fn<HostResolver>().mockResolvedValue(SHOP_A);
    for (const shopId of [SHOP_B.shopId, SHOP_A.shopId.toUpperCase(), 'negozio-a']) {
      expect(await placeholderShop(headers({ host: HOST, 'x-shop-id': shopId }), resolve), shopId).toBeNull();
    }
  });

  it('02§Instradamento: senza x-shop-id o senza Host restituisce null, senza chiamare il risolutore', async () => {
    const resolve = vi.fn<HostResolver>().mockResolvedValue(SHOP_A);
    for (const [label, values] of [
      ['senza x-shop-id', { host: HOST }],
      ['x-shop-id vuoto', { host: HOST, 'x-shop-id': '' }],
      ['senza Host', { 'x-shop-id': SHOP_A.shopId }],
      ['Host vuoto', { host: '', 'x-shop-id': SHOP_A.shopId }],
      ['senza header', {}],
    ] as const) {
      expect(await placeholderShop(headers(values), resolve), label).toBeNull();
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it('02§Instradamento: un errore del risolutore risale', async () => {
    const failure = new Error('guasto del database (prova)');
    const resolve = vi.fn<HostResolver>().mockRejectedValue(failure);
    await expect(placeholderShop(headers({ host: HOST, 'x-shop-id': SHOP_A.shopId }), resolve)).rejects.toBe(failure);
  });

  it('02§Instradamento: senza un risolutore dato usa resolveHost di src/server/db/resolve-host.ts', async () => {
    mocks.resolveHost.mockResolvedValue(SHOP_A);
    expect(await placeholderShop(headers({ host: HOST, 'x-shop-id': SHOP_A.shopId }))).toBe('Negozio A');
    expect(mocks.resolveHost).toHaveBeenCalledWith(HOST_ARGUMENT);
  });
});

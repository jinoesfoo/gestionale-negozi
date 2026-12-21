import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as pageModule from '@/app/x-site/page';
import type { HostResolver, ResolvedHost } from '@/server/db/resolve-host';

// La pagina segnaposto del sito di un negozio, src/app/x-site/page.tsx (02 §Instradamento, punto 6; NEG-T04, nota (4)
// del piano; nota (14) di NEG-T02). Con gli header della richiesta (next/headers) chiede la decisione a
// placeholderShop, che rifà la chiamata a resolveHost: con il nome mostra un titolo con il nome del negozio, con null
// chiama notFound() di next/navigation, così non mostra mai il nome di un negozio diverso da quello deciso dal proxy,
// né quello di un negozio closed. Esporta dynamic = 'force-dynamic', così next build non la esegue. Qui next/headers,
// next/navigation e resolveHost sono sostituiti da vi.mock; il testo sotto il nome non si controlla.

const mocks = vi.hoisted(() => ({
  resolveHost: vi.fn<HostResolver>(),
  requestHeaders: { current: new Headers() },
  notFound: vi.fn((): never => {
    throw new Error('NEXT_NOT_FOUND (prova)');
  }),
}));

vi.mock('@/server/db/resolve-host', () => ({ resolveHost: mocks.resolveHost }));
vi.mock('next/headers', () => ({ headers: async () => mocks.requestHeaders.current }));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));

const Page = pageModule.default;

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

function requestWith(values: Readonly<Record<string, string>>): void {
  mocks.requestHeaders.current = new Headers(values);
}

afterEach(() => {
  mocks.resolveHost.mockReset();
  mocks.notFound.mockClear();
});

describe('src/app/x-site/page.tsx', () => {
  it("02§Instradamento: esporta dynamic = 'force-dynamic'", () => {
    expect(pageModule.dynamic).toBe('force-dynamic');
  });

  it('02§Instradamento: con il negozio deciso dal proxy, e non closed, mostra il suo nome', async () => {
    requestWith({ host: HOST, 'x-shop-id': SHOP_A.shopId });
    mocks.resolveHost.mockResolvedValue(SHOP_A);
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain('Negozio A');
    expect(mocks.notFound).not.toHaveBeenCalled();
    expect(mocks.resolveHost).toHaveBeenCalledTimes(1);
    expect(mocks.resolveHost).toHaveBeenCalledWith(expect.stringMatching(/^negozio-a\.localhost(:3000)?$/));
  });

  it('02§Instradamento: con un x-shop-id diverso dal negozio della seconda chiamata, con un negozio closed o senza negozio chiama notFound() e non mostra nessun nome', async () => {
    const cases: ReadonlyArray<{ label: string; shopId: string; found: ResolvedHost | null }> = [
      { label: 'x-shop-id di un altro negozio', shopId: SHOP_B.shopId, found: SHOP_A },
      { label: 'negozio closed', shopId: SHOP_A.shopId, found: { ...SHOP_A, status: 'closed' } },
      { label: 'nessun negozio', shopId: SHOP_A.shopId, found: null },
    ];
    for (const { label, shopId, found } of cases) {
      requestWith({ host: HOST, 'x-shop-id': shopId });
      mocks.resolveHost.mockResolvedValue(found);
      mocks.notFound.mockClear();
      await expect(Page(), label).rejects.toThrow('NEXT_NOT_FOUND (prova)');
      expect(mocks.notFound, label).toHaveBeenCalledTimes(1);
    }
  });

  it('02§Instradamento: senza x-shop-id chiama notFound() senza chiamare resolveHost', async () => {
    requestWith({ host: HOST });
    await expect(Page()).rejects.toThrow('NEXT_NOT_FOUND (prova)');
    expect(mocks.notFound).toHaveBeenCalledTimes(1);
    expect(mocks.resolveHost).not.toHaveBeenCalled();
  });

  it('02§Instradamento: un errore di resolveHost risale, senza notFound()', async () => {
    const failure = new Error('guasto del database (prova)');
    requestWith({ host: HOST, 'x-shop-id': SHOP_A.shopId });
    mocks.resolveHost.mockRejectedValue(failure);
    await expect(Page()).rejects.toBe(failure);
    expect(mocks.notFound).not.toHaveBeenCalled();
  });
});

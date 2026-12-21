import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, type Mock, vi } from 'vitest';
import ArchivedInvoicesPage from '@/app/x-admin/(pannello)/fatture-archiviate/page';
import InvoicesPage from '@/app/x-admin/(pannello)/fatture/page';
import ShopDetailPage from '@/app/x-admin/(pannello)/negozi/[id]/page';
import ShopsPage from '@/app/x-admin/(pannello)/negozi/page';
import { adminNotice } from '@/server/admin/notices';
import {
  ADMIN_ID,
  archivedRow,
  linkParams,
  links,
  roleTexts,
  sdiRow,
  SHOP_ID,
  shopRow,
  summaryOf,
  textOf,
} from '../../../fixtures/admin-views';

// Le pagine del pannello di ADM-T03 in src/app/x-admin/(pannello)/ (07 ADM-004, ADM-005, ADM-006, ADM-012, ADM-014;
// note (12) del piano e (a), (g) della fase test, 17/12/2026): negozi/page.tsx, negozi/[id]/page.tsx,
// fatture/page.tsx e fatture-archiviate/page.tsx. Ogni pagina riceve, come in Next 16, params e searchParams come
// Promise, e ha per prima istruzione `await requireAdmin()` (il test di architettura ne controlla la forma): se
// requireAdmin interrompe la richiesta (404 o 403) non legge nessun dato. Poi chiama la sua lettura di
// src/server/db/admin-panel.ts con l'id dell'amministratore (userId del contesto di requireAdmin) e i parametri
// dell'indirizzo, e disegna la sua vista con le azioni server di actions.ts accanto:
// - pagina: 50 righe per pagina; il parametro pagina (solo cifre, intero da 1; altrimenti vale 1: mancante, vuoto, 0,
//   negativo, con la virgola o l'esponente, non un numero) dà offset (pagina − 1) × 50 e limit 51, per sapere se c'è
//   una pagina dopo; la vista riceve le prime 50 righe e hasNext;
// - negozi/: listShops(adminId, { search, limit, offset }) con search = q senza spazi ai lati, omesso se vuoto;
// - negozi/[id]/: un id che non è un UUID chiama notFound() senza leggere; altrimenti shopSummary(adminId, id), e con
//   null notFound(); il link al cliente su Stripe con stripeCustomerUrl(customerId, process.env.STRIPE_SECRET_KEY) se il
//   negozio ha un cliente; il messaggio dell'esito con adminNotice(esito);
// - fatture/: listSdiInvoices(adminId, { status, limit, offset }) con status = stato se è uno dei cinque stati,
//   altrimenti omesso (tutti); il messaggio dell'esito con adminNotice(esito);
// - fatture-archiviate/: listArchivedInvoices(adminId, { search, limit, offset }) con search come in negozi/.
// Qui requireAdmin, le letture e notFound sono sostituiti da vi.mock; le viste e le altre funzioni sono quelle vere.
// In fase test le pagine non esistono: il file fallisce al caricamento.

const mocks = vi.hoisted(() => ({
  calls: [] as string[],
  requireAdmin: vi.fn(),
  listShops: vi.fn(),
  shopSummary: vi.fn(),
  listSdiInvoices: vi.fn(),
  listArchivedInvoices: vi.fn(),
  notFound: vi.fn((): never => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;404 (notFound di prova)');
  }),
}));

vi.mock('@/server/auth/admin-access', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/server/db/admin-panel', () => ({
  listShops: mocks.listShops,
  shopSummary: mocks.shopSummary,
  listSdiInvoices: mocks.listSdiInvoices,
  listArchivedInvoices: mocks.listArchivedInvoices,
}));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notFound: mocks.notFound,
}));

type SearchParams = Record<string, string | string[] | undefined>;

/** Le proprietà di una pagina di Next 16: params e searchParams come Promise. */
function pageProps<P extends Record<string, string>>(params: P, searchParams: SearchParams = {}) {
  const props = { params: Promise.resolve(params), searchParams: Promise.resolve(searchParams) };
  return props;
}

/** requireAdmin ammette l'amministratore; ogni chiamata a requireAdmin e alle letture si annota in ordine. */
function admitAdmin() {
  mocks.requireAdmin.mockImplementation(async () => {
    mocks.calls.push('requireAdmin');
    return { userId: ADMIN_ID };
  });
}

/** La lettura restituisce il valore dato e annota la chiamata. */
function reading(fn: Mock, name: string, value: unknown) {
  fn.mockImplementation(async () => {
    mocks.calls.push(name);
    return value;
  });
}

const DENIED = 'NEXT_HTTP_ERROR_FALLBACK;404 (requireAdmin di prova)';

/** requireAdmin interrompe la richiesta, come notFound() o forbidden() di Next. */
function denyAdmin() {
  mocks.requireAdmin.mockRejectedValue(new Error(DENIED));
}

/** 51 negozi diversi: una pagina piena e uno della pagina dopo. */
const FIFTY_ONE_SHOPS = Array.from({ length: 51 }, (_, index) => {
  const n = String(index + 1).padStart(3, '0');
  return shopRow({
    id: `0193f000-0000-7000-8000-000000001${n}`,
    name: `Negozio ${n}`,
    subdomain: `negozio-${n}`,
  });
});

afterEach(() => {
  mocks.calls.length = 0;
  for (const fn of [
    mocks.requireAdmin,
    mocks.listShops,
    mocks.shopSummary,
    mocks.listSdiInvoices,
    mocks.listArchivedInvoices,
  ]) {
    fn.mockReset();
  }
  mocks.notFound.mockClear();
  vi.unstubAllEnvs();
});

describe('src/app/x-admin/(pannello)/negozi/page.tsx', () => {
  it('ADM-004 ADM-001: chiama requireAdmin prima di leggere, poi listShops con l’amministratore, la ricerca senza spazi ai lati e la pagina 2 (limit 51, offset 50), e mostra i negozi', async () => {
    admitAdmin();
    reading(mocks.listShops, 'listShops', [shopRow()]);
    const html = renderToStaticMarkup(await ShopsPage(pageProps({}, { q: '  rossi ', pagina: '2' })));
    expect(mocks.calls).toEqual(['requireAdmin', 'listShops']);
    expect(mocks.listShops).toHaveBeenCalledExactlyOnceWith(ADMIN_ID, { search: 'rossi', limit: 51, offset: 50 });
    expect(textOf(html)).toContain('Ferramenta Rossi');
  });

  it.each([
    ['senza parametri', {}],
    ['con q vuoto', { q: '' }],
    ['con q di soli spazi', { q: '   ' }],
  ])('ADM-004: %s legge la prima pagina senza ricerca', async (_label, searchParams) => {
    admitAdmin();
    reading(mocks.listShops, 'listShops', []);
    await ShopsPage(pageProps({}, searchParams));
    expect(mocks.listShops).toHaveBeenCalledTimes(1);
    const [adminId, options] = mocks.listShops.mock.calls[0]!;
    expect(adminId).toBe(ADMIN_ID);
    expect(options).toEqual({ limit: 51, offset: 0 });
    expect(options).not.toHaveProperty('search', expect.anything());
  });

  it.each(['0', '-1', 'abc', '2.5', '', '1e3'])(
    'ADM-004: con pagina=%j non valida legge la prima pagina (offset 0)',
    async (pagina) => {
      admitAdmin();
      reading(mocks.listShops, 'listShops', []);
      await ShopsPage(pageProps({}, { pagina }));
      expect(mocks.listShops).toHaveBeenCalledWith(ADMIN_ID, expect.objectContaining({ limit: 51, offset: 0 }));
    },
  );

  it('ADM-004: con 51 righe mostra le prime 50 e il collegamento alla pagina dopo', async () => {
    admitAdmin();
    reading(mocks.listShops, 'listShops', FIFTY_ONE_SHOPS);
    const html = renderToStaticMarkup(await ShopsPage(pageProps({}, {})));
    const text = textOf(html);
    expect(text).toContain('Negozio 001');
    expect(text).toContain('Negozio 050');
    expect(text).not.toContain('Negozio 051');
    expect(linkParams(html, '/negozi').map((p) => p.get('pagina'))).toContain('2');
  });

  it('ADM-004: con 50 righe o meno non c’è una pagina dopo', async () => {
    admitAdmin();
    reading(mocks.listShops, 'listShops', FIFTY_ONE_SHOPS.slice(0, 50));
    const html = renderToStaticMarkup(await ShopsPage(pageProps({}, {})));
    expect(textOf(html)).toContain('Negozio 050');
    expect(linkParams(html, '/negozi').filter((p) => p.get('pagina') !== null)).toEqual([]);
  });

  it('ADM-004 ADM-002: se requireAdmin interrompe la richiesta la pagina non legge nessun dato', async () => {
    denyAdmin();
    await expect(ShopsPage(pageProps({}, { q: 'rossi' }))).rejects.toThrow(DENIED);
    expect(mocks.listShops).not.toHaveBeenCalled();
  });
});

describe('src/app/x-admin/(pannello)/negozi/[id]/page.tsx', () => {
  it('ADM-004 ADM-006 ADM-001: chiama requireAdmin prima di leggere, poi shopSummary con l’amministratore e l’id, e mostra il negozio', async () => {
    admitAdmin();
    reading(mocks.shopSummary, 'shopSummary', summaryOf());
    const html = renderToStaticMarkup(await ShopDetailPage(pageProps({ id: SHOP_ID })));
    expect(mocks.calls).toEqual(['requireAdmin', 'shopSummary']);
    expect(mocks.shopSummary).toHaveBeenCalledExactlyOnceWith(ADMIN_ID, SHOP_ID);
    expect(html).toMatch(/<h1[^>]*>[^<]*Ferramenta Rossi[^<]*<\/h1>/);
  });

  it('ADM-004: un negozio sconosciuto (shopSummary null) chiama notFound()', async () => {
    admitAdmin();
    reading(mocks.shopSummary, 'shopSummary', null);
    await expect(ShopDetailPage(pageProps({ id: SHOP_ID }))).rejects.toThrow('notFound di prova');
    expect(mocks.notFound).toHaveBeenCalledTimes(1);
  });

  it.each(['non-un-uuid', '123', `${SHOP_ID}x`, ''])(
    'ADM-004: un id che non è un UUID (%j) chiama notFound() senza leggere',
    async (id) => {
      admitAdmin();
      reading(mocks.shopSummary, 'shopSummary', summaryOf());
      await expect(ShopDetailPage(pageProps({ id }))).rejects.toThrow('notFound di prova');
      expect(mocks.calls).toEqual(['requireAdmin']);
      expect(mocks.shopSummary).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['una chiave di prova', 'sk_test_51ProvaChiave', 'https://dashboard.stripe.com/test/customers/cus_Prova123'],
    ['un segnaposto', 'placeholder-stripe-secret', 'https://dashboard.stripe.com/test/customers/cus_Prova123'],
    ['una chiave reale', 'sk_live_51ChiaveReale', 'https://dashboard.stripe.com/customers/cus_Prova123'],
  ])('ADM-006: con %s in STRIPE_SECRET_KEY il link al cliente è %s', async (_label, key, url) => {
    vi.stubEnv('STRIPE_SECRET_KEY', key);
    admitAdmin();
    reading(mocks.shopSummary, 'shopSummary', summaryOf());
    const html = renderToStaticMarkup(await ShopDetailPage(pageProps({ id: SHOP_ID })));
    expect(links(html).map((link) => link.href)).toContain(url);
    expect(html).not.toContain(key);
  });

  it('ADM-006: un negozio senza cliente Stripe non ha il link a Stripe', async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_51ProvaChiave');
    admitAdmin();
    reading(
      mocks.shopSummary,
      'shopSummary',
      summaryOf({ billing: { stripeCustomerId: null, stripeSubscriptionId: null, stripeStatus: null } }),
    );
    const html = renderToStaticMarkup(await ShopDetailPage(pageProps({ id: SHOP_ID })));
    expect(html).not.toContain('dashboard.stripe.com');
  });

  it('ADM-012 ADM-005: il parametro esito mostra il messaggio di adminNotice (role="status" per un esito riuscito, role="alert" per un errore); un esito sconosciuto non mostra nulla', async () => {
    admitAdmin();
    reading(mocks.shopSummary, 'shopSummary', summaryOf());
    const ok = renderToStaticMarkup(await ShopDetailPage(pageProps({ id: SHOP_ID }, { esito: 'chiuso' })));
    expect(roleTexts(ok, 'status')).toEqual([textOf(adminNotice('chiuso')!.text)]);
    const error = renderToStaticMarkup(await ShopDetailPage(pageProps({ id: SHOP_ID }, { esito: 'non-riapribile' })));
    expect(roleTexts(error, 'alert')).toEqual([textOf(adminNotice('non-riapribile')!.text)]);
    const unknown = renderToStaticMarkup(await ShopDetailPage(pageProps({ id: SHOP_ID }, { esito: 'inventato' })));
    expect(roleTexts(unknown, 'status')).toEqual([]);
    expect(roleTexts(unknown, 'alert')).toEqual([]);
  });

  it('ADM-004 ADM-002: se requireAdmin interrompe la richiesta la pagina non legge nessun dato', async () => {
    denyAdmin();
    await expect(ShopDetailPage(pageProps({ id: SHOP_ID }))).rejects.toThrow(DENIED);
    expect(mocks.shopSummary).not.toHaveBeenCalled();
  });
});

describe('src/app/x-admin/(pannello)/fatture/page.tsx', () => {
  it('ADM-014 ADM-001: chiama requireAdmin prima di leggere, poi listSdiInvoices con l’amministratore, lo stato e la pagina, e mostra le fatture con il numero del documento', async () => {
    admitAdmin();
    reading(mocks.listSdiInvoices, 'listSdiInvoices', [sdiRow({ status: 'error', error: 'timeout' })]);
    const html = renderToStaticMarkup(await InvoicesPage(pageProps({}, { stato: 'error', pagina: '3' })));
    expect(mocks.calls).toEqual(['requireAdmin', 'listSdiInvoices']);
    expect(mocks.listSdiInvoices).toHaveBeenCalledExactlyOnceWith(ADMIN_ID, {
      status: 'error',
      limit: 51,
      offset: 100,
    });
    expect(textOf(html)).toContain('PRV-0001');
  });

  it.each(['queued', 'sent', 'accepted', 'rejected', 'error'])(
    'ADM-014: il filtro stato=%s passa alla lettura',
    async (stato) => {
      admitAdmin();
      reading(mocks.listSdiInvoices, 'listSdiInvoices', []);
      await InvoicesPage(pageProps({}, { stato }));
      expect(mocks.listSdiInvoices).toHaveBeenCalledWith(ADMIN_ID, { status: stato, limit: 51, offset: 0 });
    },
  );

  it.each([
    ['senza stato', {}],
    ['con uno stato vuoto', { stato: '' }],
    ['con uno stato che non esiste', { stato: 'rotto' }],
    ['con lo stato in maiuscolo', { stato: 'ERROR' }],
  ])('ADM-014: %s legge tutti gli stati (status omesso)', async (_label, searchParams) => {
    admitAdmin();
    reading(mocks.listSdiInvoices, 'listSdiInvoices', []);
    await InvoicesPage(pageProps({}, searchParams));
    const [adminId, options] = mocks.listSdiInvoices.mock.calls[0]!;
    expect(adminId).toBe(ADMIN_ID);
    expect(options).toEqual({ limit: 51, offset: 0 });
    expect(options).not.toHaveProperty('status', expect.anything());
  });

  it('ADM-014: con 51 righe mostra le prime 50 e il collegamento alla pagina dopo, con il filtro', async () => {
    admitAdmin();
    const rows = Array.from({ length: 51 }, (_, index) => {
      const n = String(index + 1).padStart(3, '0');
      return sdiRow({ id: `0193f000-0000-7000-8000-000000002${n}`, documentNumber: `DOC-${n}`, status: 'error' });
    });
    reading(mocks.listSdiInvoices, 'listSdiInvoices', rows);
    const html = renderToStaticMarkup(await InvoicesPage(pageProps({}, { stato: 'error' })));
    const text = textOf(html);
    expect(text).toContain('DOC-050');
    expect(text).not.toContain('DOC-051');
    const next = linkParams(html, '/fatture').filter((p) => p.get('pagina') === '2');
    expect(next).toHaveLength(1);
    expect(next[0]!.get('stato')).toBe('error');
  });

  it('ADM-014 ADM-010: il parametro esito mostra il messaggio di adminNotice', async () => {
    admitAdmin();
    reading(mocks.listSdiInvoices, 'listSdiInvoices', []);
    const html = renderToStaticMarkup(await InvoicesPage(pageProps({}, { esito: 'riemissione-accodata' })));
    expect(roleTexts(html, 'status')).toEqual([textOf(adminNotice('riemissione-accodata')!.text)]);
  });

  it('ADM-014 ADM-002: se requireAdmin interrompe la richiesta la pagina non legge nessun dato', async () => {
    denyAdmin();
    await expect(InvoicesPage(pageProps({}, { stato: 'error' }))).rejects.toThrow(DENIED);
    expect(mocks.listSdiInvoices).not.toHaveBeenCalled();
  });
});

describe('src/app/x-admin/(pannello)/fatture-archiviate/page.tsx', () => {
  it('ADM-014 ADM-001: chiama requireAdmin prima di leggere, poi listArchivedInvoices con l’amministratore, la ricerca e la pagina, e mostra le fatture', async () => {
    admitAdmin();
    reading(mocks.listArchivedInvoices, 'listArchivedInvoices', [archivedRow()]);
    const html = renderToStaticMarkup(await ArchivedInvoicesPage(pageProps({}, { q: ' Bianchi ', pagina: '2' })));
    expect(mocks.calls).toEqual(['requireAdmin', 'listArchivedInvoices']);
    expect(mocks.listArchivedInvoices).toHaveBeenCalledExactlyOnceWith(ADMIN_ID, {
      search: 'Bianchi',
      limit: 51,
      offset: 50,
    });
    expect(textOf(html)).toContain('ARC-0001');
  });

  it('ADM-014: senza parametri legge la prima pagina senza ricerca', async () => {
    admitAdmin();
    reading(mocks.listArchivedInvoices, 'listArchivedInvoices', []);
    await ArchivedInvoicesPage(pageProps({}, {}));
    const [adminId, options] = mocks.listArchivedInvoices.mock.calls[0]!;
    expect(adminId).toBe(ADMIN_ID);
    expect(options).toEqual({ limit: 51, offset: 0 });
    expect(options).not.toHaveProperty('search', expect.anything());
  });

  it('ADM-014 ADM-002: se requireAdmin interrompe la richiesta la pagina non legge nessun dato', async () => {
    denyAdmin();
    await expect(ArchivedInvoicesPage(pageProps({}, {}))).rejects.toThrow(DENIED);
    expect(mocks.listArchivedInvoices).not.toHaveBeenCalled();
  });
});

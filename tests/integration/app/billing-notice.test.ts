import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import SubscriptionPage from '@/app/x-gestione/[slug]/abbonamento/page';
import SettingsPage from '@/app/x-gestione/[slug]/impostazioni/page';
import MembersPage from '@/app/x-gestione/[slug]/membri/page';
import ShopHomePage from '@/app/x-gestione/[slug]/page';
import { modulePage } from '@/modules/access';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { changeSession, deleteQueuedEmails, signIn } from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { addShopMember, addShopOwner, createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';

// Il banner di fatturazione nelle pagine del gestionale (05 BIL-010, BIL-011; note del piano di BIL-T07, decisione 2:
// il banner sta nelle pagine, non nel layout, perché in fase 0 il layout non esegue shops_for_user(), MOD-T03). Si
// disegnano con renderToStaticMarkup le pagine vere (iniziale, Membri, Abbonamento, Impostazioni) e la pagina di un
// modulo costruita con l'involucro modulePage, nella richiesta di un membro con una sessione forte; next/headers e
// next/cache sono sostituiti come in shop-members.test.ts.
// Il contratto: il banner è un <section aria-label="Avviso sul pagamento">, in cima alla pagina, per tutti i ruoli;
// - in payment_failed dice che il pagamento non è riuscito, la data di sospensione (grace_started_at + graceDays, gg/mm/aaaa
//   nel fuso di Roma) e i giorni rimasti («tra N giorni», «tra 1 giorno», «oggi»);
// - in suspended dice che il negozio è sospeso e quali moduli restano usabili, dai nomi di
//   platform.suspendedWritableModules (MOD-006; correzione 2 della seconda revisione), con la frase intera di
//   modulesWhileSuspended: «resta usabile solo il modulo Cassa, gli altri moduli sono in sola lettura» (correzione 7 della
//   terza revisione: le pagine del negozio restano scrivibili, quindi non «il resto»);
// - a chi ha billing.view (il titolare) porta alla pagina Abbonamento (collegamento /n/<slug>/abbonamento dentro il
//   banner); agli altri ruoli dice di rivolgersi al titolare, senza collegamento;
// - negli altri stati non c'è.
// Le pagine nascono in BIL-T06; il banner in fase codice di BIL-T07: finché manca, le prove falliscono sul contenuto.

const requestStore = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  return new AsyncLocalStorage<Headers>();
});

vi.mock('next/headers', () => ({
  headers: async () => {
    const current = requestStore.getStore();
    if (current === undefined) throw new Error('headers() fuori dalla richiesta di prova');
    return current;
  },
}));

const cacheMocks = vi.hoisted(() => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('next/cache', () => ({ refresh: cacheMocks.refresh, revalidatePath: cacheMocks.revalidatePath }));

const owner = () => rolePool('owner');
const shops: TestShop[] = [];
const users: TestUser[] = [];
const DAY = 24 * 60 * 60 * 1000;
const DATE = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

beforeAll(() => {
  vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await deleteTestUsers(
    owner(),
    users.map((user) => user.id),
  );
  await deleteQueuedEmails(users.map((user) => user.email));
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

type Role = 'owner' | 'manager' | 'accountant';

interface Shop {
  shop: TestShop;
  cookies: Record<Role, string>;
}

/**
 * Un negozio nello stato dato, con un titolare, un responsabile e un contabile. La tolleranza parte `graceDaysAgo` giorni
 * prima del mezzogiorno di Roma di oggi: la sospensione cade a metà giornata, così i giorni di calendario del banner
 * (correzione 1 della terza revisione) non dipendono dall'ora in cui gira il test né dai cambi dell'ora.
 */
async function shopIn(
  label: string,
  status: 'trial' | 'active' | 'payment_failed' | 'suspended',
  graceDaysAgo = 2,
): Promise<Shop> {
  const shop = await createTestShop(owner(), label);
  shops.push(shop);
  await owner().query(
    `UPDATE public.shops
        SET status = $2, status_changed_at = now(),
            grace_started_at = CASE WHEN $2 IN ('payment_failed', 'suspended')
                                    THEN ((date_trunc('day', now() AT TIME ZONE 'Europe/Rome') + interval '12 hours')
                                          AT TIME ZONE 'Europe/Rome') - make_interval(days => $3::int) END,
            suspended_at = CASE WHEN $2 = 'suspended' THEN now() END
      WHERE id = $1::uuid`,
    [shop.id, status, graceDaysAgo],
  );
  const cookies = {} as Record<Role, string>;
  for (const role of ['owner', 'manager', 'accountant'] as const) {
    const user = await createTestUser(owner(), `${label}-${role.slice(0, 3)}`);
    users.push(user);
    if (role === 'owner') await addShopOwner(owner(), shop.id, user.id);
    else await addShopMember(owner(), shop.id, user.id, role);
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { kind: 'password_totp', authenticatedSecondsAgo: 0 });
    cookies[role] = cookie;
  }
  return { shop, cookies };
}

type PageComponent = (props: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) => Promise<ReactNode>;

const magazzinoPage = modulePage('magazzino', async () => createElement('p', null, 'Contenuto del modulo'));

const PAGES: Readonly<Record<string, PageComponent>> = {
  iniziale: ShopHomePage as unknown as PageComponent,
  membri: MembersPage as unknown as PageComponent,
  abbonamento: SubscriptionPage as unknown as PageComponent,
  impostazioni: SettingsPage as unknown as PageComponent,
  modulo: magazzinoPage as unknown as PageComponent,
};

async function html(page: PageComponent, shop: TestShop, cookie: string): Promise<string> {
  const headers = new Headers({
    host: APP_HOST,
    cookie,
    'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
    'x-forwarded-for': '198.51.100.71',
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'navigate',
  });
  return requestStore.run(headers, async () => {
    const node = await page({ params: Promise.resolve({ slug: shop.subdomain }), searchParams: Promise.resolve({}) });
    return renderToStaticMarkup(createElement(Fragment, null, node));
  });
}

/** Il contenuto del banner nella pagina, oppure null se non c'è. */
function banner(page: string): string | null {
  const match = /<section[^>]*aria-label="Avviso sul pagamento"[^>]*>([\s\S]*?)<\/section>/.exec(page);
  return match === null ? null : match[1]!;
}

async function suspensionDateOf(shopId: string): Promise<string> {
  const result = await owner().query<{ grace_started_at: Date }>(
    'SELECT grace_started_at FROM public.shops WHERE id = $1::uuid',
    [shopId],
  );
  return DATE.format(new Date(result.rows[0]!.grace_started_at.getTime() + 7 * DAY));
}

describe('banner di fatturazione nelle pagine del gestionale (BIL-010, BIL-011)', () => {
  it('BIL-010: in payment_failed il titolare vede in ogni pagina il banner con la data di sospensione, i giorni rimasti e il collegamento all’abbonamento', async () => {
    const s = await shopIn('bn-fail', 'payment_failed', 2);
    const date = await suspensionDateOf(s.shop.id);
    for (const [name, page] of Object.entries(PAGES)) {
      const text = banner(await html(page, s.shop, s.cookies.owner));
      expect(text, name).not.toBeNull();
      expect(text!, name).toContain('non è riuscito');
      expect(text!, name).toContain(`sarà sospeso il ${date}`);
      expect(text!, name).toContain('tra 5 giorni');
      expect(text!, name).toContain(`href="/n/${s.shop.subdomain}/abbonamento"`);
    }
  });

  it('BIL-010: responsabile e contabile vedono il banner con data e giorni, senza il collegamento all’abbonamento, e con l’invito a rivolgersi al titolare', async () => {
    const s = await shopIn('bn-ruoli', 'payment_failed', 6);
    for (const role of ['manager', 'accountant'] as const) {
      const text = banner(await html(PAGES.iniziale!, s.shop, s.cookies[role]));
      expect(text, role).not.toBeNull();
      expect(text!, role).toContain('tra 1 giorno');
      expect(text!, role).not.toContain('/abbonamento');
      expect(text!, role).toContain('titolare');
    }
  });

  it('BIL-010: a tolleranza scaduta, prima del giro orario che sospende, il banner dice «oggi»', async () => {
    const s = await shopIn('bn-oggi', 'payment_failed', 8);
    expect(banner(await html(PAGES.iniziale!, s.shop, s.cookies.owner))).toContain('oggi');
  });

  it('BIL-011 MOD-006: in suspended il banner dice che il negozio è sospeso, che resta usabile solo il modulo Cassa e che gli altri moduli sono in sola lettura, per ogni ruolo', async () => {
    const s = await shopIn('bn-sosp', 'suspended', 9);
    for (const role of ['owner', 'manager', 'accountant'] as const) {
      const text = banner(await html(PAGES.iniziale!, s.shop, s.cookies[role]));
      expect(text, role).not.toBeNull();
      expect(text!, role).toContain('sospeso');
      expect(text!, role).toContain('resta usabile solo il modulo Cassa, gli altri moduli sono in sola lettura');
      expect(text!, role).not.toContain('il resto');
    }
    expect(banner(await html(PAGES.modulo!, s.shop, s.cookies.owner))).toContain(
      `href="/n/${s.shop.subdomain}/abbonamento"`,
    );
  });

  it.each(['trial', 'active'] as const)('BIL-010: in %s nessuna pagina ha il banner', async (status) => {
    const s = await shopIn(`bn-${status}`, status);
    for (const [name, page] of Object.entries(PAGES)) {
      expect(banner(await html(page, s.shop, s.cookies.owner)), name).toBeNull();
    }
  });
});

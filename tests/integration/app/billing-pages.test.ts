import { getRedirectStatusCodeFromError, getURLFromRedirectError } from 'next/dist/client/components/redirect';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import {
  getAccessFallbackHTTPStatus,
  isHTTPAccessFallbackError,
} from 'next/dist/client/components/http-access-fallback/http-access-fallback';
import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import SubscriptionPage from '@/app/x-gestione/[slug]/abbonamento/page';
import { saveFiscalData } from '@/app/x-gestione/[slug]/impostazioni/actions';
import SettingsPage from '@/app/x-gestione/[slug]/impostazioni/page';
import ShopHomePage from '@/app/x-gestione/[slug]/page';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { changeSession, deleteQueuedEmails, signIn } from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import {
  COMPLETE_FISCAL_DATA,
  fiscalDataOf,
  insertSubscriptionRow,
  NO_FISCAL_DATA,
  setFiscalData,
} from '../../fixtures/shop-billing';
import { setOpenShopStatus } from '../../fixtures/shop-modules';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  shopAudit,
  type TestMembershipRole,
  type TestShop,
} from '../../fixtures/shops';

// Le pagine Abbonamento e Impostazioni del gestionale e i loro collegamenti (05 §Endpoint e BIL-017; 03 ACC-010;
// OPS-020; note del piano di BIL-T06, decisione 3 e «Scelte del piano»). Si provano le pagine vere
// (src/app/x-gestione/[slug]/abbonamento/page.tsx, impostazioni/page.tsx e la pagina iniziale del negozio page.tsx),
// chiamate come funzioni con params e searchParams come Promise e disegnate con renderToStaticMarkup, e l'azione vera
// saveFiscalData (impostazioni/actions.ts), chiamata come la chiama React: slug legato con bind, stato precedente,
// FormData del modulo. next/headers e next/cache sono sostituiti come in shop-members.test.ts (gli header della
// richiesta in un AsyncLocalStorage del test; refresh come spia); forbidden() si legge con gli aiuti di Next.
// Il contratto delle pagine (lo usa anche l'e2e tests/e2e/billing-checkout.spec.ts):
// - Abbonamento (billing.view, solo il titolare; responsabile e contabile: forbidden() con la riga access_denied):
//   <h1>Abbonamento</h1>; il listino dei piani (nome e prezzo mensile in euro it-IT) e dei moduli acquistabili; la
//   dicitura dei prezzi «IVA esclusa, se dovuta» (priceNote, BIL-017); «Stato: <stato>» con in prova, attivo,
//   pagamento in elaborazione, pagamento non riuscito, sospeso; senza abbonamento il pulsante «Abbonati»; con un
//   abbonamento «Piano attuale: <nome>» e il pulsante «Metodo di pagamento e ricevute» (portale), senza «Abbonati».
//   Al ritorno da Stripe (?checkout=completato) dice che l'abbonamento si attiva appena Stripe conferma il pagamento;
//   con ?checkout=annullato dice «Pagamento annullato».
// - Impostazioni (settings.view: titolare e responsabile; contabile: forbidden() con access_denied): <h1>Impostazioni</h1>
//   e il modulo dei dati fiscali con i campi legalName, vatNumber, taxCode, sdiCode, pec, street, city, zip, province,
//   già compilati con i valori salvati; con ?da=abbonamento chiede di completare i dati fiscali.
// - saveFiscalData (settings.manage): requireShopAccess per prima cosa (contabile: forbidden() con access_denied, nulla
//   scritto), poi i campi con le regole di checkFiscalData (errori: { ok: false, code: 'INVALID_INPUT', errors } con un
//   messaggio per campo, nulla scritto), poi l'UPDATE di shops dentro withShop con la riga shop_fiscal_data_updated
//   (object_type 'shop', before/after con legalName, vatNumber, taxCode, sdiCode, pec, address), refresh() e
//   { ok: true }; se nulla cambia, { ok: true } senza riga di registro.
// - Pagina iniziale del negozio: il collegamento «Abbonamento» (/n/<slug>/abbonamento) a chi ha billing.view e
//   «Impostazioni» (/n/<slug>/impostazioni) a chi ha settings.view.
// Le pagine e l'azione nascono in fase codice: finché mancano, il file fallisce al caricamento.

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
const createdUsers: TestUser[] = [];
const createdShopIds: string[] = [];

const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const IP = '198.51.100.63';

beforeAll(() => {
  vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
});

afterEach(() => {
  cacheMocks.refresh.mockClear();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await deleteTestShops(owner(), createdShopIds);
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

interface Member {
  user: TestUser;
  cookie: string;
}

async function newShop(label: string): Promise<TestShop> {
  const shop = await createTestShop(owner(), label);
  createdShopIds.push(shop.id);
  return shop;
}

async function newMember(shop: TestShop, label: string, role: TestMembershipRole): Promise<Member> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  if (role === 'owner') await addShopOwner(owner(), shop.id, user.id);
  else await addShopMember(owner(), shop.id, user.id, role);
  const { cookie } = await signIn(user);
  await changeSession(owner(), cookie, { kind: 'password_totp', authenticatedSecondsAgo: 0 });
  return { user, cookie };
}

function requestHeaders(cookie: string, mode: 'navigate' | 'cors'): Headers {
  return new Headers({
    host: APP_HOST,
    cookie,
    'user-agent': USER_AGENT,
    'x-forwarded-for': IP,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': mode,
  });
}

type Outcome =
  | { kind: 'value'; value: unknown }
  | { kind: 'redirect'; url: string; status: number }
  | { kind: 'http'; status: number };

async function outcomeOf(headers: Headers, run: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { kind: 'value', value: await requestStore.run(headers, run) };
  } catch (error) {
    if (isRedirectError(error)) {
      return { kind: 'redirect', url: getURLFromRedirectError(error), status: getRedirectStatusCodeFromError(error) };
    }
    if (isHTTPAccessFallbackError(error)) return { kind: 'http', status: getAccessFallbackHTTPStatus(error) };
    throw error;
  }
}

type PageComponent = (props: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) => Promise<ReactNode>;

/** La pagina disegnata nella richiesta del membro: l'HTML, oppure il rimando o lo stato HTTP. */
async function openPage(
  page: PageComponent,
  shop: TestShop,
  member: Member,
  searchParams: Record<string, string> = {},
): Promise<{ kind: 'html'; html: string } | Exclude<Outcome, { kind: 'value' }>> {
  const outcome = await outcomeOf(requestHeaders(member.cookie, 'navigate'), async () => {
    const node = await page({
      params: Promise.resolve({ slug: shop.subdomain }),
      searchParams: Promise.resolve(searchParams),
    });
    return renderToStaticMarkup(createElement(Fragment, null, node));
  });
  return outcome.kind === 'value' ? { kind: 'html', html: outcome.value as string } : outcome;
}

async function htmlOf(page: PageComponent, shop: TestShop, member: Member, searchParams: Record<string, string> = {}) {
  const result = await openPage(page, shop, member, searchParams);
  if (result.kind !== 'html') throw new Error(`Pagina non disegnata: ${JSON.stringify(result)}`);
  return result.html;
}

const subscriptionPage = SubscriptionPage as unknown as PageComponent;
const settingsPage = SettingsPage as unknown as PageComponent;
const homePage = ShopHomePage as unknown as PageComponent;

type Fields = Readonly<Record<string, string>>;

const FISCAL_FIELDS: Fields = {
  legalName: 'Bottega Prova S.r.l.',
  vatNumber: '01234567890',
  taxCode: '',
  sdiCode: 'abc1234',
  pec: '',
  street: 'Via Roma 1',
  city: 'Torino',
  zip: '10121',
  province: 'TO',
};

function formOf(fields: Fields): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  return form;
}

const save = (shop: TestShop, member: Member, fields: Fields) =>
  outcomeOf(requestHeaders(member.cookie, 'cors'), () =>
    saveFiscalData.bind(null, shop.subdomain)(undefined as never, formOf(fields)),
  );

/** Il prezzo mensile come lo scrive la pagina (euro it-IT: «49,00 €», con lo spazio indivisibile). */
const euro = (cents: number) => new RegExp(`${(cents / 100).toFixed(2).replace('.', ',')}\\s€`, 'u');

describe('Pagina /n/<slug>/abbonamento (BIL-017, ACC-010)', () => {
  it('BIL-017: il titolare vede il listino con la dicitura «IVA esclusa, se dovuta», lo stato e, senza abbonamento, il pulsante «Abbonati»', async () => {
    const shop = await newShop('ab-listino');
    const titolare = await newMember(shop, 'ab-lis-tit', 'owner');
    const html = await htmlOf(subscriptionPage, shop, titolare);

    expect(html).toContain('<h1>Abbonamento</h1>');
    expect(html).toContain('IVA esclusa, se dovuta');
    expect(html).toContain('Bottega');
    expect(html).toContain('Professionale');
    expect(html).toMatch(euro(4900));
    expect(html).toMatch(euro(7900));
    expect(html).toContain('WhatsApp');
    expect(html).toContain('Stato: in prova');
    expect(html).toContain('Abbonati');
    expect(html).not.toContain('Metodo di pagamento e ricevute');
  });

  it('BIL-002: con un abbonamento attivo la pagina mostra il piano attuale e il portale, senza «Abbonati»', async () => {
    const shop = await newShop('ab-attivo');
    const titolare = await newMember(shop, 'ab-att-tit', 'owner');
    await insertSubscriptionRow(owner(), shop.id, {
      customerId: `cus_pagina_${shop.id.slice(0, 8)}`,
      subscriptionId: `sub_pagina_${shop.id.slice(0, 8)}`,
      stripeStatus: 'active',
      planCode: 'bottega',
    });
    await setOpenShopStatus(owner(), shop.id, 'active');
    const html = await htmlOf(subscriptionPage, shop, titolare);

    expect(html).toContain('Piano attuale: Bottega');
    expect(html).toContain('Stato: attivo');
    expect(html).toContain('Metodo di pagamento e ricevute');
    expect(html).not.toContain('Abbonati');
  });

  it('BIL-002: al ritorno da Stripe la pagina dice che l’abbonamento si attiva alla conferma del pagamento, o che il pagamento è stato annullato', async () => {
    const shop = await newShop('ab-ritorno');
    const titolare = await newMember(shop, 'ab-rit-tit', 'owner');
    expect(await htmlOf(subscriptionPage, shop, titolare, { checkout: 'completato' })).toContain(
      'si attiva appena Stripe conferma il pagamento',
    );
    expect(await htmlOf(subscriptionPage, shop, titolare, { checkout: 'annullato' })).toContain('Pagamento annullato');
  });

  it.each(['manager', 'accountant'] as const)(
    'ACC-010: la pagina è billing.view (solo il titolare): %s → 403 con la riga access_denied',
    async (role) => {
      const shop = await newShop(`ab-${role.slice(0, 7)}`);
      await newMember(shop, `ab-${role.slice(0, 4)}-tit`, 'owner');
      const member = await newMember(shop, `ab-${role.slice(0, 4)}-m`, role);
      expect(await openPage(subscriptionPage, shop, member)).toEqual({ kind: 'http', status: 403 });
      expect(await shopAudit(owner(), shop.id, ['access_denied'])).toEqual([
        expect.objectContaining({
          actor_user_id: member.user.id,
          object_type: 'permission',
          object_id: 'billing.view',
        }),
      ]);
    },
  );
});

describe('Pagina /n/<slug>/impostazioni e azione saveFiscalData (BIL-017, ACC-010, OPS-020)', () => {
  it.each(['owner', 'manager'] as const)(
    'ACC-010: %s vede le impostazioni con i dati fiscali salvati',
    async (role) => {
      const shop = await newShop(`im-${role.slice(0, 7)}`);
      if (role !== 'owner') await newMember(shop, 'im-vede-tit', 'owner');
      const member = await newMember(shop, `im-${role.slice(0, 4)}-m`, role);
      await setFiscalData(owner(), shop.id, COMPLETE_FISCAL_DATA);
      const html = await htmlOf(settingsPage, shop, member);

      expect(html).toContain('<h1>Impostazioni</h1>');
      for (const name of ['legalName', 'vatNumber', 'taxCode', 'sdiCode', 'pec', 'street', 'city', 'zip', 'province']) {
        expect(html, `campo ${name}`).toContain(`name="${name}"`);
      }
      expect(html).toContain('value="Bottega Prova S.r.l."');
      expect(html).toContain('value="01234567890"');
      expect(html).toContain('value="ABC1234"');
      expect(html).toContain('value="Via Roma 1"');
      expect(html).toContain('value="10121"');
    },
  );

  it('BIL-017: arrivando dall’abbonamento (?da=abbonamento) la pagina chiede di completare i dati fiscali', async () => {
    const shop = await newShop('im-da-abb');
    const titolare = await newMember(shop, 'im-da-tit', 'owner');
    expect(await htmlOf(settingsPage, shop, titolare, { da: 'abbonamento' })).toContain('Completa i dati fiscali');
  });

  it('ACC-010: il contabile non vede le impostazioni: 403 con la riga access_denied di settings.view', async () => {
    const shop = await newShop('im-contab');
    await newMember(shop, 'im-cont-tit', 'owner');
    const contabile = await newMember(shop, 'im-cont-m', 'accountant');
    expect(await openPage(settingsPage, shop, contabile)).toEqual({ kind: 'http', status: 403 });
    expect(await shopAudit(owner(), shop.id, ['access_denied'])).toEqual([
      expect.objectContaining({ actor_user_id: contabile.user.id, object_id: 'settings.view' }),
    ]);
  });

  it.each(['owner', 'manager'] as const)(
    'BIL-017: %s salva i dati fiscali normalizzati, con la riga shop_fiscal_data_updated e refresh()',
    async (role) => {
      const shop = await newShop(`sv-${role.slice(0, 7)}`);
      if (role !== 'owner') await newMember(shop, 'sv-tit', 'owner');
      const member = await newMember(shop, `sv-${role.slice(0, 4)}-m`, role);

      expect(await save(shop, member, FISCAL_FIELDS)).toEqual({ kind: 'value', value: { ok: true } });
      expect(await fiscalDataOf(owner(), shop.id)).toEqual(COMPLETE_FISCAL_DATA);
      expect(cacheMocks.refresh).toHaveBeenCalledTimes(1);
      expect(await shopAudit(owner(), shop.id, ['shop_fiscal_data_updated'])).toEqual([
        expect.objectContaining({
          actor_type: 'user',
          actor_user_id: member.user.id,
          object_type: 'shop',
          object_id: shop.id,
          before: { legalName: null, vatNumber: null, taxCode: null, sdiCode: null, pec: null, address: null },
          after: {
            legalName: 'Bottega Prova S.r.l.',
            vatNumber: '01234567890',
            taxCode: null,
            sdiCode: 'ABC1234',
            pec: null,
            address: { street: 'Via Roma 1', city: 'Torino', zip: '10121', province: 'TO', country: 'IT' },
          },
          ip: IP,
          user_agent: USER_AGENT,
        }),
      ]);
    },
  );

  it('BIL-017: il salvataggio parziale è ammesso; un salvataggio senza cambiamenti non scrive righe di registro', async () => {
    const shop = await newShop('sv-parziale');
    const titolare = await newMember(shop, 'sv-par-tit', 'owner');
    const partial = { ...FISCAL_FIELDS, vatNumber: '', sdiCode: '', street: '', city: '', zip: '', province: '' };

    expect(await save(shop, titolare, partial)).toEqual({ kind: 'value', value: { ok: true } });
    expect(await fiscalDataOf(owner(), shop.id)).toEqual({ ...NO_FISCAL_DATA, legal_name: 'Bottega Prova S.r.l.' });
    expect(await save(shop, titolare, partial)).toEqual({ kind: 'value', value: { ok: true } });
    expect(await shopAudit(owner(), shop.id, ['shop_fiscal_data_updated'])).toHaveLength(1);
  });

  it('BIL-017: un campo non valido non salva nulla e restituisce INVALID_INPUT con il messaggio del campo', async () => {
    const shop = await newShop('sv-errore');
    const titolare = await newMember(shop, 'sv-err-tit', 'owner');
    const outcome = await save(shop, titolare, { ...FISCAL_FIELDS, vatNumber: '123', pec: 'senza-chiocciola' });

    expect(outcome).toEqual({
      kind: 'value',
      value: {
        ok: false,
        code: 'INVALID_INPUT',
        errors: { vatNumber: expect.any(String), pec: expect.any(String) },
      },
    });
    expect(await fiscalDataOf(owner(), shop.id)).toEqual(NO_FISCAL_DATA);
    expect(cacheMocks.refresh).not.toHaveBeenCalled();
    expect(await shopAudit(owner(), shop.id, ['shop_fiscal_data_updated'])).toEqual([]);
  });

  it('ACC-010: il contabile non salva i dati fiscali: 403 con la riga access_denied di settings.manage, nulla scritto', async () => {
    const shop = await newShop('sv-contab');
    await newMember(shop, 'sv-cont-tit', 'owner');
    const contabile = await newMember(shop, 'sv-cont-m', 'accountant');

    expect(await save(shop, contabile, FISCAL_FIELDS)).toEqual({ kind: 'http', status: 403 });
    expect(await fiscalDataOf(owner(), shop.id)).toEqual(NO_FISCAL_DATA);
    expect(await shopAudit(owner(), shop.id, ['access_denied', 'shop_fiscal_data_updated'])).toEqual([
      expect.objectContaining({
        action: 'access_denied',
        actor_user_id: contabile.user.id,
        object_id: 'settings.manage',
      }),
    ]);
  });
});

describe('Pagina iniziale del negozio: collegamenti ad Abbonamento e Impostazioni (ACC-010)', () => {
  it.each([
    ['owner', true, true],
    ['manager', false, true],
    ['accountant', false, false],
  ] as const)('ACC-010: %s → Abbonamento %s, Impostazioni %s', async (role, subscription, settings) => {
    const shop = await newShop(`ho-${role.slice(0, 7)}`);
    if (role !== 'owner') await newMember(shop, 'ho-tit', 'owner');
    const member = await newMember(shop, `ho-${role.slice(0, 4)}-m`, role);
    const html = await htmlOf(homePage, shop, member);

    expect(html.includes(`href="/n/${shop.subdomain}/abbonamento"`), 'collegamento Abbonamento').toBe(subscription);
    expect(html.includes(`href="/n/${shop.subdomain}/impostazioni"`), 'collegamento Impostazioni').toBe(settings);
  });
});

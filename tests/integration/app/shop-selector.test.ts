// Selettore dei negozi /n su app (03 §Selettore dei negozi e ACC-003; ACC-T05, note (3)(b), (6) e (10)(b) del piano).
// Lo stato lo calcola shopSelectorState(headers) di src/server/auth/shop-selector.ts, provato con Headers espliciti
// come securityPageState: host diverso da app (anche senza host) → not_found, prima di leggere la sessione; nessuna
// sessione valida (nessun cookie, cookie di una sessione nata su admin, sessione scaduta per ACC-007, sessione
// enrollment) → anonymous; titolare attivo in almeno un negozio, anche closed, con una sessione né passkey né
// password_totp → activation (ACC-003: conta il tipo, non quanto è recente); poi i negozi di shops_for_user() senza le
// membership operator (fase 0) e senza quelle disattivate: nessuno → none, uno → single, più di uno → list nell'ordine
// di nome e poi sottodominio, con name, subdomain e role, negozi closed compresi. Il selettore non registra l'attività
// (last_activity_at resta null). La pagina vera, src/app/x-app/n/page.tsx, si prova con next/headers sostituito da un
// AsyncLocalStorage del test e con le funzioni vere di next/navigation, i cui esiti si leggono con gli aiuti di Next
// (nota (1)(h) del piano): not_found → notFound() (404); anonymous e activation → redirect() con 307 a
// /accedi?next=%2Fn e /attiva-accesso?next=%2Fn; single → redirect() con 307 a /n/<slug>; none e list si disegnano
// (renderToStaticMarkup) con «Nessun negozio» e il collegamento mailto all'assistenza, oppure «I tuoi negozi» e una
// voce per negozio. La pagina si chiama senza argomenti (export default async function Page(), senza params né
// searchParams) e l'albero che restituisce non ha componenti server async né Suspense, che renderToStaticMarkup non
// disegna; dei titoli e dei collegamenti conta il testo, anche dentro altri tag. Negozi e utenti sono di questo file
// (sottodomini acc-t05-… casuali), cancellati alla fine.
// Il file importa src/server/auth/shop-selector.ts e src/app/x-app/n/page.tsx, che nascono in fase codice: finché
// mancano, fallisce al caricamento.
import {
  getAccessFallbackHTTPStatus,
  isHTTPAccessFallbackError,
} from 'next/dist/client/components/http-access-fallback/http-access-fallback';
import { getRedirectStatusCodeFromError, getURLFromRedirectError } from 'next/dist/client/components/redirect';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import SelectorPage from '@/app/x-app/n/page';
import { shopSelectorState } from '@/server/auth/shop-selector';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import {
  ADMIN_HOST,
  APP_HOST,
  createTestUser,
  deleteTestUsers,
  FOREIGN_HOST,
  type TestUser,
} from '../../fixtures/auth';
import { changeSession, deleteQueuedEmails, sessionOf, signIn } from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  lastActivityOf,
  setMembership,
  type TestShop,
} from '../../fixtures/shops';

// Gli header della richiesta in corso, per headers() di next/headers sostituito: valgono anche per chiamate in
// parallelo, ciascuna dentro la sua requestStore.run.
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

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const createdShops: string[] = [];

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
/** L'IP del browser che apre la pagina (x-forwarded-for). */
const PAGE_IP = '198.51.100.21';
const MINUTE_SECONDS = 60;
const HOUR_SECONDS = 60 * MINUTE_SECONDS;
/** Il contatto dell'assistenza (decisione dell'utente del 4/12/2026, platform.supportEmail). */
const SUPPORT_EMAIL = 'assistenza@foondaco.com';
/** Le etichette dei ruoli nell'elenco della pagina. */
const ROLE_LABELS = { owner: 'Titolare', manager: 'Responsabile', accountant: 'Contabile' } as const;

const ANONYMOUS = { kind: 'anonymous' };
const NOT_FOUND = { kind: 'not_found' };
const ACTIVATION = { kind: 'activation' };
const NONE = { kind: 'none' };
const single = (shop: TestShop) => ({ kind: 'single', subdomain: shop.subdomain });

beforeAll(() => {
  // Le pagine provate qui non chiamano forbidden(); senza l'opzione di build, un forbidden() lancerebbe l'errore
  // «experimental» al posto del 403, e il test lo mostrerebbe come un errore qualsiasi (nota (1)(h) del piano).
  vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await deleteTestShops(owner(), createdShops);
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

/** Un negozio di prova di questo file (etichetta [a-z0-9-] di 1-12 caratteri), cancellato alla fine. */
async function newShop(label: string, options: { name?: string; status?: 'trial' | 'closed' } = {}): Promise<TestShop> {
  const shop = await createTestShop(owner(), label, options);
  createdShops.push(shop.id);
  return shop;
}

/**
 * Login su app; con `password` la sessione resta quella del login (controllata), con `passkey` o `password_totp` il
 * proprietario ne cambia il tipo e retrodata authenticatedAt dei secondi dati. Restituisce il cookie.
 */
async function loginAs(
  user: TestUser,
  kind: 'password' | 'password_totp' | 'passkey',
  authenticatedSecondsAgo = 0,
): Promise<string> {
  const { cookie } = await signIn(user);
  if (kind === 'password') {
    expect((await sessionOf(owner(), cookie))?.kind, 'preparativi: la sessione del login è password').toBe('password');
  } else {
    await changeSession(owner(), cookie, { kind, authenticatedSecondsAgo });
  }
  return cookie;
}

/** Gli header della richiesta di /n: Host (app se non è dato; null: nessun Host), user-agent, IP e cookie. */
function requestHeaders(options: { cookie?: string; host?: string | null } = {}): Headers {
  const headers = new Headers({ 'user-agent': USER_AGENT, 'x-forwarded-for': PAGE_IP });
  const host = options.host === undefined ? APP_HOST : options.host;
  if (host !== null) headers.set('host', host);
  if (options.cookie !== undefined) headers.set('cookie', options.cookie);
  return headers;
}

/** Lo stato del selettore per la richiesta data. */
const stateFor = (options: { cookie?: string; host?: string | null } = {}) =>
  shopSelectorState(requestHeaders(options));

type PageOutcome =
  | { kind: 'rendered'; html: string }
  | { kind: 'redirect'; url: string; status: number }
  | { kind: 'http-fallback'; status: number };

/**
 * La pagina /n per la richiesta data, con le funzioni vere di next/navigation: l'HTML se si disegna, altrimenti
 * l'indirizzo e lo stato di redirect(), o lo stato di notFound() e forbidden(). Ogni altro errore risale.
 */
async function openSelector(options: { cookie?: string; host?: string | null } = {}): Promise<PageOutcome> {
  return requestStore.run(requestHeaders(options), async (): Promise<PageOutcome> => {
    try {
      const element = await SelectorPage();
      return { kind: 'rendered', html: renderToStaticMarkup(element) };
    } catch (error) {
      if (isRedirectError(error)) {
        return {
          kind: 'redirect',
          url: getURLFromRedirectError(error),
          status: getRedirectStatusCodeFromError(error),
        };
      }
      if (isHTTPAccessFallbackError(error)) {
        return { kind: 'http-fallback', status: getAccessFallbackHTTPStatus(error) };
      }
      throw error;
    }
  });
}

/** L'HTML della pagina, che doveva disegnarsi senza lanciare. */
function htmlOf(outcome: PageOutcome): string {
  if (outcome.kind !== 'rendered') {
    throw new Error(`La pagina doveva disegnarsi, invece: ${JSON.stringify(outcome)}`);
  }
  return outcome.html;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Il testo di un frammento di HTML: senza tag, con gli spazi ridotti a uno e senza spazi ai bordi. */
const textOf = (html: string) =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Il testo dei titoli <h1> dell'HTML, nell'ordine. */
function headingTexts(html: string): string[] {
  return [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map((match) => textOf(match[1]!));
}

/** Il testo dei collegamenti <a> dell'HTML il cui href corrisponde al modello, nell'ordine. */
function linkTexts(html: string, hrefPattern: RegExp): string[] {
  return [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)]
    .filter((match) => {
      const href = /\shref="([^"]*)"/.exec(match[1]!)?.[1];
      return href !== undefined && hrefPattern.test(href);
    })
    .map((match) => textOf(match[2]!));
}

/** Le voci di elenco (<li>) dell'HTML con un collegamento a /n/…, nell'ordine. */
function shopItems(html: string): string[] {
  return [...html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)]
    .map((match) => match[1]!)
    .filter((item) => item.includes('href="/n/'));
}

describe('stato del selettore (shopSelectorState)', () => {
  it('03§Selettore: senza cookie, con il cookie di una sessione nata su admin, con una sessione scaduta per ACC-007 o con una sessione enrollment riscritta su app lo stato è anonymous, anche per il membro attivo di un negozio', async () => {
    const user = await newUser('sel-anonimo');
    const shop = await newShop('sel-anonimo');
    await addShopMember(owner(), shop.id, user.id, 'manager');
    const valid = await loginAs(user, 'password');
    expect(await stateFor({ cookie: valid }), 'preparativi: con una sessione valida di app').toEqual(single(shop));

    expect(await stateFor(), 'senza cookie').toEqual(ANONYMOUS);
    const panel = await signIn(user, { host: ADMIN_HOST });
    expect(await stateFor({ cookie: panel.cookie }), 'sessione nata su admin').toEqual(ANONYMOUS);
    const expired = await signIn(user, { rememberMe: false });
    await changeSession(owner(), expired.cookie, { rememberMe: false, authenticatedSecondsAgo: 13 * HOUR_SECONDS });
    expect(await stateFor({ cookie: expired.cookie }), 'sessione scaduta per ACC-007').toEqual(ANONYMOUS);
    const enrollment = await signIn(user);
    await changeSession(owner(), enrollment.cookie, { kind: 'enrollment' });
    expect(await stateFor({ cookie: enrollment.cookie }), 'sessione enrollment su app').toEqual(ANONYMOUS);
  });

  it('03§Selettore: su un host diverso da app (admin, il sito di un negozio, nessun Host) lo stato è not_found, con o senza la sessione di app, e anche con una sessione valida di admin su admin', async () => {
    const user = await newUser('sel-host');
    const shop = await newShop('sel-host');
    await addShopMember(owner(), shop.id, user.id, 'manager');
    const cookie = await loginAs(user, 'password');
    expect(await stateFor({ cookie }), 'preparativi: su app').toEqual(single(shop));

    for (const [label, host] of [
      ['admin', ADMIN_HOST],
      ['sito di un negozio', FOREIGN_HOST],
      ['nessun Host', null],
    ] as const) {
      expect(await stateFor({ cookie, host }), `${label}, con la sessione di app`).toEqual(NOT_FOUND);
      expect(await stateFor({ host }), `${label}, senza cookie`).toEqual(NOT_FOUND);
    }
    const panel = await signIn(user, { host: ADMIN_HOST });
    expect(await stateFor({ cookie: panel.cookie, host: ADMIN_HOST }), 'sessione di admin su admin').toEqual(NOT_FOUND);
  });

  it('03§Selettore: un utente senza membership, o con la sola membership disattivata, ha lo stato none', async () => {
    const lonely = await newUser('sel-nessuno');
    expect(await stateFor({ cookie: await loginAs(lonely, 'password') }), 'nessuna membership').toEqual(NONE);

    const former = await newUser('sel-ex-membro');
    const shop = await newShop('sel-ex');
    await addShopMember(owner(), shop.id, former.id, 'manager', { active: false });
    expect(await stateFor({ cookie: await loginAs(former, 'password') }), 'solo una membership disattivata').toEqual(
      NONE,
    );
  });

  it('03§Selettore: con una sola membership (contabile, sessione password) lo stato è single con il sottodominio del negozio', async () => {
    const user = await newUser('sel-uno');
    const shop = await newShop('sel-uno');
    await addShopMember(owner(), shop.id, user.id, 'accountant');
    expect(await stateFor({ cookie: await loginAs(user, 'password') })).toEqual(single(shop));
  });

  it('03§Selettore: con più negozi lo stato è list in ordine di nome e poi di sottodominio, diverso dall’ordine di creazione (e dal suo inverso), da quello dei soli sottodomini e da quello dei ruoli, con nome, sottodominio e ruolo di ciascun negozio', async () => {
    const user = await newUser('sel-elenco');
    // Creazione: Mercato (sel-m2), Zucca (sel-a), Mercato (sel-m1). Attesa: Mercato sel-m1, Mercato sel-m2, Zucca.
    const mercato2 = await newShop('sel-m2', { name: 'Mercato' });
    const zucca = await newShop('sel-a', { name: 'Zucca' });
    const mercato1 = await newShop('sel-m1', { name: 'Mercato' });
    await addShopOwner(owner(), mercato2.id, user.id);
    await addShopMember(owner(), zucca.id, user.id, 'accountant');
    await addShopMember(owner(), mercato1.id, user.id, 'manager');
    // Un titolare: la sessione è forte, così ACC-003 non porta all'attivazione.
    const cookie = await loginAs(user, 'password_totp');

    expect(await stateFor({ cookie })).toEqual({
      kind: 'list',
      shops: [
        { name: 'Mercato', subdomain: mercato1.subdomain, role: 'manager' },
        { name: 'Mercato', subdomain: mercato2.subdomain, role: 'owner' },
        { name: 'Zucca', subdomain: zucca.subdomain, role: 'accountant' },
      ],
    });
  });

  it('03§Selettore: il ruolo operator non conta (fase 0): con la sola membership operator lo stato è none, con una operator e una vera è single sul negozio della vera', async () => {
    const operatorOnly = await newUser('sel-operatore');
    const operatorShop = await newShop('sel-op');
    await addShopMember(owner(), operatorShop.id, operatorOnly.id, 'operator');
    expect(await stateFor({ cookie: await loginAs(operatorOnly, 'password') }), 'solo operator').toEqual(NONE);

    const mixed = await newUser('sel-op-misto');
    const otherOperatorShop = await newShop('sel-op2', { name: 'Alfa operatore' });
    const realShop = await newShop('sel-vero', { name: 'Zeta vero' });
    await addShopMember(owner(), otherOperatorShop.id, mixed.id, 'operator');
    await addShopMember(owner(), realShop.id, mixed.id, 'manager');
    expect(await stateFor({ cookie: await loginAs(mixed, 'password') }), 'operator e responsabile').toEqual(
      single(realShop),
    );
  });

  it('03§Selettore ACC-003: una membership disattivata non conta, anche di titolare: un titolare disattivato che è responsabile attivo di un altro negozio, con una sessione password, ha lo stato single sul negozio attivo', async () => {
    const user = await newUser('sel-ex-tit');
    const formerShop = await newShop('sel-ex-tit', { name: 'Alfa disattivato' });
    const activeShop = await newShop('sel-attivo', { name: 'Zeta attivo' });
    const formerOwnership = await addShopOwner(owner(), formerShop.id, user.id);
    await setMembership(owner(), formerOwnership, { active: false });
    await addShopMember(owner(), activeShop.id, user.id, 'manager');

    expect(await stateFor({ cookie: await loginAs(user, 'password') })).toEqual(single(activeShop));
  });

  it('03§Selettore ACC-003: un titolare con una sessione password ha lo stato activation, con un solo negozio e anche quando è titolare solo di un negozio closed e responsabile di un altro negozio aperto', async () => {
    const soleOwner = await newUser('sel-titolare');
    const shop = await newShop('sel-tit');
    await addShopOwner(owner(), shop.id, soleOwner.id);
    expect(await stateFor({ cookie: await loginAs(soleOwner, 'password') }), 'titolare di un negozio').toEqual(
      ACTIVATION,
    );

    const closedOwner = await newUser('sel-tit-chiuso');
    const closedShop = await newShop('sel-tit-ch', { status: 'closed' });
    const openShop = await newShop('sel-resp');
    await addShopOwner(owner(), closedShop.id, closedOwner.id);
    await addShopMember(owner(), openShop.id, closedOwner.id, 'manager');
    expect(
      await stateFor({ cookie: await loginAs(closedOwner, 'password') }),
      'titolare di un negozio closed e responsabile di uno aperto',
    ).toEqual(ACTIVATION);
  });

  it('03§Selettore ACC-003: un titolare con una sessione forte non passa dall’attivazione, anche se non è recente: password_totp con un negozio → single; passkey di 6 minuti prima con due negozi, uno closed → list', async () => {
    const totpOwner = await newUser('sel-tit-totp');
    const shop = await newShop('sel-totp');
    await addShopOwner(owner(), shop.id, totpOwner.id);
    expect(await stateFor({ cookie: await loginAs(totpOwner, 'password_totp') }), 'password_totp').toEqual(
      single(shop),
    );

    const passkeyOwner = await newUser('sel-tit-pk');
    const closedShop = await newShop('sel-pk-ch', { name: 'Bottega chiusa', status: 'closed' });
    const openShop = await newShop('sel-pk', { name: 'Alimentari aperti' });
    await addShopOwner(owner(), closedShop.id, passkeyOwner.id);
    await addShopMember(owner(), openShop.id, passkeyOwner.id, 'accountant');
    expect(
      await stateFor({ cookie: await loginAs(passkeyOwner, 'passkey', 6 * MINUTE_SECONDS) }),
      'passkey non recente',
    ).toEqual({
      kind: 'list',
      shops: [
        { name: 'Alimentari aperti', subdomain: openShop.subdomain, role: 'accountant' },
        { name: 'Bottega chiusa', subdomain: closedShop.subdomain, role: 'owner' },
      ],
    });
  });

  it('03§Selettore ACC-003: un responsabile o un contabile con una sessione password non passano dall’attivazione, che vale solo per i titolari (single con un negozio, list con due)', async () => {
    const manager = await newUser('sel-resp');
    const shop = await newShop('sel-resp1');
    await addShopMember(owner(), shop.id, manager.id, 'manager');
    expect(await stateFor({ cookie: await loginAs(manager, 'password') }), 'responsabile').toEqual(single(shop));

    const both = await newUser('sel-resp-cont');
    const first = await newShop('sel-rc1', { name: 'Cartoleria' });
    const second = await newShop('sel-rc2', { name: 'Bottega' });
    await addShopMember(owner(), first.id, both.id, 'manager');
    await addShopMember(owner(), second.id, both.id, 'accountant');
    expect(await stateFor({ cookie: await loginAs(both, 'password') }), 'responsabile e contabile').toEqual({
      kind: 'list',
      shops: [
        { name: 'Bottega', subdomain: second.subdomain, role: 'accountant' },
        { name: 'Cartoleria', subdomain: first.subdomain, role: 'manager' },
      ],
    });
  });

  it('03§Selettore: un negozio closed compare nell’elenco con gli altri, con il suo ruolo', async () => {
    const user = await newUser('sel-chiuso');
    const openShop = await newShop('sel-aperto', { name: 'Ferramenta' });
    const closedShop = await newShop('sel-chiuso', { name: 'Edicola', status: 'closed' });
    await addShopMember(owner(), openShop.id, user.id, 'manager');
    await addShopMember(owner(), closedShop.id, user.id, 'accountant');

    expect(await stateFor({ cookie: await loginAs(user, 'password') })).toEqual({
      kind: 'list',
      shops: [
        { name: 'Edicola', subdomain: closedShop.subdomain, role: 'accountant' },
        { name: 'Ferramenta', subdomain: openShop.subdomain, role: 'manager' },
      ],
    });
  });
});

describe('pagina /n (src/app/x-app/n/page.tsx)', () => {
  it('03§Selettore: su un host diverso da app la pagina chiama notFound() (404), con o senza la sessione di app', async () => {
    const user = await newUser('pag-host');
    const shop = await newShop('pag-host');
    await addShopMember(owner(), shop.id, user.id, 'manager');
    const cookie = await loginAs(user, 'password');

    expect(await openSelector({ cookie, host: ADMIN_HOST }), 'admin, con la sessione di app').toEqual({
      kind: 'http-fallback',
      status: 404,
    });
    expect(await openSelector({ host: ADMIN_HOST }), 'admin, senza cookie').toEqual({
      kind: 'http-fallback',
      status: 404,
    });
  });

  it('03§Selettore: senza una sessione valida (nessun cookie, cookie di una sessione nata su admin) la pagina rimanda con 307 a /accedi?next=%2Fn', async () => {
    const user = await newUser('pag-anonimo');
    const shop = await newShop('pag-anonimo');
    await addShopMember(owner(), shop.id, user.id, 'manager');
    const toLogin = { kind: 'redirect', url: '/accedi?next=%2Fn', status: 307 };

    expect(await openSelector(), 'senza cookie').toEqual(toLogin);
    const panel = await signIn(user, { host: ADMIN_HOST });
    expect(await openSelector({ cookie: panel.cookie }), 'sessione nata su admin').toEqual(toLogin);
  });

  it('03§Selettore ACC-003: un titolare con una sessione password è rimandato con 307 a /attiva-accesso?next=%2Fn', async () => {
    const user = await newUser('pag-titolare');
    const shop = await newShop('pag-tit');
    await addShopOwner(owner(), shop.id, user.id);

    expect(await openSelector({ cookie: await loginAs(user, 'password') })).toEqual({
      kind: 'redirect',
      url: '/attiva-accesso?next=%2Fn',
      status: 307,
    });
  });

  it('03§Selettore: con un solo negozio la pagina rimanda a /n/<slug> con 307 (redirect() di Next, non 302)', async () => {
    const user = await newUser('pag-uno');
    const shop = await newShop('pag-uno');
    await addShopMember(owner(), shop.id, user.id, 'manager');

    expect(await openSelector({ cookie: await loginAs(user, 'password') })).toEqual({
      kind: 'redirect',
      url: `/n/${shop.subdomain}`,
      status: 307,
    });
  });

  it('03§Selettore: senza negozi la pagina non lancia e mostra «Nessun negozio» con il collegamento mailto all’assistenza, assistenza@foondaco.com', async () => {
    const user = await newUser('pag-nessuno');
    const html = htmlOf(await openSelector({ cookie: await loginAs(user, 'password') }));

    expect(headingTexts(html), 'il titolo').toContain('Nessun negozio');
    expect(
      linkTexts(html, new RegExp(`^mailto:${escapeRegExp(SUPPORT_EMAIL)}(\\?.*)?$`)),
      'il collegamento mailto con il testo dell’indirizzo',
    ).toEqual([SUPPORT_EMAIL]);
    expect(shopItems(html), 'nessuna voce di negozio').toEqual([]);
  });

  it('03§Selettore: con più negozi la pagina mostra «I tuoi negozi» e, nell’ordine dello stato, una voce di elenco per negozio con il collegamento a /n/<slug> che ha per testo il nome, lo slug e l’etichetta del ruolo (Titolare, Responsabile, Contabile)', async () => {
    const user = await newUser('pag-elenco');
    // Creazione: Cartoleria, Alimentari, Bottega. Attesa: Alimentari, Bottega, Cartoleria.
    const cartoleria = await newShop('pag-c', { name: 'Cartoleria' });
    const alimentari = await newShop('pag-a', { name: 'Alimentari' });
    const bottega = await newShop('pag-b', { name: 'Bottega' });
    await addShopOwner(owner(), cartoleria.id, user.id);
    await addShopMember(owner(), alimentari.id, user.id, 'accountant');
    await addShopMember(owner(), bottega.id, user.id, 'manager');
    const cookie = await loginAs(user, 'password_totp');

    const html = htmlOf(await openSelector({ cookie }));
    expect(headingTexts(html), 'il titolo').toContain('I tuoi negozi');
    const expected = [
      { shop: alimentari, role: 'accountant' },
      { shop: bottega, role: 'manager' },
      { shop: cartoleria, role: 'owner' },
    ] as const;
    const items = shopItems(html);
    expect(items, 'una voce per negozio').toHaveLength(expected.length);
    expected.forEach(({ shop, role }, index) => {
      const item = items[index]!;
      const href = `href="/n/${shop.subdomain}"`;
      expect(
        linkTexts(item, new RegExp(`^/n/${escapeRegExp(shop.subdomain)}$`)),
        `${shop.name}: il collegamento con il nome`,
      ).toEqual([shop.name]);
      expect(item.replace(href, ''), `${shop.name}: lo slug, oltre al collegamento`).toContain(shop.subdomain);
      expect(item, `${shop.name}: il ruolo`).toContain(ROLE_LABELS[role]);
      for (const [other, label] of Object.entries(ROLE_LABELS)) {
        if (other !== role) expect(item, `${shop.name}: non il ruolo ${label}`).not.toContain(label);
      }
    });
  });
});

describe('attività del negozio', () => {
  it('03§Selettore: né lo stato né la pagina /n scrivono last_activity_at, che resta null, con uno e con più negozi', async () => {
    const singleUser = await newUser('att-uno');
    const singleShop = await newShop('att-uno');
    await addShopMember(owner(), singleShop.id, singleUser.id, 'manager');
    const listUser = await newUser('att-elenco');
    const firstShop = await newShop('att-a');
    const secondShop = await newShop('att-b');
    await addShopOwner(owner(), firstShop.id, listUser.id);
    await addShopMember(owner(), secondShop.id, listUser.id, 'accountant');
    const shops = [singleShop, firstShop, secondShop];
    for (const shop of shops) {
      expect(await lastActivityOf(owner(), shop.id), `preparativi: ${shop.name} senza attività`).toBeNull();
    }

    const singleCookie = await loginAs(singleUser, 'password');
    expect(await stateFor({ cookie: singleCookie }), 'stato con un negozio').toEqual(single(singleShop));
    expect(await openSelector({ cookie: singleCookie }), 'pagina con un negozio').toEqual({
      kind: 'redirect',
      url: `/n/${singleShop.subdomain}`,
      status: 307,
    });
    const listCookie = await loginAs(listUser, 'password_totp');
    expect(await stateFor({ cookie: listCookie }), 'stato con due negozi').toMatchObject({ kind: 'list' });
    expect(await openSelector({ cookie: listCookie }), 'pagina con due negozi').toMatchObject({ kind: 'rendered' });

    for (const shop of shops) {
      expect(await lastActivityOf(owner(), shop.id), `${shop.name}: last_activity_at`).toBeNull();
    }
  });
});

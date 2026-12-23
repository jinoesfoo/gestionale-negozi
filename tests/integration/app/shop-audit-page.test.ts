import { getRedirectStatusCodeFromError, getURLFromRedirectError } from 'next/dist/client/components/redirect';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import {
  getAccessFallbackHTTPStatus,
  isHTTPAccessFallbackError,
} from 'next/dist/client/components/http-access-fallback/http-access-fallback';
import { randomBytes } from 'node:crypto';
import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import ShopAuditPage from '@/app/x-gestione/[slug]/registro/page';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { changeSession, deleteQueuedEmails, signIn } from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  shopAudit,
  type TestMembershipRole,
  type TestShop,
} from '../../fixtures/shops';

// Il registro del negozio per il titolare, /n/<slug>/registro (08 OPS-022, §Registro; 03 ACC-010; note del piano di
// OPS-T08, decisione 12, e contratto della fase test, tests/ops-t08-contratto.md, «Pagine del gestionale»). Si prova la
// pagina vera (src/app/x-gestione/[slug]/registro/page.tsx), chiamata come funzione con params e searchParams come
// Promise e disegnata con renderToStaticMarkup, con next/headers sostituito come in invoices-page.test.ts. Le righe di
// audit_log le scrive il proprietario (00 §5: date retrodatate o fissate a un'ora di Roma), in due negozi e nel
// registro di piattaforma. Il contratto:
// - requireShopAccess(slug, { action: 'audit.view', loginNext: '/registro' }): il titolare la vede; responsabile e
//   contabile ricevono 403 (forbidden()) con la riga access_denied su audit.view; un negozio closed rimanda alla pagina
//   di chiusura; senza sessione il rimando è /accedi?next=%2Fn%2F<slug>%2Fregistro; in cima il banner di fatturazione;
// - le sole righe del negozio (non quelle di un altro negozio né quelle di piattaforma, con shop_id NULL), dalla più
//   recente, 50 per pagina, con i collegamenti /n/<slug>/registro?…&pagina=N alle pagine vicine che conservano i
//   filtri; ogni riga in un <tr> con data e ora di Roma (gg/mm/aaaa HH:MM:SS), chi (nome ed email del membro;
//   «Sistema»; «Amministratore»; l'id se l'utente non c'è più), l'azione, l'oggetto (object_type object_id), l'IP, e
//   before/after in un <details>;
// - i filtri della query: utente (id di un membro, oppure sistema o amministratore), azione, da e a (AAAA-MM-GG, giorni
//   di Roma compresi: una riga alle 23:30 di Roma del giorno «a» c'è, una alle 00:30 di Roma del giorno dopo no, anche
//   se in UTC sono lo stesso giorno); un valore non valido (data malformata, pagina non numerica) si ignora.
// Gli oggetti delle righe portano un'etichetta casuale di questo file: le prove guardano quelle, perché le azioni e i
// membri compaiono anche nei menu dei filtri. La pagina nasce in fase codice: finché manca, il file fallisce al
// caricamento.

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
const RUN = randomBytes(4).toString('hex');
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const IP = '198.51.100.82';
const createdUsers: TestUser[] = [];
const createdShopIds: string[] = [];

beforeAll(() => {
  vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
});

afterAll(async () => {
  vi.unstubAllEnvs();
  // Le righe di piattaforma di questo file (shop_id NULL): quelle dei suoi utenti le toglie anche deleteTestUsers.
  await owner().query('DELETE FROM public.audit_log WHERE shop_id IS NULL AND object_id = ANY($1::text[])', [
    [marker('piattaforma')],
  ]);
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

async function newShop(label: string, status: 'trial' | 'closed' = 'trial'): Promise<TestShop> {
  const shop = await createTestShop(owner(), label, { status });
  createdShopIds.push(shop.id);
  return shop;
}

/**
 * OPS-T11 (08 OPS-048): un titolare di sfondo, un altro utente senza sessione, che ha accettato le condizioni correnti
 * (addShopOwner). Senza, un negozio non closed con il solo responsabile o contabile è bloccato dal controllo delle
 * condizioni, che si prova in terms-access.test.ts.
 */
async function acceptingOwner(shop: TestShop): Promise<void> {
  const user = await createTestUser(owner(), 'sfondo-titolare');
  createdUsers.push(user);
  await addShopOwner(owner(), shop.id, user.id);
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

/** L'oggetto di una riga di prova: obj.<nome>.<etichetta casuale del file>, che nessun altro testo della pagina ha. */
const marker = (name: string) => `obj.${name}.${RUN}`;

interface AuditInput {
  actorType?: 'user' | 'admin' | 'system';
  actorUserId?: string | null;
  action?: string;
  objectType?: string;
  /** Il nome dell'oggetto, a cui si aggiunge l'etichetta del file (marker). */
  object: string;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  /** created_at = now() meno questi secondi (predefinito 60)… */
  secondsAgo?: number;
  /** …oppure a quest'ora di Roma (giorno AAAA-MM-GG e ora HH:MM:SS). */
  romeAt?: { day: string; time: string };
}

/** Una riga di audit_log scritta dal proprietario, nel negozio dato o di piattaforma (shopId null). */
async function insertAudit(shopId: string | null, input: AuditInput): Promise<void> {
  await owner().query(
    `INSERT INTO public.audit_log
       (shop_id, actor_type, actor_user_id, action, object_type, object_id, before, after, ip, user_agent, created_at)
     VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::inet, $10,
             CASE WHEN $11::date IS NULL THEN now() - make_interval(secs => $12::double precision)
                  ELSE ($11::date + $13::time) AT TIME ZONE 'Europe/Rome' END)`,
    [
      shopId,
      input.actorType ?? 'user',
      input.actorUserId ?? null,
      input.action ?? 'ops_t08_prova',
      input.objectType ?? 'prova',
      marker(input.object),
      input.before === undefined ? null : JSON.stringify(input.before),
      input.after === undefined ? null : JSON.stringify(input.after),
      input.ip ?? null,
      'Agente di prova',
      input.romeAt?.day ?? null,
      input.secondsAgo ?? 60,
      input.romeAt?.time ?? '00:00:00',
    ],
  );
}

/** Il giorno di Roma di oggi più offset giorni (AAAA-MM-GG), dal database. */
async function romeDay(offset: number): Promise<string> {
  const result = await owner().query<{ day: string }>(
    "SELECT ((now() AT TIME ZONE 'Europe/Rome')::date + $1::int)::text AS day",
    [offset],
  );
  return result.rows[0]!.day;
}

/** AAAA-MM-GG → gg/mm/aaaa. */
const italianDay = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;

function requestHeaders(cookie: string | null): Headers {
  const headers = new Headers({
    host: APP_HOST,
    'user-agent': USER_AGENT,
    'x-forwarded-for': IP,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'navigate',
  });
  if (cookie !== null) headers.set('cookie', cookie);
  return headers;
}

type PageComponent = (props: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) => Promise<ReactNode>;

const auditPage = ShopAuditPage as unknown as PageComponent;

type PageOutcome =
  { kind: 'html'; html: string } | { kind: 'redirect'; url: string; status: number } | { kind: 'http'; status: number };

async function openPage(
  shop: TestShop,
  cookie: string | null,
  searchParams: Record<string, string> = {},
): Promise<PageOutcome> {
  try {
    const html = await requestStore.run(requestHeaders(cookie), async () => {
      const node = await auditPage({
        params: Promise.resolve({ slug: shop.subdomain }),
        searchParams: Promise.resolve(searchParams),
      });
      return renderToStaticMarkup(createElement(Fragment, null, node));
    });
    return { kind: 'html', html };
  } catch (error) {
    if (isRedirectError(error)) {
      return { kind: 'redirect', url: getURLFromRedirectError(error), status: getRedirectStatusCodeFromError(error) };
    }
    if (isHTTPAccessFallbackError(error)) return { kind: 'http', status: getAccessFallbackHTTPStatus(error) };
    throw error;
  }
}

async function htmlOf(shop: TestShop, member: Member, searchParams: Record<string, string> = {}): Promise<string> {
  const result = await openPage(shop, member.cookie, searchParams);
  if (result.kind !== 'html') throw new Error(`Pagina non disegnata: ${JSON.stringify(result)}`);
  return result.html;
}

/** Le righe di prova mostrate, nell'ordine della pagina (i nomi degli oggetti, senza l'etichetta del file). */
function shownObjects(html: string): string[] {
  const found = [...html.matchAll(new RegExp(`obj\\.([a-z0-9-]+)\\.${RUN}`, 'g'))].map((match) => match[1]!);
  return [...new Set(found)];
}

/** Il <tr> della pagina che contiene l'oggetto dato. */
function rowOf(html: string, object: string): string {
  const row = [...html.matchAll(/<tr\b[\s\S]*?<\/tr>/g)]
    .map((match) => match[0])
    .find((tr) => tr.includes(marker(object)));
  if (row === undefined) throw new Error(`Riga ${object} non mostrata.`);
  return row;
}

/** I collegamenti (distinti) alle pagine del registro del negozio, come URLSearchParams. */
function pageLinks(html: string, shop: TestShop): URLSearchParams[] {
  const base = `/n/${shop.subdomain}/registro?`;
  const hrefs = [...html.matchAll(/href="([^"]*)"/g)]
    .map((match) => match[1]!.replaceAll('&amp;', '&'))
    .filter((href) => href.startsWith(base));
  return [...new Set(hrefs)].map((href) => new URLSearchParams(href.slice(base.length)));
}

/** Il testo dell'HTML con le entità di React per apostrofi e virgolette riportate ai caratteri. */
const plain = (html: string) => html.replaceAll('&#x27;', "'").replaceAll('&quot;', '"');

describe('pagina /n/<slug>/registro: righe, ordine e colonne (OPS-022)', () => {
  it('OPS-022: il titolare vede solo le righe del suo negozio, non quelle di un altro negozio né quelle di piattaforma, dalla più recente, con chi (nome ed email del membro, «Sistema», «Amministratore», l’id dell’utente che non c’è più), azione, oggetto e IP', async () => {
    const shop = await newShop('ra-righe');
    const other = await newShop('ra-righe-b');
    const titolare = await newMember(shop, 'ra-ri-tit', 'owner');
    const contabile = await newMember(shop, 'ra-ri-con', 'accountant');
    const gone = `prova-sparito-${RUN}`;
    await insertAudit(shop.id, {
      actorUserId: contabile.user.id,
      action: 'ops_t08_dal_contabile',
      objectType: 'export',
      object: 'contabile',
      ip: '203.0.113.77',
      secondsAgo: 500,
    });
    await insertAudit(shop.id, {
      actorType: 'system',
      action: 'ops_t08_di_sistema',
      object: 'sistema',
      secondsAgo: 400,
    });
    await insertAudit(shop.id, {
      actorType: 'admin',
      actorUserId: `prova-admin-${RUN}`,
      action: 'ops_t08_da_admin',
      object: 'admin',
      secondsAgo: 300,
    });
    await insertAudit(shop.id, { actorUserId: gone, action: 'ops_t08_sparito', object: 'sparito', secondsAgo: 200 });
    await insertAudit(shop.id, { actorUserId: titolare.user.id, object: 'titolare', secondsAgo: 100 });
    await insertAudit(other.id, { actorUserId: titolare.user.id, object: 'altro-negozio', secondsAgo: 50 });
    await insertAudit(null, { actorUserId: titolare.user.id, object: 'piattaforma', secondsAgo: 50 });

    const html = await htmlOf(shop, titolare);
    expect(html).toContain('<h1>Registro</h1>');
    expect(shownObjects(html)).toEqual(['titolare', 'sparito', 'admin', 'sistema', 'contabile']);

    const byAccountant = plain(rowOf(html, 'contabile'));
    expect(byAccountant).toContain(`Utente ra-ri-con`);
    expect(byAccountant).toContain(contabile.user.email);
    expect(byAccountant).toContain('ops_t08_dal_contabile');
    expect(byAccountant).toContain(`export ${marker('contabile')}`);
    expect(byAccountant).toContain('203.0.113.77');
    expect(rowOf(html, 'sistema')).toContain('Sistema');
    expect(rowOf(html, 'admin')).toContain('Amministratore');
    expect(rowOf(html, 'sparito')).toContain(gone);
    expect(plain(rowOf(html, 'titolare'))).toContain(titolare.user.email);
  });

  it('OPS-022: data e ora in gg/mm/aaaa HH:MM:SS di Roma; before e after, se ci sono, dentro un <details> come JSON', async () => {
    const shop = await newShop('ra-data');
    const titolare = await newMember(shop, 'ra-da-tit', 'owner');
    const day = await romeDay(-10);
    await insertAudit(shop.id, {
      actorUserId: titolare.user.id,
      object: 'con-dati',
      before: { piano: 'bottega' },
      after: { piano: 'professionale' },
      romeAt: { day, time: '23:30:15' },
    });
    await insertAudit(shop.id, { actorUserId: titolare.user.id, object: 'senza-dati', secondsAgo: 30 });

    const html = await htmlOf(shop, titolare);
    const withData = plain(rowOf(html, 'con-dati'));
    expect(withData).toContain(`${italianDay(day)} 23:30:15`);
    const details = /<details\b[\s\S]*?<\/details>/.exec(withData)?.[0];
    expect(details, 'before e after in un <details>').toBeDefined();
    expect(details).toMatch(/"piano":\s*"bottega"/);
    expect(details).toMatch(/"piano":\s*"professionale"/);
    expect(rowOf(html, 'senza-dati')).not.toContain('<details');
  });

  it('OPS-022: 50 righe per pagina dalla più recente; i collegamenti alle pagine vicine conservano i filtri; ?pagina=2 mostra il resto', async () => {
    const shop = await newShop('ra-pagine');
    const titolare = await newMember(shop, 'ra-pa-tit', 'owner');
    // 51 righe con l'azione filtrata (riga-001 la più vecchia, riga-051 la più recente) e una con un'altra azione.
    await owner().query(
      `INSERT INTO public.audit_log (shop_id, actor_type, actor_user_id, action, object_type, object_id, created_at)
       SELECT $1::uuid, 'user', $2, 'ops_t08_pagine', 'prova', 'obj.riga-' || lpad(i::text, 3, '0') || '.' || $3,
              now() - make_interval(secs => (100 - i)::double precision)
         FROM generate_series(1, 51) AS i`,
      [shop.id, titolare.user.id, RUN],
    );
    await insertAudit(shop.id, {
      actorUserId: titolare.user.id,
      action: 'ops_t08_altra',
      object: 'altra',
      secondsAgo: 10,
    });
    const expected = Array.from({ length: 51 }, (_, i) => `riga-${String(51 - i).padStart(3, '0')}`);

    const first = await htmlOf(shop, titolare, { azione: 'ops_t08_pagine' });
    expect(shownObjects(first)).toEqual(expected.slice(0, 50));
    const firstLinks = pageLinks(first, shop);
    expect(
      firstLinks.map((params) => [params.get('azione'), params.get('pagina')]),
      'solo il collegamento alla pagina 2, con il filtro',
    ).toEqual([['ops_t08_pagine', '2']]);

    const second = await htmlOf(shop, titolare, { azione: 'ops_t08_pagine', pagina: '2' });
    expect(shownObjects(second)).toEqual(['riga-001']);
    expect(
      pageLinks(second, shop).map((params) => [params.get('azione'), params.get('pagina')]),
      'solo il collegamento alla pagina 1, con il filtro',
    ).toEqual([['ops_t08_pagine', '1']]);

    // Senza filtri le righe sono 52: la prima pagina ha le 50 più recenti, la seconda le 2 più vecchie.
    const unfiltered = await htmlOf(shop, titolare);
    expect(shownObjects(unfiltered)).toEqual(['altra', ...expected.slice(0, 49)]);
    expect(shownObjects(await htmlOf(shop, titolare, { pagina: '2' }))).toEqual(['riga-002', 'riga-001']);
  });
});

describe('pagina /n/<slug>/registro: filtri (OPS-022)', () => {
  it('OPS-022: il filtro utente mostra le righe del membro scelto per id; «sistema» quelle del sistema; «amministratore» quelle degli amministratori; il filtro azione quelle dell’azione', async () => {
    const shop = await newShop('rf-utente');
    const titolare = await newMember(shop, 'rf-ut-tit', 'owner');
    const contabile = await newMember(shop, 'rf-ut-con', 'accountant');
    await insertAudit(shop.id, { actorUserId: titolare.user.id, action: 'ops_t08_a', object: 'del-titolare' });
    await insertAudit(shop.id, { actorUserId: contabile.user.id, action: 'ops_t08_b', object: 'del-contabile' });
    await insertAudit(shop.id, { actorType: 'system', action: 'ops_t08_a', object: 'del-sistema' });
    await insertAudit(shop.id, {
      actorType: 'admin',
      actorUserId: `prova-admin-${RUN}`,
      action: 'ops_t08_b',
      object: 'dell-admin',
    });

    expect(shownObjects(await htmlOf(shop, titolare, { utente: contabile.user.id }))).toEqual(['del-contabile']);
    expect(shownObjects(await htmlOf(shop, titolare, { utente: titolare.user.id }))).toEqual(['del-titolare']);
    expect(shownObjects(await htmlOf(shop, titolare, { utente: 'sistema' }))).toEqual(['del-sistema']);
    expect(shownObjects(await htmlOf(shop, titolare, { utente: 'amministratore' }))).toEqual(['dell-admin']);
    expect(shownObjects(await htmlOf(shop, titolare, { azione: 'ops_t08_a' })).sort()).toEqual([
      'del-sistema',
      'del-titolare',
    ]);
    expect(shownObjects(await htmlOf(shop, titolare, { azione: 'ops_t08_b', utente: 'amministratore' }))).toEqual([
      'dell-admin',
    ]);
  });

  it('OPS-022: da e a sono giorni di Roma compresi: una riga alle 23:30 di Roma del giorno «a» c’è, una alle 00:30 di Roma del giorno dopo no (in UTC sono lo stesso giorno)', async () => {
    const shop = await newShop('rf-date');
    const titolare = await newMember(shop, 'rf-da-tit', 'owner');
    const day = await romeDay(-10);
    const next = await romeDay(-9);
    await insertAudit(shop.id, { actorUserId: titolare.user.id, object: 'sera', romeAt: { day, time: '23:30:00' } });
    await insertAudit(shop.id, {
      actorUserId: titolare.user.id,
      object: 'notte',
      romeAt: { day: next, time: '00:30:00' },
    });
    await insertAudit(shop.id, { actorUserId: titolare.user.id, object: 'oggi', secondsAgo: 30 });

    expect(shownObjects(await htmlOf(shop, titolare, { a: day }))).toEqual(['sera']);
    expect(shownObjects(await htmlOf(shop, titolare, { da: next }))).toEqual(['oggi', 'notte']);
    expect(shownObjects(await htmlOf(shop, titolare, { da: day, a: day }))).toEqual(['sera']);
    expect(shownObjects(await htmlOf(shop, titolare, { da: next, a: next }))).toEqual(['notte']);
    expect(shownObjects(await htmlOf(shop, titolare, { da: day, a: next }))).toEqual(['notte', 'sera']);
  });

  it('OPS-022: un valore non valido si ignora: una data malformata vale nessun filtro, una pagina non numerica vale la prima', async () => {
    const shop = await newShop('rf-invalid');
    const titolare = await newMember(shop, 'rf-in-tit', 'owner');
    const day = await romeDay(-10);
    await insertAudit(shop.id, { actorUserId: titolare.user.id, object: 'vecchia', romeAt: { day, time: '12:00:00' } });
    await insertAudit(shop.id, { actorUserId: titolare.user.id, object: 'recente', secondsAgo: 30 });
    const all = ['recente', 'vecchia'];

    expect(shownObjects(await htmlOf(shop, titolare, { da: 'ieri' }))).toEqual(all);
    expect(shownObjects(await htmlOf(shop, titolare, { a: '2026-13-01' }))).toEqual(all);
    expect(shownObjects(await htmlOf(shop, titolare, { da: '01/12/2026', a: day }))).toEqual(['vecchia']);
    expect(shownObjects(await htmlOf(shop, titolare, { pagina: 'abc' }))).toEqual(all);
  });
});

describe('pagina /n/<slug>/registro: accesso (OPS-022, ACC-010)', () => {
  it.each(['manager', 'accountant'] as const)(
    'OPS-022 ACC-010: %s riceve 403 (forbidden) con la riga access_denied su audit.view',
    async (role) => {
      const shop = await newShop(`rx-${role.slice(0, 5)}`);
      await acceptingOwner(shop);
      const member = await newMember(shop, `rx-${role.slice(0, 4)}`, role);
      expect(await openPage(shop, member.cookie)).toEqual({ kind: 'http', status: 403 });
      expect(await shopAudit(owner(), shop.id, ['access_denied'])).toEqual([
        expect.objectContaining({
          actor_user_id: member.user.id,
          object_type: 'permission',
          object_id: 'audit.view',
        }),
      ]);
    },
  );

  it('OPS-022 BIL-013: su un negozio closed il titolare è rimandato alla pagina di chiusura', async () => {
    const shop = await newShop('rx-chiuso', 'closed');
    const titolare = await newMember(shop, 'rx-ch-tit', 'owner');
    expect(await openPage(shop, titolare.cookie)).toMatchObject({
      kind: 'redirect',
      url: `/n/${shop.subdomain}/chiuso`,
    });
  });

  it('OPS-022 03§requireShopAccess: senza sessione la pagina rimanda al login con next=/n/<slug>/registro (loginNext)', async () => {
    const shop = await newShop('rx-anon');
    expect(await openPage(shop, null)).toMatchObject({
      kind: 'redirect',
      url: `/accedi?next=${encodeURIComponent(`/n/${shop.subdomain}/registro`)}`,
    });
  });

  it('OPS-022: in cima alla pagina c’è il banner di fatturazione, come in ogni pagina del gestionale (03)', async () => {
    const shop = await newShop('rx-banner');
    const titolare = await newMember(shop, 'rx-ba-tit', 'owner');
    await owner().query(
      `UPDATE public.shops SET status = 'payment_failed', grace_started_at = now(), status_changed_at = now()
        WHERE id = $1::uuid`,
      [shop.id],
    );
    const html = await htmlOf(shop, titolare);
    const banner = html.indexOf('aria-label="Avviso sul pagamento"');
    expect(banner).toBeGreaterThanOrEqual(0);
    expect(banner).toBeLessThan(html.indexOf('<h1>Registro</h1>'));
  });
});

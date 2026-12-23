import { getRedirectStatusCodeFromError, getURLFromRedirectError } from 'next/dist/client/components/redirect';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import {
  getAccessFallbackHTTPStatus,
  isHTTPAccessFallbackError,
} from 'next/dist/client/components/http-access-fallback/http-access-fallback';
import type { PoolClient } from 'pg';
import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET as downloadGET } from '@/app/x-gestione/[slug]/api/exports/[id]/download/route';
import { POST as exportsPOST } from '@/app/x-gestione/[slug]/api/exports/route';
import ClosedShopPage from '@/app/x-gestione/[slug]/chiuso/page';
import ExportsPage from '@/app/x-gestione/[slug]/esporta/page';
import ShopHomePage from '@/app/x-gestione/[slug]/page';
import { platform } from '@/config/platform';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { PURGE_NOTICE_DAYS } from '@/server/jobs/shops-purge';
import { rolledBack, sqlStateOf } from '../../fixtures/admin-panel';
import { APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { changeSession, deleteQueuedEmails, signIn } from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import {
  deleteExportsBuildJobs,
  exportKey,
  exportsBuildJobs,
  exportsOf,
  type ExportStatus,
  insertExport,
  newExportId,
} from '../../fixtures/exports';
import { backendPid, settle, waitUntilBlockedBy } from '../../fixtures/pg-locks';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  shopAudit,
  type TestMembershipRole,
  type TestShop,
} from '../../fixtures/shops';

// L'esportazione dei dati del negozio dal lato dell'app (08 OPS-020, OPS-030, OPS-031, §Esportazione; 02 NEG-002,
// NEG-008, NEG-012; 05 BIL-013; 03 ACC-010; note del piano di OPS-T08, decisioni 1, 4, 5 e 10, e contratto della
// fase test, tests/ops-t08-contratto.md). Sul database vero, con i ruoli veri (00 §6), si provano:
// - la tabella exports: RLS abilitata e forzata con la policy standard; app_user legge e inserisce con le sole colonne
//   shop_id e requested_by (SQL esplicito), la riga nasce queued; non scrive le altre colonne, non aggiorna e non
//   cancella (42501); app_worker legge e aggiorna solo status, object_key, size_bytes ed expires_at, non inserisce e
//   non cancella; la RLS mostra solo le righe del negozio del contesto; object_key è NULL oppure esattamente
//   shops/<shop_id>/exports/<id>.zip (23514); l'indice unico parziale exports_one_active ammette una sola riga queued o
//   running per negozio (23505); requested_by non ha chiave esterna, shop_id la ha verso shops con ON DELETE CASCADE;
// - la route POST /n/<slug>/api/exports (src/app/x-gestione/[slug]/api/exports/route.ts), chiamata come la chiama Next
//   dopo la riscrittura del proxy con la richiesta di un modulo HTML (Host, Origin, cookie della sessione forte del
//   membro, x-forwarded-for, user-agent): requireShopAccess con { action: 'data.export', allowClosed: true }; titolare
//   e contabile → 303 verso /n/<slug>/esporta?esito=richiesta, una riga queued con requested_by = l'utente, la riga di
//   registro export_requested (attore l'utente, oggetto export e l'id, IP e user-agent della richiesta) nella stessa
//   transazione della riga (stesso now()), e dopo il commit il lavoro exports.build con { exportId, shopId }, retryLimit
//   2 ed expireInSeconds 7200; con un'esportazione queued o running → 303 verso ?esito=in-corso, senza riga, registro
//   né lavoro; il responsabile → 403 ACCESS_DENIED con la riga access_denied su data.export; un negozio closed è
//   ammesso; un negozio di cui non si è membri e una richiesta senza sessione → 404 NOT_FOUND. Il contratto della fase
//   test diceva 401 senza sessione: le route del gestionale rispondono 404 NOT_FOUND (03 §requireShopAccess, tabella
//   DENIALS di src/server/auth/access.ts, provata in shop-access.test.ts), e la route di esportazione fa come le altre;
// - la route GET /n/<slug>/api/exports/<id>/download: stesso accesso; per una riga ready del negozio con expires_at
//   futuro la riga di registro export_downloaded e 303 verso il link firmato (inizia con S3_ENDPOINT, chiave
//   shops/<shopId>/exports/<id>.zip, X-Amz-Expires=900, response-content-disposition attachment con il nome
//   esportazione-<slug>-<giorno di Roma di created_at>.zip) con Cache-Control no-store; ogni altro id (non uuid,
//   inesistente, di un altro negozio, queued, failed, expired, ready scaduta) → 404 EXPORT_NOT_FOUND senza registro.
//   Il link si firma senza chiamare l'archivio: nessun oggetto viene scritto;
// - la pagina /n/<slug>/esporta (esporta/page.tsx, chiamata come funzione e disegnata con renderToStaticMarkup, con
//   next/headers sostituito come in invoices-page.test.ts): titolare e contabile, anche su un negozio closed; banner di
//   fatturazione in cima; <h1>Esportazione dei dati</h1>; il modulo method="post" verso /n/<slug>/api/exports se
//   nessuna esportazione è in corso, altrimenti la frase dell'esportazione in preparazione; le esportazioni del solo
//   negozio, con «Scarica» per le ready non scadute; l'esito della richiesta (?esito=richiesta, ?esito=in-corso) in un
//   elemento role="status"; il responsabile → forbidden() con la riga access_denied; senza sessione il rimando a
//   /accedi?next=%2Fn%2F<slug>%2Fesporta (loginNext);
// - la pagina di chiusura /n/<slug>/chiuso (collegamento «Esporta i dati» per titolare e contabile, il mailto
//   dell'assistenza per tutti) e la pagina iniziale /n/<slug> (collegamenti «Registro» con audit.view ed «Esporta i
//   dati» con data.export).
// Le righe di exports confermate hanno sempre created_at di meno di un giorno (exports.cleanup, provato in parallelo da
// un altro file, tratta quelle più vecchie); le altre prove stanno in transazioni annullate. I lavori exports.build
// accodati dalle route si cancellano dopo ogni prova, prima che un worker li prenda. Le pagine e le route nascono in
// fase codice: finché mancano, il file fallisce al caricamento.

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
const app = () => rolePool('app');
const worker = () => rolePool('worker');
const jobs = () => rolePool('jobs');
const APP = `http://${APP_HOST}`;
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const IP = '198.51.100.81';
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const createdUsers: TestUser[] = [];
const createdShopIds: string[] = [];

beforeAll(() => {
  vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
});

afterEach(async () => {
  // I lavori accodati dalle route: un worker che gira altrove non deve prenderli.
  await deleteExportsBuildJobs(jobs(), createdShopIds);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await deleteExportsBuildJobs(jobs(), createdShopIds);
  // Le righe di exports e di audit_log seguono il negozio (ON DELETE CASCADE).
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

/**
 * Il giorno di Roma del prossimo giro di shops.purge (le 3:00): oggi prima delle 3:00, domani dopo (seconda revisione
 * di OPS-T08, punto 1). Un'espressione SQL da mettere nel GREATEST del giorno atteso della cancellazione.
 */
const NEXT_PURGE_RUN_DAY = `CASE WHEN now() < (((now() AT TIME ZONE 'Europe/Rome')::date::timestamp + interval '3 hours')
                                               AT TIME ZONE 'Europe/Rome')
                               THEN (now() AT TIME ZONE 'Europe/Rome')::date
                               ELSE (now() AT TIME ZONE 'Europe/Rome')::date + 1 END`;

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

/** Un membro con una sessione forte e recente su app (password_totp, accesso adesso); i titolari con addShopOwner. */
async function newMember(shop: TestShop, label: string, role: TestMembershipRole): Promise<Member> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  if (role === 'owner') await addShopOwner(owner(), shop.id, user.id);
  else await addShopMember(owner(), shop.id, user.id, role);
  const { cookie } = await signIn(user);
  await changeSession(owner(), cookie, { kind: 'password_totp', authenticatedSecondsAgo: 0 });
  return { user, cookie };
}

/** Gli header del browser su app; senza cookie, una richiesta senza sessione. */
function requestHeaders(cookie: string | null, mode: 'navigate' | 'cors'): Headers {
  const headers = new Headers({
    host: APP_HOST,
    'user-agent': USER_AGENT,
    'x-forwarded-for': IP,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': mode,
  });
  if (cookie !== null) headers.set('cookie', cookie);
  return headers;
}

/** POST /n/<slug>/api/exports come lo manda il modulo HTML della pagina (nessun campo). */
async function requestExport(shop: TestShop, cookie: string | null): Promise<Response> {
  const headers = requestHeaders(cookie, 'navigate');
  headers.set('origin', APP);
  headers.set('content-type', 'application/x-www-form-urlencoded');
  const request = new Request(`${APP}/n/${shop.subdomain}/api/exports`, { method: 'POST', headers, body: '' });
  return exportsPOST(request, { params: Promise.resolve({ slug: shop.subdomain }) });
}

/** GET /n/<slug>/api/exports/<id>/download, come lo apre il collegamento «Scarica». */
async function download(shop: TestShop, cookie: string | null, id: string): Promise<Response> {
  const request = new Request(`${APP}/n/${shop.subdomain}/api/exports/${id}/download`, {
    method: 'GET',
    headers: requestHeaders(cookie, 'navigate'),
  });
  return downloadGET(request, { params: Promise.resolve({ slug: shop.subdomain, id }) });
}

/** La destinazione di un 303 della route, sull'host di app: percorso e query (Location relativa o assoluta). */
function redirectTarget(response: Response): string {
  const location = response.headers.get('location');
  expect(location, 'header Location').not.toBeNull();
  const url = new URL(location!, APP);
  expect(url.origin, 'Location sull’host di app').toBe(APP);
  return `${url.pathname}${url.search}`;
}

type PageComponent = (props: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) => Promise<ReactNode>;

const exportsPage = ExportsPage as unknown as PageComponent;
const closedPage = ClosedShopPage as unknown as PageComponent;
const homePage = ShopHomePage as unknown as PageComponent;

type PageOutcome =
  { kind: 'html'; html: string } | { kind: 'redirect'; url: string; status: number } | { kind: 'http'; status: number };

/** La pagina disegnata nella richiesta (con o senza sessione): l'HTML, oppure il rimando o lo stato HTTP. */
async function openPage(
  page: PageComponent,
  shop: TestShop,
  cookie: string | null,
  searchParams: Record<string, string> = {},
): Promise<PageOutcome> {
  try {
    const html = await requestStore.run(requestHeaders(cookie, 'navigate'), async () => {
      const node = await page({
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

async function htmlOf(
  page: PageComponent,
  shop: TestShop,
  member: Member,
  searchParams: Record<string, string> = {},
): Promise<string> {
  const result = await openPage(page, shop, member.cookie, searchParams);
  if (result.kind !== 'html') throw new Error(`Pagina non disegnata: ${JSON.stringify(result)}`);
  return result.html;
}

/** Il testo dell'HTML con gli apostrofi scritti come React li scrive (&#x27;) o tipografici riportati a «'». */
const plain = (html: string) => html.replaceAll('&#x27;', "'").replaceAll('’', "'");

/** Vero se l'HTML ha un collegamento <a> con quell'href e quel testo. */
function hasLink(html: string, href: string, text: string): boolean {
  return [...html.matchAll(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].some(
    ([, linkHref, linkText]) => linkHref === href && linkText?.trim() === text,
  );
}

/** Il tag di apertura del primo <form> dell'HTML, o null. */
const formTag = (html: string) => /<form\b[^>]*>/.exec(html)?.[0] ?? null;

/** Le righe di audit_log del negozio per le azioni dell'esportazione. */
const exportAudit = (shopId: string) => shopAudit(owner(), shopId, ['export_requested', 'export_downloaded']);

/** Il codice SQLSTATE di run eseguita in un savepoint (annullato se fallisce, confermato nella transazione se riesce). */
async function inSavepoint(client: PoolClient, run: () => Promise<unknown>): Promise<string | null> {
  await client.query('SAVEPOINT prova');
  try {
    await run();
    await client.query('RELEASE SAVEPOINT prova');
    return null;
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT prova');
    return (error as { code?: string }).code ?? 'senza-codice';
  }
}

describe('tabella exports: RLS, permessi e vincoli (NEG-002, NEG-012, 00 §6, 08 §Esportazione)', () => {
  it('NEG-002 OPS-030: exports ha RLS abilitata e forzata, con la sola policy shop_isolation su app_shop_id()', async () => {
    const table = await owner().query<{ enabled: boolean; forced: boolean }>(
      `SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
         FROM pg_class c WHERE c.oid = to_regclass('public.exports')`,
    );
    expect(table.rows).toEqual([{ enabled: true, forced: true }]);
    const policies = await owner().query<{ name: string; qual: string | null; check: string | null }>(
      `SELECT policyname::text AS name, qual, with_check AS check FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'exports'`,
    );
    expect(policies.rows.map((row) => row.name)).toEqual(['shop_isolation']);
    expect(policies.rows[0]?.qual).toContain('app_shop_id()');
    expect(policies.rows[0]?.check).toContain('app_shop_id()');
  });

  it('OPS-030: shop_id ha la sola chiave esterna, verso shops con ON DELETE CASCADE; requested_by non ne ha (conserva l’id storico): la cancellazione del negozio porta via le sue righe', async () => {
    const keys = await owner().query<{ target: string; on_delete: string; columns: string[] }>(
      `SELECT k.confrelid::regclass::text AS target, k.confdeltype::text AS on_delete,
              array(SELECT a.attname::text FROM pg_attribute a
                     WHERE a.attrelid = k.conrelid AND a.attnum = ANY(k.conkey) ORDER BY a.attname) AS columns
         FROM pg_constraint k WHERE k.conrelid = to_regclass('public.exports') AND k.contype = 'f'`,
    );
    expect(keys.rows).toEqual([{ target: 'shops', on_delete: 'c', columns: ['shop_id'] }]);

    const shop = await newShop('ex-casc');
    const remaining = await rolledBack(owner(), {}, async (client) => {
      await insertExport(client, { shopId: shop.id, requestedBy: 'prova-utente-che-non-esiste', status: 'ready' });
      await client.query('DELETE FROM public.shops WHERE id = $1::uuid', [shop.id]);
      const left = await client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.exports WHERE shop_id = $1::uuid',
        [shop.id],
      );
      return left.rows[0]?.count;
    });
    expect(remaining).toBe('0');
  });

  it('OPS-030: app_user nel contesto del negozio inserisce con le sole colonne shop_id e requested_by (SQL esplicito, 00 §6): la riga nasce queued, con id uuidv7 e created_at = now(), senza chiave, dimensione né scadenza', async () => {
    const shop = await newShop('ex-ins');
    const rows = await rolledBack(app(), { shopId: shop.id, userId: 'prova-richiedente' }, async (client) => {
      const result = await client.query(
        `INSERT INTO public.exports (shop_id, requested_by) VALUES ($1::uuid, $2)
         RETURNING id::text AS id, shop_id::text AS shop_id, requested_by, status, object_key, size_bytes, expires_at,
                   created_at = now() AS created_now`,
        [shop.id, 'prova-richiedente'],
      );
      return result.rows;
    });
    expect(rows).toEqual([
      {
        id: expect.stringMatching(UUID_V7),
        shop_id: shop.id,
        requested_by: 'prova-richiedente',
        status: 'queued',
        object_key: null,
        size_bytes: null,
        expires_at: null,
        created_now: true,
      },
    ]);
  });

  it.each([
    ['id', 'gen_random_uuid()'],
    ['status', "'queued'"],
    ['object_key', 'NULL'],
    ['size_bytes', '1'],
    ['expires_at', "now() + interval '7 days'"],
    ['created_at', 'now()'],
  ] as const)(
    'OPS-030 NEG-012: app_user non può scrivere %s nell’inserimento, nemmeno con un valore valido (42501)',
    async (column, value) => {
      const shop = await newShop('ex-col');
      expect(
        await sqlStateOf(
          app(),
          { shopId: shop.id, userId: 'prova-richiedente' },
          `INSERT INTO public.exports (shop_id, requested_by, ${column}) VALUES ($1::uuid, $2, ${value})`,
          [shop.id, 'prova-richiedente'],
        ),
      ).toBe('42501');
    },
  );

  it('OPS-030 NEG-012: app_user non aggiorna (nessuna colonna) e non cancella le righe del suo negozio (42501)', async () => {
    const shop = await newShop('ex-upd');
    const row = await insertExport(owner(), { shopId: shop.id, requestedBy: 'prova-richiedente', status: 'failed' });
    const ctx = { shopId: shop.id, userId: 'prova-richiedente' };
    for (const [column, value] of [
      ['status', "'ready'"],
      ['object_key', 'NULL'],
      ['size_bytes', '1'],
      ['expires_at', 'now()'],
      ['requested_by', "'altro'"],
      ['shop_id', 'shop_id'],
    ] as const) {
      expect(
        await sqlStateOf(app(), ctx, `UPDATE public.exports SET ${column} = ${value} WHERE id = $1::uuid`, [row.id]),
        `UPDATE ${column}`,
      ).toBe('42501');
    }
    expect(await sqlStateOf(app(), ctx, 'DELETE FROM public.exports WHERE id = $1::uuid', [row.id])).toBe('42501');
  });

  it('NEG-002 OPS-030: app_user nel contesto di un negozio non inserisce righe di un altro negozio (42501, policy), e senza contesto non inserisce', async () => {
    const shop = await newShop('ex-rls-a');
    const other = await newShop('ex-rls-b');
    const insert = 'INSERT INTO public.exports (shop_id, requested_by) VALUES ($1::uuid, $2)';
    expect(await sqlStateOf(app(), { shopId: shop.id, userId: 'x' }, insert, [other.id, 'x'])).toBe('42501');
    expect(await sqlStateOf(app(), {}, insert, [shop.id, 'x'])).toBe('42501');
  });

  it('OPS-030 OPS-031 NEG-012: app_worker nel contesto del negozio aggiorna status, object_key, size_bytes ed expires_at; non aggiorna id, shop_id, requested_by e created_at, non inserisce e non cancella (42501)', async () => {
    const shop = await newShop('ex-wrk');
    const row = await insertExport(owner(), { shopId: shop.id, requestedBy: 'prova-richiedente', status: 'failed' });
    const ctx = { shopId: shop.id };
    const updated = await rolledBack(worker(), ctx, async (client) => {
      const result = await client.query(
        `UPDATE public.exports
            SET status = 'ready', object_key = $2, size_bytes = 4321, expires_at = created_at + interval '7 days'
          WHERE id = $1::uuid
          RETURNING status, object_key, size_bytes::text AS size_bytes`,
        [row.id, exportKey(shop.id, row.id)],
      );
      return result.rows;
    });
    expect(updated).toEqual([{ status: 'ready', object_key: exportKey(shop.id, row.id), size_bytes: '4321' }]);

    for (const [column, value] of [
      ['id', 'gen_random_uuid()'],
      ['shop_id', 'shop_id'],
      ['requested_by', "'altro'"],
      ['created_at', 'now()'],
    ] as const) {
      expect(
        await sqlStateOf(worker(), ctx, `UPDATE public.exports SET ${column} = ${value} WHERE id = $1::uuid`, [row.id]),
        `UPDATE ${column}`,
      ).toBe('42501');
    }
    expect(
      await sqlStateOf(worker(), ctx, 'INSERT INTO public.exports (shop_id, requested_by) VALUES ($1::uuid, $2)', [
        shop.id,
        'prova-richiedente',
      ]),
      'INSERT',
    ).toBe('42501');
    expect(await sqlStateOf(worker(), ctx, 'DELETE FROM public.exports WHERE id = $1::uuid', [row.id]), 'DELETE').toBe(
      '42501',
    );
  });

  it('NEG-002 OPS-031: la RLS fa vedere ad app_user e ad app_worker le sole righe del negozio del contesto, e nessuna riga senza contesto', async () => {
    const shop = await newShop('ex-vis-a');
    const other = await newShop('ex-vis-b');
    const mine = [
      await insertExport(owner(), { shopId: shop.id, requestedBy: 'prova-a', status: 'ready' }),
      await insertExport(owner(), { shopId: shop.id, requestedBy: 'prova-a', status: 'failed' }),
    ];
    await insertExport(owner(), { shopId: other.id, requestedBy: 'prova-b', status: 'ready' });
    const expected = mine.map((row) => row.id).sort();
    const visible = async (pool: typeof app, shopId?: string) =>
      rolledBack(pool(), shopId === undefined ? {} : { shopId }, async (client) => {
        const result = await client.query<{ id: string }>('SELECT id::text AS id FROM public.exports ORDER BY id');
        return result.rows.map((r) => r.id);
      });
    expect(await visible(app, shop.id), 'app_user nel negozio').toEqual(expected);
    expect(await visible(worker, shop.id), 'app_worker nel negozio').toEqual(expected);
    expect(await visible(app), 'app_user senza contesto').toEqual([]);
    expect(await visible(worker), 'app_worker senza contesto').toEqual([]);
  });

  it('NEG-008 OPS-031: object_key ammette NULL ed esattamente shops/<shop_id>/exports/<id>.zip; ogni altra chiave è rifiutata dal vincolo (23514)', async () => {
    const shop = await newShop('ex-key');
    const other = await newShop('ex-key-b');
    const row = await insertExport(owner(), { shopId: shop.id, requestedBy: 'prova', status: 'failed' });
    const ctx = { shopId: shop.id };
    const setKey = (key: string | null) =>
      sqlStateOf(worker(), ctx, 'UPDATE public.exports SET object_key = $2 WHERE id = $1::uuid', [row.id, key]);
    expect(await setKey(exportKey(shop.id, row.id)), 'chiave giusta').toBeNull();
    expect(await setKey(null), 'NULL').toBeNull();
    for (const key of [
      exportKey(shop.id, newExportId()),
      exportKey(other.id, row.id),
      `${exportKey(shop.id, row.id)}.bak`,
      `shops/${shop.id}/${row.id}.zip`,
      `shops/${shop.id}/exports/${row.id}.ZIP`,
      `platform/exports/${row.id}.zip`,
    ]) {
      expect(await setKey(key), key).toBe('23514');
    }
  });

  it('OPS-030: lo stato è uno fra queued, running, ready, failed ed expired: un altro valore è rifiutato (23514)', async () => {
    const shop = await newShop('ex-stato');
    const row = await insertExport(owner(), { shopId: shop.id, requestedBy: 'prova', status: 'failed' });
    expect(
      await sqlStateOf(
        worker(),
        { shopId: shop.id },
        "UPDATE public.exports SET status = 'archived' WHERE id = $1::uuid",
        [row.id],
      ),
    ).toBe('23514');
  });

  it('OPS-030: exports_one_active ammette una sola esportazione queued o running per negozio (23505, anche per app_user); dopo che la prima è ready (o failed, expired) una nuova va bene, e un altro negozio non è toccato', async () => {
    const shop = await newShop('ex-one');
    const other = await newShop('ex-one-b');
    await rolledBack(owner(), {}, async (client) => {
      const insert = (shopId: string, status: ExportStatus) =>
        inSavepoint(client, () => insertExport(client, { shopId, requestedBy: 'prova', status }));
      expect(await insert(shop.id, 'queued'), 'prima queued').toBeNull();
      expect(await insert(shop.id, 'queued'), 'seconda queued').toBe('23505');
      expect(await insert(shop.id, 'running'), 'running con una queued').toBe('23505');
      expect(await insert(other.id, 'running'), 'running di un altro negozio').toBeNull();
      expect(await insert(shop.id, 'ready'), 'ready con una queued').toBeNull();
      expect(await insert(shop.id, 'failed'), 'failed con una queued').toBeNull();
      expect(await insert(shop.id, 'expired'), 'expired con una queued').toBeNull();
      await client.query(
        `UPDATE public.exports SET status = 'ready', object_key = 'shops/' || shop_id || '/exports/' || id || '.zip'
          WHERE shop_id = $1::uuid AND status = 'queued'`,
        [shop.id],
      );
      expect(await insert(shop.id, 'queued'), 'queued dopo che la prima è ready').toBeNull();
      expect(await insert(other.id, 'queued'), 'queued con una running nello stesso negozio').toBe('23505');
    });

    await rolledBack(app(), { shopId: shop.id, userId: 'prova' }, async (client) => {
      const insert = () =>
        inSavepoint(client, () =>
          client.query('INSERT INTO public.exports (shop_id, requested_by) VALUES ($1::uuid, $2)', [shop.id, 'prova']),
        );
      expect(await insert(), 'prima richiesta di app_user').toBeNull();
      expect(await insert(), 'seconda richiesta di app_user').toBe('23505');
    });
  });
});

describe('POST /n/<slug>/api/exports (OPS-030, OPS-020, BIL-013)', () => {
  it.each(['owner', 'accountant'] as const)(
    'OPS-030 OPS-020: per %s la richiesta risponde 303 verso /n/<slug>/esporta?esito=richiesta, scrive la riga queued con requested_by e, nella stessa transazione, la riga export_requested; dopo il commit accoda exports.build con { exportId, shopId }, retryLimit 2 ed expireInSeconds 7200',
    async (role) => {
      const shop = await newShop(`er-${role.slice(0, 5)}`);
      await acceptingOwner(shop);
      const member = await newMember(shop, `er-${role.slice(0, 4)}`, role);

      const response = await requestExport(shop, member.cookie);
      expect(response.status).toBe(303);
      expect(redirectTarget(response)).toBe(`/n/${shop.subdomain}/esporta?esito=richiesta`);

      const rows = await exportsOf(owner(), shop.id);
      expect(rows).toEqual([
        expect.objectContaining({
          shopId: shop.id,
          requestedBy: member.user.id,
          status: 'queued',
          objectKey: null,
          sizeBytes: null,
          expiresAt: null,
        }),
      ]);
      const exportId = rows[0]!.id;
      expect(await exportAudit(shop.id)).toEqual([
        expect.objectContaining({
          action: 'export_requested',
          actor_type: 'user',
          actor_user_id: member.user.id,
          object_type: 'export',
          object_id: exportId,
          ip: IP,
          user_agent: USER_AGENT,
        }),
      ]);
      // Stessa transazione: la riga di registro e la riga di exports hanno lo stesso now().
      const same = await owner().query<{ same: boolean }>(
        `SELECT a.created_at = e.created_at AS same
           FROM public.audit_log a JOIN public.exports e ON e.id::text = a.object_id
          WHERE a.shop_id = $1::uuid AND a.action = 'export_requested'`,
        [shop.id],
      );
      expect(same.rows).toEqual([{ same: true }]);
      expect(await exportsBuildJobs(jobs(), [shop.id])).toEqual([
        expect.objectContaining({ data: { exportId, shopId: shop.id }, retryLimit: 2, expireInSeconds: 7200 }),
      ]);
    },
  );

  it('OPS-030: una seconda richiesta mentre la prima è queued risponde 303 verso ?esito=in-corso, senza riga nuova, senza riga di registro e senza lavoro', async () => {
    const shop = await newShop('er-doppia');
    const titolare = await newMember(shop, 'er-dop-tit', 'owner');
    expect(redirectTarget(await requestExport(shop, titolare.cookie))).toBe(
      `/n/${shop.subdomain}/esporta?esito=richiesta`,
    );

    const second = await requestExport(shop, titolare.cookie);
    expect(second.status).toBe(303);
    expect(redirectTarget(second)).toBe(`/n/${shop.subdomain}/esporta?esito=in-corso`);
    expect((await exportsOf(owner(), shop.id)).map((row) => row.status)).toEqual(['queued']);
    expect((await exportAudit(shop.id)).map((row) => row.action)).toEqual(['export_requested']);
    expect(await exportsBuildJobs(jobs(), [shop.id])).toHaveLength(1);
  });

  it('OPS-030: con un’esportazione running del negozio la richiesta risponde 303 verso ?esito=in-corso, senza riga, registro né lavoro', async () => {
    const shop = await newShop('er-running');
    await acceptingOwner(shop);
    const contabile = await newMember(shop, 'er-run-con', 'accountant');
    const running = await insertExport(owner(), { shopId: shop.id, requestedBy: 'prova-altro', status: 'running' });

    const response = await requestExport(shop, contabile.cookie);
    expect(response.status).toBe(303);
    expect(redirectTarget(response)).toBe(`/n/${shop.subdomain}/esporta?esito=in-corso`);
    expect((await exportsOf(owner(), shop.id)).map((row) => row.id)).toEqual([running.id]);
    expect(await exportAudit(shop.id)).toEqual([]);
    expect(await exportsBuildJobs(jobs(), [shop.id])).toEqual([]);
  });

  // Piano rivisto di OPS-T08 dopo la prima revisione (08, 22/12/2026, R4): due richieste nello stesso momento. Il
  // rivale (il proprietario) inserisce una riga queued del negozio senza confermarla: la richiesta non la vede nel
  // controllo preliminare, si ferma sull'indice unico exports_one_active aspettando il rivale e, quando il rivale
  // conferma, riceve 23505: la route risponde come per un'esportazione già in corso, e la sua transazione (con la riga
  // di registro) si annulla. Schema di tests/fixtures/pg-locks.ts: il rivale si chiude sempre prima di aspettare la
  // richiesta ferma.
  it('OPS-030: con una riga queued di un’altra transazione non ancora confermata la richiesta si ferma sull’indice exports_one_active e, alla conferma, risponde 303 verso ?esito=in-corso (23505), senza seconda riga, registro né lavoro', async () => {
    const shop = await newShop('er-gara');
    const titolare = await newMember(shop, 'er-gara-tit', 'owner');
    const rival = await owner().connect();
    let rivalOpen = false;
    let rivalId = '';
    let outcome: Awaited<ReturnType<typeof settle<Response>>>;
    try {
      const pid = await backendPid(rival);
      await rival.query('BEGIN');
      rivalOpen = true;
      const inserted = await rival.query<{ id: string }>(
        `INSERT INTO public.exports (shop_id, requested_by) VALUES ($1::uuid, 'prova-rivale') RETURNING id::text AS id`,
        [shop.id],
      );
      rivalId = inserted.rows[0]!.id;
      const pending = settle(requestExport(shop, titolare.cookie));
      try {
        await waitUntilBlockedBy(owner(), pid);
      } finally {
        await rival.query('COMMIT');
        rivalOpen = false;
      }
      outcome = await pending;
    } finally {
      if (rivalOpen) await rival.query('ROLLBACK').catch(() => undefined);
      rival.release();
    }

    if (!('value' in outcome)) throw outcome.error;
    expect(outcome.value.status).toBe(303);
    expect(redirectTarget(outcome.value)).toBe(`/n/${shop.subdomain}/esporta?esito=in-corso`);
    expect((await exportsOf(owner(), shop.id)).map((row) => row.id)).toEqual([rivalId]);
    expect(await exportAudit(shop.id)).toEqual([]);
    expect(await exportsBuildJobs(jobs(), [shop.id])).toEqual([]);
  });

  it('OPS-030: con le sole esportazioni ready, failed ed expired del negozio la richiesta ne crea una nuova', async () => {
    const shop = await newShop('er-nuova');
    const titolare = await newMember(shop, 'er-nuo-tit', 'owner');
    for (const status of ['ready', 'failed', 'expired'] as const) {
      await insertExport(owner(), { shopId: shop.id, requestedBy: titolare.user.id, status });
    }
    const response = await requestExport(shop, titolare.cookie);
    expect(redirectTarget(response)).toBe(`/n/${shop.subdomain}/esporta?esito=richiesta`);
    expect((await exportsOf(owner(), shop.id)).map((row) => row.status).sort()).toEqual([
      'expired',
      'failed',
      'queued',
      'ready',
    ]);
    expect(await exportsBuildJobs(jobs(), [shop.id])).toHaveLength(1);
  });

  it('OPS-030 ACC-010: il responsabile riceve 403 ACCESS_DENIED con la riga access_denied su data.export; nessuna riga, nessun registro dell’esportazione, nessun lavoro', async () => {
    const shop = await newShop('er-resp');
    await acceptingOwner(shop);
    const responsabile = await newMember(shop, 'er-res-m', 'manager');
    const response = await requestExport(shop, responsabile.cookie);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: 'ACCESS_DENIED', message: expect.any(String) });
    expect(await shopAudit(owner(), shop.id, ['access_denied'])).toEqual([
      expect.objectContaining({
        actor_user_id: responsabile.user.id,
        object_type: 'permission',
        object_id: 'data.export',
      }),
    ]);
    expect(await exportsOf(owner(), shop.id)).toEqual([]);
    expect(await exportAudit(shop.id)).toEqual([]);
    expect(await exportsBuildJobs(jobs(), [shop.id])).toEqual([]);
  });

  it.each(['owner', 'accountant'] as const)(
    'BIL-013 OPS-030: su un negozio closed la richiesta di %s è ammessa: 303 verso ?esito=richiesta, riga queued e lavoro',
    async (role) => {
      const shop = await newShop(`er-ch-${role.slice(0, 3)}`, 'closed');
      const member = await newMember(shop, `er-ch-${role.slice(0, 3)}`, role);
      const response = await requestExport(shop, member.cookie);
      expect(response.status).toBe(303);
      expect(redirectTarget(response)).toBe(`/n/${shop.subdomain}/esporta?esito=richiesta`);
      expect((await exportsOf(owner(), shop.id)).map((row) => row.status)).toEqual(['queued']);
      expect(await exportsBuildJobs(jobs(), [shop.id])).toHaveLength(1);
    },
  );

  it('OPS-030 03§requireShopAccess: il negozio di cui non si è membri e una richiesta senza sessione → 404 NOT_FOUND, senza righe', async () => {
    const shop = await newShop('er-mio');
    const foreign = await newShop('er-altrui');
    const titolare = await newMember(shop, 'er-mio-tit', 'owner');
    await newMember(foreign, 'er-alt-tit', 'owner');

    const notMember = await requestExport(foreign, titolare.cookie);
    expect(notMember.status).toBe(404);
    expect(await notMember.json()).toEqual({ code: 'NOT_FOUND', message: expect.any(String) });
    const anonymous = await requestExport(shop, null);
    expect(anonymous.status).toBe(404);
    expect(await anonymous.json()).toEqual({ code: 'NOT_FOUND', message: expect.any(String) });
    expect(await exportsOf(owner(), foreign.id)).toEqual([]);
    expect(await exportsOf(owner(), shop.id)).toEqual([]);
    expect(await exportsBuildJobs(jobs(), [shop.id, foreign.id])).toEqual([]);
  });
});

/**
 * Porta created_at della riga all'ultimo 23:30 UTC già passato (meno di un giorno fa) ed expires_at a 7 giorni dopo:
 * a quell'ora il giorno di Roma è già il successivo di quello UTC. Restituisce i due giorni (AAAA-MM-GG).
 */
async function moveToLateUtcEvening(exportId: string): Promise<{ romeDay: string; utcDay: string }> {
  const result = await owner().query<{ romeDay: string; utcDay: string }>(
    `WITH target AS (
       SELECT CASE WHEN (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '23 hours 30 minutes')
                          AT TIME ZONE 'UTC' <= now()
                   THEN (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '23 hours 30 minutes') AT TIME ZONE 'UTC'
                   ELSE (date_trunc('day', now() AT TIME ZONE 'UTC') - interval '30 minutes') AT TIME ZONE 'UTC'
              END AS at)
     UPDATE public.exports SET created_at = target.at, expires_at = target.at + interval '7 days'
       FROM target WHERE id = $1::uuid
     RETURNING to_char(created_at AT TIME ZONE 'Europe/Rome', 'YYYY-MM-DD') AS "romeDay",
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "utcDay"`,
    [exportId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('Esportazione di prova non trovata: la data non è cambiata.');
  return row;
}

describe('GET /n/<slug>/api/exports/<id>/download (OPS-031, NEG-008, OPS-020, BIL-013)', () => {
  it.each(['owner', 'accountant'] as const)(
    'OPS-031 NEG-008 OPS-020: per %s una riga ready non scaduta → riga export_downloaded e 303 verso il link firmato di 15 minuti (S3_ENDPOINT, chiave shops/<shopId>/exports/<id>.zip, X-Amz-Expires=900, nome esportazione-<slug>-<giorno di Roma di created_at>.zip), con Cache-Control no-store',
    async (role) => {
      const shop = await newShop(`ed-${role.slice(0, 5)}`);
      await acceptingOwner(shop);
      const member = await newMember(shop, `ed-${role.slice(0, 4)}`, role);
      const row = await insertExport(owner(), { shopId: shop.id, requestedBy: member.user.id, status: 'ready' });
      const { romeDay, utcDay } = await moveToLateUtcEvening(row.id);
      expect(romeDay, 'il giorno di Roma è il successivo di quello UTC').not.toBe(utcDay);

      const response = await download(shop, member.cookie, row.id);
      expect(response.status).toBe(303);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const location = response.headers.get('location') ?? '';
      const endpoint = process.env.S3_ENDPOINT;
      expect(endpoint, 'S3_ENDPOINT di .env.test').toBeTruthy();
      expect(location.startsWith(endpoint!), 'il link porta all’archivio').toBe(true);
      const url = new URL(location);
      expect(decodeURIComponent(url.pathname)).toContain(exportKey(shop.id, row.id));
      expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
      expect(url.searchParams.get('response-content-disposition')).toBe(
        `attachment; filename="esportazione-${shop.subdomain}-${romeDay}.zip"`,
      );
      expect(await exportAudit(shop.id)).toEqual([
        expect.objectContaining({
          action: 'export_downloaded',
          actor_type: 'user',
          actor_user_id: member.user.id,
          object_type: 'export',
          object_id: row.id,
          ip: IP,
          user_agent: USER_AGENT,
        }),
      ]);
    },
  );

  it('OPS-031: un id che non è un uuid, che non esiste, di un altro negozio, o di una riga queued, failed, expired o ready scaduta → 404 EXPORT_NOT_FOUND, senza righe di registro', async () => {
    const shop = await newShop('ed-404');
    const other = await newShop('ed-404-b');
    const titolare = await newMember(shop, 'ed-404-tit', 'owner');
    const requestedBy = titolare.user.id;
    const cases: [label: string, id: string][] = [
      ['non uuid', 'non-un-uuid'],
      ['inesistente', newExportId()],
      ['di un altro negozio', (await insertExport(owner(), { shopId: other.id, requestedBy, status: 'ready' })).id],
      ['queued', (await insertExport(owner(), { shopId: shop.id, requestedBy, status: 'queued' })).id],
      ['failed', (await insertExport(owner(), { shopId: shop.id, requestedBy, status: 'failed' })).id],
      ['expired', (await insertExport(owner(), { shopId: shop.id, requestedBy, status: 'expired' })).id],
      [
        'ready scaduta',
        (
          await insertExport(owner(), {
            shopId: shop.id,
            requestedBy,
            status: 'ready',
            createdMinutesAgo: 60,
            expiresAt: new Date(Date.now() - 60_000),
          })
        ).id,
      ],
    ];
    for (const [label, id] of cases) {
      const response = await download(shop, titolare.cookie, id);
      expect(response.status, label).toBe(404);
      expect(await response.json(), label).toMatchObject({ code: 'EXPORT_NOT_FOUND' });
    }
    expect(await exportAudit(shop.id)).toEqual([]);
    expect(await exportAudit(other.id)).toEqual([]);
  });

  it('OPS-031 ACC-010: il responsabile riceve 403 ACCESS_DENIED con la riga access_denied su data.export, senza export_downloaded', async () => {
    const shop = await newShop('ed-resp');
    await acceptingOwner(shop);
    const responsabile = await newMember(shop, 'ed-res-m', 'manager');
    const row = await insertExport(owner(), { shopId: shop.id, requestedBy: 'prova-titolare', status: 'ready' });
    const response = await download(shop, responsabile.cookie, row.id);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: 'ACCESS_DENIED', message: expect.any(String) });
    expect(response.headers.get('location')).toBeNull();
    expect(await shopAudit(owner(), shop.id, ['access_denied'])).toEqual([
      expect.objectContaining({ object_type: 'permission', object_id: 'data.export' }),
    ]);
    expect(await exportAudit(shop.id)).toEqual([]);
  });

  it('BIL-013 OPS-031: su un negozio closed il titolare scarica l’esportazione pronta (303 verso il link firmato)', async () => {
    const shop = await newShop('ed-chiuso', 'closed');
    const titolare = await newMember(shop, 'ed-ch-tit', 'owner');
    const row = await insertExport(owner(), { shopId: shop.id, requestedBy: titolare.user.id, status: 'ready' });
    const response = await download(shop, titolare.cookie, row.id);
    expect(response.status).toBe(303);
    expect(new URL(response.headers.get('location') ?? '').pathname).toContain(exportKey(shop.id, row.id));
    expect((await exportAudit(shop.id)).map((entry) => entry.action)).toEqual(['export_downloaded']);
  });

  it('OPS-031 03§requireShopAccess: il negozio di cui non si è membri e una richiesta senza sessione → 404 NOT_FOUND, senza link', async () => {
    const shop = await newShop('ed-mio');
    const foreign = await newShop('ed-altrui');
    const titolare = await newMember(shop, 'ed-mio-tit', 'owner');
    const mine = await insertExport(owner(), { shopId: shop.id, requestedBy: titolare.user.id, status: 'ready' });
    const theirs = await insertExport(owner(), { shopId: foreign.id, requestedBy: 'prova-altro', status: 'ready' });

    for (const [label, response] of [
      ['negozio altrui', await download(foreign, titolare.cookie, theirs.id)],
      ['senza sessione', await download(shop, null, mine.id)],
    ] as const) {
      expect(response.status, label).toBe(404);
      expect(await response.json(), label).toEqual({ code: 'NOT_FOUND', message: expect.any(String) });
      expect(response.headers.get('location'), label).toBeNull();
    }
    expect(await exportAudit(shop.id)).toEqual([]);
    expect(await exportAudit(foreign.id)).toEqual([]);
  });
});

describe('pagina /n/<slug>/esporta (OPS-030, OPS-031, BIL-013)', () => {
  it.each(['owner', 'accountant'] as const)(
    'OPS-030 OPS-031: %s vede <h1>Esportazione dei dati</h1>, il modulo method="post" verso /n/<slug>/api/exports e le esportazioni del solo negozio, con «Scarica» solo per le ready non scadute',
    async (role) => {
      const shop = await newShop(`ep-${role.slice(0, 5)}`);
      await acceptingOwner(shop);
      const other = await newShop(`ep-${role.slice(0, 5)}-b`);
      const member = await newMember(shop, `ep-${role.slice(0, 4)}`, role);
      const requestedBy = member.user.id;
      // 1 230 000 byte: «1,2 MB» sia in milioni di byte sia in MiB.
      const ready = await insertExport(owner(), {
        shopId: shop.id,
        requestedBy,
        status: 'ready',
        sizeBytes: 1_230_000,
      });
      const lapsed = await insertExport(owner(), {
        shopId: shop.id,
        requestedBy,
        status: 'ready',
        createdMinutesAgo: 60,
        expiresAt: new Date(Date.now() - 60_000),
      });
      await insertExport(owner(), { shopId: shop.id, requestedBy, status: 'failed' });
      const foreign = await insertExport(owner(), { shopId: other.id, requestedBy: 'prova-altro', status: 'ready' });

      const html = await htmlOf(exportsPage, shop, member);
      expect(html).toContain('<h1>Esportazione dei dati</h1>');
      const form = formTag(html);
      expect(form, 'il modulo della richiesta').not.toBeNull();
      expect(form).toMatch(/\bmethod="post"/i);
      expect(form).toContain(`action="/n/${shop.subdomain}/api/exports"`);
      expect(hasLink(html, `/n/${shop.subdomain}/api/exports/${ready.id}/download`, 'Scarica')).toBe(true);
      expect(html).not.toContain(lapsed.id);
      expect(html).not.toContain(foreign.id);
      expect(html).toContain('Pronta');
      expect(html).toContain('Non riuscita');
      expect(html).toContain('1,2 MB');
    },
  );

  it('OPS-030: in cima alla pagina c’è il banner di fatturazione, come in ogni pagina del gestionale (03)', async () => {
    const shop = await newShop('ep-banner');
    const titolare = await newMember(shop, 'ep-ba-tit', 'owner');
    await owner().query(
      `UPDATE public.shops SET status = 'payment_failed', grace_started_at = now(), status_changed_at = now()
        WHERE id = $1::uuid`,
      [shop.id],
    );
    const html = await htmlOf(exportsPage, shop, titolare);
    const banner = html.indexOf('aria-label="Avviso sul pagamento"');
    expect(banner).toBeGreaterThanOrEqual(0);
    expect(banner).toBeLessThan(html.indexOf('<h1>Esportazione dei dati</h1>'));
  });

  // Piano rivisto di OPS-T08 dopo la prima revisione (08, 22/12/2026, R2): la pagina di un negozio chiuso dice il
  // giorno più vicino in cui i dati del negozio, e con loro le esportazioni, saranno cancellati (alle 3:00), con la
  // regola di shops_to_purge: il più tardo fra il giorno di chiusura + closedRetentionDays + 1 e il giorno dell'avviso
  // (oggi, se non è ancora partito) + PURGE_NOTICE_DAYS, in giorni di Roma. Seconda revisione, punti 1 e 2: mai prima
  // del prossimo giro di shops.purge (oggi prima delle 3:00 di Roma, domani dopo), per un negozio la cui cancellazione
  // è stata rinviata (il giorno della cancellazione è ieri); e un caso in cui vince il giorno dell'avviso (chiuso da 40
  // giorni, avviso ieri: il giorno di chiusura + 31 è già passato).
  it.each([
    ['chiuso da 29 giorni, avviso partito ieri', "now() - interval '29 days'", 1],
    ['chiuso adesso, avviso non ancora partito', 'now()', null],
    ['chiuso da 40 giorni, avviso partito ieri (vince l’avviso)', "now() - interval '40 days'", 1],
    ['chiuso da 40 giorni, avviso di 4 giorni fa (cancellazione rinviata)', "now() - interval '40 days'", 4],
  ] as const)(
    'OPS-031 BIL-013: sulla pagina di un negozio %s c’è il giorno della cancellazione dei dati e delle esportazioni, alle 3:00',
    async (_label, closedAt, noticeRomeDaysAgo) => {
      const shop = await newShop('ep-chiuso', 'closed');
      const titolare = await newMember(shop, 'ep-ch-tit', 'owner');
      await owner().query(
        `UPDATE public.shops
            SET closed_at = ${closedAt}, status_changed_at = ${closedAt},
                purge_notice_sent_at = CASE WHEN $2::int IS NULL THEN NULL ELSE
                  ((((now() AT TIME ZONE 'Europe/Rome')::date - $2::int)::timestamp + interval '12 hours')
                    AT TIME ZONE 'Europe/Rome') END
          WHERE id = $1::uuid`,
        [shop.id, noticeRomeDaysAgo],
      );
      const expected = await owner().query<{ day: string }>(
        `SELECT to_char(GREATEST((closed_at AT TIME ZONE 'Europe/Rome')::date + $2::int + 1,
                                 (coalesce(purge_notice_sent_at, now()) AT TIME ZONE 'Europe/Rome')::date + $3::int,
                                 ${NEXT_PURGE_RUN_DAY}),
                        'DD/MM/YYYY') AS day
           FROM public.shops WHERE id = $1::uuid`,
        [shop.id, platform.closedRetentionDays, PURGE_NOTICE_DAYS],
      );
      const html = plain(await htmlOf(exportsPage, shop, titolare));
      expect(html).toContain(`saranno cancellati il ${expected.rows[0]!.day} alle 3:00`);
    },
  );

  it('OPS-031: sulla pagina di un negozio aperto nessuna frase sulla cancellazione', async () => {
    const shop = await newShop('ep-aperto');
    const titolare = await newMember(shop, 'ep-ap-tit', 'owner');
    expect(await htmlOf(exportsPage, shop, titolare)).not.toMatch(/cancellat/);
  });

  it('OPS-030: con un’esportazione queued non c’è il modulo, e la pagina dice che è in preparazione', async () => {
    const shop = await newShop('ep-coda');
    const titolare = await newMember(shop, 'ep-co-tit', 'owner');
    await insertExport(owner(), { shopId: shop.id, requestedBy: titolare.user.id, status: 'queued' });
    const html = await htmlOf(exportsPage, shop, titolare);
    expect(formTag(html)).toBeNull();
    expect(plain(html)).toContain("Un'esportazione è in preparazione: riceverai un'email quando è pronta.");
  });

  it('OPS-030: l’esito della richiesta arriva nella query: ?esito=richiesta e ?esito=in-corso in un elemento role="status"; un altro valore non mostra nulla', async () => {
    const shop = await newShop('ep-esito');
    const titolare = await newMember(shop, 'ep-es-tit', 'owner');
    const requested = plain(await htmlOf(exportsPage, shop, titolare, { esito: 'richiesta' }));
    expect(requested).toMatch(/role="status"[^>]*>\s*Esportazione richiesta: riceverai un'email quando è pronta\.\s*</);
    const inProgress = plain(await htmlOf(exportsPage, shop, titolare, { esito: 'in-corso' }));
    expect(inProgress).toMatch(/role="status"[^>]*>\s*C'è già un'esportazione in preparazione\.\s*</);
    const unknown = await htmlOf(exportsPage, shop, titolare, { esito: 'pippo' });
    expect(unknown).not.toContain('role="status"');
    expect(await htmlOf(exportsPage, shop, titolare)).not.toContain('role="status"');
  });

  it.each(['owner', 'accountant'] as const)(
    'BIL-013 OPS-030: su un negozio closed %s vede la pagina con il modulo',
    async (role) => {
      const shop = await newShop(`ep-ch-${role.slice(0, 3)}`, 'closed');
      const member = await newMember(shop, `ep-ch-${role.slice(0, 3)}`, role);
      const html = await htmlOf(exportsPage, shop, member);
      expect(html).toContain('<h1>Esportazione dei dati</h1>');
      expect(formTag(html)).toContain(`action="/n/${shop.subdomain}/api/exports"`);
    },
  );

  it('OPS-030 ACC-010: il responsabile riceve 403 (forbidden) con la riga access_denied su data.export', async () => {
    const shop = await newShop('ep-resp');
    await acceptingOwner(shop);
    const responsabile = await newMember(shop, 'ep-res-m', 'manager');
    expect(await openPage(exportsPage, shop, responsabile.cookie)).toEqual({ kind: 'http', status: 403 });
    expect(await shopAudit(owner(), shop.id, ['access_denied'])).toEqual([
      expect.objectContaining({
        actor_user_id: responsabile.user.id,
        object_type: 'permission',
        object_id: 'data.export',
      }),
    ]);
  });

  it('OPS-030 03§requireShopAccess: senza sessione la pagina rimanda al login con next=/n/<slug>/esporta (loginNext)', async () => {
    const shop = await newShop('ep-anon');
    const result = await openPage(exportsPage, shop, null);
    expect(result).toMatchObject({
      kind: 'redirect',
      url: `/accedi?next=${encodeURIComponent(`/n/${shop.subdomain}/esporta`)}`,
    });
  });
});

describe('pagina di chiusura /n/<slug>/chiuso: collegamento all’esportazione (BIL-013, OPS-030)', () => {
  it.each([
    ['owner', true],
    ['accountant', true],
    ['manager', false],
  ] as const)(
    'BIL-013 OPS-030: per %s il collegamento «Esporta i dati» verso /n/<slug>/esporta c’è: %s; il mailto dell’assistenza resta',
    async (role, withLink) => {
      const shop = await newShop(`ec-${role.slice(0, 5)}`, 'closed');
      const member = await newMember(shop, `ec-${role.slice(0, 4)}`, role);
      const html = await htmlOf(closedPage, shop, member);
      expect(html).toContain('Negozio chiuso');
      expect(hasLink(html, `/n/${shop.subdomain}/esporta`, 'Esporta i dati'), 'collegamento all’esportazione').toBe(
        withLink,
      );
      expect(html.includes(`href="/n/${shop.subdomain}/esporta"`)).toBe(withLink);
      expect(html).toContain(`href="mailto:${platform.supportEmail}"`);
    },
  );
});

describe('pagina iniziale /n/<slug>: collegamenti a Registro ed Esporta i dati (OPS-022, OPS-030, ACC-010)', () => {
  it.each([
    ['owner', true, true],
    ['accountant', false, true],
    ['manager', false, false],
  ] as const)(
    'OPS-022 OPS-030 ACC-010: %s → «Registro» %s, «Esporta i dati» %s',
    async (role, auditLink, exportLink) => {
      const shop = await newShop(`eh-${role.slice(0, 5)}`);
      if (role !== 'owner') await newMember(shop, 'eh-tit', 'owner');
      const member = await newMember(shop, `eh-${role.slice(0, 4)}`, role);
      const html = await htmlOf(homePage, shop, member);
      expect(hasLink(html, `/n/${shop.subdomain}/registro`, 'Registro'), 'collegamento Registro').toBe(auditLink);
      expect(html.includes(`href="/n/${shop.subdomain}/registro"`)).toBe(auditLink);
      expect(hasLink(html, `/n/${shop.subdomain}/esporta`, 'Esporta i dati'), 'collegamento Esporta i dati').toBe(
        exportLink,
      );
      expect(html.includes(`href="/n/${shop.subdomain}/esporta"`)).toBe(exportLink);
    },
  );
});

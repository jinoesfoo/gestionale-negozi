import { randomBytes, randomUUID } from 'node:crypto';
import { DeleteObjectCommand, ListObjectVersionsCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDb, getPool } from '@/server/db/client';
import { createFixtureShop, type FixtureShop, SHOP_DATA_FIXTURES } from '@/server/db/isolation/fixtures';
import { purgeShop, type ShopToPurge } from '@/server/db/shop-purge';
import { PURGE_NOTICE_DAYS, runShopsPurge } from '@/server/jobs/shops-purge';
import { rolledBack } from '../../fixtures/admin-panel';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { exportOf, insertExport } from '../../fixtures/exports';
import { addShopMember, addShopOwner, createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';

// Il lavoro `shops.purge` con le dipendenze vere (05 BIL-013 e §Lavori periodici; note del piano di BIL-T09, decisioni
// 2, 4, 11, 12, 13 e 14): titolari letti con shopOwnerContacts, riga di subscriptions letta nel contesto del negozio,
// avviso liberato con shops_purge_notice_release, purge_shop chiamata da app_worker (il pool del processo, DATABASE_URL
// del worker) e deleteAllVersions sull'emulatore S3 di compose.dev.yml (variabili S3_* di .env.test, bucket app-dev
// versionato). Le righe del lavoro le dà il test (deps.rows), solo per i negozi di questo file: shops_to_purge prenota gli
// avvisi di tutti i negozi chiusi del database, che i file di test condividono fra loro e con lo sviluppo, e si prova
// solo in una transazione annullata (lo fanno i test della funzione). pg-boss è finto e registra le email accodate.
// I casi: un negozio closed da 40 giorni (purge_shop lo accetta: closed_at più vecchio dei 30 giorni di conservazione),
// con una riga in ogni tabella di negozio (le fixture inerti di src/server/db/isolation/fixtures.ts, le stesse del test
// di separazione e di isolation-check) e file sotto shops/<id>/ in più versioni, con un delete marker, viene cancellato
// del tutto; un negozio da avvisare riceve le email dei titolari attivi e l'avviso all'amministratore, e un'email non
// accodata libera l'avviso; un negozio i cui file non si cancellano, o con un abbonamento Stripe ancora attivo, resta
// intero. Negozi, utenti, file e righe del registro di piattaforma di questo file hanno id e sottodomini casuali e si
// tolgono alla fine. Le funzioni nascono con la migrazione 0036 e i moduli del lavoro e dell'archivio in fase codice:
// finché mancano, le prove falliscono. Dal piano rivisto di BIL-T11 (R4; punto 5 della revisione del 17/12/2026): PDF e
// XML dei documenti della fattura elettronica stanno in platform/invoices/<anno>/<id della riga>, fuori da shops/<id>/,
// e la cancellazione del negozio non li tocca: restano, con la riga copiata in issued_invoices_archive.
// OPS-T08 (05 BIL-013 e §Lavori periodici; 08 §Esportazione; note del piano di OPS-T08, decisioni 2 e 9) aggiunge due
// regole, provate qui sul percorso vero: un negozio da cancellare con has_active_export vero (un'esportazione queued o
// running dell'ultimo giorno) quel giorno non si tocca (riga di shops, esportazione e file restano, nessuna email); e
// dopo purge_shop la cancellazione di tutte le versioni sotto shops/<id>/ si ripete, per un'esportazione caricata
// mentre il negozio si cancella. Per queste prove la riga del lavoro viene da shops_to_purge vera, letta in una
// transazione del proprietario (che possiede anche la funzione) annullata subito dopo: così has_active_export è quello
// che calcola la funzione da exports. Un'esportazione bloccata (queued di 2 giorni) si scrive solo dentro quella
// transazione: salvata, il lavoro exports.cleanup che gira in parallelo in exports-cleanup.test.ts la tratterebbe
// (exports_to_expire è globale). Le esportazioni dell'ultimo giorno si scrivono con il proprietario (insertExport) e
// seguono il negozio.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const ADMIN = `avvisi-bil-t09-${RUN}@prove.invalid`;
/** I negozi creati da questo file: alla fine si cancellano quelli rimasti. */
const shopIds: string[] = [];
/** Gli utenti creati da questo file, compresi quelli delle fixture. */
const userIds: string[] = [];
/** I prefissi dell'archivio scritti da questo file: alla fine se ne tolgono tutte le versioni rimaste. */
const prefixes: string[] = [];

function fakeBoss() {
  return {
    send: vi.fn<(name: string, data: object, options: { deleteAfterSeconds: number }) => Promise<string | null>>(
      async () => 'id-del-lavoro',
    ),
  };
}

interface QueuedEmail {
  to: string;
  template: string;
  data: Record<string, unknown>;
}

/** Le email passate a send (anche quelle che send ha rifiutato), nell'ordine. */
function emails(boss: ReturnType<typeof fakeBoss>): QueuedEmail[] {
  return boss.send.mock.calls.map(([, data]) => data as QueuedEmail);
}

/** Gli avvisi purge_failed passati a send. */
function failedAlerts(boss: ReturnType<typeof fakeBoss>): QueuedEmail[] {
  return emails(boss).filter((email) => email.template === 'shop-purge-alert' && email.data.kind === 'purge_failed');
}

/** La variabile dell'ambiente dei test (setup di int-worker, da .env.test); il messaggio non riporta valori. */
function testEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`Manca ${name}: il setup dei test di integrazione la carica da .env.test.`);
  }
  return value;
}

let s3: S3Client | undefined;

/**
 * Il client S3 del test, indipendente da quello del lavoro: stile path verso l'emulatore (un indirizzo IP) e checksum
 * solo dove l'API li richiede.
 */
function storage(): { client: S3Client; bucket: string } {
  s3 ??= new S3Client({
    endpoint: testEnv('S3_ENDPOINT'),
    region: testEnv('S3_REGION'),
    credentials: { accessKeyId: testEnv('S3_ACCESS_KEY_ID'), secretAccessKey: testEnv('S3_SECRET_ACCESS_KEY') },
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return { client: s3, bucket: testEnv('S3_BUCKET') };
}

interface StoredVersion {
  key: string;
  versionId: string;
}

interface Listing {
  versions: StoredVersion[];
  deleteMarkers: StoredVersion[];
}

const byKeyAndVersion = (a: StoredVersion, b: StoredVersion) =>
  a.key.localeCompare(b.key) || a.versionId.localeCompare(b.versionId);

/** Tutte le versioni e tutti i delete marker sotto il prefisso (ListObjectVersions, tutte le pagine), in ordine. */
async function listVersions(prefix: string): Promise<Listing> {
  const { client, bucket } = storage();
  const versions: StoredVersion[] = [];
  const deleteMarkers: StoredVersion[] = [];
  let keyMarker: string | undefined;
  let versionIdMarker: string | undefined;
  for (let page = 0; page < 50; page += 1) {
    const output = await client.send(
      new ListObjectVersionsCommand({
        Bucket: bucket,
        Prefix: prefix,
        KeyMarker: keyMarker,
        VersionIdMarker: versionIdMarker,
      }),
    );
    for (const entry of output.Versions ?? [])
      versions.push({ key: entry.Key ?? '', versionId: entry.VersionId ?? '' });
    for (const entry of output.DeleteMarkers ?? []) {
      deleteMarkers.push({ key: entry.Key ?? '', versionId: entry.VersionId ?? '' });
    }
    if (output.IsTruncated !== true) {
      return { versions: versions.sort(byKeyAndVersion), deleteMarkers: deleteMarkers.sort(byKeyAndVersion) };
    }
    keyMarker = output.NextKeyMarker;
    versionIdMarker = output.NextVersionIdMarker;
  }
  throw new Error('ListObjectVersions non finisce: i marcatori delle pagine si ripetono.');
}

/** Toglie dal bucket ogni versione e ogni delete marker rimasti sotto il prefisso (pulizia del test). */
async function removeAllVersions(prefix: string): Promise<void> {
  const { client, bucket } = storage();
  const { versions, deleteMarkers } = await listVersions(prefix);
  for (const entry of [...versions, ...deleteMarkers]) {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: entry.key, VersionId: entry.versionId }));
  }
}

/**
 * I file di un negozio sotto shops/<id>/: due versioni di listino.txt e vecchio.txt cancellato senza VersionId, che nel
 * bucket versionato lascia la sua versione e un delete marker. Restituisce il prefisso.
 */
async function putShopFiles(shopId: string): Promise<string> {
  const { client, bucket } = storage();
  const prefix = `shops/${shopId}/`;
  prefixes.push(prefix);
  const put = (key: string, body: string) =>
    client.send(new PutObjectCommand({ Bucket: bucket, Key: `${prefix}${key}`, Body: body }));
  await put('documenti/listino.txt', 'prima versione');
  await put('documenti/listino.txt', 'seconda versione');
  await put('documenti/vecchio.txt', 'file poi cancellato');
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: `${prefix}documenti/vecchio.txt` }));
  const listing = await listVersions(prefix);
  expect(listing.versions, 'il bucket è versionato: due versioni di listino.txt e una di vecchio.txt').toHaveLength(3);
  expect(listing.deleteMarkers, 'vecchio.txt cancellato ha il suo delete marker').toHaveLength(1);
  return prefix;
}

/** Un negozio con una riga in ogni tabella di negozio (fixture inerti), con sottodominio e utente casuali. */
async function fixtureShop(label: string): Promise<FixtureShop> {
  const suffix = randomBytes(4).toString('hex');
  const shop = await createFixtureShop(owner(), {
    subdomain: `bil-t09-${label}-${suffix}`,
    name: `Negozio ${label}`,
    userId: `prova-bil-t09-${label}-${suffix}`,
  });
  shopIds.push(shop.id);
  userIds.push(shop.userId);
  for (const fixture of Object.values(SHOP_DATA_FIXTURES)) await fixture(owner(), shop);
  return shop;
}

/** Un membro del negozio con il ruolo dato; i titolari attivi nascono da addShopOwner. */
async function member(
  shop: TestShop,
  label: string,
  role: 'owner' | 'manager' | 'accountant',
  active = true,
): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  userIds.push(user.id);
  if (role === 'owner' && active) await addShopOwner(owner(), shop.id, user.id);
  else await addShopMember(owner(), shop.id, user.id, role, { active });
  return user;
}

/**
 * Chiude il negozio 40 giorni fa, oltre i 30 di conservazione (purge_shop: closed_at < now() − conservazione), con
 * l'avviso prenotato a mezzogiorno di 3 giorni di Roma fa, come un negozio che shops_to_purge restituirebbe da
 * cancellare oggi (purge_on oggi: dal piano rivisto di OPS-T08, R3, contano in has_active_export solo le esportazioni
 * create entro il giorno della cancellazione, e quelle delle prove sono di oggi).
 */
async function closeLongAgo(shopId: string): Promise<void> {
  const result = await owner().query(
    `UPDATE public.shops
        SET status = 'closed', closed_at = now() - interval '40 days', status_changed_at = now() - interval '40 days',
            purge_notice_sent_at = ((((now() AT TIME ZONE 'Europe/Rome')::date - 3)::timestamp + interval '12 hours')
                                     AT TIME ZONE 'Europe/Rome')
      WHERE id = $1::uuid`,
    [shopId],
  );
  expect(result.rowCount).toBe(1);
}

/** La riga di shops_to_purge per il negozio: da avvisare (giorno della cancellazione fra 3 giorni) o da cancellare. */
async function purgeRow(shopId: string, notify: boolean): Promise<ShopToPurge> {
  const result = await owner().query<{ closed_at: Date; purge_on: string }>(
    `SELECT closed_at,
            to_char((now() AT TIME ZONE 'Europe/Rome')::date + CASE WHEN $2::boolean THEN 3 ELSE 0 END,
                    'YYYY-MM-DD') AS purge_on
       FROM public.shops WHERE id = $1::uuid`,
    [shopId, notify],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('Negozio di prova non trovato: manca la sua riga.');
  return { shopId, closedAt: row.closed_at, purgeOn: row.purge_on, notify, hasActiveExport: false };
}

/**
 * La riga del negozio restituita da shops_to_purge(PURGE_NOTICE_DAYS) vera, con has_active_export calcolato da exports,
 * in una transazione del proprietario che si annulla sempre (la funzione prenota gli avvisi di tutti i negozi chiusi
 * del database). `prepare` scrive prima, nella stessa transazione, le righe che non devono restare.
 */
async function purgeRowFromFunction(
  shopId: string,
  prepare?: (client: PoolClient) => Promise<void>,
): Promise<ShopToPurge> {
  return rolledBack(owner(), {}, async (client) => {
    if (prepare !== undefined) await prepare(client);
    const result = await client.query<ShopToPurge>(
      `SELECT shop_id::text AS "shopId", closed_at AS "closedAt", to_char(purge_on, 'YYYY-MM-DD') AS "purgeOn",
              notify, has_active_export AS "hasActiveExport"
         FROM public.shops_to_purge($1::int)
        WHERE shop_id = $2::uuid`,
      [PURGE_NOTICE_DAYS, shopId],
    );
    expect(result.rows, 'shops_to_purge restituisce il negozio una volta').toHaveLength(1);
    return result.rows[0]!;
  });
}

/** Un negozio closed da 40 giorni con l'avviso di 3 giorni di Roma fa (da cancellare oggi) e i file sotto shops/<id>/. */
async function dueShopWithFiles(label: string): Promise<{ shop: TestShop; prefix: string }> {
  const shop = await createTestShop(owner(), label);
  shopIds.push(shop.id);
  await closeLongAgo(shop.id);
  const prefix = await putShopFiles(shop.id);
  return { shop, prefix };
}

/** Le tabelle di public con una colonna shop_id (lo stesso criterio di purge_shop e del test di separazione). */
async function shopTables(): Promise<string[]> {
  const result = await owner().query<{ table: string }>(
    `SELECT DISTINCT c.relname::text AS "table"
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'shop_id' AND a.attnum > 0 AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      ORDER BY 1`,
  );
  return result.rows.map((row) => row.table);
}

/** Le righe del negozio in ogni tabella con shop_id, e la sua riga di shops. */
async function rowCounts(shopId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of await shopTables()) {
    const result = await owner().query<{ count: number }>(
      `SELECT count(*)::int AS count FROM public."${table.replaceAll('"', '""')}" WHERE shop_id = $1::uuid`,
      [shopId],
    );
    counts[table] = result.rows[0]?.count ?? -1;
  }
  const shop = await owner().query<{ count: number }>(
    'SELECT count(*)::int AS count FROM public.shops WHERE id = $1::uuid',
    [shopId],
  );
  counts.shops = shop.rows[0]?.count ?? -1;
  return counts;
}

async function userExists(userId: string): Promise<boolean> {
  const result = await owner().query('SELECT 1 FROM public."user" WHERE "id" = $1', [userId]);
  return result.rows.length === 1;
}

async function noticeSentAt(shopId: string): Promise<Date | null> {
  const result = await owner().query<{ purge_notice_sent_at: Date | null }>(
    'SELECT purge_notice_sent_at FROM public.shops WHERE id = $1::uuid',
    [shopId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('Negozio di prova non trovato: manca il suo avviso.');
  return row.purge_notice_sent_at;
}

/** L'errore con cui il lavoro termina (il test fallisce se il lavoro finisce bene). */
async function rejection(run: Promise<unknown>): Promise<Error> {
  const outcome = await run.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(outcome, 'il lavoro termina con errore').toBeInstanceOf(Error);
  return outcome as Error;
}

beforeAll(async () => {
  const result = await getPool().query<{ current_user: string }>('SELECT current_user');
  expect(result.rows[0]?.current_user, 'il lavoro usa il pool del worker').toBe('app_worker');
});

afterAll(async () => {
  try {
    // Le righe delle tabelle di negozio seguono la riga di shops (ON DELETE CASCADE); gli utenti dopo i negozi.
    await deleteTestShops(owner(), shopIds);
    await deleteTestUsers(owner(), userIds);
    await owner().query(
      `DELETE FROM public.audit_log WHERE shop_id IS NULL AND action = 'shop_purged' AND object_id = ANY($1::text[])`,
      [shopIds],
    );
    for (const prefix of prefixes) await removeAllVersions(prefix);
  } finally {
    s3?.destroy();
    await closeDb();
    await closeRolePools();
  }
});

describe('lavoro shops.purge con il database e l’archivio veri', () => {
  it('BIL-013: un negozio closed da oltre la conservazione, con una riga in ogni tabella di negozio e file in più versioni sotto shops/<id>/ (compreso un delete marker), viene cancellato: nessuna versione né delete marker sul prefisso, nessuna riga del negozio, l’utente rimasto senza negozi cancellato, la riga shop_purged nel registro di piattaforma; i file di un altro prefisso restano', async () => {
    const shop = await fixtureShop('cancella');
    await closeLongAgo(shop.id);
    const prefix = await putShopFiles(shop.id);
    const otherPrefix = `shops/${randomUUID()}/`;
    prefixes.push(otherPrefix);
    const { client, bucket } = storage();
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: `${otherPrefix}altro.txt`, Body: 'resta' }));
    const otherBefore = await listVersions(otherPrefix);
    expect(otherBefore.versions).toHaveLength(1);
    const before = await rowCounts(shop.id);
    expect(Object.keys(before)).toEqual(
      expect.arrayContaining(['audit_log', 'memberships', 'shop_secrets', 'subscriptions', 'shops']),
    );
    for (const [table, count] of Object.entries(before)) {
      expect(count, `una riga di ${table} del negozio prima della cancellazione`).toBeGreaterThan(0);
    }
    expect(await userExists(shop.userId)).toBe(true);
    const row = await purgeRow(shop.id, false);

    const boss = fakeBoss();
    const result = await runShopsPurge({ boss, rows: async () => [row], adminEmail: ADMIN });

    expect(result).toEqual({ notified: 0, purged: 1, failed: 0 });
    expect(await listVersions(prefix), 'nessuna versione né delete marker sotto shops/<id>/').toEqual({
      versions: [],
      deleteMarkers: [],
    });
    expect(await listVersions(otherPrefix), 'il prefisso di un altro negozio resta intatto').toEqual(otherBefore);
    expect(await rowCounts(shop.id)).toEqual(Object.fromEntries(Object.keys(before).map((table) => [table, 0])));
    expect(await userExists(shop.userId), 'l’utente del negozio, senza altri negozi, non esiste più').toBe(false);
    const audit = await owner().query(
      `SELECT actor_type, actor_user_id, object_type, after FROM public.audit_log
        WHERE shop_id IS NULL AND action = 'shop_purged' AND object_id = $1`,
      [shop.id],
    );
    expect(audit.rows).toEqual([
      {
        actor_type: 'system',
        actor_user_id: null,
        object_type: 'shop',
        // BIL-T11: la fattura accepted della fixture di sdi_invoices finisce nell'archivio.
        after: { isTest: false, deletedUsers: 1, archivedInvoices: 1 },
      },
    ]);
    // Un negozio da cancellare non riceve email, e senza errori non parte l'avviso purge_failed.
    expect(boss.send).not.toHaveBeenCalled();
  });

  it('BIL-013 BIL-016: la cancellazione di un negozio lascia PDF e XML delle sue fatture in platform/invoices/<anno>/<id>, e la riga del documento passa nell’archivio con lo stesso id (piano rivisto di BIL-T11, R4)', async () => {
    const shop = await fixtureShop('fatture');
    await closeLongAgo(shop.id);
    const invoice = await owner().query<{ id: string; document_date: string }>(
      'SELECT id::text AS id, document_date::text AS document_date FROM public.sdi_invoices WHERE shop_id = $1::uuid',
      [shop.id],
    );
    expect(invoice.rows, 'la fixture di sdi_invoices: una fattura accepted').toHaveLength(1);
    const [row] = invoice.rows;
    const keys = ['pdf', 'xml'].map(
      (format) => `platform/invoices/${row!.document_date.slice(0, 4)}/${row!.id}.${format}`,
    );
    prefixes.push(...keys);
    const { client, bucket } = storage();
    for (const key of keys) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: `copia di ${key}` }));
    }
    const filesBefore = await Promise.all(keys.map((key) => listVersions(key)));

    const result = await runShopsPurge({
      boss: fakeBoss(),
      rows: async () => [await purgeRow(shop.id, false)],
      adminEmail: ADMIN,
    });

    expect(result).toEqual({ notified: 0, purged: 1, failed: 0 });
    expect(await Promise.all(keys.map((key) => listVersions(key))), 'i file delle fatture restano').toEqual(
      filesBefore,
    );
    for (const listing of filesBefore) expect(listing.versions).toHaveLength(1);
    const archived = await owner().query<{ source_shop_id: string }>(
      'SELECT source_shop_id::text AS source_shop_id FROM public.issued_invoices_archive WHERE id = $1::uuid',
      [row!.id],
    );
    expect(archived.rows).toEqual([{ source_shop_id: shop.id }]);
  });

  it('BIL-013: per un negozio da avvisare il lavoro, come app_worker, accoda shop-purge-notice a ciascun titolare attivo (non al titolare disattivato né agli altri ruoli), con il giorno della cancellazione e il link /n/<sottodominio>, e l’avviso purge_notice all’amministratore; il negozio resta e l’avviso resta prenotato', async () => {
    const shop = await createTestShop(owner(), 'avviso', { status: 'closed' });
    shopIds.push(shop.id);
    await owner().query('UPDATE public.shops SET purge_notice_sent_at = now() WHERE id = $1::uuid', [shop.id]);
    const anna = await member(shop, 'tit-anna', 'owner');
    const bruno = await member(shop, 'tit-bruno', 'owner');
    const spento = await member(shop, 'tit-spento', 'owner', false);
    const cont = await member(shop, 'cont', 'accountant');
    const resp = await member(shop, 'resp', 'manager');
    const row = await purgeRow(shop.id, true);

    const boss = fakeBoss();
    const result = await runShopsPurge({ boss, rows: async () => [row], adminEmail: ADMIN });

    expect(result).toEqual({ notified: 1, purged: 0, failed: 0 });
    const notices = emails(boss)
      .filter((email) => email.template === 'shop-purge-notice')
      .sort((a, b) => a.to.localeCompare(b.to));
    const data = {
      shopName: shop.name,
      purgeOn: row.purgeOn,
      shopUrl: `http://app.localhost:3000/n/${shop.subdomain}`,
    };
    expect(notices).toEqual(
      [anna, bruno]
        .map((user) => ({ to: user.email, template: 'shop-purge-notice', data }))
        .sort((a, b) => a.to.localeCompare(b.to)),
    );
    for (const user of [spento, cont, resp]) {
      expect(emails(boss).some((email) => email.to === user.email)).toBe(false);
    }
    expect(emails(boss).filter((email) => email.template === 'shop-purge-alert')).toEqual([
      {
        to: ADMIN,
        template: 'shop-purge-alert',
        data: { kind: 'purge_notice', shopId: shop.id, subdomain: shop.subdomain, purgeOn: row.purgeOn },
      },
    ]);
    for (const [name, , options] of boss.send.mock.calls) {
      expect(name).toBe('email.send');
      expect(options).toEqual({ deleteAfterSeconds: 3600 });
    }
    expect((await rowCounts(shop.id)).shops).toBe(1);
    expect(await noticeSentAt(shop.id), 'l’avviso accodato resta prenotato').toBeInstanceOf(Date);
  });

  it('BIL-013: se l’email a un titolare non si accoda, il lavoro libera l’avviso con shops_purge_notice_release (purge_notice_sent_at torna nullo, e l’avviso si riprova la notte dopo), manda l’avviso purge_failed (passo notice) e fallisce', async () => {
    const shop = await createTestShop(owner(), 'liberato', { status: 'closed' });
    shopIds.push(shop.id);
    await owner().query('UPDATE public.shops SET purge_notice_sent_at = now() WHERE id = $1::uuid', [shop.id]);
    const carla = await member(shop, 'tit-carla', 'owner');
    const row = await purgeRow(shop.id, true);
    const boss = fakeBoss();
    boss.send.mockImplementation(async (_name, data) => {
      if ((data as QueuedEmail).to === carla.email) throw new Error('coda non raggiungibile');
      return 'id-del-lavoro';
    });

    const error = await rejection(runShopsPurge({ boss, rows: async () => [row], adminEmail: ADMIN }));

    expect(await noticeSentAt(shop.id), 'l’avviso non accodato è stato liberato').toBeNull();
    expect(failedAlerts(boss)).toEqual([
      {
        to: ADMIN,
        template: 'shop-purge-alert',
        data: { kind: 'purge_failed', failures: [{ shopId: shop.id, step: 'notice', code: 'Error' }] },
      },
    ]);
    expect(error.message).not.toContain(shop.id);
    expect((await rowCounts(shop.id)).shops).toBe(1);
  });

  it('BIL-013: se la cancellazione dei file fallisce il database non si tocca: il negozio e tutte le sue righe restano, e il lavoro fallisce con l’avviso purge_failed (passo files)', async () => {
    const shop = await fixtureShop('file-ko');
    await closeLongAgo(shop.id);
    const before = await rowCounts(shop.id);
    const row = await purgeRow(shop.id, false);
    const deleteFiles = vi.fn<(shopId: string) => Promise<void>>(async () => {
      throw Object.assign(new Error('accesso negato dall’archivio'), { name: 'StorageError', code: 'AccessDenied' });
    });
    const boss = fakeBoss();

    const error = await rejection(runShopsPurge({ boss, rows: async () => [row], adminEmail: ADMIN, deleteFiles }));

    expect(deleteFiles.mock.calls).toEqual([[shop.id]]);
    expect(await rowCounts(shop.id)).toEqual(before);
    expect(await userExists(shop.userId)).toBe(true);
    expect(failedAlerts(boss)).toEqual([
      {
        to: ADMIN,
        template: 'shop-purge-alert',
        data: { kind: 'purge_failed', failures: [{ shopId: shop.id, step: 'files', code: 'AccessDenied' }] },
      },
    ]);
    expect(error.message).not.toContain(shop.id);
  });

  it('BIL-013: un negozio closed da oltre la conservazione con un abbonamento Stripe ancora active nella riga di subscriptions non si cancella: righe e file restano, il lavoro fallisce e l’avviso purge_failed ha il passo subscription', async () => {
    const shop = await fixtureShop('abb-vivo');
    await closeLongAgo(shop.id);
    const updated = await owner().query(
      `UPDATE public.subscriptions
          SET stripe_customer_id = $2, stripe_subscription_id = $3, stripe_status = 'active'
        WHERE shop_id = $1::uuid`,
      [shop.id, `cus_bilt09_${RUN}`, `sub_bilt09_${RUN}`],
    );
    expect(updated.rowCount, 'la riga di subscriptions della fixture').toBe(1);
    const prefix = await putShopFiles(shop.id);
    const filesBefore = await listVersions(prefix);
    const before = await rowCounts(shop.id);
    const row = await purgeRow(shop.id, false);
    const boss = fakeBoss();

    const error = await rejection(runShopsPurge({ boss, rows: async () => [row], adminEmail: ADMIN }));

    expect(await listVersions(prefix), 'i file restano tutti, con le loro versioni').toEqual(filesBefore);
    expect(await rowCounts(shop.id)).toEqual(before);
    expect(await userExists(shop.userId)).toBe(true);
    expect(failedAlerts(boss)).toEqual([
      {
        to: ADMIN,
        template: 'shop-purge-alert',
        data: { kind: 'purge_failed', failures: [{ shopId: shop.id, step: 'subscription', code: 'active' }] },
      },
    ]);
    expect(error.message).not.toContain(shop.id);
  });

  it.each([
    ['queued', 0],
    ['running', 20 * 60],
  ] as const)(
    'BIL-013 OPS-030: un negozio da cancellare con un’esportazione %s di meno di un giorno ha has_active_export vero in shops_to_purge, e quel giorno il lavoro non lo tocca: la riga di shops, l’esportazione e i file restano, nessuna email, e non conta né fra i cancellati né fra i non riusciti',
    async (status, minutesAgo) => {
      const { shop, prefix } = await dueShopWithFiles(`exp-${status.slice(0, 3)}`);
      const filesBefore = await listVersions(prefix);
      const active = await insertExport(owner(), {
        shopId: shop.id,
        requestedBy: `prova-ops-t08-${RUN}`,
        status,
        createdMinutesAgo: minutesAgo,
      });
      const row = await purgeRowFromFunction(shop.id);
      expect(row).toMatchObject({ shopId: shop.id, notify: false, hasActiveExport: true });
      const boss = fakeBoss();

      const result = await runShopsPurge({ boss, rows: async () => [row], adminEmail: ADMIN });

      expect(result).toEqual({ notified: 0, purged: 0, failed: 0 });
      expect((await rowCounts(shop.id)).shops, 'il negozio resta').toBe(1);
      expect(await exportOf(owner(), active.id), 'l’esportazione resta com’era').toEqual(active);
      expect(await listVersions(prefix), 'i file restano tutti, con le loro versioni').toEqual(filesBefore);
      expect(boss.send).not.toHaveBeenCalled();
    },
  );

  it('BIL-013 OPS-030: con un’esportazione queued di 2 giorni (bloccata da un lavoro perso) has_active_export è falso e il negozio si cancella con tutti i suoi file', async () => {
    const { shop, prefix } = await dueShopWithFiles('exp-vecchia');
    const row = await purgeRowFromFunction(shop.id, async (client) => {
      // Solo nella transazione annullata: salvata, exports.cleanup (in parallelo) la porterebbe a failed.
      await insertExport(client, {
        shopId: shop.id,
        requestedBy: `prova-ops-t08-${RUN}`,
        status: 'queued',
        createdMinutesAgo: 2 * 24 * 60,
      });
    });
    expect(row).toMatchObject({ shopId: shop.id, notify: false, hasActiveExport: false });

    const result = await runShopsPurge({ boss: fakeBoss(), rows: async () => [row], adminEmail: ADMIN });

    expect(result).toEqual({ notified: 0, purged: 1, failed: 0 });
    expect((await rowCounts(shop.id)).shops).toBe(0);
    expect(await listVersions(prefix)).toEqual({ versions: [], deleteMarkers: [] });
  });

  it('BIL-013 OPS-030: dopo purge_shop la cancellazione dei file sotto shops/<id>/ si ripete: un’esportazione caricata mentre il negozio si cancella (scritta subito dopo purge_shop) non resta nell’archivio', async () => {
    const { shop, prefix } = await dueShopWithFiles('exp-tardiva');
    const row = await purgeRowFromFunction(shop.id);
    expect(row).toMatchObject({ notify: false, hasActiveExport: false });
    const late = `${prefix}exports/${randomUUID()}.zip`;
    const { client, bucket } = storage();
    // purge_shop vera, poi il caricamento di un'esportazione che finisce in quel momento.
    const purge = vi.fn(async (shopId: string) => {
      await purgeShop(shopId);
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: late, Body: 'esportazione arrivata tardi' }));
    });

    const result = await runShopsPurge({ boss: fakeBoss(), rows: async () => [row], adminEmail: ADMIN, purge });

    expect(purge.mock.calls).toEqual([[shop.id]]);
    expect(result).toEqual({ notified: 0, purged: 1, failed: 0 });
    expect((await rowCounts(shop.id)).shops).toBe(0);
    expect(await listVersions(prefix), 'nessuna versione né delete marker, nemmeno dell’esportazione tardiva').toEqual({
      versions: [],
      deleteMarkers: [],
    });
  });
});

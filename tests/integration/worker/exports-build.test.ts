import { randomBytes, randomUUID } from 'node:crypto';
import { DeleteObjectCommand, ListObjectVersionsCommand, S3Client } from '@aws-sdk/client-s3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { platform } from '@/config/platform';
import { closeDb, getPool } from '@/server/db/client';
import { createFixtureShop, SHOP_DATA_FIXTURES } from '@/server/db/isolation/fixtures';
import { exportableColumns } from '@/server/exports/redact';
import { exportsBuildJob } from '@/server/jobs/exports-build';
import { PURGE_NOTICE_DAYS } from '@/server/jobs/shops-purge';
import { committed } from '../../fixtures/admin-panel';
import { APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { type ExportRow, type ExportStatus, exportKey, exportOf, insertExport } from '../../fixtures/exports';
import { closeInvoiceFilesClient, readObject, s3Env, testStorage, writeObject } from '../../fixtures/invoice-files';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  setMembership,
  type TestShop,
} from '../../fixtures/shops';
import { readZip } from '../../fixtures/zip';

// Il lavoro `exports.build` (08 OPS-030, OPS-032, §Esportazione; 02 NEG-008, NEG-014; note del piano di OPS-T08,
// decisione 6; contratto della fase test, §Lavori): exportsBuildJob({ exportId, shopId }, { boss, lastAttempt,
// storage?, publicBaseDomain? }) di src/server/jobs/exports-build.ts, con il pool del processo (app_worker,
// DATABASE_URL del worker) e l'archivio dato (createStorage sulle variabili S3_* di .env.test: l'emulatore SeaweedFS,
// bucket versionato) o, senza `storage`, quello del processo. Passi: (a) la riga passa a running se è queued o running,
// altrimenti { outcome: 'skipped' } senza scrivere nulla; (b) negozio che non c'è più → skipped; (c)-(f) lettura in
// withShop in sola lettura e repeatable read, ZIP in streaming verso shops/<shopId>/exports/<exportId>.zip; (g) dopo il
// caricamento, se il negozio non c'è più, cancella tutte le versioni della chiave e { outcome: 'shop_deleted' };
// altrimenti riga ready con object_key, size_bytes ed expires_at = created_at + 7 giorni, e { outcome: 'ready',
// sizeBytes }; (h) un errore fa terminare il lavoro con un messaggio senza dati del negozio: all'ultimo tentativo
// (lastAttempt) la riga va a failed e parte l'email export-failed, altrimenti la riga resta running e nessuna email;
// (i) dopo ready l'email export-ready { shopName, exportsUrl, expiresAt } (exportsUrl <app>/n/<slug>/esporta con
// l'host di loginHosts, expiresAt in ISO) a chi ha chiesto, solo se è ancora un membro attivo con data.export
// (titolare o contabile). Le email si accodano sul boss, qui finto, che registra i send come in
// shops-purge-job.test.ts.
// Contenuto dello ZIP (contratto): LEGGIMI.txt; negozio.csv e negozio.json (la riga di shops, tutte le colonne in
// ordine di attnum; il JSON è un array con un oggetto, come le tabelle); membri.csv e membri.json (name, email, role,
// status di ogni membership del negozio, anche disattivata, unita a "user"); tabelle/<t>.csv e tabelle/<t>.json per
// ogni tabella di public con shop_id e RLS (colonne in ordine di attnum meno quelle di redact.ts), solo le righe del
// negozio; file/<percorso> per ogni file corrente sotto shops/<id>/ tranne shops/<id>/exports/. CSV con le intestazioni
// uguali ai nomi delle colonne, separatore «,», fine riga «\n», virgolette RFC 4180; JSON array di oggetti. Lo ZIP si
// legge con tests/fixtures/zip.ts, i CSV con il lettore RFC 4180 di questo file. La tabella di prova creata nel test
// (accettazione di OPS-032) la prova exports-tables.test.ts, in una transazione annullata: qui nessuna tabella nuova,
// perché gli altri file controllano il catalogo del database condiviso.
// Il negozio principale ha una riga in ogni tabella di negozio (fixture inerti di src/server/db/isolation/fixtures.ts),
// un invito e un segreto in più con valori riconoscibili, una riga di registro con valori da mettere fra virgolette, e
// file sotto shops/<id>/ (due versioni di un file, uno cancellato con un delete marker, uno binario, un'esportazione
// precedente); un secondo negozio, con le stesse fixture e file suoi, non deve comparire in nessuna voce. Un middleware
// del passo initialize registra i comandi dell'archivio (NEG-008: si legge e si scrive solo sotto shops/<id>/, si
// scrive solo la chiave dell'esportazione) e, nelle prove che lo chiedono, cancella il negozio prima di chiudere il
// caricamento o rifiuta ogni comando. Negozi, utenti e file hanno id casuali e si tolgono alla fine. Il lavoro, la
// tabella exports e i permessi nascono in fase codice: finché mancano, le prove falliscono.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const DAY_MS = 86_400_000;
const WRITE_COMMANDS: ReadonlySet<string> = new Set([
  'PutObjectCommand',
  'CreateMultipartUploadCommand',
  'UploadPartCommand',
  'CompleteMultipartUploadCommand',
  'CopyObjectCommand',
]);

/** I negozi creati da questo file (cancellati alla fine, anche quelli con le fixture di sdi_invoices). */
const shopIds: string[] = [];
const userIds: string[] = [];
const prefixes: string[] = [];
const clients: S3Client[] = [];

// --- Lavoro, boss e archivio ---

function fakeBoss() {
  return {
    send: vi.fn<(name: string, data: object, options: { deleteAfterSeconds: number }) => Promise<string | null>>(
      async () => 'id-del-lavoro',
    ),
  };
}

type Boss = ReturnType<typeof fakeBoss>;

interface StorageCall {
  name: string;
  key: string | undefined;
  prefix: string | undefined;
}

/**
 * L'archivio del worker (createStorage sulle variabili S3_*), con un middleware che registra ogni comando e, se dato,
 * chiama `hook` prima di mandarlo (un errore di `hook` diventa l'errore del comando).
 */
function recordingStorage(hook?: (call: StorageCall) => Promise<void> | void) {
  const storage = testStorage();
  clients.push(storage.client);
  const calls: StorageCall[] = [];
  storage.client.middlewareStack.add(
    (next, context) => async (args) => {
      const input = args.input as { Key?: string; Prefix?: string };
      const call = { name: context.commandName ?? 'sconosciuto', key: input.Key, prefix: input.Prefix };
      calls.push(call);
      if (hook !== undefined) await hook(call);
      return next(args);
    },
    { step: 'initialize', name: 'opsT08BuildLog' },
  );
  return { storage, calls };
}

const writesOf = (calls: readonly StorageCall[]) => calls.filter((call) => WRITE_COMMANDS.has(call.name));

/** L'errore con cui il lavoro termina (il test fallisce se finisce bene). */
async function rejection(run: Promise<unknown>): Promise<Error> {
  const outcome = await run.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(outcome, 'il lavoro termina con errore').toBeInstanceOf(Error);
  return outcome as Error;
}

// --- Archivio: controlli e pulizia con un client indipendente ---

let raw: S3Client | undefined;

function rawS3(): { client: S3Client; bucket: string } {
  const env = s3Env();
  raw ??= new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return { client: raw, bucket: env.S3_BUCKET };
}

/** Le chiavi di tutte le versioni e di tutti i delete marker sotto il prefisso (tutte le pagine). */
async function listVersions(prefix: string): Promise<{ versions: string[]; deleteMarkers: string[] }> {
  const { client, bucket } = rawS3();
  const versions: string[] = [];
  const deleteMarkers: string[] = [];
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
    versions.push(...(output.Versions ?? []).map((entry) => entry.Key ?? ''));
    deleteMarkers.push(...(output.DeleteMarkers ?? []).map((entry) => entry.Key ?? ''));
    if (output.IsTruncated !== true) return { versions: versions.sort(), deleteMarkers: deleteMarkers.sort() };
    keyMarker = output.NextKeyMarker;
    versionIdMarker = output.NextVersionIdMarker;
  }
  throw new Error('ListObjectVersions non finisce: i marcatori delle pagine si ripetono.');
}

/** Toglie ogni versione e ogni delete marker sotto il prefisso (pulizia, mai fuori dal prefisso). */
async function removeAllVersions(prefix: string): Promise<void> {
  const { client, bucket } = rawS3();
  for (let round = 0; round < 50; round += 1) {
    const page = await client.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: prefix }));
    const entries = [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])].filter(
      (entry) => entry.Key?.startsWith(prefix) === true && (entry.VersionId ?? '') !== '',
    );
    if (entries.length === 0) return;
    for (const entry of entries) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: entry.Key, VersionId: entry.VersionId }));
    }
  }
  throw new Error('Pulizia dei file di prova non finita.');
}

/** DeleteObject senza VersionId: nel bucket versionato lascia un delete marker. */
async function removeLatest(key: string): Promise<void> {
  const { client, bucket } = rawS3();
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

// --- Negozi, membri e righe ---

interface ShopInfo {
  id: string;
  subdomain: string;
  name: string;
  /** L'utente della fixture di memberships. */
  userId: string;
}

/** Un negozio con una riga in ogni tabella di negozio (fixture inerti), sottodominio e utente casuali. */
async function fixtureShop(label: string): Promise<ShopInfo> {
  const suffix = randomBytes(4).toString('hex');
  const name = `Negozio ${label} OPS-T08 ${suffix}`;
  const shop = await createFixtureShop(owner(), {
    subdomain: `ops-t08-${label}-${suffix}`,
    name,
    userId: `prova-ops-t08-${label}-${suffix}`,
  });
  shopIds.push(shop.id);
  userIds.push(shop.userId);
  prefixes.push(`shops/${shop.id}/`);
  for (const fixture of Object.values(SHOP_DATA_FIXTURES)) await fixture(owner(), shop);
  return { id: shop.id, subdomain: shop.subdomain, name, userId: shop.userId };
}

/** Un negozio di prova semplice (createTestShop), senza righe nelle tabelle di negozio. */
async function simpleShop(label: string): Promise<TestShop> {
  const shop = await createTestShop(owner(), label);
  shopIds.push(shop.id);
  prefixes.push(`shops/${shop.id}/`);
  return shop;
}

/** Un membro del negozio con il ruolo dato; restituisce l'utente e l'id della membership. */
async function member(
  shopId: string,
  label: string,
  role: 'owner' | 'manager' | 'accountant',
  options: { active?: boolean } = {},
): Promise<{ user: TestUser; membershipId: string }> {
  const user = await createTestUser(owner(), label);
  userIds.push(user.id);
  const membershipId =
    role === 'owner' && options.active !== false
      ? await addShopOwner(owner(), shopId, user.id)
      : await addShopMember(owner(), shopId, user.id, role, options);
  return { user, membershipId };
}

async function exportRow(shopId: string, requestedBy: string, status: ExportStatus = 'queued'): Promise<ExportRow> {
  return insertExport(owner(), { shopId, requestedBy, status });
}

/** Cancella il negozio con il proprietario, senza aspettare all'infinito un lucchetto. */
async function deleteShopNow(shopId: string): Promise<void> {
  await committed(owner(), {}, async (client) => {
    await client.query("SET LOCAL lock_timeout = '10s'");
    const result = await client.query('DELETE FROM public.shops WHERE id = $1::uuid', [shopId]);
    expect(result.rowCount, 'il negozio cancellato durante la costruzione').toBe(1);
  });
}

// --- Catalogo atteso (interrogazione indipendente dal codice in prova) ---

/** Le tabelle di public con shop_id e RLS, con le colonne esportabili in ordine di attnum, per nome. */
async function expectedTables(): Promise<Map<string, string[]>> {
  const result = await owner().query<{ name: string; columns: string[] }>(
    `SELECT c.relname::text AS name,
            array_agg(a.attname::text ORDER BY a.attnum) AS columns
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity
        AND EXISTS (SELECT 1 FROM pg_attribute s
                     WHERE s.attrelid = c.oid AND s.attname = 'shop_id' AND s.attnum > 0 AND NOT s.attisdropped)
      GROUP BY c.relname
      ORDER BY c.relname`,
  );
  return new Map(result.rows.map((row) => [row.name, exportableColumns(row.name, row.columns)]));
}

/** Le colonne non cancellate di public.shops in ordine di attnum. */
async function shopColumns(): Promise<string[]> {
  const result = await owner().query<{ name: string }>(
    `SELECT a.attname::text AS name FROM pg_attribute a
      WHERE a.attrelid = 'public.shops'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attnum`,
  );
  return result.rows.map((row) => row.name);
}

async function rowCount(table: string, shopId: string): Promise<number> {
  const result = await owner().query<{ count: number }>(
    `SELECT count(*)::int AS count FROM public."${table.replaceAll('"', '""')}" WHERE shop_id = $1::uuid`,
    [shopId],
  );
  return result.rows[0]?.count ?? -1;
}

// --- Lettura dello ZIP e dei CSV ---

/** La voce dello ZIP, o un errore che la nomina. */
function entry(zip: Map<string, Buffer>, name: string): Buffer {
  const data = zip.get(name);
  if (data === undefined) throw new Error(`Manca la voce ${name} nello ZIP.`);
  return data;
}

function jsonEntry(zip: Map<string, Buffer>, name: string): Record<string, unknown>[] {
  const parsed: unknown = JSON.parse(entry(zip, name).toString('utf8'));
  expect(Array.isArray(parsed), `${name}: un array JSON`).toBe(true);
  return parsed as Record<string, unknown>[];
}

/**
 * Un CSV letto secondo RFC 4180: separatore «,», fine riga «\n» (anche «\r\n»), campi fra virgolette con le virgolette
 * raddoppiate. Un BOM iniziale si salta. Virgolette dentro un campo senza virgolette, o testo dopo le virgolette di
 * chiusura, sono un errore. La riga vuota finale non conta.
 */
function parseCsv(input: string): string[][] {
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let fieldStart = true;
  let inQuotes = false;
  let afterQuotes = false;
  const endField = () => {
    record.push(field);
    field = '';
    fieldStart = true;
    afterQuotes = false;
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (inQuotes) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        inQuotes = false;
        afterQuotes = true;
      }
      continue;
    }
    if (char === ',') {
      endField();
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      endField();
      records.push(record);
      record = [];
    } else if (afterQuotes) {
      throw new Error('CSV non valido: testo dopo le virgolette di chiusura di un campo.');
    } else if (char === '"') {
      if (!fieldStart) throw new Error('CSV non valido: virgolette dentro un campo senza virgolette.');
      inQuotes = true;
      fieldStart = false;
    } else {
      field += char;
      fieldStart = false;
    }
  }
  if (inQuotes) throw new Error('CSV non valido: virgolette non chiuse.');
  if (!fieldStart || afterQuotes || record.length > 0) {
    endField();
    records.push(record);
  }
  return records;
}

function csvEntry(zip: Map<string, Buffer>, name: string): string[][] {
  return parseCsv(entry(zip, name).toString('utf8'));
}

/** Il campo della colonna nella riga del CSV. */
function csvField(header: readonly string[], record: readonly string[], column: string): string | undefined {
  const index = header.indexOf(column);
  return index < 0 ? undefined : record[index];
}

// --- Preparazione e pulizia ---

beforeAll(async () => {
  const result = await getPool().query<{ current_user: string }>('SELECT current_user');
  expect(result.rows[0]?.current_user, 'il lavoro usa il pool del worker').toBe('app_worker');
});

afterAll(async () => {
  try {
    // Le righe delle tabelle di negozio seguono la riga di shops; i negozi con le fixture di sdi_invoices si cancellano
    // con purge_shop (deleteTestShops), che toglie anche gli utenti rimasti senza negozi; poi gli altri utenti.
    await deleteTestShops(owner(), shopIds);
    await deleteTestUsers(owner(), userIds);
    const results = await Promise.allSettled(prefixes.map((prefix) => removeAllVersions(prefix)));
    const failed = results.filter((result) => result.status === 'rejected').length;
    if (failed > 0) throw new Error(`Pulizia dei file di prova non riuscita per ${failed} prefissi.`);
  } finally {
    for (const client of clients) client.destroy();
    raw?.destroy();
    closeInvoiceFilesClient();
    await closeDb();
    await closeRolePools();
  }
});

// --- Il negozio completo ---

describe('lavoro exports.build: il contenuto dello ZIP (OPS-030, OPS-032, NEG-008, NEG-014)', () => {
  let shop: ShopInfo;
  let other: ShopInfo;
  let owner1: TestUser;
  let accountant: TestUser;
  let inactive: TestUser;
  let otherOwner: TestUser;
  let row: ExportRow;
  let key: string;
  let result: Awaited<ReturnType<typeof exportsBuildJob>>;
  let boss: Boss;
  /**
   * Le chiamate di boss.send fatte dal lavoro nel beforeAll, copiate subito: Vitest 5 azzera le chiamate dei mock prima
   * di ogni prova (clearMocks, vero per impostazione), quindi nella prova boss.send.mock.calls sarebbe sempre vuoto.
   */
  let sendCalls: Boss['send']['mock']['calls'];
  let calls: StorageCall[];
  let object: { body: Buffer; contentType: string | null };
  let zip: Map<string, Buffer>;
  let tokenHash: string;
  let ciphertext: Buffer;
  let logo: Buffer;
  const otherMarker = `contenuto del negozio B ${randomUUID()}`;
  const AUDIT_ACTION = `prova_ops_t08_csv_${RUN}`;
  const AUDIT_OBJECT_ID = 'riga, con "virgolette"';
  const AUDIT_USER_AGENT = 'Browser, "di prova"\nseconda riga';
  const AUDIT_AFTER = {
    nota: 'testo con , e "virgolette"\ne a capo',
    numero: 12.5,
    lista: [1, 'due', null],
    vuoto: null,
    annidato: { chiave: 'valore' },
  };

  beforeAll(async () => {
    shop = await fixtureShop('a');
    other = await fixtureShop('b');
    owner1 = (await member(shop.id, 'tit-a', 'owner')).user;
    accountant = (await member(shop.id, 'cont-a', 'accountant')).user;
    inactive = (await member(shop.id, 'spento-a', 'manager', { active: false })).user;
    otherOwner = (await member(other.id, 'tit-b', 'owner')).user;

    // Un invito e un segreto riconoscibili: l'hash del token e il testo cifrato non devono comparire.
    tokenHash = randomBytes(32).toString('hex');
    await owner().query(
      `INSERT INTO public.invitations (shop_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1::uuid, $2, 'accountant', $3, $4, now() + interval '7 days')`,
      [shop.id, `invitato-ops-t08-${RUN}@prove.invalid`, tokenHash, owner1.id],
    );
    ciphertext = randomBytes(48);
    await owner().query(
      `INSERT INTO public.shop_secrets (shop_id, name, ciphertext) VALUES ($1::uuid, 'prova_ops_t08', $2)`,
      [shop.id, ciphertext],
    );
    // Una riga di registro con valori da mettere fra virgolette nel CSV, jsonb, IP e browser.
    await owner().query(
      `INSERT INTO public.audit_log (shop_id, actor_type, actor_user_id, action, object_type, object_id, after, ip,
                                     user_agent)
       VALUES ($1::uuid, 'user', $2, $3, 'prova', $4, $5::jsonb, '203.0.113.7', $6)`,
      [shop.id, owner1.id, AUDIT_ACTION, AUDIT_OBJECT_ID, JSON.stringify(AUDIT_AFTER), AUDIT_USER_AGENT],
    );

    // I file del negozio: due versioni del listino, un file cancellato (delete marker), un file binario e
    // un'esportazione precedente; e un file dell'altro negozio.
    const prefix = `shops/${shop.id}/`;
    await writeObject(`${prefix}documenti/listino.txt`, 'prima versione del listino', 'text/plain');
    await writeObject(`${prefix}documenti/listino.txt`, 'seconda versione del listino', 'text/plain');
    await writeObject(`${prefix}documenti/vecchio.txt`, 'file poi cancellato', 'text/plain');
    await removeLatest(`${prefix}documenti/vecchio.txt`);
    logo = randomBytes(70_000);
    await writeObject(`${prefix}foto/logo.bin`, logo.toString('latin1'), 'application/octet-stream');
    await writeObject(`${prefix}exports/${randomUUID()}.zip`, 'esportazione precedente', 'application/zip');
    await writeObject(`shops/${other.id}/documenti/listino.txt`, otherMarker, 'text/plain');

    row = await exportRow(shop.id, owner1.id);
    key = exportKey(shop.id, row.id);
    boss = fakeBoss();
    const recorded = recordingStorage();
    calls = recorded.calls;

    result = await exportsBuildJob(
      { exportId: row.id, shopId: shop.id },
      { boss, lastAttempt: false, storage: recorded.storage },
    );
    sendCalls = [...boss.send.mock.calls];

    const stored = await readObject(key);
    if (stored === null) throw new Error('Nessun oggetto sotto la chiave dell’esportazione.');
    object = stored;
    zip = readZip(stored.body);
  });

  it('OPS-030 OPS-031: il lavoro restituisce { outcome: ready, sizeBytes } e la riga diventa ready con object_key, size_bytes uguale alla dimensione dell’oggetto (application/zip) ed expires_at = created_at + 7 giorni', async () => {
    expect(result).toEqual({ outcome: 'ready', sizeBytes: object.body.length });
    expect(object.contentType).toBe('application/zip');
    expect(await exportOf(owner(), row.id)).toEqual({
      ...row,
      status: 'ready',
      objectKey: key,
      sizeBytes: object.body.length,
      expiresAt: new Date(row.createdAt.getTime() + 7 * DAY_MS),
    });
  });

  it('OPS-030: parte l’email export-ready al titolare che l’ha chiesta, con il nome del negozio, il link <app>/n/<slug>/esporta e la scadenza in ISO; a nessun altro', async () => {
    const after = await exportOf(owner(), row.id);
    expect(sendCalls).toEqual([
      [
        'email.send',
        {
          to: owner1.email,
          template: 'export-ready',
          data: {
            shopName: shop.name,
            exportsUrl: `http://${APP_HOST}/n/${shop.subdomain}/esporta`,
            expiresAt: after?.expiresAt?.toISOString(),
          },
        },
        { deleteAfterSeconds: 3600 },
      ],
    ]);
  });

  it('OPS-030 OPS-032: le voci dello ZIP sono esattamente LEGGIMI.txt, negozio.csv/.json, membri.csv/.json, tabelle/<t>.csv/.json per ogni tabella di public con shop_id e RLS (exports sì, shops no) e file/<percorso> per i file correnti del negozio', async () => {
    const tables = await expectedTables();
    expect([...tables.keys()]).toEqual(
      expect.arrayContaining(['audit_log', 'exports', 'invitations', 'memberships', 'shop_secrets']),
    );
    const expected = [
      'LEGGIMI.txt',
      'negozio.csv',
      'negozio.json',
      'membri.csv',
      'membri.json',
      ...[...tables.keys()].flatMap((table) => [`tabelle/${table}.csv`, `tabelle/${table}.json`]),
      'file/documenti/listino.txt',
      'file/foto/logo.bin',
    ].sort();
    const names = [...zip.keys()].filter((name) => !name.endsWith('/')).sort();
    expect(names).toEqual(expected);
    expect(names).not.toContain('tabelle/shops.csv');

    const readme = entry(zip, 'LEGGIMI.txt').toString('utf8');
    expect(readme.trim().length).toBeGreaterThan(0);
    expect(readme).toMatch(/CSV/);
    expect(readme).toMatch(/JSON/);
  });

  it('OPS-032: negozio.csv e negozio.json hanno la riga di shops del negozio, con tutte le colonne in ordine di attnum; il JSON è un array con un solo oggetto', async () => {
    const columns = await shopColumns();
    const json = jsonEntry(zip, 'negozio.json');
    expect(json).toHaveLength(1);
    expect(Object.keys(json[0]!)).toEqual(columns);
    expect(json[0]).toMatchObject({ id: shop.id, name: shop.name, subdomain: shop.subdomain });

    const csv = csvEntry(zip, 'negozio.csv');
    expect(csv).toHaveLength(2);
    expect(csv[0]).toEqual(columns);
    expect(csvField(csv[0]!, csv[1]!, 'id')).toBe(shop.id);
    expect(csvField(csv[0]!, csv[1]!, 'name')).toBe(shop.name);
    expect(csvField(csv[0]!, csv[1]!, 'subdomain')).toBe(shop.subdomain);
  });

  it('OPS-030 OPS-032: membri.csv e membri.json hanno name, email, role e status di ogni membership del negozio (anche quella disattivata), nessuna dell’altro negozio; lo stato distingue attivi e disattivati', async () => {
    const expected = await owner().query<{ name: string; email: string; role: string }>(
      `SELECT u."name" AS name, u."email" AS email, m.role
         FROM public.memberships m JOIN public."user" u ON u."id" = m.user_id
        WHERE m.shop_id = $1::uuid`,
      [shop.id],
    );
    expect(expected.rows.length, 'fixture, titolare, contabile e disattivato').toBe(4);
    const sortedByEmail = <T extends { email: unknown }>(items: readonly T[]): T[] =>
      [...items].sort((a, b) => (String(a.email) < String(b.email) ? -1 : 1));

    const json = jsonEntry(zip, 'membri.json');
    for (const item of json) expect(Object.keys(item)).toEqual(['name', 'email', 'role', 'status']);
    expect(sortedByEmail(json.map(({ name, email, role }) => ({ name, email, role })))).toEqual(
      sortedByEmail(expected.rows),
    );
    const statusOf = (user: TestUser) => json.find((item) => item.email === user.email)?.status;
    expect(statusOf(owner1)).toEqual(statusOf(accountant));
    expect(statusOf(inactive)).not.toEqual(statusOf(owner1));
    expect(json.some((item) => item.email === otherOwner.email)).toBe(false);

    const csv = csvEntry(zip, 'membri.csv');
    expect(csv[0]).toEqual(['name', 'email', 'role', 'status']);
    expect(
      csv
        .slice(1)
        .map((record) => record[1])
        .sort(),
    ).toEqual(expected.rows.map((item) => item.email).sort());
  });

  it('OPS-032: per ogni tabella il CSV ha le intestazioni uguali alle colonne (attnum, meno quelle di redact.ts) e il JSON è un array di oggetti con le stesse chiavi; ci sono tutte e sole le righe del negozio, con il filtro su shop_id', async () => {
    const tables = await expectedTables();
    for (const [table, columns] of tables) {
      const count = await rowCount(table, shop.id);
      const json = jsonEntry(zip, `tabelle/${table}.json`);
      expect(json, `${table}: tutte le righe del negozio`).toHaveLength(count);
      for (const item of json) {
        expect(Object.keys(item), `${table}: chiavi del JSON`).toEqual(columns);
        expect(item.shop_id, `${table}: solo righe del negozio`).toBe(shop.id);
      }
      const csv = csvEntry(zip, `tabelle/${table}.csv`);
      expect(csv[0], `${table}: intestazioni del CSV`).toEqual(columns);
      expect(csv.length - 1, `${table}: righe del CSV`).toBe(count);
      for (const record of csv.slice(1)) {
        expect(record, `${table}: campi di ogni riga`).toHaveLength(columns.length);
        expect(csvField(columns, record, 'shop_id')).toBe(shop.id);
      }
    }
    // Le fixture scrivono almeno una riga in ogni tabella di negozio che c'era prima di OPS-T08.
    for (const table of Object.keys(SHOP_DATA_FIXTURES)) {
      expect(jsonEntry(zip, `tabelle/${table}.json`).length, `${table}: la riga della fixture`).toBeGreaterThan(0);
    }
    expect(
      jsonEntry(zip, 'tabelle/exports.json').some((item) => item.id === row.id),
      'la riga dell’esportazione stessa',
    ).toBe(true);
  });

  it('OPS-032: i valori: jsonb resta un oggetto nel JSON ed è testo JSON nel CSV; virgole, virgolette e a capo sono fra virgolette nel CSV; le date sono ISO; IP e browser del registro ci sono', async () => {
    const json = jsonEntry(zip, 'tabelle/audit_log.json').filter((item) => item.action === AUDIT_ACTION);
    expect(json).toHaveLength(1);
    const audit = json[0]!;
    expect(audit.after).toEqual(AUDIT_AFTER);
    expect(audit.object_id).toBe(AUDIT_OBJECT_ID);
    expect(audit.user_agent).toBe(AUDIT_USER_AGENT);
    expect(audit.ip).toBe('203.0.113.7');
    expect(audit.before).toBeNull();
    expect(audit.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    const csv = csvEntry(zip, 'tabelle/audit_log.csv');
    const header = csv[0]!;
    const records = csv.slice(1).filter((record) => csvField(header, record, 'action') === AUDIT_ACTION);
    expect(records).toHaveLength(1);
    const record = records[0]!;
    expect(JSON.parse(csvField(header, record, 'after') ?? 'null')).toEqual(AUDIT_AFTER);
    expect(csvField(header, record, 'object_id')).toBe(AUDIT_OBJECT_ID);
    expect(csvField(header, record, 'user_agent')).toBe(AUDIT_USER_AGENT);
    expect(csvField(header, record, 'before'), 'null è un campo vuoto').toBe('');
    expect(csvField(header, record, 'created_at')).toBe(audit.created_at);
  });

  it('OPS-032 NEG-014: niente token_hash né ciphertext: le colonne mancano da CSV e JSON, e gli hash dei token e il testo cifrato non compaiono in nessuna voce dello ZIP', async () => {
    expect(csvEntry(zip, 'tabelle/invitations.csv')[0]).not.toContain('token_hash');
    expect(csvEntry(zip, 'tabelle/shop_secrets.csv')[0]).not.toContain('ciphertext');
    for (const item of jsonEntry(zip, 'tabelle/invitations.json')) expect(item).not.toHaveProperty('token_hash');
    for (const item of jsonEntry(zip, 'tabelle/shop_secrets.json')) expect(item).not.toHaveProperty('ciphertext');
    expect(
      jsonEntry(zip, 'tabelle/shop_secrets.json').some((item) => item.name === 'prova_ops_t08'),
      'la riga del segreto c’è, senza il testo cifrato',
    ).toBe(true);

    const hashes = await owner().query<{ token_hash: string }>(
      'SELECT token_hash FROM public.invitations WHERE shop_id = $1::uuid',
      [shop.id],
    );
    expect(hashes.rows.map((item) => item.token_hash)).toContain(tokenHash);
    const forbidden = [
      ...hashes.rows.map((item) => item.token_hash),
      ciphertext.toString('hex'),
      ciphertext.toString('base64'),
      ciphertext.toString('base64url'),
    ];
    for (const [name, data] of zip) {
      const text = data.toString('latin1');
      for (const value of forbidden) expect(text.includes(value), `${name} contiene un segreto`).toBe(false);
    }
  });

  it('OPS-030 NEG-008: i file correnti del negozio sono in file/<percorso> con il contenuto della versione corrente (anche binario); il file cancellato e le esportazioni precedenti no; niente dell’altro negozio in nessuna voce', async () => {
    expect(entry(zip, 'file/documenti/listino.txt').toString('utf8')).toBe('seconda versione del listino');
    expect(entry(zip, 'file/foto/logo.bin').equals(logo)).toBe(true);
    expect(zip.has('file/documenti/vecchio.txt')).toBe(false);
    expect([...zip.keys()].filter((name) => name.startsWith('file/exports/'))).toEqual([]);

    const otherHashes = await owner().query<{ token_hash: string }>(
      'SELECT token_hash FROM public.invitations WHERE shop_id = $1::uuid',
      [other.id],
    );
    const foreign = [
      other.id,
      other.subdomain,
      other.name,
      other.userId,
      otherOwner.id,
      otherOwner.email,
      otherMarker,
      ...otherHashes.rows.map((item) => item.token_hash),
    ];
    for (const [name, data] of zip) {
      const text = data.toString('latin1');
      for (const value of foreign) expect(text.includes(value), `${name} contiene dati dell’altro negozio`).toBe(false);
    }
  });

  it('NEG-008: il lavoro legge e scrive l’archivio solo sotto shops/<id>/ del negozio, e scrive solo la chiave dell’esportazione', () => {
    const prefix = `shops/${shop.id}/`;
    for (const call of calls) {
      if (call.key !== undefined) expect(call.key.startsWith(prefix), `${call.name}: chiave del negozio`).toBe(true);
      if (call.prefix !== undefined) {
        expect(call.prefix.startsWith(prefix), `${call.name}: prefisso del negozio`).toBe(true);
      }
    }
    const writes = writesOf(calls);
    expect(writes.length, 'il caricamento dello ZIP').toBeGreaterThan(0);
    expect(writes.filter((call) => call.key !== key)).toEqual([]);
  });
});

// --- Richiedente, stati della riga, negozio cancellato, errori ---

describe('lavoro exports.build: richiedente, stati della riga e negozio (OPS-030)', () => {
  it('OPS-030: per un contabile che l’ha chiesta, con l’archivio del processo (variabili S3_*) e il dominio dato, la riga diventa ready e parte export-ready con il link https://app.<dominio>/n/<slug>/esporta', async () => {
    const shop = await simpleShop('cont');
    const { user } = await member(shop.id, 'cont-r', 'accountant');
    const row = await exportRow(shop.id, user.id);
    const boss = fakeBoss();

    const result = await exportsBuildJob(
      { exportId: row.id, shopId: shop.id },
      { boss, lastAttempt: false, publicBaseDomain: 'esempio.it' },
    );

    const stored = await readObject(exportKey(shop.id, row.id));
    expect(stored).not.toBeNull();
    expect(result).toEqual({ outcome: 'ready', sizeBytes: stored!.body.length });
    const after = await exportOf(owner(), row.id);
    expect(after?.status).toBe('ready');
    expect(readZip(stored!.body).has('LEGGIMI.txt')).toBe(true);
    expect(boss.send.mock.calls).toEqual([
      [
        'email.send',
        {
          to: user.email,
          template: 'export-ready',
          data: {
            shopName: shop.name,
            exportsUrl: `https://app.esempio.it/n/${shop.subdomain}/esporta`,
            expiresAt: after?.expiresAt?.toISOString(),
          },
        },
        { deleteAfterSeconds: 3600 },
      ],
    ]);
  });

  // Piano rivisto di OPS-T08 dopo la prima revisione (08, 22/12/2026, R2): per un negozio chiuso (non di prova)
  // l'email porta anche purgeAt, le 3:00 di Roma del giorno più vicino in cui il negozio può essere cancellato, con la
  // regola di shops_to_purge: il più tardo fra il giorno di chiusura + closedRetentionDays + 1 e il giorno dell'avviso
  // (oggi, se non è ancora partito) + PURGE_NOTICE_DAYS, in giorni di Roma. Il modello decide se usarla (purgeAt prima
  // della scadenza); il lavoro la passa sempre. Per un negozio aperto la chiave manca (prova del contabile, qui sopra).
  // Seconda revisione, punti 1 e 2: purgeAt non è mai prima del prossimo giro di shops.purge (oggi alle 3:00 di Roma
  // se non sono ancora passate, altrimenti domani), per un negozio la cui cancellazione è stata rinviata (il giorno
  // della cancellazione è ieri), e un caso in cui vince il giorno dell'avviso (chiuso da 40 giorni, avviso ieri).
  it.each([
    ['chiuso da 29 giorni, avviso partito ieri', "now() - interval '29 days'", 1],
    ['chiuso adesso, avviso non ancora partito', 'now()', null],
    ['chiuso da 40 giorni, avviso partito ieri (vince l’avviso)', "now() - interval '40 days'", 1],
    ['chiuso da 40 giorni, avviso di 4 giorni fa (cancellazione rinviata)', "now() - interval '40 days'", 4],
  ] as const)(
    'OPS-031 BIL-013: per un negozio %s l’email export-ready porta anche purgeAt, le 3:00 di Roma del giorno più vicino della cancellazione',
    async (_label, closedAt, noticeRomeDaysAgo) => {
      const shop = await simpleShop('chiuso');
      const { user } = await member(shop.id, 'chiuso-tit', 'owner');
      await owner().query(
        `UPDATE public.shops
            SET status = 'closed', closed_at = ${closedAt}, status_changed_at = ${closedAt},
                purge_notice_sent_at = CASE WHEN $2::int IS NULL THEN NULL ELSE
                  ((((now() AT TIME ZONE 'Europe/Rome')::date - $2::int)::timestamp + interval '12 hours')
                    AT TIME ZONE 'Europe/Rome') END
          WHERE id = $1::uuid`,
        [shop.id, noticeRomeDaysAgo],
      );
      const expected = await owner().query<{ purge_at: Date }>(
        `SELECT ((GREATEST((closed_at AT TIME ZONE 'Europe/Rome')::date + $2::int + 1,
                           (coalesce(purge_notice_sent_at, now()) AT TIME ZONE 'Europe/Rome')::date + $3::int,
                           CASE WHEN now() < (((now() AT TIME ZONE 'Europe/Rome')::date::timestamp + interval '3 hours')
                                              AT TIME ZONE 'Europe/Rome')
                                THEN (now() AT TIME ZONE 'Europe/Rome')::date
                                ELSE (now() AT TIME ZONE 'Europe/Rome')::date + 1 END)::timestamp
                  + interval '3 hours') AT TIME ZONE 'Europe/Rome') AS purge_at
           FROM public.shops WHERE id = $1::uuid`,
        [shop.id, platform.closedRetentionDays, PURGE_NOTICE_DAYS],
      );
      const purgeAt = expected.rows[0]!.purge_at;
      // Mai nel passato, qualunque sia il caso.
      expect(purgeAt.getTime(), 'purgeAt atteso nel futuro').toBeGreaterThan(Date.now());
      const row = await exportRow(shop.id, user.id);
      const boss = fakeBoss();

      const result = await exportsBuildJob(
        { exportId: row.id, shopId: shop.id },
        { boss, lastAttempt: false, publicBaseDomain: 'esempio.it' },
      );

      expect(result).toMatchObject({ outcome: 'ready' });
      const after = await exportOf(owner(), row.id);
      expect(boss.send.mock.calls).toEqual([
        [
          'email.send',
          {
            to: user.email,
            template: 'export-ready',
            data: {
              shopName: shop.name,
              exportsUrl: `https://app.esempio.it/n/${shop.subdomain}/esporta`,
              expiresAt: after?.expiresAt?.toISOString(),
              purgeAt: purgeAt.toISOString(),
            },
          },
          { deleteAfterSeconds: 3600 },
        ],
      ]);
    },
  );

  it.each([
    ['non è più un membro attivo', { active: false }],
    ['è diventato responsabile', { role: 'manager' as const }],
  ])('OPS-030: se chi l’ha chiesta %s, l’esportazione diventa ready ma nessuna email parte', async (_label, change) => {
    const shop = await simpleShop('senza-email');
    const { user, membershipId } = await member(shop.id, 'tit-cambia', 'owner');
    const row = await exportRow(shop.id, user.id);
    await setMembership(owner(), membershipId, change);
    const boss = fakeBoss();

    const result = await exportsBuildJob({ exportId: row.id, shopId: shop.id }, { boss, lastAttempt: false });

    expect(result).toMatchObject({ outcome: 'ready' });
    expect((await exportOf(owner(), row.id))?.status).toBe('ready');
    expect(boss.send).not.toHaveBeenCalled();
  });

  it('OPS-030: una riga già running (secondo tentativo) si costruisce lo stesso e diventa ready', async () => {
    const shop = await simpleShop('running');
    const { user } = await member(shop.id, 'tit-run', 'owner');
    const row = await exportRow(shop.id, user.id, 'running');
    const boss = fakeBoss();

    const result = await exportsBuildJob({ exportId: row.id, shopId: shop.id }, { boss, lastAttempt: false });

    expect(result).toMatchObject({ outcome: 'ready' });
    expect((await exportOf(owner(), row.id))?.status).toBe('ready');
    expect(await readObject(exportKey(shop.id, row.id))).not.toBeNull();
  });

  it.each(['ready', 'failed', 'expired'] as const)(
    'OPS-030: una riga %s non si tocca: { outcome: skipped }, riga intatta, nessuna scrittura nell’archivio, nessuna email',
    async (status) => {
      const shop = await simpleShop(`skip-${status.slice(0, 3)}`);
      const { user } = await member(shop.id, `tit-${status.slice(0, 3)}`, 'owner');
      const row = await exportRow(shop.id, user.id, status);
      const boss = fakeBoss();
      const { storage, calls } = recordingStorage();

      const result = await exportsBuildJob(
        { exportId: row.id, shopId: shop.id },
        { boss, lastAttempt: false, storage },
      );

      expect(result).toEqual({ outcome: 'skipped' });
      expect(await exportOf(owner(), row.id)).toEqual(row);
      expect(writesOf(calls)).toEqual([]);
      expect(await listVersions(`shops/${shop.id}/`)).toEqual({ versions: [], deleteMarkers: [] });
      expect(boss.send).not.toHaveBeenCalled();
    },
  );

  it('OPS-030: un’esportazione che non esiste dà { outcome: skipped }, senza scritture né email', async () => {
    const shop = await simpleShop('inesistente');
    const boss = fakeBoss();
    const { storage, calls } = recordingStorage();

    const result = await exportsBuildJob(
      { exportId: randomUUID(), shopId: shop.id },
      { boss, lastAttempt: false, storage },
    );

    expect(result).toEqual({ outcome: 'skipped' });
    expect(writesOf(calls)).toEqual([]);
    expect(boss.send).not.toHaveBeenCalled();
  });

  it('OPS-030 NEG-008: l’id di un’esportazione di un altro negozio, con lo shopId sbagliato, dà { outcome: skipped }: la riga resta queued e non si scrive nulla sotto nessuno dei due negozi', async () => {
    const shop = await simpleShop('vero');
    const wrong = await simpleShop('sbagliato');
    const { user } = await member(shop.id, 'tit-vero', 'owner');
    const row = await exportRow(shop.id, user.id);
    const boss = fakeBoss();
    const { storage, calls } = recordingStorage();

    const result = await exportsBuildJob({ exportId: row.id, shopId: wrong.id }, { boss, lastAttempt: false, storage });

    expect(result).toEqual({ outcome: 'skipped' });
    expect(await exportOf(owner(), row.id)).toEqual(row);
    expect(writesOf(calls)).toEqual([]);
    for (const id of [shop.id, wrong.id]) {
      expect(await listVersions(`shops/${id}/`)).toEqual({ versions: [], deleteMarkers: [] });
    }
    expect(boss.send).not.toHaveBeenCalled();
  });

  it('OPS-030: con il negozio cancellato prima della costruzione (la riga segue il negozio) il lavoro dà { outcome: skipped }, senza scritture né email', async () => {
    const shop = await simpleShop('cancellato');
    const { user } = await member(shop.id, 'tit-canc', 'owner');
    const row = await exportRow(shop.id, user.id);
    await deleteShopNow(shop.id);
    const boss = fakeBoss();
    const { storage, calls } = recordingStorage();

    const result = await exportsBuildJob({ exportId: row.id, shopId: shop.id }, { boss, lastAttempt: false, storage });

    expect(result).toEqual({ outcome: 'skipped' });
    expect(writesOf(calls)).toEqual([]);
    expect(await listVersions(`shops/${shop.id}/`)).toEqual({ versions: [], deleteMarkers: [] });
    expect(boss.send).not.toHaveBeenCalled();
  });

  it('OPS-030 NEG-008: con il negozio cancellato durante la costruzione (prima che il caricamento si chiuda) il lavoro dà { outcome: shop_deleted } e nel bucket non resta nessuna versione della chiave né altro sotto shops/<id>/; nessuna email', async () => {
    const shop = await simpleShop('durante');
    const { user } = await member(shop.id, 'tit-dur', 'owner');
    const row = await exportRow(shop.id, user.id);
    const key = exportKey(shop.id, row.id);
    let deleted = false;
    const { storage } = recordingStorage(async (call) => {
      const closesUpload = call.name === 'PutObjectCommand' || call.name === 'CompleteMultipartUploadCommand';
      if (closesUpload && call.key === key && !deleted) {
        deleted = true;
        await deleteShopNow(shop.id);
      }
    });
    const boss = fakeBoss();

    const result = await exportsBuildJob({ exportId: row.id, shopId: shop.id }, { boss, lastAttempt: false, storage });

    expect(deleted, 'il negozio è stato cancellato mentre si chiudeva il caricamento').toBe(true);
    expect(result).toEqual({ outcome: 'shop_deleted' });
    expect(await listVersions(`shops/${shop.id}/`)).toEqual({ versions: [], deleteMarkers: [] });
    expect(await exportOf(owner(), row.id), 'la riga è andata con il negozio').toBeUndefined();
    expect(boss.send).not.toHaveBeenCalled();
  });

  // Terza revisione di OPS-T08, punto 1 (08, 22/12/2026): un tentativo che ha caricato lo ZIP e poi è fallito (la
  // cancellazione dell'oggetto dopo shop_deleted, completeExport, il worker fermato) lascia lo ZIP nell'archivio; se
  // intanto il negozio è stato cancellato, la riga di exports non c'è più e claimExport non la trova. Al ritentativo il
  // lavoro, se il negozio non esiste, cancella tutte le versioni della chiave della sua esportazione (e solo quella),
  // poi dà { outcome: skipped }. Con il negozio ancora presente non cancella nulla: lo ZIP di una riga ready resta.
  it('OPS-030 BIL-013 NEG-008: al ritentativo, con il negozio già cancellato, il lavoro cancella tutte le versioni dello ZIP rimasto da un tentativo precedente e solo quelle: { outcome: skipped }, nessuna email', async () => {
    const shop = await simpleShop('resto');
    const { user } = await member(shop.id, 'tit-resto', 'owner');
    const row = await exportRow(shop.id, user.id, 'running');
    const key = exportKey(shop.id, row.id);
    const other = `shops/${shop.id}/documenti/listino.txt`;
    await writeObject(key, 'zip del primo tentativo', 'application/zip');
    await writeObject(key, 'zip del secondo tentativo', 'application/zip');
    await writeObject(other, 'un file del negozio', 'text/plain');
    await deleteShopNow(shop.id);
    const boss = fakeBoss();
    const { storage, calls } = recordingStorage();

    const result = await exportsBuildJob({ exportId: row.id, shopId: shop.id }, { boss, lastAttempt: false, storage });

    expect(result).toEqual({ outcome: 'skipped' });
    expect(writesOf(calls)).toEqual([]);
    expect(await listVersions(key), 'nessuna versione né delete marker della chiave').toEqual({
      versions: [],
      deleteMarkers: [],
    });
    // Gli altri file del negozio non sono affare di questo lavoro: li cancella shops.purge.
    expect(await listVersions(`shops/${shop.id}/`)).toEqual({ versions: [other], deleteMarkers: [] });
    expect(boss.send).not.toHaveBeenCalled();
  });

  it('OPS-030: con il negozio ancora presente e la riga ready, un lavoro ripetuto dà { outcome: skipped } e lo ZIP della riga resta, con una sola versione', async () => {
    const shop = await simpleShop('ready-resta');
    const { user } = await member(shop.id, 'tit-resta', 'owner');
    const row = await exportRow(shop.id, user.id, 'ready');
    const key = exportKey(shop.id, row.id);
    await writeObject(key, 'zip pronto', 'application/zip');
    const boss = fakeBoss();
    const { storage, calls } = recordingStorage();

    const result = await exportsBuildJob({ exportId: row.id, shopId: shop.id }, { boss, lastAttempt: false, storage });

    expect(result).toEqual({ outcome: 'skipped' });
    expect(writesOf(calls)).toEqual([]);
    expect(await exportOf(owner(), row.id)).toEqual(row);
    expect(await listVersions(`shops/${shop.id}/`)).toEqual({ versions: [key], deleteMarkers: [] });
    expect((await readObject(key))?.body.toString('latin1')).toBe('zip pronto');
    expect(boss.send).not.toHaveBeenCalled();
  });
});

describe('lavoro exports.build: errori (OPS-030, OPS-012)', () => {
  /** Un archivio che rifiuta ogni comando, come un fornitore non raggiungibile. */
  function brokenStorage() {
    return recordingStorage(() => {
      throw Object.assign(new Error('archivio di prova non raggiungibile'), { name: 'ServiceUnavailable' });
    });
  }

  it('OPS-030: con un errore dell’archivio all’ultimo tentativo il lavoro termina con errore, la riga va a failed e parte export-failed a chi l’ha chiesta; il messaggio non ha nome, sottodominio o id del negozio', async () => {
    const shop = await simpleShop('errore-fine');
    const { user } = await member(shop.id, 'tit-err', 'owner');
    const row = await exportRow(shop.id, user.id);
    const boss = fakeBoss();
    const { storage } = brokenStorage();

    const error = await rejection(
      exportsBuildJob({ exportId: row.id, shopId: shop.id }, { boss, lastAttempt: true, storage }),
    );

    expect((await exportOf(owner(), row.id))?.status).toBe('failed');
    expect(boss.send.mock.calls).toEqual([
      [
        'email.send',
        {
          to: user.email,
          template: 'export-failed',
          data: { shopName: shop.name, exportsUrl: `http://${APP_HOST}/n/${shop.subdomain}/esporta` },
        },
        { deleteAfterSeconds: 3600 },
      ],
    ]);
    for (const value of [shop.id, shop.name, shop.subdomain, user.email]) {
      expect(error.message).not.toContain(value);
    }
    expect(await listVersions(`shops/${shop.id}/`)).toEqual({ versions: [], deleteMarkers: [] });
  });

  it('OPS-030: con un errore dell’archivio prima dell’ultimo tentativo il lavoro termina con errore, la riga resta running (pg-boss riprova) e nessuna email parte; il messaggio non ha nome, sottodominio o id del negozio', async () => {
    const shop = await simpleShop('errore-ripr');
    const { user } = await member(shop.id, 'tit-rip', 'owner');
    const row = await exportRow(shop.id, user.id);
    const boss = fakeBoss();
    const { storage } = brokenStorage();

    const error = await rejection(
      exportsBuildJob({ exportId: row.id, shopId: shop.id }, { boss, lastAttempt: false, storage }),
    );

    expect((await exportOf(owner(), row.id))?.status).toBe('running');
    expect(boss.send).not.toHaveBeenCalled();
    for (const value of [shop.id, shop.name, shop.subdomain, user.email]) {
      expect(error.message).not.toContain(value);
    }
  });
});

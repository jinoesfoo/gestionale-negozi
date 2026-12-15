import { randomBytes, randomUUID } from 'node:crypto';
import { DeleteObjectCommand, ListObjectVersionsCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Client, DatabaseError, type PoolClient } from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createAdminPurgeTestShopsCommand, type PurgeStripe } from '@/cli/commands/admin-purge-test-shops';
import { type CliIo, runCli } from '@/cli/run';
import { createFixtureShop, type FixtureShop, SHOP_DATA_FIXTURES } from '@/server/db/isolation/fixtures';
import { createOwnerConnection, type OwnerConnection } from '@/server/db/owner-client';
import {
  purgeShopAsOwner,
  requestTestShopPurge,
  type TestShopTarget,
  testShopTargets,
  withdrawTestShopPurgeRequest,
} from '@/server/db/purge-cli';
import { StorageError } from '@/server/storage/delete-all-versions';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import { deleteTestShops } from '../../fixtures/shops';
import { FAILURE_CODE, pgFailure } from '../../fixtures/db-failure';
import { validCliEnv } from '../../fixtures/env';
import { expectLockTimeoutTransaction, recordLockTimeouts } from '../../fixtures/lock-timeouts';
import { backendPid, settle, waitUntilBlocked } from '../../fixtures/pg-locks';
import { resourceMissing, stripeError } from '../../fixtures/stripe-fake';

// Il comando admin:purge-test-shops [--ids <id,…>] sul database dei test e sull'emulatore S3 (05, riga di BIL-T09:
// «admin:purge-test-shops --ids cancella solo i negozi indicati e solo se is_test»; BIL-013; note del piano di
// BIL-T09, decisioni 5, 6, 7, 11, 13 e 14, e note della fase codice, con R3-1 e R3-2; 02 §Funzioni di piattaforma,
// purge_shop; 08 OPS-020 per le righe di piattaforma). Il comando si esegue nello stesso processo con runCli e
// l'ambiente del CLI (credenziali del proprietario del database dei test, variabili S3_* di .env.test,
// STRIPE_SECRET_KEY sk_test_ finta), costruito con createAdminPurgeTestShopsCommand({ stripe, deleteFiles }): Stripe è
// sempre finto (la funzione riceve la chiave e restituisce il client; la prova contro la sandbox vera sta in
// purge-test-shops-stripe.test.ts), la cancellazione dei file è quella vera verso il bucket versionato
// dell'emulatore, iniettata solo per simulare un guasto o per far cambiare un negozio da un'altra sessione mentre il
// comando gira. Il contratto provato qui:
// - per ogni negozio is_test indicato, in ordine: purge_requested_at impostato solo se nullo, con la riga di
//   piattaforma test_shop_purge_requested nella stessa transazione (se la riga non si scrive, anche l'UPDATE si
//   annulla); poi il negozio si rilegge e si prosegue solo se è ancora is_test con purge_requested_at: uno cancellato
//   da un'altra sessione dopo la scelta iniziale è «negozio inesistente, non toccato», uno che non è più di prova
//   (anche con la richiesta già fatta, che resta) o la cui richiesta è stata azzerata è saltato con «il negozio è
//   cambiato durante il comando», in tutti e due i casi senza Stripe, file né ritiro della richiesta; se la riga di
//   subscriptions riletta ha stripe_subscription_id (anche uno collegato dopo la scelta iniziale), rilettura su Stripe:
//   canceled o incomplete_expired = niente da annullare, resource_missing = negozio saltato con il suggerimento
//   «billing:reset-customer <id>», un altro errore (anche nel creare il client Stripe) = saltato con un messaggio su
//   Stripe, gli altri stati = subscriptions.cancel e, se fallisce, una nuova rilettura: annullato = si prosegue,
//   resource_missing = saltato con il suggerimento, un altro errore o uno stato rimasto = saltato con un messaggio che
//   dice tutti e due gli esiti; un negozio saltato per Stripe torna con purge_requested_at nullo e la riga
//   test_shop_purge_withdrawn, solo se il comando l'aveva impostato: prima la riga del motivo, poi il ritiro, e un
//   ritiro non riuscito ha una riga sua («la richiesta di cancellazione non è stata ritirata (<codice>)»), con la
//   richiesta che resta senza riga di ritiro; poi tutte le versioni e i delete marker dei file sotto shops/<id>/ (se
//   falliscono il database non si tocca), poi purge_shop: nessuna riga del negozio in shops e in ogni tabella con
//   shop_id (scoperta dal catalogo, come fa purge_shop), gli utenti rimasti senza membership cancellati, la riga di
//   piattaforma shop_purged (attore system, after { isTest, deletedUsers, archivedInvoices: 0 }). Dopo un errore dei
//   file o del database purge_requested_at resta impostato e un nuovo giro cancella il negozio senza una seconda riga
//   di richiesta; un errore di purge_shop (57P01, 55P03) lo dice: «la cancellazione nel database non è riuscita
//   (<codice>); i file sono già stati cancellati»;
// - prima di purge_shop, purgeShopAsOwner ricontrolla nella sua transazione, sotto il blocco della riga del negozio,
//   is_test, purge_requested_at e l'abbonamento letti dal comando prima di Stripe e dei file (R3-2): se dopo i file
//   un'altra sessione ha collegato un abbonamento, tolto is_test o azzerato la richiesta (anche con il negozio chiuso
//   da 400 giorni, oltre la conservazione, che purge_shop altrimenti cancellerebbe), purge_shop non si chiama e il
//   comando salta il negozio con «nel database il negozio è cambiato dopo i controlli», senza ritirare la richiesta.
//   Chiamata direttamente mentre un'altra transazione tiene la riga del negozio (lo schema di
//   tests/fixtures/pg-locks.ts), purgeShopAsOwner aspetta il suo COMMIT e ne vede i cambiamenti: quelli della riga di
//   shops, e anche l'abbonamento che quella transazione ha scritto in subscriptions dopo aver bloccato il negozio, come
//   fa billing_apply_state (in READ COMMITTED un'istruzione che ha aspettato il blocco vede la versione nuova della
//   sola riga bloccata: l'abbonamento va letto dopo il blocco, con un'istruzione a parte);
// - un id senza negozio («negozio inesistente, non toccato») e un negozio che non è is_test («non è un negozio di
//   prova, non toccato») si saltano senza toccarli; un errore del database su un negozio, nella richiesta o nella
//   rilettura, lo salta con «errore del database (<codice>)» senza fermare gli altri (R3-1); uno nella scelta
//   iniziale, prima di ogni negozio, è un errore imprevisto: uscita 1 con la riga «Comando … non riuscito» di runCli,
//   senza riepilogo e senza toccare nulla;
// - un client Stripe per esecuzione, creato solo al primo negozio con un abbonamento e usato anche per l'annullamento e
//   per gli altri negozi (la fabbrica riceve la chiave una volta sola); un archivio dei file per esecuzione, creato al
//   primo negozio che arriva ai file e chiuso alla fine (destroy del suo S3Client), nessuno se nessun negozio ci
//   arriva;
// - le righe dei negozi saltati riportano degli errori solo tipi e codici fatti di lettere, cifre e «_» (tipo e codice
//   di Stripe; per i file e il database passo e codice di StorageError, codice SQLSTATE, oppure code o, se non si può
//   scrivere, nome dell'errore; uno stato di Stripe che non lo è si scrive «non annullato»), mai il loro testo;
// - uscite: 0 tutti cancellati, 2 uso o chiave non validi (nulla toccato), 3 almeno un negozio saltato, 1 errore
//   imprevisto; l'ultima riga è «admin:purge-test-shops: <n> cancellati, <m> saltati.»;
// - testShopTargets, requestTestShopPurge e withdrawTestShopPurgeRequest di src/server/db/purge-cli.ts, con la
//   connessione del proprietario (createOwnerConnection), in sola lettura per la scelta di tutti i negozi di prova;
//   le righe test_shop_purge_requested e test_shop_purge_withdrawn hanno attore system senza utente, oggetto il
//   negozio e before/after con purgeRequestedAt (la richiesta da null al valore scritto, il ritiro dal valore ritirato
//   a null); senza una richiesta da ritirare (negozio di prova senza richiesta, negozio non di prova, id inesistente,
//   secondo ritiro) il ritiro non cambia nulla e non scrive righe; richiesta, ritiro e purgeShopAsOwner aspettano un
//   blocco al più 30 secondi (nota della fase codice: lock_timeout, come admin:grant), letto con SHOW su ogni
//   istruzione da tests/fixtures/lock-timeouts.ts.
// I cambiamenti di un'altra sessione sono transazioni confermate che aspettano un blocco al più 5 secondi (changeShop):
// si fanno dentro la cancellazione dei file iniettata (dopo i file del negozio, o mentre si cancellano quelli di un
// negozio precedente, cioè dopo la scelta iniziale) oppure, fra la richiesta e la rilettura di un negozio, con una spia
// su Client.prototype.query di pg che li esegue subito prima della rilettura. I guasti del database si simulano con una
// spia simile (failFirstQuery), che rifiuta la prima query del comando che corrisponde, senza mandarla, con l'errore di
// PostgreSQL di tests/fixtures/db-failure.ts (57P01) o un 55P03: in una transazione la fa annullare. I client S3 del
// comando si contano con spie su S3Client.prototype.send e destroy, che chiamano il metodo vero. afterEach toglie le
// spie.
// Il database e il bucket sono condivisi con gli altri file, che girano in parallelo, e con lo sviluppo: ogni negozio
// nasce dalle fixture inerti di src/server/db/isolation/fixtures.ts con sottodominio (`bil-t09-<etichetta>-<8 cifre
// esadecimali>`) e utente casuali; il comando riceve sempre --ids con i negozi di questo file (mai senza --ids: la
// scelta «tutti» cancellerebbe i negozi di prova degli altri file); afterAll cancella per id i negozi rimasti, i loro
// utenti, le righe di piattaforma che li hanno come oggetto e i file rimasti sotto i loro prefissi. Due prove di R3-2
// lasciano fino ad afterAll un negozio non di prova chiuso da 400 giorni, come shops-purge-job.test.ts i suoi chiusi
// da 40: shops_to_purge li vedrebbe, ma gli altri file la chiamano solo in transazioni annullate e guardano i loro.

const NAME = 'admin:purge-test-shops';
const TEST_KEY = 'sk_test_' + 'VALORE-PROVA-BILT09';
const LIVE_KEY = 'sk_live_' + 'VALORE-PROVA-BILT09';
const REQUESTED = 'test_shop_purge_requested';
const WITHDRAWN = 'test_shop_purge_withdrawn';
const PURGED = 'shop_purged';
/** Il testo libero degli errori finti con un messaggio: le uscite del comando non lo riportano mai. */
const FREE_TEXT = 'VALORE-LIBERO';
const S3_VARIABLES = ['S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const;
type S3Variable = (typeof S3_VARIABLES)[number];

const owner = () => rolePool('owner');
/** I negozi creati da questo file, gli unici che afterAll cancella. */
const shops: FixtureShop[] = [];
/** Gli id senza negozio passati al comando o alle funzioni: le loro eventuali righe di piattaforma si cancellano. */
const strayIds: string[] = [];
/** I prefissi dei file creati da questo file: afterAll toglie quello che vi resta. */
const prefixes = new Set<string>();
let s3Client: S3Client | undefined;
let ownerConnectionValue: OwnerConnection | undefined;

afterAll(async () => {
  try {
    const ids = shops.map((shop) => shop.id);
    await owner().query('DELETE FROM public.audit_log WHERE shop_id IS NULL AND object_id = ANY($1::text[])', [
      [...ids, ...strayIds],
    ]);
    // Le righe delle tabelle con shop_id seguono il negozio (ON DELETE CASCADE); da BIL-T11 i negozi con righe di
    // sdi_invoices (la fixture accepted) li cancella purge_shop (deleteTestShops); poi gli utenti delle fixture rimasti.
    await deleteTestShops(owner(), ids);
    await owner().query('DELETE FROM public."user" WHERE "id" = ANY($1::text[])', [shops.map((shop) => shop.userId)]);
    for (const prefix of prefixes) await removeAllVersions(prefix);
  } finally {
    s3Client?.destroy();
    await ownerConnectionValue?.close();
    await closeRolePools();
  }
});

afterEach(() => {
  // Anche dopo un test interrotto: nessuna spia su pg.Client.prototype.query resta al test successivo.
  vi.restoreAllMocks();
});

// --- Archivio S3 (emulatore di infra/compose.dev.yml, bucket versionato) ---------------------------------------------

/** Le variabili S3_* di .env.test; un errore nomina la variabile, mai il valore. */
function s3Env(): Record<S3Variable, string> {
  const env = {} as Record<S3Variable, string>;
  for (const name of S3_VARIABLES) {
    const value = process.env[name];
    if (value === undefined || value === '') {
      throw new Error(`Manca ${name} in .env.test: confrontalo con .env.test.example.`);
    }
    env[name] = value;
  }
  return env;
}

/** Il client S3 del test, indipendente dal codice provato: stile path verso l'emulatore, checksum solo se richiesti. */
function s3(): S3Client {
  if (s3Client === undefined) {
    const env = s3Env();
    s3Client = new S3Client({
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION,
      credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }
  return s3Client;
}

const filesPrefix = (shopId: string) => `shops/${shopId}/`;

/** Le versioni e i delete marker sotto il prefisso, come «versione|marker <chiave> <id della versione>», in ordine. */
async function versionsUnder(prefix: string): Promise<string[]> {
  const page = await s3().send(
    new ListObjectVersionsCommand({ Bucket: s3Env().S3_BUCKET, Prefix: prefix, MaxKeys: 1000 }),
  );
  if (page.IsTruncated === true) throw new Error('Troppe versioni sotto il prefisso di un negozio di prova.');
  return [
    ...(page.Versions ?? []).map((entry) => `versione ${entry.Key} ${entry.VersionId}`),
    ...(page.DeleteMarkers ?? []).map((entry) => `marker ${entry.Key} ${entry.VersionId}`),
  ].sort();
}

/**
 * I file di prova del negozio, scritti con l'SDK sotto shops/<id>/: due versioni di documenti/uno.txt e un file di
 * esportazioni/ cancellato senza indicare la versione, che nel bucket versionato lascia la versione e un delete marker.
 */
async function putShopFiles(shopId: string): Promise<void> {
  const bucket = s3Env().S3_BUCKET;
  const prefix = filesPrefix(shopId);
  prefixes.add(prefix);
  await s3().send(new PutObjectCommand({ Bucket: bucket, Key: `${prefix}documenti/uno.txt`, Body: 'prima versione' }));
  await s3().send(
    new PutObjectCommand({ Bucket: bucket, Key: `${prefix}documenti/uno.txt`, Body: 'seconda versione' }),
  );
  await s3().send(new PutObjectCommand({ Bucket: bucket, Key: `${prefix}esportazioni/2026-12.zip`, Body: 'archivio' }));
  await s3().send(new DeleteObjectCommand({ Bucket: bucket, Key: `${prefix}esportazioni/2026-12.zip` }));
}

/** Alla fine: ogni versione e ogni delete marker rimasti sotto il prefisso. */
async function removeAllVersions(prefix: string): Promise<void> {
  const bucket = s3Env().S3_BUCKET;
  const page = await s3().send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: prefix, MaxKeys: 1000 }));
  for (const entry of [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]) {
    await s3().send(new DeleteObjectCommand({ Bucket: bucket, Key: entry.Key, VersionId: entry.VersionId }));
  }
}

type SendMethod = (this: S3Client, ...args: unknown[]) => unknown;

/**
 * Gli archivi dei file del comando: una spia su S3Client.prototype.send raccoglie i client dell'SDK che mandano una
 * richiesta (tutti tranne quello del test, s3()), una su S3Client.prototype.destroy ne registra le chiusure; tutte e
 * due chiamano il metodo vero. afterEach le toglie.
 */
function watchStorageClients() {
  const testClient = s3();
  const send = S3Client.prototype.send as unknown as SendMethod;
  const used = new Set<S3Client>();
  vi.spyOn(S3Client.prototype, 'send').mockImplementation(function (this: S3Client, ...args: unknown[]) {
    if (this !== testClient) used.add(this);
    return send.apply(this, args);
  } as never);
  const destroy = vi.spyOn(S3Client.prototype, 'destroy');
  return { used, destroy };
}

// --- Negozi, righe e registro --------------------------------------------------------------------------------------

interface NewShopOptions {
  /** Di prova (is_test) salvo `false`. */
  isTest?: boolean;
  /** purge_requested_at già impostato prima del comando. */
  purgeRequested?: boolean;
  /** I file di prova sotto shops/<id>/, salvo `false`. */
  files?: boolean;
}

/**
 * Un negozio delle fixture inerti (le stesse del test di separazione e di isolation-check) con sottodominio e utente
 * casuali e una riga in ogni tabella con shop_id (SHOP_DATA_FIXTURES: la membership crea anche l'utente).
 */
async function newShop(label: string, options: NewShopOptions = {}): Promise<FixtureShop> {
  const shop = await createFixtureShop(owner(), {
    subdomain: `bil-t09-${label}-${randomBytes(4).toString('hex')}`,
    name: `Negozio ${label}`,
    userId: `bilt09-${label}-${randomUUID()}`,
    isTest: options.isTest ?? true,
    purgeRequested: options.purgeRequested ?? false,
  });
  shops.push(shop);
  for (const fixture of Object.values(SHOP_DATA_FIXTURES)) await fixture(owner(), shop);
  if (options.files !== false) await putShopFiles(shop.id);
  return shop;
}

/** Un'istruzione SQL con i suoi valori. */
type Statement = readonly [text: string, values: readonly unknown[]];

/**
 * L'istruzione che dà alla riga di subscriptions del negozio un cliente e un abbonamento Stripe di prova nuovi (come
 * una sincronizzazione dopo un checkout), con l'abbonamento.
 */
function newSubscription(shopId: string): { statement: Statement; subscriptionId: string } {
  const suffix = randomBytes(8).toString('hex');
  const subscriptionId = `sub_test_${suffix}`;
  return {
    statement: [
      `UPDATE public.subscriptions SET stripe_customer_id = $2, stripe_subscription_id = $3, stripe_status = 'active'
        WHERE shop_id = $1::uuid`,
      [shopId, `cus_test_${suffix}`, subscriptionId],
    ],
    subscriptionId,
  };
}

/** Dà alla riga di subscriptions del negozio un cliente e un abbonamento Stripe di prova; restituisce l'abbonamento. */
async function attachSubscription(shopId: string): Promise<string> {
  const { statement, subscriptionId } = newSubscription(shopId);
  const [text, values] = statement;
  const result = await owner().query(text, [...values]);
  if (result.rowCount !== 1) throw new Error('Manca la riga di subscriptions del negozio di prova.');
  return subscriptionId;
}

/**
 * Chiuso da 400 giorni, oltre i 30 di conservazione (closedRetentionDays di platform_config): purge_shop lo cancella
 * anche se non è di prova o non ha la richiesta.
 */
const CLOSED_LONG_AGO =
  "status = 'closed', closed_at = now() - interval '400 days', status_changed_at = now() - interval '400 days'";

/** Le tabelle di public con una colonna shop_id: lo stesso criterio di purge_shop e del test di separazione. */
async function shopIdTables(): Promise<string[]> {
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

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Le righe del negozio in shops (per id) e in ogni tabella con shop_id, per nome della tabella. */
async function shopRowCounts(shopId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const shopRows = await owner().query<{ n: number }>(
    'SELECT count(*)::int AS n FROM public.shops WHERE id = $1::uuid',
    [shopId],
  );
  counts.shops = shopRows.rows[0]?.n ?? -1;
  for (const table of await shopIdTables()) {
    const result = await owner().query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.${quoted(table)} WHERE shop_id = $1::uuid`,
      [shopId],
    );
    counts[table] = result.rows[0]?.n ?? -1;
  }
  return counts;
}

/** Precondizione: il negozio ha una riga in shops e in ogni tabella con shop_id. */
function expectRowsEverywhere(counts: Record<string, number>): void {
  expect(Object.keys(counts).length).toBeGreaterThan(1);
  for (const [table, count] of Object.entries(counts)) expect(count, table).toBeGreaterThan(0);
}

interface ShopState {
  shop: Record<string, unknown> | null;
  subscription: Record<string, unknown> | null;
  counts: Record<string, number>;
  files: string[];
}

/** Lo stato del negozio da confrontare prima e dopo: righe di shops e subscriptions, righe per tabella e file. */
async function snapshot(shopId: string): Promise<ShopState> {
  const shop = await owner().query<{ row: Record<string, unknown> }>(
    'SELECT to_jsonb(s) AS row FROM public.shops AS s WHERE s.id = $1::uuid',
    [shopId],
  );
  const subscription = await owner().query<{ row: Record<string, unknown> }>(
    'SELECT to_jsonb(s) AS row FROM public.subscriptions AS s WHERE s.shop_id = $1::uuid',
    [shopId],
  );
  return {
    shop: shop.rows[0]?.row ?? null,
    subscription: subscription.rows[0]?.row ?? null,
    counts: await shopRowCounts(shopId),
    files: await versionsUnder(filesPrefix(shopId)),
  };
}

/** Lo stato senza purge_requested_at, per i casi in cui il comando lo lascia impostato. */
function withoutPurgeRequest(state: ShopState): ShopState {
  const shop = { ...state.shop };
  delete shop.purge_requested_at;
  return { ...state, shop };
}

interface PlatformRow {
  action: string;
  actor_type: string;
  actor_user_id: string | null;
  object_type: string | null;
  after: unknown;
}

/** Le righe di piattaforma (shop_id nullo) che hanno il negozio come oggetto, in ordine. */
async function platformRows(shopId: string): Promise<PlatformRow[]> {
  const result = await owner().query<PlatformRow>(
    `SELECT action, actor_type, actor_user_id, object_type, after FROM public.audit_log
      WHERE shop_id IS NULL AND object_id = $1 ORDER BY created_at, id`,
    [shopId],
  );
  return result.rows;
}

async function actionsOf(shopId: string): Promise<string[]> {
  return (await platformRows(shopId)).map((row) => row.action);
}

async function userExists(userId: string): Promise<boolean> {
  const result = await owner().query<{ n: number }>('SELECT count(*)::int AS n FROM public."user" WHERE "id" = $1', [
    userId,
  ]);
  return result.rows[0]?.n === 1;
}

/**
 * Il negozio cancellato (BIL-013): nessuna riga in shops né in alcuna tabella con shop_id, nessuna versione né delete
 * marker sotto il suo prefisso, il suo utente (senza altre membership) cancellato, le righe di piattaforma attese,
 * tutte con attore system e oggetto il negozio, e la riga shop_purged con
 * after { isTest: true, deletedUsers: 1, archivedInvoices: 0 }.
 */
async function expectPurged(shop: FixtureShop, actions: readonly string[] = [REQUESTED, PURGED]): Promise<void> {
  const counts = await shopRowCounts(shop.id);
  expect(counts).toEqual(Object.fromEntries(Object.keys(counts).map((table) => [table, 0])));
  expect(await versionsUnder(filesPrefix(shop.id))).toEqual([]);
  expect(await userExists(shop.userId)).toBe(false);
  const rows = await platformRows(shop.id);
  expect(rows.map((row) => row.action)).toEqual(actions);
  for (const row of rows) expect(row).toMatchObject({ actor_type: 'system', object_type: 'shop' });
  expect(rows.find((row) => row.action === PURGED)).toEqual({
    action: PURGED,
    actor_type: 'system',
    actor_user_id: null,
    object_type: 'shop',
    after: { isTest: true, deletedUsers: 1, archivedInvoices: 0 },
  });
}

// --- Il comando --------------------------------------------------------------------------------------------------

/** Una risposta di subscriptions.retrieve dello Stripe finto. */
type FakeReply = { status: string } | 'missing' | 'error' | Error;

/**
 * Lo Stripe finto del comando: per ogni abbonamento le risposte di subscriptions.retrieve, in ordine (uno stato,
 * resource_missing, un altro errore di Stripe o un errore dato, che si lancia così com'è), e se subscriptions.cancel
 * fallisce. Registra le chiavi ricevute dalla fabbrica e le chiamate.
 */
function fakeStripe(script: Record<string, { retrieve: FakeReply[]; cancelFails?: boolean }> = {}) {
  const keys: string[] = [];
  const calls: string[] = [];
  const factory = (key: string): PurgeStripe => {
    keys.push(key);
    return {
      subscriptions: {
        retrieve: async (id: string) => {
          calls.push(`retrieve:${id}`);
          const reply = script[id]?.retrieve.shift();
          if (reply === undefined) throw new Error('Lettura non prevista di un abbonamento.');
          if (reply === 'missing') throw resourceMissing(id);
          if (reply === 'error') throw stripeError('api_connection_error');
          if (reply instanceof Error) throw reply;
          return { status: reply.status };
        },
        cancel: async (id: string) => {
          calls.push(`cancel:${id}`);
          if (script[id]?.cancelFails === true) throw stripeError('api_connection_error');
          return { status: 'canceled' };
        },
      },
    };
  };
  return { keys, calls, factory };
}

interface RunOptions {
  stripe?: ReturnType<typeof fakeStripe>;
  /**
   * La cancellazione dei file di un negozio, iniettata solo per simulare un guasto o per far cambiare un negozio da
   * un'altra sessione mentre il comando gira; senza, quella vera.
   */
  deleteFiles?: (shopId: string) => Promise<void>;
  /** Variabili che sostituiscono quelle dell'ambiente del CLI (undefined per toglierne una). */
  env?: Record<string, string | undefined>;
}

/** Esegue `admin:purge-test-shops <argomenti>` con runCli, l'ambiente del CLI dei test e lo Stripe finto. */
async function run(args: readonly string[], options: RunOptions = {}) {
  const stripe = options.stripe ?? fakeStripe();
  const injected = options.deleteFiles;
  const command = createAdminPurgeTestShopsCommand({
    stripe: stripe.factory,
    ...(injected === undefined ? {} : { deleteFiles: () => injected }),
  });
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const env = {
    ...validCliEnv(),
    ...s3Env(),
    DATABASE_OWNER_URL: testDatabaseUrl('owner'),
    STRIPE_SECRET_KEY: TEST_KEY,
    ...options.env,
  };
  const code = await runCli([NAME, ...args], env, { [NAME]: command }, io);
  return { code, out: out.join('\n'), err: err.join('\n'), stripe };
}

/** La prima riga del testo che comincia con il prefisso. */
function lineStartingWith(text: string, prefix: string): string | undefined {
  return text.split('\n').find((line) => line.startsWith(prefix));
}

/**
 * I testi liberi degli errori finti di questo file: messaggi di Stripe (stripeError e resourceMissing di
 * tests/fixtures/stripe-fake.ts), dell'archivio e di Node, un indirizzo, codici con spazi e VALORE-LIBERO.
 */
const FREE_TEXTS = ['Errore finto di Stripe', 'No such', 'Accesso negato', '10.9.8.7', 'codice con spazi', FREE_TEXT];

/**
 * Le uscite del comando riportano degli errori solo tipi e codici, mai il loro testo (05, nota della fase codice di
 * BIL-T09; 00 §4.2).
 */
function expectOnlyCodes(result: { out: string; err: string }): void {
  const output = `${result.out}\n${result.err}`;
  for (const text of FREE_TEXTS) expect(output, text).not.toContain(text);
}

/** La connessione del proprietario per le funzioni di purge-cli.ts, come quella che apre il comando. */
function ownerConnection(): OwnerConnection {
  ownerConnectionValue ??= createOwnerConnection(testDatabaseUrl('owner'));
  return ownerConnectionValue;
}

/**
 * Esegue le istruzioni sulla connessione, nell'ordine. Ognuna deve toccare esattamente una riga (il negozio o la sua
 * riga di subscriptions): un'istruzione che non trovasse la riga renderebbe la prova inutile.
 */
async function runStatements(client: PoolClient, statements: readonly Statement[]): Promise<void> {
  for (const [text, values] of statements) {
    const result = await client.query(text, [...values]);
    // Solo le istruzioni sulle righe: ALTER TABLE (i trigger disattivati nella transazione, BIL-T11) non ne tocca.
    const onRows = result.command === 'INSERT' || result.command === 'UPDATE' || result.command === 'DELETE';
    if (onRows && result.rowCount !== 1) {
      throw new Error(`Un'istruzione della prova non ha toccato una sola riga: ${text}`);
    }
  }
}

/**
 * Il cambiamento confermato di un'altra sessione (un checkout sincronizzato, il pannello, un'altra pulizia) mentre il
 * comando gira: le istruzioni in una transazione che aspetta un blocco al più 5 secondi, così una regressione che
 * tenesse bloccata la riga del negozio mentre il comando cancella i file fallisce subito invece di restare appesa.
 */
async function changeShop(statements: readonly Statement[]): Promise<void> {
  const client = await owner().connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '5s'");
    await runStatements(client, statements);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Un'altra sessione toglie is_test al negozio (changeShop). Dopo i file del negozio, il ricontrollo di
 * purgeShopAsOwner lo trova cambiato e non chiama purge_shop (R3-2): il comando lo salta con «nel database il negozio è
 * cambiato dopo i controlli». Dopo la scelta iniziale ma prima della sua richiesta (dentro i file di un negozio
 * precedente), la richiesta non lo trova più di prova e la rilettura lo salta con «il negozio è cambiato durante il
 * comando».
 */
async function setNotTest(shopId: string): Promise<void> {
  await changeShop([['UPDATE public.shops SET is_test = false WHERE id = $1::uuid', [shopId]]]);
}

interface SqlCall {
  text: string;
  values: readonly unknown[];
}

/** Testo e valori di una chiamata di pg.Client.prototype.query: (testo, valori, callback) o ({ text, values }, …). */
function sqlCallOf(args: readonly unknown[]): SqlCall {
  const [first, second] = args;
  const config = typeof first === 'object' && first !== null ? (first as { text?: unknown; values?: unknown }) : {};
  const text = typeof first === 'string' ? first : typeof config.text === 'string' ? config.text : '';
  const values = Array.isArray(second) ? second : Array.isArray(config.values) ? config.values : [];
  return { text, values };
}

type QueryMethod = (this: Client, ...args: unknown[]) => unknown;

/**
 * Esegue `before` subito prima della prima query del processo che corrisponde a `match` (pool e transazioni passano
 * da Client.query di pg), poi la query; tutte le altre vanno avanti come sono. Serve a far cambiare un negozio da
 * un'altra sessione fra due istruzioni del comando. Nella forma con callback (pool.query di pg-pool) anche un errore di
 * `before` arriva alla callback. Restituisce quante volte è intervenuta (al più una); la spia la toglie afterEach.
 */
function beforeFirstQuery(match: (call: SqlCall) => boolean, before: () => Promise<void>): () => number {
  const original = Client.prototype.query as unknown as QueryMethod;
  let hits = 0;
  vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: unknown[]) {
    if (hits > 0 || !match(sqlCallOf(args))) return original.apply(this, args);
    hits += 1;
    const callback = args.find((arg): arg is (error: unknown) => void => typeof arg === 'function');
    const done = before().then(() => original.apply(this, args));
    if (callback === undefined) return done;
    done.catch((error: unknown) => callback(error));
    return undefined;
  } as never);
  return () => hits;
}

/**
 * Il guasto del database su una sola query del comando: rifiuta, senza mandarla al database, la prima query del
 * processo che corrisponde a `match`, con l'errore di PostgreSQL dato (se non è detto altro pgFailure di
 * tests/fixtures/db-failure.ts, connessione chiusa, 57P01); tutte le altre vanno avanti come sono. In una transazione
 * di drizzle il rifiuto la fa annullare (ROLLBACK), come un guasto vero; nella forma con callback (pool.query di
 * pg-pool) l'errore arriva alla callback e pg-pool scarta la connessione. Restituisce quante volte ha rifiutato (al più
 * una); la spia la toglie afterEach.
 */
function failFirstQuery(match: (call: SqlCall) => boolean, failure: () => Error = pgFailure): () => number {
  const original = Client.prototype.query as unknown as QueryMethod;
  let rejected = 0;
  vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: unknown[]) {
    if (rejected > 0 || !match(sqlCallOf(args))) return original.apply(this, args);
    rejected += 1;
    const callback = args.find((arg): arg is (error: Error) => void => typeof arg === 'function');
    if (callback === undefined) return Promise.reject(failure());
    process.nextTick(() => callback(failure()));
    return undefined;
  } as never);
  return () => rejected;
}

/** L'errore di PostgreSQL di un blocco atteso oltre lock_timeout (55P03), come lo restituisce pg. */
function lockTimeoutFailure(): Error {
  return Object.assign(new DatabaseError('canceling statement due to lock timeout', 0, 'error'), {
    severity: 'ERROR',
    code: '55P03',
  });
}

/**
 * Vero se il valore è un elenco con esattamente questi id, in qualunque ordine: il primo valore di testShopTargets, che
 * nella scelta iniziale ha tutti gli id dati e nella rilettura di un negozio il suo solo id (il ricontrollo di
 * purgeShopAsOwner ha invece l'id come testo).
 */
function isIdList(value: unknown, ids: readonly string[]): boolean {
  return Array.isArray(value) && value.length === ids.length && ids.every((id) => value.includes(id));
}

/**
 * Esegue `call` mentre un'altra transazione, il rivale, tiene la riga del negozio, con lo schema di
 * tests/fixtures/pg-locks.ts: il rivale apre la sua transazione (blocchi attesi al più 5 secondi) ed esegue
 * `statements` senza confermare; `call` parte e si ferma sul blocco, che waitUntilBlocked vede in pg_locks per il pid
 * della connessione di ownerConnection (la sola del suo pool, letto subito prima); poi il rivale conferma, sempre,
 * anche se l'attesa non si è vista, e solo dopo si aspetta l'esito di `call`.
 */
async function whileRivalHolds<T>(
  statements: readonly Statement[],
  call: () => Promise<T>,
): Promise<{ value: T } | { error: unknown }> {
  const rival = await owner().connect();
  try {
    await rival.query('BEGIN');
    await rival.query("SET LOCAL lock_timeout = '5s'");
    await runStatements(rival, statements);
    const pid = await backendPid(ownerConnection().pool);
    const outcome = settle(call());
    try {
      await waitUntilBlocked(owner(), pid);
    } finally {
      await rival.query('COMMIT');
    }
    return await outcome;
  } catch (error) {
    await rival.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    rival.release();
  }
}

describe('admin:purge-test-shops --ids: solo i negozi indicati e solo se is_test (05, riga di BIL-T09)', () => {
  it('BIL-013: --ids A,B cancella i due negozi di prova da shops e da ogni tabella con shop_id, con i loro utenti, tutte le versioni e i delete marker dei loro file e le righe di piattaforma; C, di prova ma non indicato, resta intatto; senza abbonamenti Stripe non si chiama; uscita 0', async () => {
    const a = await newShop('a');
    const b = await newShop('b');
    const c = await newShop('c');
    for (const shop of [a, b]) {
      expectRowsEverywhere(await shopRowCounts(shop.id));
      const files = await versionsUnder(filesPrefix(shop.id));
      expect(files.filter((entry) => entry.startsWith('versione '))).toHaveLength(3);
      expect(files.filter((entry) => entry.startsWith('marker '))).toHaveLength(1);
    }
    const cBefore = await snapshot(c.id);

    const result = await run(['--ids', `${a.id},${b.id}`]);

    expect(result.code).toBe(0);
    expect(result.out).toContain(`${a.id}: cancellato.`);
    expect(result.out).toContain(`${b.id}: cancellato.`);
    expect(result.out).toContain('admin:purge-test-shops: 2 cancellati, 0 saltati.');
    for (const shop of [a, b]) await expectPurged(shop);
    expect(await snapshot(c.id)).toEqual(cBefore);
    expect(await userExists(c.userId)).toBe(true);
    expect(await platformRows(c.id)).toEqual([]);
    expect(`${result.out}\n${result.err}`).not.toContain(c.id);
    expect(result.stripe.keys).toEqual([]);
    expect(result.stripe.calls).toEqual([]);
  });

  it('BIL-013: un negozio che non è di prova, indicato insieme a uno di prova, non si tocca (riga con purge_requested_at nullo, dati, utente e file intatti) e lo si dice; quello di prova si cancella; uscita 3', async () => {
    const real = await newShop('vero', { isTest: false });
    const test = await newShop('prova');
    const before = await snapshot(real.id);
    expect(before.shop).toMatchObject({ is_test: false, purge_requested_at: null });

    const result = await run(['--ids', `${real.id},${test.id}`]);

    expect(result.code).toBe(3);
    expect(result.err).toContain(`${real.id}: non è un negozio di prova, non toccato.`);
    expect(await snapshot(real.id)).toEqual(before);
    expect(await userExists(real.userId)).toBe(true);
    expect(await platformRows(real.id)).toEqual([]);
    expect(result.out).toContain(`${test.id}: cancellato.`);
    await expectPurged(test);
    expect(result.out).toContain('admin:purge-test-shops: 1 cancellati, 1 saltati.');
  });

  it('BIL-013: un id di nessun negozio è segnalato come inesistente e non scrive nulla; uscita 3', async () => {
    const missing = randomUUID();
    strayIds.push(missing);

    const result = await run(['--ids', missing]);

    expect(result.code).toBe(3);
    expect(result.err).toContain(`${missing}: negozio inesistente, non toccato.`);
    expect(result.out).toContain('admin:purge-test-shops: 0 cancellati, 1 saltati.');
    expect(await platformRows(missing)).toEqual([]);
    expect(result.stripe.keys).toEqual([]);
  });

  // Senza richiesta, quella del comando non trova più Y di prova e la rilettura lo vede senza purge_requested_at; con
  // la richiesta già fatta (un giro precedente non finito, o un negozio di isolation-check) purge_requested_at resta,
  // e solo is_test dice che Y è cambiato.
  it.each([
    ['senza richiesta di cancellazione', 'nr', false],
    ['con la richiesta di cancellazione già fatta, che resta', 'gr', true],
  ] as const)(
    'BIL-013: un negozio che smette di essere di prova durante il comando, dopo la scelta iniziale (%s), è saltato alla rilettura con «il negozio è cambiato durante il comando», senza cancellazione dei file né righe; il negozio precedente si cancella; uscita 3',
    async (_label, tag, purgeRequested) => {
      const x = await newShop(`rl-${tag}-x`, { files: false });
      const y = await newShop(`rl-${tag}-y`, { purgeRequested, files: false });
      const yBefore = await snapshot(y.id);
      expect(yBefore.shop?.purge_requested_at !== null).toBe(purgeRequested);
      const asked: string[] = [];
      // Mentre il comando cancella i file di X, un'altra sessione toglie is_test a Y, già scelto come negozio di prova.
      const deleteFiles = async (shopId: string) => {
        asked.push(shopId);
        if (shopId === x.id) await setNotTest(y.id);
      };

      const result = await run(['--ids', `${x.id},${y.id}`], { deleteFiles });

      expect(result.code).toBe(3);
      expect(asked).toEqual([x.id]);
      expect(result.out).toContain(`${x.id}: cancellato.`);
      await expectPurged(x);
      expect(lineStartingWith(result.err, `${y.id}: saltato:`)).toContain('il negozio è cambiato durante il comando');
      const yAfter = await snapshot(y.id);
      expect(yAfter.counts).toEqual(yBefore.counts);
      expect(yAfter.shop).toMatchObject({ is_test: false, purge_requested_at: yBefore.shop?.purge_requested_at });
      expect(await platformRows(y.id)).toEqual([]);
      expect(result.out).toContain('admin:purge-test-shops: 1 cancellati, 1 saltati.');
      expect(result.stripe.keys).toEqual([]);
    },
  );

  it('BIL-013: un abbonamento collegato durante il comando, dopo la scelta iniziale, si rilegge su Stripe prima dei file (vale l’abbonamento della rilettura): resource_missing salta il negozio con il suggerimento billing:reset-customer e ritira la richiesta; il negozio precedente si cancella; uscita 3', async () => {
    const x = await newShop('rl-c', { files: false });
    const y = await newShop('rl-d', { files: false });
    const yBefore = await snapshot(y.id);
    const script: Record<string, { retrieve: FakeReply[]; cancelFails?: boolean }> = {};
    const stripe = fakeStripe(script);
    const asked: string[] = [];
    let late = '';
    // Mentre il comando cancella i file di X, un checkout sincronizzato collega a Y un abbonamento, che Stripe (con la
    // chiave di test) non trova: lo Stripe finto legge le risposte al momento della chiamata.
    const deleteFiles = async (shopId: string) => {
      asked.push(shopId);
      if (shopId !== x.id) return;
      const { statement, subscriptionId } = newSubscription(y.id);
      late = subscriptionId;
      script[late] = { retrieve: ['missing'] };
      await changeShop([statement]);
    };

    const result = await run(['--ids', `${x.id},${y.id}`], { stripe, deleteFiles });

    expect(late).not.toBe('');
    expect(result.code).toBe(3);
    expect(asked).toEqual([x.id]);
    expect(stripe.calls).toEqual([`retrieve:${late}`]);
    expect(stripe.keys).toEqual([TEST_KEY]);
    expect(lineStartingWith(result.err, `${y.id}: saltato:`)).toContain(`billing:reset-customer ${y.id}`);
    const yAfter = await snapshot(y.id);
    expect(yAfter.counts).toEqual(yBefore.counts);
    expect(yAfter.subscription).toMatchObject({ stripe_subscription_id: late });
    expect(yAfter.shop).toMatchObject({ is_test: true, purge_requested_at: null });
    expect(await actionsOf(y.id)).toEqual([REQUESTED, WITHDRAWN]);
    expect(result.out).toContain(`${x.id}: cancellato.`);
    await expectPurged(x);
    expect(result.out).toContain('admin:purge-test-shops: 1 cancellati, 1 saltati.');
  });

  it('BIL-013: un negozio cancellato da un’altra sessione durante il comando, dopo la scelta iniziale, è segnalato alla rilettura come inesistente, non come cambiato, senza Stripe, file né righe; il negozio precedente si cancella; uscita 3', async () => {
    const x = await newShop('del-a', { files: false });
    const y = await newShop('del-b', { files: false });
    const asked: string[] = [];
    // Mentre il comando cancella i file di X, un'altra sessione cancella Y (le righe con shop_id lo seguono, ON DELETE
    // CASCADE); il suo utente resta e lo toglie afterAll. Da BIL-T11 la fixture di sdi_invoices ha una riga che
    // append_only_guard non lascia cancellare: l'altra sessione lo disattiva solo nella sua transazione, come purge_shop
    // (R-DATI-9), senza scrivere righe di registro.
    const deleteFiles = async (shopId: string) => {
      asked.push(shopId);
      if (shopId === x.id) {
        await changeShop([
          ['ALTER TABLE public.sdi_invoices DISABLE TRIGGER append_only_guard', []],
          ['DELETE FROM public.shops WHERE id = $1::uuid', [y.id]],
          ['ALTER TABLE public.sdi_invoices ENABLE TRIGGER append_only_guard', []],
        ]);
      }
    };

    const result = await run(['--ids', `${x.id},${y.id}`], { deleteFiles });

    expect(result.code).toBe(3);
    expect(asked).toEqual([x.id]);
    expect(result.out).toContain(`${x.id}: cancellato.`);
    await expectPurged(x);
    expect(result.err).toContain(`${y.id}: negozio inesistente, non toccato.`);
    expect(lineStartingWith(result.err, `${y.id}: saltato:`)).toBeUndefined();
    expect(await platformRows(y.id)).toEqual([]);
    expect(result.stripe.keys).toEqual([]);
    expect(result.out).toContain('admin:purge-test-shops: 1 cancellati, 1 saltati.');
  });

  it('BIL-013: un solo archivio dei file per esecuzione, creato per il primo negozio da cancellare, usato anche per il secondo e chiuso alla fine (05, nota della fase codice di BIL-T09); uscita 0', async () => {
    const a = await newShop('arc-a');
    const b = await newShop('arc-b');
    const { used, destroy } = watchStorageClients();

    const result = await run(['--ids', `${a.id},${b.id}`]);

    expect(result.code).toBe(0);
    expect(used.size).toBe(1);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(destroy.mock.contexts[0]).toBe([...used][0]);
    await expectPurged(a);
    await expectPurged(b);
  });

  it('BIL-013: nessun archivio dei file se nessun negozio arriva ai file (l’unico negozio è saltato per Stripe): né richieste all’archivio né chiusure; uscita 3', async () => {
    const shop = await newShop('arc-c', { files: false });
    const subscriptionId = await attachSubscription(shop.id);
    const stripe = fakeStripe({ [subscriptionId]: { retrieve: ['missing'] } });
    const { used, destroy } = watchStorageClients();

    const result = await run(['--ids', shop.id], { stripe });

    expect(result.code).toBe(3);
    expect(stripe.calls).toEqual([`retrieve:${subscriptionId}`]);
    expect(used.size).toBe(0);
    expect(destroy).not.toHaveBeenCalled();
  });
});

/**
 * Le riletture che, dopo un annullamento fallito (subscriptions.cancel con un errore di Stripe), saltano il negozio
 * (decisione 6): descrizione, etichetta del negozio, risposta della rilettura e i testi attesi nella riga del negozio
 * saltato. resource_missing ha il suggerimento billing:reset-customer, come alla prima lettura; un altro errore dice
 * tutti e due gli esiti, con tipo e codice; uno stato che non è fatto di lettere, cifre e «_» si scrive «non
 * annullato», mai il suo testo.
 */
const REREADS_AFTER_FAILED_CANCEL: readonly (readonly [string, string, FakeReply, (shopId: string) => string[]])[] = [
  ['resource_missing', 'miss', 'missing', (shopId) => ['(resource_missing)', `billing:reset-customer ${shopId}`]],
  [
    'un altro errore di Stripe',
    'err2',
    'error',
    () => [
      "Stripe non ha annullato l'abbonamento (StripeInvalidRequestError, api_connection_error) e non ha risposto alla " +
        'rilettura (StripeInvalidRequestError, api_connection_error).',
    ],
  ],
  [
    'uno stato che non è fatto di lettere, cifre e «_»',
    'stato',
    { status: `stato strano ${FREE_TEXT}` },
    () => [
      "Stripe non ha annullato l'abbonamento (StripeInvalidRequestError, api_connection_error) e risulta ancora non " +
        'annullato.',
    ],
  ],
];

describe('admin:purge-test-shops e l’abbonamento di un negozio di prova (decisioni 5 e 6 del piano di BIL-T09)', () => {
  it('BIL-013: un abbonamento che Stripe dà resource_missing salta il negozio con il suggerimento billing:reset-customer, senza annullare: il negozio resta intatto con purge_requested_at di nuovo nullo e le righe di richiesta e di ritiro; uscita 3', async () => {
    const shop = await newShop('rm');
    const subscriptionId = await attachSubscription(shop.id);
    const before = await snapshot(shop.id);
    const stripe = fakeStripe({ [subscriptionId]: { retrieve: ['missing'] } });

    const result = await run(['--ids', shop.id], { stripe });

    expect(result.code).toBe(3);
    expect(stripe.calls).toEqual([`retrieve:${subscriptionId}`]);
    expect(stripe.keys).toEqual([TEST_KEY]);
    expect(lineStartingWith(result.err, `${shop.id}: saltato:`)).toContain(`billing:reset-customer ${shop.id}`);
    expect(await snapshot(shop.id)).toEqual(before);
    expect(await actionsOf(shop.id)).toEqual([REQUESTED, WITHDRAWN]);
    expect(result.out).toContain('admin:purge-test-shops: 0 cancellati, 1 saltati.');
    expect(`${result.out}\n${result.err}`).not.toContain(TEST_KEY);
  });

  it.each(['canceled', 'incomplete_expired'])(
    'BIL-013: un abbonamento di prova già %s non si annulla: il negozio si cancella; uscita 0',
    async (status) => {
      const shop = await newShop(`fin-${status.slice(0, 4)}`);
      const subscriptionId = await attachSubscription(shop.id);
      const stripe = fakeStripe({ [subscriptionId]: { retrieve: [{ status }] } });

      const result = await run(['--ids', shop.id], { stripe });

      expect(result.code).toBe(0);
      expect(stripe.calls).toEqual([`retrieve:${subscriptionId}`]);
      expect(result.out).toContain(`${shop.id}: cancellato.`);
      await expectPurged(shop);
    },
  );

  it('BIL-013: un abbonamento di prova active si annulla una sola volta su Stripe, poi il negozio si cancella; uscita 0', async () => {
    const shop = await newShop('attivo');
    const subscriptionId = await attachSubscription(shop.id);
    const stripe = fakeStripe({ [subscriptionId]: { retrieve: [{ status: 'active' }] } });

    const result = await run(['--ids', shop.id], { stripe });

    expect(result.code).toBe(0);
    expect(stripe.calls).toEqual([`retrieve:${subscriptionId}`, `cancel:${subscriptionId}`]);
    expect(stripe.keys).toEqual([TEST_KEY]);
    expect(result.out).toContain(`${shop.id}: cancellato.`);
    await expectPurged(shop);
  });

  it('BIL-013: se l’annullamento fallisce e la rilettura dà canceled, il negozio si cancella; uscita 0', async () => {
    const shop = await newShop('ann-ok');
    const subscriptionId = await attachSubscription(shop.id);
    const stripe = fakeStripe({
      [subscriptionId]: { retrieve: [{ status: 'past_due' }, { status: 'canceled' }], cancelFails: true },
    });

    const result = await run(['--ids', shop.id], { stripe });

    expect(result.code).toBe(0);
    expect(stripe.calls).toEqual([
      `retrieve:${subscriptionId}`,
      `cancel:${subscriptionId}`,
      `retrieve:${subscriptionId}`,
    ]);
    await expectPurged(shop);
  });

  it('BIL-013: se l’annullamento fallisce e la rilettura dà ancora active, il negozio è saltato con un messaggio su Stripe e resta intatto, con purge_requested_at ritirato; uscita 3', async () => {
    const shop = await newShop('ann-ko');
    const subscriptionId = await attachSubscription(shop.id);
    const before = await snapshot(shop.id);
    const stripe = fakeStripe({
      [subscriptionId]: { retrieve: [{ status: 'active' }, { status: 'active' }], cancelFails: true },
    });

    const result = await run(['--ids', shop.id], { stripe });

    expect(result.code).toBe(3);
    expect(stripe.calls).toEqual([
      `retrieve:${subscriptionId}`,
      `cancel:${subscriptionId}`,
      `retrieve:${subscriptionId}`,
    ]);
    // Del motivo, solo tipo e codice dell'errore dell'annullamento e lo stato riletto (05, nota della fase codice).
    expect(lineStartingWith(result.err, `${shop.id}: saltato:`)).toContain(
      "Stripe non ha annullato l'abbonamento (StripeInvalidRequestError, api_connection_error) e risulta ancora active.",
    );
    expectOnlyCodes(result);
    expect(await snapshot(shop.id)).toEqual(before);
    expect(await actionsOf(shop.id)).toEqual([REQUESTED, WITHDRAWN]);
    expect(result.out).toContain('admin:purge-test-shops: 0 cancellati, 1 saltati.');
  });

  it('BIL-013: un errore di Stripe diverso da resource_missing nella lettura salta il negozio con un messaggio su Stripe, senza annullare, e ritira purge_requested_at; uscita 3', async () => {
    const shop = await newShop('err');
    const subscriptionId = await attachSubscription(shop.id);
    const before = await snapshot(shop.id);
    const stripe = fakeStripe({ [subscriptionId]: { retrieve: ['error'] } });

    const result = await run(['--ids', shop.id], { stripe });

    expect(result.code).toBe(3);
    expect(stripe.calls).toEqual([`retrieve:${subscriptionId}`]);
    // Dell'errore, solo tipo e codice (05, nota della fase codice).
    expect(lineStartingWith(result.err, `${shop.id}: saltato:`)).toContain(
      "Stripe non ha risposto alla lettura dell'abbonamento (StripeInvalidRequestError, api_connection_error).",
    );
    expectOnlyCodes(result);
    expect(await snapshot(shop.id)).toEqual(before);
    expect(await actionsOf(shop.id)).toEqual([REQUESTED, WITHDRAWN]);
  });

  it('BIL-013: un negozio di prova che aveva già purge_requested_at, saltato per Stripe, lo conserva e non ha righe di richiesta né di ritiro (il comando non l’aveva impostato); uscita 3', async () => {
    const shop = await newShop('gia', { purgeRequested: true });
    const subscriptionId = await attachSubscription(shop.id);
    const before = await snapshot(shop.id);
    expect(before.shop?.purge_requested_at).not.toBeNull();
    const stripe = fakeStripe({ [subscriptionId]: { retrieve: ['missing'] } });

    const result = await run(['--ids', shop.id], { stripe });

    expect(result.code).toBe(3);
    expect(lineStartingWith(result.err, `${shop.id}: saltato:`)).toContain(`billing:reset-customer ${shop.id}`);
    expect(await snapshot(shop.id)).toEqual(before);
    expect(await platformRows(shop.id)).toEqual([]);
  });

  it('BIL-013: fra più negozi, uno saltato per Stripe non ferma gli altri, e il client Stripe riceve solo la chiave sk_test_', async () => {
    const skipped = await newShop('mix-a');
    const plain = await newShop('mix-b');
    const subscriptionId = await attachSubscription(skipped.id);
    const before = await snapshot(skipped.id);
    const stripe = fakeStripe({ [subscriptionId]: { retrieve: ['missing'] } });

    const result = await run(['--ids', `${skipped.id},${plain.id}`], { stripe });

    expect(result.code).toBe(3);
    expect(await snapshot(skipped.id)).toEqual(before);
    expect(result.out).toContain(`${plain.id}: cancellato.`);
    await expectPurged(plain);
    expect(stripe.keys).toEqual([TEST_KEY]);
    expect(result.out).toContain('admin:purge-test-shops: 1 cancellati, 1 saltati.');
  });

  it.each(REREADS_AFTER_FAILED_CANCEL)(
    'BIL-013: se l’annullamento fallisce e la rilettura dà %s, il negozio è saltato con il messaggio giusto, senza testo libero, e resta intatto con la richiesta ritirata; uscita 3',
    async (_label, tag, reread, expected) => {
      const shop = await newShop(`ann-${tag}`);
      const subscriptionId = await attachSubscription(shop.id);
      const before = await snapshot(shop.id);
      const stripe = fakeStripe({
        [subscriptionId]: { retrieve: [{ status: 'active' }, reread], cancelFails: true },
      });

      const result = await run(['--ids', shop.id], { stripe });

      expect(result.code).toBe(3);
      expect(stripe.calls).toEqual([
        `retrieve:${subscriptionId}`,
        `cancel:${subscriptionId}`,
        `retrieve:${subscriptionId}`,
      ]);
      const line = lineStartingWith(result.err, `${shop.id}: saltato:`);
      for (const text of expected(shop.id)) expect(line).toContain(text);
      expectOnlyCodes(result);
      expect(await snapshot(shop.id)).toEqual(before);
      expect(await actionsOf(shop.id)).toEqual([REQUESTED, WITHDRAWN]);
      expect(result.out).toContain('admin:purge-test-shops: 0 cancellati, 1 saltati.');
    },
  );

  it('BIL-013: un errore nel creare il client Stripe salta il negozio come un errore di Stripe, con il solo tipo dell’errore, e ritira la richiesta (05, nota della fase codice di BIL-T09); uscita 3', async () => {
    const shop = await newShop('st-fab');
    await attachSubscription(shop.id);
    const before = await snapshot(shop.id);
    const keys: string[] = [];
    const stripe = {
      keys,
      calls: [] as string[],
      factory: (key: string): PurgeStripe => {
        keys.push(key);
        throw Object.assign(new Error(`Creazione rifiutata ${FREE_TEXT}`), { type: 'StripeConfigurationError' });
      },
    };

    const result = await run(['--ids', shop.id], { stripe });

    expect(result.code).toBe(3);
    expect(keys).toEqual([TEST_KEY]);
    expect(lineStartingWith(result.err, `${shop.id}: saltato:`)).toContain(
      "Stripe non ha risposto alla lettura dell'abbonamento (StripeConfigurationError).",
    );
    expect(result.err).not.toContain('errore del database');
    expectOnlyCodes(result);
    expect(await snapshot(shop.id)).toEqual(before);
    expect(await actionsOf(shop.id)).toEqual([REQUESTED, WITHDRAWN]);
    expect(result.out).toContain('admin:purge-test-shops: 0 cancellati, 1 saltati.');
  });

  it('BIL-013: un solo client Stripe per esecuzione, che serve anche per l’annullamento e per il negozio successivo con un abbonamento (05, nota della fase codice di BIL-T09); uscita 0', async () => {
    const a = await newShop('cl-a', { files: false });
    const b = await newShop('cl-b', { files: false });
    const subscriptionA = await attachSubscription(a.id);
    const subscriptionB = await attachSubscription(b.id);
    const stripe = fakeStripe({
      [subscriptionA]: { retrieve: [{ status: 'active' }] },
      [subscriptionB]: { retrieve: [{ status: 'canceled' }] },
    });

    const result = await run(['--ids', `${a.id},${b.id}`], { stripe });

    expect(result.code).toBe(0);
    expect(stripe.keys).toEqual([TEST_KEY]);
    expect(stripe.calls).toEqual([`retrieve:${subscriptionA}`, `cancel:${subscriptionA}`, `retrieve:${subscriptionB}`]);
    await expectPurged(a);
    await expectPurged(b);
  });
});

/**
 * I cambiamenti confermati di un'altra sessione dopo i file del negozio, per R3-2: descrizione, etichetta del negozio,
 * cambiamento (restituisce l'abbonamento collegato, se c'è) e stato atteso del negozio, oltre alle righe intatte.
 * Ognuno ferma una sola delle tre condizioni del ricontrollo di purgeShopAsOwner, e senza quella condizione purge_shop
 * cancellerebbe davvero il negozio: con l'abbonamento è ancora di prova con la richiesta, negli altri due casi è
 * chiuso da 400 giorni, oltre la conservazione.
 */
const CHANGES_AFTER_FILES: readonly (readonly [
  string,
  string,
  (shopId: string) => Promise<string | null>,
  (after: ShopState, subscriptionId: string | null) => void,
])[] = [
  [
    'si collega un abbonamento Stripe',
    'abb',
    async (shopId) => {
      const { statement, subscriptionId } = newSubscription(shopId);
      await changeShop([statement]);
      return subscriptionId;
    },
    (after, subscriptionId) => {
      expect(after.subscription).toMatchObject({ stripe_subscription_id: subscriptionId, stripe_status: 'active' });
      expect(after.shop).toMatchObject({ is_test: true, status: 'trial' });
      expect(after.shop?.purge_requested_at).not.toBeNull();
    },
  ],
  [
    'il negozio non è più di prova ed è chiuso da 400 giorni',
    'prova',
    async (shopId) => {
      await changeShop([[`UPDATE public.shops SET is_test = false, ${CLOSED_LONG_AGO} WHERE id = $1::uuid`, [shopId]]]);
      return null;
    },
    (after) => {
      expect(after.shop).toMatchObject({ is_test: false, status: 'closed' });
      expect(after.shop?.purge_requested_at).not.toBeNull();
    },
  ],
  [
    'la richiesta è azzerata e il negozio è chiuso da 400 giorni',
    'rich',
    async (shopId) => {
      await changeShop([
        [`UPDATE public.shops SET purge_requested_at = NULL, ${CLOSED_LONG_AGO} WHERE id = $1::uuid`, [shopId]],
      ]);
      return null;
    },
    (after) => {
      expect(after.shop).toMatchObject({ is_test: true, status: 'closed', purge_requested_at: null });
    },
  ],
];

/**
 * Gli errori del database su un negozio prima di Stripe e dei file (R3-1): il passo, l'etichetta dei negozi, la query
 * del negozio che fallisce (failFirstQuery) e lo stato atteso del negozio dopo il comando, oltre ai suoi file intatti.
 */
const DATABASE_FAILURES_BEFORE_FILES: readonly (readonly [
  string,
  string,
  (shopId: string) => (call: SqlCall) => boolean,
  (shopId: string, before: ShopState) => Promise<void>,
])[] = [
  [
    'richiesta',
    'rq',
    // La riga test_shop_purge_requested, scritta dopo l'UPDATE di purge_requested_at nella stessa transazione.
    (shopId) =>
      ({ text, values }) =>
        text.includes('audit_platform') && text.includes(REQUESTED) && values.includes(shopId),
    // L'UPDATE si annulla con la sua riga (decisione 5, 00 §4.4): il negozio è com'era, senza righe di piattaforma.
    async (shopId, before) => {
      expect(await snapshot(shopId)).toEqual(before);
      expect(await platformRows(shopId)).toEqual([]);
    },
  ],
  [
    'rilettura',
    'rl',
    // La rilettura dopo la richiesta: la testShopTargets con il solo id del negozio.
    (shopId) =>
      ({ text, values }) =>
        text.includes('LEFT JOIN public.subscriptions') && isIdList(values[0], [shopId]),
    // La richiesta, già confermata, resta con la sua riga (decisione 5): il negozio va ancora cancellato.
    async (shopId, before) => {
      const after = await snapshot(shopId);
      expect(withoutPurgeRequest(after)).toEqual(withoutPurgeRequest(before));
      expect(after.shop?.purge_requested_at).not.toBeNull();
      expect(await actionsOf(shopId)).toEqual([REQUESTED]);
    },
  ],
];

/**
 * Gli errori del database in purge_shop, dopo i file (decisione 5; 05, nota della fase codice: «55P03 salta il negozio
 * per il database»): descrizione, etichetta del negozio, errore di PostgreSQL e il suo codice.
 */
const PURGE_SHOP_FAILURES: readonly (readonly [string, string, () => Error, string])[] = [
  ['57P01, connessione chiusa', 'p57', pgFailure, FAILURE_CODE],
  ['55P03, blocco atteso oltre lock_timeout', 'p55', lockTimeoutFailure, '55P03'],
];

describe('admin:purge-test-shops: errori dei file e del database (decisioni 5 e 13 del piano di BIL-T09)', () => {
  it('BIL-013: se la cancellazione dei file fallisce il negozio è saltato con un messaggio sui file e il database non si tocca: purge_requested_at resta impostato con la riga di richiesta; rilanciato, il comando lo cancella senza una seconda richiesta', async () => {
    const shop = await newShop('file');
    const before = await snapshot(shop.id);
    const asked: string[] = [];
    const failing = async (shopId: string) => {
      asked.push(shopId);
      throw Object.assign(new Error('Accesso negato dall’archivio finto.'), { name: 'AccessDenied' });
    };

    const first = await run(['--ids', shop.id], { deleteFiles: failing });

    expect(first.code).toBe(3);
    expect(asked).toEqual([shop.id]);
    // Dell'errore, solo il nome (05, nota della fase codice): mai il messaggio dell'archivio.
    expect(lineStartingWith(first.err, `${shop.id}: saltato:`)).toContain(
      'la cancellazione dei file non è riuscita (AccessDenied); il database non è stato toccato',
    );
    expectOnlyCodes(first);
    const after = await snapshot(shop.id);
    expect(after.shop?.purge_requested_at).not.toBeNull();
    expect(withoutPurgeRequest(after)).toEqual(withoutPurgeRequest(before));
    expect(await actionsOf(shop.id)).toEqual([REQUESTED]);
    expect(first.out).toContain('admin:purge-test-shops: 0 cancellati, 1 saltati.');

    const second = await run(['--ids', shop.id]);

    expect(second.code).toBe(0);
    expect(second.out).toContain(`${shop.id}: cancellato.`);
    await expectPurged(shop, [REQUESTED, PURGED]);
  });

  it('BIL-013: se il negozio smette di essere di prova dopo i file (un’altra sessione), purgeShopAsOwner non chiama purge_shop e il comando lo salta con «nel database il negozio è cambiato dopo i controlli», senza ritirare purge_requested_at; uscita 3 (R3-2)', async () => {
    const shop = await newShop('db', { files: false });
    const before = await snapshot(shop.id);

    const result = await run(['--ids', shop.id], { deleteFiles: setNotTest });

    expect(result.code).toBe(3);
    expect(lineStartingWith(result.err, `${shop.id}: saltato:`)).toContain(
      'nel database il negozio è cambiato dopo i controlli',
    );
    const after = await snapshot(shop.id);
    expect(after.counts).toEqual(before.counts);
    expect(after.shop).toMatchObject({ is_test: false });
    expect(after.shop?.purge_requested_at).not.toBeNull();
    expect(await userExists(shop.userId)).toBe(true);
    expect(await actionsOf(shop.id)).toEqual([REQUESTED]);
  });

  it.each(CHANGES_AFTER_FILES)(
    'BIL-013: se dopo i file %s, purgeShopAsOwner non chiama purge_shop e il comando salta il negozio con «nel database il negozio è cambiato dopo i controlli», senza ritirare la richiesta; uscita 3 (R3-2)',
    async (_label, tag, change, expectChanged) => {
      const shop = await newShop(`r32-${tag}`, { files: false });
      const before = await snapshot(shop.id);
      const changed: { subscriptionId: string | null } = { subscriptionId: null };

      const result = await run(['--ids', shop.id], {
        deleteFiles: async (shopId) => {
          changed.subscriptionId = await change(shopId);
        },
      });

      expect(result.code).toBe(3);
      expect(lineStartingWith(result.err, `${shop.id}: saltato:`)).toContain(
        'nel database il negozio è cambiato dopo i controlli',
      );
      expect(result.out).not.toContain(`${shop.id}: cancellato.`);
      expect(result.out).toContain('admin:purge-test-shops: 0 cancellati, 1 saltati.');
      const after = await snapshot(shop.id);
      expect(after.counts).toEqual(before.counts);
      expectChanged(after, changed.subscriptionId);
      expect(await userExists(shop.userId)).toBe(true);
      expect(await actionsOf(shop.id)).toEqual([REQUESTED]);
      expect(result.stripe.keys).toEqual([]);
    },
  );

  it('BIL-013: un negozio la cui richiesta di cancellazione un’altra sessione azzera fra la richiesta e la rilettura è saltato con «il negozio è cambiato durante il comando», senza cancellare i suoi file né ritirare la richiesta; il negozio precedente si cancella; uscita 3', async () => {
    const x = await newShop('rq-x', { files: false });
    const y = await newShop('rq-y', { files: false });
    const yBefore = await snapshot(y.id);
    const asked: string[] = [];
    // La rilettura di Y è la prima testShopTargets con il solo id di Y: la scelta iniziale ha X e Y, il ricontrollo di
    // purgeShopAsOwner ha l'id come testo, non come elenco.
    const hits = beforeFirstQuery(
      ({ text, values }) => text.includes('LEFT JOIN public.subscriptions') && isIdList(values[0], [y.id]),
      () => changeShop([['UPDATE public.shops SET purge_requested_at = NULL WHERE id = $1::uuid', [y.id]]]),
    );

    const result = await run(['--ids', `${x.id},${y.id}`], {
      deleteFiles: async (shopId) => {
        asked.push(shopId);
      },
    });

    expect(hits()).toBe(1);
    expect(result.code).toBe(3);
    expect(asked).toEqual([x.id]);
    expect(result.out).toContain(`${x.id}: cancellato.`);
    await expectPurged(x);
    expect(lineStartingWith(result.err, `${y.id}: saltato:`)).toContain('il negozio è cambiato durante il comando');
    const yAfter = await snapshot(y.id);
    expect(yAfter.counts).toEqual(yBefore.counts);
    expect(yAfter.shop).toMatchObject({ is_test: true, purge_requested_at: null });
    expect(await actionsOf(y.id)).toEqual([REQUESTED]);
    expect(result.out).toContain('admin:purge-test-shops: 1 cancellati, 1 saltati.');
  });

  it.each(DATABASE_FAILURES_BEFORE_FILES)(
    'BIL-013 OPS-020: un errore del database nella %s di un negozio lo salta con «errore del database (57P01)» senza fermare gli altri; uscita 3 (R3-1)',
    async (_step, tag, failingQuery, expectX) => {
      const x = await newShop(`r31-${tag}-x`);
      const y = await newShop(`r31-${tag}-y`);
      const xBefore = await snapshot(x.id);
      const rejected = failFirstQuery(failingQuery(x.id));

      const result = await run(['--ids', `${x.id},${y.id}`]);

      expect(rejected()).toBe(1);
      expect(result.code).toBe(3);
      expect(result.err).toContain(
        `${x.id}: saltato: errore del database (${FAILURE_CODE}); controlla il negozio e rilancia il comando.`,
      );
      expect(`${result.out}\n${result.err}`).not.toContain('terminating connection');
      expect(result.out).toContain(`${y.id}: cancellato.`);
      await expectPurged(y);
      expect(result.out).toContain('admin:purge-test-shops: 1 cancellati, 1 saltati.');
      await expectX(x.id, xBefore);
    },
  );

  it('BIL-013 OPS-020: se il ritiro della richiesta di un negozio saltato per Stripe non riesce, prima c’è la riga del motivo e poi una riga sua «la richiesta di cancellazione non è stata ritirata (57P01)», non «errore del database»; purge_requested_at resta impostato senza riga di ritiro; uscita 3 (R3-1)', async () => {
    const shop = await newShop('r31-ritiro');
    const subscriptionId = await attachSubscription(shop.id);
    const before = await snapshot(shop.id);
    const stripe = fakeStripe({ [subscriptionId]: { retrieve: ['missing'] } });
    // La riga test_shop_purge_withdrawn, scritta dopo l'UPDATE che azzera purge_requested_at, nella stessa transazione.
    const rejected = failFirstQuery(
      ({ text, values }) => text.includes('audit_platform') && text.includes(WITHDRAWN) && values.includes(shop.id),
    );

    const result = await run(['--ids', shop.id], { stripe });

    expect(rejected()).toBe(1);
    expect(result.code).toBe(3);
    expect(stripe.calls).toEqual([`retrieve:${subscriptionId}`]);
    const lines = result.err.split('\n');
    const reason = lines.findIndex((line) => line.startsWith(`${shop.id}: saltato:`));
    const withdrawal = lines.findIndex((line) =>
      line.startsWith(`${shop.id}: la richiesta di cancellazione non è stata ritirata (${FAILURE_CODE})`),
    );
    expect(reason).toBeGreaterThanOrEqual(0);
    expect(withdrawal).toBeGreaterThan(reason);
    expect(lines[reason]).toContain(`billing:reset-customer ${shop.id}`);
    expect(lines[withdrawal]).toContain('purge_requested_at resta impostato');
    expect(result.err).not.toContain(`${shop.id}: saltato: errore del database`);
    // Il ritiro si annulla con la sua riga: la richiesta resta, senza test_shop_purge_withdrawn.
    const after = await snapshot(shop.id);
    expect(withoutPurgeRequest(after)).toEqual(withoutPurgeRequest(before));
    expect(after.shop?.purge_requested_at).not.toBeNull();
    expect(await actionsOf(shop.id)).toEqual([REQUESTED]);
    expect(result.out).toContain('admin:purge-test-shops: 0 cancellati, 1 saltati.');
  });

  it.each(PURGE_SHOP_FAILURES)(
    'BIL-013: un errore del database in purge_shop (%s) salta il negozio dicendo che i file sono già stati cancellati; purge_requested_at resta e un nuovo giro lo cancella senza una seconda richiesta (decisione 5)',
    async (_label, tag, failure, code) => {
      const shop = await newShop(`r31-purge-${tag}`);
      const before = await snapshot(shop.id);
      const rejected = failFirstQuery(
        ({ text, values }) => text.includes('public.purge_shop(') && values.includes(shop.id),
        failure,
      );

      const first = await run(['--ids', shop.id]);

      expect(rejected()).toBe(1);
      expect(first.code).toBe(3);
      expect(lineStartingWith(first.err, `${shop.id}: saltato:`)).toContain(
        `la cancellazione nel database non è riuscita (${code}); i file sono già stati cancellati`,
      );
      expect(first.err).not.toContain('errore del database (');
      expect(first.out).toContain('admin:purge-test-shops: 0 cancellati, 1 saltati.');
      const after = await snapshot(shop.id);
      expect(after.counts).toEqual(before.counts);
      expect(after.files).toEqual([]);
      expect(after.shop?.purge_requested_at).not.toBeNull();
      expect(await actionsOf(shop.id)).toEqual([REQUESTED]);
      expect(await userExists(shop.userId)).toBe(true);

      vi.restoreAllMocks();
      const second = await run(['--ids', shop.id]);

      expect(second.code).toBe(0);
      expect(second.out).toContain(`${shop.id}: cancellato.`);
      await expectPurged(shop, [REQUESTED, PURGED]);
    },
  );

  it('BIL-013: un errore del database nella scelta iniziale dei negozi, prima di ogni negozio, esce con 1 (errore imprevisto, decisione 7) senza riepilogo e senza toccare nulla: non diventa «negozio inesistente»', async () => {
    const a = await newShop('sc-a', { files: false });
    const b = await newShop('sc-b', { files: false });
    const aBefore = await snapshot(a.id);
    const bBefore = await snapshot(b.id);
    // La scelta iniziale è la sola testShopTargets con tutti e due gli id: ogni rilettura ne ha uno solo.
    const rejected = failFirstQuery(
      ({ text, values }) => text.includes('LEFT JOIN public.subscriptions') && isIdList(values[0], [a.id, b.id]),
    );

    const result = await run(['--ids', `${a.id},${b.id}`]);

    expect(rejected()).toBe(1);
    expect(result.code).toBe(1);
    expect(result.err).toContain(`Comando ${NAME} non riuscito`);
    expect(result.err).toContain(FAILURE_CODE);
    expect(result.err).not.toContain('negozio inesistente');
    expect(result.out).not.toContain('cancellati,');
    expect(await snapshot(a.id)).toEqual(aBefore);
    expect(await snapshot(b.id)).toEqual(bBefore);
    expect(await platformRows(a.id)).toEqual([]);
    expect(await platformRows(b.id)).toEqual([]);
    expect(result.stripe.keys).toEqual([]);
  });
});

/**
 * Gli errori con testo libero che fanno saltare un negozio (05, nota della fase codice di BIL-T09: solo tipi e codici,
 * fatti di lettere, cifre e «_»; 00 §4.2): descrizione, etichetta del negozio, preparazione (un abbonamento con lo
 * Stripe finto, oppure la cancellazione dei file che fallisce) e il testo atteso nella riga del negozio saltato.
 */
const FREE_TEXT_FAILURES: readonly (readonly [string, string, (shopId: string) => Promise<RunOptions>, string])[] = [
  [
    'un errore di Stripe con un tipo e un codice che non è fatto di lettere, cifre e «_»',
    'st-cod',
    async (shopId) => {
      const subscriptionId = await attachSubscription(shopId);
      const error = Object.assign(new Error(`No such subscription ${FREE_TEXT}`), {
        type: 'StripeInvalidRequestError',
        code: 'codice con spazi',
      });
      return { stripe: fakeStripe({ [subscriptionId]: { retrieve: [error] } }) };
    },
    "Stripe non ha risposto alla lettura dell'abbonamento (StripeInvalidRequestError).",
  ],
  [
    'un errore di Stripe senza tipo né codice',
    'st-nul',
    async (shopId) => {
      const subscriptionId = await attachSubscription(shopId);
      return { stripe: fakeStripe({ [subscriptionId]: { retrieve: [new Error(FREE_TEXT)] } }) };
    },
    "Stripe non ha risposto alla lettura dell'abbonamento (errore).",
  ],
  [
    'un errore dei file con il code di Node',
    'fi-node',
    async () => ({
      deleteFiles: async () => {
        throw Object.assign(new Error(`connect ECONNREFUSED 10.9.8.7:9000 ${FREE_TEXT}`), { code: 'ECONNREFUSED' });
      },
    }),
    'la cancellazione dei file non è riuscita (ECONNREFUSED);',
  ],
  [
    'un errore dei file con un code che non è fatto di lettere, cifre e «_» e un nome che lo è',
    'fi-nome',
    async () => ({
      deleteFiles: async () => {
        throw Object.assign(new Error(FREE_TEXT), { code: `codice con spazi ${FREE_TEXT}`, name: 'AccessDenied' });
      },
    }),
    'la cancellazione dei file non è riuscita (AccessDenied);',
  ],
  [
    'uno StorageError dell’archivio, con passo e codice',
    'fi-arch',
    async () => ({
      deleteFiles: async () => {
        throw new StorageError('list', 'AccessDenied');
      },
    }),
    'la cancellazione dei file non è riuscita (list, AccessDenied);',
  ],
];

describe('admin:purge-test-shops: nelle righe dei negozi saltati solo tipi e codici degli errori (05, nota della fase codice di BIL-T09; 00 §4.2)', () => {
  it.each(FREE_TEXT_FAILURES)(
    'BIL-013: le righe dei negozi saltati riportano solo tipi e codici degli errori, mai il loro testo (%s); uscita 3',
    async (_label, tag, prepare, expected) => {
      const shop = await newShop(`cod-${tag}`, { files: false });
      const options = await prepare(shop.id);

      const result = await run(['--ids', shop.id], options);

      expect(result.code).toBe(3);
      const line = lineStartingWith(result.err, `${shop.id}: saltato:`);
      expect(line).toContain(expected);
      // resource_missing si riconosce dal codice, mai dal messaggio («No such subscription …»).
      expect(line).not.toContain('billing:reset-customer');
      expectOnlyCodes(result);
      expect(result.out).toContain('admin:purge-test-shops: 0 cancellati, 1 saltati.');
    },
  );
});

/** Gli usi sbagliati: descrizione e argomenti, costruiti con l'id di un negozio di prova del test. */
const BAD_USES: readonly (readonly [string, (shopId: string) => string[]])[] = [
  ['--ids senza valore', () => ['--ids']],
  ['--ids con un valore vuoto', () => ['--ids', '']],
  ['--ids= con un valore vuoto', () => ['--ids=']],
  ['--ids con sole virgole', () => ['--ids', ',,']],
  ['un elemento vuoto dopo l’id', (shopId) => ['--ids', `${shopId},`]],
  ['un valore che non è un uuid accanto all’id', (shopId) => ['--ids', `${shopId},non-un-uuid`]],
  ['--ids ripetuto', (shopId) => ['--ids', shopId, '--ids', shopId]],
  ['un’opzione sconosciuta', (shopId) => ['--ids', shopId, '--tutti']],
];

describe('admin:purge-test-shops: chiave Stripe e argomenti non validi, nulla toccato (decisione 7 del piano di BIL-T09)', () => {
  it.each([
    ['senza STRIPE_SECRET_KEY', undefined],
    ['con il segnaposto', 'placeholder-stripe-secret'],
    ['con una chiave reale', LIVE_KEY],
    ['con una chiave sk_test_ che contiene CAMBIA', 'sk_test_CAMBIA'],
  ] as const)(
    'BIL-013: %s il comando esce con 2, nomina STRIPE_SECRET_KEY senza il valore e non tocca nulla',
    async (_label, key) => {
      const shop = await newShop('chiave');
      await attachSubscription(shop.id);
      const before = await snapshot(shop.id);
      const stripe = fakeStripe();

      const result = await run(['--ids', shop.id], { stripe, env: { STRIPE_SECRET_KEY: key } });

      expect(result.code).toBe(2);
      expect(result.err).toContain('STRIPE_SECRET_KEY');
      if (key !== undefined) expect(`${result.out}\n${result.err}`).not.toContain(key);
      expect(stripe.keys).toEqual([]);
      expect(await snapshot(shop.id)).toEqual(before);
      expect(await platformRows(shop.id)).toEqual([]);
    },
  );

  it.each(BAD_USES)(
    'BIL-013: con %s il comando esce con 2, scrive l’uso di --ids e non tocca nulla',
    async (_label, argsFor) => {
      const shop = await newShop('uso');
      await attachSubscription(shop.id);
      const before = await snapshot(shop.id);
      const stripe = fakeStripe();

      const result = await run(argsFor(shop.id), { stripe });

      expect(result.code).toBe(2);
      expect(result.err).toContain('--ids');
      expect(stripe.keys).toEqual([]);
      expect(await snapshot(shop.id)).toEqual(before);
      expect(await platformRows(shop.id)).toEqual([]);
    },
  );
});

describe('scelta dei negozi di prova e richiesta di cancellazione (src/server/db/purge-cli.ts)', () => {
  it('BIL-013: testShopTargets(…, "all") elenca in ordine di id tutti i negozi is_test, con purge_requested_at e l’abbonamento, nessun negozio che non è di prova, e non cambia nulla', async () => {
    const plain = await newShop('sel-a', { files: false });
    const requested = await newShop('sel-b', { purgeRequested: true, files: false });
    const subscriptionId = await attachSubscription(requested.id);
    const real = await newShop('sel-c', { isTest: false, files: false });
    const mine = [plain, requested, real];
    const before = await Promise.all(mine.map((shop) => snapshot(shop.id)));

    const targets: readonly TestShopTarget[] = await testShopTargets(ownerConnection(), 'all');

    const ids = targets.map((target) => target.id);
    expect(ids).toEqual([...ids].sort());
    expect(targets.every((target) => target.isTest)).toBe(true);
    expect(targets.find((target) => target.id === plain.id)).toEqual({
      id: plain.id,
      isTest: true,
      purgeRequestedAt: null,
      subscriptionId: null,
    });
    const found = targets.find((target) => target.id === requested.id);
    expect(found).toMatchObject({ id: requested.id, isTest: true, subscriptionId });
    expect(found?.purgeRequestedAt).toBeInstanceOf(Date);
    expect(ids).not.toContain(real.id);
    expect(await Promise.all(mine.map((shop) => snapshot(shop.id)))).toEqual(before);
    for (const shop of mine) expect(await platformRows(shop.id)).toEqual([]);
  });

  it('BIL-013: testShopTargets con un elenco di id dà i negozi esistenti fra quelli, di prova o no, senza gli id che non hanno un negozio', async () => {
    const test = await newShop('lst-a', { files: false });
    const real = await newShop('lst-b', { isTest: false, files: false });
    const missing = randomUUID();
    const byId = (x: { id: string }, y: { id: string }) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);

    const targets: readonly TestShopTarget[] = await testShopTargets(ownerConnection(), [real.id, missing, test.id]);

    expect([...targets].sort(byId)).toEqual(
      [
        { id: test.id, isTest: true, purgeRequestedAt: null, subscriptionId: null },
        { id: real.id, isTest: false, purgeRequestedAt: null, subscriptionId: null },
      ].sort(byId),
    );
  });

  it('BIL-013: requestTestShopPurge imposta purge_requested_at solo su un negozio is_test che non l’ha già, con la riga test_shop_purge_requested, e dice se l’ha impostato; withdrawTestShopPurgeRequest lo riporta a nullo con la riga test_shop_purge_withdrawn', async () => {
    const real = await newShop('rq-a', { isTest: false, files: false });
    const test = await newShop('rq-b', { files: false });
    const missing = randomUUID();
    strayIds.push(missing);
    const realBefore = await snapshot(real.id);

    expect(await requestTestShopPurge(ownerConnection(), real.id)).toBe(false);
    expect(await requestTestShopPurge(ownerConnection(), missing)).toBe(false);
    expect(await snapshot(real.id)).toEqual(realBefore);
    expect(await platformRows(real.id)).toEqual([]);
    expect(await platformRows(missing)).toEqual([]);

    expect(await requestTestShopPurge(ownerConnection(), test.id)).toBe(true);
    const requested = await snapshot(test.id);
    expect(requested.shop?.purge_requested_at).not.toBeNull();
    expect(await requestTestShopPurge(ownerConnection(), test.id)).toBe(false);
    expect(await snapshot(test.id)).toEqual(requested);
    expect(await actionsOf(test.id)).toEqual([REQUESTED]);

    await withdrawTestShopPurgeRequest(ownerConnection(), test.id);

    expect((await snapshot(test.id)).shop?.purge_requested_at).toBeNull();
    const rows = await platformRows(test.id);
    expect(rows.map((row) => row.action)).toEqual([REQUESTED, WITHDRAWN]);
    for (const row of rows) expect(row).toMatchObject({ actor_type: 'system', object_type: 'shop' });
  });

  it('BIL-013: requestTestShopPurge, withdrawTestShopPurgeRequest e purgeShopAsOwner aspettano un blocco al più 30 secondi (nota della fase codice, come admin:grant): ciascuna in una sua transazione che come prima istruzione porta lock_timeout a 30 secondi, in vigore per tutte le istruzioni seguenti e non oltre il COMMIT', async () => {
    const shop = await newShop('lt-a', { files: false });
    const { pool } = ownerConnection();

    const requested = await recordLockTimeouts(pool, () => requestTestShopPurge(ownerConnection(), shop.id));
    expect(requested.result).toBe(true);
    expectLockTimeoutTransaction(requested, /^UPDATE public\.shops SET purge_requested_at = now\(\)/);

    const withdrawn = await recordLockTimeouts(pool, () => withdrawTestShopPurgeRequest(ownerConnection(), shop.id));
    expectLockTimeoutTransaction(withdrawn, /FOR UPDATE$/);
    expect((await snapshot(shop.id)).shop?.purge_requested_at).toBeNull();

    expect(await requestTestShopPurge(ownerConnection(), shop.id)).toBe(true);
    const purged = await recordLockTimeouts(pool, () => purgeShopAsOwner(ownerConnection(), shop.id, null));
    expect(purged.result).toBe(true);
    expectLockTimeoutTransaction(purged, /public\.purge_shop\(/);
    await expectPurged(shop, [REQUESTED, WITHDRAWN, REQUESTED, PURGED]);
  });

  it('BIL-013 OPS-020: le righe test_shop_purge_requested e test_shop_purge_withdrawn hanno attore system senza utente, oggetto il negozio e before/after con purgeRequestedAt: la richiesta da null al valore scritto, il ritiro dal valore ritirato a null', async () => {
    const shop = await newShop('aud', { files: false });
    expect(await requestTestShopPurge(ownerConnection(), shop.id)).toBe(true);
    // Come testo: un Date di JavaScript perderebbe i microsecondi di now().
    const requested = await owner().query<{ at: string | null }>(
      'SELECT purge_requested_at::text AS at FROM public.shops WHERE id = $1::uuid',
      [shop.id],
    );
    const at = requested.rows[0]?.at;
    expect(at).toEqual(expect.any(String));
    await withdrawTestShopPurgeRequest(ownerConnection(), shop.id);

    // I valori di purgeRequestedAt si confrontano come timestamptz con quello letto da shops.
    const rows = await owner().query(
      `SELECT action, actor_type, actor_user_id, object_type, object_id, before, after,
              (before->>'purgeRequestedAt')::timestamptz = $2::timestamptz AS before_is_request,
              (after->>'purgeRequestedAt')::timestamptz = $2::timestamptz AS after_is_request
         FROM public.audit_log
        WHERE shop_id IS NULL AND object_id = $1
        ORDER BY created_at, id`,
      [shop.id, at],
    );

    expect(rows.rows).toEqual([
      {
        action: REQUESTED,
        actor_type: 'system',
        actor_user_id: null,
        object_type: 'shop',
        object_id: shop.id,
        before: { purgeRequestedAt: null },
        after: { purgeRequestedAt: expect.any(String) },
        before_is_request: null,
        after_is_request: true,
      },
      {
        action: WITHDRAWN,
        actor_type: 'system',
        actor_user_id: null,
        object_type: 'shop',
        object_id: shop.id,
        before: { purgeRequestedAt: expect.any(String) },
        after: { purgeRequestedAt: null },
        before_is_request: true,
        after_is_request: null,
      },
    ]);
  });

  it('BIL-013 OPS-020: withdrawTestShopPurgeRequest non cambia nulla e non scrive righe senza una richiesta da ritirare (negozio di prova senza richiesta, negozio non di prova con purge_requested_at, id inesistente, secondo ritiro)', async () => {
    const test = await newShop('wd-a', { files: false });
    const real = await newShop('wd-b', { isTest: false, purgeRequested: true, files: false });
    const missing = randomUUID();
    strayIds.push(missing);
    const testBefore = await snapshot(test.id);
    const realBefore = await snapshot(real.id);
    expect(realBefore.shop?.purge_requested_at).not.toBeNull();

    for (const id of [test.id, real.id, missing]) await withdrawTestShopPurgeRequest(ownerConnection(), id);

    expect(await snapshot(test.id)).toEqual(testBefore);
    expect(await snapshot(real.id)).toEqual(realBefore);
    for (const id of [test.id, real.id, missing]) expect(await platformRows(id)).toEqual([]);

    expect(await requestTestShopPurge(ownerConnection(), test.id)).toBe(true);
    await withdrawTestShopPurgeRequest(ownerConnection(), test.id);
    await withdrawTestShopPurgeRequest(ownerConnection(), test.id);

    expect(await actionsOf(test.id)).toEqual([REQUESTED, WITHDRAWN]);
    expect((await snapshot(test.id)).shop?.purge_requested_at).toBeNull();
  });
});

describe('purgeShopAsOwner mentre un’altra transazione tiene la riga del negozio (R3-2 delle note della fase codice di BIL-T09)', () => {
  it('BIL-013: purgeShopAsOwner ricontrolla il negozio sotto il blocco della sua riga: se un’altra transazione la tiene e rende il negozio non di prova e chiuso da 400 giorni, aspetta il suo COMMIT, vede il cambiamento e restituisce false senza chiamare purge_shop (R3-2)', async () => {
    const shop = await newShop('r32-blocco', { files: false });
    expect(await requestTestShopPurge(ownerConnection(), shop.id)).toBe(true);
    const before = await snapshot(shop.id);

    const outcome = await whileRivalHolds(
      [[`UPDATE public.shops SET is_test = false, ${CLOSED_LONG_AGO} WHERE id = $1::uuid`, [shop.id]]],
      () => purgeShopAsOwner(ownerConnection(), shop.id, null),
    );

    expect(outcome).toEqual({ value: false });
    const after = await snapshot(shop.id);
    expect(after.counts).toEqual(before.counts);
    expect(after.shop).toMatchObject({ is_test: false, status: 'closed' });
    expect(after.shop?.purge_requested_at).not.toBeNull();
    expect(await userExists(shop.userId)).toBe(true);
    expect(await actionsOf(shop.id)).toEqual([REQUESTED]);
  });

  // Il rivale fa come billing_apply_state (drizzle/0031): blocca la riga del negozio (FOR NO KEY UPDATE), poi scrive
  // l'abbonamento in subscriptions e, se il negozio non è closed, ne aggiorna lo stato. Il ricontrollo parte quando il
  // rivale ha già scritto l'abbonamento senza confermarlo, e si ferma sulla riga del negozio. In READ COMMITTED,
  // un'istruzione che ha aspettato il blocco vede poi la versione confermata della sola riga bloccata: la riga di
  // subscriptions del suo join resta quella dell'istantanea di partenza, senza l'abbonamento. Il ricontrollo deve
  // quindi leggere l'abbonamento con un'istruzione a parte, dopo aver preso il blocco. Uno che lo legge nella stessa
  // istruzione del blocco (SELECT … LEFT JOIN subscriptions … FOR UPDATE OF s) restituisce true, e purge_shop cancella
  // il negozio con l'abbonamento appena collegato: proprio il caso che R3-2 vuole fermare.
  it.each([
    ['la riga del negozio è solo bloccata', 'blocco', false],
    ['la riga del negozio è bloccata e aggiornata, come fa billing_apply_state', 'stato', true],
  ] as const)(
    'BIL-013: un abbonamento scritto da una transazione che tiene la riga del negozio quando parte il ricontrollo (%s) fa restituire false a purgeShopAsOwner: aspetta il COMMIT, vede l’abbonamento e non chiama purge_shop; il negozio resta intatto (R3-2)',
    async (_label, tag, updatesShop) => {
      const shop = await newShop(`r32-sub-${tag}`, { files: false });
      expect(await requestTestShopPurge(ownerConnection(), shop.id)).toBe(true);
      const before = await snapshot(shop.id);
      const { statement, subscriptionId } = newSubscription(shop.id);
      const statements: Statement[] = [
        ['SELECT 1 FROM public.shops WHERE id = $1::uuid FOR NO KEY UPDATE', [shop.id]],
        statement,
      ];
      if (updatesShop) {
        statements.push([
          `UPDATE public.shops SET status = 'active', status_changed_at = now() WHERE id = $1::uuid`,
          [shop.id],
        ]);
      }

      const outcome = await whileRivalHolds(statements, () => purgeShopAsOwner(ownerConnection(), shop.id, null));

      expect(outcome).toEqual({ value: false });
      const after = await snapshot(shop.id);
      expect(after.counts).toEqual(before.counts);
      expect(after.subscription).toMatchObject({ stripe_subscription_id: subscriptionId, stripe_status: 'active' });
      expect(after.shop).toMatchObject({ is_test: true, status: updatesShop ? 'active' : 'trial' });
      expect(after.shop?.purge_requested_at).not.toBeNull();
      expect(await userExists(shop.userId)).toBe(true);
      expect(await actionsOf(shop.id)).toEqual([REQUESTED]);
    },
  );
});

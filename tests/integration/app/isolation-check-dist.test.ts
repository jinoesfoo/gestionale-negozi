import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeleteObjectCommand, ListObjectVersionsCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '@/migrate';
import { createFixtureShop, type FixtureShop, SHOP_DATA_FIXTURES } from '@/server/db/isolation/fixtures';
import { createAppBoss } from '@/server/jobs/boss';
import { ensureQueues } from '@/server/jobs/queues';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import { deleteTestShops } from '../../fixtures/shops';
import { type TestEnv, validCliEnv } from '../../fixtures/env';

// dist/isolation-check.js e `dist/cli.js admin:purge-test-shops` costruiti con tsup ed eseguiti come nell'immagine
// (05 BIL-T09: «dist/isolation-check.js passa su un database di test e fallisce se si rimuove una policy», e il comando
// senza --ids; note del piano di BIL-T09, decisioni 5, 7, 9, 10 e 14; 02 NEG-002, NEG-003, NEG-004 e NEG-012; 09 C12;
// 05 BIL-013). La build va in una cartella temporanea come in tests/unit/build/dist.test.ts (accanto ai file un
// package.json con "type": "module"), e i due programmi girano con spawnSync, un tempo massimo e un ambiente esplicito,
// mai quello dei test: l'ambiente valido del CLI (tests/fixtures/env.ts) con DATABASE_OWNER_URL (app_owner) e
// ISOLATION_APP_DATABASE_URL (app_user) verso il database della prova, le variabili S3 di .env.test (l'emulatore di
// infra/compose.dev.yml, bucket condiviso app-dev, con il versioning) e una STRIPE_SECRET_KEY sk_test_ finta: nessuna
// chiamata a Stripe, perché le righe di subscriptions delle fixture non hanno id.
// - Sul database di test condiviso (decisione 10): con altri due negozi di prova (uno con purge_requested_at, uno
//   senza) isolation-check esce con 0 e «nessuna violazione», e alla fine cancella con purge_shop i soli due negozi che
//   ha creato, letti dalla riga «isolation-check: negozi di prova creati: <idA>, <idB>.»: nessuna loro riga in nessuna
//   tabella con shop_id, una riga di piattaforma shop_purged per negozio; gli altri due negozi di prova restano come
//   erano, senza righe di piattaforma (isolation-check non usa mai la scelta «tutti», decisione 7).
// - Sul database usa e getta app_isolation_check, preparato come app: le istruzioni per database di
//   infra/postgres/roles.sql.tpl (lette dal file: permessi sul database, proprietario e permessi dello schema public,
//   permessi predefiniti di app_owner; ruoli e search_path valgono per il cluster e ci sono già), le migrazioni con
//   runMigrations e lo schema pgboss creato da pg-boss come app_jobs, con le code di ensureQueues come nel setup dei
//   test, così il confronto di NEG-012 vale come sul database condiviso. Prima isolation-check passa; con S3_ENDPOINT
//   su una porta dove non risponde nessuno i controlli passano ma la cancellazione dei file no: esce con 1, i due
//   negozi creati restano con purge_requested_at e una riga di standard error suggerisce
//   «admin:purge-test-shops --ids <idA>,<idB>» (la prova li toglie alla fine, come resti); tolta l'unica policy di
//   invitations esce con 1, una riga di standard error nomina la tabella, e cancella lo stesso i suoi negozi; poi
//   admin:purge-test-shops senza --ids cancella tutti i negozi di prova del database (righe, file sotto shops/<id>/ in
//   tutte le versioni e delete marker, utenti rimasti senza negozi, righe di piattaforma test_shop_purge_requested e
//   shop_purged) e lascia intatti il negozio che non è di prova, anche se chiuso da 400 giorni e quindi cancellabile da
//   purge_shop (lo esclude la scelta dei negozi), i suoi file e il suo utente, che era anche membro di un negozio di
//   prova; rilanciato, senza più negozi di prova, esce con 0 e una riga «nessun negozio di prova».
// Le prove del database usa e getta girano in ordine sullo stesso database (la terza toglie la policy: le due prima la
// trovano). I negozi del database condiviso hanno sottodomini casuali e si cancellano per id alla fine, con le righe di
// piattaforma che li nominano; i file della prova si tolgono dal bucket per prefisso; il database usa e getta si elimina
// alla fine (e all'inizio, per i resti di un'esecuzione interrotta). I valori dell'ambiente dei programmi (quelli di
// .env.test sono veri) non si stampano mai: run() controlla le uscite per primo e nomina solo le variabili. In fase
// test isolation-check è ancora il segnaposto («non ancora disponibile», uscita 1) e il comando risponde 64: le prove
// falliscono sui codici d'uscita e sulle righe attese.

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const TSUP = join(ROOT, 'node_modules/tsup/dist/cli-default.js');
const ROLES_TEMPLATE = join(ROOT, 'infra/postgres/roles.sql.tpl');
const THROWAWAY_DB = 'app_isolation_check';
const BUILD_TIMEOUT_MS = 180_000;
const SETUP_TIMEOUT_MS = 180_000;
const RUN_TIMEOUT_MS = 120_000;
/**
 * Una prova esegue un programma costruito, più le query di preparazione e di controllo (la prova del comando senza
 * --ids lo esegue due volte, e ha RUN_TIMEOUT_MS in più).
 */
const TEST_TIMEOUT_MS = RUN_TIMEOUT_MS + 60_000;
const FAKE_STRIPE_KEY = 'sk_test_' + 'VALORE-PROVA-BILT09';
const S3_VARIABLES = ['S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const;
/** Un indirizzo dell'archivio valido per lo schema, su una porta dove non risponde nessuno. */
const UNREACHABLE_S3_ENDPOINT = 'http://127.0.0.1:1';
/** La tabella di negozio di cui si toglie l'unica policy, sul database usa e getta. */
const POLICY_TABLE = 'invitations';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const CREATED_LINE = new RegExp(`^isolation-check: negozi di prova creati: (${UUID}), (${UUID})\\.$`, 'm');

const owner = () => rolePool('owner');
const onThrowaway = () => rolePool('owner', THROWAWAY_DB);

let outDir: string | undefined;
let s3: S3Client | undefined;

beforeAll(() => {
  outDir = mkdtempSync(join(tmpdir(), 'bil-t09-dist-'));
  execFileSync(process.execPath, [TSUP, '--out-dir', outDir], { cwd: ROOT, stdio: 'pipe' });
  writeFileSync(join(outDir, 'package.json'), '{ "type": "module" }\n');
}, BUILD_TIMEOUT_MS);

afterAll(async () => {
  s3?.destroy();
  await closeRolePools();
  if (outDir !== undefined) rmSync(outDir, { recursive: true, force: true });
});

/** Un sottodominio valido e unico per questo file. */
const sub = (label: string) => `bil-t09-${label}-${randomUUID().slice(0, 8)}`;

/** Un nome tra virgolette doppie, per i nomi letti dal catalogo. */
const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Una variabile caricata dal setup dei test di integrazione (.env.test); l'errore nomina la variabile, non il valore. */
function testVariable(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`Manca ${name}: il setup dei test di integrazione carica .env.test.`);
  }
  return value;
}

/**
 * L'ambiente dei programmi costruiti verso il database dato (senza: quello di test condiviso): il CLI valido, le
 * connessioni di app_owner e di app_user, l'emulatore S3 e la chiave Stripe finta. Nient'altro di process.env.
 */
function programEnv(database?: string): TestEnv {
  const env: TestEnv = {
    ...validCliEnv(),
    DATABASE_OWNER_URL: testDatabaseUrl('owner', database),
    ISOLATION_APP_DATABASE_URL: testDatabaseUrl('app', database),
    STRIPE_SECRET_KEY: FAKE_STRIPE_KEY,
  };
  for (const name of S3_VARIABLES) env[name] = testVariable(name);
  return env;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Le due uscite, per i messaggi delle asserzioni. */
const output = (result: Run) => `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`;

/**
 * `node <cartella>/<file> <argomenti>` con solo l'ambiente dato, come nell'immagine. Per primo il controllo che nessuna
 * uscita riporti un valore dell'ambiente (quelli di .env.test e .env.test.owner sono veri: indirizzi dei database con
 * le password, chiavi S3): l'errore nomina solo le variabili, mai i valori. Solo dopo vengono i controlli che possono
 * riportare le uscite nei messaggi (segnale qui, codice d'uscita nelle prove).
 */
function run(file: string, args: readonly string[], env: TestEnv): Run {
  if (outDir === undefined) throw new Error('La build di dist non è stata eseguita.');
  const result = spawnSync(process.execPath, [join(outDir, file), ...args], {
    cwd: outDir,
    env: env as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: RUN_TIMEOUT_MS,
  });
  // Le uscite mancano solo se il processo non è partito (result.error, controllato subito dopo).
  const printed = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  const leaked = Object.entries(env)
    .filter(([, value]) => typeof value === 'string' && value.length >= 8 && printed.includes(value))
    .map(([name]) => name);
  if (leaked.length > 0) throw new Error(`${file} ha scritto il valore di ${leaked.join(', ')}`);
  if (result.error) throw result.error;
  expect(result.signal, `${file} interrotto; stderr: ${result.stderr}`).toBeNull();
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** I due negozi della riga «isolation-check: negozi di prova creati: <idA>, <idB>.», oppure nessuno. */
function createdShops(result: Run): string[] {
  const match = CREATED_LINE.exec(result.stdout);
  return match === null ? [] : [match[1]!, match[2]!];
}

/** I negozi dati che esistono ancora, per id. */
async function existingShops(pool: Pool, ids: readonly string[]): Promise<string[]> {
  const result = await pool.query<{ id: string }>(
    'SELECT id::text AS id FROM public.shops WHERE id = ANY($1::uuid[]) ORDER BY 1',
    [ids],
  );
  return result.rows.map((row) => row.id);
}

/** Le tabelle di public con una colonna shop_id (la scoperta di NEG-T05 e di purge_shop). */
async function shopIdTables(pool: Pool): Promise<string[]> {
  const result = await pool.query<{ table: string }>(
    `SELECT DISTINCT c.relname::text AS "table"
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'shop_id' AND a.attnum > 0 AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      ORDER BY 1`,
  );
  return result.rows.map((row) => row.table);
}

/** Il numero di righe dei negozi dati in ogni tabella con shop_id, letto dal proprietario (senza RLS). */
async function shopRows(pool: Pool, shopIds: readonly string[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of await shopIdTables(pool)) {
    const result = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.${quoted(table)} WHERE shop_id = ANY($1::uuid[])`,
      [shopIds],
    );
    counts[table] = result.rows[0]?.n ?? -1;
  }
  return counts;
}

/** Lo stesso elenco di tabelle, tutte senza righe. */
const noRows = (counts: Record<string, number>) => Object.fromEntries(Object.keys(counts).map((table) => [table, 0]));

interface PlatformRow {
  action: string;
  object_id: string;
  actor_type: string;
  actor_user_id: string | null;
  object_type: string | null;
  after: unknown;
}

/** Le righe di piattaforma (shop_id nullo) che hanno come oggetto uno degli id dati. */
async function platformRows(pool: Pool, objectIds: readonly string[]): Promise<PlatformRow[]> {
  const result = await pool.query<PlatformRow>(
    `SELECT action, object_id, actor_type, actor_user_id, object_type, after
       FROM public.audit_log
      WHERE shop_id IS NULL AND object_id = ANY($1::text[])
      ORDER BY action, object_id`,
    [objectIds],
  );
  return result.rows;
}

/** La riga shop_purged di un negozio di prova con un solo utente, cancellato con lui (05 decisione 14). */
const purgedTestShop = (shopId: string) =>
  expect.objectContaining({
    action: 'shop_purged',
    object_id: shopId,
    actor_type: 'system',
    actor_user_id: null,
    object_type: 'shop',
    after: { isTest: true, deletedUsers: 1, archivedInvoices: 0 },
  });

/**
 * Cancella i negozi dati rimasti (un'esecuzione che non ha finito la pulizia) e gli utenti loro membri rimasti senza
 * membership e fuori da platform_admins, come farebbe purge_shop; le altre righe seguono il negozio (ON DELETE
 * CASCADE). Da BIL-T11 i negozi con righe di sdi_invoices (la fixture accepted) li cancella purge_shop
 * (deleteTestShops, tests/fixtures/shops.ts).
 */
async function removeShops(pool: Pool, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const members = await pool.query<{ user_id: string }>(
    'SELECT DISTINCT user_id FROM public.memberships WHERE shop_id = ANY($1::uuid[])',
    [ids],
  );
  await deleteTestShops(pool, ids);
  await pool.query(
    `DELETE FROM public."user" u
      WHERE u."id" = ANY($1::text[])
        AND NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = u."id")
        AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = u."id")`,
    [members.rows.map((row) => row.user_id)],
  );
}

/** Un negozio delle fixture inerti (src/server/db/isolation/fixtures.ts) con una riga in ogni tabella di negozio. */
async function fixtureShop(
  pool: Pool,
  label: string,
  options: { isTest: boolean; purgeRequested?: boolean },
): Promise<FixtureShop> {
  const shop = await createFixtureShop(pool, {
    subdomain: sub(label),
    name: `Negozio BIL-T09 ${label}`,
    userId: `bil-t09-dist-${randomUUID()}`,
    isTest: options.isTest,
    purgeRequested: options.purgeRequested ?? false,
  });
  for (const fixture of Object.values(SHOP_DATA_FIXTURES)) await fixture(pool, shop);
  return shop;
}

// --- Il bucket dell'emulatore ---------------------------------------------------------------------------------------

/** Il client dell'emulatore S3 per preparare e controllare i file della prova (stile path, checksum solo se richiesti). */
function testS3(): S3Client {
  s3 ??= new S3Client({
    endpoint: testVariable('S3_ENDPOINT'),
    region: testVariable('S3_REGION'),
    credentials: {
      accessKeyId: testVariable('S3_ACCESS_KEY_ID'),
      secretAccessKey: testVariable('S3_SECRET_ACCESS_KEY'),
    },
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return s3;
}

const filesPrefix = (shopId: string) => `shops/${shopId}/`;

/** Le versioni e i delete marker sotto il prefisso (poche: una pagina basta). */
async function fileVersions(prefix: string): Promise<{ key: string; versionId: string; deleteMarker: boolean }[]> {
  const page = await testS3().send(
    new ListObjectVersionsCommand({ Bucket: testVariable('S3_BUCKET'), Prefix: prefix }),
  );
  if (page.IsTruncated === true) throw new Error('Troppe versioni sotto il prefisso della prova.');
  return [
    ...(page.Versions ?? []).map((entry) => ({
      key: entry.Key ?? '',
      versionId: entry.VersionId ?? '',
      deleteMarker: false,
    })),
    ...(page.DeleteMarkers ?? []).map((entry) => ({
      key: entry.Key ?? '',
      versionId: entry.VersionId ?? '',
      deleteMarker: true,
    })),
  ];
}

async function putFile(key: string, body: string): Promise<void> {
  await testS3().send(new PutObjectCommand({ Bucket: testVariable('S3_BUCKET'), Key: key, Body: body }));
}

/** Toglie dal bucket condiviso ogni versione e delete marker sotto il prefisso (pulizia della prova). */
async function removeFiles(prefix: string): Promise<void> {
  for (const entry of await fileVersions(prefix)) {
    await testS3().send(
      new DeleteObjectCommand({ Bucket: testVariable('S3_BUCKET'), Key: entry.key, VersionId: entry.versionId }),
    );
  }
}

// --- Il database usa e getta ----------------------------------------------------------------------------------------

/**
 * Le istruzioni per database di infra/postgres/roles.sql.tpl, con il nome del database dato al posto di `app`: i
 * permessi sul database, il proprietario e i permessi dello schema public e i permessi predefiniti di app_owner. Ruoli
 * e search_path (CREATE ROLE, ALTER ROLE) valgono per tutto il cluster e ci sono già. Un'istruzione di un altro tipo
 * ferma la prova: il modello è cambiato, e la preparazione va riletta.
 */
function perDatabaseStatements(database: string): string[] {
  const statements = readFileSync(ROLES_TEMPLATE, 'utf8')
    .replace(/--[^\n]*/g, '')
    .split(';')
    .map((statement) => statement.replace(/\s+/g, ' ').trim())
    .filter((statement) => statement !== '');
  const selected: string[] = [];
  for (const statement of statements) {
    if (/^(CREATE|ALTER) ROLE /.test(statement)) continue;
    if (/^GRANT [A-Z, ]+ ON DATABASE app TO [a-z_, ]+$/.test(statement)) {
      selected.push(statement.replace(' ON DATABASE app ', ` ON DATABASE ${database} `));
    } else if (
      /^(ALTER SCHEMA public |REVOKE ALL ON SCHEMA public |GRANT USAGE ON SCHEMA public |ALTER DEFAULT PRIVILEGES FOR ROLE app_owner )/.test(
        statement,
      )
    ) {
      selected.push(statement);
    } else {
      throw new Error(
        'Istruzione di infra/postgres/roles.sql.tpl non prevista dalla preparazione: rileggi il modello.',
      );
    }
  }
  return selected;
}

/** Elimina il database usa e getta, dopo aver chiuso le connessioni dei pool (anche quelle verso di lui). */
async function dropThrowaway(): Promise<void> {
  await closeRolePools();
  await owner().query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`);
  await closeRolePools();
}

// --- Le prove -------------------------------------------------------------------------------------------------------

interface Bystander {
  id: string;
  is_test: boolean;
  purge_requested_at: Date | null;
}

describe('dist/isolation-check.js sul database di test condiviso', { timeout: TEST_TIMEOUT_MS }, () => {
  const bystanders: Bystander[] = [];
  /** I negozi creati da isolation-check, letti dalla sua uscita: la pulizia finale li cerca ancora. */
  const created: string[] = [];

  beforeAll(async () => {
    for (const [label, purgeRequested] of [
      ['con-richiesta', true],
      ['senza-richiesta', false],
    ] as const) {
      const result = await owner().query<Bystander>(
        `INSERT INTO public.shops (name, subdomain, is_test, purge_requested_at)
         VALUES ($1, $2, true, CASE WHEN $3::boolean THEN now() END)
         RETURNING id::text AS id, is_test, purge_requested_at`,
        [`Negozio di prova BIL-T09 ${label}`, sub(label), purgeRequested],
      );
      bystanders.push(result.rows[0]!);
    }
  });

  afterAll(async () => {
    const bystanderIds = bystanders.map((shop) => shop.id);
    await removeShops(owner(), created);
    await owner().query('DELETE FROM public.shops WHERE id = ANY($1::uuid[])', [bystanderIds]);
    await owner().query('DELETE FROM public.audit_log WHERE shop_id IS NULL AND object_id = ANY($1::text[])', [
      [...created, ...bystanderIds],
    ]);
  });

  it('NEG-002 NEG-003 NEG-004 NEG-012 BIL-013: esce con 0 e «nessuna violazione», cancella con purge_shop i due negozi di prova che ha creato (nessuna riga nelle tabelle con shop_id, una riga shop_purged ciascuno) e lascia com’erano gli altri negozi di prova, con e senza purge_requested_at', async () => {
    const result = run('isolation-check.js', [], programEnv());
    created.push(...createdShops(result));

    expect(result.status, output(result)).toBe(0);
    expect(result.stdout).toMatch(/^isolation-check: nessuna violazione\.$/m);
    expect(result.stdout).toMatch(/^isolation-check: negozi di prova cancellati\.$/m);
    expect(created, 'la riga dei negozi creati').toHaveLength(2);
    expect(new Set(created).size).toBe(2);

    // I negozi della prova non esistono più, né le loro righe in nessuna tabella con shop_id.
    expect(await existingShops(owner(), created)).toEqual([]);
    const rows = await shopRows(owner(), created);
    expect(Object.keys(rows)).toEqual(
      expect.arrayContaining(['audit_log', 'memberships', 'shop_secrets', POLICY_TABLE]),
    );
    expect(rows).toEqual(noRows(rows));
    // Li ha cancellati purge_shop, ciascuno con il suo utente delle fixture; la richiesta c'era già dalla creazione.
    const register = await platformRows(owner(), created);
    expect(register).toHaveLength(2);
    expect(register).toEqual(expect.arrayContaining(created.map(purgedTestShop)));

    // Gli altri negozi di prova restano com'erano: nessuna richiesta nuova, nessuna riga di piattaforma.
    const bystanderIds = bystanders.map((shop) => shop.id);
    const after = await owner().query<Bystander>(
      'SELECT id::text AS id, is_test, purge_requested_at FROM public.shops WHERE id = ANY($1::uuid[])',
      [bystanderIds],
    );
    expect(after.rows).toHaveLength(2);
    expect(after.rows).toEqual(expect.arrayContaining(bystanders));
    expect(
      bystanders.find((shop) => shop.purge_requested_at === null),
      'negozio senza richiesta',
    ).toBeDefined();
    expect(await platformRows(owner(), bystanderIds)).toEqual([]);
    for (const id of bystanderIds) expect(result.stdout + result.stderr).not.toContain(id);
  });
});

describe(
  'dist/isolation-check.js e admin:purge-test-shops su un database preparato come app',
  { timeout: TEST_TIMEOUT_MS },
  () => {
    /** I prefissi dei file messi nel bucket condiviso dalla prova del comando: la pulizia finale li svuota. */
    const prefixes: string[] = [];

    beforeAll(async () => {
      // DROP anche prima, per i resti di un'esecuzione interrotta.
      await owner().query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`);
      await owner().query(`CREATE DATABASE ${THROWAWAY_DB}`);
      for (const statement of perDatabaseStatements(THROWAWAY_DB)) await onThrowaway().query(statement);
      await runMigrations(testDatabaseUrl('owner', THROWAWAY_DB));
      // Lo schema pgboss lo crea pg-boss come app_jobs, con le code del progetto, come per il database condiviso.
      const boss = createAppBoss(testDatabaseUrl('jobs', THROWAWAY_DB));
      boss.on('error', () => {});
      await boss.start();
      try {
        await ensureQueues(boss);
      } finally {
        await boss.stop({ graceful: false });
      }
    }, SETUP_TIMEOUT_MS);

    afterAll(async () => {
      try {
        for (const prefix of prefixes) await removeFiles(prefix);
      } finally {
        await dropThrowaway();
      }
    });

    it('NEG-002 NEG-003 NEG-004 NEG-012: su un database preparato con roles.sql.tpl, le migrazioni e lo schema pgboss esce con 0 e «nessuna violazione» e cancella i due negozi di prova che ha creato', async () => {
      const schemas = await onThrowaway().query<{ schema: string; owner: string }>(
        `SELECT nspname::text AS schema, nspowner::regrole::text AS owner
         FROM pg_namespace WHERE nspname IN ('public', 'pgboss') ORDER BY 1`,
      );
      expect(schemas.rows, 'preparazione come app').toEqual([
        { schema: 'pgboss', owner: 'app_jobs' },
        { schema: 'public', owner: 'app_owner' },
      ]);

      const result = run('isolation-check.js', [], programEnv(THROWAWAY_DB));
      const created = createdShops(result);
      expect(result.status, output(result)).toBe(0);
      expect(result.stdout).toMatch(/^isolation-check: nessuna violazione\.$/m);
      expect(result.stdout).toMatch(/^isolation-check: negozi di prova cancellati\.$/m);
      expect(created, 'la riga dei negozi creati').toHaveLength(2);
      expect(await existingShops(onThrowaway(), created)).toEqual([]);
      const rows = await shopRows(onThrowaway(), created);
      expect(rows).toEqual(noRows(rows));
      const left = await onThrowaway().query<{ n: number }>('SELECT count(*)::int AS n FROM public.shops');
      expect(left.rows, 'nessun negozio rimasto sul database usa e getta').toEqual([{ n: 0 }]);
    });

    it('NEG-002 NEG-003 NEG-004 NEG-012: con l’archivio dei file irraggiungibile i controlli passano ma la pulizia no: esce con 1, i due negozi di prova creati restano con purge_requested_at, una riga di standard error suggerisce admin:purge-test-shops --ids con i loro id e manca «negozi di prova cancellati»', async () => {
      // Prima della prova che toglie la policy: qui i controlli passano, e l'uscita 1 viene solo dalla pulizia. I
      // controlli non usano l'archivio; la cancellazione dei file sì, e se non riesce il database non si tocca
      // (decisioni 5 e 9): i negozi restano da cancellare, con il comando da rilanciare.
      const result = run('isolation-check.js', [], {
        ...programEnv(THROWAWAY_DB),
        S3_ENDPOINT: UNREACHABLE_S3_ENDPOINT,
      });
      const created = createdShops(result);
      try {
        expect(result.status, output(result)).toBe(1);
        expect(created, 'la riga dei negozi creati').toHaveLength(2);
        expect(result.stderr).toContain(`admin:purge-test-shops --ids ${created.join(',')}`);
        expect(result.stdout + result.stderr).not.toContain('negozi di prova cancellati');
        const left = await onThrowaway().query<{ id: string; is_test: boolean; requested: boolean }>(
          `SELECT id::text AS id, is_test, purge_requested_at IS NOT NULL AS requested
             FROM public.shops WHERE id = ANY($1::uuid[])`,
          [created],
        );
        expect(left.rows).toHaveLength(2);
        expect(left.rows).toEqual(
          expect.arrayContaining(created.map((id) => ({ id, is_test: true, requested: true }))),
        );
      } finally {
        // Sono resti: si tolgono qui, con il proprietario, perché le prove seguenti partano senza.
        await removeShops(onThrowaway(), created);
      }
    });

    it('NEG-002: tolta l’unica policy di invitations esce con 1, una riga «isolation-check: …» di standard error nomina la tabella, segue il numero delle violazioni, e i negozi di prova creati sono cancellati lo stesso', async () => {
      const policies = await onThrowaway().query<{ name: string }>(
        "SELECT policyname::text AS name FROM pg_policies WHERE schemaname = 'public' AND tablename = $1",
        [POLICY_TABLE],
      );
      expect(policies.rows, `le policy di ${POLICY_TABLE}`).toHaveLength(1);
      await onThrowaway().query(`DROP POLICY ${quoted(policies.rows[0]!.name)} ON public.${quoted(POLICY_TABLE)}`);

      const result = run('isolation-check.js', [], programEnv(THROWAWAY_DB));
      const created = createdShops(result);
      expect(result.status, output(result)).toBe(1);
      expect(result.stderr).toMatch(new RegExp(`^isolation-check: .*\\b${POLICY_TABLE}\\b`, 'm'));
      expect(result.stderr).toMatch(/^isolation-check: [1-9]\d* violazioni\.$/m);
      expect(result.stdout).not.toContain('nessuna violazione');
      // La pulizia gira anche con le violazioni.
      expect(created, 'la riga dei negozi creati').toHaveLength(2);
      expect(result.stdout).toMatch(/^isolation-check: negozi di prova cancellati\.$/m);
      expect(await existingShops(onThrowaway(), created)).toEqual([]);
    });

    it(
      'BIL-013: dist/cli.js admin:purge-test-shops senza --ids esce con 0 e cancella tutti i negozi di prova (righe, file in tutte le versioni, utenti senza altri negozi, righe test_shop_purge_requested e shop_purged), e lascia intatti il negozio che non è di prova, anche chiuso da 400 giorni, i suoi file e il suo utente; rilanciato senza negozi di prova esce con 0 e scrive «nessun negozio di prova»',
      async () => {
        // Il comando deve trovare solo i negozi di prova di questa prova: quelli rimasti da una pulizia non riuscita prima
        // si tolgono (le prove precedenti controllano già la loro pulizia).
        const leftovers = await onThrowaway().query<{ id: string }>(
          'SELECT id::text AS id FROM public.shops WHERE is_test',
        );
        await removeShops(
          onThrowaway(),
          leftovers.rows.map((row) => row.id),
        );

        const requested = await fixtureShop(onThrowaway(), 'prova-1', { isTest: true, purgeRequested: true });
        const notRequested = await fixtureShop(onThrowaway(), 'prova-2', { isTest: true });
        const kept = await fixtureShop(onThrowaway(), 'vero', { isTest: false });
        // L'utente del negozio vero è anche responsabile di un negozio di prova: alla cancellazione deve restare.
        await onThrowaway().query(
          "INSERT INTO public.memberships (shop_id, user_id, role, active) VALUES ($1::uuid, $2, 'manager', true)",
          [requested.id, kept.userId],
        );
        // Chiuso da 400 giorni: purge_shop lo cancellerebbe; lo esclude solo la scelta dei negozi di prova.
        await onThrowaway().query(
          `UPDATE public.shops
          SET status = 'closed', closed_at = now() - interval '400 days', status_changed_at = now() - interval '400 days'
        WHERE id = $1::uuid`,
          [kept.id],
        );
        const keptRows = await shopRows(onThrowaway(), [kept.id]);
        expect(
          Object.values(keptRows).every((n) => n >= 1),
          'il negozio vero ha righe in ogni tabella',
        ).toBe(true);

        // I file sotto shops/<id>/ nel bucket condiviso: due versioni e un delete marker per un negozio di prova, una
        // versione in una sottocartella per l'altro, una per il negozio vero.
        prefixes.push(...[requested.id, notRequested.id, kept.id].map(filesPrefix));
        const exportKey = `${filesPrefix(notRequested.id)}esportazione.txt`;
        await putFile(exportKey, 'prima versione');
        await putFile(exportKey, 'seconda versione');
        await testS3().send(new DeleteObjectCommand({ Bucket: testVariable('S3_BUCKET'), Key: exportKey }));
        await putFile(`${filesPrefix(requested.id)}cartella/documento.txt`, 'documento');
        await putFile(`${filesPrefix(kept.id)}resta.txt`, 'resta');
        expect(await fileVersions(filesPrefix(notRequested.id)), 'versioning dell’emulatore').toHaveLength(3);

        const result = run('cli.js', ['admin:purge-test-shops'], programEnv(THROWAWAY_DB));
        expect(result.status, output(result)).toBe(0);
        for (const shop of [requested, notRequested]) {
          expect(result.stdout).toMatch(new RegExp(`^${shop.id}: cancellato\\.$`, 'm'));
        }
        expect(result.stdout).toMatch(/^admin:purge-test-shops: 2 cancellati, 0 saltati\.$/m);
        expect(result.stdout + result.stderr).not.toContain(kept.id);

        // I negozi di prova non esistono più, né le loro righe, né i loro file in nessuna versione.
        expect(await existingShops(onThrowaway(), [requested.id, notRequested.id, kept.id])).toEqual([kept.id]);
        const purgedRows = await shopRows(onThrowaway(), [requested.id, notRequested.id]);
        expect(purgedRows).toEqual(noRows(purgedRows));
        expect(await fileVersions(filesPrefix(requested.id))).toEqual([]);
        expect(await fileVersions(filesPrefix(notRequested.id))).toEqual([]);
        const testShops = await onThrowaway().query<{ n: number }>(
          'SELECT count(*)::int AS n FROM public.shops WHERE is_test',
        );
        expect(testShops.rows).toEqual([{ n: 0 }]);

        // Il negozio vero resta com'era, con le sue righe, il suo file e il suo utente; gli utenti dei negozi di prova no.
        const keptShop = await onThrowaway().query<{ status: string; is_test: boolean }>(
          'SELECT status, is_test FROM public.shops WHERE id = $1::uuid',
          [kept.id],
        );
        expect(keptShop.rows).toEqual([{ status: 'closed', is_test: false }]);
        expect(await shopRows(onThrowaway(), [kept.id])).toEqual(keptRows);
        expect((await fileVersions(filesPrefix(kept.id))).map((entry) => entry.key)).toEqual([
          `${filesPrefix(kept.id)}resta.txt`,
        ]);
        const users = await onThrowaway().query<{ id: string }>(
          'SELECT "id" AS id FROM public."user" WHERE "id" = ANY($1::text[])',
          [[requested.userId, notRequested.userId, kept.userId]],
        );
        expect(users.rows).toEqual([{ id: kept.userId }]);

        // Le righe di piattaforma: la richiesta per il negozio che non l'aveva, la cancellazione per entrambi, nulla per il
        // negozio vero.
        const register = await platformRows(onThrowaway(), [requested.id, notRequested.id, kept.id]);
        expect(register).toHaveLength(3);
        expect(register).toEqual(
          expect.arrayContaining([
            purgedTestShop(requested.id),
            purgedTestShop(notRequested.id),
            expect.objectContaining({
              action: 'test_shop_purge_requested',
              object_id: notRequested.id,
              actor_type: 'system',
              object_type: 'shop',
            }),
          ]),
        );

        // Rilanciato, senza più negozi di prova nel database: la scelta «tutti» non trova nulla, una riga «nessun negozio
        // di prova» e uscita 0 (decisione 7).
        const again = run('cli.js', ['admin:purge-test-shops'], programEnv(THROWAWAY_DB));
        expect(again.status, output(again)).toBe(0);
        expect(again.stdout).toContain('nessun negozio di prova');
      },
      TEST_TIMEOUT_MS + RUN_TIMEOUT_MS,
    );
  },
);

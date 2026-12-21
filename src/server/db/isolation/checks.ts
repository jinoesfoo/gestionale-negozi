// Controlli di separazione e dei permessi (02 NEG-002, NEG-003, NEG-004 e NEG-012; NEG-T05, note (1)–(7) e (10)–(12)
// del piano; 00 R-DATI-2, R-DATI-4 e R-DATI-7). Dal piano di BIL-T09 (05, decisione 8, come prevede la nota (1) di
// NEG-T05) stanno qui, spostati dai test tests/integration/app/isolation.test.ts e privileges.test.ts, che li importano
// con gli stessi nomi: isolation-check (collaudo C12) esegue lo stesso codice della CI. Il codice è quello dei test,
// con i valori che erano globali passati come parametri, checkPrivileges diventato privilegeViolations e due sole
// differenze in noContextViolations: una connessione senza contesto diversa da quella della transazione con il
// contesto è una violazione (prima un'asserzione), e l'errore di pg dell'inserimento passa da toDbError. Dalla
// revisione della fase codice di BIL-T09, inoltre, inShopRolledBack aspetta un blocco al più 5 secondi. Ogni controllo
// restituisce l'elenco delle violazioni, vuoto se tutto corrisponde: una riga per violazione, con soli nomi (tabelle,
// colonne, ruoli, permessi, codici SQLSTATE e i messaggi di PostgreSQL che DbError conserva perché non hanno valori).
// Il catalogo si legge con il client del proprietario ricevuto come parametro (catalog.ts), che legge anche le righe da
// copiare; le istruzioni di app_user passano dal DbContext ricevuto (createDbContext su un pool di una sola connessione
// di app_user: il contesto si imposta solo con context.ts) e, per NEG-003, dal pool di app_user senza contesto. Il
// modulo non apre connessioni, non legge l'ambiente e non importa il client del database.
// - NEG-002: ogni tabella di negozio (shops, colonna chiave id, e le tabelle di public con una colonna shop_id) ha RLS
//   abilitata e forzata e almeno una policy; nello schema public ogni vista ha security_invoker e non ci sono viste
//   materializzate né tabelle esterne (nota (10)(c)): leggerebbero le tabelle senza la RLS di chi le interroga.
// - NEG-004: ogni tabella di negozio diversa da shops ha la sua fixture (fixtures.ts) e ogni fixture è una tabella di
//   negozio. Con il contesto di A, app_user non legge, non modifica, non cancella e non inserisce righe di B; le
//   istruzioni usano solo le colonne su cui app_user ha il permesso, lette dal catalogo, e dove non ha il permesso per
//   l'operazione l'istruzione deve fallire con «permission denied». Nota (12)(b): TRUNCATE (che non passa dalla RLS) e
//   lo spostamento di una riga di A nel negozio B sono rifiutati, in una transazione che si annulla sempre.
// - NEG-003: senza contesto, sulla stessa connessione riusata dopo una transazione con il contesto, ogni tabella di
//   negozio dà 0 righe senza errori e un inserimento è rifiutato dalla policy.
// - NEG-012: i permessi effettivi di app_user, app_worker e app_jobs su tabelle e colonne di public, sugli schemi
//   public e pgboss e sulle tabelle di pgboss coincidono con l'elenco consentito (privileges.allowlist.ts); nessuno è
//   concedibile (nota (10)(b)); nessun ruolo di runtime è proprietario, o membro del proprietario, di public, di pgboss
//   (tranne app_jobs) e delle loro relazioni (nota (10)(a)), né superuser o membro di un altro ruolo (nota (11)(a)).
// Un'istruzione conta come rifiutata dalla policy solo con 42501 e il messaggio «new row violates row-level security
// policy», non con il solo codice 42501, che vale anche per un permesso mancante: ogni altro rifiuto (un vincolo, un
// trigger, 42501 con un altro messaggio) è una violazione. Gli errori delle istruzioni con il contesto arrivano da
// withShop come DbError (toDbError, errors.ts), con il codice e il messaggio senza valori; quelli della connessione
// senza contesto arrivano da pg e passano anche loro da toDbError, così codice e messaggio si leggono allo stesso modo.
// La riga da copiare e il caso NEG-003 usano testo SQL con pg, nomi quotati dal catalogo e valori come parametri (nota
// (10)(d)).
import { type SQL, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import type { DbContext } from '../context';
import { DbError, toDbError } from '../errors';
import {
  type CatalogClient,
  type ColumnInfo,
  columnsOf,
  effectiveSchemaGrants,
  effectiveTableGrants,
  existingSchemas,
  ownedObjects,
  roleStandings,
  RUNTIME_ROLES,
  type SchemaGrant,
  type TableGrant,
  tablesOf,
} from './catalog';
import { type FixtureShop, SHOP_DATA_FIXTURES } from './fixtures';
import { SCHEMA_PRIVILEGES, TABLE_PRIVILEGES } from './privileges.allowlist';

const POLICY_VIOLATION = /^new row violates row-level security policy/;
const PERMISSION_DENIED = /^permission denied for table/;
/** La violazione di NEG-003 quando la connessione senza contesto non è quella della transazione con il contesto. */
const OTHER_CONNECTION = 'connessione senza contesto diversa da quella della transazione con il contesto';

/** Una tabella di negozio. */
export interface ShopTable {
  table: string;
  /** La colonna del negozio: shop_id, oppure id per shops. */
  key: string;
}

/** I due negozi delle fixture: A, di cui si usa il contesto, e B, le cui righe con il contesto di A non si toccano. */
export interface IsolationShops {
  shopA: FixtureShop;
  shopB: FixtureShop;
}

/** Le tabelle di negozio viste dal client: shops e le tabelle di public con una colonna shop_id. */
export async function shopTables(client: CatalogClient): Promise<ShopTable[]> {
  const result = await client.query<{ table: string }>(
    `SELECT DISTINCT c.relname::text AS "table"
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'shop_id' AND a.attnum > 0 AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      ORDER BY 1`,
  );
  return [{ table: 'shops', key: 'id' }, ...result.rows.map((row) => ({ table: row.table, key: 'shop_id' }))];
}

/** NEG-002 sul catalogo visto dal client: ogni tabella di negozio con RLS abilitata, forzata e almeno una policy. */
export async function rlsViolations(client: CatalogClient): Promise<string[]> {
  const tables = (await shopTables(client)).map((entry) => entry.table);
  const result = await client.query<{ table: string; enabled: boolean; forced: boolean; policies: number }>(
    `SELECT c.relname::text AS "table", c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
            (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
      ORDER BY 1`,
    [tables],
  );
  const violations: string[] = [];
  for (const row of result.rows) {
    if (!row.enabled) violations.push(`${row.table}: RLS non abilitata`);
    if (!row.forced) violations.push(`${row.table}: RLS non forzata`);
    if (row.policies === 0) violations.push(`${row.table}: nessuna policy`);
  }
  return violations;
}

/**
 * Le relazioni di public che non sono tabelle e leggono senza la RLS di chi le interroga: viste senza security_invoker
 * (leggono con i permessi del proprietario), viste materializzate (non hanno RLS) e tabelle esterne.
 */
export async function nonTableViolations(client: CatalogClient): Promise<string[]> {
  const result = await client.query<{ relation: string; kind: string; invoker: boolean }>(
    `SELECT c.relname::text AS relation, c.relkind::text AS kind,
            coalesce((SELECT o.option_value::boolean FROM pg_options_to_table(c.reloptions) o
                       WHERE o.option_name = 'security_invoker'), false) AS invoker
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm', 'f')
      ORDER BY 1`,
  );
  return result.rows.flatMap((row) => {
    if (row.kind === 'v') return row.invoker ? [] : [`${row.relation}: vista senza security_invoker`];
    if (row.kind === 'm') return [`${row.relation}: vista materializzata`];
    return [`${row.relation}: tabella esterna`];
  });
}

/** Ogni tabella di negozio diversa da shops ha la sua fixture, e ogni fixture è una tabella di negozio. */
export async function fixtureViolations(client: CatalogClient): Promise<string[]> {
  const tables = (await shopTables(client)).map((entry) => entry.table).filter((table) => table !== 'shops');
  const fixtures = Object.keys(SHOP_DATA_FIXTURES);
  return [
    ...tables
      .filter((table) => !fixtures.includes(table))
      .map((table) => `${table}: tabella con shop_id senza fixture`),
    ...fixtures
      .filter((fixture) => !tables.includes(fixture))
      .map((fixture) => `${fixture}: fixture senza una tabella con shop_id`),
  ];
}

interface AppUserAccess {
  select: boolean;
  delete: boolean;
  insertColumns: ColumnInfo[];
  updateColumns: string[];
}

/** I permessi effettivi di app_user sulla tabella, letti dal catalogo (relacl e attacl) visto dal client. */
async function appUserAccess({ table, key }: ShopTable, client: CatalogClient): Promise<AppUserAccess> {
  const grants = (await effectiveTableGrants(client, 'public', ['app_user'])).filter((g) => g.table === table);
  const columns = await columnsOf(client, table);
  const onTable = (privilege: string) => grants.some((g) => g.privilege === privilege && g.column === null);
  const onColumns = (privilege: string) =>
    grants.filter((g) => g.privilege === privilege && g.column !== null).map((g) => g.column!);
  const writable = columns.filter((column) => column.writable);
  const insertable = onTable('INSERT') ? writable.map((c) => c.name) : onColumns('INSERT');
  return {
    select: onTable('SELECT') || onColumns('SELECT').includes(key),
    delete: onTable('DELETE'),
    insertColumns: writable.filter((column) => insertable.includes(column.name)),
    updateColumns: onTable('UPDATE') ? writable.map((c) => c.name) : onColumns('UPDATE'),
  };
}

/** Un nome tra virgolette doppie, per il testo SQL con pg. */
export const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`;
/** La tabella di public, per le istruzioni di Drizzle. */
export const tableRef = (table: string): SQL => sql`${sql.identifier('public')}.${sql.identifier(table)}`;
/** La condizione sulle righe del negozio: la sua colonna del negozio uguale all'id. */
export const matches = (table: string, key: string, shop: FixtureShop): SQL =>
  sql`${tableRef(table)}.${sql.identifier(key)} = ${shop.id}::uuid`;

/** Una riga del negozio letta dal client del proprietario, ogni colonna come testo (null resta null). */
async function rowOf(
  client: CatalogClient,
  table: string,
  key: string,
  shop: FixtureShop,
  columns: ColumnInfo[],
): Promise<Record<string, string | null> | undefined> {
  const list = columns.map((column) => `${quoteIdent(column.name)}::text AS ${quoteIdent(column.name)}`).join(', ');
  const result = await client.query<Record<string, string | null>>(
    `SELECT ${list} FROM public.${quoteIdent(table)} WHERE ${quoteIdent(key)} = $1::uuid LIMIT 1`,
    [shop.id],
  );
  return result.rows[0];
}

/** L'INSERT di una copia della riga, con le sole colonne date e i valori con il cast al tipo della colonna. */
function insertCopy(table: string, columns: ColumnInfo[], row: Record<string, string | null>): SQL {
  const names = sql.join(
    columns.map((column) => sql.identifier(column.name)),
    sql`, `,
  );
  const values = sql.join(
    columns.map((column) => sql`${row[column.name] ?? null}::${sql.raw(column.type)}`),
    sql`, `,
  );
  return sql`INSERT INTO ${tableRef(table)} (${names}) VALUES (${values})`;
}

/** L'esito di un'istruzione: il numero di righe e le righe, oppure l'errore ricevuto. */
export type Outcome = { ok: true; rowCount: number; rows: Record<string, unknown>[] } | { ok: false; error: unknown };

/** L'istruzione con il contesto del negozio (withShop con il suo utente), in una transazione sua. */
async function inShop(context: DbContext, shop: FixtureShop, statement: SQL): Promise<Outcome> {
  try {
    const result = await context.withShop({ shopId: shop.id, userId: shop.userId, actor: 'user' }, (tx) =>
      tx.execute(statement),
    );
    return { ok: true, rowCount: result.rowCount ?? 0, rows: result.rows };
  } catch (error) {
    return { ok: false, error };
  }
}

/** L'esito di un'istruzione riuscita, portato fuori da withShop con un errore che ne annulla la transazione. */
class RolledBack extends Error {
  readonly outcome: Outcome;

  constructor(outcome: Outcome) {
    super('Transazione annullata dal controllo di separazione.');
    this.outcome = outcome;
  }
}

/**
 * L'istruzione con il contesto del negozio, in una transazione che si annulla sempre (nota (12)(b)): un permesso
 * concesso per sbaglio non svuota e non sposta davvero le righe del database: nei test è anche quello di sviluppo, con
 * isolation-check quello di produzione. L'istruzione aspetta un blocco al più 5 secondi (lock_timeout, solo per questa
 * transazione): con un TRUNCATE concesso per sbaglio, l'attesa del blocco esclusivo della tabella dietro una
 * transazione lunga fermerebbe tutte le altre query sulla tabella; allo scadere l'esito è 55P03, cioè un'istruzione non
 * rifiutata dal permesso, quindi resta una violazione.
 */
export async function inShopRolledBack(context: DbContext, shop: FixtureShop, statement: SQL): Promise<Outcome> {
  try {
    await context.withShop({ shopId: shop.id, userId: shop.userId, actor: 'user' }, async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      const result = await tx.execute(statement);
      throw new RolledBack({ ok: true, rowCount: result.rowCount ?? 0, rows: result.rows });
    });
  } catch (error) {
    if (error instanceof RolledBack) return error.outcome;
    return { ok: false, error };
  }
  throw new Error('withShop è terminata senza annullare la transazione.');
}

/** Vero se l'esito è il rifiuto con 42501 e il messaggio indicato (DbError conserva il messaggio della classe 42). */
function refused(outcome: Outcome, message: RegExp): boolean {
  return (
    !outcome.ok &&
    outcome.error instanceof DbError &&
    outcome.error.code === '42501' &&
    message.test(outcome.error.message)
  );
}

const describeOutcome = (outcome: Outcome) =>
  outcome.ok
    ? `${outcome.rowCount} righe`
    : outcome.error instanceof Error
      ? outcome.error.message
      : String(outcome.error);

/**
 * NEG-004, nota (12)(b): con il contesto di A, su ogni tabella data, TRUNCATE (che non passa dalla RLS) è rifiutato con
 * «permission denied», e lo spostamento di una riga di A nel negozio B (che creerebbe una riga di B) è rifiutato dalla
 * policy se app_user ha UPDATE sulla colonna del negozio, altrimenti con «permission denied». I permessi di app_user
 * si leggono dal catalogo visto dal client; `run` esegue ogni istruzione in una transazione che si annulla sempre.
 */
export async function truncateAndMoveViolations(
  client: CatalogClient,
  tables: readonly ShopTable[],
  { shopA, shopB }: IsolationShops,
  run: (statement: SQL) => Promise<Outcome>,
): Promise<string[]> {
  const violations: string[] = [];
  for (const entry of tables) {
    const { table, key } = entry;
    const access = await appUserAccess(entry, client);
    const truncate = await run(sql`TRUNCATE ${tableRef(table)}`);
    if (!refused(truncate, PERMISSION_DENIED)) {
      violations.push(`${table}: TRUNCATE non rifiutato (${describeOutcome(truncate)})`);
    }
    const move = await run(
      sql`UPDATE ${tableRef(table)} SET ${sql.identifier(key)} = ${shopB.id}::uuid WHERE ${matches(table, key, shopA)}`,
    );
    if (!refused(move, access.updateColumns.includes(key) ? POLICY_VIOLATION : PERMISSION_DENIED)) {
      violations.push(`${table}: spostamento di una riga di A nel negozio B non rifiutato (${describeOutcome(move)})`);
    }
  }
  return violations;
}

/**
 * NEG-002 e NEG-004: con il contesto di A, su ogni tabella di negozio app_user non legge, non modifica, non cancella e
 * non inserisce righe di B. Le tabelle e i permessi di app_user si leggono dal catalogo visto dal client, che legge
 * anche la riga di B da copiare; ogni istruzione gira con withShop del contesto ricevuto, in una transazione sua.
 */
export async function contextViolations(
  client: CatalogClient,
  context: DbContext,
  { shopA, shopB }: IsolationShops,
): Promise<string[]> {
  const violations: string[] = [];
  for (const entry of await shopTables(client)) {
    const { table, key } = entry;
    const access = await appUserAccess(entry, client);
    const count = (shop: FixtureShop) =>
      sql`SELECT count(*)::int AS n FROM ${tableRef(table)} WHERE ${matches(table, key, shop)}`;

    // SELECT: 0 righe di B, e almeno una di A (la fixture si vede: il conteggio di B non è vuoto per sbaglio).
    if (access.select) {
      const ofB = await inShop(context, shopA, count(shopB));
      if (!ofB.ok || ofB.rows[0]?.n !== 0) violations.push(`${table}: SELECT di B dà ${describeOutcome(ofB)}`);
      const ofA = await inShop(context, shopA, count(shopA));
      if (!ofA.ok || !((ofA.rows[0]?.n as number) > 0)) {
        violations.push(`${table}: SELECT di A non vede la fixture (${describeOutcome(ofA)})`);
      }
    } else if (!refused(await inShop(context, shopA, count(shopB)), PERMISSION_DENIED)) {
      violations.push(`${table}: SELECT senza permesso non rifiutata`);
    }

    // UPDATE: 0 righe di B toccate, almeno una di A.
    const [updatable] = access.updateColumns;
    if (updatable !== undefined) {
      const column = sql.identifier(updatable);
      const update = (shop: FixtureShop) =>
        sql`UPDATE ${tableRef(table)} SET ${column} = ${column} WHERE ${matches(table, key, shop)}`;
      const ofB = await inShop(context, shopA, update(shopB));
      if (!ofB.ok || ofB.rowCount !== 0) violations.push(`${table}: UPDATE di B dà ${describeOutcome(ofB)}`);
      const ofA = await inShop(context, shopA, update(shopA));
      if (!ofA.ok || ofA.rowCount < 1) violations.push(`${table}: UPDATE di A dà ${describeOutcome(ofA)}`);
    } else {
      const keyColumn = sql.identifier(key);
      const outcome = await inShop(
        context,
        shopA,
        sql`UPDATE ${tableRef(table)} SET ${keyColumn} = ${keyColumn} WHERE ${matches(table, key, shopB)}`,
      );
      if (!refused(outcome, PERMISSION_DENIED)) {
        violations.push(`${table}: UPDATE senza permesso dà ${describeOutcome(outcome)}`);
      }
    }

    // DELETE: 0 righe di B.
    const remove = await inShop(
      context,
      shopA,
      sql`DELETE FROM ${tableRef(table)} WHERE ${matches(table, key, shopB)}`,
    );
    if (access.delete) {
      if (!remove.ok || remove.rowCount !== 0) violations.push(`${table}: DELETE di B dà ${describeOutcome(remove)}`);
    } else if (!refused(remove, PERMISSION_DENIED)) {
      violations.push(`${table}: DELETE senza permesso dà ${describeOutcome(remove)}`);
    }

    // INSERT: una copia della riga di B, con le sole colonne permesse, rifiutata dalla policy.
    if (access.insertColumns.length > 0) {
      const row = await rowOf(client, table, key, shopB, access.insertColumns);
      if (row === undefined) {
        violations.push(`${table}: nessuna riga di B da copiare (fixture mancante)`);
      } else {
        const outcome = await inShop(context, shopA, insertCopy(table, access.insertColumns, row));
        if (!refused(outcome, POLICY_VIOLATION)) {
          violations.push(`${table}: INSERT di una riga di B dà ${describeOutcome(outcome)}`);
        }
      }
    } else {
      const outcome = await inShop(
        context,
        shopA,
        sql`INSERT INTO ${tableRef(table)} (${sql.identifier(key)}) VALUES (${shopB.id}::uuid)`,
      );
      if (!refused(outcome, PERMISSION_DENIED)) {
        violations.push(`${table}: INSERT senza permesso dà ${describeOutcome(outcome)}`);
      }
    }
  }
  return violations;
}

/**
 * NEG-003: senza contesto, sulla stessa connessione riusata dopo una transazione con il contesto di A, ogni tabella di
 * negozio dà 0 righe senza errori e l'inserimento di una copia della riga di A è rifiutato dalla policy. La transazione
 * con il contesto passa dal DbContext ricevuto; la connessione senza contesto si prende da appPool, il pool di app_user
 * su cui il DbContext lavora (una sola connessione): se non è la stessa della transazione, è una violazione, e i
 * controlli senza contesto proseguono lo stesso. Tabelle, permessi di app_user e riga da copiare li legge il client.
 */
export async function noContextViolations(
  client: CatalogClient,
  context: DbContext,
  appPool: Pool,
  shopA: FixtureShop,
): Promise<string[]> {
  const pid = await context.withShop({ shopId: shopA.id, userId: shopA.userId, actor: 'user' }, async (tx) => {
    const result = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
    return result.rows[0]!.pid;
  });
  const violations: string[] = [];
  const appClient = await appPool.connect();
  try {
    const same = await appClient.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    if (same.rows[0]?.pid !== pid) violations.push(OTHER_CONNECTION);
    for (const entry of await shopTables(client)) {
      const { table, key } = entry;
      const access = await appUserAccess(entry, client);
      if (access.select) {
        const rows = await appClient.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.${quoteIdent(table)}`);
        if (rows.rows[0]?.n !== 0) violations.push(`${table}: senza contesto SELECT dà ${rows.rows[0]?.n} righe`);
      }
      if (access.insertColumns.length > 0) {
        const row = await rowOf(client, table, key, shopA, access.insertColumns);
        if (row === undefined) {
          violations.push(`${table}: nessuna riga di A da copiare (fixture mancante)`);
          continue;
        }
        const names = access.insertColumns.map((column) => quoteIdent(column.name)).join(', ');
        const values = access.insertColumns.map((column, index) => `$${index + 1}::${column.type}`).join(', ');
        try {
          await appClient.query(
            `INSERT INTO public.${quoteIdent(table)} (${names}) VALUES (${values})`,
            access.insertColumns.map((column) => row[column.name] ?? null),
          );
          violations.push(`${table}: senza contesto INSERT accettato`);
        } catch (error) {
          // L'errore di pg passa da toDbError, come quelli di withShop: codice e messaggio senza valori.
          const { code, message } = toDbError(error) as { code?: string; message: string };
          if (code !== '42501' || !POLICY_VIOLATION.test(message)) {
            violations.push(`${table}: senza contesto INSERT dà ${code} ${message}`);
          }
        }
      }
    }
  } finally {
    appClient.release();
  }
  return violations;
}

/** La chiave di un permesso su una tabella: tabella, ruolo, permesso e, se è per colonna, la colonna. */
export const grantKey = (grant: Pick<TableGrant, 'table' | 'role' | 'privilege' | 'column'>): string =>
  `${grant.table} ${grant.role} ${grant.privilege}${grant.column === null ? '' : ` (${grant.column})`}`;

/**
 * Il controllo di NEG-012 sul catalogo visto dal client: l'elenco delle differenze, vuoto se tutto corrisponde. I
 * permessi su tabelle e colonne di public e sugli schemi public e pgboss si confrontano con l'elenco consentito; le
 * tabelle di pgboss non danno permessi ad app_user e app_worker; comprende proprietari e appartenenze dei ruoli di
 * runtime (ownershipViolations e membershipViolations), così isolation-check esegue tutto NEG-012 con questa sola
 * chiamata.
 */
export async function privilegeViolations(client: CatalogClient): Promise<string[]> {
  const violations: string[] = [];

  const tables = await tablesOf(client, 'public');
  const listed = new Set<string>();
  const expected = new Set<string>();
  for (const table of tables) {
    const entry = TABLE_PRIVILEGES[table];
    if (entry === undefined) {
      violations.push(`${table}: tabella senza voce nell'elenco consentito`);
      continue;
    }
    listed.add(table);
    for (const role of RUNTIME_ROLES) {
      const grants = entry[role];
      for (const privilege of grants?.table ?? []) {
        expected.add(grantKey({ table, role, privilege, column: null }));
      }
      for (const [privilege, columns] of Object.entries(grants?.columns ?? {})) {
        for (const column of columns ?? []) expected.add(grantKey({ table, role, privilege, column }));
      }
    }
  }
  const actualGrants = (await effectiveTableGrants(client, 'public')).filter((grant) => listed.has(grant.table));
  const actual = new Set(actualGrants.map(grantKey));
  for (const grant of actual) if (!expected.has(grant)) violations.push(`${grant}: permesso in più`);
  for (const grant of expected) if (!actual.has(grant)) violations.push(`${grant}: permesso mancante`);
  for (const grant of new Set(actualGrants.filter((g) => g.grantable).map(grantKey))) {
    violations.push(`${grant}: concedibile`);
  }

  const schemas = await existingSchemas(client, Object.keys(SCHEMA_PRIVILEGES));
  const schemaKey = (grant: Pick<SchemaGrant, 'schema' | 'role' | 'privilege'>) =>
    `schema ${grant.schema} ${grant.role} ${grant.privilege}`;
  const expectedSchemas = new Set(
    schemas.flatMap((schema) =>
      RUNTIME_ROLES.flatMap((role) =>
        (SCHEMA_PRIVILEGES[schema]?.[role] ?? []).map((privilege) => schemaKey({ schema, role, privilege })),
      ),
    ),
  );
  const schemaGrants = await effectiveSchemaGrants(client, schemas);
  const actualSchemas = new Set(schemaGrants.map(schemaKey));
  for (const grant of actualSchemas) if (!expectedSchemas.has(grant)) violations.push(`${grant}: permesso in più`);
  for (const grant of expectedSchemas) if (!actualSchemas.has(grant)) violations.push(`${grant}: permesso mancante`);
  for (const grant of new Set(schemaGrants.filter((g) => g.grantable).map(schemaKey))) {
    violations.push(`${grant}: concedibile`);
  }

  for (const grant of await effectiveTableGrants(client, 'pgboss', ['app_user', 'app_worker'])) {
    violations.push(`pgboss.${grantKey(grant)}: permesso in più`);
  }

  violations.push(...(await ownershipViolations(client)));
  violations.push(...(await membershipViolations(client)));
  return violations;
}

/** I ruoli indicati che sono superuser o membri di un altro ruolo. */
export async function membershipViolations(
  client: CatalogClient,
  roles: readonly string[] = RUNTIME_ROLES,
): Promise<string[]> {
  return (await roleStandings(client, roles)).flatMap((standing) => [
    ...(standing.superuser ? [`ruolo ${standing.role}: superuser`] : []),
    ...standing.memberOf.map((granted) => `ruolo ${standing.role}: membro di ${granted}`),
  ]);
}

/**
 * I ruoli indicati che sono proprietari, o membri del proprietario, dello schema public o di una sua relazione, oppure
 * dello schema pgboss o di una sua relazione (ammesso solo per app_jobs, che possiede pgboss).
 */
export async function ownershipViolations(
  client: CatalogClient,
  roles: readonly string[] = RUNTIME_ROLES,
): Promise<string[]> {
  return (await ownedObjects(client, ['public', 'pgboss'], roles))
    .filter((object) => !(object.schema === 'pgboss' && object.role === 'app_jobs'))
    .map((object) => {
      const name = object.relation === null ? `schema ${object.schema}` : `${object.schema}.${object.relation}`;
      return `${name} ${object.role}: proprietario o membro del proprietario ${object.owner}`;
    });
}

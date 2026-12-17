import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbContext, type DbContext, type ShopCtx, type Tx } from '@/server/db/context';
import { toDbError } from '@/server/db/errors';
import {
  contextViolations,
  fixtureViolations,
  inShopRolledBack,
  matches,
  noContextViolations,
  nonTableViolations,
  type Outcome,
  quoteIdent,
  rlsViolations,
  shopTables,
  tableRef,
  truncateAndMoveViolations,
} from '@/server/db/isolation/checks';
import { createFixtureShop, type FixtureShop, SHOP_DATA_FIXTURES } from '@/server/db/isolation/fixtures';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import { deleteTestShops } from '../../fixtures/shops';
import { recordLockTimeouts } from '../../fixtures/lock-timeouts';
import { backendPid } from '../../fixtures/pg-locks';

// Test di separazione (02 NEG-002, NEG-003, NEG-004; NEG-T05, note (1), (2), (6) e (7) del piano; 00 R-DATI-2 e
// R-DATI-7). Le tabelle di negozio si scoprono dal catalogo: le tabelle di public con una colonna shop_id, più shops
// (colonna chiave id). Le fixture inerti di src/server/db/isolation/fixtures.ts, le stesse di isolation-check (BIL-T09),
// creano i negozi A e B (negozio-a e negozio-b) con utenti diversi e una riga per tabella; ogni tabella senza fixture fa
// fallire. Con il contesto di A (createDbContext su una sola connessione di app_user) app_user non legge, non modifica,
// non cancella e non inserisce righe di B; senza contesto, sulla stessa connessione riusata, non legge nulla e non
// inserisce. Le istruzioni usano solo le colonne su cui app_user ha il permesso, lette dal catalogo; dove non ha il
// permesso per l'operazione l'istruzione fallisce con «permission denied». Nello schema public ogni vista ha
// security_invoker, e non ci sono viste materializzate né tabelle esterne (nota (10)(c)): leggerebbero le tabelle senza
// la RLS di chi le interroga. Dal piano di BIL-T09 (05, decisione 8) i controlli stanno in
// src/server/db/isolation/checks.ts, con la lettura del catalogo in src/server/db/isolation/catalog.ts: isolation-check
// (collaudo C12) esegue lo stesso codice della CI. Ogni controllo restituisce l'elenco delle violazioni (soli nomi) e
// riceve il client del proprietario per il catalogo e, per le istruzioni, il DbContext su app_user, il pool di app_user
// (NEG-003) e i due negozi. Ogni controllo è provato anche sul caso che deve fallire, in una transazione del
// proprietario annullata, su tabelle create lì: per i controlli con e senza contesto il proprietario (BYPASSRLS) prende
// il posto di app_user, con un DbContext e un pool finti sulla stessa connessione che eseguono ogni istruzione in un
// savepoint annullato; il DbContext finto passa gli errori da toDbError come createDbContext, così i controlli ricevono
// lo stesso DbError del contesto vero. Un inserimento conta come rifiutato dalla policy solo con 42501 e il messaggio
// «new row violates row-level security policy», non con il solo codice 42501, che vale anche per un permesso mancante:
// i casi che devono fallire, con e senza contesto, hanno anche una tabella con un vincolo che rifiuta le righe nuove
// (23514) e una con un trigger che rifiuta gli inserimenti con 42501 e un altro messaggio, e il controllo segnala
// entrambe. Senza contesto l'errore di pg dell'inserimento passa da toDbError, come quelli di withShop (05, fase codice
// di BIL-T09; 00 §4.2): un trigger che lo rifiuta con 22023, fuori dalle classi 23 e 42, e con un valore nel messaggio,
// nel dettaglio e nel suggerimento dà una violazione con il codice e il messaggio generico di DbError, senza il valore.
// Una connessione senza contesto diversa da quella della transazione con il contesto è una violazione, segnalata una
// volta sola e per prima, e il controllo prosegue con le tabelle (righe lette, inserimento accettato). La riga da
// copiare e il caso NEG-003 usano testo SQL con pg, nomi quotati dal catalogo e valori come parametri (nota (10)(d)).
// Il database dei test è anche quello di sviluppo (nota (11)(c)): il test cancella solo i negozi delle fixture, cioè
// quelli rimasti da un'esecuzione interrotta (con il sottodominio e il nome della fixture) e, alla fine, quelli che ha
// creato; si ferma se un sottodominio delle fixture è di un altro negozio. Da BIL-T11 (02 NEG-T05, nota (13)(b); 05,
// note del piano di BIL-T11, decisione 14) la fixture di sdi_invoices ha una riga accepted, che il trigger
// append_only_guard non lascia cancellare nemmeno al proprietario, nemmeno in cascata: i negozi delle fixture, sia
// alla fine sia quelli rimasti da un'esecuzione interrotta, si cancellano con deleteTestShops (tests/fixtures/shops.ts),
// che per i negozi con righe di sdi_invoices li segna is_test con purge_requested_at e chiama purge_shop. Nota (12)(b): con il contesto di A, TRUNCATE
// (che non passa dalla RLS) e lo spostamento di una riga di A nel negozio B sono rifiutati su ogni tabella di negozio;
// le due istruzioni girano in una transazione che si annulla sempre, e il caso che deve fallire usa il proprietario al
// posto di app_user su una tabella creata nella transazione annullata. inShopRolledBack, che esegue quelle istruzioni,
// porta lock_timeout a 5 secondi prima dell'istruzione, solo nella sua transazione (R4-2 della fase codice di BIL-T09:
// con un TRUNCATE concesso per sbaglio, l'attesa del blocco esclusivo non ferma a lungo le query sulla tabella): lo
// prova il valore in vigore a ogni istruzione, letto con SHOW da tests/fixtures/lock-timeouts.ts sulla connessione del
// pool di app_user, che dopo l'annullamento torna al pool con il valore di prima. Allo scadere l'istruzione finisce con
// 55P03, che non è il rifiuto del permesso: il controllo la segnala come violazione.

const owner = () => rolePool('owner');
const FIXTURE_SHOPS = [
  { subdomain: 'negozio-a', name: 'Negozio A', userId: 'fixture-user-a' },
  { subdomain: 'negozio-b', name: 'Negozio B', userId: 'fixture-user-b' },
] as const;
/** La violazione di NEG-003 quando la connessione senza contesto non è quella usata dalla transazione con contesto. */
const OTHER_CONNECTION = 'connessione senza contesto diversa da quella della transazione con il contesto';

let appPool: Pool;
let context: DbContext;
let shopA: FixtureShop;
let shopB: FixtureShop;
/** Gli id dei negozi creati da questo file, gli unici che afterAll cancella. */
const createdShopIds: string[] = [];

beforeAll(async () => {
  // Negozi rimasti da un'esecuzione interrotta: senza, la creazione fallirebbe sul sottodominio unico.
  for (const shop of FIXTURE_SHOPS) {
    const left = await owner().query<{ id: string }>(
      'SELECT id::text AS id FROM public.shops WHERE subdomain = $1 AND name = $2',
      [shop.subdomain, shop.name],
    );
    await deleteTestShops(
      owner(),
      left.rows.map((row) => row.id),
    );
  }
  const taken = await owner().query<{ subdomain: string; name: string }>(
    'SELECT subdomain, name FROM public.shops WHERE subdomain = ANY($1::text[]) ORDER BY subdomain',
    [FIXTURE_SHOPS.map((shop) => shop.subdomain)],
  );
  if (taken.rows.length > 0) {
    const list = taken.rows.map((row) => `${row.subdomain} («${row.name}»)`).join(', ');
    throw new Error(
      `Sottodomini delle fixture occupati da negozi che non sono delle fixture: ${list}. Il test di separazione non ` +
        'li cancella: toglili dal database di sviluppo, o cambiane il sottodominio, e rilancia.',
    );
  }
  shopA = await createFixtureShop(owner(), FIXTURE_SHOPS[0]);
  createdShopIds.push(shopA.id);
  shopB = await createFixtureShop(owner(), FIXTURE_SHOPS[1]);
  createdShopIds.push(shopB.id);
  for (const fixture of Object.values(SHOP_DATA_FIXTURES)) {
    await fixture(owner(), shopA);
    await fixture(owner(), shopB);
  }
  appPool = new Pool({ connectionString: testDatabaseUrl('app'), max: 1 });
  appPool.on('error', () => undefined);
  context = createDbContext(appPool);
});

afterAll(async () => {
  // Le righe delle altre tabelle seguono il negozio (ON DELETE CASCADE), tranne quelle di sdi_invoices: deleteTestShops
  // cancella con purge_shop i negozi che ne hanno (BIL-T11).
  await deleteTestShops(owner(), createdShopIds);
  // ACC-T01: la fixture di memberships crea anche gli utenti delle fixture (chiave esterna verso "user"); senza più
  // membership si cancellano, come farebbe purge_shop.
  await owner().query('DELETE FROM public."user" WHERE "id" = ANY($1::text[])', [
    FIXTURE_SHOPS.map((shop) => shop.userId),
  ]);
  await appPool?.end();
  await closeRolePools();
});

/**
 * Il DbContext dei casi che devono fallire: esegue fn sulla connessione del proprietario presa dal test, dentro la sua
 * transazione (dove esistono le tabelle create per la prova), ogni chiamata in un savepoint che si annulla sempre. Il
 * proprietario ha BYPASSRLS: le istruzioni vietate ad app_user riescono, e il controllo deve segnalarle.
 * Come createDbContext, un errore uscito da fn passa da toDbError: l'errore di PostgreSQL che Drizzle avvolge in un
 * DrizzleQueryError arriva ai controlli come DbError, con il codice e il messaggio senza valori, come con il contesto
 * vero (e un errore che non è del database, come quello che annulla la transazione, arriva invariato).
 */
function ownerContext(client: PoolClient): DbContext {
  const tx = drizzle({ client }) as unknown as Tx;
  async function inSavepoint<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    await client.query('SAVEPOINT neg_t05_contesto');
    try {
      return await fn(tx);
    } catch (error) {
      throw toDbError(error);
    } finally {
      await client.query('ROLLBACK TO SAVEPOINT neg_t05_contesto');
    }
  }
  return {
    withShop: <T>(_ctx: ShopCtx, fn: (tx: Tx) => Promise<T>) => inSavepoint(fn),
    withUser: <T>(_userId: string, fn: (tx: Tx) => Promise<T>) => inSavepoint(fn),
    withNewShop: () => Promise.reject(new Error('withNewShop non serve ai controlli di separazione.')),
  };
}

/**
 * Il pool di app_user dei casi NEG-003 che devono fallire: dà la connessione del proprietario presa dal test, con ogni
 * istruzione in un savepoint che si annulla sempre (anche un inserimento riuscito non resta); release non fa nulla.
 */
function ownerAppPool(client: PoolClient): Pool {
  const connection = {
    async query(text: string, values?: unknown[]) {
      await client.query('SAVEPOINT neg_t05_senza_contesto');
      try {
        return await client.query(text, values);
      } finally {
        await client.query('ROLLBACK TO SAVEPOINT neg_t05_senza_contesto');
      }
    },
    release: () => undefined,
  };
  return { connect: async () => connection } as unknown as Pool;
}

/** Crea nella transazione del test una tabella con shop_id e, se indicati, una riga per ogni negozio. */
async function createShopTable(client: PoolClient, table: string, shops: readonly FixtureShop[] = []): Promise<void> {
  await client.query(`CREATE TABLE public.${quoteIdent(table)} (shop_id uuid)`);
  for (const shop of shops) {
    await client.query(`INSERT INTO public.${quoteIdent(table)} (shop_id) VALUES ($1::uuid)`, [shop.id]);
  }
}

/**
 * Crea nella transazione del test la tabella neg_t05_negato, con una riga per ogni negozio indicato, e un trigger
 * (con la sua funzione, creata anche lei nella transazione) che rifiuta ogni inserimento con 42501 e il messaggio di
 * un permesso mancante: lo stesso codice del rifiuto della policy, ma non dalla policy. Per NEG-T05 conta come rifiuto
 * della policy solo 42501 con il messaggio «new row violates row-level security policy», e i controlli devono
 * segnalare questo caso.
 */
async function createDeniedTable(client: PoolClient, shops: readonly FixtureShop[]): Promise<void> {
  await createShopTable(client, 'neg_t05_negato', shops);
  await client.query(
    `CREATE FUNCTION public.neg_t05_negato_rifiuta() RETURNS trigger LANGUAGE plpgsql AS
       $$ BEGIN RAISE EXCEPTION 'permission denied for table neg_t05_negato' USING ERRCODE = '42501'; END $$`,
  );
  await client.query(
    `CREATE TRIGGER neg_t05_negato_rifiuta BEFORE INSERT ON public.neg_t05_negato
       FOR EACH ROW EXECUTE FUNCTION public.neg_t05_negato_rifiuta()`,
  );
}

describe('tabelle di negozio e fixture', () => {
  it('NEG-002: ogni tabella di negozio (con shop_id, più shops) ha RLS abilitata e forzata e almeno una policy', async () => {
    const tables = (await shopTables(owner())).map((entry) => entry.table);
    expect(tables).toEqual(expect.arrayContaining(['shops', 'audit_log', 'memberships']));
    expect(await rlsViolations(owner())).toEqual([]);
  });

  it('NEG-002: il controllo segnala una tabella con shop_id senza RLS, senza FORCE o senza policy', async () => {
    const client = await owner().connect();
    try {
      await client.query('BEGIN');
      await client.query('CREATE TABLE public.neg_t05_senza_rls (shop_id uuid)');
      await client.query('CREATE TABLE public.neg_t05_senza_force (shop_id uuid)');
      await client.query('ALTER TABLE public.neg_t05_senza_force ENABLE ROW LEVEL SECURITY');
      await client.query('CREATE POLICY prova ON public.neg_t05_senza_force USING (true)');
      expect(await rlsViolations(client)).toEqual(
        expect.arrayContaining([
          'neg_t05_senza_rls: RLS non abilitata',
          'neg_t05_senza_rls: RLS non forzata',
          'neg_t05_senza_rls: nessuna policy',
          'neg_t05_senza_force: RLS non forzata',
        ]),
      );
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('NEG-002: nello schema public ogni vista ha security_invoker e non ci sono viste materializzate né tabelle esterne', async () => {
    expect(await nonTableViolations(owner())).toEqual([]);
  });

  it('NEG-002: il controllo segnala una vista senza security_invoker e una vista materializzata, non una vista con security_invoker', async () => {
    const client = await owner().connect();
    try {
      await client.query('BEGIN');
      await client.query('CREATE VIEW public.neg_t05_vista AS SELECT name FROM public.shops');
      await client.query(
        'CREATE VIEW public.neg_t05_vista_invoker WITH (security_invoker = true) AS SELECT name FROM public.shops',
      );
      await client.query(
        'CREATE MATERIALIZED VIEW public.neg_t05_vista_materializzata AS SELECT name FROM public.shops',
      );
      const violations = await nonTableViolations(client);
      expect(violations).toEqual(
        expect.arrayContaining([
          'neg_t05_vista: vista senza security_invoker',
          'neg_t05_vista_materializzata: vista materializzata',
        ]),
      );
      expect(violations.filter((violation) => violation.startsWith('neg_t05_vista_invoker'))).toEqual([]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('NEG-004: ogni tabella di negozio diversa da shops ha la sua fixture, e ogni fixture è una tabella di negozio', async () => {
    expect(await fixtureViolations(owner())).toEqual([]);
  });

  it('NEG-004: il controllo segnala una tabella con shop_id senza fixture', async () => {
    const client = await owner().connect();
    try {
      await client.query('BEGIN');
      await client.query('CREATE TABLE public.neg_t05_senza_fixture (shop_id uuid)');
      expect(await fixtureViolations(client)).toContain('neg_t05_senza_fixture: tabella con shop_id senza fixture');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('NEG-004: le fixture sono inerti (negozio trial, is_test falso, purge_requested_at nullo, utenti diversi, una riga per tabella) e con isTest e purgeRequested danno i negozi di isolation-check', async () => {
    expect(shopA.userId).not.toBe(shopB.userId);
    const shops = await owner().query(
      `SELECT id::text AS id, subdomain, status, is_test, purge_requested_at IS NULL AS no_purge
         FROM public.shops WHERE id = ANY($1::uuid[]) ORDER BY subdomain`,
      [[shopA.id, shopB.id]],
    );
    expect(shops.rows).toEqual([
      { id: shopA.id, subdomain: 'negozio-a', status: 'trial', is_test: false, no_purge: true },
      { id: shopB.id, subdomain: 'negozio-b', status: 'trial', is_test: false, no_purge: true },
    ]);
    for (const table of Object.keys(SHOP_DATA_FIXTURES)) {
      for (const shop of [shopA, shopB]) {
        const rows = await owner().query(`SELECT 1 FROM public.${quoteIdent(table)} WHERE shop_id = $1::uuid`, [
          shop.id,
        ]);
        expect(rows.rowCount, `${table} ${shop.subdomain}`).toBeGreaterThan(0);
      }
    }

    const client = await owner().connect();
    try {
      await client.query('BEGIN');
      const subdomain = `neg-t05-${randomUUID().slice(0, 8)}`;
      const check = await createFixtureShop(client, {
        subdomain,
        name: 'Negozio di isolation-check',
        userId: 'fixture-user-c',
        isTest: true,
        purgeRequested: true,
      });
      expect(check).toMatchObject({ subdomain, userId: 'fixture-user-c' });
      const row = await client.query(
        'SELECT status, is_test, purge_requested_at IS NOT NULL AS purge FROM public.shops WHERE id = $1::uuid',
        [check.id],
      );
      expect(row.rows).toEqual([{ status: 'trial', is_test: true, purge: true }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('separazione con il contesto di un negozio', () => {
  it('NEG-002 NEG-004: con il contesto di A, su ogni tabella di negozio app_user non legge, non modifica, non cancella e non inserisce righe di B', async () => {
    expect(await contextViolations(owner(), context, { shopA, shopB })).toEqual([]);
  });

  it('NEG-002 NEG-004: il controllo con il contesto segnala le righe di B lette, modificate, cancellate o copiate, le righe di A che non si vedono, le istruzioni senza permesso non rifiutate e la copia di una riga di B rifiutata per un altro motivo (un vincolo, o 42501 senza il messaggio della policy)', async () => {
    const client = await owner().connect();
    try {
      await client.query('BEGIN');
      // I permessi predefiniti di app_owner danno ad app_user SELECT, INSERT, UPDATE e DELETE sulle tabelle nuove:
      // su neg_t05_senza_permessi si tolgono. neg_t05_senza_righe non ha righe di nessun negozio.
      await createShopTable(client, 'neg_t05_visibile', [shopA, shopB]);
      await createShopTable(client, 'neg_t05_senza_permessi', [shopA, shopB]);
      await client.query('REVOKE ALL ON public.neg_t05_senza_permessi FROM app_user');
      await createShopTable(client, 'neg_t05_senza_righe');
      // Le righe nuove, anche quelle che un UPDATE riscrive, violano il vincolo (le esistenti no, NOT VALID): la copia
      // della riga di B è rifiutata con 23514, non dalla policy.
      await createShopTable(client, 'neg_t05_altro_rifiuto', [shopA, shopB]);
      await client.query('ALTER TABLE public.neg_t05_altro_rifiuto ADD CONSTRAINT neg_t05_mai CHECK (false) NOT VALID');
      // Il trigger rifiuta la copia della riga di B con 42501, ma con il messaggio di un permesso mancante.
      await createDeniedTable(client, [shopA, shopB]);
      const violations = await contextViolations(client, ownerContext(client), { shopA, shopB });
      // I messaggi di PostgreSQL, che DbError conserva per le classi 23 e 42: il vincolo e il trigger della prova.
      const checkViolation = 'new row for relation "neg_t05_altro_rifiuto" violates check constraint "neg_t05_mai"';
      const notByPolicy = 'permission denied for table neg_t05_negato';
      // Le altre tabelle danno violazioni anche loro (il proprietario vede tutto): contano solo quelle della prova.
      expect(violations.filter((violation) => violation.startsWith('neg_t05_')).sort()).toEqual(
        [
          'neg_t05_visibile: SELECT di B dà 1 righe',
          'neg_t05_visibile: UPDATE di B dà 1 righe',
          'neg_t05_visibile: DELETE di B dà 1 righe',
          'neg_t05_visibile: INSERT di una riga di B dà 1 righe',
          'neg_t05_senza_righe: SELECT di A non vede la fixture (1 righe)',
          'neg_t05_senza_righe: UPDATE di A dà 0 righe',
          'neg_t05_senza_righe: nessuna riga di B da copiare (fixture mancante)',
          'neg_t05_senza_permessi: SELECT senza permesso non rifiutata',
          'neg_t05_senza_permessi: UPDATE senza permesso dà 1 righe',
          'neg_t05_senza_permessi: DELETE senza permesso dà 1 righe',
          'neg_t05_senza_permessi: INSERT senza permesso dà 1 righe',
          'neg_t05_altro_rifiuto: SELECT di B dà 1 righe',
          `neg_t05_altro_rifiuto: UPDATE di B dà ${checkViolation}`,
          `neg_t05_altro_rifiuto: UPDATE di A dà ${checkViolation}`,
          'neg_t05_altro_rifiuto: DELETE di B dà 1 righe',
          `neg_t05_altro_rifiuto: INSERT di una riga di B dà ${checkViolation}`,
          'neg_t05_negato: SELECT di B dà 1 righe',
          'neg_t05_negato: UPDATE di B dà 1 righe',
          'neg_t05_negato: DELETE di B dà 1 righe',
          `neg_t05_negato: INSERT di una riga di B dà ${notByPolicy}`,
        ].sort(),
      );
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('NEG-004: con il contesto di A, su ogni tabella di negozio TRUNCATE e lo spostamento di una riga di A nel negozio B sono rifiutati', async () => {
    const tables = await shopTables(owner());
    expect(tables.map((entry) => entry.table)).toEqual(expect.arrayContaining(['shops', 'audit_log', 'memberships']));
    expect(
      await truncateAndMoveViolations(owner(), tables, { shopA, shopB }, (statement) =>
        inShopRolledBack(context, shopA, statement),
      ),
    ).toEqual([]);

    // Controllo positivo: un'istruzione permessa riesce, e la transazione si annulla comunque.
    const rename = await inShopRolledBack(
      context,
      shopA,
      sql`UPDATE ${tableRef('shops')} SET name = 'Negozio A annullato' WHERE ${matches('shops', 'id', shopA)}`,
    );
    expect(rename).toMatchObject({ ok: true, rowCount: 1 });
    const name = await owner().query<{ name: string }>('SELECT name FROM public.shops WHERE id = $1::uuid', [shopA.id]);
    expect(name.rows).toEqual([{ name: FIXTURE_SHOPS[0].name }]);
  });

  it('NEG-004: il controllo segnala un TRUNCATE e uno spostamento di una riga in un altro negozio non rifiutati', async () => {
    const client = await owner().connect();
    try {
      await client.query('BEGIN');
      await client.query('CREATE TABLE public.neg_t05_svuotabile (shop_id uuid)');
      await client.query('INSERT INTO public.neg_t05_svuotabile (shop_id) VALUES ($1::uuid), ($2::uuid)', [
        shopA.id,
        shopB.id,
      ]);
      // Il proprietario al posto di app_user: le istruzioni riescono, ciascuna in un savepoint che si annulla sempre.
      const db = drizzle({ client });
      const asOwner = async (statement: SQL): Promise<Outcome> => {
        await client.query('SAVEPOINT neg_t05');
        try {
          const result = await db.execute(statement);
          return { ok: true, rowCount: result.rowCount ?? 0, rows: result.rows };
        } catch (error) {
          return { ok: false, error };
        } finally {
          await client.query('ROLLBACK TO SAVEPOINT neg_t05');
        }
      };
      const violations = await truncateAndMoveViolations(
        client,
        [{ table: 'neg_t05_svuotabile', key: 'shop_id' }],
        { shopA, shopB },
        asOwner,
      );
      expect(violations).toEqual([
        'neg_t05_svuotabile: TRUNCATE non rifiutato (0 righe)',
        'neg_t05_svuotabile: spostamento di una riga di A nel negozio B non rifiutato (1 righe)',
      ]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('NEG-004: inShopRolledBack esegue l’istruzione con il contesto di A in una sola transazione, che si annulla sempre, con lock_timeout di 5 secondi in vigore per l’istruzione e non oltre la transazione (05 BIL-T09, R4-2: un TRUNCATE concesso per sbaglio non ferma a lungo le query sulla tabella)', async () => {
    // inShopRolledBack prende la connessione con appPool.connect() (createDbContext): recordLockTimeouts registra ogni
    // istruzione con il lock_timeout in vigore subito prima. expectLockTimeoutTransaction della stessa fixture non va
    // bene qui: vuole il COMMIT e l'impostazione del tempo come prima istruzione dopo BEGIN, mentre questa transazione
    // si annulla sempre e la sua prima istruzione dopo BEGIN imposta il contesto del negozio. L'istruzione provata è
    // un UPDATE permesso, che riesce: dopo un errore la transazione sarebbe fallita, e la fixture non potrebbe leggere
    // il valore (SHOW) prima del ROLLBACK.
    const pid = await backendPid(appPool);
    const record = await recordLockTimeouts(appPool, () =>
      inShopRolledBack(
        context,
        shopA,
        sql`UPDATE ${tableRef('shops')} SET name = name WHERE ${matches('shops', 'id', shopA)}`,
      ),
    );

    expect(record.result).toMatchObject({ ok: true, rowCount: 1 });
    const texts = record.statements.map((statement) => statement.text);
    expect(texts[0], 'la prima istruzione apre la transazione').toMatch(/^begin$/i);
    expect(texts.at(-1), "l'ultima la annulla").toMatch(/^rollback$/i);
    expect(
      texts.filter((text) => /^(begin|commit|rollback)$/i.test(text)),
      'una sola transazione',
    ).toHaveLength(2);
    const before = record.statements[0]?.lockTimeout;
    expect(before, 'il valore della connessione prima della transazione non è già 5s').not.toBe('5s');
    expect(
      record.statements
        .filter(({ text }) => /^UPDATE "public"\."shops" SET name = name WHERE /.test(text))
        .map(({ lockTimeout }) => lockTimeout),
      'l’istruzione ricevuta gira una volta, con lock_timeout 5s',
    ).toEqual(['5s']);
    // Dopo l'annullamento la stessa connessione torna al pool (una sola connessione) con il valore di prima. Con la
    // transazione annullata non resterebbe nemmeno un SET senza LOCAL: conta che nulla arrivi a chi la prende dopo.
    expect(await backendPid(appPool), 'la connessione della transazione, tornata al pool').toBe(pid);
    const after = await appPool.query<{ lock_timeout: string }>('SHOW lock_timeout');
    expect(after.rows[0]?.lock_timeout).toBe(before);
  });

  it('NEG-004: il controllo segnala un TRUNCATE e uno spostamento finiti allo scadere dell’attesa del blocco (55P03): non sono rifiutati dal permesso e restano violazioni (05 BIL-T09, R4-2)', async () => {
    // L'esito di inShopRolledBack quando l'istruzione aspetta un blocco oltre i 5 secondi: withShop rilancia l'errore
    // di PostgreSQL (55P03, «canceling statement due to lock timeout») come DbError, con il messaggio generico della
    // classe 55. Così un permesso concesso per sbaglio si segnala anche se un'altra transazione tiene la tabella.
    const lockTimeout = toDbError(
      Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03', severity: 'ERROR' }),
    );
    const violations = await truncateAndMoveViolations(
      owner(),
      [{ table: 'shops', key: 'id' }],
      { shopA, shopB },
      async (): Promise<Outcome> => ({ ok: false, error: lockTimeout }),
    );
    expect(violations).toEqual([
      'shops: TRUNCATE non rifiutato (Errore del database (codice 55P03).)',
      'shops: spostamento di una riga di A nel negozio B non rifiutato (Errore del database (codice 55P03).)',
    ]);
  });

  it('NEG-003: senza contesto, sulla stessa connessione riusata dopo una transazione con contesto, ogni tabella di negozio dà 0 righe senza errori e un inserimento è rifiutato dalla policy', async () => {
    expect(await noContextViolations(owner(), context, appPool, shopA)).toEqual([]);
  });

  it('NEG-003: il controllo senza contesto segnala le righe lette, un inserimento accettato o rifiutato per un altro motivo (un vincolo, o 42501 senza il messaggio della policy) e una riga di A mancante, e non segnala la connessione riusata', async () => {
    const client = await owner().connect();
    try {
      await client.query('BEGIN');
      await createShopTable(client, 'neg_t05_leggibile', [shopA, shopB]);
      await createShopTable(client, 'neg_t05_altro_rifiuto', [shopA, shopB]);
      // Le righe nuove violano il vincolo (le esistenti no, NOT VALID): l'inserimento è rifiutato, ma non dalla policy.
      await client.query('ALTER TABLE public.neg_t05_altro_rifiuto ADD CONSTRAINT neg_t05_mai CHECK (false) NOT VALID');
      // Il trigger rifiuta l'inserimento con 42501, ma con il messaggio di un permesso mancante: non è la policy.
      await createDeniedTable(client, [shopA, shopB]);
      await createShopTable(client, 'neg_t05_senza_righe');
      // Contesto e pool finti usano la stessa connessione, come il pool di una sola connessione di app_user.
      const violations = await noContextViolations(client, ownerContext(client), ownerAppPool(client), shopA);
      expect(violations).not.toContain(OTHER_CONNECTION);
      // Le altre tabelle danno violazioni anche loro (il proprietario vede tutto): contano solo quelle della prova.
      expect(violations.filter((violation) => violation.startsWith('neg_t05_')).sort()).toEqual([
        expect.stringMatching(/^neg_t05_altro_rifiuto: senza contesto INSERT dà 23514 /),
        'neg_t05_altro_rifiuto: senza contesto SELECT dà 2 righe',
        'neg_t05_leggibile: senza contesto INSERT accettato',
        'neg_t05_leggibile: senza contesto SELECT dà 2 righe',
        'neg_t05_negato: senza contesto INSERT dà 42501 permission denied for table neg_t05_negato',
        'neg_t05_negato: senza contesto SELECT dà 2 righe',
        'neg_t05_senza_righe: nessuna riga di A da copiare (fixture mancante)',
      ]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('NEG-003 00§4.2: il controllo senza contesto segnala un inserimento rifiutato con un codice fuori dalle classi 23 e 42 con il codice e il messaggio senza valori di DbError, mai con il messaggio, il dettaglio o il suggerimento di PostgreSQL', async () => {
    const client = await owner().connect();
    try {
      await client.query('BEGIN');
      await createShopTable(client, 'neg_t05_valore', [shopA, shopB]);
      // Il trigger rifiuta l'inserimento con 22023 e un valore nel messaggio, nel dettaglio e nel suggerimento: per la
      // classe 22 DbError non conserva il messaggio di PostgreSQL, che può contenere valori, e scrive solo il codice;
      // dettaglio e suggerimento non li conserva mai (errors.ts, 00 §4.2).
      await client.query(
        `CREATE FUNCTION public.neg_t05_valore_rifiuta() RETURNS trigger LANGUAGE plpgsql AS
           $$ BEGIN
                RAISE EXCEPTION 'valore riservato VALORE-PROVA-BILT09' USING ERRCODE = '22023',
                  DETAIL = 'dettaglio VALORE-PROVA-BILT09', HINT = 'suggerimento VALORE-PROVA-BILT09';
              END $$`,
      );
      await client.query(
        `CREATE TRIGGER neg_t05_valore_rifiuta BEFORE INSERT ON public.neg_t05_valore
           FOR EACH ROW EXECUTE FUNCTION public.neg_t05_valore_rifiuta()`,
      );
      // Contesto e pool finti usano la stessa connessione, come il pool di una sola connessione di app_user.
      const violations = await noContextViolations(client, ownerContext(client), ownerAppPool(client), shopA);
      // Le altre tabelle danno violazioni anche loro (il proprietario vede tutto): contano solo quelle della prova.
      expect(violations.filter((violation) => violation.startsWith('neg_t05_valore:')).sort()).toEqual([
        'neg_t05_valore: senza contesto INSERT dà 22023 Errore del database (codice 22023).',
        'neg_t05_valore: senza contesto SELECT dà 2 righe',
      ]);
      expect(violations.filter((violation) => violation.includes('VALORE-PROVA-BILT09'))).toEqual([]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('NEG-003: il controllo senza contesto segnala una connessione diversa da quella della transazione con il contesto, una volta sola e per prima, e poi prosegue: segnala anche le righe lette e l’inserimento accettato su una tabella di negozio', async () => {
    const client = await owner().connect();
    try {
      await client.query('BEGIN');
      await createShopTable(client, 'neg_t05_leggibile', [shopA, shopB]);
      // La transazione con il contesto risulta su un altro processo del server: il pid 0 non è di nessuna connessione.
      const elsewhere: DbContext = {
        withShop: <T>(_ctx: ShopCtx, fn: (tx: Tx) => Promise<T>) =>
          fn({ execute: async () => ({ rows: [{ pid: 0 }], rowCount: 1 }) } as unknown as Tx),
        withUser: () => Promise.reject(new Error('withUser non serve al controllo.')),
        withNewShop: () => Promise.reject(new Error('withNewShop non serve al controllo.')),
      };
      const violations = await noContextViolations(client, elsewhere, ownerAppPool(client), shopA);
      expect(violations[0]).toBe(OTHER_CONNECTION);
      expect(violations.filter((violation) => violation === OTHER_CONNECTION)).toHaveLength(1);
      // Il proprietario al posto di app_user legge le due righe e inserisce la copia della riga di A.
      expect(violations.filter((violation) => violation.startsWith('neg_t05_leggibile:')).sort()).toEqual([
        'neg_t05_leggibile: senza contesto INSERT accettato',
        'neg_t05_leggibile: senza contesto SELECT dà 2 righe',
      ]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

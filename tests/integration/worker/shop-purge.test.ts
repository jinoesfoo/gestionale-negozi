import { randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDb, getPool } from '@/server/db/client';
import { DbError } from '@/server/db/errors';
import { createFixtureShop, type FixtureShop, SHOP_DATA_FIXTURES } from '@/server/db/isolation/fixtures';
import type { ShopToPurge } from '@/server/db/shop-purge';
import { nominateAdmin, platformAdminOf } from '../../fixtures/admin';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { expectLockTimeoutTransaction, recordLockTimeouts } from '../../fixtures/lock-timeouts';
import { backendPid, settle, waitUntilBlocked } from '../../fixtures/pg-locks';
import { archivedInvoicesOf, insertSdiInvoice, type SdiRow, sdiInvoicesOf } from '../../fixtures/sdi-invoices';
import { setFiscalData } from '../../fixtures/shop-billing';
import { addShopMember, createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';

// La cancellazione dei negozi sul database vero (05 BIL-013; note del piano di BIL-T09, decisioni 1, 2, 3 e 14; 02
// §Funzioni di piattaforma, righe 150-152; 00 R-DATI-9 e §5). Le tre funzioni nascono con la migrazione 0036 e il
// modulo src/server/db/shop-purge.ts in fase codice: finché mancano, le prove falliscono (42883, modulo mancante).
// - purge_shop(p_shop_id), di app_worker (W), chiamata come app_worker su un negozio closed da 40 giorni con una riga
//   in ogni tabella con shop_id (le fixture inerti di NEG-T05, src/server/db/isolation/fixtures.ts, e le tabelle
//   scoperte dal catalogo come nel test di separazione): dopo, 0 righe del negozio in ogni tabella e nessuna riga di
//   shops; i membri del negozio rimasti senza membership di nessuno stato e non amministratori della piattaforma non
//   esistono più, con sessioni, account, passkey, twoFactor, two_factor_failures, known_logins e le righe di
//   verification con il loro id, qualunque sia il prefisso (2fa-, factor-enroll:, reset-password-sha256:,
//   password-reset-sent: e uno sconosciuto); restano, con tutte le loro righe, chi ha un'altra membership, attiva o no,
//   gli amministratori (presenti in platform_admins, anche con active false) e gli utenti che non sono membri del
//   negozio; una sola riga di piattaforma shop_purged (attore system, oggetto il negozio, after { isTest, deletedUsers,
//   archivedInvoices }: da BIL-T11 la fixture di sdi_invoices, con stato accepted, di un negozio non is_test finisce
//   nell'archivio, e archivedInvoices vale 1; per un negozio is_test 0). Un negozio non cancellabile (non closed, closed da meno di 30 giorni contati come
//   intervallo da closed_at, is_test senza purge_requested_at, purge_requested_at senza is_test) → 55000 e nulla
//   cancellato; un id senza negozio → P0002; i messaggi non contengono valori.
// - R-DATI-9 con tabelle sintetiche, create in transazioni del proprietario che si annullano sempre (nessuna tabella ha
//   ancora i trigger: sdi_invoices arriva in BIL-T11): purge_shop disabilita append_only_guard solo per la
//   cancellazione e lo riattiva (tgenabled 'O'), non tocca append_only_guard_truncate, cancella per negozio con DELETE
//   le righe che si rimandano nella stessa tabella, le figlie prima delle madri fra tabelle diverse, e rifiuta un ciclo
//   fra tabelle diverse con 55000. Le tabelle sintetiche non hanno chiavi esterne verso shops: nessun blocco per gli
//   altri file di test. Un append_only_guard già disattivato resta com'è, uno ENABLE ALWAYS o ENABLE REPLICA torna nel
//   suo modo (nota della fase codice in 05 e in 02, riga di purge_shop; casi aggiunti dopo la revisione del 13/12).
//   Le righe delle tabelle con shop_id si cancellano mentre la riga di shops c'è ancora, e quella di shops solo dopo:
//   un trigger che a ogni DELETE cerca la riga del negozio la trova sempre (con una chiave ON DELETE CASCADE verso
//   shops, una cascata partita prima troverebbe append_only_guard ancora attivo).
// - closedRetentionDays di platform_config, cambiata in una transazione del proprietario che si annulla sempre, dove si
//   chiamano anche le due funzioni, di cui il proprietario è anche il proprietario. Mancante, nulla o minore di 1 →
//   22023 in shops_to_purge e in purge_shop (nota della fase codice), con un messaggio che nomina closedRetentionDays
//   senza il valore letto (−37). Le due funzioni contano con il valore della riga, non con 30 fisso (02, regole
//   comuni): portata a 10, purge_shop cancella un negozio closed da 12 giorni, e shops_to_purge prenota quello chiuso
//   il giorno oggi − 9 e restituisce da cancellare quello chiuso il giorno oggi − 12 con l'avviso di 5 giorni fa. Con
//   30, purge_shop rifiuta con 55000 un negozio closed da esattamente 30 giorni (closed_at = now() − 30 giorni nella
//   stessa transazione: «più dei giorni di conservazione», il complemento di admin_reopen_shop) e cancella quello
//   closed da un millisecondo di più.
// - shops_to_purge(p_notice_days), di app_worker: per un negozio chiuso il giorno G (giorno di Roma di closed_at)
//   prenota l'avviso (notify true, purge_notice_sent_at = now()) da G + 31 − p_notice_days, con purge_on il più tardo
//   fra G + 31 e oggi + p_notice_days; restituisce da cancellare (notify false) solo i negozi avvisati da almeno
//   p_notice_days giorni di calendario, con purge_on il più tardo fra G + 31 e il giorno dell'avviso + p_notice_days
//   (il lavoro usa 3; alcune prove anche 1 e 5); mai i negozi is_test né quelli non closed; p_notice_days nullo o
//   minore di 1 → 22023, con un messaggio che nomina p_notice_days senza il valore ricevuto; has_active_export falso
//   per i negozi di questo file, che non hanno esportazioni (da OPS-T08 la colonna legge exports: le sue prove stanno in
//   tests/integration/app/exports-functions.test.ts, e gli altri negozi del database condiviso possono averla vera).
//   Restituisce prima le righe prenotate dalla chiamata e poi quelle da cancellare,
//   ciascun gruppo in ordine di id (nota della fase codice). I giorni sono quelli di Roma qualunque sia il fuso della
//   sessione (Pacific/Kiritimati ed Etc/GMT+12, impostati solo nella transazione della prova), e non quelli UTC: un
//   negozio chiuso alle 00:30 di Roma del giorno oggi − 27, in UTC ancora oggi − 28, non è prenotato con 3 giorni di
//   avviso, quello chiuso alle 23:30 del giorno prima sì; per un negozio chiuso da 40 giorni, l'avviso delle 00:30 di
//   Roma del giorno oggi − 3, in UTC ancora oggi − 4, lo rende da cancellare con purge_on oggi (non oggi − 1), quello
//   delle 00:30 del giorno oggi − 2, in UTC ancora oggi − 3, non ancora. La funzione prenota l'avviso di **tutti** i
//   negozi del database, che è condiviso con gli altri file di test ed è anche quello di sviluppo: ogni chiamata sta in
//   una transazione che si annulla sempre (di app_worker, oppure del proprietario quando la prova crea i suoi negozi
//   nella stessa transazione), e le prove guardano solo le righe dei negozi di questo file.
// - shops_purge_notice_release(p_shop_id), di app_worker: azzera l'avviso del negozio closed non is_test indicato, e di
//   nessun altro.
// - Transazioni concorrenti (decisioni 1 e 14; 02 righe 150 e 151), con tests/fixtures/pg-locks.ts: il rivale, una
//   connessione del proprietario, scrive senza confermare; la funzione provata parte su una connessione di app_worker
//   e si ferma sul suo blocco (waitUntilBlocked guarda pg_locks dall'altra connessione del pool del proprietario, che
//   ne ha due); il rivale conferma, e solo dopo si guarda l'esito. Il rivale si chiude sempre, anche quando
//   waitUntilBlocked fallisce, prima di aspettare la chiamata ferma. purge_shop decide sulla riga del negozio letta
//   dopo il blocco (FOR UPDATE): un negozio closed da 40 giorni che il rivale riapre è rifiutato con 55000 e non perde
//   nulla. purge_shop blocca gli utenti raccolti prima di decidere chi cancellare: il titolare a cui il rivale aggiunge
//   una membership in un altro negozio resta con tutte le sue righe, e il negozio è cancellato (deletedUsers 0).
//   shops_to_purge, in una transazione annullata, con il rivale che prenota l'avviso di X e libera quello di Z (da
//   soli, X da avvisare e Z da cancellare): non restituisce né X (avviso già prenotato da altri, che non riscrive) né
//   Z (niente cancellazione senza avviso). Le scritture confermate del rivale toccano solo negozi e utenti di questo
//   file.
// - app_user riceve 42501 su tutte e tre (NEG-006; proprietà e ruoli li prova anche platform-functions.test.ts).
// - Il lato worker di src/server/db/shop-purge.ts con il pool del processo, che qui è app_worker: purgeShop (DbError
//   con il codice P0002 o 55000; purge_shop in una transazione con lock_timeout di 30 secondi, nota R1-1 della fase
//   codice, letto con SHOW su ogni istruzione da tests/fixtures/lock-timeouts.ts), releasePurgeNotice,
//   shopSubscriptionForPurge e shopsToPurge (purge_on come testo AAAA-MM-GG, scritto con to_char anche quando la
//   connessione ha DateStyle 'SQL, DMY'; closed_at come Date). shopsToPurge prenoterebbe gli avvisi di tutti i negozi:
//   le sue prove fanno passare il pool del processo per una sola connessione, in una transazione che si annulla sempre.
// Il tempo si sposta retrodatando le righe con il proprietario (00 §5): closed_at e purge_notice_sent_at alle 12:00 di
// un giorno di Roma (alle 00:30 o alle 23:30 nelle prove sul giorno UTC, che contano solo giorni di calendario), così
// l'esito non cambia con l'ora del giorno in cui girano le prove né con l'ora legale; i giorni attesi si calcolano in
// SQL con now() della stessa transazione di shops_to_purge. La preparazione usa però un altro now(): se fra le due cade
// la mezzanotte di Roma, i giorni attesi si spostano di uno. Per questo setShopState restituisce il giorno di Roma del
// suo now(), e ogni prova di shops_to_purge sui negozi che prepara controlla per prima cosa che sia anche quello della
// sua transazione (altrimenti fallisce con l'invito a rilanciare); le prove che creano i negozi nella stessa
// transazione della chiamata hanno un solo now() e non ne hanno bisogno. La conservazione (closedRetentionDays di
// platform_config) è 30 giorni: la cambiano solo le transazioni annullate del proprietario. Negozi e utenti hanno id e
// sottodomini casuali e si cancellano alla fine per id, con le righe di piattaforma shop_purged dei negozi di questo
// file.

const owner = () => rolePool('owner');
const worker = () => rolePool('worker');
const RUN = randomBytes(4).toString('hex');
/** Gli id dei negozi e degli utenti creati da questo file, gli unici che afterAll cancella. */
const shopIds: string[] = [];
const userIds: string[] = [];
let counter = 0;

beforeAll(async () => {
  const result = await owner().query<{ value: unknown }>(
    "SELECT value FROM public.platform_config WHERE key = 'closedRetentionDays'",
  );
  expect(result.rows[0]?.value, 'closedRetentionDays di platform_config: le prove contano su 30 giorni').toBe(30);
});

afterAll(async () => {
  // Le righe di piattaforma shop_purged (shop_id nullo, oggetto il negozio) dei negozi di questo file.
  await owner().query('DELETE FROM public.audit_log WHERE shop_id IS NULL AND object_id = ANY($1::text[])', [shopIds]);
  await deleteTestShops(owner(), shopIds);
  await deleteTestUsers(owner(), userIds);
  await closeDb();
  await closeRolePools();
});

type ShopStatus = 'trial' | 'active' | 'payment_processing' | 'payment_failed' | 'suspended' | 'closed';

interface ShopState {
  status: ShopStatus;
  /** closed_at alle 12:00 del giorno di Roma di tanti giorni fa; senza, e senza closedHoursAgo, nullo. */
  closedDaysAgo?: number | null;
  /** closed_at = now() meno tante ore, per i confini dell'intervallo di conservazione; prevale su closedDaysAgo. */
  closedHoursAgo?: number | null;
  /** purge_notice_sent_at alle 12:00 del giorno di Roma di tanti giorni fa; senza, nessun avviso. */
  noticeDaysAgo?: number | null;
  isTest?: boolean;
  purgeRequested?: boolean;
}

/**
 * Le 12:00 del giorno di calendario di Roma di `$n` giorni fa, in SQL sul parametro: un'ora fissa, lontana
 * dalla mezzanotte e dal cambio dell'ora, così le prove sui giorni di calendario non dipendono dall'ora del giorno in
 * cui girano, purché preparazione e prova cadano nello stesso giorno di Roma (setShopState ne restituisce il giorno).
 */
const romeNoon = (param: string) =>
  `((((now() AT TIME ZONE 'Europe/Rome')::date - ${param}::int) + time '12:00') AT TIME ZONE 'Europe/Rome')`;

/**
 * Porta il negozio nello stato dato, con il proprietario (00 §5: il tempo si sposta retrodatando le righe), e
 * restituisce il giorno di Roma (AAAA-MM-GG) del now() da cui ha contato i giorni: la guardia di mezzanotte delle prove
 * di shops_to_purge lo confronta con quello della loro transazione.
 */
async function setShopState(shopId: string, state: ShopState): Promise<string> {
  const result = await owner().query<{ day: string }>(
    `UPDATE public.shops
        SET status = $2, status_changed_at = now(),
            closed_at = CASE WHEN $3::int IS NOT NULL THEN now() - make_interval(hours => $3::int)
                             WHEN $4::int IS NOT NULL THEN ${romeNoon('$4')} END,
            purge_notice_sent_at = CASE WHEN $5::int IS NOT NULL THEN ${romeNoon('$5')} END,
            is_test = $6::boolean,
            purge_requested_at = CASE WHEN $7::boolean THEN now() END
      WHERE id = $1::uuid
      RETURNING ((now() AT TIME ZONE 'Europe/Rome')::date)::text AS day`,
    [
      shopId,
      state.status,
      state.closedHoursAgo ?? null,
      state.closedDaysAgo ?? null,
      state.noticeDaysAgo ?? null,
      state.isTest ?? false,
      state.purgeRequested ?? false,
    ],
  );
  expect(result.rowCount, 'negozio di prova da preparare').toBe(1);
  return result.rows[0]!.day;
}

/** Un negozio di prova con il giorno di Roma (AAAA-MM-GG) in cui setShopState lo ha preparato. */
interface PreparedShop extends TestShop {
  setupDay: string;
}

/** Un negozio di prova (tests/fixtures/shops.ts) nello stato dato, senza righe nelle altre tabelle. */
async function newShop(state: ShopState): Promise<PreparedShop> {
  counter += 1;
  const shop = await createTestShop(owner(), `pu-${counter}`);
  shopIds.push(shop.id);
  return { ...shop, setupDay: await setShopState(shop.id, state) };
}

/**
 * Un negozio delle fixture inerti di NEG-T05, le stesse di isolation-check, con una riga in ogni tabella con shop_id;
 * la fixture di memberships ne fa titolare `userId`, che crea come utente delle fixture se non esiste già.
 */
async function newFixtureShop(label: string, userId?: string): Promise<FixtureShop> {
  counter += 1;
  const titolare = userId ?? `bil-t09-${RUN}-${counter}`;
  if (userId === undefined) userIds.push(titolare);
  const shop = await createFixtureShop(owner(), {
    subdomain: `bil-t09-${label}-${randomBytes(4).toString('hex')}`,
    name: `Negozio BIL-T09 ${label}`,
    userId: titolare,
  });
  shopIds.push(shop.id);
  for (const fixture of Object.values(SHOP_DATA_FIXTURES)) await fixture(owner(), shop);
  return shop;
}

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  userIds.push(user.id);
  return user;
}

/** Le tabelle di public con una colonna shop_id, scoperte dal catalogo con il criterio di NEG-T05 e di purge_shop. */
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

const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Le righe del negozio in ogni tabella data, contate dal client (il proprietario non ha la RLS). */
async function rowCounts(
  shopId: string,
  tables: readonly string[],
  client: Pool | PoolClient = owner(),
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of tables) {
    const result = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.${quoteIdent(table)} WHERE shop_id = $1::uuid`,
      [shopId],
    );
    counts[table] = result.rows[0]?.n ?? -1;
  }
  return counts;
}

const zeroCounts = (tables: readonly string[]) => Object.fromEntries(tables.map((table) => [table, 0]));

async function shopExists(shopId: string, client: Pool | PoolClient = owner()): Promise<boolean> {
  const result = await client.query('SELECT 1 FROM public.shops WHERE id = $1::uuid', [shopId]);
  return result.rowCount === 1;
}

/** closed_at e purge_notice_sent_at salvati del negozio, letti dal proprietario. */
async function shopDates(shopId: string): Promise<{ closedAt: Date | null; notice: Date | null }> {
  const result = await owner().query<{ closed_at: Date | null; notice: Date | null }>(
    'SELECT closed_at, purge_notice_sent_at AS notice FROM public.shops WHERE id = $1::uuid',
    [shopId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('Negozio di prova non trovato: mancano le sue date.');
  return { closedAt: row.closed_at, notice: row.notice };
}

interface PurgeAuditRow {
  shop_id: string | null;
  actor_type: string;
  actor_user_id: string | null;
  object_type: string | null;
  after: unknown;
}

/** Le righe di registro shop_purged con oggetto il negozio. */
async function purgeAudit(shopId: string): Promise<PurgeAuditRow[]> {
  const result = await owner().query<PurgeAuditRow>(
    `SELECT shop_id::text AS shop_id, actor_type, actor_user_id, object_type, after
       FROM public.audit_log WHERE action = 'shop_purged' AND object_id = $1 ORDER BY created_at, id`,
    [shopId],
  );
  return result.rows;
}

/**
 * La riga di piattaforma attesa dopo la cancellazione (02, decisione 14): archivedInvoices è il numero delle righe di
 * sdi_invoices copiate nell'archivio (BIL-T11; 0 per un negozio is_test o senza righe arrivate allo SDI).
 */
const purgedRow = (isTest: boolean, deletedUsers: number, archivedInvoices = 0): PurgeAuditRow => ({
  shop_id: null,
  actor_type: 'system',
  actor_user_id: null,
  object_type: 'shop',
  after: { isTest, deletedUsers, archivedInvoices },
});

interface PgFailure {
  code: string | undefined;
  message: string;
  detail: string | undefined;
  hint: string | undefined;
}

/** L'errore di `run` (codice SQLSTATE, messaggio, dettaglio e suggerimento), o null se riesce. */
async function failureOf(run: () => Promise<unknown>): Promise<PgFailure | null> {
  try {
    await run();
    return null;
  } catch (error) {
    const { code, message, detail, hint } = error as Partial<PgFailure> & { message: string };
    return { code, message, detail, hint };
  }
}

/** I testi dell'errore (messaggio, dettaglio, suggerimento) non contengono il valore: soli nomi (02, decisione 14). */
function expectNoValue(failure: PgFailure | null, value: string): void {
  const text = [failure?.message, failure?.detail, failure?.hint].filter((part) => part !== undefined).join(' ');
  expect(text).not.toContain(value);
}

/** `run` su una connessione del pool, in una transazione che si annulla sempre. */
async function rolledBack<T>(pool: Pool, run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    return await run(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

/** L'errore dell'istruzione eseguita in un savepoint che si annulla sempre, o null se riesce. */
async function failureInSavepoint(client: PoolClient, text: string, values: unknown[] = []): Promise<PgFailure | null> {
  await client.query('SAVEPOINT bil_t09');
  try {
    return await failureOf(() => client.query(text, values));
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT bil_t09');
  }
}

/** purge_shop come app_worker, il ruolo del lavoro shops.purge, fuori da ogni transazione del test. */
const purgeAsWorker = (shopId: string) => worker().query('SELECT public.purge_shop($1::uuid)', [shopId]);

// --- Utenti e righe collegate ---

/** Una sessione di Better Auth dell'utente, scritta dal proprietario. */
async function insertSession(userId: string): Promise<void> {
  await owner().query(
    `INSERT INTO public."session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId", "kind",
                                   "originHost", "rememberMe", "authenticatedAt")
     VALUES ($1, now() + interval '1 day', $2, now(), now(), $3, 'password_totp', 'app.localhost:3000', false, now())`,
    [randomUUID(), randomUUID(), userId],
  );
}

/**
 * Una riga di verification con l'id dell'utente come "value" e l'identificatore dato, con il suo prefisso (sessione
 * provvisoria del TOTP 2fa-, link factor-enroll:, token reset-password-sha256: e la sua riserva password-reset-sent:).
 */
async function insertVerification(identifier: string, userId: string): Promise<void> {
  await owner().query(
    `INSERT INTO public."verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now() + interval '10 minutes', now(), now())`,
    [randomUUID(), identifier, userId],
  );
}

/** Passkey, TOTP, contatore dei fallimenti del secondo fattore e browser già visto dell'utente. */
async function insertFactorRows(userId: string): Promise<void> {
  await owner().query(
    `INSERT INTO public."passkey" ("id", "name", "publicKey", "userId", "credentialID", "counter", "deviceType",
                                   "backedUp", "transports", "createdAt")
     VALUES ($1, 'prova', 'chiave', $2, $3, 0, 'singleDevice', false, 'internal', now())`,
    [randomUUID(), userId, `credenziale-bil-t09-${randomUUID()}`],
  );
  await owner().query(
    `INSERT INTO public."twoFactor" ("id", "secret", "backupCodes", "userId", "verified")
     VALUES ($1, 'segreto-cifrato', 'codici-cifrati', $2, true)`,
    [randomUUID(), userId],
  );
  await owner().query(
    `INSERT INTO public.two_factor_failures (user_id, count, window_start, last_failure_at)
     VALUES ($1, 1, now(), now())`,
    [userId],
  );
  await owner().query('INSERT INTO public.known_logins (user_id, device_hash) VALUES ($1, $2)', [
    userId,
    randomBytes(32).toString('hex'),
  ]);
}

interface UserRows {
  user: number;
  session: number;
  account: number;
  passkey: number;
  twoFactor: number;
  two_factor_failures: number;
  known_logins: number;
  verification: number;
  memberships: number;
  platform_admins: number;
}

/** Le righe dell'utente in "user" e nelle tabelle collegate, contate dal proprietario. */
async function userRows(userId: string): Promise<UserRows> {
  const result = await owner().query<UserRows>(
    `SELECT (SELECT count(*)::int FROM public."user" WHERE "id" = $1) AS "user",
            (SELECT count(*)::int FROM public."session" WHERE "userId" = $1) AS "session",
            (SELECT count(*)::int FROM public."account" WHERE "userId" = $1) AS "account",
            (SELECT count(*)::int FROM public."passkey" WHERE "userId" = $1) AS "passkey",
            (SELECT count(*)::int FROM public."twoFactor" WHERE "userId" = $1) AS "twoFactor",
            (SELECT count(*)::int FROM public.two_factor_failures WHERE user_id = $1) AS two_factor_failures,
            (SELECT count(*)::int FROM public.known_logins WHERE user_id = $1) AS known_logins,
            (SELECT count(*)::int FROM public."verification" WHERE "value" = $1) AS "verification",
            (SELECT count(*)::int FROM public.memberships WHERE user_id = $1) AS memberships,
            (SELECT count(*)::int FROM public.platform_admins WHERE user_id = $1) AS platform_admins`,
    [userId],
  );
  return result.rows[0]!;
}

const NO_ROWS: UserRows = {
  user: 0,
  session: 0,
  account: 0,
  passkey: 0,
  twoFactor: 0,
  two_factor_failures: 0,
  known_logins: 0,
  verification: 0,
  memberships: 0,
  platform_admins: 0,
};

// --- shops_to_purge ---

interface PurgeRow {
  shop_id: string;
  closed_at: Date;
  purge_on: string;
  notify: boolean;
  has_active_export: boolean;
}

/**
 * shops_to_purge(p_notice_days) sulla connessione di app_worker del test, nella sua transazione che si annulla sempre;
 * purge_on come testo AAAA-MM-GG. has_active_export si controlla nelle righe dei negozi di ciascuna prova.
 */
async function shopsToPurge(client: PoolClient, days: number | null): Promise<PurgeRow[]> {
  const result = await client.query<PurgeRow>(
    `SELECT shop_id::text AS shop_id, closed_at, purge_on::text AS purge_on, notify, has_active_export
       FROM public.shops_to_purge($1::int)`,
    [days],
  );
  return result.rows;
}

/** Le righe del negozio fra quelle restituite. */
const rowsOf = (rows: readonly PurgeRow[], shop: { id: string }) => rows.filter((row) => row.shop_id === shop.id);

/** Oggi a Roma più `offset` giorni (AAAA-MM-GG) con now() della transazione: lo stesso giorno di shops_to_purge. */
async function romeDay(client: PoolClient, offset: number): Promise<string> {
  const result = await client.query<{ day: string }>(
    "SELECT ((now() AT TIME ZONE 'Europe/Rome')::date + $1::int)::text AS day",
    [offset],
  );
  return result.rows[0]!.day;
}

const MIDNIGHT = 'preparazione e prova a cavallo della mezzanotte di Roma: rilanciare';

/**
 * La guardia di mezzanotte, prima delle altre attese di una prova di shops_to_purge: il giorno di Roma della
 * transazione della prova è quello in cui setShopState ha preparato ognuno dei negozi dati. Altrimenti fra le due è
 * passata la mezzanotte di Roma e i giorni attesi sarebbero spostati di uno: la prova va rilanciata.
 */
async function expectSetupDay(client: PoolClient, shops: readonly PreparedShop[]): Promise<void> {
  const today = await romeDay(client, 0);
  expect(
    shops.map((shop) => shop.setupDay),
    MIDNIGHT,
  ).toEqual(shops.map(() => today));
}

/**
 * purge_notice_sent_at del negozio letto da app_worker nella transazione del test, nel contesto del negozio (RLS di
 * shops), e se è now() della transazione, cioè l'istante di una prenotazione fatta da quella transazione.
 */
async function noticeInTransaction(
  client: PoolClient,
  shopId: string,
): Promise<{ notice: Date | null; isNow: boolean }> {
  await client.query("SELECT set_config('app.shop_id', $1, true)", [shopId]);
  const result = await client.query<{ notice: Date | null; is_now: boolean | null }>(
    'SELECT purge_notice_sent_at AS notice, purge_notice_sent_at = now() AS is_now FROM public.shops WHERE id = $1::uuid',
    [shopId],
  );
  await client.query("SELECT set_config('app.shop_id', '', true)");
  expect(result.rows, 'il negozio letto nel suo contesto').toHaveLength(1);
  return { notice: result.rows[0]!.notice, isNow: result.rows[0]!.is_now === true };
}

// --- Tabelle sintetiche (R-DATI-9) ---

/** Un negozio di prova cancellabile (is_test, in prova, purge_requested_at), creato nella transazione del client. */
async function syntheticShop(client: PoolClient): Promise<string> {
  const result = await client.query<{ id: string }>(
    `INSERT INTO public.shops (name, subdomain, status, is_test, purge_requested_at)
     VALUES ('Negozio sintetico BIL-T09', $1, 'trial', true, now()) RETURNING id::text AS id`,
    [`bil-t09-sint-${randomBytes(4).toString('hex')}`],
  );
  return result.rows[0]!.id;
}

/** I trigger non interni della tabella con il loro stato (tgenabled: 'O' attivo, 'D' disattivato). */
async function triggerStates(client: PoolClient, table: string): Promise<Record<string, string>> {
  const result = await client.query<{ name: string; enabled: string }>(
    `SELECT tgname::text AS name, tgenabled::text AS enabled FROM pg_trigger
      WHERE tgrelid = $1::regclass AND NOT tgisinternal ORDER BY tgname`,
    [`public.${table}`],
  );
  return Object.fromEntries(result.rows.map((row) => [row.name, row.enabled]));
}

describe('purge_shop di un negozio closed oltre la conservazione, chiamata da app_worker (BIL-013)', () => {
  let shop: FixtureShop;
  let other: TestShop;
  let titolare: TestUser;
  let altroNegozio: TestUser;
  let inattivoAltrove: TestUser;
  let amministratore: TestUser;
  let inattivoQui: TestUser;
  let adminInattivo: TestUser;
  let estraneo: TestUser;
  let tables: string[];
  let countsBefore: Record<string, number>;
  let usersBefore: Record<string, UserRows>;
  let closedAt: Date | null;
  let toPurgeBefore: PurgeRow[];
  let inThreeDays: string;

  beforeAll(async () => {
    titolare = await newUser('pu-titolare');
    altroNegozio = await newUser('pu-altro-neg');
    inattivoAltrove = await newUser('pu-inatt-alt');
    amministratore = await newUser('pu-admin');
    inattivoQui = await newUser('pu-inatt-qui');
    adminInattivo = await newUser('pu-adm-inatt');
    estraneo = await newUser('pu-estraneo');

    // Il titolare è l'unico membro attivo: la fixture di memberships ne scrive la membership owner.
    shop = await newFixtureShop('chiuso-40', titolare.id);
    other = await newShop({ status: 'trial' });
    await addShopMember(owner(), shop.id, altroNegozio.id, 'manager');
    await addShopMember(owner(), other.id, altroNegozio.id, 'manager');
    await addShopMember(owner(), shop.id, inattivoAltrove.id, 'accountant');
    await addShopMember(owner(), other.id, inattivoAltrove.id, 'operator', { active: false });
    await addShopMember(owner(), shop.id, amministratore.id, 'manager');
    await nominateAdmin(owner(), amministratore.id);
    await addShopMember(owner(), shop.id, inattivoQui.id, 'operator', { active: false });
    // Membro del solo negozio cancellato e amministratore disattivato: resta, perché conta la presenza in
    // platform_admins, non active. L'estraneo non ha nessuna membership: non è fra i membri raccolti, e resta.
    await addShopMember(owner(), shop.id, adminInattivo.id, 'manager');
    await nominateAdmin(owner(), adminInattivo.id, { active: false });

    await insertSession(titolare.id);
    await insertFactorRows(titolare.id);
    await insertVerification(`2fa-${randomUUID()}`, titolare.id);
    await insertVerification(`factor-enroll:${randomUUID()}`, titolare.id);
    // Gli altri prefissi del progetto (token di recupero della password e loro riserve) e uno sconosciuto: purge_shop
    // cancella le righe per "value", qualunque sia il prefisso (02, riga di purge_shop), senza un filtro sui prefissi.
    await insertVerification(`reset-password-sha256:${randomUUID()}`, titolare.id);
    await insertVerification(`password-reset-sent:${titolare.id}`, titolare.id);
    await insertVerification(`bil-t09-prefisso-qualunque:${randomUUID()}`, titolare.id);
    await insertSession(inattivoQui.id);
    await insertVerification(`factor-enroll:${randomUUID()}`, inattivoQui.id);
    await insertVerification(`factor-enroll:${randomUUID()}`, altroNegozio.id);
    // I membri che restano hanno le stesse righe del titolare: purge_shop le cancella solo per gli utenti che cancella.
    for (const user of [altroNegozio, amministratore]) {
      await insertSession(user.id);
      await insertFactorRows(user.id);
    }

    await setShopState(shop.id, { status: 'closed', closedDaysAgo: 40 });

    tables = await shopTables();
    countsBefore = await rowCounts(shop.id, tables);
    usersBefore = {};
    for (const user of [titolare, inattivoQui, adminInattivo]) usersBefore[user.id] = await userRows(user.id);
    closedAt = (await shopDates(shop.id)).closedAt;
    [toPurgeBefore, inThreeDays] = await rolledBack(worker(), async (client): Promise<[PurgeRow[], string]> => [
      rowsOf(await shopsToPurge(client, 3), shop),
      await romeDay(client, 3),
    ]);

    await purgeAsWorker(shop.id);
  });

  it('BIL-013: prima della cancellazione ogni tabella con shop_id, scoperta dal catalogo come in NEG-T05, ha almeno una riga del negozio, e shops_to_purge lo restituisce da avvisare', () => {
    expect(tables).toEqual(
      expect.arrayContaining([
        'audit_log',
        'invitations',
        'memberships',
        'sdi_invoices',
        'shop_modules',
        'shop_secrets',
        'subscriptions',
        'terms_acceptances',
      ]),
    );
    expect(Object.entries(countsBefore).filter(([, count]) => count < 1)).toEqual([]);
    expect(toPurgeBefore).toEqual([
      { shop_id: shop.id, closed_at: closedAt, purge_on: inThreeDays, notify: true, has_active_export: false },
    ]);
  });

  it('BIL-013 NEG-006: dopo purge_shop ogni tabella con shop_id ha 0 righe del negozio e la riga di shops non esiste più; l’altro negozio dei membri resta con le sue membership', async () => {
    expect(await rowCounts(shop.id, tables)).toEqual(zeroCounts(tables));
    expect(await shopExists(shop.id)).toBe(false);
    expect(await shopExists(other.id)).toBe(true);
    const members = await owner().query<{ user_id: string; active: boolean }>(
      'SELECT user_id, active FROM public.memberships WHERE shop_id = $1::uuid',
      [other.id],
    );
    expect(Object.fromEntries(members.rows.map((row) => [row.user_id, row.active]))).toEqual({
      [altroNegozio.id]: true,
      [inattivoAltrove.id]: false,
    });
  });

  it('BIL-013: purge_shop cancella i membri del negozio rimasti senza membership di nessuno stato e non amministratori (anche quello con la sola membership inattiva), con sessioni, account, passkey, twoFactor, two_factor_failures, known_logins e le righe di verification con il loro id, qualunque sia il prefisso (2fa-, factor-enroll:, reset-password-sha256:, password-reset-sent: e uno sconosciuto); tiene, con tutte le loro righe, chi ha un’altra membership, attiva o no, gli amministratori della piattaforma (anche con active false) e chi non è membro del negozio', async () => {
    // Le righe preparate c'erano davvero: le cinque di verification hanno prefissi diversi.
    expect(usersBefore[titolare.id]).toEqual({
      user: 1,
      session: 1,
      account: 1,
      passkey: 1,
      twoFactor: 1,
      two_factor_failures: 1,
      known_logins: 1,
      verification: 5,
      memberships: 1,
      platform_admins: 0,
    });
    expect(usersBefore[inattivoQui.id]).toEqual({
      ...NO_ROWS,
      user: 1,
      session: 1,
      account: 1,
      verification: 1,
      memberships: 1,
    });
    expect(usersBefore[adminInattivo.id]).toEqual({
      ...NO_ROWS,
      user: 1,
      account: 1,
      memberships: 1,
      platform_admins: 1,
    });

    expect(await userRows(titolare.id)).toEqual(NO_ROWS);
    expect(await userRows(inattivoQui.id)).toEqual(NO_ROWS);
    // Chi resta tiene sessione, account, passkey, twoFactor, two_factor_failures e known_logins: purge_shop usa per
    // queste tabelle solo l'insieme degli utenti che cancella.
    const factorRows = { session: 1, account: 1, passkey: 1, twoFactor: 1, two_factor_failures: 1, known_logins: 1 };
    expect(await userRows(altroNegozio.id)).toEqual({
      ...NO_ROWS,
      ...factorRows,
      user: 1,
      verification: 1,
      memberships: 1,
    });
    expect(await userRows(inattivoAltrove.id)).toEqual({ ...NO_ROWS, user: 1, account: 1, memberships: 1 });
    expect(await userRows(amministratore.id)).toEqual({ ...NO_ROWS, ...factorRows, user: 1, platform_admins: 1 });
    // L'amministratore disattivato perde solo la membership del negozio cancellato; la sua riga resta disattivata.
    expect(await userRows(adminInattivo.id)).toEqual({ ...NO_ROWS, user: 1, account: 1, platform_admins: 1 });
    expect(await platformAdminOf(owner(), adminInattivo.id)).toMatchObject({ active: false });
    // Chi non è membro del negozio non è fra gli utenti raccolti, anche se non ha nessuna membership.
    expect(await userRows(estraneo.id)).toEqual({ ...NO_ROWS, user: 1, account: 1 });
  });

  it('BIL-013 BIL-016: purge_shop scrive una sola riga di piattaforma shop_purged: shop_id nullo, attore system senza utente, oggetto il negozio, after { isTest: false, deletedUsers: 2, archivedInvoices: 1 } (la fattura accepted della fixture, copiata nell’archivio)', async () => {
    expect(await purgeAudit(shop.id)).toEqual([purgedRow(false, 2, 1)]);
  });

  it('BIL-013: dopo la cancellazione shops_to_purge non restituisce più il negozio', async () => {
    const rows = await rolledBack(worker(), (client) => shopsToPurge(client, 3));
    expect(rowsOf(rows, shop)).toEqual([]);
  });
});

describe('purge_shop: quali negozi si cancellano (BIL-013; decisioni 3 e 14)', () => {
  const NOT_ELIGIBLE: { name: string; label: string; state: ShopState }[] = [
    ...(['trial', 'active', 'payment_processing', 'payment_failed', 'suspended'] as const).map((status) => ({
      name: `${status} (con un closed_at di 40 giorni fa, che senza lo stato closed non basta)`,
      label: `el-${status.replaceAll('_', '-')}`,
      state: { status, closedDaysAgo: 40 },
    })),
    { name: 'closed da 10 giorni', label: 'el-closed-10', state: { status: 'closed', closedDaysAgo: 10 } },
    {
      name: 'closed da 30 giorni meno 3 ore (la conservazione è un intervallo da closed_at)',
      label: 'el-closed-30-meno-3h',
      state: { status: 'closed', closedHoursAgo: 30 * 24 - 3 },
    },
    {
      name: 'is_test closed da 10 giorni senza purge_requested_at',
      label: 'el-test-10',
      state: { status: 'closed', closedDaysAgo: 10, isTest: true },
    },
    {
      name: 'in prova non is_test con purge_requested_at',
      label: 'el-purge-non-test',
      state: { status: 'trial', purgeRequested: true },
    },
  ];

  it.each(NOT_ELIGIBLE)(
    'BIL-013: purge_shop rifiuta con 55000 un negozio $name, con un messaggio senza valori, e non cancella nulla',
    async ({ label, state }) => {
      const shop = await newFixtureShop(label);
      await setShopState(shop.id, state);
      const tables = await shopTables();
      const before = await rowCounts(shop.id, tables);
      expect(Object.entries(before).filter(([, count]) => count < 1)).toEqual([]);

      const failure = await failureOf(() => purgeAsWorker(shop.id));
      expect(failure?.code).toBe('55000');
      expectNoValue(failure, shop.id);

      expect(await rowCounts(shop.id, tables)).toEqual(before);
      expect(await shopExists(shop.id)).toBe(true);
      expect((await userRows(shop.userId)).user).toBe(1);
      expect(await purgeAudit(shop.id)).toEqual([]);
    },
  );

  it('BIL-013: purge_shop di un id che non è un negozio rifiuta con P0002, con un messaggio senza valori e senza righe di registro', async () => {
    const missing = randomUUID();
    const failure = await failureOf(() => purgeAsWorker(missing));
    expect(failure?.code).toBe('P0002');
    expectNoValue(failure, missing);
    expect(await purgeAudit(missing)).toEqual([]);
  });

  it('BIL-013: purge_shop cancella un negozio is_test in prova con purge_requested_at: nessuna riga del negozio, il suo titolare senza altre membership cancellato, riga di piattaforma con isTest true', async () => {
    const shop = await newFixtureShop('el-test-purge');
    await setShopState(shop.id, { status: 'trial', isTest: true, purgeRequested: true });
    const tables = await shopTables();

    await purgeAsWorker(shop.id);

    expect(await shopExists(shop.id)).toBe(false);
    expect(await rowCounts(shop.id, tables)).toEqual(zeroCounts(tables));
    expect((await userRows(shop.userId)).user).toBe(0);
    expect(await purgeAudit(shop.id)).toEqual([purgedRow(true, 1)]);
  });

  it('BIL-013: purge_shop conta la conservazione come intervallo da closed_at (decisione 3): un negozio closed da 30 giorni e 3 ore è cancellato', async () => {
    const shop = await newFixtureShop('el-closed-30-piu-3h');
    await setShopState(shop.id, { status: 'closed', closedHoursAgo: 30 * 24 + 3 });
    const tables = await shopTables();

    await purgeAsWorker(shop.id);

    expect(await shopExists(shop.id)).toBe(false);
    expect(await rowCounts(shop.id, tables)).toEqual(zeroCounts(tables));
    expect((await userRows(shop.userId)).user).toBe(0);
    expect(await purgeAudit(shop.id)).toEqual([purgedRow(false, 1, 1)]);
  });
});

describe('purge_shop e le tabelle di sola aggiunta, con tabelle sintetiche in transazioni annullate (R-DATI-9)', () => {
  it('R-DATI-9 BIL-013: su una tabella con shop_id e i trigger append_only_guard e append_only_guard_truncate, purge_shop cancella le righe del negozio (anche quelle che si rimandano nella stessa tabella) e non quelle di un altro negozio, riattiva append_only_guard e lascia attivo append_only_guard_truncate: DELETE e TRUNCATE restano rifiutati', async () => {
    await rolledBack(owner(), async (client) => {
      const shopId = await syntheticShop(client);
      const otherShopId = randomUUID();
      await client.query(
        `CREATE TABLE public.bil_t09_sola_aggiunta (
           shop_id uuid NOT NULL,
           id int NOT NULL,
           ref_id int,
           PRIMARY KEY (shop_id, id),
           FOREIGN KEY (shop_id, ref_id) REFERENCES public.bil_t09_sola_aggiunta (shop_id, id)
         )`,
      );
      await client.query(
        `CREATE FUNCTION public.bil_t09_rifiuta() RETURNS trigger LANGUAGE plpgsql AS
           $$ BEGIN RAISE EXCEPTION 'bil_t09: tabella di sola aggiunta'; END $$`,
      );
      await client.query(
        `CREATE TRIGGER append_only_guard BEFORE UPDATE OR DELETE ON public.bil_t09_sola_aggiunta
           FOR EACH ROW EXECUTE FUNCTION public.bil_t09_rifiuta()`,
      );
      await client.query(
        `CREATE TRIGGER append_only_guard_truncate BEFORE TRUNCATE ON public.bil_t09_sola_aggiunta
           FOR EACH STATEMENT EXECUTE FUNCTION public.bil_t09_rifiuta()`,
      );
      // La riga 2 è lo storno della riga 1 (R-DATI-9): la rimanda con la chiave esterna composta.
      await client.query(
        `INSERT INTO public.bil_t09_sola_aggiunta (shop_id, id, ref_id)
         VALUES ($1::uuid, 1, NULL), ($1::uuid, 2, 1), ($2::uuid, 1, NULL)`,
        [shopId, otherShopId],
      );

      // Il trigger funziona: un DELETE diretto è rifiutato anche per il proprietario.
      const direct = await failureInSavepoint(client, 'DELETE FROM public.bil_t09_sola_aggiunta WHERE shop_id = $1', [
        shopId,
      ]);
      expect(direct).toMatchObject({ code: 'P0001', message: expect.stringContaining('sola aggiunta') });

      // Il proprietario della funzione la può eseguire: è la stessa transazione, che si annulla.
      await client.query('SELECT public.purge_shop($1::uuid)', [shopId]);

      expect(await rowCounts(shopId, ['bil_t09_sola_aggiunta'], client)).toEqual({ bil_t09_sola_aggiunta: 0 });
      expect(await rowCounts(otherShopId, ['bil_t09_sola_aggiunta'], client)).toEqual({ bil_t09_sola_aggiunta: 1 });
      expect(await shopExists(shopId, client)).toBe(false);
      expect(await triggerStates(client, 'bil_t09_sola_aggiunta')).toEqual({
        append_only_guard: 'O',
        append_only_guard_truncate: 'O',
      });
      const deleteAfter = await failureInSavepoint(
        client,
        'DELETE FROM public.bil_t09_sola_aggiunta WHERE shop_id = $1',
        [otherShopId],
      );
      expect(deleteAfter).toMatchObject({ code: 'P0001', message: expect.stringContaining('sola aggiunta') });
      const truncate = await failureInSavepoint(client, 'TRUNCATE public.bil_t09_sola_aggiunta');
      expect(truncate).toMatchObject({ code: 'P0001', message: expect.stringContaining('sola aggiunta') });
    });
  });

  it('R-DATI-9 BIL-013: purge_shop riattiva ogni append_only_guard nel modo che aveva e non tocca quello già disattivato: dopo, ENABLE ALWAYS resta A (e rifiuta ancora il DELETE), ENABLE REPLICA resta R, quello disattivato resta D; le righe del negozio spariscono da tutte e tre le tabelle, quelle di un altro negozio restano', async () => {
    await rolledBack(owner(), async (client) => {
      const shopId = await syntheticShop(client);
      const otherShopId = randomUUID();
      await client.query(
        `CREATE FUNCTION public.bil_t09_rifiuta_modi() RETURNS trigger LANGUAGE plpgsql AS
           $$ BEGIN RAISE EXCEPTION 'bil_t09: tabella di sola aggiunta'; END $$`,
      );
      /** Tabella, istruzione che porta append_only_guard nel suo modo, tgenabled atteso prima e dopo purge_shop. */
      const tables = [
        { table: 'bil_t09_guardia_spenta', mode: 'DISABLE TRIGGER append_only_guard', state: 'D' },
        { table: 'bil_t09_guardia_sempre', mode: 'ENABLE ALWAYS TRIGGER append_only_guard', state: 'A' },
        { table: 'bil_t09_guardia_replica', mode: 'ENABLE REPLICA TRIGGER append_only_guard', state: 'R' },
      ] as const;
      for (const { table, mode } of tables) {
        await client.query(
          `CREATE TABLE public.${table} (shop_id uuid NOT NULL, id int NOT NULL, PRIMARY KEY (shop_id, id))`,
        );
        await client.query(
          `CREATE TRIGGER append_only_guard BEFORE UPDATE OR DELETE ON public.${table}
             FOR EACH ROW EXECUTE FUNCTION public.bil_t09_rifiuta_modi()`,
        );
        await client.query(
          `INSERT INTO public.${table} (shop_id, id) VALUES ($1::uuid, 1), ($1::uuid, 2), ($2::uuid, 1)`,
          [shopId, otherShopId],
        );
        await client.query(`ALTER TABLE public.${table} ${mode}`);
      }
      for (const { table, state } of tables) {
        expect(await triggerStates(client, table), `${table} prima di purge_shop`).toEqual({
          append_only_guard: state,
        });
      }
      // Il trigger ENABLE ALWAYS funziona: un DELETE diretto è rifiutato anche per il proprietario.
      const direct = await failureInSavepoint(client, 'DELETE FROM public.bil_t09_guardia_sempre WHERE shop_id = $1', [
        shopId,
      ]);
      expect(direct).toMatchObject({ code: 'P0001', message: expect.stringContaining('sola aggiunta') });

      // Il proprietario della funzione la può eseguire: è la stessa transazione, che si annulla.
      await client.query('SELECT public.purge_shop($1::uuid)', [shopId]);

      for (const { table, state } of tables) {
        expect(await triggerStates(client, table), `${table} dopo purge_shop`).toEqual({ append_only_guard: state });
        expect(await rowCounts(shopId, [table], client)).toEqual({ [table]: 0 });
        expect(await rowCounts(otherShopId, [table], client)).toEqual({ [table]: 1 });
      }
      expect(await shopExists(shopId, client)).toBe(false);
      const deleteAfter = await failureInSavepoint(
        client,
        'DELETE FROM public.bil_t09_guardia_sempre WHERE shop_id = $1',
        [otherShopId],
      );
      expect(deleteAfter).toMatchObject({ code: 'P0001', message: expect.stringContaining('sola aggiunta') });
    });
  });

  it('BIL-013 R-DATI-9: purge_shop cancella le righe delle tabelle figlie prima di quelle delle madri (chiavi esterne fra tabelle con shop_id), con un ordine diverso da quello dei nomi e della creazione', async () => {
    await rolledBack(owner(), async (client) => {
      const shopId = await syntheticShop(client);
      const otherShopId = randomUUID();
      // Create nell'ordine a, b, c; poi a rimanda b e c rimanda a: l'unico ordine possibile è c, a, b.
      const names = ['bil_t09_ordine_a', 'bil_t09_ordine_b', 'bil_t09_ordine_c'];
      for (const name of names) {
        await client.query(
          `CREATE TABLE public.${name} (shop_id uuid NOT NULL, id int NOT NULL, ref_id int, PRIMARY KEY (shop_id, id))`,
        );
      }
      await client.query(
        'ALTER TABLE public.bil_t09_ordine_a ADD FOREIGN KEY (shop_id, ref_id) REFERENCES public.bil_t09_ordine_b (shop_id, id)',
      );
      await client.query(
        'ALTER TABLE public.bil_t09_ordine_c ADD FOREIGN KEY (shop_id, ref_id) REFERENCES public.bil_t09_ordine_a (shop_id, id)',
      );
      for (const id of [shopId, otherShopId]) {
        await client.query('INSERT INTO public.bil_t09_ordine_b (shop_id, id) VALUES ($1::uuid, 1)', [id]);
        await client.query('INSERT INTO public.bil_t09_ordine_a (shop_id, id, ref_id) VALUES ($1::uuid, 1, 1)', [id]);
        await client.query('INSERT INTO public.bil_t09_ordine_c (shop_id, id, ref_id) VALUES ($1::uuid, 1, 1)', [id]);
      }

      await client.query('SELECT public.purge_shop($1::uuid)', [shopId]);

      expect(await rowCounts(shopId, names, client)).toEqual(zeroCounts(names));
      expect(await rowCounts(otherShopId, names, client)).toEqual(Object.fromEntries(names.map((name) => [name, 1])));
      expect(await shopExists(shopId, client)).toBe(false);
    });
  });

  it('R-DATI-9 BIL-013: con due tabelle con shop_id che si rimandano a vicenda (un ciclo fra tabelle diverse) purge_shop rifiuta con 55000 e un messaggio che parla di ciclo, senza valori', async () => {
    await rolledBack(owner(), async (client) => {
      const shopId = await syntheticShop(client);
      for (const name of ['bil_t09_ciclo_a', 'bil_t09_ciclo_b']) {
        await client.query(
          `CREATE TABLE public.${name} (shop_id uuid NOT NULL, id int NOT NULL, ref_id int, PRIMARY KEY (shop_id, id))`,
        );
      }
      await client.query(
        'ALTER TABLE public.bil_t09_ciclo_a ADD FOREIGN KEY (shop_id, ref_id) REFERENCES public.bil_t09_ciclo_b (shop_id, id)',
      );
      await client.query(
        'ALTER TABLE public.bil_t09_ciclo_b ADD FOREIGN KEY (shop_id, ref_id) REFERENCES public.bil_t09_ciclo_a (shop_id, id)',
      );

      const failure = await failureInSavepoint(client, 'SELECT public.purge_shop($1::uuid)', [shopId]);
      expect(failure?.code).toBe('55000');
      expect(failure?.message).toContain('ciclo');
      expectNoValue(failure, shopId);
      expect(await shopExists(shopId, client)).toBe(true);
    });
  });

  it('BIL-013 R-DATI-9: purge_shop cancella le righe delle tabelle con shop_id mentre la riga di shops c’è ancora, e la riga di shops solo dopo: un trigger che a ogni DELETE cerca la riga del negozio la trova sempre (02, riga di purge_shop: le svuota, «poi cancella la riga»; con una chiave ON DELETE CASCADE verso shops, una cascata partita prima troverebbe append_only_guard ancora attivo)', async () => {
    await rolledBack(owner(), async (client) => {
      const shopId = await syntheticShop(client);
      const missingShopId = randomUUID();
      // Senza chiavi esterne verso shops, come le altre tabelle sintetiche: è il trigger a guardare la riga di shops
      // del negozio della riga che si cancella, e a rifiutare il DELETE se non c'è più.
      await client.query(
        'CREATE TABLE public.bil_t09_prima_di_shops (shop_id uuid NOT NULL, id int NOT NULL, PRIMARY KEY (shop_id, id))',
      );
      await client.query(
        `CREATE FUNCTION public.bil_t09_shops_presente() RETURNS trigger LANGUAGE plpgsql AS
           $$ BEGIN
                IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = OLD.shop_id) THEN
                  RAISE EXCEPTION 'bil_t09: riga di shops già cancellata';
                END IF;
                RETURN OLD;
              END $$`,
      );
      await client.query(
        `CREATE TRIGGER bil_t09_shops_presente BEFORE DELETE ON public.bil_t09_prima_di_shops
           FOR EACH ROW EXECUTE FUNCTION public.bil_t09_shops_presente()`,
      );
      await client.query(
        'INSERT INTO public.bil_t09_prima_di_shops (shop_id, id) VALUES ($1::uuid, 1), ($1::uuid, 2), ($2::uuid, 1)',
        [shopId, missingShopId],
      );

      // Il trigger funziona: la riga di un negozio che non esiste non si cancella.
      const direct = await failureInSavepoint(client, 'DELETE FROM public.bil_t09_prima_di_shops WHERE shop_id = $1', [
        missingShopId,
      ]);
      expect(direct).toMatchObject({ code: 'P0001', message: expect.stringContaining('già cancellata') });

      // Il proprietario della funzione la può eseguire: è la stessa transazione, che si annulla. Se cancellasse la riga
      // di shops prima di svuotare le tabelle con shop_id, il trigger la farebbe fallire con P0001.
      await client.query('SELECT public.purge_shop($1::uuid)', [shopId]);

      expect(await rowCounts(shopId, ['bil_t09_prima_di_shops'], client)).toEqual({ bil_t09_prima_di_shops: 0 });
      expect(await rowCounts(missingShopId, ['bil_t09_prima_di_shops'], client)).toEqual({ bil_t09_prima_di_shops: 1 });
      expect(await shopExists(shopId, client)).toBe(false);
      // purge_shop tocca solo i trigger che si chiamano append_only_guard.
      expect(await triggerStates(client, 'bil_t09_prima_di_shops')).toEqual({ bil_t09_shops_presente: 'O' });
    });
  });
});

// BIL-T11 (05 BIL-013 e §Tabelle, issued_invoices_archive; 00 R-DATI-9; 02, riga di purge_shop; riga del compito
// BIL-T11: «ripetizione del test di cancellazione di BIL-T09 con la tabella sdi_invoices esistente»). purge_shop, come
// primo passo, copia nell'archivio le righe di sdi_invoices del negozio arrivate allo SDI (sent, accepted, rejected),
// solo per un negozio non is_test, con source_shop_id e ragione sociale, P.IVA e codice fiscale del momento della
// cancellazione; poi cancella le righe con append_only_guard disattivato solo nella sua transazione, e lo riattiva.
// Le righe dell'archivio non si cancellano più (R-DATI-9): la prova che conferma ne lascia tre a ogni esecuzione.
describe('purge_shop e l’archivio delle fatture emesse (BIL-013, R-DATI-9, BIL-016)', () => {
  /** Un negozio closed da 40 giorni con righe di sdi_invoices in tutti gli stati e i dati fiscali dati. */
  async function shopWithInvoices(state: ShopState): Promise<{ shop: TestShop; rows: Record<string, SdiRow> }> {
    const shop = await newShop({ status: 'trial' });
    const tag = randomBytes(4).toString('hex');
    const make = (name: string, input: Partial<Parameters<typeof insertSdiInvoice>[1]>) =>
      insertSdiInvoice(owner(), { shopId: shop.id, stripeInvoiceId: `in_bilt11_${tag}_${name}`, ...input });
    const issuedAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const rows: Record<string, SdiRow> = {
      queued: await make('queued', {}),
      sent: await make('sent', {
        status: 'sent',
        providerId: `fake-${tag}-1`,
        issuedAt,
        bolloCents: 200,
        amountCents: 8000,
      }),
      accepted: await make('accepted', { status: 'accepted', providerId: `fake-${tag}-2`, issuedAt }),
      rejected: await make('rejected', {
        status: 'rejected',
        providerId: `fake-${tag}-3`,
        issuedAt,
        error: 'rejected',
      }),
      error: await make('error', { status: 'error', error: 'http_503' }),
      creditNote: await make('accepted', {
        kind: 'credit_note',
        refundId: `re_bilt11_${tag}`,
        status: 'accepted',
        providerId: `fake-${tag}-4`,
        issuedAt,
        amountCents: 3000,
      }),
    };
    await setShopState(shop.id, state);
    return { shop, rows };
  }

  it('BIL-013 BIL-016 R-DATI-9: dopo purge_shop di un negozio non is_test le righe sent, accepted e rejected (fatture e note di credito) sono nell’archivio con gli stessi dati, source_shop_id e i dati fiscali del momento; queued ed error no; sdi_invoices non ha più righe del negozio, append_only_guard è di nuovo attivo e shop_purged ha archivedInvoices 4', async () => {
    const { shop, rows } = await shopWithInvoices({ status: 'closed', closedDaysAgo: 40 });
    await setFiscalData(owner(), shop.id, {
      legal_name: 'Ragione sociale di prima',
      vat_number: '11111111111',
      tax_code: null,
      sdi_code: 'ABC1234',
      pec: null,
      address: { street: 'Via Roma 1', city: 'Torino', zip: '10121', province: 'TO', country: 'IT' },
    });
    // I dati del momento della cancellazione: quelli scritti per ultimi.
    await setFiscalData(owner(), shop.id, {
      legal_name: 'Ragione sociale al momento',
      vat_number: '22222222222',
      tax_code: 'RSSMRA80A01L219X',
      sdi_code: null,
      pec: 'negozio@pec.it',
      address: { street: 'Via Roma 2', city: 'Torino', zip: '10121', province: 'TO', country: 'IT' },
    });

    await purgeAsWorker(shop.id);

    expect(await sdiInvoicesOf(owner(), shop.id)).toEqual([]);
    const archived = await archivedInvoicesOf(owner(), shop.id);
    const expected = [rows.sent!, rows.accepted!, rows.rejected!, rows.creditNote!].map((row) => ({
      id: row.id,
      sourceShopId: shop.id,
      shopLegalName: 'Ragione sociale al momento',
      shopVatNumber: '22222222222',
      shopTaxCode: 'RSSMRA80A01L219X',
      stripeInvoiceId: row.stripeInvoiceId,
      kind: row.kind,
      refundId: row.refundId,
      providerId: row.providerId,
      status: row.status,
      amountCents: row.amountCents,
      bolloCents: row.bolloCents,
      documentNumber: row.documentNumber,
      documentDate: row.documentDate,
      issuedAt: row.issuedAt,
      archivedAt: expect.any(Date),
    }));
    expect(archived).toEqual(expect.arrayContaining(expected));
    expect(archived).toHaveLength(4);
    expect(archived.map((row) => row.id)).not.toContain(rows.queued!.id);
    expect(archived.map((row) => row.id)).not.toContain(rows.error!.id);
    const states = await rolledBack(owner(), (client) => triggerStates(client, 'sdi_invoices'));
    expect(states).toMatchObject({ append_only_guard: 'O', append_only_guard_truncate: 'O' });
    expect(await purgeAudit(shop.id)).toEqual([purgedRow(false, 0, 4)]);
  });

  it('BIL-013 BIL-016 R-DATI-9: con un errore forzato dopo la copia (un trigger sull’archivio, in una transazione annullata) purge_shop fallisce, l’archivio non ha righe del negozio e le righe di sdi_invoices restano', async () => {
    const { shop, rows } = await shopWithInvoices({ status: 'closed', closedDaysAgo: 40 });
    await rolledBack(owner(), async (client) => {
      await client.query(
        `CREATE FUNCTION pg_temp.bil_t11_errore_dopo_la_copia() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN
             IF NEW.source_shop_id = '${shop.id}'::uuid THEN
               RAISE EXCEPTION 'errore forzato dopo la copia' USING ERRCODE = 'P0001';
             END IF;
             RETURN NEW;
           END $$`,
      );
      await client.query(
        `CREATE TRIGGER bil_t11_errore AFTER INSERT ON public.issued_invoices_archive
           FOR EACH ROW EXECUTE FUNCTION pg_temp.bil_t11_errore_dopo_la_copia()`,
      );
      const failure = await failureInSavepoint(client, 'SELECT public.purge_shop($1::uuid)', [shop.id]);
      expect(failure?.code).toBe('P0001');
      const archived = await client.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM public.issued_invoices_archive WHERE source_shop_id = $1::uuid',
        [shop.id],
      );
      expect(archived.rows[0]?.n).toBe(0);
      const remaining = await client.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM public.sdi_invoices WHERE shop_id = $1::uuid',
        [shop.id],
      );
      expect(remaining.rows[0]?.n).toBe(Object.keys(rows).length);
    });
    expect(await shopExists(shop.id)).toBe(true);
  });

  it('BIL-013 BIL-016: la cancellazione di un negozio is_test con purge_requested_at non scrive nell’archivio: le sue righe spariscono e shop_purged ha archivedInvoices 0', async () => {
    const { shop } = await shopWithInvoices({ status: 'trial', isTest: true, purgeRequested: true });
    await purgeAsWorker(shop.id);
    expect(await sdiInvoicesOf(owner(), shop.id)).toEqual([]);
    expect(await archivedInvoicesOf(owner(), shop.id)).toEqual([]);
    expect(await purgeAudit(shop.id)).toEqual([purgedRow(true, 0, 0)]);
  });
});

describe('shops_to_purge (BIL-013; decisioni 1 e 3)', () => {
  it('BIL-013: un negozio chiuso il giorno G = oggi − 28 (G + 31 = oggi + 3) è prenotato per l’avviso: notify true, purge_on oggi + 3, closed_at del negozio, purge_notice_sent_at = now(); una seconda chiamata nella stessa transazione non lo restituisce, e il negozio chiuso il giorno dopo (oggi − 27) non è ancora prenotato', async () => {
    const reserved = await newShop({ status: 'closed', closedDaysAgo: 28 });
    const early = await newShop({ status: 'closed', closedDaysAgo: 27 });
    const { closedAt } = await shopDates(reserved.id);

    await rolledBack(worker(), async (client) => {
      await expectSetupDay(client, [reserved, early]);
      const first = await shopsToPurge(client, 3);
      const inThreeDays = await romeDay(client, 3);
      expect(rowsOf(first, reserved)).toEqual([
        { shop_id: reserved.id, closed_at: closedAt, purge_on: inThreeDays, notify: true, has_active_export: false },
      ]);
      expect(rowsOf(first, early)).toEqual([]);
      expect(await noticeInTransaction(client, reserved.id)).toEqual({ notice: expect.any(Date), isNow: true });
      expect(await noticeInTransaction(client, early.id)).toEqual({ notice: null, isNow: false });

      expect(rowsOf(await shopsToPurge(client, 3), reserved)).toEqual([]);
    });
    // La transazione annullata non lascia la prenotazione.
    expect((await shopDates(reserved.id)).notice).toBeNull();
  });

  it('BIL-013: un negozio chiuso da 40 giorni senza avviso riceve prima l’avviso (notify true, purge_on oggi + 3), mai la cancellazione nella stessa notte', async () => {
    const late = await newShop({ status: 'closed', closedDaysAgo: 40 });
    const { closedAt } = await shopDates(late.id);

    await rolledBack(worker(), async (client) => {
      await expectSetupDay(client, [late]);
      const rows = await shopsToPurge(client, 3);
      expect(rowsOf(rows, late)).toEqual([
        {
          shop_id: late.id,
          closed_at: closedAt,
          purge_on: await romeDay(client, 3),
          notify: true,
          has_active_export: false,
        },
      ]);
      expect((await noticeInTransaction(client, late.id)).isNow).toBe(true);
    });
  });

  it('BIL-013: un negozio chiuso da 40 giorni con l’avviso prenotato da 3 giorni di calendario è da cancellare (notify false, purge_on = giorno dell’avviso + 3 = oggi) e l’avviso non cambia; con l’avviso di 10 giorni fa purge_on è il giorno dell’avviso + 3; con l’avviso di 2 giorni fa non è ancora restituito', async () => {
    const due = await newShop({ status: 'closed', closedDaysAgo: 40, noticeDaysAgo: 3 });
    const overdue = await newShop({ status: 'closed', closedDaysAgo: 40, noticeDaysAgo: 10 });
    const waiting = await newShop({ status: 'closed', closedDaysAgo: 40, noticeDaysAgo: 2 });
    const before = new Map<string, Date | null>();
    for (const shop of [due, overdue, waiting]) before.set(shop.id, (await shopDates(shop.id)).notice);
    const { closedAt } = await shopDates(due.id);

    await rolledBack(worker(), async (client) => {
      await expectSetupDay(client, [due, overdue, waiting]);
      const rows = await shopsToPurge(client, 3);
      expect(rowsOf(rows, due)).toEqual([
        {
          shop_id: due.id,
          closed_at: closedAt,
          purge_on: await romeDay(client, 0),
          notify: false,
          has_active_export: false,
        },
      ]);
      expect(rowsOf(rows, overdue)).toEqual([
        expect.objectContaining({ notify: false, purge_on: await romeDay(client, -7) }),
      ]);
      expect(rowsOf(rows, waiting)).toEqual([]);
      for (const shop of [due, overdue, waiting]) {
        const { notice } = await noticeInTransaction(client, shop.id);
        expect(notice, shop.subdomain).toBeInstanceOf(Date);
        expect(notice, shop.subdomain).toEqual(before.get(shop.id));
      }
    });
  });

  it('BIL-013: un negozio chiuso 29 giorni fa con l’avviso di 5 giorni fa non è restituito: G + 31 (oggi + 2) non è ancora arrivato', async () => {
    const shop = await newShop({ status: 'closed', closedDaysAgo: 29, noticeDaysAgo: 5 });
    const { notice } = await shopDates(shop.id);

    await rolledBack(worker(), async (client) => {
      await expectSetupDay(client, [shop]);
      expect(rowsOf(await shopsToPurge(client, 3), shop)).toEqual([]);
      expect((await noticeInTransaction(client, shop.id)).notice).toEqual(notice);
    });
  });

  it('BIL-013: con p_notice_days 5 un negozio chiuso il giorno G = oggi − 27, senza avviso, è prenotato (da G + 31 − 5 = oggi − 1): una riga con notify true, purge_on oggi + 5 (più tardo di G + 31 = oggi + 4) e has_active_export false', async () => {
    const shop = await newShop({ status: 'closed', closedDaysAgo: 27 });
    const { closedAt } = await shopDates(shop.id);

    await rolledBack(worker(), async (client) => {
      await expectSetupDay(client, [shop]);
      const rows = await shopsToPurge(client, 5);
      const inFiveDays = await romeDay(client, 5);
      expect(rowsOf(rows, shop)).toEqual([
        { shop_id: shop.id, closed_at: closedAt, purge_on: inFiveDays, notify: true, has_active_export: false },
      ]);
      expect(await noticeInTransaction(client, shop.id)).toEqual({ notice: expect.any(Date), isNow: true });
    });
  });

  it('BIL-013: con p_notice_days 1 un negozio chiuso il giorno G = oggi − 28 non è restituito né prenotato (l’avviso parte da G + 31 − 1 = oggi + 2): purge_notice_sent_at resta nullo', async () => {
    const shop = await newShop({ status: 'closed', closedDaysAgo: 28 });

    await rolledBack(worker(), async (client) => {
      await expectSetupDay(client, [shop]);
      expect(rowsOf(await shopsToPurge(client, 1), shop)).toEqual([]);
      expect(await noticeInTransaction(client, shop.id)).toEqual({ notice: null, isNow: false });
    });
  });

  it('BIL-013: un negozio chiuso da 40 giorni con l’avviso prenotato 4 giorni fa (giorno N) non è restituito con p_notice_days 5 (N + 5 = oggi + 1) ed è da cancellare con p_notice_days 3 (notify false, purge_on N + 3 = oggi − 1); l’avviso non cambia', async () => {
    const shop = await newShop({ status: 'closed', closedDaysAgo: 40, noticeDaysAgo: 4 });
    const { closedAt, notice } = await shopDates(shop.id);
    expect(notice).toBeInstanceOf(Date);

    await rolledBack(worker(), async (client) => {
      await expectSetupDay(client, [shop]);
      expect(rowsOf(await shopsToPurge(client, 5), shop)).toEqual([]);
      expect((await noticeInTransaction(client, shop.id)).notice).toEqual(notice);
    });
    await rolledBack(worker(), async (client) => {
      await expectSetupDay(client, [shop]);
      const rows = await shopsToPurge(client, 3);
      const yesterday = await romeDay(client, -1);
      expect(rowsOf(rows, shop)).toEqual([
        { shop_id: shop.id, closed_at: closedAt, purge_on: yesterday, notify: false, has_active_export: false },
      ]);
      expect((await noticeInTransaction(client, shop.id)).notice).toEqual(notice);
    });
  });

  it('BIL-013: un negozio chiuso il giorno G = oggi − 31 con l’avviso prenotato 10 giorni fa (giorno N) è da cancellare con p_notice_days 3: notify false e purge_on oggi, cioè G + 31, il più tardo dei due termini (N + 3 = oggi − 7)', async () => {
    const shop = await newShop({ status: 'closed', closedDaysAgo: 31, noticeDaysAgo: 10 });
    const { closedAt } = await shopDates(shop.id);

    await rolledBack(worker(), async (client) => {
      await expectSetupDay(client, [shop]);
      const rows = await shopsToPurge(client, 3);
      const today = await romeDay(client, 0);
      expect(rowsOf(rows, shop)).toEqual([
        { shop_id: shop.id, closed_at: closedAt, purge_on: today, notify: false, has_active_export: false },
      ]);
    });
  });

  it('BIL-013: shops_to_purge non restituisce né prenota i negozi is_test chiusi (con o senza avviso, con o senza purge_requested_at) né i negozi non closed, anche con un closed_at di 40 giorni fa', async () => {
    const excluded = [
      await newShop({ status: 'closed', closedDaysAgo: 40, isTest: true }),
      await newShop({ status: 'closed', closedDaysAgo: 40, noticeDaysAgo: 3, isTest: true }),
      await newShop({ status: 'closed', closedDaysAgo: 40, isTest: true, purgeRequested: true }),
      await newShop({ status: 'suspended', closedDaysAgo: 40, noticeDaysAgo: 3 }),
    ];
    for (const status of ['trial', 'active', 'payment_processing', 'payment_failed', 'suspended'] as const) {
      excluded.push(await newShop({ status, closedDaysAgo: 40 }));
    }
    const before = new Map<string, Date | null>();
    for (const shop of excluded) before.set(shop.id, (await shopDates(shop.id)).notice);

    await rolledBack(worker(), async (client) => {
      await expectSetupDay(client, excluded);
      const rows = await shopsToPurge(client, 3);
      expect(excluded.flatMap((shop) => rowsOf(rows, shop))).toEqual([]);
      for (const shop of excluded) {
        expect((await noticeInTransaction(client, shop.id)).notice, shop.subdomain).toEqual(before.get(shop.id));
      }
    });
  });

  it('BIL-013: shops_to_purge restituisce prima le righe prenotate dalla chiamata (notify true) e poi quelle da cancellare (notify false), ciascun gruppo in ordine di id (nota della fase codice in 02, riga di purge_shop, e in 05)', async () => {
    /** Due id casuali in ordine: il testo minuscolo degli uuid si ordina come gli uuid in PostgreSQL, byte per byte. */
    const sortedIds = (): [string, string] => {
      const first = randomUUID();
      const second = randomUUID();
      return first < second ? [first, second] : [second, first];
    };

    await rolledBack(owner(), async (client) => {
      const [n1, n2] = sortedIds();
      const [d1, d2] = sortedIds();
      /** Un negozio closed da 40 giorni con l'id dato, nella transazione: senza avviso, o avvisato tanti giorni fa. */
      const insert = async (id: string, noticeDays: number | null) => {
        await client.query(
          `INSERT INTO public.shops (id, name, subdomain, status, status_changed_at, closed_at, purge_notice_sent_at)
           VALUES ($1::uuid, 'Negozio ordine BIL-T09', $2, 'closed', now(), ${romeNoon('40')},
                   CASE WHEN $3::int IS NOT NULL THEN ${romeNoon('$3')} END)`,
          [id, `bil-t09-ord-${randomBytes(4).toString('hex')}`, noticeDays],
        );
      };
      // Inseriti nell'ordine inverso di quello atteso: una scansione senza ORDER BY, che segue l'ordine d'inserimento
      // (shops non ha indici oltre alla chiave e al sottodominio), li restituirebbe al contrario. I due avvisati 3
      // giorni fa sono da cancellare (purge_on oggi), gli altri due da avvisare (purge_on oggi + 3).
      for (const id of [d2, d1]) await insert(id, 3);
      for (const id of [n2, n1]) await insert(id, null);

      const rows = await shopsToPurge(client, 3);
      const ids = [n1, n2, d1, d2];
      expect(rows.filter((row) => ids.includes(row.shop_id)).map((row) => [row.shop_id, row.notify])).toEqual([
        [n1, true],
        [n2, true],
        [d1, false],
        [d2, false],
      ]);
    });
  });

  it.each(['Pacific/Kiritimati', 'Etc/GMT+12'])(
    'BIL-013: con il fuso della sessione %s i giorni di shops_to_purge restano quelli di Roma (decisione 3): il negozio chiuso il giorno oggi − 28 è prenotato con purge_on oggi + 3, quello chiuso il giorno oggi − 27 non ancora, quello chiuso da 40 giorni con l’avviso di 3 giorni fa è da cancellare con purge_on oggi',
    async (zone) => {
      // Insieme, i due fusi spostano di un giorno rispetto a Roma il giorno corrente, a qualunque ora: Kiritimati
      // (UTC+14) è avanti di un giorno dalle 11 (12 con l'ora legale) di Roma a mezzanotte, Etc/GMT+12 (UTC−12) è
      // indietro di un giorno da mezzanotte alle 13 (14) di Roma. Ciascuno sposta sempre di un giorno anche le 12:00
      // di Roma di closed_at e dell'avviso: current_date o closed_at::date al posto dei giorni di Roma cambierebbero
      // le righe.
      const reserved = await newShop({ status: 'closed', closedDaysAgo: 28 });
      const early = await newShop({ status: 'closed', closedDaysAgo: 27 });
      const due = await newShop({ status: 'closed', closedDaysAgo: 40, noticeDaysAgo: 3 });
      const reservedClosedAt = (await shopDates(reserved.id)).closedAt;
      const dueClosedAt = (await shopDates(due.id)).closedAt;

      await rolledBack(worker(), async (client) => {
        await expectSetupDay(client, [reserved, early, due]);
        // Solo per questa transazione, che si annulla: la connessione torna al pool con il suo fuso.
        await client.query("SELECT set_config('TimeZone', $1, true)", [zone]);
        const setting = await client.query<{ zone: string }>("SELECT current_setting('TimeZone') AS zone");
        expect(setting.rows[0]?.zone, 'il fuso della sessione').toBe(zone);

        const rows = await shopsToPurge(client, 3);
        expect(rowsOf(rows, reserved)).toEqual([
          {
            shop_id: reserved.id,
            closed_at: reservedClosedAt,
            purge_on: await romeDay(client, 3),
            notify: true,
            has_active_export: false,
          },
        ]);
        expect(rowsOf(rows, early)).toEqual([]);
        expect(rowsOf(rows, due)).toEqual([
          {
            shop_id: due.id,
            closed_at: dueClosedAt,
            purge_on: await romeDay(client, 0),
            notify: false,
            has_active_export: false,
          },
        ]);
      });
    },
  );

  it('BIL-013: il giorno di chiusura è quello di Roma, non quello UTC (decisione 3): con p_notice_days 3 il negozio chiuso alle 23:30 di Roma del giorno oggi − 28 è prenotato, quello chiuso un’ora dopo, alle 00:30 di Roma del giorno oggi − 27, che in UTC è ancora il giorno oggi − 28, non lo è', async () => {
    await rolledBack(owner(), async (client) => {
      /** Un negozio closed all'ora di Roma data del giorno di Roma di tanti giorni fa, creato nella transazione. */
      const insert = async (daysAgo: number, romeTime: string) => {
        const result = await client.query<{ id: string; closed_at: Date; utc_days: number }>(
          `INSERT INTO public.shops (name, subdomain, status, status_changed_at, closed_at)
           VALUES ('Negozio mezzanotte BIL-T09', $1, 'closed', now(),
                   (((now() AT TIME ZONE 'Europe/Rome')::date - $2::int) + $3::time) AT TIME ZONE 'Europe/Rome')
           RETURNING id::text AS id, closed_at,
                     (now() AT TIME ZONE 'Europe/Rome')::date - (closed_at AT TIME ZONE 'UTC')::date AS utc_days`,
          [`bil-t09-utc-${randomBytes(4).toString('hex')}`, daysAgo, romeTime],
        );
        return result.rows[0]!;
      };
      const evening = await insert(28, '23:30');
      const night = await insert(27, '00:30');
      // In UTC, una o due ore indietro rispetto a Roma, tutti e due sono chiusi il giorno oggi − 28.
      expect([evening.utc_days, night.utc_days], 'i giorni UTC di chiusura, contati da oggi a Roma').toEqual([28, 28]);

      const rows = await shopsToPurge(client, 3);
      expect(rowsOf(rows, evening)).toEqual([
        {
          shop_id: evening.id,
          closed_at: evening.closed_at,
          purge_on: await romeDay(client, 3),
          notify: true,
          has_active_export: false,
        },
      ]);
      expect(rowsOf(rows, night)).toEqual([]);
      expect(await noticeInTransaction(client, night.id)).toEqual({ notice: null, isNow: false });
    });
  });

  it('BIL-013: il giorno dell’avviso è quello di Roma, non quello UTC (decisione 3): con p_notice_days 3 il negozio chiuso da 40 giorni con l’avviso delle 00:30 di Roma del giorno oggi − 3, che in UTC è ancora il giorno oggi − 4, è da cancellare con purge_on oggi, non oggi − 1; quello con l’avviso delle 00:30 di Roma del giorno oggi − 2, in UTC ancora oggi − 3, non lo è ancora, e il suo avviso resta', async () => {
    // Le prove qui sopra mettono l'avviso alle 12:00 di Roma, che in UTC è lo stesso giorno: qui il giorno UTC
    // dell'avviso è quello prima, così (purge_notice_sent_at AT TIME ZONE 'UTC')::date, o ::date nella sessione in UTC,
    // al posto del giorno di Roma cambierebbe le righe: il primo negozio tornerebbe con purge_on oggi − 1 (il giorno
    // dell'avviso nel purge_on), il secondo tornerebbe da cancellare (nella condizione).
    await rolledBack(owner(), async (client) => {
      /**
       * Un negozio closed alle 12:00 di Roma di 40 giorni fa, creato nella transazione, con l'avviso alle 00:30 di Roma
       * del giorno di Roma di tanti giorni fa.
       */
      const insert = async (noticeDaysAgo: number) => {
        const result = await client.query<{ id: string; closed_at: Date; notice: Date; utc_days: number }>(
          `INSERT INTO public.shops (name, subdomain, status, status_changed_at, closed_at, purge_notice_sent_at)
           VALUES ('Negozio avviso BIL-T09', $1, 'closed', now(), ${romeNoon('40')},
                   (((now() AT TIME ZONE 'Europe/Rome')::date - $2::int) + time '00:30') AT TIME ZONE 'Europe/Rome')
           RETURNING id::text AS id, closed_at, purge_notice_sent_at AS notice,
                     (now() AT TIME ZONE 'Europe/Rome')::date - (purge_notice_sent_at AT TIME ZONE 'UTC')::date
                       AS utc_days`,
          [`bil-t09-avv-${randomBytes(4).toString('hex')}`, noticeDaysAgo],
        );
        return result.rows[0]!;
      };
      const due = await insert(3);
      const early = await insert(2);
      // In UTC, una o due ore indietro rispetto a Roma, le 00:30 di Roma sono ancora il giorno prima.
      expect([due.utc_days, early.utc_days], 'i giorni UTC degli avvisi, contati da oggi a Roma').toEqual([4, 3]);

      const rows = await shopsToPurge(client, 3);
      expect(rowsOf(rows, due)).toEqual([
        {
          shop_id: due.id,
          closed_at: due.closed_at,
          purge_on: await romeDay(client, 0),
          notify: false,
          has_active_export: false,
        },
      ]);
      expect(rowsOf(rows, early)).toEqual([]);
      expect((await noticeInTransaction(client, early.id)).notice).toEqual(early.notice);
    });
  });

  it.each([0, -1, null])('BIL-013: shops_to_purge(%s) è rifiutata con 22023', async (days) => {
    const failure = await rolledBack(worker(), (client) =>
      failureOf(() => client.query('SELECT * FROM public.shops_to_purge($1::int)', [days])),
    );
    expect(failure?.code).toBe('22023');
  });

  it('BIL-013 00§4.2: il rifiuto 22023 di shops_to_purge nomina p_notice_days senza riportarne il valore (02, regole comuni delle funzioni di piattaforma: nel messaggio solo nomi)', async () => {
    const failure = await rolledBack(worker(), (client) =>
      failureOf(() => client.query('SELECT * FROM public.shops_to_purge($1::int)', [-37])),
    );
    expect(failure?.code).toBe('22023');
    expect(failure?.message).toContain('p_notice_days');
    // Solo il messaggio: DETAIL e HINT possono contenere valori (02, regole comuni).
    expect(failure?.message).not.toContain('37');
  });
});

describe('closedRetentionDays di platform_config, in transazioni del proprietario annullate: valori non validi, valore letto e confine della conservazione (BIL-013; decisioni 3 e 14; nota della fase codice)', () => {
  const RETENTION = "WHERE key = 'closedRetentionDays'";
  const BAD_RETENTION = [
    { name: 'a 0', change: `UPDATE public.platform_config SET value = '0'::jsonb ${RETENTION}` },
    { name: 'negativa', change: `UPDATE public.platform_config SET value = '-1'::jsonb ${RETENTION}` },
    { name: 'nulla', change: `UPDATE public.platform_config SET value = 'null'::jsonb ${RETENTION}` },
    { name: 'mancante', change: `DELETE FROM public.platform_config ${RETENTION}` },
  ];

  /**
   * Un negozio closed da tanti giorni, creato nella transazione del client, che si annulla: closed_at è now() −
   * make_interval(days => days), lo stesso calcolo di purge_shop con il now() della stessa transazione.
   */
  async function closedShop(client: PoolClient, days: number): Promise<string> {
    const result = await client.query<{ id: string }>(
      `INSERT INTO public.shops (name, subdomain, status, status_changed_at, closed_at)
       VALUES ('Negozio chiuso BIL-T09', $1, 'closed', now() - make_interval(days => $2::int),
               now() - make_interval(days => $2::int))
       RETURNING id::text AS id`,
      [`bil-t09-chiuso-${randomBytes(4).toString('hex')}`, days],
    );
    return result.rows[0]!.id;
  }

  it.each(BAD_RETENTION)(
    'BIL-013: con closedRetentionDays $name, shops_to_purge(3) e purge_shop di un negozio closed da 40 giorni rifiutano con 22023, con un messaggio senza valori',
    async ({ change }) => {
      await rolledBack(owner(), async (client) => {
        const shopId = await closedShop(client, 40);
        const changed = await client.query(change);
        expect(changed.rowCount, 'la riga closedRetentionDays di platform_config').toBe(1);

        const listed = await failureInSavepoint(client, 'SELECT * FROM public.shops_to_purge(3)');
        expect(listed?.code).toBe('22023');
        expectNoValue(listed, shopId);
        const purged = await failureInSavepoint(client, 'SELECT public.purge_shop($1::uuid)', [shopId]);
        expect(purged?.code).toBe('22023');
        expectNoValue(purged, shopId);
      });
    },
  );

  it('BIL-013 00§4.2: con closedRetentionDays a −37, un valore riconoscibile, i rifiuti 22023 di shops_to_purge(3) e di purge_shop nominano closedRetentionDays senza riportare il valore letto (02, regole comuni delle funzioni di piattaforma: nel messaggio mai valori ricevuti o letti)', async () => {
    await rolledBack(owner(), async (client) => {
      const shopId = await closedShop(client, 40);
      const changed = await client.query(`UPDATE public.platform_config SET value = '-37'::jsonb ${RETENTION}`);
      expect(changed.rowCount, 'la riga closedRetentionDays di platform_config').toBe(1);

      const failures = {
        shops_to_purge: await failureInSavepoint(client, 'SELECT * FROM public.shops_to_purge(3)'),
        purge_shop: await failureInSavepoint(client, 'SELECT public.purge_shop($1::uuid)', [shopId]),
      };
      // Solo il messaggio: DETAIL e HINT possono contenere valori (02, regole comuni).
      for (const [name, failure] of Object.entries(failures)) {
        expect(failure?.code, name).toBe('22023');
        expect(failure?.message, name).toContain('closedRetentionDays');
        expect(failure?.message, name).not.toContain('37');
      }
    });
  });

  it('BIL-013: shops_to_purge e purge_shop contano la conservazione con il valore di closedRetentionDays in platform_config, non con 30 fisso (02, regole comuni; decisioni 3 e 14): con 30 nessuno dei tre negozi è restituito né cancellabile; portata a 10 nella stessa transazione, purge_shop cancella quello closed da 12 giorni, e shops_to_purge prenota quello chiuso il giorno G = oggi − 9 (notify true, purge_on oggi + 3, più tardo di G + 11) e restituisce da cancellare quello chiuso il giorno G = oggi − 12 con l’avviso di 5 giorni fa (notify false, purge_on G + 11 = oggi − 1)', async () => {
    // Preparazione, chiamate e giorni attesi nella stessa transazione: un solo now(), senza la guardia di mezzanotte.
    await rolledBack(owner(), async (client) => {
      /**
       * Un negozio closed alle 12:00 di Roma di closedDays giorni fa, creato nella transazione, con l'avviso alle 12:00
       * di Roma di noticeDays giorni fa, oppure senza.
       */
      const insert = async (closedDays: number, noticeDays: number | null) => {
        const result = await client.query<{ id: string; closed_at: Date }>(
          `INSERT INTO public.shops (name, subdomain, status, status_changed_at, closed_at, purge_notice_sent_at)
           VALUES ('Negozio conservazione BIL-T09', $1, 'closed', now(), ${romeNoon('$2')},
                   CASE WHEN $3::int IS NOT NULL THEN ${romeNoon('$3')} END)
           RETURNING id::text AS id, closed_at`,
          [`bil-t09-cons-${randomBytes(4).toString('hex')}`, closedDays, noticeDays],
        );
        return result.rows[0]!;
      };
      const reserved = await insert(9, null);
      const due = await insert(12, 5);
      const purgeable = await closedShop(client, 12);

      // Con la conservazione di 30 giorni l'avviso (da G + 28) e la cancellazione (non prima di G + 31) sono ancora
      // lontani per tutti e tre, e 12 giorni non bastano a purge_shop.
      const rows30 = await shopsToPurge(client, 3);
      expect([reserved.id, due.id, purgeable].flatMap((id) => rowsOf(rows30, { id }))).toEqual([]);
      const refused = await failureInSavepoint(client, 'SELECT public.purge_shop($1::uuid)', [purgeable]);
      expect(refused?.code).toBe('55000');

      const changed = await client.query(`UPDATE public.platform_config SET value = '10'::jsonb ${RETENTION}`);
      expect(changed.rowCount, 'la riga closedRetentionDays di platform_config').toBe(1);

      // purge_shop prima di rileggere la lista: con la conservazione di 10 giorni il negozio closed da 12 giorni, senza
      // avviso, sarebbe anche prenotato (G + 11 − 3 ≤ oggi).
      await client.query('SELECT public.purge_shop($1::uuid)', [purgeable]);
      expect(await shopExists(purgeable, client)).toBe(false);

      const rows10 = await shopsToPurge(client, 3);
      expect(rowsOf(rows10, reserved)).toEqual([
        {
          shop_id: reserved.id,
          closed_at: reserved.closed_at,
          purge_on: await romeDay(client, 3),
          notify: true,
          has_active_export: false,
        },
      ]);
      expect(rowsOf(rows10, due)).toEqual([
        {
          shop_id: due.id,
          closed_at: due.closed_at,
          purge_on: await romeDay(client, -1),
          notify: false,
          has_active_export: false,
        },
      ]);
    });
  });

  it('BIL-013: purge_shop rifiuta con 55000 un negozio closed da esattamente closedRetentionDays giorni (closed_at = now() − 30 giorni nella stessa transazione: «più dei giorni di conservazione», decisione 14; complemento di admin_reopen_shop, nota di BIL-T09 in 02) e cancella quello chiuso un millisecondo prima', async () => {
    await rolledBack(owner(), async (client) => {
      const exact = await closedShop(client, 30);
      const over = await client.query<{ id: string }>(
        `INSERT INTO public.shops (name, subdomain, status, status_changed_at, closed_at)
         VALUES ('Negozio confine BIL-T09', $1, 'closed', now(),
                 now() - make_interval(days => 30) - interval '1 millisecond')
         RETURNING id::text AS id`,
        [`bil-t09-confine-${randomBytes(4).toString('hex')}`],
      );
      const overId = over.rows[0]!.id;

      const failure = await failureInSavepoint(client, 'SELECT public.purge_shop($1::uuid)', [exact]);
      expect(failure?.code).toBe('55000');
      expectNoValue(failure, exact);
      expect(await shopExists(exact, client)).toBe(true);

      await client.query('SELECT public.purge_shop($1::uuid)', [overId]);
      expect(await shopExists(overId, client)).toBe(false);
    });
  });
});

describe('shops_purge_notice_release (BIL-013; decisione 2)', () => {
  it('BIL-013: shops_purge_notice_release azzera purge_notice_sent_at del negozio closed non is_test indicato, e solo di quello', async () => {
    const released = await newShop({ status: 'closed', closedDaysAgo: 40, noticeDaysAgo: 1 });
    const untouched = await newShop({ status: 'closed', closedDaysAgo: 40, noticeDaysAgo: 1 });
    expect((await shopDates(released.id)).notice).toBeInstanceOf(Date);
    const { notice } = await shopDates(untouched.id);

    await worker().query('SELECT public.shops_purge_notice_release($1::uuid)', [released.id]);

    expect((await shopDates(released.id)).notice).toBeNull();
    expect((await shopDates(untouched.id)).notice).toEqual(notice);
  });

  it('BIL-013: shops_purge_notice_release non tocca un negozio in prova né un negozio is_test chiuso, e con un id senza negozio non dà errore', async () => {
    const trial = await newShop({ status: 'trial', noticeDaysAgo: 1 });
    const collaudo = await newShop({ status: 'closed', closedDaysAgo: 40, noticeDaysAgo: 1, isTest: true });
    const before = [(await shopDates(trial.id)).notice, (await shopDates(collaudo.id)).notice];
    expect(before.every((notice) => notice instanceof Date)).toBe(true);

    for (const shop of [trial, collaudo]) {
      await worker().query('SELECT public.shops_purge_notice_release($1::uuid)', [shop.id]);
    }
    expect(
      await failureOf(() => worker().query('SELECT public.shops_purge_notice_release($1::uuid)', [randomUUID()])),
    ).toBeNull();

    expect([(await shopDates(trial.id)).notice, (await shopDates(collaudo.id)).notice]).toEqual(before);
  });
});

describe('purge_shop e shops_to_purge con transazioni concorrenti (BIL-013; decisioni 1 e 14)', () => {
  /**
   * Due transazioni concorrenti, con tests/fixtures/pg-locks.ts. Il rivale, una connessione del proprietario, apre la
   * sua transazione ed esegue le scritture date, ciascuna su una riga, senza confermare; poi `call` parte senza await
   * sulla connessione con il pid dato e si ferma sul blocco del rivale. Appena waitUntilBlocked lo vede, guardando
   * pg_locks dall'altra connessione del pool del proprietario (ne ha due), il rivale conferma, e solo dopo si aspetta
   * l'esito di `call`. Il rivale si chiude sempre prima di aspettare la chiamata ferma, con ROLLBACK se
   * waitUntilBlocked fallisce: altrimenti la chiamata, e ogni istruzione che node-pg mette in coda dietro di lei sulla
   * stessa connessione (il ROLLBACK di rolledBack), resterebbero ferme fino al tempo massimo di Vitest.
   */
  async function afterRivalCommit<T>(
    rivalWrites: readonly [text: string, values: unknown[]][],
    pid: number,
    call: () => Promise<T>,
  ): Promise<T> {
    const rival = await owner().connect();
    let open = false;
    try {
      await rival.query('BEGIN');
      open = true;
      const changed: (number | null)[] = [];
      for (const [text, values] of rivalWrites) changed.push((await rival.query(text, values)).rowCount);
      expect(changed, 'ogni scrittura del rivale cambia una riga').toEqual(rivalWrites.map(() => 1));
      const waiting = settle(call());
      try {
        await waitUntilBlocked(owner(), pid);
        await rival.query('COMMIT');
        open = false;
      } finally {
        if (open) {
          open = false;
          await rival.query('ROLLBACK').catch(() => undefined);
        }
        await waiting;
      }
      const outcome = await waiting;
      if ('error' in outcome) throw outcome.error;
      return outcome.value;
    } finally {
      if (open) await rival.query('ROLLBACK').catch(() => undefined);
      rival.release();
    }
  }

  /**
   * purge_shop come app_worker, come purgeAsWorker fuori da ogni transazione del test, ma su una connessione presa dal
   * pool, di cui serve il pid, mentre il rivale scrive: l'errore di purge_shop, o null se riesce.
   */
  async function purgeWhileRivalCommits(
    shopId: string,
    rivalWrites: readonly [text: string, values: unknown[]][],
  ): Promise<PgFailure | null> {
    const purger = await worker().connect();
    try {
      return await afterRivalCommit(rivalWrites, await backendPid(purger), () =>
        failureOf(() => purger.query('SELECT public.purge_shop($1::uuid)', [shopId])),
      );
    } finally {
      purger.release();
    }
  }

  it('BIL-013: purge_shop blocca la riga del negozio prima di decidere se è cancellabile (decisione 14, FOR UPDATE): un negozio closed da 40 giorni che una transazione concorrente riapre, confermata mentre purge_shop aspetta il blocco, è rifiutato con 55000, con un messaggio senza valori, e non perde nulla', async () => {
    const shop = await newFixtureShop('conc-riapre');
    await setShopState(shop.id, { status: 'closed', closedDaysAgo: 40 });
    const tables = await shopTables();
    const before = await rowCounts(shop.id, tables);
    expect(Object.entries(before).filter(([, count]) => count < 1)).toEqual([]);

    // Il rivale riapre il negozio con le colonne che scrive admin_reopen_shop (ADM-T03). La funzione vera non riapre
    // un negozio chiuso da più della conservazione: qui conta solo che purge_shop decida sulla riga letta dopo il
    // blocco, non sulla fotografia di prima (closed da 40 giorni). Senza il blocco, purge_shop si fermerebbe solo sul
    // DELETE della riga di shops e, dopo il COMMIT, cancellerebbe il negozio riaperto.
    const failure = await purgeWhileRivalCommits(shop.id, [
      [
        `UPDATE public.shops
            SET status = 'trial', closed_at = NULL, status_changed_at = now(), reopened_at = now()
          WHERE id = $1::uuid`,
        [shop.id],
      ],
    ]);

    expect(failure?.code).toBe('55000');
    expectNoValue(failure, shop.id);
    const state = await owner().query<{ status: string; closed_at: Date | null }>(
      'SELECT status, closed_at FROM public.shops WHERE id = $1::uuid',
      [shop.id],
    );
    expect(state.rows, 'il negozio, riaperto dal rivale').toEqual([{ status: 'trial', closed_at: null }]);
    expect(await rowCounts(shop.id, tables)).toEqual(before);
    expect((await userRows(shop.userId)).user).toBe(1);
    expect(await purgeAudit(shop.id)).toEqual([]);
  });

  it('BIL-013: purge_shop blocca gli utenti raccolti prima di decidere chi cancellare (decisione 14, FOR UPDATE): il titolare a cui una transazione concorrente aggiunge una membership in un altro negozio, confermata mentre purge_shop aspetta, resta con tutte le sue righe; il negozio è cancellato e shop_purged ha deletedUsers 0', async () => {
    const titolare = await newUser('pu-conc-tit');
    const shop = await newFixtureShop('conc-utenti', titolare.id);
    const other = await newShop({ status: 'trial' });
    await insertSession(titolare.id);
    await insertFactorRows(titolare.id);
    await insertVerification(`factor-enroll:${randomUUID()}`, titolare.id);
    await setShopState(shop.id, { status: 'closed', closedDaysAgo: 40 });
    const tables = await shopTables();
    const allRows: UserRows = {
      ...NO_ROWS,
      user: 1,
      session: 1,
      account: 1,
      passkey: 1,
      twoFactor: 1,
      two_factor_failures: 1,
      known_logins: 1,
      verification: 1,
      memberships: 1,
    };
    expect(await userRows(titolare.id), 'prima: il titolare ha la sola membership del negozio').toEqual(allRows);

    // Il controllo della chiave esterna memberships.user_id blocca la riga del titolare FOR KEY SHARE fino al COMMIT
    // del rivale: purge_shop cancella le righe del negozio e la riga di shops, poi si ferma sul blocco degli utenti
    // raccolti e decide chi cancellare dopo il COMMIT. Senza quel blocco, deciderebbe sulla fotografia senza la
    // membership nuova e si fermerebbe sul DELETE di "user": dopo il COMMIT, 23503 (memberships.user_id è ON DELETE
    // NO ACTION) e il negozio resterebbe.
    const failure = await purgeWhileRivalCommits(shop.id, [
      [
        "INSERT INTO public.memberships (shop_id, user_id, role, active) VALUES ($1::uuid, $2, 'manager', true)",
        [other.id, titolare.id],
      ],
    ]);

    expect(failure).toBeNull();
    expect(await shopExists(shop.id)).toBe(false);
    expect(await rowCounts(shop.id, tables)).toEqual(zeroCounts(tables));
    expect(await userRows(titolare.id)).toEqual(allRows);
    const memberships = await owner().query<{ shop_id: string }>(
      'SELECT shop_id::text AS shop_id FROM public.memberships WHERE user_id = $1',
      [titolare.id],
    );
    expect(memberships.rows, 'la membership confermata dal rivale').toEqual([{ shop_id: other.id }]);
    expect(await purgeAudit(shop.id)).toEqual([purgedRow(false, 0, 1)]);
  });

  it('BIL-013: shops_to_purge decide sotto il blocco delle righe (decisione 1; 02: UPDATE … WHERE purge_notice_sent_at IS NULL … RETURNING, così l’avviso parte una sola volta): X, closed da 40 giorni senza avviso, e Z, closed da 40 giorni con l’avviso di 3 giorni fa, da soli tornano da avvisare e da cancellare; con una transazione concorrente che prenota l’avviso di X e libera quello di Z, confermata mentre la chiamata aspetta la riga di X, la chiamata non restituisce X (avviso già prenotato da altri, che non riscrive) né Z (avviso tolto: niente cancellazione senza avviso)', async () => {
    const x = await newShop({ status: 'closed', closedDaysAgo: 40 });
    const z = await newShop({ status: 'closed', closedDaysAgo: 40, noticeDaysAgo: 3 });

    // Senza il rivale, in una transazione annullata: X da avvisare (oggi + 3), Z da cancellare (oggi).
    await rolledBack(worker(), async (client) => {
      await expectSetupDay(client, [x, z]);
      const rows = await shopsToPurge(client, 3);
      expect(rowsOf(rows, x)).toEqual([expect.objectContaining({ notify: true, purge_on: await romeDay(client, 3) })]);
      expect(rowsOf(rows, z)).toEqual([expect.objectContaining({ notify: false, purge_on: await romeDay(client, 0) })]);
    });

    // Il rivale prenota l'avviso di X, come un'altra chiamata, e libera quello di Z, come shops_purge_notice_release.
    // La prenotazione di shops_to_purge si ferma sulla riga di X e, dopo il COMMIT, rivaluta purge_notice_sent_at IS
    // NULL sulla riga nuova; la scelta dei negozi da cancellare, un'istruzione dopo, vede Z senza avviso. Con una
    // prenotazione in due passi (prima gli id, poi l'UPDATE) X tornerebbe con notify true; senza la condizione
    // purge_notice_sent_at IS NOT NULL, Z tornerebbe da cancellare con purge_on G + 31 (GREATEST ignora i NULL).
    const seen = await rolledBack(worker(), async (client) => {
      await expectSetupDay(client, [x, z]);
      const rows = await afterRivalCommit(
        [
          ['UPDATE public.shops SET purge_notice_sent_at = now() WHERE id = $1::uuid', [x.id]],
          ['UPDATE public.shops SET purge_notice_sent_at = NULL WHERE id = $1::uuid', [z.id]],
        ],
        await backendPid(client),
        () => shopsToPurge(client, 3),
      );
      return {
        x: rowsOf(rows, x),
        z: rowsOf(rows, z),
        xNotice: await noticeInTransaction(client, x.id),
        zNotice: await noticeInTransaction(client, z.id),
      };
    });

    expect(seen.x, 'X, con l’avviso prenotato dal rivale').toEqual([]);
    expect(seen.z, 'Z, con l’avviso tolto dal rivale').toEqual([]);
    // Nella transazione di shops_to_purge l'avviso di X è quello confermato dal rivale, che resta dopo l'annullamento,
    // non now() di quella transazione; Z resta senza avviso.
    const { notice } = await shopDates(x.id);
    expect(notice).toBeInstanceOf(Date);
    expect(seen.xNotice).toEqual({ notice, isNow: false });
    expect(seen.zNotice).toEqual({ notice: null, isNow: false });
    expect((await shopDates(z.id)).notice).toBeNull();
  });
});

describe('ruoli e firme (NEG-006)', () => {
  it('NEG-006 BIL-013: app_user non può eseguire shops_to_purge, purge_shop e shops_purge_notice_release (42501), e nulla cambia', async () => {
    const purgeable = await newShop({ status: 'trial', isTest: true, purgeRequested: true });
    const noticed = await newShop({ status: 'closed', closedDaysAgo: 40, noticeDaysAgo: 1 });
    const { notice } = await shopDates(noticed.id);
    const calls: Record<string, [text: string, values: unknown[]]> = {
      shops_to_purge: ['SELECT * FROM public.shops_to_purge(3)', []],
      purge_shop: ['SELECT public.purge_shop($1::uuid)', [purgeable.id]],
      shops_purge_notice_release: ['SELECT public.shops_purge_notice_release($1::uuid)', [noticed.id]],
    };
    const codes: Record<string, string> = {};
    for (const [name, [text, values]] of Object.entries(calls)) {
      // In una transazione che si annulla: con il permesso, shops_to_purge prenoterebbe gli avvisi di tutti i negozi.
      const failure = await rolledBack(rolePool('app'), (client) => failureOf(() => client.query(text, values)));
      codes[name] = failure === null ? 'ok' : String(failure.code);
    }
    expect(codes).toEqual({ shops_to_purge: '42501', purge_shop: '42501', shops_purge_notice_release: '42501' });
    expect(await shopExists(purgeable.id)).toBe(true);
    expect((await shopDates(noticed.id)).notice).toEqual(notice);
  });

  it('NEG-006 BIL-013: le firme e i risultati sono quelli di 02: shops_to_purge(int) restituisce TABLE(shop_id uuid, closed_at timestamptz, purge_on date, notify boolean, has_active_export boolean), purge_shop(uuid) e shops_purge_notice_release(uuid) restituiscono void; tutte VOLATILE', async () => {
    const result = await owner().query<{ signature: string; result: string | null; volatility: string | null }>(
      `SELECT s AS signature, pg_get_function_result(to_regprocedure('public.' || s)) AS result,
              (SELECT p.provolatile::text FROM pg_proc p WHERE p.oid = to_regprocedure('public.' || s)) AS volatility
         FROM unnest($1::text[]) AS s`,
      [['shops_to_purge(int)', 'purge_shop(uuid)', 'shops_purge_notice_release(uuid)']],
    );
    expect(Object.fromEntries(result.rows.map((row) => [row.signature, [row.result, row.volatility]]))).toEqual({
      'shops_to_purge(int)': [
        'TABLE(shop_id uuid, closed_at timestamp with time zone, purge_on date, notify boolean, has_active_export boolean)',
        'v',
      ],
      'purge_shop(uuid)': ['void', 'v'],
      'shops_purge_notice_release(uuid)': ['void', 'v'],
    });
  });
});

// Il modulo si importa dentro le prove, così in fase test le prove SQL qui sopra falliscono per le funzioni mancanti e
// non per il modulo che manca.
describe('src/server/db/shop-purge.ts con il pool del processo (BIL-013)', () => {
  beforeAll(async () => {
    const result = await getPool().query<{ current_user: string }>('SELECT current_user');
    expect(result.rows[0]?.current_user, 'il codice del worker usa il pool di app_worker').toBe('app_worker');
  });

  /** L'errore con cui la promessa è rifiutata, o undefined se riesce. */
  async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    return undefined;
  }

  it('BIL-013: purgeShop cancella un negozio di prova con purge_requested_at e rifiuta con un DbError che conserva il codice: P0002 per un id senza negozio, 55000 per un negozio in prova non di prova, che resta', async () => {
    const { purgeShop } = await import('@/server/db/shop-purge');
    const purgeable = await newShop({ status: 'trial', isTest: true, purgeRequested: true });
    const kept = await newShop({ status: 'trial' });

    const missing = await rejectionOf(purgeShop(randomUUID()));
    expect(missing).toBeInstanceOf(DbError);
    expect(missing).toMatchObject({ code: 'P0002' });
    const refused = await rejectionOf(purgeShop(kept.id));
    expect(refused).toBeInstanceOf(DbError);
    expect(refused).toMatchObject({ code: '55000' });
    expect(await shopExists(kept.id)).toBe(true);

    await purgeShop(purgeable.id);
    expect(await shopExists(purgeable.id)).toBe(false);
    expect(await purgeAudit(purgeable.id)).toEqual([purgedRow(true, 0)]);
  });

  it('BIL-013: purgeShop chiama purge_shop in una sua transazione che come prima istruzione porta lock_timeout a 30 secondi, in vigore per purge_shop e non oltre il COMMIT (nota R1-1 della fase codice: un negozio bloccato da un’altra sessione fallisce con 55P03 invece di fermare il giro)', async () => {
    const { purgeShop } = await import('@/server/db/shop-purge');
    const purgeable = await newShop({ status: 'trial', isTest: true, purgeRequested: true });

    const record = await recordLockTimeouts(getPool(), () => purgeShop(purgeable.id));

    expectLockTimeoutTransaction(record, /public\.purge_shop\(/);
    expect(await shopExists(purgeable.id)).toBe(false);
  });

  it('BIL-013: releasePurgeNotice azzera l’avviso prenotato del negozio closed', async () => {
    const { releasePurgeNotice } = await import('@/server/db/shop-purge');
    const shop = await newShop({ status: 'closed', closedDaysAgo: 40, noticeDaysAgo: 1 });
    expect((await shopDates(shop.id)).notice).toBeInstanceOf(Date);

    await releasePurgeNotice(shop.id);

    expect((await shopDates(shop.id)).notice).toBeNull();
  });

  it('BIL-013: shopSubscriptionForPurge legge nel contesto del negozio, senza cambiarla, la riga di subscriptions (abbonamento e stato Stripe), anche vuota, e restituisce null senza riga', async () => {
    const { shopSubscriptionForPurge } = await import('@/server/db/shop-purge');
    const live = await newShop({ status: 'closed', closedDaysAgo: 40 });
    const empty = await newShop({ status: 'closed', closedDaysAgo: 40 });
    const none = await newShop({ status: 'closed', closedDaysAgo: 40 });
    const subscriptionId = `sub_bilt09_purge_${RUN}`;
    await owner().query(
      `INSERT INTO public.subscriptions (shop_id, stripe_subscription_id, stripe_status) VALUES ($1::uuid, $2, 'active')`,
      [live.id, subscriptionId],
    );
    await owner().query('INSERT INTO public.subscriptions (shop_id) VALUES ($1::uuid)', [empty.id]);
    const rowsOfSubscriptions = async () =>
      (
        await owner().query(
          'SELECT to_jsonb(s) AS data FROM public.subscriptions s WHERE shop_id = ANY($1::uuid[]) ORDER BY shop_id',
          [[live.id, empty.id]],
        )
      ).rows;
    const before = await rowsOfSubscriptions();

    expect(await shopSubscriptionForPurge(live.id)).toEqual({ subscriptionId, status: 'active' });
    expect(await shopSubscriptionForPurge(empty.id)).toEqual({ subscriptionId: null, status: null });
    expect(await shopSubscriptionForPurge(none.id)).toBeNull();
    expect(await rowsOfSubscriptions()).toEqual(before);
  });

  // shopsToPurge prenota gli avvisi di tutti i negozi del database, che è condiviso: qui il pool del processo passa per
  // una sola sua connessione, in una transazione che si annulla sempre. pool.query va a quella connessione e
  // pool.connect rifiuta: il wrapper deve eseguire una sola pool.query, senza una transazione sua (con una connessione
  // presa dal pool le prenotazioni resterebbero salvate).
  it('BIL-013: shopsToPurge restituisce le righe di shops_to_purge con closed_at come Date e purge_on come testo AAAA-MM-GG, mai una Date spostata dal fuso: per un negozio chiuso il giorno G = oggi − 28, con 3 giorni di avviso, { shopId, closedAt, purgeOn: oggi + 3, notify: true, hasActiveExport: false }', async () => {
    const shopPurge = await import('@/server/db/shop-purge');
    const shop = await newShop({ status: 'closed', closedDaysAgo: 28 });
    const { closedAt } = await shopDates(shop.id);
    expect(closedAt).toBeInstanceOf(Date);

    const pool = getPool();
    const client = await pool.connect();
    const forward = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
    const querySpy = vi.spyOn(pool, 'query').mockImplementation(((...args: unknown[]) => forward(...args)) as never);
    const connectSpy = vi
      .spyOn(pool, 'connect')
      .mockImplementation((() => Promise.reject(new Error('shopsToPurge non apre una transazione sua'))) as never);
    try {
      await client.query('BEGIN');
      await expectSetupDay(client, [shop]);
      const rows: ShopToPurge[] = await shopPurge.shopsToPurge(3);
      const inThreeDays = await romeDay(client, 3);
      expect(rows.filter((row) => row.shopId === shop.id)).toEqual([
        { shopId: shop.id, closedAt, purgeOn: inThreeDays, notify: true, hasActiveExport: false },
      ]);
    } finally {
      querySpy.mockRestore();
      connectSpy.mockRestore();
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    // La prenotazione è stata fatta nella transazione del test, che l'ha annullata.
    expect((await shopDates(shop.id)).notice).toBeNull();
  });

  it('BIL-013: shopsToPurge scrive purgeOn come AAAA-MM-GG anche con un DateStyle non ISO sulla connessione (to_char, nota della fase codice in 05: non dipende da DateStyle)', async () => {
    const shopPurge = await import('@/server/db/shop-purge');
    const shop = await newShop({ status: 'closed', closedDaysAgo: 28 });

    // Come nella prova qui sopra: una sola connessione del pool del processo, in una transazione che si annulla.
    const pool = getPool();
    const client = await pool.connect();
    const forward = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
    const querySpy = vi.spyOn(pool, 'query').mockImplementation(((...args: unknown[]) => forward(...args)) as never);
    const connectSpy = vi
      .spyOn(pool, 'connect')
      .mockImplementation((() => Promise.reject(new Error('shopsToPurge non apre una transazione sua'))) as never);
    try {
      await client.query('BEGIN');
      await expectSetupDay(client, [shop]);
      // Prima di cambiare DateStyle: romeDay scrive il giorno con ::text.
      const inThreeDays = await romeDay(client, 3);
      await client.query("SET LOCAL DateStyle = 'SQL, DMY'");
      // Lo stile è in vigore: ::text scriverebbe il giorno come GG/MM/AAAA.
      const shown = await client.query<{ day: string }>("SELECT (DATE '2026-12-17')::text AS day");
      expect(shown.rows[0]?.day, 'una data scritta con ::text e DateStyle SQL, DMY').toBe('17/12/2026');

      const rows = await shopPurge.shopsToPurge(3);
      // closedAt non si guarda: con uno stile non ISO pg (postgres-date) non riconosce il timestamptz, e delle due date
      // il lavoro shops.purge (src/server/jobs/shops-purge.ts) usa solo purgeOn.
      expect(rows.filter((row) => row.shopId === shop.id).map((row) => row.purgeOn)).toEqual([inThreeDays]);
    } finally {
      querySpy.mockRestore();
      connectSpy.mockRestore();
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    // La prenotazione e DateStyle valevano solo nella transazione del test, che li ha annullati.
    expect((await shopDates(shop.id)).notice).toBeNull();
  });
});

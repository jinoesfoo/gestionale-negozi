import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDb, getPool } from '@/server/db/client';
import { runShopsCloseInactive, shopsCloseInactiveJob } from '@/server/jobs/shops-close-inactive';
import { nominateAdmin } from '../../fixtures/admin';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { captureConsole } from '../../fixtures/console';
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

// La chiusura dei negozi in prova inattivi (07 ADM-013 e ADM-012; 02 §Funzioni di piattaforma, riga di
// shops_close_inactive_trials; 05 §Lavori periodici, shops.closeInactiveTrials; 08 OPS-020; 00 §5; ADM-T03, note (3),
// (6) e (7) del piano e note (d) ed (e) della fase test).
// - shops_close_inactive_trials(p_days), di app_worker (W, non app_user): restituisce (shop_id, action) con action warn
//   o closed. Considera i negozi trial, compresi gli is_test tranne quelli con purge_requested_at, senza abbonamento in
//   corso (nessuna riga di subscriptions, riga con stripe_subscription_id nullo, oppure stripe_status canceled o
//   incomplete_expired; incomplete o un altro stato non finale li esclude). L'ultima attività è GREATEST(created_at,
//   last_activity_at, reopened_at): più vecchia di p_days − 7 giorni → avviso, riservato con
//   trial_inactivity_warned_at = now() e la riga di registro shop_inactivity_warned (attore system), una volta sola; più
//   vecchia di p_days giorni con l'avviso di almeno 7 giorni fa → closed, closed_at = now() e la riga
//   shop_closed_inactive (attore system); un'attività più recente dell'avviso azzera trial_inactivity_warned_at, senza
//   righe di registro (src/config/audit-exempt.ts, OPS-020), e la riga dell'avviso già scritta resta. p_days sotto 30
//   (e nullo) → 22023 con un messaggio senza il valore ricevuto. Un negozio avvisato e chiuso, poi riaperto con
//   admin_reopen_shop (che azzera trial_inactivity_warned_at e scrive reopened_at), con created_at e last_activity_at
//   ancora vecchi, al giro dopo non è né avvisato né chiuso.
// - runShopsCloseInactive({ boss, publicBaseDomain? }) di src/server/jobs/shops-close-inactive.ts, con il pool del
//   processo (qui app_worker) e una pg-boss finta: p_days è trialInactiveDaysBeforeClose di platform_config_get() (60);
//   per le righe warn accoda a ogni titolare attivo l'email shop-inactivity-warning { shopName, closeOn, shopUrl }
//   (closeOn: il giorno di Roma dell'avviso più 7 giorni, AAAA-MM-GG), per le righe closed l'email shop-closed-inactive
//   { shopName, keepUntil, shopUrl } (keepUntil: il giorno di Roma di closed_at più closedRetentionDays, 30); shopUrl è
//   http://app.localhost:3000/n/<sottodominio> con PUBLIC_BASE_DOMAIN=localhost dei test. Restituisce { warned, closed,
//   failed }; un'email non accodata non ferma gli altri negozi, l'avviso resta prenotato, e alla fine il lavoro fallisce
//   con un errore che, come il log, non contiene indirizzi, nomi né id. shopsCloseInactiveJob({ boss }) è lo stesso giro
//   con le dipendenze del processo.
// La funzione tratta **tutti** i negozi del database, che i file di test condividono fra loro e con lo sviluppo: ogni
// prova prepara i suoi negozi subito prima di chiamarla (i test di un file girano in fila) e guarda solo le righe dei
// suoi negozi, mai i totali. Le chiamate con 60, il valore vero, si confermano come le farebbe il worker di sviluppo;
// quella con 30, che avviserebbe i negozi inattivi da 23 giorni, sta in una transazione di app_worker che si annulla. Il
// tempo si sposta retrodatando con il proprietario created_at, last_activity_at, reopened_at e
// trial_inactivity_warned_at (00 §5). Le soglie si contano in giorni di calendario di Roma (correzione della revisione
// di ADM-T03, punto 1: con le ore esatte, un giro partito qualche secondo prima dell'ora dell'avviso spostava la
// chiusura al giorno dopo): i casi lontani dalle soglie usano un intervallo, quelli di confine un'ora di un giorno di
// Roma (RomeMoment), alle 23:59 o alle 00:01, così il conto in ore darebbe l'esito opposto. Le scritture dell'amministratore
// (admin_close_shop, admin_reopen_shop) le fa app_user con il contesto del negozio e un amministratore nominato, come
// withShop({ shopId, userId: adminId, actor: 'admin' }). In fase test la funzione, le due funzioni admin_* e il modulo del
// lavoro non esistono: il file fallisce al caricamento.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const DAY_MS = 24 * 60 * 60 * 1000;
const APP_ORIGIN = 'http://app.localhost:3000';
/** I giorni di conservazione di un negozio chiuso (closedRetentionDays di platform_config, controllati in beforeAll). */
const RETENTION_DAYS = 30;
const shops: TestShop[] = [];
const users: TestUser[] = [];
let admin: TestUser;
let customerCounter = 0;

type ShopStatus = 'trial' | 'active' | 'payment_processing' | 'payment_failed' | 'suspended' | 'closed';

beforeAll(async () => {
  const result = await getPool().query<{ current_user: string }>('SELECT current_user');
  expect(result.rows[0]?.current_user, 'il lavoro usa il pool del worker').toBe('app_worker');
  const config = await owner().query<{ key: string; value: unknown }>(
    `SELECT key, value FROM public.platform_config WHERE key IN ('trialInactiveDaysBeforeClose', 'closedRetentionDays')
      ORDER BY key`,
  );
  expect(config.rows, 'platform_config: le prove contano su 60 giorni di inattività e 30 di conservazione').toEqual([
    { key: 'closedRetentionDays', value: RETENTION_DAYS },
    { key: 'trialInactiveDaysBeforeClose', value: 60 },
  ]);
  admin = await createTestUser(owner(), 'adm-t03-ci');
  users.push(admin);
  await nominateAdmin(owner(), admin.id);
});

afterAll(async () => {
  // I negozi per primi: membership, subscriptions e righe di audit_log del negozio seguono in cascata.
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await deleteTestUsers(
    owner(),
    users.map((user) => user.id),
  );
  await closeDb();
  await closeRolePools();
});

/** Un istante di un giorno di Roma: il giorno di `daysAgo` giorni di calendario fa, all'ora `at` (HH:MM) di Roma. */
interface RomeMoment {
  daysAgo: number;
  at: string;
}

/** Un istante passato: now() meno un intervallo SQL, oppure un'ora di un giorno di Roma. */
type Moment = string | RomeMoment;

interface ShopChange {
  /** created_at in questo istante. */
  created?: Moment;
  /** last_activity_at in questo istante, oppure nullo. */
  lastActivity?: Moment | null;
  /** reopened_at in questo istante, oppure nullo. */
  reopened?: Moment | null;
  /** trial_inactivity_warned_at in questo istante, oppure nullo. */
  warned?: Moment | null;
  /** Lo stato, con status_changed_at adesso; closed imposta closed_at adesso, gli altri lo azzerano. */
  status?: ShopStatus;
  isTest?: boolean;
  /** purge_requested_at adesso (true) o nullo (false). */
  purgeRequested?: boolean;
}

/** Cambia le colonne del negozio con il proprietario (00 §5: il tempo si sposta retrodatando). */
async function setShop(shop: TestShop, change: ShopChange): Promise<void> {
  const sets: string[] = [];
  const values: unknown[] = [shop.id];
  const ago = (column: string, moment: Moment | null | undefined) => {
    if (moment === undefined) return;
    if (moment === null) {
      sets.push(`${column} = NULL`);
      return;
    }
    if (typeof moment === 'string') {
      values.push(moment);
      sets.push(`${column} = now() - $${values.length}::interval`);
      return;
    }
    values.push(moment.daysAgo, moment.at);
    const days = `$${values.length - 1}::int`;
    const at = `$${values.length}::time`;
    sets.push(`${column} = (((now() AT TIME ZONE 'Europe/Rome')::date - ${days}) + ${at}) AT TIME ZONE 'Europe/Rome'`);
  };
  ago('created_at', change.created);
  ago('last_activity_at', change.lastActivity);
  ago('reopened_at', change.reopened);
  ago('trial_inactivity_warned_at', change.warned);
  if (change.status !== undefined) {
    values.push(change.status);
    const param = `$${values.length}`;
    sets.push(
      `status = ${param}`,
      'status_changed_at = now()',
      `closed_at = CASE WHEN ${param} = 'closed' THEN now() END`,
    );
  }
  if (change.isTest !== undefined) {
    values.push(change.isTest);
    sets.push(`is_test = $${values.length}::boolean`);
  }
  if (change.purgeRequested !== undefined) {
    values.push(change.purgeRequested);
    sets.push(`purge_requested_at = CASE WHEN $${values.length}::boolean THEN now() END`);
  }
  if (sets.length === 0) return;
  const result = await owner().query(`UPDATE public.shops SET ${sets.join(', ')} WHERE id = $1::uuid`, values);
  expect(result.rowCount, 'negozio di prova da preparare').toBe(1);
}

/** Un negozio di prova (trial, creato adesso) con le colonne cambiate da `change`. */
async function newShop(label: string, change: ShopChange = {}): Promise<TestShop> {
  const shop = await createTestShop(owner(), label);
  shops.push(shop);
  await setShop(shop, change);
  return shop;
}

/** Una riga di subscriptions del negozio, con un cliente Stripe di prova (stripe_customer_id è unico). */
async function addSubscription(
  shop: TestShop,
  row: { subscriptionId: string | null; status: string | null; checkoutSessionId?: string | null },
): Promise<void> {
  customerCounter += 1;
  await owner().query(
    `INSERT INTO public.subscriptions
       (shop_id, stripe_customer_id, stripe_subscription_id, stripe_status, open_checkout_session_id)
     VALUES ($1::uuid, $2, $3, $4, $5)`,
    [shop.id, `cus_admt03_ci_${RUN}_${customerCounter}`, row.subscriptionId, row.status, row.checkoutSessionId ?? null],
  );
}

async function newMember(
  shop: TestShop,
  label: string,
  role: TestMembershipRole,
  options: { active?: boolean } = {},
): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  users.push(user);
  if (role === 'owner' && options.active !== false) await addShopOwner(owner(), shop.id, user.id);
  else await addShopMember(owner(), shop.id, user.id, role, options);
  return user;
}

interface InactiveRow {
  shop_id: string;
  action: string;
}

/** shops_close_inactive_trials(p_days), di app_worker salvo un altro pool o un client in una transazione. */
async function closeInactive(
  days: number | null,
  client: Pool | PoolClient = rolePool('worker'),
): Promise<InactiveRow[]> {
  const result = await client.query<InactiveRow>(
    'SELECT shop_id::text AS shop_id, action FROM public.shops_close_inactive_trials($1::int)',
    [days],
  );
  return result.rows;
}

/** Le azioni restituite per i negozi dati, per nome della prova (gli altri negozi del database non contano). */
function ownActions(rows: readonly InactiveRow[], named: Record<string, TestShop>): Record<string, string> {
  const actions: Record<string, string> = {};
  for (const [name, shop] of Object.entries(named)) {
    const own = rows.filter((row) => row.shop_id === shop.id);
    expect(own.length, `${name}: al più una riga per negozio`).toBeLessThanOrEqual(1);
    if (own[0] !== undefined) actions[name] = own[0].action;
  }
  return actions;
}

interface ShopRow {
  status: string;
  closed_at: Date | null;
  status_changed_at: Date | null;
  created_at: Date;
  last_activity_at: Date | null;
  reopened_at: Date | null;
  trial_inactivity_warned_at: Date | null;
  purge_requested_at: Date | null;
}

async function shopRow(shop: TestShop): Promise<ShopRow> {
  const result = await owner().query<ShopRow>(
    `SELECT status, closed_at, status_changed_at, created_at, last_activity_at, reopened_at, trial_inactivity_warned_at,
            purge_requested_at
       FROM public.shops WHERE id = $1::uuid`,
    [shop.id],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('Negozio di prova non trovato.');
  return row;
}

/** Vero se la data è entro 5 minuti dall'orologio del test (now() del database, sulla stessa macchina). */
function recent(date: Date | null): boolean {
  return date !== null && Math.abs(date.getTime() - Date.now()) < 5 * 60_000;
}

/** Le azioni del registro del negozio, in ordine. */
async function auditActions(shop: TestShop): Promise<string[]> {
  return (await shopAudit(owner(), shop.id)).map((row) => row.action);
}

/** Le righe del registro di piattaforma (shop_id nullo) che nominano il negozio come oggetto. */
async function platformAuditAbout(shop: TestShop): Promise<string[]> {
  const result = await owner().query<{ action: string }>(
    'SELECT action FROM public.audit_log WHERE shop_id IS NULL AND object_id = $1',
    [shop.id],
  );
  return result.rows.map((row) => row.action);
}

/** Codice SQLSTATE e messaggio dell'errore di `run`, oppure null se riesce. */
async function failureOf(run: () => Promise<unknown>): Promise<{ code: string; message: string } | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return { code: String((error as { code?: string }).code), message: String((error as Error).message) };
  }
}

/** Una transazione di app_worker che si annulla sempre. */
async function rolledBackAsWorker<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await rolePool('worker').connect();
  try {
    await client.query('BEGIN');
    return await run(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

/** Una scrittura dell'amministratore come la fa il pannello: app_user, contesto del negozio e utente amministratore. */
async function asAdmin(shop: TestShop, text: string, values: unknown[]): Promise<void> {
  const client = await rolePool('app').connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.shop_id', $1, true), set_config('app.user_id', $2, true)", [
      shop.id,
      admin.id,
    ]);
    await client.query(text, values);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const adminReopen = (shop: TestShop) => asAdmin(shop, 'SELECT public.admin_reopen_shop($1::uuid)', [shop.id]);
const adminClose = (shop: TestShop, reason: string) =>
  asAdmin(shop, 'SELECT public.admin_close_shop($1::uuid, $2::text)', [shop.id, reason]);

describe('shops_close_inactive_trials (ADM-013)', () => {
  it('NEG-006 ADM-013: shops_close_inactive_trials è eseguibile da app_worker e non da app_user (42501), che non avvisa nulla', async () => {
    const shop = await newShop('ci-ruoli', { created: '53 days 1 hour' });
    expect((await failureOf(() => closeInactive(60, rolePool('app'))))?.code).toBe('42501');
    expect((await shopRow(shop)).trial_inactivity_warned_at).toBeNull();
    expect(ownActions(await closeInactive(60), { shop })).toEqual({ shop: 'warn' });
  });

  it('ADM-013: p_days sotto 30 (29, 0) o nullo è rifiutato con 22023, con un messaggio senza il valore ricevuto e senza toccare nulla; 30 è accettato (in una transazione annullata: con 30 la funzione avviserebbe i negozi di tutto il database inattivi da 23 giorni)', async () => {
    const shop = await newShop('ci-giorni', { created: '25 days' });
    for (const days of [29, 0, null]) {
      const failure = await failureOf(() => closeInactive(days));
      expect(failure?.code, String(days)).toBe('22023');
      if (days === 29) expect(failure?.message, 'nel messaggio solo nomi').not.toContain('29');
    }
    expect((await shopRow(shop)).trial_inactivity_warned_at).toBeNull();

    const rows = await rolledBackAsWorker((client) => closeInactive(30, client));
    expect(ownActions(rows, { shop }), 'con 30 giorni, 25 di inattività bastano per l’avviso').toEqual({
      shop: 'warn',
    });
    expect((await shopRow(shop)).trial_inactivity_warned_at, 'annullato con la transazione').toBeNull();
  });

  it('ADM-013: l’ultima attività è GREATEST(created_at, last_activity_at, reopened_at), contata in giorni di calendario di Roma: sono avvisati i negozi trial la cui più recente delle tre cade nel giorno di 53 giorni fa, anche alle 23:59 (creazione, accesso o riapertura), non quelli con la più recente nel giorno di 52 giorni fa, anche alle 00:01', async () => {
    const lastMinuteOfDay53: RomeMoment = { daysAgo: 53, at: '23:59' };
    const firstMinuteOfDay52: RomeMoment = { daysAgo: 52, at: '00:01' };
    const named = {
      byCreated: await newShop('ci-creato', { created: lastMinuteOfDay53 }),
      byActivity: await newShop('ci-attivo', { created: '90 days', lastActivity: lastMinuteOfDay53 }),
      byReopen: await newShop('ci-riaperto', {
        created: '90 days',
        lastActivity: '90 days',
        reopened: lastMinuteOfDay53,
      }),
      recentCreated: await newShop('ci-creato52', { created: firstMinuteOfDay52 }),
      recentActivity: await newShop('ci-attivo52', { created: '90 days', lastActivity: firstMinuteOfDay52 }),
      recentReopen: await newShop('ci-riap52', {
        created: '90 days',
        lastActivity: '90 days',
        reopened: firstMinuteOfDay52,
      }),
    };
    expect(ownActions(await closeInactive(60), named)).toEqual({
      byCreated: 'warn',
      byActivity: 'warn',
      byReopen: 'warn',
    });
    for (const name of ['recentCreated', 'recentActivity', 'recentReopen'] as const) {
      expect((await shopRow(named[name])).trial_inactivity_warned_at, name).toBeNull();
    }
  });

  it('ADM-013: il negozio inattivo da 53 giorni riceve l’avviso una sola volta: warn con trial_inactivity_warned_at = now() e la riga shop_inactivity_warned con attore system, stato trial; la seconda esecuzione non lo restituisce e non scrive altro', async () => {
    const shop = await newShop('ci-una-volta', { created: '53 days 1 hour' });
    expect(ownActions(await closeInactive(60), { shop })).toEqual({ shop: 'warn' });
    const first = await shopRow(shop);
    expect(first).toMatchObject({ status: 'trial', closed_at: null });
    expect(recent(first.trial_inactivity_warned_at), 'avviso riservato adesso').toBe(true);
    expect(await shopAudit(owner(), shop.id)).toEqual([
      expect.objectContaining({ action: 'shop_inactivity_warned', actor_type: 'system', actor_user_id: null }),
    ]);

    expect(ownActions(await closeInactive(60), { shop })).toEqual({});
    expect((await shopRow(shop)).trial_inactivity_warned_at).toEqual(first.trial_inactivity_warned_at);
    expect(await auditActions(shop)).toEqual(['shop_inactivity_warned']);
  });

  it('ADM-013: in giorni di calendario di Roma, con l’ultima attività nel giorno di 60 giorni fa e l’avviso nel giorno di 7 giorni fa (anche alle 23:59 di quei giorni) il negozio passa a closed con closed_at e la riga shop_closed_inactive con attore system; con l’avviso nel giorno di 6 giorni fa resta trial; senza avviso riceve prima l’avviso; con l’ultima attività nel giorno di 59 giorni fa, anche alle 00:01, e l’avviso di 8 giorni fa resta trial', async () => {
    const lastMinuteOfDay60: RomeMoment = { daysAgo: 60, at: '23:59' };
    const named = {
      due: await newShop('ci-chiudi', { created: lastMinuteOfDay60, warned: { daysAgo: 7, at: '23:59' } }),
      early: await newShop('ci-presto', { created: lastMinuteOfDay60, warned: { daysAgo: 6, at: '00:01' } }),
      unwarned: await newShop('ci-senza-avv', { created: lastMinuteOfDay60 }),
      young: await newShop('ci-59', { created: { daysAgo: 59, at: '00:01' }, warned: '8 days' }),
    };
    const youngWarning = (await shopRow(named.young)).trial_inactivity_warned_at;

    expect(ownActions(await closeInactive(60), named)).toEqual({ due: 'closed', unwarned: 'warn' });
    const due = await shopRow(named.due);
    expect(due.status).toBe('closed');
    expect(recent(due.closed_at), 'closed_at adesso').toBe(true);
    expect(await shopAudit(owner(), named.due.id)).toEqual([
      expect.objectContaining({ action: 'shop_closed_inactive', actor_type: 'system', actor_user_id: null }),
    ]);

    expect(await shopRow(named.early)).toMatchObject({ status: 'trial', closed_at: null });
    expect(await auditActions(named.early)).toEqual([]);
    expect((await shopRow(named.unwarned)).status).toBe('trial');
    expect(await auditActions(named.unwarned)).toEqual(['shop_inactivity_warned']);
    expect(await shopRow(named.young)).toMatchObject({
      status: 'trial',
      closed_at: null,
      trial_inactivity_warned_at: youngWarning,
    });
    expect(await auditActions(named.young)).toEqual([]);
  });

  it('ADM-013: un negozio is_test senza purge_requested_at è avvisato e poi chiuso come gli altri; uno is_test con purge_requested_at non è toccato', async () => {
    const named = {
      collaudo: await newShop('ci-collaudo', { created: '53 days 1 hour', isTest: true }),
      purging: await newShop('ci-purge', { created: '53 days 1 hour', isTest: true, purgeRequested: true }),
    };
    expect(ownActions(await closeInactive(60), named)).toEqual({ collaudo: 'warn' });
    expect((await shopRow(named.purging)).trial_inactivity_warned_at).toBeNull();

    // Una settimana dopo, per entrambi: 60 giorni di inattività e l'avviso di 7 giorni fa.
    for (const shop of Object.values(named))
      await setShop(shop, { created: '60 days 1 hour', warned: '7 days 1 hour' });
    expect(ownActions(await closeInactive(60), named)).toEqual({ collaudo: 'closed' });
    expect((await shopRow(named.collaudo)).status).toBe('closed');
    expect(await auditActions(named.collaudo)).toEqual(['shop_inactivity_warned', 'shop_closed_inactive']);
    expect(await shopRow(named.purging)).toMatchObject({ status: 'trial', closed_at: null });
    expect(await auditActions(named.purging)).toEqual([]);
  });

  it('ADM-013: senza abbonamento in corso vuol dire anche una riga di subscriptions senza stripe_subscription_id (checkout abbandonato) o con stripe_status canceled o incomplete_expired: questi negozi sono avvisati e poi chiusi; un negozio trial con stripe_status incomplete (pagamento iniziale in corso) non è toccato', async () => {
    const named = {
      abandoned: await newShop('ci-checkout', { created: '53 days 1 hour' }),
      canceled: await newShop('ci-annullato', { created: '53 days 1 hour' }),
      expired: await newShop('ci-scaduto', { created: '53 days 1 hour' }),
      incomplete: await newShop('ci-incompl', { created: '53 days 1 hour' }),
    };
    await addSubscription(named.abandoned, {
      subscriptionId: null,
      status: null,
      checkoutSessionId: `cs_admt03_ci_${RUN}`,
    });
    await addSubscription(named.canceled, { subscriptionId: `sub_admt03_ci_${RUN}_c`, status: 'canceled' });
    await addSubscription(named.expired, { subscriptionId: `sub_admt03_ci_${RUN}_e`, status: 'incomplete_expired' });
    await addSubscription(named.incomplete, { subscriptionId: `sub_admt03_ci_${RUN}_i`, status: 'incomplete' });

    expect(ownActions(await closeInactive(60), named)).toEqual({
      abandoned: 'warn',
      canceled: 'warn',
      expired: 'warn',
    });
    expect((await shopRow(named.incomplete)).trial_inactivity_warned_at).toBeNull();

    for (const shop of Object.values(named))
      await setShop(shop, { created: '60 days 1 hour', warned: '7 days 1 hour' });
    expect(ownActions(await closeInactive(60), named)).toEqual({
      abandoned: 'closed',
      canceled: 'closed',
      expired: 'closed',
    });
    expect(await shopRow(named.incomplete)).toMatchObject({ status: 'trial', closed_at: null });
    expect(await auditActions(named.incomplete)).toEqual([]);
  });

  it('ADM-013: i negozi non trial (active, payment_processing, payment_failed, suspended, closed) non sono toccati, inattivi da 90 giorni, né senza avviso né con l’avviso di 8 giorni fa', async () => {
    const named: Record<string, TestShop> = {};
    const statuses = {
      active: 'att',
      payment_processing: 'elab',
      payment_failed: 'fall',
      suspended: 'sosp',
      closed: 'chiu',
    };
    for (const [status, short] of Object.entries(statuses) as [ShopStatus, string][]) {
      named[`${status} senza avviso`] = await newShop(`ci-${short}-a`, { created: '90 days', status });
      named[`${status} avvisato`] = await newShop(`ci-${short}-b`, { created: '90 days', warned: '8 days', status });
    }
    const before = Object.fromEntries(
      await Promise.all(Object.entries(named).map(async ([name, shop]) => [name, await shopRow(shop)] as const)),
    );
    expect(ownActions(await closeInactive(60), named)).toEqual({});
    for (const [name, shop] of Object.entries(named)) {
      expect(await shopRow(shop), name).toEqual(before[name]);
      expect(await auditActions(shop), name).toEqual([]);
    }
  });

  it('ADM-013 OPS-020: un’attività più recente dell’avviso (un accesso al gestionale o una riapertura) azzera trial_inactivity_warned_at senza chiudere il negozio e senza righe di registro, né del negozio né di piattaforma; la riga dell’avviso già scritta resta', async () => {
    const named = {
      touched: await newShop('ci-toccato', { created: '90 days', lastActivity: '1 day', warned: '8 days' }),
      reopened: await newShop('ci-riap-avv', {
        created: '90 days',
        lastActivity: '90 days',
        reopened: '2 days',
        warned: '8 days',
      }),
      afterWarning: await newShop('ci-dopo-avv', { created: '90 days', lastActivity: '90 days' }),
    };
    // afterWarning: avvisato dalla funzione, poi un accesso (shop_touch_activity) dopo l'avviso.
    expect(ownActions(await closeInactive(60), { afterWarning: named.afterWarning })).toEqual({ afterWarning: 'warn' });
    await setShop(named.afterWarning, { lastActivity: '0 seconds' });

    expect(ownActions(await closeInactive(60), named)).toEqual({});
    for (const [name, shop] of Object.entries(named)) {
      expect(await shopRow(shop), name).toMatchObject({
        status: 'trial',
        closed_at: null,
        trial_inactivity_warned_at: null,
      });
      expect(await platformAuditAbout(shop), name).toEqual([]);
    }
    expect(await auditActions(named.touched)).toEqual([]);
    expect(await auditActions(named.reopened)).toEqual([]);
    expect(await auditActions(named.afterWarning), 'l’avviso già inviato resta registrato').toEqual([
      'shop_inactivity_warned',
    ]);

    // Il conto riparte dall'attività: al giro dopo nessun negozio è avvisato di nuovo.
    expect(ownActions(await closeInactive(60), named)).toEqual({});
  });

  it('ADM-013 ADM-012: un negozio trial inattivo avvisato e chiuso dalla funzione, e uno avvisato e poi chiuso dal pannello, riaperti con admin_reopen_shop senza toccare created_at e last_activity_at, all’esecuzione successiva non sono né avvisati né chiusi: trial_inactivity_warned_at resta nullo', async () => {
    const named = {
      byJob: await newShop('ci-ria-lav', { created: '90 days', lastActivity: '90 days' }),
      byPanel: await newShop('ci-ria-pan', { created: '90 days', lastActivity: '90 days' }),
    };
    const dates = {
      byJob: await shopRow(named.byJob),
      byPanel: await shopRow(named.byPanel),
    };
    expect(ownActions(await closeInactive(60), named)).toEqual({ byJob: 'warn', byPanel: 'warn' });
    await setShop(named.byJob, { warned: '7 days 1 hour' });
    expect(ownActions(await closeInactive(60), named)).toEqual({ byJob: 'closed' });
    await adminClose(named.byPanel, 'Chiuso dal pannello dopo l’avviso di inattività');

    for (const shop of Object.values(named)) {
      expect((await shopRow(shop)).status).toBe('closed');
      await adminReopen(shop);
      const reopened = await shopRow(shop);
      expect(reopened).toMatchObject({ status: 'trial', closed_at: null, trial_inactivity_warned_at: null });
      expect(recent(reopened.reopened_at), 'reopened_at adesso').toBe(true);
    }

    expect(ownActions(await closeInactive(60), named)).toEqual({});
    for (const [name, shop] of Object.entries(named) as [keyof typeof named, TestShop][]) {
      const row = await shopRow(shop);
      expect(row, name).toMatchObject({
        status: 'trial',
        closed_at: null,
        trial_inactivity_warned_at: null,
        created_at: dates[name].created_at,
        last_activity_at: dates[name].last_activity_at,
      });
    }
    expect(await auditActions(named.byJob)).toEqual([
      'shop_inactivity_warned',
      'shop_closed_inactive',
      'shop_reopened',
    ]);
    expect(await auditActions(named.byPanel)).toEqual([
      'shop_inactivity_warned',
      'shop_closed_by_admin',
      'shop_reopened',
    ]);
  });
});

// --- Il lavoro shops.closeInactiveTrials ---

interface QueuedEmail {
  to: string;
  template: string;
  data: Record<string, unknown>;
}

type SendFn = (name: string, data: object, options: { deleteAfterSeconds: number }) => Promise<string | null>;

/** La pg-boss finta; con `failFor`, l'invio verso quell'indirizzo fallisce con un errore che lo contiene. */
function fakeBoss(failFor?: string) {
  return {
    send: vi.fn<SendFn>(async (_name, data) => {
      const to = (data as QueuedEmail).to;
      if (to === failFor) throw new Error(`Invio rifiutato per ${to}`);
      return 'id-del-lavoro';
    }),
  };
}

/** Le email accodate verso gli indirizzi dati (il lavoro tratta anche i negozi di altri file o di prove interrotte). */
function emailsTo(boss: ReturnType<typeof fakeBoss>, addresses: readonly string[]): QueuedEmail[] {
  return boss.send.mock.calls
    .filter(([name]) => name === 'email.send')
    .map(([, data]) => data as QueuedEmail)
    .filter((email) => addresses.includes(email.to))
    .sort((a, b) => a.to.localeCompare(b.to));
}

/** Il giorno di Roma (AAAA-MM-GG) dell'istante. */
function romeDay(time: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Rome',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(time));
}

/** Il giorno di calendario `days` giorni dopo (AAAA-MM-GG). */
function addDays(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, 10);
}

/**
 * Il giorno di Roma dell'istante del lavoro più `days` giorni: l'istante sta fra `from` e `to` (orologio del test prima
 * e dopo il giro), e il giorno si accetta contato in giorni di calendario o in multipli di 24 ore, che differiscono
 * solo vicino alla mezzanotte o al cambio dell'ora.
 */
function romeDayAfter(from: number, to: number, days: number) {
  const candidates = new Set<string>();
  for (const time of [from, to]) {
    candidates.add(addDays(romeDay(time), days));
    candidates.add(romeDay(time + days * DAY_MS));
  }
  return expect.stringMatching(new RegExp(`^(${[...candidates].join('|')})$`));
}

describe('lavoro shops.closeInactiveTrials (ADM-013)', () => {
  it('ADM-013: il lavoro usa trialInactiveDaysBeforeClose (60) di platform_config e accoda shop-inactivity-warning a ogni titolare attivo dei negozi avvisati e shop-closed-inactive a quelli dei negozi chiusi, con nome, giorni e link; nessuna email a membri non titolari o disattivati, né ai negozi inattivi da 40 giorni; il giro dopo, con shopsCloseInactiveJob, non accoda nulla per questi negozi', async () => {
    const warned = await newShop('ci-lav-avv', { created: '53 days 1 hour' });
    const closed = await newShop('ci-lav-chiu', { created: '60 days 1 hour', warned: '7 days 1 hour' });
    const quiet = await newShop('ci-lav-40', { created: '40 days' });
    const anna = await newMember(warned, 'ci-anna', 'owner');
    const bruno = await newMember(warned, 'ci-bruno', 'owner');
    const spento = await newMember(warned, 'ci-spento', 'owner', { active: false });
    const resp = await newMember(warned, 'ci-resp', 'manager');
    const carla = await newMember(closed, 'ci-carla', 'owner');
    const cont = await newMember(closed, 'ci-cont', 'accountant');
    const dora = await newMember(quiet, 'ci-dora', 'owner');
    const everyone = [anna, bruno, spento, resp, carla, cont, dora].map((user) => user.email);

    const boss = fakeBoss();
    const before = Date.now();
    const result = await runShopsCloseInactive({ boss });
    const after = Date.now();
    expect(result.warned).toBeGreaterThanOrEqual(1);
    expect(result.closed).toBeGreaterThanOrEqual(1);
    expect(result.failed).toBe(0);

    const warning = {
      shopName: warned.name,
      closeOn: romeDayAfter(before, after, 7),
      shopUrl: `${APP_ORIGIN}/n/${warned.subdomain}`,
    };
    const closure = {
      shopName: closed.name,
      keepUntil: romeDayAfter(before, after, RETENTION_DAYS),
      shopUrl: `${APP_ORIGIN}/n/${closed.subdomain}`,
    };
    expect(emailsTo(boss, everyone)).toEqual(
      [
        { to: anna.email, template: 'shop-inactivity-warning', data: warning },
        { to: bruno.email, template: 'shop-inactivity-warning', data: warning },
        { to: carla.email, template: 'shop-closed-inactive', data: closure },
      ].sort((a, b) => a.to.localeCompare(b.to)),
    );
    for (const [name, , options] of boss.send.mock.calls) {
      expect(name).toBe('email.send');
      expect(options).toEqual({ deleteAfterSeconds: 3600 });
    }
    expect(recent((await shopRow(warned)).trial_inactivity_warned_at)).toBe(true);
    expect((await shopRow(closed)).status).toBe('closed');
    expect((await shopRow(quiet)).trial_inactivity_warned_at, 'con 60 giorni, 40 non bastano').toBeNull();

    const again = fakeBoss();
    expect(await shopsCloseInactiveJob({ boss: again })).toMatchObject({ failed: 0 });
    expect(emailsTo(again, everyone)).toEqual([]);
  });

  it('ADM-013: un’email non accodata per un negozio non ferma gli altri: il lavoro accoda l’avviso dell’altro negozio, lascia l’avviso prenotato e alla fine fallisce con un errore che, come il log, non contiene indirizzi, nomi né id; al giro dopo l’avviso non riparte', async () => {
    const failing = await newShop('ci-ko', { created: '53 days 1 hour' });
    const fine = await newShop('ci-ok', { created: '53 days 1 hour' });
    const ko = await newMember(failing, 'ci-tit-ko', 'owner');
    const ok = await newMember(fine, 'ci-tit-ok', 'owner');

    const boss = fakeBoss(ko.email);
    const { result: failure, logged } = await captureConsole(() =>
      runShopsCloseInactive({ boss }).then(
        () => null,
        (error: unknown) => error,
      ),
    );
    expect(failure, 'il lavoro fallisce alla fine').toBeInstanceOf(Error);
    expect(emailsTo(boss, [ok.email])).toEqual([
      {
        to: ok.email,
        template: 'shop-inactivity-warning',
        data: expect.objectContaining({ shopName: fine.name }),
      },
    ]);
    expect(recent((await shopRow(failing)).trial_inactivity_warned_at), 'l’avviso resta prenotato').toBe(true);

    const texts = [String((failure as Error).message), ...logged.all];
    for (const value of [ko.email, failing.id, failing.name, failing.subdomain, ok.email, fine.id, fine.subdomain]) {
      for (const text of texts) expect(text, 'nessun valore nel messaggio né nel log').not.toContain(value);
    }

    const again = fakeBoss();
    await shopsCloseInactiveJob({ boss: again });
    expect(emailsTo(again, [ko.email, ok.email])).toEqual([]);
  });
});

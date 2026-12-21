import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDb, getPool } from '@/server/db/client';
import { sendTrialReminders } from '@/server/jobs/trial-reminders';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  type TestMembershipRole,
  type TestShop,
} from '../../fixtures/shops';

// La prenotazione dei promemoria delle prove e il lavoro modules.trialReminders (04 MOD-008, MOD-009; 02
// trials_ending; 05 §Lavori periodici; 00 §5; MOD-T02, note (2), (4) e (6) del piano). Tutte le chiamate a
// trials_ending dei test stanno in questo file: la funzione prenota le prove di **tutti** i negozi, e i file di test
// girano in parallelo sullo stesso database (che è anche quello di sviluppo). Per questo ogni test scrive le sue righe
// subito prima di chiamarla (i test di un file girano in fila) e controlla solo le righe dei propri negozi. Il tempo si
// sposta scrivendo con il proprietario righe con ends_at già vicino (00 §5), mai con un orologio finto.
// trials_ending(p_days), di app_worker (W): un solo UPDATE … SET trial_reminder_sent_at = now() … WHERE
// trial_reminder_sent_at IS NULL … RETURNING (shop_id, module_code, ends_at) sulle prove (source = 'trial') con
// now() < ends_at <= now() + p_days giorni, dei negozi non closed, esclusi gli is_test con purge_requested_at;
// p_days nullo o minore di 1 rifiutato con 22023. Il lavoro vero (sendTrialReminders) gira con il pool del processo,
// che in questo progetto è app_worker, e accoda con una pg-boss finta un'email trial-ending per ciascun titolare attivo.

const owner = () => rolePool('owner');
const shops: TestShop[] = [];
const users: TestUser[] = [];
const pools: Pool[] = [];

async function newShop(label: string, options: { status?: 'trial' | 'closed' } = {}): Promise<TestShop> {
  const shop = await createTestShop(owner(), label, options);
  shops.push(shop);
  return shop;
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

interface RowOptions {
  source?: 'trial' | 'gift' | 'plan' | 'purchase';
  /** Già prenotata: trial_reminder_sent_at impostato. */
  reminded?: boolean;
  /** starts_at = now() + `startsIn` (un intervallo SQL); predefinito 11 giorni fa. */
  startsIn?: string;
}

/**
 * Una riga di shop_modules scritta dal proprietario; ends_at = now() + `endsIn` (un intervallo SQL, anche negativo),
 * oppure nessuna fine con null. Le righe plan e purchase hanno l'id di una voce Stripe di prova (vincolo
 * shop_modules_stripe_item_check).
 */
async function insertRow(
  shop: TestShop,
  module: string,
  endsIn: string | null,
  options: RowOptions = {},
): Promise<void> {
  await owner().query(
    `INSERT INTO public.shop_modules (shop_id, module_code, source, stripe_subscription_item_id, starts_at, ends_at,
                                      trial_reminder_sent_at, created_by)
     VALUES ($1::uuid, $2, $3::text, CASE WHEN $3::text IN ('plan', 'purchase') THEN 'si_prova_mod_t02' END,
             now() + $6::interval, now() + $4::interval,
             CASE WHEN $5::boolean THEN now() - interval '1 day' END, 'utente-di-prova')`,
    [shop.id, module, options.source ?? 'trial', endsIn, options.reminded ?? false, options.startsIn ?? '-11 days'],
  );
}

interface EndingRow {
  shop_id: string;
  module_code: string;
  ends_at: Date;
}

/** trials_ending(p_days) come app_worker; restituisce le righe prenotate. */
async function trialsEnding(days: number | null, pool: Pool = rolePool('worker')): Promise<EndingRow[]> {
  const result = await pool.query<EndingRow>(
    'SELECT shop_id::text AS shop_id, module_code, ends_at FROM public.trials_ending($1)',
    [days],
  );
  return result.rows;
}

/** Le righe prenotate dei negozi dati, come «sottodominio modulo», in ordine. */
function ownRows(rows: readonly EndingRow[], ...of: TestShop[]): string[] {
  return rows
    .flatMap((row) => {
      const shop = of.find((candidate) => candidate.id === row.shop_id);
      return shop === undefined ? [] : [`${shop.subdomain} ${row.module_code}`];
    })
    .sort();
}

/** trial_reminder_sent_at delle righe del negozio, per modulo e origine. */
async function remindersOf(shop: TestShop): Promise<Record<string, Date | null>> {
  const result = await owner().query<{ key: string; sent: Date | null }>(
    `SELECT module_code || ' ' || source AS key, trial_reminder_sent_at AS sent
       FROM public.shop_modules WHERE shop_id = $1::uuid`,
    [shop.id],
  );
  return Object.fromEntries(result.rows.map((row) => [row.key, row.sent]));
}

/** Il codice SQLSTATE dell'errore di `run`, oppure `ok`. */
async function codeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'ok';
  } catch (error) {
    return String((error as { code?: string }).code);
  }
}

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

/** Le email accodate verso gli indirizzi dati (il lavoro elabora anche le prove di altri file o di prove interrotte). */
function emailsTo(boss: ReturnType<typeof fakeBoss>, addresses: readonly string[]): QueuedEmail[] {
  return boss.send.mock.calls
    .filter(([name]) => name === 'email.send')
    .map(([, data]) => data as QueuedEmail)
    .filter((email) => addresses.includes(email.to))
    .sort((a, b) => a.to.localeCompare(b.to));
}

beforeAll(async () => {
  const result = await getPool().query<{ current_user: string }>('SELECT current_user');
  expect(result.rows[0]?.current_user, 'il lavoro usa il pool del worker').toBe('app_worker');
});

afterAll(async () => {
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await deleteTestUsers(
    owner(),
    users.map((user) => user.id),
  );
  await Promise.all(pools.map((pool) => pool.end()));
  await closeDb();
  await closeRolePools();
});

describe('trials_ending', () => {
  it('MOD-009 MOD-008: trials_ending è eseguibile da app_worker e non da app_user (42501), che non prenota nulla', async () => {
    const shop = await newShop('te-ruoli');
    await insertRow(shop, 'cassa', '2 days');
    expect(await codeOf(() => trialsEnding(3, rolePool('app')))).toBe('42501');
    expect(await remindersOf(shop)).toEqual({ 'cassa trial': null });
    expect(ownRows(await trialsEnding(3), shop)).toEqual([`${shop.subdomain} cassa`]);
  });

  it('MOD-009 MOD-008: app_worker non scrive trial_reminder_sent_at direttamente, nemmeno con il contesto del negozio (42501), mentre trials_ending lo scrive', async () => {
    const shop = await newShop('te-diretto');
    await insertRow(shop, 'sospesi', '2 days');
    const client = await rolePool('worker').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.shop_id', $1, true)", [shop.id]);
      expect(
        await codeOf(() =>
          client.query('UPDATE public.shop_modules SET trial_reminder_sent_at = now() WHERE shop_id = $1::uuid', [
            shop.id,
          ]),
        ),
      ).toBe('42501');
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    expect(await remindersOf(shop)).toEqual({ 'sospesi trial': null });
    await trialsEnding(3);
    expect((await remindersOf(shop))['sospesi trial']).toBeInstanceOf(Date);
  });

  it('MOD-008: trials_ending(3) restituisce una volta sola la prova che finisce entro 3 giorni, con negozio, modulo e fine, e la prenota con trial_reminder_sent_at = now(); la seconda chiamata non la restituisce', async () => {
    const shop = await newShop('te-una-volta');
    await insertRow(shop, 'magazzino', '2 days');
    const { rows } = await owner().query<{ ends_at: Date }>(
      'SELECT ends_at FROM public.shop_modules WHERE shop_id = $1::uuid',
      [shop.id],
    );
    const endsAt = rows[0]?.ends_at;

    const before = Date.now();
    const first = (await trialsEnding(3)).filter((row) => row.shop_id === shop.id);
    expect(first).toEqual([{ shop_id: shop.id, module_code: 'magazzino', ends_at: endsAt }]);
    const sent = (await remindersOf(shop))['magazzino trial'];
    expect(sent).toBeInstanceOf(Date);
    // now() del database, entro qualche secondo dall'orologio del test.
    expect(Math.abs((sent as Date).getTime() - before)).toBeLessThan(60_000);

    expect(ownRows(await trialsEnding(3), shop)).toEqual([]);
    expect((await remindersOf(shop))['magazzino trial']).toEqual(sent);
  });

  it('MOD-008: trials_ending(3) prende solo le prove non prenotate che finiscono fra adesso e 3 giorni: non le più lontane, non le già finite, non gli omaggi, non quelle già prenotate', async () => {
    const shop = await newShop('te-finestra');
    await insertRow(shop, 'sito', '2 days 23 hours');
    await insertRow(shop, 'vetrina', '3 days 1 hour');
    await insertRow(shop, 'sospesi', '5 days');
    await insertRow(shop, 'magazzino', '-1 hour');
    await insertRow(shop, 'whatsapp', '2 days', { source: 'gift' });
    await insertRow(shop, 'report', '2 days', { reminded: true });
    const remindedBefore = (await remindersOf(shop))['report trial'];

    expect(ownRows(await trialsEnding(3), shop)).toEqual([`${shop.subdomain} sito`]);
    const after = await remindersOf(shop);
    expect(after['sito trial']).toBeInstanceOf(Date);
    for (const key of ['vetrina trial', 'sospesi trial', 'magazzino trial', 'whatsapp gift']) {
      expect(after[key], key).toBeNull();
    }
    expect(after['report trial'], 'la prenotazione già fatta non cambia').toEqual(remindedBefore);
  });

  it('MOD-008: trials_ending esclude le prove dei negozi closed e dei negozi is_test con purge_requested_at, non quelle di un negozio is_test senza purge_requested_at', async () => {
    const closed = await newShop('te-chiuso', { status: 'closed' });
    const purging = await newShop('te-purge');
    const collaudo = await newShop('te-collaudo');
    await owner().query('UPDATE public.shops SET is_test = true, purge_requested_at = now() WHERE id = $1::uuid', [
      purging.id,
    ]);
    await owner().query('UPDATE public.shops SET is_test = true WHERE id = $1::uuid', [collaudo.id]);
    for (const shop of [closed, purging, collaudo]) await insertRow(shop, 'cassa', '2 days');

    expect(ownRows(await trialsEnding(3), closed, purging, collaudo)).toEqual([`${collaudo.subdomain} cassa`]);
    expect(await remindersOf(closed)).toEqual({ 'cassa trial': null });
    expect(await remindersOf(purging)).toEqual({ 'cassa trial': null });
  });

  // Dalla revisione di MOD-T02 (nota (2) del piano, dopo TORNA AL PIANO): una prova coperta alla sua fine da un'altra
  // riga dello stesso modulo (plan, purchase o gift che comincia entro la fine della prova e non finisce prima) non si
  // prenota, perché il modulo resta attivo e il promemoria direbbe il falso; resta non prenotata, così se la copertura
  // sparisce prima della fine il giro successivo la prende.
  it('MOD-008: trials_ending non prenota la prova coperta alla sua fine da un acquisto, da un piano che comincia prima della fine o da un omaggio senza fine dello stesso modulo; prenota quella coperta da un acquisto che finisce prima, da un omaggio che comincia dopo o da un altro modulo', async () => {
    const shop = await newShop('te-coperte');
    // Coperte: nessuna prenotazione.
    await insertRow(shop, 'cassa', '2 days');
    await insertRow(shop, 'cassa', null, { source: 'purchase', startsIn: '-1 day' });
    await insertRow(shop, 'report', '2 days');
    await insertRow(shop, 'report', null, { source: 'plan', startsIn: '1 day' });
    await insertRow(shop, 'sospesi', '2 days');
    await insertRow(shop, 'sospesi', null, { source: 'gift', startsIn: '-1 day' });
    // Non coperte: prenotate.
    await insertRow(shop, 'magazzino', '2 days');
    await insertRow(shop, 'magazzino', '1 day', { source: 'purchase', startsIn: '-1 day' });
    await insertRow(shop, 'sito', '2 days');
    await insertRow(shop, 'sito', null, { source: 'gift', startsIn: '3 days' });
    await insertRow(shop, 'vetrina', '2 days');
    await insertRow(shop, 'whatsapp', null, { source: 'purchase', startsIn: '-1 day' });

    expect(ownRows(await trialsEnding(3), shop)).toEqual(
      ['magazzino', 'sito', 'vetrina'].map((module) => `${shop.subdomain} ${module}`),
    );
    const after = await remindersOf(shop);
    for (const key of ['cassa trial', 'report trial', 'sospesi trial']) expect(after[key], key).toBeNull();
    for (const key of ['magazzino trial', 'sito trial', 'vetrina trial']) {
      expect(after[key], key).toBeInstanceOf(Date);
    }
    // Le righe che coprono non si toccano mai.
    for (const key of ['cassa purchase', 'report plan', 'sospesi gift', 'magazzino purchase', 'whatsapp purchase']) {
      expect(after[key], key).toBeNull();
    }
  });

  it('MOD-008: una prova esclusa perché coperta si prenota al giro successivo se la copertura finisce prima della prova (acquisto annullato)', async () => {
    const shop = await newShop('te-annullo');
    await insertRow(shop, 'fatture', '2 days');
    await insertRow(shop, 'fatture', null, { source: 'purchase', startsIn: '-1 day' });
    expect(ownRows(await trialsEnding(3), shop)).toEqual([]);

    // L'acquisto finisce adesso (come lo chiuderebbe billing_sync_modules), prima della fine della prova.
    await owner().query(
      `UPDATE public.shop_modules SET ends_at = now() WHERE shop_id = $1::uuid AND source = 'purchase'`,
      [shop.id],
    );
    expect(ownRows(await trialsEnding(3), shop)).toEqual([`${shop.subdomain} fatture`]);
  });

  it('MOD-008: p_days nullo, zero o negativo è rifiutato con 22023, senza prenotare nulla', async () => {
    const shop = await newShop('te-giorni');
    await insertRow(shop, 'fatture', '1 hour');
    for (const days of [null, 0, -1]) {
      expect(await codeOf(() => trialsEnding(days)), String(days)).toBe('22023');
    }
    expect(await remindersOf(shop)).toEqual({ 'fatture trial': null });
    expect(ownRows(await trialsEnding(1), shop)).toEqual([`${shop.subdomain} fatture`]);
  });

  it('MOD-008: fra 10 chiamate simultanee da connessioni diverse una sola riceve la prova', async () => {
    const shop = await newShop('te-gara');
    await insertRow(shop, 'operatori_extra', '2 days');
    const pool = new Pool({ connectionString: testDatabaseUrl('worker'), max: 10 });
    pool.on('error', () => undefined);
    pools.push(pool);
    const results = await Promise.all(Array.from({ length: 10 }, () => trialsEnding(3, pool)));
    const receivers = results.filter((rows) => rows.some((row) => row.shop_id === shop.id));
    expect(receivers).toHaveLength(1);
  });
});

describe('lavoro modules.trialReminders', () => {
  it('MOD-008: il lavoro, come app_worker, accoda un’email trial-ending per ciascun titolare attivo del negozio, nessuna a membri non titolari o disattivati, con negozio, modulo, fine della prova e link alla pagina Abbonamento', async () => {
    const shop = await newShop('te-lavoro');
    const anna = await newMember(shop, 'tit-anna', 'owner');
    const bruno = await newMember(shop, 'tit-bruno', 'owner');
    const spento = await newMember(shop, 'tit-spento', 'owner', { active: false });
    const resp = await newMember(shop, 'resp', 'manager');
    const cont = await newMember(shop, 'cont', 'accountant');
    await insertRow(shop, 'magazzino', '2 days');
    const { rows } = await owner().query<{ ends_at: Date }>(
      'SELECT ends_at FROM public.shop_modules WHERE shop_id = $1::uuid',
      [shop.id],
    );
    const endsAt = (rows[0]?.ends_at as Date).toISOString();

    const boss = fakeBoss();
    const result = await sendTrialReminders({ boss });
    expect(result.trials).toBeGreaterThanOrEqual(1);
    expect(result.emails).toBeGreaterThanOrEqual(2);

    const everyone = [anna, bruno, spento, resp, cont].map((user) => user.email);
    const data = {
      shopName: shop.name,
      moduleName: 'Magazzino AI',
      endsAt,
      billingUrl: `http://app.localhost:3000/n/${shop.subdomain}/abbonamento`,
    };
    expect(emailsTo(boss, everyone)).toEqual(
      [anna, bruno]
        .map((user) => ({ to: user.email, template: 'trial-ending', data }))
        .sort((a, b) => a.to.localeCompare(b.to)),
    );
    for (const [name, , options] of boss.send.mock.calls) {
      expect(name).toBe('email.send');
      expect(options).toEqual({ deleteAfterSeconds: 3600 });
    }
    expect((await remindersOf(shop))['magazzino trial']).toBeInstanceOf(Date);

    // Al secondo giro la prova è già prenotata: nessuna email.
    const again = fakeBoss();
    await sendTrialReminders({ boss: again });
    expect(emailsTo(again, everyone)).toEqual([]);
  });

  it('MOD-008: un negozio con la prova che finisce ma senza titolari attivi non riceve email, e la prova resta prenotata', async () => {
    const shop = await newShop('te-senza');
    const resp = await newMember(shop, 'solo-resp', 'manager');
    await insertRow(shop, 'cassa', '2 days');
    const boss = fakeBoss();
    await sendTrialReminders({ boss });
    expect(emailsTo(boss, [resp.email])).toEqual([]);
    expect((await remindersOf(shop))['cassa trial']).toBeInstanceOf(Date);
  });
});

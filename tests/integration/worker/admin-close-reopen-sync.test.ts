import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BillingSyncDeps, runBillingSync } from '@/server/billing/sync';
import { closeDb } from '@/server/db/client';
import { nominateAdmin } from '../../fixtures/admin';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { createTestShop, deleteTestShops, shopAudit, type TestShop } from '../../fixtures/shops';
import { FakeStripe } from '../../fixtures/stripe-fake';

// La chiusura e la riapertura dal pannello viste dalla sincronizzazione con Stripe (07 ADM-012; 05 §Lavoro
// `billing.sync`, righe 2 e 2b della tabella degli stati, BIL-013; 02 §Funzioni di piattaforma, righe di
// admin_close_shop, admin_reopen_shop e shops_to_purge; ADM-T03, nota (5) del piano e nota (c) della fase test).
// Il pannello annulla l'abbonamento su Stripe (qui la subscriptions.cancel del client finto, come la chiamerebbe
// closeShopFromPanel), poi chiama admin_close_shop dentro withShop({ shopId, userId: adminId, actor: 'admin' }) (qui
// app_user con il contesto del negozio e un amministratore nominato), poi accoda billing.sync { customerId, force: true }
// (qui runBillingSync con il pool del processo, app_worker, il client Stripe finto di tests/fixtures/stripe-fake.ts e
// una pg-boss finta). Il contratto:
// - admin_close_shop chiude qualunque sia lo stato dell'abbonamento, con closed_at e la riga shop_closed_by_admin
//   (attore admin, l'amministratore, after con il motivo); la sincronizzazione forzata dopo trova l'abbonamento
//   canceled, lo scrive in subscriptions (stripe_status canceled) e non cambia il negozio closed: nessun secondo
//   annullamento, nessun avviso, nessuna riga billing_state_changed, closed_at invariato;
// - admin_reopen_shop riporta a trial con reopened_at = now() e closed_at nullo, e azzera grace_started_at,
//   suspended_at, failure_reminder_sent_at, trial_inactivity_warned_at e purge_notice_sent_at, anche per un negozio
//   chiuso da suspended o da payment_failed; la riga shop_reopened (attore admin). La sincronizzazione forzata dopo,
//   con l'abbonamento canceled terminato prima di reopened_at, lascia trial (riga 2b) e non riscrive quelle colonne;
//   un nuovo abbonamento dopo la riapertura porta ad active e, annullato dopo la riapertura (ended_at più recente di
//   reopened_at), richiude il negozio (riga 2, billing_state_changed con after { status: closed, row: '2' });
// - un negozio closed che ha già ricevuto l'avviso a −3 giorni da shops_to_purge(3), riaperto e chiuso di nuovo,
//   riceve di nuovo l'avviso: shops_to_purge prenota gli avvisi di **tutti** i negozi del database, quindi questa prova
//   (come quelle di BIL-T09) sta in una sola transazione del proprietario che si annulla sempre: il proprietario è anche
//   il proprietario delle funzioni, e nella transazione imposta il contesto dell'amministratore per le due admin_*.
// Il tempo si sposta retrodatando con il proprietario (00 §5): l'ended_at degli abbonamenti finti si scrive un minuto
// (o due ore) prima, reopened_at si retrodata di un'ora, closed_at va alle 12:00 di Roma di 29 giorni fa. Negozi,
// clienti e abbonamenti portano un suffisso casuale di questo file e si cancellano alla fine. In fase test
// admin_close_shop e admin_reopen_shop non esistono: le prove falliscono con 42883.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const ADMIN_ALERTS = `avvisi-adm-t03-${RUN}@prove.invalid`;
const DAY_MS = 24 * 60 * 60 * 1000;
const REASON = 'Chiusura chiesta dal titolare (prova ADM-T03)';
const shops: TestShop[] = [];
const users: TestUser[] = [];
let admin: TestUser;
let counter = 0;

beforeAll(async () => {
  admin = await createTestUser(owner(), 'adm-t03-cr');
  users.push(admin);
  await nominateAdmin(owner(), admin.id);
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
  await closeRolePools();
  await closeDb();
});

const seconds = (date: Date) => Math.floor(date.getTime() / 1000);
const ago = (ms: number) => new Date(Date.now() - ms);

/** La pg-boss finta: raccoglie gli invii. */
function fakeBoss() {
  const sent: { name: string; data: Record<string, unknown> }[] = [];
  return {
    sent,
    send: async (name: string, data: object) => {
      sent.push({ name, data: data as Record<string, unknown> });
      return `job-${sent.length}`;
    },
  };
}

type Boss = ReturnType<typeof fakeBoss>;

/** I tipi degli avvisi ad ADMIN_ALERT_EMAIL accodati (email.send con il modello billing-alert). */
function alerts(boss: Boss): string[] {
  return boss.sent
    .filter((job) => job.name === 'email.send' && job.data.template === 'billing-alert')
    .map((job) => String((job.data.data as { kind: string }).kind));
}

interface Scenario {
  shop: TestShop;
  customerId: string;
  subscriptionId: string;
  stripe: FakeStripe;
  boss: Boss;
  /** billing.sync { customerId, force: true }, come lo accoda il pannello. */
  sync(): ReturnType<typeof runBillingSync>;
}

/**
 * Un negozio con il suo cliente Stripe (riga di subscriptions) e un abbonamento sul piano bottega nello stato dato
 * (predefinito active), creato 20 giorni fa; il cliente su Stripe ha metadata.shop_id del negozio.
 */
async function scenario(tag: string, status = 'active'): Promise<Scenario> {
  counter += 1;
  const shop = await createTestShop(owner(), `cr-${counter}`);
  shops.push(shop);
  const customerId = `cus_admt03_cr_${RUN}_${tag}`;
  const subscriptionId = `sub_admt03_cr_${RUN}_${tag}`;
  await owner().query('INSERT INTO public.subscriptions (shop_id, stripe_customer_id) VALUES ($1::uuid, $2)', [
    shop.id,
    customerId,
  ]);
  const stripe = new FakeStripe();
  stripe.addCustomer(customerId, shop.id);
  stripe.addSubscription({
    id: subscriptionId,
    customer: customerId,
    status,
    created: ago(20 * DAY_MS),
    items: [{ id: `si_${tag}_plan`, product: 'prod_bottega', metadataCode: 'bottega' }],
  });
  const boss = fakeBoss();
  const deps: BillingSyncDeps = { stripe, boss, adminAlertEmail: ADMIN_ALERTS };
  return {
    shop,
    customerId,
    subscriptionId,
    stripe,
    boss,
    sync: () => runBillingSync(deps, { customerId, force: true }),
  };
}

/**
 * L'annullamento del pannello su Stripe (subscriptions.cancel del client finto), terminato `endedAgoMs` fa: il tempo
 * si sposta all'indietro, così ended_at precede di sicuro le scritture del database che seguono.
 */
async function cancelOnStripe(s: Scenario, subscriptionId = s.subscriptionId, endedAgoMs = 60_000): Promise<void> {
  await s.stripe.subscriptions.cancel(subscriptionId);
  const canceled = s.stripe.subscriptionsById.get(subscriptionId)!;
  s.stripe.subscriptionsById.set(subscriptionId, { ...canceled, ended_at: seconds(ago(endedAgoMs)) });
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

const adminClose = (shop: TestShop, reason = REASON) =>
  asAdmin(shop, 'SELECT public.admin_close_shop($1::uuid, $2::text)', [shop.id, reason]);
const adminReopen = (shop: TestShop) => asAdmin(shop, 'SELECT public.admin_reopen_shop($1::uuid)', [shop.id]);

interface ShopState {
  status: string;
  closed_at: Date | null;
  reopened_at: Date | null;
  grace_started_at: Date | null;
  suspended_at: Date | null;
  failure_reminder_sent_at: Date | null;
  trial_inactivity_warned_at: Date | null;
  purge_notice_sent_at: Date | null;
}

async function shopState(shopId: string): Promise<ShopState> {
  const result = await owner().query<ShopState>(
    `SELECT status, closed_at, reopened_at, grace_started_at, suspended_at, failure_reminder_sent_at,
            trial_inactivity_warned_at, purge_notice_sent_at
       FROM public.shops WHERE id = $1::uuid`,
    [shopId],
  );
  return result.rows[0]!;
}

async function subscriptionOf(shopId: string) {
  const result = await owner().query<{ stripe_subscription_id: string | null; stripe_status: string | null }>(
    'SELECT stripe_subscription_id, stripe_status FROM public.subscriptions WHERE shop_id = $1::uuid',
    [shopId],
  );
  return result.rows[0]!;
}

async function auditActions(shop: TestShop): Promise<string[]> {
  return (await shopAudit(owner(), shop.id)).map((row) => row.action);
}

/** Vero se la data è entro 5 minuti dall'orologio del test. */
function recent(date: Date | null): boolean {
  return date !== null && Math.abs(date.getTime() - Date.now()) < 5 * 60_000;
}

const RESET_COLUMNS = {
  closed_at: null,
  grace_started_at: null,
  suspended_at: null,
  failure_reminder_sent_at: null,
  trial_inactivity_warned_at: null,
  purge_notice_sent_at: null,
};

describe('chiusura dal pannello e billing.sync (ADM-012)', () => {
  it('ADM-012: un negozio active chiuso dal pannello (subscriptions.cancel, poi admin_close_shop) resta closed dopo il billing.sync forzato, con stripe_status canceled e closed_at invariato, senza un secondo annullamento, avvisi né billing_state_changed; il registro ha shop_closed_by_admin con l’amministratore e il motivo', async () => {
    const s = await scenario('chiudi');
    expect(await s.sync()).toMatchObject({ outcome: 'synced', shopId: s.shop.id, state: 'active' });

    await cancelOnStripe(s);
    await adminClose(s.shop);
    const closed = await shopState(s.shop.id);
    expect(closed.status).toBe('closed');
    expect(recent(closed.closed_at), 'closed_at adesso').toBe(true);

    expect(await s.sync()).toMatchObject({ outcome: 'synced', shopId: s.shop.id, state: 'closed' });
    expect(await shopState(s.shop.id)).toMatchObject({ status: 'closed', closed_at: closed.closed_at });
    expect(await subscriptionOf(s.shop.id)).toEqual({
      stripe_subscription_id: s.subscriptionId,
      stripe_status: 'canceled',
    });
    expect(s.stripe.callsTo('subscriptions.cancel'), 'solo l’annullamento del pannello').toEqual([
      `subscriptions.cancel:${s.subscriptionId}`,
    ]);
    expect(alerts(s.boss)).toEqual([]);
    expect(await auditActions(s.shop)).toEqual(['billing_state_changed', 'shop_closed_by_admin']);
    expect(await shopAudit(owner(), s.shop.id, ['shop_closed_by_admin'])).toEqual([
      expect.objectContaining({
        actor_type: 'admin',
        actor_user_id: admin.id,
        object_type: 'shop',
        after: expect.objectContaining({ reason: REASON }),
      }),
    ]);
  });

  it('ADM-012: il negozio chiuso dal pannello e riaperto con admin_reopen_shop (trial, reopened_at adesso, closed_at nullo, riga shop_reopened dell’amministratore) resta trial al billing.sync forzato successivo, perché l’abbonamento canceled è terminato prima di reopened_at (riga 2b)', async () => {
    const s = await scenario('riapri');
    await s.sync();
    await cancelOnStripe(s);
    await adminClose(s.shop);
    await s.sync();
    expect((await shopState(s.shop.id)).status).toBe('closed');

    await adminReopen(s.shop);
    const reopened = await shopState(s.shop.id);
    expect(reopened).toMatchObject({ status: 'trial', closed_at: null });
    expect(recent(reopened.reopened_at), 'reopened_at adesso').toBe(true);
    expect(await shopAudit(owner(), s.shop.id, ['shop_reopened'])).toEqual([
      expect.objectContaining({ actor_type: 'admin', actor_user_id: admin.id, object_type: 'shop' }),
    ]);

    expect(await s.sync()).toMatchObject({ outcome: 'synced', state: 'trial' });
    expect(await shopState(s.shop.id)).toMatchObject({
      status: 'trial',
      closed_at: null,
      reopened_at: reopened.reopened_at,
    });
    expect((await subscriptionOf(s.shop.id)).stripe_status).toBe('canceled');
    expect(await auditActions(s.shop)).toEqual(['billing_state_changed', 'shop_closed_by_admin', 'shop_reopened']);
  });

  it('ADM-012: dopo la riapertura un nuovo abbonamento porta il negozio ad active e, annullato dopo la riapertura (ended_at più recente di reopened_at), lo richiude: closed con closed_at e billing_state_changed della riga 2', async () => {
    const s = await scenario('richiudi');
    await s.sync();
    // Il vecchio abbonamento è terminato due ore fa, la riapertura (retrodatata) è di un'ora fa.
    await cancelOnStripe(s, s.subscriptionId, 2 * 60 * 60 * 1000);
    await adminClose(s.shop);
    await s.sync();
    await adminReopen(s.shop);
    await owner().query("UPDATE public.shops SET reopened_at = now() - interval '1 hour' WHERE id = $1::uuid", [
      s.shop.id,
    ]);
    expect(await s.sync()).toMatchObject({ state: 'trial' });

    const renewed = `sub_admt03_cr_${RUN}_nuovo`;
    s.stripe.addSubscription({
      id: renewed,
      customer: s.customerId,
      status: 'active',
      created: ago(30 * 60 * 1000),
      items: [{ id: 'si_nuovo_plan', product: 'prod_bottega', metadataCode: 'bottega' }],
    });
    expect(await s.sync()).toMatchObject({ state: 'active' });
    expect(await subscriptionOf(s.shop.id)).toEqual({ stripe_subscription_id: renewed, stripe_status: 'active' });

    // Annullato adesso: ended_at è più recente della riapertura.
    await s.stripe.subscriptions.cancel(renewed);
    expect(await s.sync()).toMatchObject({ state: 'closed' });
    const state = await shopState(s.shop.id);
    expect(state.status).toBe('closed');
    expect(recent(state.closed_at), 'closed_at della nuova chiusura').toBe(true);
    const changes = await shopAudit(owner(), s.shop.id, ['billing_state_changed']);
    expect(changes.at(-1)).toMatchObject({ actor_type: 'system', after: { status: 'closed', row: '2' } });
  });

  it.each([
    ['suspended', 'unpaid'],
    ['payment_failed', 'past_due'],
  ] as const)(
    'ADM-012: la riapertura di un negozio chiuso dal pannello mentre era %s azzera grace_started_at, suspended_at, failure_reminder_sent_at, trial_inactivity_warned_at e purge_notice_sent_at, e il billing.sync forzato successivo lo lascia trial senza riscriverle',
    async (status, stripeStatus) => {
      const s = await scenario(`da-${status}`, stripeStatus);
      expect(await s.sync()).toMatchObject({ state: status });
      // Le date di una tolleranza lunga, di un promemoria e di un avviso di inattività già inviati (00 §5).
      await owner().query(
        `UPDATE public.shops
            SET grace_started_at = now() - interval '20 days',
                suspended_at = CASE WHEN status = 'suspended' THEN now() - interval '6 days' END,
                failure_reminder_sent_at = now() - interval '13 days',
                trial_inactivity_warned_at = now() - interval '3 days'
          WHERE id = $1::uuid`,
        [s.shop.id],
      );
      await cancelOnStripe(s);
      await adminClose(s.shop);
      await s.sync();
      // L'avviso a −3 giorni della cancellazione già prenotato (shops_to_purge), come per un negozio chiuso da tempo.
      await owner().query(
        "UPDATE public.shops SET purge_notice_sent_at = now() - interval '1 day' WHERE id = $1::uuid",
        [s.shop.id],
      );
      const closed = await shopState(s.shop.id);
      expect(closed.status).toBe('closed');
      expect(closed.grace_started_at).not.toBeNull();
      expect(closed.failure_reminder_sent_at).not.toBeNull();
      expect(closed.purge_notice_sent_at).not.toBeNull();

      await adminReopen(s.shop);
      expect(await shopState(s.shop.id)).toMatchObject({ status: 'trial', ...RESET_COLUMNS });
      expect(await s.sync()).toMatchObject({ state: 'trial' });
      expect(await shopState(s.shop.id)).toMatchObject({ status: 'trial', ...RESET_COLUMNS });
    },
  );
});

describe('avviso a −3 giorni dopo riapertura e nuova chiusura (ADM-012, BIL-013)', () => {
  interface PurgeRow {
    shop_id: string;
    notify: boolean;
    purge_on: string;
  }

  /** shops_to_purge(3) nella transazione data, con purge_on come testo AAAA-MM-GG. */
  async function shopsToPurge(client: PoolClient): Promise<PurgeRow[]> {
    const result = await client.query<PurgeRow>(
      `SELECT shop_id::text AS shop_id, notify, to_char(purge_on, 'YYYY-MM-DD') AS purge_on
         FROM public.shops_to_purge(3)`,
    );
    return result.rows;
  }

  async function noticeOf(client: PoolClient, shopId: string): Promise<Date | null> {
    const result = await client.query<{ notice: Date | null }>(
      'SELECT purge_notice_sent_at AS notice FROM public.shops WHERE id = $1::uuid',
      [shopId],
    );
    return result.rows[0]!.notice;
  }

  it('ADM-012 BIL-013: un negozio closed che ha già ricevuto l’avviso a −3 giorni da shops_to_purge, riaperto con admin_reopen_shop (che azzera purge_notice_sent_at) e chiuso di nuovo con admin_close_shop, è prenotato di nuovo da shops_to_purge(3) con notify vero (in una transazione del proprietario che si annulla sempre)', async () => {
    counter += 1;
    const shop = await createTestShop(owner(), `cr-${counter}`);
    shops.push(shop);
    // Chiuso il giorno G = oggi − 29 alle 12:00 di Roma: l'avviso si prenota da G + 28, la cancellazione non prima di
    // G + 31 (conservazione di 30 giorni), e il negozio è ancora riapribile.
    const closedAt = `((((now() AT TIME ZONE 'Europe/Rome')::date - 29) + time '12:00') AT TIME ZONE 'Europe/Rome')`;
    const client = await owner().connect();
    try {
      await client.query('BEGIN');
      const expectedPurgeOn = (
        await client.query<{ day: string }>(
          `SELECT to_char((now() AT TIME ZONE 'Europe/Rome')::date + 3, 'YYYY-MM-DD') AS day`,
        )
      ).rows[0]!.day;
      await client.query(
        `UPDATE public.shops SET status = 'closed', closed_at = ${closedAt}, status_changed_at = now()
          WHERE id = $1::uuid`,
        [shop.id],
      );
      const own = (rows: PurgeRow[]) => rows.filter((row) => row.shop_id === shop.id);

      expect(own(await shopsToPurge(client)), 'primo avviso').toEqual([
        { shop_id: shop.id, notify: true, purge_on: expectedPurgeOn },
      ]);
      expect(await noticeOf(client, shop.id)).not.toBeNull();
      expect(own(await shopsToPurge(client)), 'l’avviso parte una volta sola').toEqual([]);

      await client.query("SELECT set_config('app.shop_id', $1, true), set_config('app.user_id', $2, true)", [
        shop.id,
        admin.id,
      ]);
      await client.query('SELECT public.admin_reopen_shop($1::uuid)', [shop.id]);
      expect(await noticeOf(client, shop.id), 'la riapertura azzera l’avviso').toBeNull();
      await client.query('SELECT public.admin_close_shop($1::uuid, $2::text)', [shop.id, REASON]);
      await client.query(`UPDATE public.shops SET closed_at = ${closedAt} WHERE id = $1::uuid`, [shop.id]);

      expect(own(await shopsToPurge(client)), 'nuovo avviso dopo la nuova chiusura').toEqual([
        { shop_id: shop.id, notify: true, purge_on: expectedPurgeOn },
      ]);
      expect(await noticeOf(client, shop.id)).not.toBeNull();
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });
});

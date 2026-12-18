import { afterAll, describe, expect, it } from 'vitest';
import { listShops } from '@/server/db/admin-panel';
import { closeDb } from '@/server/db/client';
import { nominateAdmin } from '../../fixtures/admin';
import { committed, setShopLifecycle, shopLifecycleOf } from '../../fixtures/admin-panel';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool } from '../../fixtures/db';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  lastActivityOf,
  setLastActivity,
  setMembership,
  shopAudit,
  type TestShop,
} from '../../fixtures/shops';

// L'ultima attività dei negozi per la chiusura dei negozi in prova inattivi (07 ADM-013 e ADM-012; 02, riga di
// shops_close_inactive_trials e riga di admin_reopen_shop; nota del piano di ADM-T03 (3)): l'ultima attività è
// GREATEST(created_at, last_activity_at, reopened_at). last_activity_at la scrive shop_touch_activity(shopId), chiamata
// da requireShopAccess dentro withUser, solo per un membro attivo del negozio e al massimo una volta al minuto;
// reopened_at la scrive solo admin_reopen_shop, che azzera anche trial_inactivity_warned_at, così un negozio riaperto
// dal pannello riparte con l'attività della riapertura anche se created_at e last_activity_at sono vecchi; l'elenco del
// pannello (listShops di src/server/db/admin-panel.ts) mostra come ultimo accesso la stessa GREATEST. shop_touch_activity
// esiste già (ACC-T05, provata anche in shop-functions.test.ts): qui le prove che ADM-T03 elenca per ADM-013 (membro
// non attivo, stesso minuto con 59 e 61 secondi). Le funzioni si chiamano da app_user con set_config(…, true) e COMMIT,
// come withUser e withShop. Le date si retrodatano con il proprietario (00 §5), al più di 40 giorni: i test del worker
// chiamano shops_close_inactive_trials sul database condiviso, che avvisa i negozi in prova inattivi da 53 giorni. In
// fase test admin_reopen_shop e il modulo src/server/db/admin-panel.ts non esistono: il file fallisce al caricamento.

const owner = () => rolePool('owner');
const app = () => rolePool('app');
const DAY_SECONDS = 86_400;
const users: TestUser[] = [];
const shops: TestShop[] = [];
let counter = 0;

afterAll(async () => {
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

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  users.push(user);
  return user;
}

async function newShop(status: 'trial' | 'closed' = 'trial'): Promise<TestShop> {
  counter += 1;
  const shop = await createTestShop(owner(), `adm3a-${counter}`, { status });
  shops.push(shop);
  return shop;
}

/** shop_touch_activity(shopId) da app_user con il solo utente nel contesto, come la chiama requireShopAccess. */
async function touchAs(userId: string, shopId: string): Promise<void> {
  await committed(app(), { userId }, (client) => client.query('SELECT public.shop_touch_activity($1::uuid)', [shopId]));
}

/** L'ora del database. */
async function databaseNow(): Promise<Date> {
  return (await owner().query<{ now: Date }>('SELECT now() AS now')).rows[0]!.now;
}

describe('shop_touch_activity (ADM-013)', () => {
  it('ADM-013 NEG-006: non scrive last_activity_at per chi non è membro del negozio né per un membro con la membership disattivata; per un membro attivo sì', async () => {
    const shop = await newShop();
    const stranger = await newUser('att-estraneo');
    const former = await newUser('att-ex');
    const member = await newUser('att-membro');
    await setMembership(owner(), await addShopMember(owner(), shop.id, former.id, 'manager'), { active: false });
    await addShopMember(owner(), shop.id, member.id, 'manager');

    await touchAs(stranger.id, shop.id);
    expect(await lastActivityOf(owner(), shop.id), 'non membro').toBeNull();
    await touchAs(former.id, shop.id);
    expect(await lastActivityOf(owner(), shop.id), 'membership disattivata').toBeNull();
    const before = await databaseNow();
    await touchAs(member.id, shop.id);
    const written = await lastActivityOf(owner(), shop.id);
    expect(written, 'membro attivo').not.toBeNull();
    expect(written!.getTime()).toBeGreaterThanOrEqual(before.getTime());
  });

  it('ADM-013: non scrive due volte nello stesso minuto: con last_activity_at di 59 secondi fa non la riscrive, con 61 secondi fa sì', async () => {
    const shop = await newShop();
    const titolare = await newUser('att-minuto');
    await addShopOwner(owner(), shop.id, titolare.id);

    await setLastActivity(owner(), shop.id, 59);
    const recent = await lastActivityOf(owner(), shop.id);
    await touchAs(titolare.id, shop.id);
    expect(await lastActivityOf(owner(), shop.id), '59 secondi fa: resta').toEqual(recent);

    await setLastActivity(owner(), shop.id, 61);
    const old = await lastActivityOf(owner(), shop.id);
    const before = await databaseNow();
    await touchAs(titolare.id, shop.id);
    const written = await lastActivityOf(owner(), shop.id);
    expect(written!.getTime(), '61 secondi fa: riscritta').toBeGreaterThan(old!.getTime());
    expect(written!.getTime()).toBeGreaterThanOrEqual(before.getTime());
  });
});

describe('riapertura e ultimo accesso (ADM-013, ADM-012)', () => {
  it('ADM-013 ADM-012 ADM-004: admin_reopen_shop (app_user nel contesto del negozio, con un amministratore) scrive reopened_at e azzera trial_inactivity_warned_at; listShops mostra come ultimo accesso la data della riapertura anche con created_at e last_activity_at vecchi, poi quella del primo accesso successivo', async () => {
    const admin = await newUser('att-admin');
    await nominateAdmin(owner(), admin.id);
    const shop = await newShop('closed');
    await setShopLifecycle(owner(), shop.id, {
      created_at: 40 * DAY_SECONDS,
      last_activity_at: 38 * DAY_SECONDS,
      closed_at: 2 * DAY_SECONDS,
      trial_inactivity_warned_at: 9 * DAY_SECONDS,
    });

    const before = await databaseNow();
    await committed(app(), { userId: admin.id, shopId: shop.id }, (client) =>
      client.query('SELECT public.admin_reopen_shop($1::uuid)', [shop.id]),
    );
    const reopened = await shopLifecycleOf(owner(), shop.id);
    expect(reopened).toMatchObject({ status: 'trial', closed_at: null, trial_inactivity_warned_at: null });
    expect(reopened.reopened_at!.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(reopened.last_activity_at!.getTime(), 'last_activity_at resta vecchia').toBeLessThan(before.getTime());
    expect(await shopAudit(owner(), shop.id, ['shop_reopened'])).toEqual([
      expect.objectContaining({
        actor_type: 'admin',
        actor_user_id: admin.id,
        object_type: 'shop',
        object_id: shop.id,
        ip: null,
        user_agent: null,
      }),
    ]);

    expect(await listShops(admin.id, { search: shop.subdomain })).toEqual([
      expect.objectContaining({ id: shop.id, status: 'trial', lastActivityAt: reopened.reopened_at, closedAt: null }),
    ]);

    // Un accesso al gestionale più di un minuto dopo: l'ultima attività è quella.
    const titolare = await newUser('att-dopo');
    await addShopOwner(owner(), shop.id, titolare.id);
    await owner().query("UPDATE public.shops SET reopened_at = now() - interval '2 minutes' WHERE id = $1::uuid", [
      shop.id,
    ]);
    await touchAs(titolare.id, shop.id);
    const touched = await shopLifecycleOf(owner(), shop.id);
    expect(touched.last_activity_at!.getTime()).toBeGreaterThan(touched.reopened_at!.getTime());
    expect(await listShops(admin.id, { search: shop.subdomain })).toEqual([
      expect.objectContaining({ id: shop.id, lastActivityAt: touched.last_activity_at }),
    ]);
  });
});

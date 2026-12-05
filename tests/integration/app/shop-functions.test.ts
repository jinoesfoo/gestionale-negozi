import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@/server/db/client';
import { withShop, withUser } from '@/server/db/context';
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

// Le funzioni di piattaforma shops_for_user() e shop_touch_activity(uuid) (02 §Funzioni di piattaforma e NEG-006;
// 07 ADM-013; 08 OPS-020; 03, riga di ACC-T05, note (4) e (10)(b) del piano di ACC-T05), sul modello di
// resolve-host.test.ts. NEG-006 chiede al compito che crea una funzione un test che esiste e si comporta come descritto:
// - catalogo: SECURITY DEFINER di app_owner, LANGUAGE sql, search_path = public, pg_temp, STABLE shops_for_user e
//   VOLATILE shop_touch_activity, il tipo restituito della tabella di 02 e come unico destinatario EXECUTE app_user;
//   app_worker riceve 42501 sulla funzione, app_jobs 42501 già sullo schema public;
// - shops_for_user(), con withUser: le sole membership attive dell'utente, compresi il ruolo operator e i negozi closed
//   (in fase 0 li scartano i chiamanti), in ordine di name e poi di subdomain; nessuna riga per chi non ha membership,
//   né senza contesto utente, né dentro una withShop, che imposta il contesto di un negozio (app_shop_id() non nullo);
// - shop_touch_activity(uuid), con withUser: scrive last_activity_at = now() per un membro attivo, di qualunque ruolo,
//   solo se il valore è nullo o più vecchio di un minuto; non scrive e non dà errore per chi non è membro o ha la
//   membership disattivata, né dentro una withShop; con la riga del negozio bloccata da un'altra transazione salta il
//   tocco invece di aspettare (FOR NO KEY UPDATE SKIP LOCKED: ADM-013 conta sul tocco, il Checkout di BIL non deve
//   fermarlo); è una scrittura di servizio esente dal registro (OPS-020), quindi nessuna riga di audit_log.
// I negozi (sottodominio casuale acc-t05-…) e le membership li scrive il proprietario con tests/fixtures/shops.ts; gli
// utenti sono righe di "user" create con createTestUser; tutto si cancella per id alla fine (i file girano in
// parallelo sullo stesso database). In fase test le due funzioni non esistono ancora (nascono con la migrazione 0017
// in fase codice): le prove falliscono perché la funzione manca (nessuna riga nel catalogo, 42883 alle chiamate).

const SHOPS_FOR_USER = 'public.shops_for_user()';
const SHOP_TOUCH_ACTIVITY = 'public.shop_touch_activity(uuid)';
/** Il limite di ADM-013 per un tocco con la riga bloccata: chi aspetta il lock lo supera. */
const LOCKED_TOUCH_LIMIT_MS = 2_000;

const owner = () => rolePool('owner');
const createdShops: string[] = [];
const createdUsers: string[] = [];

afterAll(async () => {
  await deleteTestShops(owner(), createdShops);
  await deleteTestUsers(owner(), createdUsers);
  await closeDb();
  await closeRolePools();
});

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user.id);
  return user;
}

async function newShop(label: string, options: { name?: string; status?: 'trial' | 'closed' } = {}): Promise<TestShop> {
  const shop = await createTestShop(owner(), label, options);
  createdShops.push(shop.id);
  return shop;
}

/** Una riga di shops_for_user(). */
type ShopForUserRow = { shop_id: string; name: string; subdomain: string; role: string; status: string };

/** shops_for_user() in una withUser dell'utente, cioè senza contesto di negozio. */
async function shopsForUser(userId: string): Promise<ShopForUserRow[]> {
  return withUser(
    userId,
    async (tx) => (await tx.execute<ShopForUserRow>(sql`SELECT * FROM public.shops_for_user()`)).rows,
  );
}

/** shop_touch_activity(shopId) in una withUser dell'utente, come la chiama requireShopAccess. */
async function touchAs(userId: string, shopId: string): Promise<void> {
  await withUser(userId, (tx) => tx.execute(sql`SELECT public.shop_touch_activity(${shopId}::uuid)`));
}

/** L'ora del database: una transazione aperta dopo questa lettura ha now() uguale o successivo. */
async function databaseNow(): Promise<Date> {
  return (await owner().query<{ now: Date }>('SELECT now() AS now')).rows[0]!.now;
}

async function errorOf(promise: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    const { code, message } = error as { code?: string; message: string };
    return { code, message };
  }
  throw new Error('la promessa doveva fallire');
}

/** Proprietà della funzione in pg_proc e destinatari espliciti di EXECUTE (esclusi il proprietario e i superuser). */
async function catalogOf(signature: string): Promise<{ rows: unknown[]; grants: string[] }> {
  const fn = await owner().query(
    `SELECT prosecdef AS definer, pg_get_userbyid(proowner) AS owner, proconfig AS config, provolatile AS volatility,
            (SELECT l.lanname FROM pg_language l WHERE l.oid = prolang)::text AS language,
            pg_get_function_result(oid) AS result, proacl IS NOT NULL AS has_acl
       FROM pg_proc WHERE oid = to_regprocedure($1)`,
    [signature],
  );
  const grants = await owner().query<{ entry: string }>(
    `SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END || ' ' ||
            a.privilege_type || CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END AS entry
       FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
       LEFT JOIN pg_roles r ON r.oid = a.grantee
      WHERE p.oid = to_regprocedure($1) AND a.grantee <> p.proowner AND NOT coalesce(r.rolsuper, false)`,
    [signature],
  );
  return { rows: fn.rows, grants: grants.rows.map((row) => row.entry) };
}

describe('shops_for_user e shop_touch_activity nel catalogo', () => {
  it('NEG-006: shops_for_user è SECURITY DEFINER di app_owner, LANGUAGE sql, STABLE, con search_path fisso, restituisce TABLE(shop_id, name, subdomain, role, status) ed è eseguibile solo da app_user', async () => {
    expect(await catalogOf(SHOPS_FOR_USER)).toEqual({
      rows: [
        {
          definer: true,
          owner: 'app_owner',
          config: ['search_path=public, pg_temp'],
          volatility: 's',
          language: 'sql',
          result: 'TABLE(shop_id uuid, name text, subdomain text, role text, status text)',
          has_acl: true,
        },
      ],
      grants: ['app_user EXECUTE'],
    });
  });

  it('NEG-006: shop_touch_activity è SECURITY DEFINER di app_owner, LANGUAGE sql, VOLATILE, con search_path fisso, restituisce void ed è eseguibile solo da app_user', async () => {
    expect(await catalogOf(SHOP_TOUCH_ACTIVITY)).toEqual({
      rows: [
        {
          definer: true,
          owner: 'app_owner',
          config: ['search_path=public, pg_temp'],
          volatility: 'v',
          language: 'sql',
          result: 'void',
          has_acl: true,
        },
      ],
      grants: ['app_user EXECUTE'],
    });
  });

  it('NEG-006: app_worker e app_jobs non possono eseguire shops_for_user e shop_touch_activity', async () => {
    const calls = [
      { name: 'shops_for_user', text: 'SELECT * FROM public.shops_for_user()', values: [] as unknown[] },
      { name: 'shop_touch_activity', text: 'SELECT public.shop_touch_activity($1::uuid)', values: [randomUUID()] },
    ];
    for (const { name, text, values } of calls) {
      // app_worker ha USAGE sullo schema public: lo ferma il permesso EXECUTE della funzione.
      const worker = await errorOf(rolePool('worker').query(text, values));
      expect(worker, `${name} da app_worker`).toMatchObject({ code: '42501' });
      expect(worker.message, `${name} da app_worker`).toMatch(new RegExp(`^permission denied for function ${name}`));
      // app_jobs non ha USAGE sullo schema public (FON-003): PostgreSQL lo ferma già sullo schema.
      const jobs = await errorOf(rolePool('jobs').query(text, values));
      expect(jobs, `${name} da app_jobs`).toMatchObject({ code: '42501' });
      expect(jobs.message, `${name} da app_jobs`).toMatch(/^permission denied for schema public/);
    }
    // Il permesso sulle funzioni dal catalogo, per i tre ruoli di runtime (anche i permessi ereditati). L'ordine è
    // quello dei byte (COLLATE "C"): con una collazione linguistica «_» non conterebbe e shops_ verrebbe prima.
    const execute = await owner().query<{ fn: string; role: string; allowed: boolean }>(
      `SELECT f AS fn, r AS role, has_function_privilege(r, f, 'EXECUTE') AS allowed
         FROM unnest($1::text[]) AS f CROSS JOIN unnest(ARRAY['app_user', 'app_worker', 'app_jobs']) AS r
        ORDER BY f COLLATE "C", r COLLATE "C"`,
      [[SHOP_TOUCH_ACTIVITY, SHOPS_FOR_USER]],
    );
    expect(execute.rows).toEqual([
      { fn: SHOP_TOUCH_ACTIVITY, role: 'app_jobs', allowed: false },
      { fn: SHOP_TOUCH_ACTIVITY, role: 'app_user', allowed: true },
      { fn: SHOP_TOUCH_ACTIVITY, role: 'app_worker', allowed: false },
      { fn: SHOPS_FOR_USER, role: 'app_jobs', allowed: false },
      { fn: SHOPS_FOR_USER, role: 'app_user', allowed: true },
      { fn: SHOPS_FOR_USER, role: 'app_worker', allowed: false },
    ]);
  });
});

describe('shops_for_user', () => {
  it('NEG-006: con withUser restituisce le sole membership attive dell’utente, compresi il ruolo operator e i negozi closed, in ordine di name e poi di subdomain', async () => {
    const user = await newUser('negozi-utente');
    const other = await newUser('negozi-altro');
    // Creati in un ordine diverso da quello atteso, con sottodomini in ordine inverso rispetto ai nomi: l'ordine delle
    // righe non può venire dagli id (uuidv7, in ordine di creazione) né dai sottodomini.
    const zeta = await newShop('ord-a', { name: 'Negozio Zeta' });
    const sameName = [
      await newShop('ord-m', { name: 'Negozio Medio' }),
      await newShop('ord-m', { name: 'Negozio Medio' }),
    ];
    const alfa = await newShop('ord-z', { name: 'Negozio Alfa', status: 'closed' });
    const deactivated = await newShop('ord-b', { name: 'Negozio Disattivato' });
    const foreign = await newShop('ord-c', { name: 'Negozio Altrui' });

    await addShopOwner(owner(), zeta.id, user.id);
    await addShopMember(owner(), sameName[0]!.id, user.id, 'manager');
    await addShopMember(owner(), sameName[1]!.id, user.id, 'accountant');
    await addShopMember(owner(), alfa.id, user.id, 'operator');
    await addShopMember(owner(), deactivated.id, user.id, 'manager', { active: false });
    await addShopOwner(owner(), foreign.id, other.id);

    const roleOf = new Map([
      [sameName[0]!.id, 'manager'],
      [sameName[1]!.id, 'accountant'],
    ]);
    // A parità di nome decide il sottodominio: hanno lo stesso prefisso e differiscono solo nelle cifre esadecimali
    // finali, che ogni collazione ordina come il confronto di JavaScript.
    const middle = [...sameName]
      .sort((a, b) => (a.subdomain < b.subdomain ? -1 : 1))
      .map((shop) => ({
        shop_id: shop.id,
        name: 'Negozio Medio',
        subdomain: shop.subdomain,
        role: roleOf.get(shop.id),
        status: 'trial',
      }));

    expect(await shopsForUser(user.id)).toEqual([
      { shop_id: alfa.id, name: 'Negozio Alfa', subdomain: alfa.subdomain, role: 'operator', status: 'closed' },
      ...middle,
      { shop_id: zeta.id, name: 'Negozio Zeta', subdomain: zeta.subdomain, role: 'owner', status: 'trial' },
    ]);
    expect(await shopsForUser(other.id), 'l’altro utente vede solo il proprio negozio').toEqual([
      { shop_id: foreign.id, name: 'Negozio Altrui', subdomain: foreign.subdomain, role: 'owner', status: 'trial' },
    ]);
  });

  it('NEG-006: non restituisce righe per un utente senza membership, per uno con la sola membership disattivata, né senza contesto utente', async () => {
    const shop = await newShop('vuoto');
    const member = await newUser('vuoto-membro');
    const nobody = await newUser('vuoto-nessuno');
    const former = await newUser('vuoto-ex');
    await addShopOwner(owner(), shop.id, member.id);
    await addShopMember(owner(), shop.id, former.id, 'manager', { active: false });

    expect(await shopsForUser(nobody.id), 'utente senza membership').toEqual([]);
    expect(await shopsForUser(former.id), 'membership disattivata').toEqual([]);
    // app_user senza withUser: app_user_id() è nullo.
    expect((await rolePool('app').query('SELECT * FROM public.shops_for_user()')).rows, 'senza contesto').toEqual([]);
    // Preparativi: il negozio ha un membro attivo, che lo vede.
    expect((await shopsForUser(member.id)).map((row) => row.shop_id)).toEqual([shop.id]);
  });

  it('NEG-006: dentro una withShop, con il contesto di un negozio, non restituisce righe, nemmeno i negozi dell’utente', async () => {
    const user = await newUser('negozi-contesto');
    const first = await newShop('contesto-a');
    const second = await newShop('contesto-b');
    await addShopOwner(owner(), first.id, user.id);
    await addShopMember(owner(), second.id, user.id, 'manager');

    const inShop = await withShop(
      { shopId: first.id, userId: user.id, actor: 'user' },
      async (tx) => (await tx.execute(sql`SELECT * FROM public.shops_for_user()`)).rows,
    );
    expect(inShop).toEqual([]);
    // Preparativi: senza contesto di negozio l'utente vede i suoi due negozi.
    expect((await shopsForUser(user.id)).map((row) => row.shop_id).sort()).toEqual([first.id, second.id].sort());
  });
});

describe('shop_touch_activity', () => {
  it('NEG-006 ADM-013: scrive last_activity_at = now() quando è nulla, per un membro attivo di qualunque ruolo (operator compreso)', async () => {
    const user = await newUser('tocco-ruoli');
    const roles = ['owner', 'manager', 'operator', 'accountant'] as const;
    for (const role of roles) {
      const shop = await newShop(`t-${role}`);
      if (role === 'owner') await addShopOwner(owner(), shop.id, user.id);
      else await addShopMember(owner(), shop.id, user.id, role);
      expect(await lastActivityOf(owner(), shop.id), `${role}: preparativi, mai toccato`).toBeNull();

      const before = await databaseNow();
      await touchAs(user.id, shop.id);
      const after = await databaseNow();
      const written = await lastActivityOf(owner(), shop.id);
      expect(written, `${role}: last_activity_at scritta`).not.toBeNull();
      expect(written!.getTime(), `${role}: non prima del tocco`).toBeGreaterThanOrEqual(before.getTime());
      expect(written!.getTime(), `${role}: non dopo il tocco`).toBeLessThanOrEqual(after.getTime());
    }
  });

  it('NEG-006 ADM-013: non riscrive last_activity_at nello stesso minuto, né subito dopo il primo tocco né con un valore di 30 secondi fa', async () => {
    const user = await newUser('tocco-minuto');
    const shop = await newShop('minuto');
    await addShopOwner(owner(), shop.id, user.id);

    await touchAs(user.id, shop.id);
    const first = await lastActivityOf(owner(), shop.id);
    expect(first, 'preparativi: il primo tocco scrive').not.toBeNull();
    await touchAs(user.id, shop.id);
    expect(await lastActivityOf(owner(), shop.id), 'secondo tocco subito dopo').toEqual(first);

    await setLastActivity(owner(), shop.id, 30);
    const recent = await lastActivityOf(owner(), shop.id);
    await touchAs(user.id, shop.id);
    expect(await lastActivityOf(owner(), shop.id), 'valore di 30 secondi fa').toEqual(recent);
  });

  it('NEG-006 ADM-013: riscrive last_activity_at quando il valore è più vecchio di un minuto (61 secondi)', async () => {
    const user = await newUser('tocco-vecchio');
    const shop = await newShop('vecchio');
    await addShopMember(owner(), shop.id, user.id, 'manager');
    await setLastActivity(owner(), shop.id, 61);
    const old = await lastActivityOf(owner(), shop.id);
    expect(old, 'preparativi').not.toBeNull();

    const before = await databaseNow();
    await touchAs(user.id, shop.id);
    const written = await lastActivityOf(owner(), shop.id);
    expect(written!.getTime(), 'riscritta all’ora del tocco').toBeGreaterThanOrEqual(before.getTime());
    expect(written!.getTime()).toBeGreaterThan(old!.getTime());
  });

  it('NEG-006: non scrive e non dà errore per chi non è membro del negozio (anche se è membro attivo di un altro) né per una membership disattivata', async () => {
    const shop = await newShop('estraneo');
    const elsewhere = await newShop('altrove');
    const stranger = await newUser('tocco-estraneo');
    const former = await newUser('tocco-disattivato');
    const member = await newUser('tocco-membro');
    await addShopOwner(owner(), shop.id, member.id);
    await addShopOwner(owner(), elsewhere.id, stranger.id);
    await setMembership(owner(), await addShopOwner(owner(), shop.id, former.id), { active: false });

    await expect(touchAs(stranger.id, shop.id), 'non membro: nessun errore').resolves.toBeUndefined();
    expect(await lastActivityOf(owner(), shop.id), 'non membro').toBeNull();
    await expect(touchAs(former.id, shop.id), 'membership disattivata: nessun errore').resolves.toBeUndefined();
    expect(await lastActivityOf(owner(), shop.id), 'membership disattivata').toBeNull();
    // Il controllo: lo stesso tocco di un membro attivo scrive.
    await touchAs(member.id, shop.id);
    expect(await lastActivityOf(owner(), shop.id), 'membro attivo').not.toBeNull();
  });

  it('NEG-006: dentro una withShop, con il contesto di un negozio, non scrive nemmeno per un membro attivo', async () => {
    const user = await newUser('tocco-contesto');
    const shop = await newShop('tocco-ctx');
    await addShopOwner(owner(), shop.id, user.id);

    await withShop({ shopId: shop.id, userId: user.id, actor: 'user' }, (tx) =>
      tx.execute(sql`SELECT public.shop_touch_activity(${shop.id}::uuid)`),
    );
    expect(await lastActivityOf(owner(), shop.id)).toBeNull();
  });

  it('ADM-013: con la riga del negozio bloccata da un’altra transazione (FOR UPDATE) il tocco risponde in meno di 2 secondi, senza errore e senza scrivere', async () => {
    const user = await newUser('tocco-bloccato');
    const shop = await newShop('bloccato');
    await addShopOwner(owner(), shop.id, user.id);
    // Un valore di 2 minuti fa: senza il blocco il tocco lo riscriverebbe.
    await setLastActivity(owner(), shop.id, 120);
    const old = await lastActivityOf(owner(), shop.id);

    const locker = await owner().connect();
    let outcome: 'finito' | 'in attesa';
    let elapsed: number;
    let touch: Promise<'finito'> | undefined;
    try {
      await locker.query('BEGIN');
      await locker.query('SELECT id FROM public.shops WHERE id = $1 FOR UPDATE', [shop.id]);
      const started = performance.now();
      touch = touchAs(user.id, shop.id).then(() => 'finito' as const);
      let timer: NodeJS.Timeout | undefined;
      const waiting = new Promise<'in attesa'>((resolve) => {
        timer = setTimeout(() => resolve('in attesa'), LOCKED_TOUCH_LIMIT_MS);
      });
      try {
        outcome = await Promise.race([touch, waiting]);
      } finally {
        clearTimeout(timer);
      }
      elapsed = performance.now() - started;
      // Una lettura semplice non aspetta il blocco: il valore è ancora quello di prima.
      expect(await lastActivityOf(owner(), shop.id), 'con la riga bloccata').toEqual(old);
    } finally {
      await locker.query('ROLLBACK').catch(() => undefined);
      locker.release();
      // Un tocco rimasto in attesa riparte dopo il ROLLBACK: si aspetta che finisca prima di chiudere la prova.
      await touch?.catch(() => undefined);
    }
    expect(outcome, 'il tocco non aspetta il blocco').toBe('finito');
    expect(elapsed).toBeLessThan(LOCKED_TOUCH_LIMIT_MS);
    expect(await lastActivityOf(owner(), shop.id), 'dopo il rilascio del blocco').toEqual(old);

    // Il controllo: con la riga libera lo stesso tocco scrive.
    await touchAs(user.id, shop.id);
    expect((await lastActivityOf(owner(), shop.id))!.getTime()).toBeGreaterThan(old!.getTime());
  });

  it('OPS-020: i tocchi che scrivono last_activity_at non lasciano righe di audit_log, né del negozio né di piattaforma', async () => {
    const user = await newUser('tocco-registro');
    const shop = await newShop('registro');
    await addShopMember(owner(), shop.id, user.id, 'accountant');

    await touchAs(user.id, shop.id);
    const first = await lastActivityOf(owner(), shop.id);
    expect(first, 'preparativi: il primo tocco scrive').not.toBeNull();
    await setLastActivity(owner(), shop.id, 61);
    const before = await databaseNow();
    await touchAs(user.id, shop.id);
    expect(
      (await lastActivityOf(owner(), shop.id))!.getTime(),
      'preparativi: il secondo tocco scrive',
    ).toBeGreaterThanOrEqual(before.getTime());

    expect(await shopAudit(owner(), shop.id), 'registro del negozio').toEqual([]);
    const platform = await owner().query(
      'SELECT action FROM public.audit_log WHERE shop_id IS NULL AND actor_user_id = $1',
      [user.id],
    );
    expect(platform.rows, 'registro di piattaforma').toEqual([]);
  });
});

import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeRolePools, rolePool, type TestRole } from '../../fixtures/db';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';

// La tabella shop_modules (04 §Tabella `shop_modules`, MOD-007, MOD-009; 00 R-DATI-4, R-DATI-5; MOD-T02, note (1), (2)
// e (6) del piano). Le righe le scrive il proprietario dei test (fixture), perché i ruoli di runtime non hanno
// scritture: le scrivono solo le funzioni di piattaforma (billing_sync_modules, admin_grant_module, admin_revoke_module,
// trials_ending) dei compiti BIL-T05 e ADM-T03, e trials_ending di MOD-T02, provata in
// tests/integration/worker/trial-reminders.test.ts. Questo file non chiama mai trials_ending: la funzione prenota le
// prove di tutti i negozi, e i file di test girano in parallelo sullo stesso database; per lo stesso motivo le prove
// scritte qui finiscono fra 14 giorni, fuori dalla finestra di 3 giorni dei promemoria.
// - MOD-007: una sola prova per (negozio, modulo), con l'indice unico parziale shop_modules_one_trial; una prova di un
//   altro modulo o di un altro negozio e gli omaggi sono ammessi.
// - I vincoli della tabella: origine fra plan, purchase, trial, gift (shop_modules_source_check); id della voce Stripe
//   valorizzato se e solo se l'origine è plan o purchase (shop_modules_stripe_item_check); una prova ha sempre ends_at
//   (shop_modules_trial_ends_check); module_code è un codice di modules.
// - MOD-009: con il contesto del negozio, INSERT, UPDATE e DELETE falliscono per mancanza di permesso (42501) sia come
//   app_user sia come app_worker; la lettura vede solo le righe del negozio del contesto.
// I negozi hanno sottodomini casuali (tests/fixtures/shops.ts) e si cancellano alla fine; le loro righe seguono in
// cascata (chiave esterna verso shops con ON DELETE CASCADE).

const owner = () => rolePool('owner');
const shops: TestShop[] = [];
let shopA: TestShop;
let shopB: TestShop;

interface RowInput {
  shopId: string;
  module: string;
  source: string;
  /** ends_at, in giorni da adesso; null per nessuna fine. */
  endsInDays: number | null;
  stripeItem?: string | null;
}

/** Inserisce la riga con il proprietario: starts_at adesso, created_by un id utente di prova. */
async function insertRow(row: RowInput): Promise<void> {
  await owner().query(
    `INSERT INTO public.shop_modules (shop_id, module_code, source, stripe_subscription_item_id, starts_at, ends_at,
                                      created_by)
     VALUES ($1::uuid, $2, $3, $4, now(),
             CASE WHEN $5::int IS NULL THEN NULL ELSE now() + make_interval(days => $5::int) END, 'utente-di-prova')`,
    [row.shopId, row.module, row.source, row.stripeItem ?? null, row.endsInDays],
  );
}

/** Il codice SQLSTATE e il vincolo dell'errore di `run`, oppure `ok` se riesce. */
async function outcome(run: () => Promise<unknown>): Promise<{ code: string; constraint?: string } | 'ok'> {
  try {
    await run();
    return 'ok';
  } catch (error) {
    const { code, constraint } = error as { code?: string; constraint?: string };
    return constraint === undefined ? { code: String(code) } : { code: String(code), constraint };
  }
}

/** Esegue fn come `role`, in una transazione con il contesto del negozio, poi annulla. */
async function inShop<T>(role: TestRole, shopId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await rolePool(role).connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.shop_id', $1, true), set_config('app.user_id', '', true)", [shopId]);
    return await fn(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

beforeAll(async () => {
  shopA = await createTestShop(owner(), 'mod-a');
  shopB = await createTestShop(owner(), 'mod-b');
  shops.push(shopA, shopB);
});

afterAll(async () => {
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await closeRolePools();
});

describe('shop_modules: una sola prova per modulo e negozio', () => {
  it('MOD-007: una seconda prova dello stesso modulo per lo stesso negozio è rifiutata dall’indice unico shop_modules_one_trial', async () => {
    await insertRow({ shopId: shopA.id, module: 'magazzino', source: 'trial', endsInDays: 14 });
    expect(
      await outcome(() => insertRow({ shopId: shopA.id, module: 'magazzino', source: 'trial', endsInDays: 14 })),
    ).toEqual({ code: '23505', constraint: 'shop_modules_one_trial' });
    const rows = await owner().query(
      `SELECT 1 FROM public.shop_modules WHERE shop_id = $1::uuid AND module_code = 'magazzino' AND source = 'trial'`,
      [shopA.id],
    );
    expect(rows.rowCount).toBe(1);
  });

  it('MOD-007: una prova finita o revocata conta ancora: la seconda prova resta rifiutata anche dopo la fine della prima', async () => {
    await insertRow({ shopId: shopA.id, module: 'report', source: 'trial', endsInDays: 14 });
    // Fine della prova come la scrive admin_revoke_module (ends_at = now()), senza cancellare la riga.
    await owner().query(
      `UPDATE public.shop_modules SET ends_at = now() - interval '1 day', starts_at = now() - interval '15 days'
        WHERE shop_id = $1::uuid AND module_code = 'report' AND source = 'trial'`,
      [shopA.id],
    );
    expect(
      await outcome(() => insertRow({ shopId: shopA.id, module: 'report', source: 'trial', endsInDays: 14 })),
    ).toEqual({ code: '23505', constraint: 'shop_modules_one_trial' });
  });

  it('MOD-007: sono ammessi la prova di un altro modulo dello stesso negozio, la prova dello stesso modulo in un altro negozio, un omaggio accanto alla prova e due omaggi dello stesso modulo', async () => {
    await insertRow({ shopId: shopA.id, module: 'whatsapp', source: 'trial', endsInDays: 14 });
    expect(await outcome(() => insertRow({ shopId: shopA.id, module: 'sito', source: 'trial', endsInDays: 14 }))).toBe(
      'ok',
    );
    expect(
      await outcome(() => insertRow({ shopId: shopB.id, module: 'whatsapp', source: 'trial', endsInDays: 14 })),
    ).toBe('ok');
    expect(
      await outcome(() => insertRow({ shopId: shopA.id, module: 'whatsapp', source: 'gift', endsInDays: 30 })),
    ).toBe('ok');
    expect(
      await outcome(() => insertRow({ shopId: shopA.id, module: 'whatsapp', source: 'gift', endsInDays: null })),
    ).toBe('ok');
  });
});

describe('shop_modules: vincoli della tabella', () => {
  it('MOD-007 MOD-009: l’origine è una fra plan, purchase, trial e gift (shop_modules_source_check)', async () => {
    expect(
      await outcome(() => insertRow({ shopId: shopB.id, module: 'cassa', source: 'altro', endsInDays: 14 })),
    ).toEqual({ code: '23514', constraint: 'shop_modules_source_check' });
  });

  it('MOD-007: una prova senza fine è rifiutata (shop_modules_trial_ends_check); un omaggio senza fine è ammesso', async () => {
    expect(
      await outcome(() => insertRow({ shopId: shopB.id, module: 'vetrina', source: 'trial', endsInDays: null })),
    ).toEqual({ code: '23514', constraint: 'shop_modules_trial_ends_check' });
    expect(
      await outcome(() => insertRow({ shopId: shopB.id, module: 'vetrina', source: 'gift', endsInDays: null })),
    ).toBe('ok');
  });

  it('MOD-009: l’id della voce dell’abbonamento Stripe c’è se e solo se l’origine è plan o purchase (shop_modules_stripe_item_check)', async () => {
    const stripeItem = 'si_prova_mod_t02';
    for (const source of ['plan', 'purchase']) {
      expect(
        await outcome(() => insertRow({ shopId: shopB.id, module: 'sospesi', source, endsInDays: null })),
        `${source} senza voce`,
      ).toEqual({ code: '23514', constraint: 'shop_modules_stripe_item_check' });
      expect(
        await outcome(() => insertRow({ shopId: shopB.id, module: 'sospesi', source, endsInDays: null, stripeItem })),
        `${source} con la voce`,
      ).toBe('ok');
    }
    for (const source of ['trial', 'gift']) {
      expect(
        await outcome(() => insertRow({ shopId: shopB.id, module: 'fatture', source, endsInDays: 14, stripeItem })),
        `${source} con la voce`,
      ).toEqual({ code: '23514', constraint: 'shop_modules_stripe_item_check' });
    }
  });

  it('MOD-007 MOD-009: il codice del modulo deve esistere in modules (chiave esterna)', async () => {
    const result = await outcome(() =>
      insertRow({ shopId: shopB.id, module: 'modulo_inesistente', source: 'gift', endsInDays: 14 }),
    );
    expect(result).toMatchObject({ code: '23503' });
  });
});

describe('shop_modules: nessuna scrittura per i ruoli di runtime', () => {
  const runtimeRoles: TestRole[] = ['app', 'worker'];

  it('MOD-009: con il contesto del negozio, INSERT INTO shop_modules fallisce per mancanza di permesso sia come app_user sia come app_worker', async () => {
    for (const role of runtimeRoles) {
      const result = await outcome(() =>
        inShop(role, shopB.id, (client) =>
          client.query(
            `INSERT INTO public.shop_modules (shop_id, module_code, source, starts_at, ends_at, created_by)
             VALUES ($1::uuid, 'cassa', 'gift', now(), NULL, 'utente-di-prova')`,
            [shopB.id],
          ),
        ),
      );
      expect(result, role).toEqual({ code: '42501' });
    }
  });

  it('MOD-009: con il contesto del negozio, UPDATE e DELETE su shop_modules falliscono per mancanza di permesso sia come app_user sia come app_worker (anche solo trial_reminder_sent_at)', async () => {
    for (const role of runtimeRoles) {
      for (const statement of [
        `UPDATE public.shop_modules SET ends_at = now() WHERE shop_id = $1::uuid`,
        `UPDATE public.shop_modules SET trial_reminder_sent_at = now() WHERE shop_id = $1::uuid`,
        `DELETE FROM public.shop_modules WHERE shop_id = $1::uuid`,
      ]) {
        const result = await outcome(() => inShop(role, shopA.id, (client) => client.query(statement, [shopA.id])));
        expect(result, `${role}: ${statement}`).toEqual({ code: '42501' });
      }
    }
    // Le righe del negozio sono ancora tutte lì.
    const rows = await owner().query('SELECT 1 FROM public.shop_modules WHERE shop_id = $1::uuid', [shopA.id]);
    expect(rows.rowCount).toBeGreaterThan(0);
  });

  it('MOD-009: con il contesto del negozio, app_user e app_worker leggono le righe di quel negozio e nessuna dell’altro', async () => {
    for (const role of runtimeRoles) {
      const counts = await inShop(role, shopA.id, async (client) => {
        const result = await client.query<{ own: number; other: number }>(
          `SELECT count(*) FILTER (WHERE shop_id = $1::uuid)::int AS own,
                  count(*) FILTER (WHERE shop_id = $2::uuid)::int AS other
             FROM public.shop_modules`,
          [shopA.id, shopB.id],
        );
        return result.rows[0];
      });
      expect(counts?.own, `${role}: righe del negozio A`).toBeGreaterThan(0);
      expect(counts?.other, `${role}: righe del negozio B`).toBe(0);
    }
  });
});

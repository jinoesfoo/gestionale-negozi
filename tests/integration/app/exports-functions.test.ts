import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { sqlStateOf } from '../../fixtures/admin-panel';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { type ExportRow, type ExportStatus, insertExport } from '../../fixtures/exports';

// Le funzioni di piattaforma dell'esportazione e del registro (02 §Funzioni di piattaforma, righe di shops_to_purge,
// admin_platform_audit, audit_redact_old_ips ed exports_to_expire; 08 OPS-023, OPS-031, §Registro, §Esportazione; 05
// BIL-013; note del piano di OPS-T08, decisione 2, e contratto della fase test, tests/ops-t08-contratto.md). Si provano:
// - exports_to_expire() (W) → (export_id, shop_id, object_key, status): le righe non expired con created_at più vecchio
//   dei giorni di exportRetentionDays (7, letto da platform_config: con 5, una riga di 6 giorni c'è; senza la chiave,
//   errore) e le righe queued o running con created_at più vecchio di un giorno (lavoro perso), ognuna una volta sola;
//   escluse le righe dei negozi is_test con purge_requested_at (un negozio is_test senza purge_requested_at no);
// - shops_to_purge(p_notice_days) (W), sostituita in OPS-T08: has_active_export è vero solo con un'esportazione queued o
//   running creata nell'ultimo giorno (22 ore sì, 26 no: lo scarto tiene conto di un cambio dell'ora), falso con
//   ready, failed, expired o senza esportazioni; i negozi sono closed da 40 giorni con l'avviso prenotato a
//   mezzogiorno di 3 giorni di Roma fa, cioè da cancellare oggi (notify falso). Dal piano rivisto dopo la prima
//   revisione (R3) contano solo le esportazioni create prima della fine del giorno della cancellazione: con purge_on
//   ieri, una creata adesso o alla mezzanotte di oggi non conta, una creata un secondo prima sì;
// - audit_redact_old_ips(p_days) (W) → integer: azzera ip (solo ip: user_agent resta) delle righe di audit_log, di
//   negozio e di piattaforma, con created_at più vecchio di p_days giorni; restituisce le righe aggiornate; p_days NULL
//   o minore di 90 → 22023. Righe di 91 e 89 giorni (00 §5: confronto con now() del database);
// - i permessi: exports_to_expire e audit_redact_old_ips da app_worker e non da app_user (42501); admin_platform_audit
//   da app_user e non da app_worker (42501).
// Tutto avviene in transazioni del proprietario (proprietario anche delle funzioni) che si annullano sempre, con negozi
// e righe scritti nella transazione: nessuna riga resta nel database condiviso, e le funzioni che leggono tutti i
// negozi si guardano solo sulle righe della prova. La prova di audit_redact_old_ips usa una transazione repeatable
// read: il conteggio prima della chiamata e l'aggiornamento vedono la stessa fotografia. Le funzioni nascono (o
// cambiano) in fase codice: finché mancano, le prove falliscono (42883, 42P01).

const owner = () => rolePool('owner');
const app = () => rolePool('app');
const worker = () => rolePool('worker');
const RUN = randomBytes(4).toString('hex');
const DAY_MINUTES = 24 * 60;
const DAY_SECONDS = 86_400;
let shopCounter = 0;

afterAll(async () => {
  await closeRolePools();
});

/** Esegue run in una transazione del proprietario che si annulla sempre (con il livello di isolamento dato). */
async function ownerRolledBack<T>(
  run: (client: PoolClient) => Promise<T>,
  isolation: 'read committed' | 'repeatable read' = 'read committed',
): Promise<T> {
  const client = await owner().connect();
  try {
    await client.query(`BEGIN ISOLATION LEVEL ${isolation.toUpperCase()}`);
    return await run(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

/** Il codice SQLSTATE di un'istruzione eseguita in un savepoint annullato (la transazione resta usabile). */
async function stateInSavepoint(client: PoolClient, text: string, values: unknown[] = []): Promise<string | null> {
  await client.query('SAVEPOINT prova');
  try {
    await client.query(text, values);
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? 'senza-codice';
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT prova');
  }
}

interface ShopSetup {
  /** closed da tanti giorni (closed_at e status_changed_at); senza, in prova. */
  closedDaysAgo?: number;
  /** purge_notice_sent_at da tanti giorni. */
  noticeDaysAgo?: number;
  /**
   * purge_notice_sent_at a mezzogiorno di Roma di tanti giorni di calendario fa (al posto di noticeDaysAgo): con 3 il
   * giorno della cancellazione (purge_on, avviso + 3 giorni) è oggi, con 4 è ieri, qualunque sia l'ora della prova.
   */
  noticeRomeDaysAgo?: number;
  isTest?: boolean;
  /** purge_requested_at adesso. */
  purgeRequested?: boolean;
}

/** Un negozio scritto nella transazione (sottodominio con l'etichetta casuale del file); restituisce l'id. */
async function insertShop(client: PoolClient, setup: ShopSetup = {}): Promise<string> {
  shopCounter += 1;
  const closedSeconds = setup.closedDaysAgo === undefined ? null : setup.closedDaysAgo * DAY_SECONDS;
  const noticeSeconds = setup.noticeDaysAgo === undefined ? null : setup.noticeDaysAgo * DAY_SECONDS;
  const result = await client.query<{ id: string }>(
    `INSERT INTO public.shops
       (name, subdomain, status, closed_at, status_changed_at, purge_notice_sent_at, is_test, purge_requested_at)
     VALUES ($1, $2, CASE WHEN $3::double precision IS NULL THEN 'trial' ELSE 'closed' END,
             now() - make_interval(secs => $3::double precision),
             now() - make_interval(secs => coalesce($3::double precision, 0)),
             CASE WHEN $7::int IS NULL THEN now() - make_interval(secs => $4::double precision)
                  ELSE ((((now() AT TIME ZONE 'Europe/Rome')::date - $7::int)::timestamp + interval '12 hours')
                        AT TIME ZONE 'Europe/Rome') END,
             $5, CASE WHEN $6 THEN now() END)
     RETURNING id::text AS id`,
    [
      `Negozio OPS-T08 ${shopCounter}`,
      `ops-t08-fn-${RUN}-${shopCounter}`,
      closedSeconds,
      noticeSeconds,
      setup.isTest ?? false,
      setup.purgeRequested ?? false,
      setup.noticeRomeDaysAgo ?? null,
    ],
  );
  return result.rows[0]!.id;
}

/** Una riga di exports nella transazione, creata tanti minuti fa. */
function addExport(client: PoolClient, shopId: string, status: ExportStatus, minutesAgo: number): Promise<ExportRow> {
  return insertExport(client, { shopId, requestedBy: `prova-${RUN}`, status, createdMinutesAgo: minutesAgo });
}

interface ExpireRow {
  export_id: string;
  shop_id: string;
  object_key: string | null;
  status: string;
}

/** exports_to_expire() nella transazione: le colonne e le sole righe dei negozi dati, in ordine di export_id. */
async function toExpire(
  client: PoolClient,
  shopIds: readonly string[],
): Promise<{ fields: string[]; rows: ExpireRow[] }> {
  const result = await client.query<ExpireRow>('SELECT * FROM public.exports_to_expire()');
  return {
    fields: result.fields.map((field) => field.name),
    rows: result.rows
      .filter((row) => shopIds.includes(String(row.shop_id)))
      .sort((a, b) => (a.export_id < b.export_id ? -1 : a.export_id > b.export_id ? 1 : 0)),
  };
}

/** La riga attesa di exports_to_expire per la riga di exports. */
const expireRowOf = (row: ExportRow): ExpireRow => ({
  export_id: row.id,
  shop_id: row.shopId,
  object_key: row.objectKey,
  status: row.status,
});

const byExportId = (rows: ExpireRow[]) =>
  [...rows].sort((a, b) => (a.export_id < b.export_id ? -1 : a.export_id > b.export_id ? 1 : 0));

describe('exports_to_expire (OPS-031)', () => {
  it('OPS-031: restituisce (export_id, shop_id, object_key, status) delle righe non expired di più di 7 giorni e delle queued o running di più di un giorno, una volta sola; non quelle di 6 giorni, di un’ora, le expired, né quelle di un negozio is_test con purge_requested_at', async () => {
    await ownerRolledBack(async (client) => {
      const shops = {
        main: await insertShop(client),
        queuedStale: await insertShop(client),
        runningStale: await insertShop(client),
        runningOld: await insertShop(client),
        queuedFresh: await insertShop(client),
        runningFresh: await insertShop(client),
        closed: await insertShop(client, { closedDaysAgo: 10 }),
        testOnly: await insertShop(client, { isTest: true }),
        testPurging: await insertShop(client, { isTest: true, purgeRequested: true }),
      };
      const returned = [
        await addExport(client, shops.main, 'ready', 8 * DAY_MINUTES),
        await addExport(client, shops.main, 'failed', 8 * DAY_MINUTES),
        await addExport(client, shops.queuedStale, 'queued', 2 * DAY_MINUTES),
        await addExport(client, shops.runningStale, 'running', 2 * DAY_MINUTES),
        await addExport(client, shops.runningOld, 'running', 8 * DAY_MINUTES),
        await addExport(client, shops.closed, 'ready', 8 * DAY_MINUTES),
        await addExport(client, shops.testOnly, 'ready', 8 * DAY_MINUTES),
      ];
      // Non restituite.
      await addExport(client, shops.main, 'ready', 6 * DAY_MINUTES);
      await addExport(client, shops.main, 'failed', 6 * DAY_MINUTES);
      await addExport(client, shops.main, 'expired', 8 * DAY_MINUTES);
      await addExport(client, shops.queuedFresh, 'queued', 60);
      await addExport(client, shops.runningFresh, 'running', 60);
      await addExport(client, shops.testPurging, 'ready', 8 * DAY_MINUTES);
      await addExport(client, shops.testPurging, 'expired', 8 * DAY_MINUTES);

      const result = await toExpire(client, Object.values(shops));
      expect(result.fields).toEqual(['export_id', 'shop_id', 'object_key', 'status']);
      // object_key com'è nella riga: la chiave per le ready, NULL per le altre (exports.cleanup la ricostruisce).
      expect(result.rows).toEqual(byExportId(returned.map(expireRowOf)));
    });
  });

  it('OPS-031: i giorni si leggono da exportRetentionDays di platform_config: con 5 una riga ready o failed di 6 giorni è restituita; senza la chiave la funzione fallisce', async () => {
    await ownerRolledBack(async (client) => {
      const shop = await insertShop(client);
      const ready = await addExport(client, shop, 'ready', 6 * DAY_MINUTES);
      const failed = await addExport(client, shop, 'failed', 6 * DAY_MINUTES);
      await addExport(client, shop, 'ready', 4 * DAY_MINUTES);
      expect((await toExpire(client, [shop])).rows).toEqual([]);

      const changed = await client.query(
        "UPDATE public.platform_config SET value = '5'::jsonb WHERE key = 'exportRetentionDays'",
      );
      expect(changed.rowCount, 'riga exportRetentionDays di platform_config').toBe(1);
      expect((await toExpire(client, [shop])).rows).toEqual(byExportId([ready, failed].map(expireRowOf)));

      await client.query("DELETE FROM public.platform_config WHERE key = 'exportRetentionDays'");
      expect(await stateInSavepoint(client, 'SELECT * FROM public.exports_to_expire()')).not.toBeNull();
    });
  });
});

describe('shops_to_purge: has_active_export (BIL-013, OPS-030)', () => {
  it('BIL-013 OPS-030: has_active_export è vero con un’esportazione queued o running creata nell’ultimo giorno, falso con ready, failed, expired, queued o running più vecchie di un giorno e senza esportazioni', async () => {
    await ownerRolledBack(async (client) => {
      const cases: readonly [label: string, status: ExportStatus | null, minutesAgo: number, active: boolean][] = [
        ['senza esportazioni', null, 0, false],
        ['queued adesso', 'queued', 0, true],
        ['running di 22 ore', 'running', 22 * 60, true],
        ['queued di 22 ore', 'queued', 22 * 60, true],
        ['ready', 'ready', 60, false],
        ['failed', 'failed', 60, false],
        ['expired', 'expired', 60, false],
        ['queued di 26 ore', 'queued', 26 * 60, false],
        ['running di 2 giorni', 'running', 2 * DAY_MINUTES, false],
      ];
      const shopIds = new Map<string, string>();
      for (const [label, status, minutesAgo] of cases) {
        // closed da 40 giorni, avviso prenotato a mezzogiorno di 3 giorni di Roma fa: da cancellare oggi con
        // p_notice_days 3 (purge_on è oggi, così tutte le esportazioni della prova sono create entro quel giorno: R3).
        const shopId = await insertShop(client, { closedDaysAgo: 40, noticeRomeDaysAgo: 3 });
        if (status !== null) await addExport(client, shopId, status, minutesAgo);
        shopIds.set(shopId, label);
      }

      const mine = await purgeRows(client, shopIds);
      for (const [label, , , active] of cases) {
        expect(mine.get(label), `${label}: negozio da cancellare restituito`).toEqual(
          expect.objectContaining({ notify: false, has_active_export: active, purge_on: await romeDay(client, 0) }),
        );
      }
    });
  });

  // Piano rivisto di OPS-T08 dopo la prima revisione (08, 22/12/2026, R3; riga di 02): contano solo le esportazioni
  // create prima della fine del giorno della cancellazione (la mezzanotte di Roma dopo purge_on), così chiedere
  // un'esportazione ogni notte non rinvia la cancellazione senza fine. Il negozio qui ha purge_on ieri (avviso a
  // mezzogiorno di 4 giorni di Roma fa): un'esportazione creata adesso o esattamente alla mezzanotte di oggi non conta;
  // una creata un secondo prima conta ancora (è anche dell'ultimo giorno, salvo nell'ultimo secondo della giornata).
  it('BIL-013 OPS-030: con il giorno della cancellazione già passato, has_active_export conta solo le esportazioni create prima della fine di quel giorno (mezzanotte di Roma): creata adesso o alla mezzanotte no, un secondo prima sì', async () => {
    await ownerRolledBack(async (client) => {
      const cases: readonly [label: string, createdAt: string, active: boolean][] = [
        ['queued creata adesso', 'now()', false],
        [
          'queued creata alla mezzanotte di Roma che chiude il giorno della cancellazione',
          "((now() AT TIME ZONE 'Europe/Rome')::date::timestamp AT TIME ZONE 'Europe/Rome')",
          false,
        ],
        [
          'queued creata un secondo prima di quella mezzanotte',
          "((now() AT TIME ZONE 'Europe/Rome')::date::timestamp AT TIME ZONE 'Europe/Rome') - interval '1 second'",
          true,
        ],
      ];
      const shopIds = new Map<string, string>();
      for (const [label, createdAt] of cases) {
        const shopId = await insertShop(client, { closedDaysAgo: 40, noticeRomeDaysAgo: 4 });
        const row = await addExport(client, shopId, 'queued', 0);
        await client.query(`UPDATE public.exports SET created_at = ${createdAt} WHERE id = $1::uuid`, [row.id]);
        shopIds.set(shopId, label);
      }

      const mine = await purgeRows(client, shopIds);
      for (const [label, , active] of cases) {
        expect(mine.get(label), `${label}: negozio da cancellare restituito`).toEqual(
          expect.objectContaining({ notify: false, has_active_export: active, purge_on: await romeDay(client, -1) }),
        );
      }
    });
  });
});

/** Le righe di shops_to_purge(3) dei negozi della prova, per etichetta. */
async function purgeRows(
  client: PoolClient,
  shopIds: ReadonlyMap<string, string>,
): Promise<Map<string, { shop_id: string; notify: boolean; has_active_export: boolean; purge_on: string }>> {
  const result = await client.query<{ shop_id: string; notify: boolean; has_active_export: boolean; purge_on: string }>(
    `SELECT shop_id::text AS shop_id, notify, has_active_export, purge_on::text AS purge_on
       FROM public.shops_to_purge(3)`,
  );
  return new Map(result.rows.filter((row) => shopIds.has(row.shop_id)).map((row) => [shopIds.get(row.shop_id)!, row]));
}

/** Il giorno di Roma di oggi più `offset` giorni, come AAAA-MM-GG. */
async function romeDay(client: PoolClient, offset: number): Promise<string> {
  const result = await client.query<{ day: string }>(
    `SELECT ((now() AT TIME ZONE 'Europe/Rome')::date + $1::int)::text AS day`,
    [offset],
  );
  return result.rows[0]!.day;
}

describe('audit_redact_old_ips (OPS-023)', () => {
  it('OPS-023: azzera solo ip delle righe di negozio e di piattaforma più vecchie di 90 giorni (91 sì, 89 no), lascia user_agent, e restituisce il numero di righe aggiornate', async () => {
    await ownerRolledBack(async (client) => {
      const shop = await insertShop(client);
      const insert = async (shopId: string | null, daysAgo: number, ip: string | null) => {
        const result = await client.query<{ id: string }>(
          `INSERT INTO public.audit_log (shop_id, actor_type, action, object_type, object_id, ip, user_agent, created_at)
           VALUES ($1::uuid, 'system', 'ops_t08_ip', 'prova', $2, $3::inet, 'Agente di prova',
                   now() - make_interval(days => $4::int))
           RETURNING id::text AS id`,
          [shopId, `ip-${RUN}`, ip, daysAgo],
        );
        return result.rows[0]!.id;
      };
      const old = [await insert(shop, 91, '203.0.113.91'), await insert(null, 91, '2001:db8::91')];
      const recent = [await insert(shop, 89, '203.0.113.89'), await insert(null, 89, '203.0.113.88')];
      const oldWithoutIp = await insert(shop, 91, null);

      const pending = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM public.audit_log
          WHERE ip IS NOT NULL AND created_at < now() - make_interval(days => 90)`,
      );
      const redacted = await client.query<{ redacted: number }>('SELECT public.audit_redact_old_ips(90) AS redacted');
      expect(redacted.rows[0]?.redacted, 'righe aggiornate').toBe(pending.rows[0]?.count);
      expect(redacted.rows[0]!.redacted).toBeGreaterThanOrEqual(old.length);

      const rows = await client.query<{ id: string; ip: string | null; user_agent: string | null }>(
        'SELECT id::text AS id, host(ip) AS ip, user_agent FROM public.audit_log WHERE id = ANY($1::uuid[])',
        [[...old, ...recent, oldWithoutIp]],
      );
      const byId = new Map(rows.rows.map((row) => [row.id, row]));
      for (const id of [...old, oldWithoutIp]) {
        expect(byId.get(id), 'riga di 91 giorni').toEqual({ id, ip: null, user_agent: 'Agente di prova' });
      }
      expect(byId.get(recent[0]!)).toEqual({ id: recent[0], ip: '203.0.113.89', user_agent: 'Agente di prova' });
      expect(byId.get(recent[1]!)).toEqual({ id: recent[1], ip: '203.0.113.88', user_agent: 'Agente di prova' });

      // Nella stessa fotografia non resta nulla da azzerare.
      const again = await client.query<{ redacted: number }>('SELECT public.audit_redact_old_ips(90) AS redacted');
      expect(again.rows[0]?.redacted).toBe(0);
    }, 'repeatable read');
  });

  it.each([
    ['89', 89],
    ['0', 0],
    ['NULL', null],
  ] as const)('OPS-023: p_days %s → 22023', async (_label, days) => {
    expect(await sqlStateOf(owner(), {}, 'SELECT public.audit_redact_old_ips($1::int)', [days])).toBe('22023');
  });

  it('OPS-023: p_days 90 è ammesso', async () => {
    expect(await sqlStateOf(owner(), {}, 'SELECT public.audit_redact_old_ips($1::int)', [90])).toBeNull();
  });
});

describe('permessi delle funzioni nuove (NEG-006, OPS-022, OPS-023, OPS-031)', () => {
  /** has_function_privilege del ruolo sulla funzione. */
  async function canExecute(role: string, signature: string): Promise<boolean> {
    const result = await owner().query<{ allowed: boolean }>(
      "SELECT has_function_privilege($1, $2, 'EXECUTE') AS allowed",
      [role, `public.${signature}`],
    );
    return result.rows[0]!.allowed;
  }

  it('NEG-006 OPS-023 OPS-031: exports_to_expire e audit_redact_old_ips si eseguono da app_worker e non da app_user (42501)', async () => {
    for (const signature of ['exports_to_expire()', 'audit_redact_old_ips(integer)']) {
      expect(await canExecute('app_worker', signature), `${signature} app_worker`).toBe(true);
      expect(await canExecute('app_user', signature), `${signature} app_user`).toBe(false);
    }
    expect(await sqlStateOf(app(), {}, 'SELECT * FROM public.exports_to_expire()'), 'app_user').toBe('42501');
    expect(await sqlStateOf(app(), {}, 'SELECT public.audit_redact_old_ips(90)'), 'app_user').toBe('42501');
    expect(await sqlStateOf(worker(), {}, 'SELECT * FROM public.exports_to_expire()'), 'app_worker').toBeNull();
    expect(await sqlStateOf(worker(), {}, 'SELECT public.audit_redact_old_ips(90)'), 'app_worker').toBeNull();
  });

  it('NEG-006 OPS-022: admin_platform_audit si esegue da app_user e non da app_worker (42501)', async () => {
    const signature = 'admin_platform_audit(jsonb, integer, integer)';
    expect(await canExecute('app_user', signature)).toBe(true);
    expect(await canExecute('app_worker', signature)).toBe(false);
    expect(
      await sqlStateOf(worker(), {}, "SELECT * FROM public.admin_platform_audit('{}'::jsonb, 10, 0)"),
      'app_worker',
    ).toBe('42501');
  });
});

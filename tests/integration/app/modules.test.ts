import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '@/migrate';
import { MODULES } from '@/modules/registry';
import type { ModuleManifest } from '@/modules/types';
import { syncModules } from '@/server/db/modules';
import { createOwnerConnection, type OwnerConnection } from '@/server/db/owner-client';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';

// Il catalogo dei moduli nel database (04 MOD-001; MOD-T01, note (3) e (4) del piano). La tabella `modules` (code,
// name, description, sellable, retired, created_at, updated_at) la scrive solo src/migrate.ts, dopo le migrazioni e con
// le credenziali del proprietario, con syncModules(db, MODULES): inserisce i codici nuovi, aggiorna quelli esistenti e
// riattiva un codice tornato nel registro, marca `retired` quelli che non ci sono più senza cancellarli; updated_at
// cambia solo quando cambia qualcosa. app_user e app_worker hanno solo SELECT (NEG-012).
// Le prove che cambiano il catalogo girano su un database usa e getta, come quella di platform_config (NEG-006 in
// shops.test.ts): sul database condiviso un modulo marcato retired lo vedrebbero gli altri file, che girano in
// parallelo. Le prove dei permessi girano sul database condiviso, già migrato.

const FRESH_DB = 'app_mod_t01';
const owner = () => rolePool('owner');
const onFresh = () => rolePool('owner', FRESH_DB);

/** Un manifest di prova, che non sta nel registro. */
const EXTRA: ModuleManifest = {
  code: 'modulo_di_prova',
  name: 'Modulo di prova',
  description: 'Modulo aggiunto solo dalla prova',
  roles: ['owner'],
  sellable: true,
};

interface ModuleRow {
  code: string;
  name: string;
  description: string;
  sellable: boolean;
  retired: boolean;
}

let freshUrl: string;
let connection: OwnerConnection | undefined;

async function rows(): Promise<ModuleRow[]> {
  const result = await onFresh().query<ModuleRow>(
    'SELECT code, name, description, sellable, retired FROM public.modules ORDER BY code COLLATE "C"',
  );
  return result.rows;
}

async function row(code: string): Promise<ModuleRow | undefined> {
  return (await rows()).find((entry) => entry.code === code);
}

/** Le righe attese per i manifest dati, tutte non retired, nell'ordine di code. */
function expectedRows(manifests: readonly ModuleManifest[]): ModuleRow[] {
  return manifests
    .map(({ code, name, description, sellable }) => ({ code, name, description, sellable, retired: false }))
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

beforeAll(async () => {
  // DROP anche prima, per i resti di un'esecuzione interrotta.
  await owner().query(`DROP DATABASE IF EXISTS ${FRESH_DB} WITH (FORCE)`);
  await owner().query(`CREATE DATABASE ${FRESH_DB}`);
  freshUrl = testDatabaseUrl('owner', FRESH_DB);
  await runMigrations(freshUrl);
  connection = createOwnerConnection(freshUrl);
});

afterAll(async () => {
  await connection?.close();
  await closeRolePools();
  await owner().query(`DROP DATABASE IF EXISTS ${FRESH_DB} WITH (FORCE)`);
  await closeRolePools();
});

describe('sincronizzazione del catalogo dei moduli (database usa e getta)', () => {
  it('MOD-001: su un database nuovo runMigrations scrive in modules tutti i moduli del registro, con nome, descrizione e sellable dei manifest, nessuno retired', async () => {
    expect(await rows()).toEqual(expectedRows(MODULES));
  });

  it('MOD-001: un manifest aggiunto crea la riga; rieseguendo le migrazioni senza di lui la riga resta, marcata retired; rimesso, torna attiva', async () => {
    await syncModules(connection!.db, [...MODULES, EXTRA]);
    expect(await rows()).toEqual(expectedRows([...MODULES, EXTRA]));

    await runMigrations(freshUrl);
    expect(await row(EXTRA.code)).toEqual({
      code: EXTRA.code,
      name: EXTRA.name,
      description: EXTRA.description,
      sellable: true,
      retired: true,
    });
    expect((await rows()).filter((entry) => entry.code !== EXTRA.code)).toEqual(expectedRows(MODULES));

    await syncModules(connection!.db, [...MODULES, EXTRA]);
    expect(await row(EXTRA.code)).toMatchObject({ retired: false });
  });

  it('MOD-001: una seconda esecuzione uguale non cambia created_at né updated_at; un nome, una descrizione o un sellable cambiati si aggiornano con updated_at, e il ritiro aggiorna updated_at', async () => {
    await syncModules(connection!.db, MODULES);
    const OLD = '2000-01-01T00:00:00Z';
    await onFresh().query('UPDATE public.modules SET created_at = $1, updated_at = $1', [OLD]);
    const stamps = async () =>
      Object.fromEntries(
        (
          await onFresh().query<{ code: string; created: string; updated: string }>(
            `SELECT code, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS created,
                    to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS updated
               FROM public.modules`,
          )
        ).rows.map((entry) => [entry.code, { created: entry.created, updated: entry.updated }]),
      );
    const unchanged = { created: '2000-01-01', updated: '2000-01-01' };

    await syncModules(connection!.db, MODULES);
    for (const [code, stamp] of Object.entries(await stamps())) expect(stamp, code).toEqual(unchanged);

    const changed = MODULES.map((entry) =>
      entry.code === 'cassa'
        ? { ...entry, name: 'Cassa rinominata', description: 'Descrizione cambiata', sellable: false }
        : entry,
    );
    await syncModules(connection!.db, changed);
    expect(await row('cassa')).toEqual({
      code: 'cassa',
      name: 'Cassa rinominata',
      description: 'Descrizione cambiata',
      sellable: false,
      retired: false,
    });
    const afterChange = await stamps();
    expect(afterChange.cassa?.created).toBe('2000-01-01');
    expect(afterChange.cassa?.updated).not.toBe('2000-01-01');
    for (const [code, stamp] of Object.entries(afterChange)) {
      if (code !== 'cassa') expect(stamp, code).toEqual(unchanged);
    }

    await onFresh().query('UPDATE public.modules SET updated_at = $1', [OLD]);
    await syncModules(
      connection!.db,
      MODULES.filter((entry) => entry.code !== 'vetrina'),
    );
    const afterRetire = await stamps();
    expect(await row('vetrina')).toMatchObject({ retired: true });
    expect(afterRetire.vetrina?.updated).not.toBe('2000-01-01');

    // Il registro vero rimette tutto com'era: cassa con i valori del manifest, vetrina attiva.
    await syncModules(connection!.db, MODULES);
    expect((await rows()).filter((entry) => entry.code !== EXTRA.code)).toEqual(expectedRows(MODULES));
  });

  it('MOD-001: la tabella rifiuta un codice fuori da ^[a-z_]+$ e un codice ripetuto; una riga nuova nasce non retired, con created_at e updated_at a now()', async () => {
    for (const code of ['Cassa', 'cassa2', 'cassa-bis', '']) {
      await expect(
        onFresh().query("INSERT INTO public.modules (code, name, description, sellable) VALUES ($1, 'x', 'x', true)", [
          code,
        ]),
        JSON.stringify(code),
      ).rejects.toMatchObject({ code: '23514' });
    }
    await expect(
      onFresh().query(
        "INSERT INTO public.modules (code, name, description, sellable) VALUES ('cassa', 'x', 'x', true)",
      ),
    ).rejects.toMatchObject({ code: '23505' });

    const client = await onFresh().connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query(
        `INSERT INTO public.modules (code, name, description, sellable) VALUES ('modulo_nuovo', 'x', 'x', true)
         RETURNING retired, created_at = now() AS created_now, updated_at = now() AS updated_now`,
      );
      expect(inserted.rows).toEqual([{ retired: false, created_now: true, updated_now: true }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('permessi su modules (database condiviso)', () => {
  it('MOD-001 NEG-012: app_user e app_worker leggono il catalogo, con i moduli del registro; non lo scrivono; app_jobs non lo legge', async () => {
    for (const role of ['app', 'worker'] as const) {
      const read = await rolePool(role).query<{ code: string }>('SELECT code FROM public.modules WHERE NOT retired');
      expect(
        read.rows.map((entry) => entry.code),
        role,
      ).toEqual(expect.arrayContaining(MODULES.map((entry) => entry.code)));
      for (const statement of [
        "INSERT INTO public.modules (code, name, description, sellable) VALUES ('scritto_da_ruolo', 'x', 'x', true)",
        "UPDATE public.modules SET name = name WHERE code = 'cassa'",
        'DELETE FROM public.modules WHERE false',
        'TRUNCATE public.modules',
      ]) {
        await expect(rolePool(role).query(statement), `${role}: ${statement}`).rejects.toMatchObject({
          code: '42501',
        });
      }
    }
    await expect(rolePool('jobs').query('SELECT code FROM public.modules')).rejects.toMatchObject({ code: '42501' });
  });
});

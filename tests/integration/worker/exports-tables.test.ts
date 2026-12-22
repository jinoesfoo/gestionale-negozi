import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { exportTables } from '@/server/exports/tables';
import { exportableColumns } from '@/server/exports/redact';
import { rolledBack } from '../../fixtures/admin-panel';
import { closeRolePools, rolePool } from '../../fixtures/db';

// La scoperta delle tabelle dell'esportazione (08 OPS-032 e §Esportazione; 02 NEG-014; note del piano di OPS-T08,
// decisione 6 (d)): exportTables(query) di src/server/exports/tables.ts, con la funzione `query` che riceve testo e
// valori e restituisce { rows } (la transazione di withShop del lavoro exports.build, qui quella del test). Restituisce
// le tabelle dello schema public con una colonna shop_id (non cancellata) e la RLS abilitata (relrowsecurity), lette da
// pg_class e pg_attribute e non da information_schema, ordinate per nome; per ognuna le colonne in ordine di attnum,
// senza quelle cancellate e senza quelle escluse da src/server/exports/redact.ts (invitations.token_hash,
// shop_secrets.ciphertext). shops non c'è (non ha shop_id: il negozio va in negozio.csv/.json), exports sì.
// Accettazione di OPS-032: una tabella di prova con shop_id e RLS compare senza cambiare il codice. Le tabelle di prova
// si creano solo dentro una transazione del proprietario (rolePool('owner')) che si annulla sempre: gli altri file
// girano in parallelo sullo stesso database e i test di separazione e dei permessi (NEG-006, NEG-012) controllano tutte
// le tabelle; le modifiche del catalogo non salvate non le vede nessun altro. Il modulo nasce in fase codice: finché
// manca, le prove falliscono.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');

afterAll(async () => {
  await closeRolePools();
});

/** Una tabella dell'esportazione come la dà exportTables (contratto della fase test). */
interface ExportTable {
  name: string;
  columns: string[];
}

/** La funzione di interrogazione di exportTables sulla transazione del test. */
function queryOn(client: PoolClient) {
  return (text: string, values?: unknown[]) => client.query(text, values);
}

/** Confronto per unità di codice, come l'ordinamento del tipo name di PostgreSQL. */
const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/**
 * Le tabelle attese, con un'interrogazione del catalogo indipendente dal codice in prova: schema public, tabelle
 * ordinarie o partizionate con la RLS abilitata e una colonna shop_id non cancellata; per ognuna le colonne non
 * cancellate in ordine di attnum, meno quelle escluse da redact.ts.
 */
async function expectedTables(client: PoolClient): Promise<{ name: string; columns: string[] }[]> {
  const result = await client.query<{ name: string; columns: string[] }>(
    `SELECT c.relname::text AS name,
            array_agg(a.attname::text ORDER BY a.attnum) AS columns
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity
        AND EXISTS (SELECT 1 FROM pg_attribute s
                     WHERE s.attrelid = c.oid AND s.attname = 'shop_id' AND s.attnum > 0 AND NOT s.attisdropped)
      GROUP BY c.relname`,
  );
  return result.rows
    .map((row) => ({ name: row.name, columns: exportableColumns(row.name, row.columns) }))
    .sort((a, b) => compareText(a.name, b.name));
}

/** Le colonne non cancellate della tabella di public, in ordine di attnum. */
async function catalogColumns(client: PoolClient, table: string): Promise<string[]> {
  const result = await client.query<{ name: string }>(
    `SELECT a.attname::text AS name
       FROM pg_attribute a
      WHERE a.attrelid = to_regclass('public.' || quote_ident($1)) AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attnum`,
    [table],
  );
  return result.rows.map((row) => row.name);
}

/** Vero se la tabella di public esiste, vista da una connessione diversa da quella della prova. */
async function tableExists(table: string): Promise<boolean> {
  const result = await owner().query<{ present: boolean }>(
    "SELECT to_regclass('public.' || quote_ident($1)) IS NOT NULL AS present",
    [table],
  );
  return result.rows[0]?.present === true;
}

describe('exportTables: la scoperta delle tabelle dell’esportazione (OPS-032)', () => {
  it('OPS-032: restituisce, ordinate per nome, esattamente le tabelle di public con shop_id e RLS abilitata, ognuna con le colonne in ordine di attnum meno quelle escluse da redact.ts; exports compare, shops no', async () => {
    await rolledBack(owner(), {}, async (client) => {
      const tables: ExportTable[] = await exportTables(queryOn(client));

      const names = tables.map((table) => table.name);
      expect(names, 'ordinate per nome').toEqual([...names].sort(compareText));
      expect(tables).toEqual(await expectedTables(client));
      expect(names).toEqual(
        expect.arrayContaining([
          'audit_log',
          'exports',
          'invitations',
          'memberships',
          'sdi_invoices',
          'shop_modules',
          'shop_secrets',
          'subscriptions',
          'terms_acceptances',
        ]),
      );
      expect(names, 'shops non ha shop_id: il negozio sta in negozio.csv e negozio.json').not.toContain('shops');
      for (const table of tables) {
        expect(table.columns, `${table.name}: la colonna shop_id c’è`).toContain('shop_id');
      }
    });
  });

  it('OPS-032 NEG-014: invitations è senza token_hash e shop_secrets senza ciphertext; le altre colonne restano, in ordine di attnum', async () => {
    await rolledBack(owner(), {}, async (client) => {
      const tables: ExportTable[] = await exportTables(queryOn(client));
      const columnsOf = (name: string) => tables.find((table) => table.name === name)?.columns;

      const invitations = await catalogColumns(client, 'invitations');
      expect(invitations, 'il catalogo ha token_hash').toContain('token_hash');
      expect(columnsOf('invitations')).toEqual(invitations.filter((column) => column !== 'token_hash'));

      const secrets = await catalogColumns(client, 'shop_secrets');
      expect(secrets, 'il catalogo ha ciphertext').toContain('ciphertext');
      expect(columnsOf('shop_secrets')).toEqual(secrets.filter((column) => column !== 'ciphertext'));

      expect(columnsOf('exports')).toEqual(await catalogColumns(client, 'exports'));
    });
  });

  it('OPS-032: una tabella di prova con shop_id e RLS, creata nella transazione, compare senza cambiare il codice, con le colonne in ordine di attnum (non alfabetico); una con shop_id senza RLS, una con RLS senza shop_id, una con shop_id cancellato e una con shop_id e RLS in un altro schema no; una colonna cancellata non compare', async () => {
    const withRls = `prova_ops_t08_rls_${RUN}`;
    const withoutRls = `prova_ops_t08_senza_rls_${RUN}`;
    const withoutShop = `prova_ops_t08_senza_negozio_${RUN}`;
    const droppedShop = `prova_ops_t08_shop_tolto_${RUN}`;
    const droppedColumn = `prova_ops_t08_colonna_tolta_${RUN}`;
    const schema = `prova_ops_t08_schema_${RUN}`;

    await rolledBack(owner(), {}, async (client) => {
      await client.query(
        `CREATE TABLE public.${withRls} (zeta text, shop_id uuid NOT NULL, alfa integer, beta jsonb);
         ALTER TABLE public.${withRls} ENABLE ROW LEVEL SECURITY;
         CREATE TABLE public.${withoutRls} (id uuid, shop_id uuid);
         CREATE TABLE public.${withoutShop} (id uuid, negozio uuid);
         ALTER TABLE public.${withoutShop} ENABLE ROW LEVEL SECURITY;
         CREATE TABLE public.${droppedShop} (id uuid, shop_id uuid);
         ALTER TABLE public.${droppedShop} DROP COLUMN shop_id;
         ALTER TABLE public.${droppedShop} ENABLE ROW LEVEL SECURITY;
         CREATE TABLE public.${droppedColumn} (id uuid, vecchia text, shop_id uuid, nuova text);
         ALTER TABLE public.${droppedColumn} DROP COLUMN vecchia;
         ALTER TABLE public.${droppedColumn} ENABLE ROW LEVEL SECURITY;
         CREATE SCHEMA ${schema};
         CREATE TABLE ${schema}.${withRls} (shop_id uuid);
         ALTER TABLE ${schema}.${withRls} ENABLE ROW LEVEL SECURITY;`,
      );

      const tables: ExportTable[] = await exportTables(queryOn(client));
      const byName = new Map(tables.map((table) => [table.name, table.columns]));

      expect(byName.get(withRls), 'la tabella di prova con shop_id e RLS').toEqual(['zeta', 'shop_id', 'alfa', 'beta']);
      expect(byName.get(droppedColumn), 'la colonna cancellata non compare').toEqual(['id', 'shop_id', 'nuova']);
      expect(byName.has(withoutRls), 'shop_id senza RLS: non si esporta mai').toBe(false);
      expect(byName.has(withoutShop), 'RLS senza shop_id').toBe(false);
      expect(byName.has(droppedShop), 'shop_id cancellato').toBe(false);
      // La tabella dell'altro schema ha lo stesso nome di quella di public: compare una volta sola, con le colonne di
      // public.
      expect(tables.filter((table) => table.name === withRls)).toHaveLength(1);
      expect(tables).toEqual(await expectedTables(client));
    });

    // La transazione si è annullata: le tabelle di prova non esistono per nessun altro.
    for (const table of [withRls, withoutRls, withoutShop, droppedShop, droppedColumn]) {
      expect(await tableExists(table), table).toBe(false);
    }
  });
});

// I negozi negozio-a e negozio-b degli e2e (02 NEG-T04, note (7) e (11) del piano). Li crea una volta per esecuzione il
// progetto `fixture-shops` di playwright.config.ts e li cancella il progetto `fixture-shops-cleanup`; le prove ne
// leggono gli id con fixtureShopId(). Scrive il ruolo proprietario: TEST_DATABASE_OWNER_URL si legge da
// .env.test.owner in un oggetto di questo modulo, mai in process.env, così non arriva al server dell'app (01 §Variabili
// d'ambiente). Il database dei test è anche quello di sviluppo, quindi vale la regola di NEG-T05 (nota (11)(c)): si
// cancellano solo i negozi con il sottodominio **e** il nome della fixture, e se un sottodominio è di un altro negozio
// ci si ferma senza cancellarlo. Un e2e successivo che usa questi negozi dipende dal progetto `fixture-shops` e non li
// crea né li cancella da sé. Gli errori nominano file e variabili, mai i valori.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { Pool } from 'pg';

export const FIXTURE_SHOPS = [
  { subdomain: 'negozio-a', name: 'Negozio A' },
  { subdomain: 'negozio-b', name: 'Negozio B' },
] as const;

export type FixtureSubdomain = (typeof FIXTURE_SHOPS)[number]['subdomain'];

const root = join(import.meta.dirname, '..', '..', '..');

let pool: Pool | undefined;

function ownerUrl(): string {
  const file = join(root, '.env.test.owner');
  if (!existsSync(file)) {
    throw new Error('Manca .env.test.owner: crealo copiando .env.test.owner.example (AVVIO.md, «Fuori da GitHub»).');
  }
  const url = parseEnv(readFileSync(file, 'utf8')).TEST_DATABASE_OWNER_URL;
  if (url === undefined || url === '') {
    throw new Error('Manca TEST_DATABASE_OWNER_URL in .env.test.owner: confrontalo con .env.test.owner.example.');
  }
  return url;
}

function owner(): Pool {
  if (pool === undefined) {
    pool = new Pool({ connectionString: ownerUrl(), max: 1 });
    pool.on('error', () => undefined);
  }
  return pool;
}

/** Cancella i negozi delle fixture rimasti da un'esecuzione interrotta, controlla i sottodomini e crea i due negozi. */
export async function createFixtureShops(): Promise<void> {
  await deleteFixtureShops();
  const taken = await owner().query<{ subdomain: string; name: string }>(
    'SELECT subdomain, name FROM public.shops WHERE subdomain = ANY($1::text[]) ORDER BY subdomain',
    [FIXTURE_SHOPS.map((shop) => shop.subdomain)],
  );
  if (taken.rows.length > 0) {
    const list = taken.rows.map((row) => `${row.subdomain} («${row.name}»)`).join(', ');
    throw new Error(
      `Sottodomini delle fixture occupati da negozi che non sono delle fixture: ${list}. Gli e2e non li cancellano: ` +
        'toglili dal database di sviluppo, o cambiane il sottodominio, e rilancia.',
    );
  }
  for (const shop of FIXTURE_SHOPS) {
    await owner().query('INSERT INTO public.shops (name, subdomain) VALUES ($1, $2)', [shop.name, shop.subdomain]);
  }
}

/** Cancella i negozi con il sottodominio e il nome delle fixture (le righe collegate seguono con ON DELETE CASCADE). */
export async function deleteFixtureShops(): Promise<void> {
  for (const shop of FIXTURE_SHOPS) {
    await owner().query('DELETE FROM public.shops WHERE subdomain = $1 AND name = $2', [shop.subdomain, shop.name]);
  }
}

/** L'id del negozio delle fixture con il sottodominio dato. */
export async function fixtureShopId(subdomain: FixtureSubdomain): Promise<string> {
  const shop = FIXTURE_SHOPS.find((candidate) => candidate.subdomain === subdomain);
  if (shop === undefined) throw new Error(`Nessun negozio delle fixture con il sottodominio ${subdomain}.`);
  const result = await owner().query<{ id: string }>(
    'SELECT id::text AS id FROM public.shops WHERE subdomain = $1 AND name = $2',
    [shop.subdomain, shop.name],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error(
      `Manca il negozio ${subdomain} delle prove: lo crea il progetto fixture-shops di playwright.config.ts.`,
    );
  }
  return id;
}

/** Chiude la connessione del proprietario (da chiamare in afterAll). */
export async function closeFixtureShops(): Promise<void> {
  const open = pool;
  pool = undefined;
  await open?.end();
}

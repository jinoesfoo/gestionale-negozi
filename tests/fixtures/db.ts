// Client del database per ruolo, per i test di integrazione (01 §Variabili d'ambiente, 00 R-DATI-3: i test sono
// l'eccezione dichiarata alla regola sul client). Ogni ruolo ha la sua connessione, presa dalle variabili caricate dal
// setup: owner (app_owner, solo fixture e controlli del catalogo e dei permessi), app (app_user), worker (app_worker),
// jobs (app_jobs). Gli errori nominano le variabili, mai i valori.
import { Pool } from 'pg';

const ROLE_URL = {
  owner: 'TEST_DATABASE_OWNER_URL',
  app: 'TEST_DATABASE_APP_URL',
  worker: 'TEST_DATABASE_WORKER_URL',
  jobs: 'TEST_DATABASE_JOBS_URL',
} as const;

export type TestRole = keyof typeof ROLE_URL;

/** L'indirizzo del database per il ruolo; con `database`, lo stesso indirizzo verso un altro database. */
export function testDatabaseUrl(role: TestRole, database?: string): string {
  const name = ROLE_URL[role];
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`Manca ${name}: il setup dei test di integrazione carica .env.test e .env.test.owner.`);
  }
  if (database === undefined) return value;
  const url = new URL(value);
  url.pathname = `/${database}`;
  return url.toString();
}

const pools = new Map<string, Pool>();

/** Un pool per ruolo (e per database), creato al primo uso e riusato nel file di test. */
export function rolePool(role: TestRole, database?: string): Pool {
  const key = `${role}/${database ?? ''}`;
  let pool = pools.get(key);
  if (pool === undefined) {
    pool = new Pool({ connectionString: testDatabaseUrl(role, database), max: 2 });
    pools.set(key, pool);
  }
  return pool;
}

/** Chiude i pool aperti da rolePool (da chiamare in afterAll). */
export async function closeRolePools(): Promise<void> {
  const open = [...pools.values()];
  pools.clear();
  await Promise.all(open.map((pool) => pool.end()));
}

/** Chi può eseguire una query: un Pool, un Client o un finto delle prove. */
interface Queryable {
  query(text: string): Promise<unknown>;
}

/** I codici di PostgreSQL per cui il DROP DATABASE … WITH (FORCE) si riprova (ACC-T08, note del piano, punto 5). */
const DROP_RETRY_CODES: ReadonlySet<string> = new Set([
  // «permission denied to terminate process»: un processo di autovacuum al lavoro sul database appena migrato, che il
  // ruolo proprietario (non superutente) non può terminare; finisce da sé in poco tempo.
  '42501',
  // database ancora in uso da un'altra connessione.
  '55006',
]);

/** Nuovi tentativi e attesa fra l'uno e l'altro: al più 5 secondi in tutto. */
export const DROP_DATABASE_ATTEMPTS = 20;
export const DROP_DATABASE_WAIT_MS = 250;

/**
 * Cancella un database usa e getta dei test (NEG-006 e gli altri test con un database nuovo): `DROP DATABASE IF EXISTS
 * <nome> WITH (FORCE)`, riprovato fino a DROP_DATABASE_ATTEMPTS volte, con DROP_DATABASE_WAIT_MS di attesa, se
 * PostgreSQL risponde 42501 o 55006; con un altro errore, o all'ultimo tentativo, l'errore esce. Il nome è un
 * identificatore scritto dal test (lettere minuscole, cifre e «_»), mai un valore esterno.
 */
export async function dropDatabase(
  client: Queryable,
  name: string,
  options: { wait?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error('Nome del database usa e getta non valido.');
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 1; ; attempt += 1) {
    try {
      await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      return;
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (attempt >= DROP_DATABASE_ATTEMPTS || typeof code !== 'string' || !DROP_RETRY_CODES.has(code)) throw error;
      await wait(DROP_DATABASE_WAIT_MS);
    }
  }
}

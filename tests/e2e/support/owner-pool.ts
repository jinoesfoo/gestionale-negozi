// La connessione del proprietario per le prove di joo negli e2e (03 ACC-T01): scrive gli utenti delle prove
// (tests/fixtures/auth.ts). Come tests/e2e/support/fixture-shops.ts, di NEG-T04, legge TEST_DATABASE_OWNER_URL da
// .env.test.owner in un oggetto di questo modulo, mai in process.env, così non arriva al server dell'app (01 §Variabili
// d'ambiente); è una connessione separata, che la prova chiude con closeOwnerPool. Gli errori nominano file e
// variabili, mai i valori.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { Pool } from 'pg';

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

/** La connessione del proprietario, aperta al primo uso. */
export function ownerPool(): Pool {
  if (pool === undefined) {
    pool = new Pool({ connectionString: ownerUrl(), max: 1 });
    pool.on('error', () => undefined);
  }
  return pool;
}

/** Chiude la connessione, se è aperta. */
export async function closeOwnerPool(): Promise<void> {
  const open = pool;
  pool = undefined;
  await open?.end();
}

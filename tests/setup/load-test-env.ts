// Ambiente dei test di integrazione (01 §Variabili d'ambiente). Carica .env.test (credenziali dei ruoli di runtime e
// variabili di app e worker con valori di prova) e .env.test.owner (solo TEST_DATABASE_OWNER_URL, per
// tests/fixtures/db.ts), poi copia in DATABASE_URL la connessione del ruolo del processo simulato. Gira come setup del
// progetto Vitest, prima che i test importino il codice. Gli errori nominano file e variabili, mai i valori.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeIP } from '@better-auth/core/utils/ip';

const root = join(import.meta.dirname, '..', '..');

/** L'indirizzo che Better Auth vede per le richieste dei test d'integrazione, senza x-forwarded-for (03 ACC-004). */
const INTEGRATION_IP = '127.0.0.1';

const ENV_FILES = ['.env.test', '.env.test.owner'];

const ROLE_URL = {
  app: 'TEST_DATABASE_APP_URL',
  worker: 'TEST_DATABASE_WORKER_URL',
} as const;

export function loadTestEnv(role: keyof typeof ROLE_URL): void {
  for (const file of ENV_FILES) {
    const path = join(root, file);
    if (!existsSync(path)) {
      throw new Error(`Manca ${file}: crealo copiando ${file}.example (AVVIO.md, «Fuori da GitHub»).`);
    }
    process.loadEnvFile(path);
  }
  const name = ROLE_URL[role];
  const url = process.env[name];
  if (url === undefined || url === '') {
    throw new Error(`Manca ${name} in .env.test: confrontalo con .env.test.example.`);
  }
  // Da ACC-T04 il limitatore di Better Auth è acceso in ogni ambiente (03 ACC-004): senza l'IP esente, tutti i test che
  // entrano da 127.0.0.1 condividerebbero i contatori e riceverebbero 429 a caso. Le richieste dei test d'integrazione
  // non hanno x-forwarded-for, e con NODE_ENV=test Better Auth le attribuisce sempre a 127.0.0.1: la variabile deve
  // valere quell'indirizzo, non l'alternativa IPv6 dell'esempio, che serve solo a un server che ascolta su ::1 (03,
  // nota (3) del piano di ACC-T04 e note della fase test). Vuota vale come mancante; il messaggio non riporta il valore.
  const allowed = (process.env.AUTH_RATE_LIMIT_TEST_ALLOW_IP ?? '').trim();
  if (allowed === '' || normalizeIP(allowed) !== INTEGRATION_IP) {
    throw new Error(
      'AUTH_RATE_LIMIT_TEST_ALLOW_IP in .env.test manca o non è l’indirizzo da cui entrano i test d’integrazione: ' +
        'scrivi la riga di .env.test.example (03 ACC-004).',
    );
  }
  process.env.DATABASE_URL = url;
}

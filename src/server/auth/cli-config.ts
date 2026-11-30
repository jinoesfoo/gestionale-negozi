// Punto d'ingresso di `auth generate` (CLI di Better Auth), che cerca un modulo con l'export `auth`: la stessa
// configurazione e lo stesso adattatore del runtime (03 §Better Auth; ACC-T01). Si lancia con le variabili di
// .env.app.example: il pool del database non si collega finché nessuno lo usa, e generate non lo usa.
//   node --env-file=.env.app.example node_modules/auth/dist/index.mjs generate \
//     --config src/server/auth/cli-config.ts --output src/server/db/schema/auth.ts
// Lo schema generato si rilegge a mano: le date diventano timestamptz (withTimezone: true).
import { getAuth } from './auth';

export const auth = getAuth();

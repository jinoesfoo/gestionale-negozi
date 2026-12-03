// Guasti simulati del database nei test d'integrazione (00 §4.2; 03, riga di ACC-T03, nota (l) della quinta revisione
// e nota (o) della sesta). Il guasto si simula nel pool dell'app: pool.query rifiuta, con un errore di PostgreSQL, le
// sole query i cui parametri (il secondo argomento, come lo passano drizzle-orm e le query di
// src/server/db/auth-counters.ts) soddisfano la condizione data; le altre vanno avanti. Le transazioni con una
// connessione presa dal pool (client.query, per esempio startFactorEnrollRequest) non passano da qui. Lo spy si
// ripristina alla fine della chiamata, solo se è ancora al suo posto (tests/fixtures/console.ts); i file che lo usano lo
// ripristinano anche in afterEach (vi.restoreAllMocks).
import { DatabaseError } from 'pg';
import { vi } from 'vitest';
import { getPool } from '@/server/db/client';

/** Il codice SQLSTATE del guasto simulato: connessione chiusa dall'amministratore del database. */
export const FAILURE_CODE = '57P01';

/** L'errore di PostgreSQL come lo restituisce pg: DatabaseError con severity e codice SQLSTATE. */
export function pgFailure(): Error {
  return Object.assign(new DatabaseError('terminating connection due to administrator command', 0, 'error'), {
    severity: 'FATAL',
    code: FAILURE_CODE,
  });
}

/** Esegue `run` con il pool dell'app che rifiuta le query i cui parametri soddisfano `fails`; le altre vanno avanti. */
export async function withQueryFailure<T>(
  fails: (params: readonly unknown[]) => boolean,
  run: () => Promise<T>,
): Promise<T> {
  const pool = getPool();
  const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(pool, 'query').mockImplementation(((...args: unknown[]) => {
    const params = args[1];
    return Array.isArray(params) && fails(params) ? Promise.reject(pgFailure()) : query(...args);
  }) as never);
  try {
    return await run();
  } finally {
    // Solo se è ancora al suo posto: dopo un test scaduto l'afterEach l'ha già ripristinato, e il test successivo può
    // averne messo uno suo.
    if (Object.is(pool.query, spy)) spy.mockRestore();
  }
}

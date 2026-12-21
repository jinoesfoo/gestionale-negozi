// Query della pulizia notturna degli accessi, il lavoro auth.cleanupLoginFailures (03 ACC-004 e ACC-008, §Better Auth
// e §Tabelle; 02 §Funzioni di piattaforma, two_factor_purge_unverified; ACC-T04, nota (7) del piano). Connessione del
// processo (DATABASE_URL): nel worker app_worker, che su login_failures e two_factor_failures ha solo SELECT e DELETE e
// su twoFactor nessun permesso, perché le righe non verificate le cancella la funzione di piattaforma. Ogni
// cancellazione è un'istruzione a sé, senza transazione: una pulizia interrotta a metà la completa il giro successivo.
// Le età si contano con l'orologio del database (00 §5). Gli errori escono come DbError, senza valori (00 §4.2).
import { getPool } from './client';
import { toDbError } from './errors';

/** Il numero di righe toccate dall'istruzione. */
async function affectedRows(text: string, values: unknown[]): Promise<number> {
  try {
    return (await getPool().query(text, values)).rowCount ?? 0;
  } catch (error) {
    throw toDbError(error);
  }
}

/** Cancella le righe di login_failures con failed_at più vecchia delle ore date; restituisce quante. */
export async function deleteOldLoginFailures(olderThanHours: number): Promise<number> {
  return affectedRows('DELETE FROM public.login_failures WHERE failed_at < now() - make_interval(hours => $1::int)', [
    olderThanHours,
  ]);
}

/** Cancella le righe di two_factor_failures con last_failure_at più vecchia delle ore date; restituisce quante. */
export async function deleteOldTwoFactorFailures(olderThanHours: number): Promise<number> {
  return affectedRows(
    'DELETE FROM public.two_factor_failures WHERE last_failure_at < now() - make_interval(hours => $1::int)',
    [olderThanHours],
  );
}

/**
 * two_factor_purge_unverified() (02 §Funzioni di piattaforma, W): cancella le righe di twoFactor con "verified" = false
 * e pending_since più vecchia di 15 minuti; restituisce quante.
 */
export async function purgeUnverifiedTwoFactor(): Promise<number> {
  try {
    const result = await getPool().query<{ purged: number }>('SELECT public.two_factor_purge_unverified() AS purged');
    return result.rows[0]?.purged ?? 0;
  } catch (error) {
    throw toDbError(error);
  }
}

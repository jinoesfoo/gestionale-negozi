// Il blocco dell'account di admin:reset-2fa (03 ACC-014, r. 111, r. 113 e r. 183; nota (8) del piano di ACC-T04b): la
// riga account-reset-lock:<id> di verification, scritta dal comando. Si legge con internalAdapter.findVerificationValue
// (nessun SQL nuovo), che restituisce anche le righe scadute: il blocco vale solo con value uguale all'id dell'utente ed
// expiresAt nel futuro. La lettura fallisce chiusa: senza l'adattatore, o con una lettura non riuscita, l'errore risale
// e la richiesta si ferma (mai il 409, mai un controllo saltato). La leggono la nascita delle sessioni, l'hook prima
// degli endpoint di sessionPolicy, pwnedCheck, la registrazione della passkey e la route del numero di recupero.
import { APIError } from 'better-auth';
import { ACCOUNT_RESET_LOCK_PREFIX } from '@/server/db/two-factor-reset';

export const ACCOUNT_RESET_IN_PROGRESS = 'ACCOUNT_RESET_IN_PROGRESS';

/** Il messaggio del 409, in italiano: la pagina lo mostra così com'è (errorMessage di src/lib/auth-client.ts). */
export const ACCOUNT_RESET_IN_PROGRESS_MESSAGE =
  'Su questo account è in corso il ripristino dei metodi di accesso: riprova fra qualche minuto.';

/** La riga di verification, come la restituisce findVerificationValue. */
interface LockRow {
  value: string;
  expiresAt: Date | string;
}

/** La parte dell'adattatore interno di Better Auth che serve qui. */
export interface ResetLockReader {
  findVerificationValue(identifier: string): Promise<LockRow | null | undefined>;
}

/** L'errore delle richieste fermate dal blocco: 409 ACCOUNT_RESET_IN_PROGRESS. */
export function accountResetInProgress(): APIError {
  return new APIError('CONFLICT', { code: ACCOUNT_RESET_IN_PROGRESS, message: ACCOUNT_RESET_IN_PROGRESS_MESSAGE });
}

/**
 * true se admin:reset-2fa blocca adesso l'account dell'utente. Lancia se il blocco non si può leggere: chi chiama lascia
 * risalire l'errore, così la richiesta si ferma.
 */
export async function isAccountResetLocked(
  adapter: ResetLockReader | null | undefined,
  userId: string,
  now: Date = new Date(),
): Promise<boolean> {
  if (!adapter || typeof adapter.findVerificationValue !== 'function') {
    throw new Error("Blocco di admin:reset-2fa non leggibile: manca l'adattatore interno di Better Auth.");
  }
  const row = await adapter.findVerificationValue(`${ACCOUNT_RESET_LOCK_PREFIX}${userId}`);
  if (!row) return false;
  return row.value === userId && new Date(row.expiresAt).getTime() > now.getTime();
}

/** Rifiuta con il 409 se admin:reset-2fa blocca l'account; lancia l'errore della lettura se il blocco non si legge. */
export async function assertNoAccountResetLock(
  adapter: ResetLockReader | null | undefined,
  userId: string,
): Promise<void> {
  if (await isAccountResetLocked(adapter, userId)) throw accountResetInProgress();
}

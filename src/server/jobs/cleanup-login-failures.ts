// Il lavoro `auth.cleanupLoginFailures` (03 ACC-004 e ACC-008, §Better Auth; 02 two_factor_purge_unverified; 05
// §Lavori periodici; ACC-T04, nota (7) del piano e (a) della fase test). Ogni giorno alle 4:30 di Roma, dopo il backup
// delle 3:30: cancella le righe di login_failures con failed_at più vecchia di 1 giorno e quelle di
// two_factor_failures con last_failure_at più vecchia di 48 ore, poi chiama two_factor_purge_unverified(), che cancella
// le righe di twoFactor non verificate da più di 15 minuti. Usa il pool del processo: nel worker app_worker. Sono
// scritture di servizio esenti dal registro (OPS-020, src/config/audit-exempt.ts). Gestore e pianificazione li
// registra registry.ts.
import { errorMessage } from '@/lib/errors';
import {
  deleteOldLoginFailures,
  deleteOldTwoFactorFailures,
  purgeUnverifiedTwoFactor,
} from '@/server/db/login-cleanup';

/** La coda del lavoro (05 §Lavori periodici; la crea ensureQueues). */
export const CLEANUP_LOGIN_FAILURES_QUEUE = 'auth.cleanupLoginFailures';
/** Ogni giorno alle 4:30, nel fuso delle pianificazioni (Europe/Rome). */
export const CLEANUP_LOGIN_FAILURES_CRON = '30 4 * * *';

/** Le righe di login_failures restano 1 giorno: il ritardo per email conta solo quelle degli ultimi 15 minuti. */
const LOGIN_FAILURES_RETENTION_HOURS = 24;
/** Le righe di two_factor_failures restano 48 ore dall'ultimo tentativo: la finestra del contatore è di 24 ore. */
const TWO_FACTOR_FAILURES_RETENTION_HOURS = 48;

/** Le righe cancellate, per tabella: l'esito del lavoro in pgboss.job (solo conteggi, nessun dato). */
export interface CleanupLoginFailuresResult {
  loginFailures: number;
  twoFactorFailures: number;
  unverifiedTwoFactor: number;
}

/** Esegue la pulizia, nell'ordine della specifica; un errore fa fallire il lavoro, che pg-boss ripete. */
export async function cleanupLoginFailures(): Promise<CleanupLoginFailuresResult> {
  try {
    const loginFailures = await deleteOldLoginFailures(LOGIN_FAILURES_RETENTION_HOURS);
    const twoFactorFailures = await deleteOldTwoFactorFailures(TWO_FACTOR_FAILURES_RETENTION_HOURS);
    const unverifiedTwoFactor = await purgeUnverifiedTwoFactor();
    return { loginFailures, twoFactorFailures, unverifiedTwoFactor };
  } catch (error) {
    // Gli errori del database escono come DbError, senza valori (00 §4.2).
    console.error(`Lavoro ${CLEANUP_LOGIN_FAILURES_QUEUE} non riuscito: ${errorMessage(error)}`);
    throw error;
  }
}

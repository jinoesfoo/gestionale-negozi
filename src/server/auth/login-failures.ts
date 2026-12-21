// Ritardo per email dei login con password (03 ACC-004, «per email», e §Better Auth, «Il ritardo per email di
// ACC-004»; ACC-T04, nota (5) del piano e note della fase test (a), (e), (i), (j) e (m)).
// - Con n righe di login_failures dell'email negli ultimi 15 minuti, il tentativo con password attende
//   loginDelaySeconds(n): niente sotto i 5 fallimenti, poi min(2^(n−4), 30) secondi. L'attesa è un timer JavaScript
//   dopo il conteggio, che è un'istruzione sola del pool: durante l'attesa la richiesta non tiene connessioni.
// - Una riga si scrive solo per il 401 INVALID_EMAIL_OR_PASSWORD (utente inesistente, senza password o password
//   sbagliata, con la stessa risposta); un login con password riuscito cancella tutte le righe dell'email, anche con
//   la risposta { twoFactorRedirect } di un utente con il TOTP. Il login con passkey non le tocca.
// - email_hash è l'HMAC-SHA-256 esadecimale dell'email in minuscolo con una chiave derivata dal segreto di Better Auth:
//   il digest dell'HMAC-SHA-256 dell'etichetta `login-failures` con il segreto, così l'hash non si confonde con le firme
//   dei cookie, calcolate con lo stesso segreto, e non si rovescia con un elenco di indirizzi (00 §1).
// Le scritture dopo l'endpoint non cambiano la risposta: se falliscono resta solo il log, senza l'indirizzo né l'hash.
import { createHmac } from 'node:crypto';
import { platform } from '@/config/platform';
import { withoutAddress } from '@/lib/errors';
import { countLoginFailures, deleteLoginFailures, insertLoginFailure } from '@/server/db/auth-counters';

/** I secondi di attesa del tentativo che segue `failures` fallimenti nella finestra. */
export function loginDelaySeconds(failures: number): number {
  const { delayAfter, maxDelaySeconds } = platform.loginFailures;
  if (failures < delayAfter) return 0;
  return Math.min(2 ** (failures - delayAfter + 1), maxDelaySeconds);
}

/** email_hash di login_failures per l'email (in qualunque maiuscolo) e il segreto di Better Auth. */
export function loginFailureEmailHash(email: string, secret: string): string {
  const key = createHmac('sha256', secret).update('login-failures').digest();
  return createHmac('sha256', key).update(email.toLowerCase()).digest('hex');
}

/**
 * L'attesa prima di un login con password (hook prima di /sign-in/email, ultimo passo): conta i fallimenti recenti
 * dell'email e attende i secondi dovuti. Se il conteggio non riesce l'errore risale e la richiesta si ferma con 500.
 */
export async function delayPasswordLogin(email: string, secret: string): Promise<void> {
  const failures = await countLoginFailures(loginFailureEmailHash(email, secret), platform.loginFailures.windowMinutes);
  const seconds = loginDelaySeconds(failures);
  if (seconds > 0) await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}

/**
 * L'esito di un login con password (hook dopo /sign-in/email): `failed` scrive una riga, `succeeded` cancella le righe
 * dell'email. Un errore del database resta nel log, con la causa e senza l'indirizzo.
 */
export async function recordPasswordLogin(
  outcome: 'failed' | 'succeeded',
  email: string,
  secret: string,
): Promise<void> {
  const emailHash = loginFailureEmailHash(email, secret);
  try {
    if (outcome === 'failed') await insertLoginFailure(emailHash);
    else await deleteLoginFailures(emailHash);
  } catch (error) {
    const what =
      outcome === 'failed' ? 'la riga del login fallito non è stata scritta' : 'le righe non sono state cancellate';
    console.error(`Ritardo per email dei login: ${what} (${withoutAddress(error, email)}).`);
  }
}

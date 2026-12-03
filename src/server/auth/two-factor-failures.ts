// Contatore per utente dei fallimenti del secondo fattore all'accesso (03 ACC-004, §Plugin `sessionPolicy`, «Contatore
// per utente del secondo fattore», §Tabelle `two_factor_failures`; ACC-T04, nota (6) del piano e note della fase test
// (a), (c), (i), (j) e (k)).
// - Prima di /two-factor/verify-totp senza sessione (login) e di /two-factor/verify-backup-code, come ultimo controllo
//   prima dell'endpoint, l'hook ricava l'utente dalla sessione provvisoria del TOTP (cookie firmato two_factor e riga
//   2fa-<id> non scaduta) e riserva il tentativo con un'istruzione atomica (auth-counters.ts). Senza riserva risponde
//   429: TWO_FACTOR_LOCKED oltre i 30 tentativi della finestra di 24 ore, altrimenti TWO_FACTOR_SLOW_DOWN, sempre con
//   Retry-After (twoFactorRefusal); i rifiuti non contano.
// - Dal decimo tentativo contato l'hook prenota l'avviso della finestra (alerted_at) e accoda l'email «tentativi
//   falliti»; se la lettura dell'indirizzo o l'accodamento non riescono, l'avviso si libera e riparte al tentativo
//   successivo, e il tentativo prosegue in ogni caso.
// - Dopo una verifica riuscita (sessione definitiva) l'hook dopo cancella la riga; se non riesce resta solo il log.
import { APIError, type GenericEndpointContext } from 'better-auth';
import { platform } from '@/config/platform';
import { withoutAddress } from '@/lib/errors';
import {
  bookTwoFactorAlert,
  clearTwoFactorFailures,
  readTwoFactorFailures,
  releaseTwoFactorAlert,
  reserveTwoFactorAttempt,
} from '@/server/db/auth-counters';
import { enqueueEmail } from '@/server/email/enqueue';
import { getAppBoss } from '@/server/jobs/app-boss';

const SECOND_MS = 1000;
const HOUR_MS = 60 * 60 * SECOND_MS;

/** La riga del contatore riletta dopo una riserva rifiutata. */
export interface TwoFactorFailureRow {
  count: number;
  windowStart: Date;
  lastFailureAt: Date;
}

export type TwoFactorRefusalCode = 'TWO_FACTOR_LOCKED' | 'TWO_FACTOR_SLOW_DOWN';

export interface TwoFactorRefusal {
  code: TwoFactorRefusalCode;
  /** I secondi di Retry-After: arrotondati per eccesso, almeno 1. */
  retryAfterSeconds: number;
}

/**
 * Il rifiuto di un tentativo che la riserva non ha contato (funzione pura): con almeno lockAfter tentativi
 * TWO_FACTOR_LOCKED fino alla fine della finestra (window_start + windowHours), altrimenti TWO_FACTOR_SLOW_DOWN fino a
 * last_failure_at + min(2^(count − slowdownAfter), maxDelaySeconds) secondi. Se la riga è sparita, TWO_FACTOR_SLOW_DOWN
 * con 1 secondo.
 */
export function twoFactorRefusal(row: TwoFactorFailureRow | null, now: Date): TwoFactorRefusal {
  if (row === null) return { code: 'TWO_FACTOR_SLOW_DOWN', retryAfterSeconds: 1 };
  const { lockAfter, windowHours, slowdownAfter, maxDelaySeconds } = platform.twoFactorFailures;
  const secondsUntil = (endMs: number) => Math.max(1, Math.ceil((endMs - now.getTime()) / SECOND_MS));
  if (row.count >= lockAfter) {
    return {
      code: 'TWO_FACTOR_LOCKED',
      retryAfterSeconds: secondsUntil(row.windowStart.getTime() + windowHours * HOUR_MS),
    };
  }
  const waitMs = Math.min(2 ** (row.count - slowdownAfter), maxDelaySeconds) * SECOND_MS;
  return { code: 'TWO_FACTOR_SLOW_DOWN', retryAfterSeconds: secondsUntil(row.lastFailureAt.getTime() + waitMs) };
}

/** Il messaggio italiano del rifiuto: quanto aspettare, e per il blocco anche la passkey, che il blocco non tocca. */
export function twoFactorRefusalMessage(refusal: TwoFactorRefusal): string {
  if (refusal.code === 'TWO_FACTOR_LOCKED') {
    return (
      'Troppi codici sbagliati: l’accesso con il codice è bloccato per un massimo di 24 ore. ' +
      'Puoi entrare subito con la passkey, se ne hai una.'
    );
  }
  const seconds = refusal.retryAfterSeconds;
  return `Troppi codici sbagliati: aspetta ${seconds} ${seconds === 1 ? 'secondo' : 'secondi'} e riprova.`;
}

/** Il messaggio d'errore per il log, senza l'indirizzo dato e senza nessun altro indirizzo email (00 §4.2). */
function withoutAddresses(error: unknown, email: string): string {
  return withoutAddress(error, email).replace(/[^\s@<>()[\]{},;:"']+@[^\s@<>()[\]{},;:"']+/g, '<indirizzo>');
}

/** I link dell'email «tentativi falliti». */
export interface TwoFactorAlertLinks {
  recoveryUrl: string;
  securityUrl: string;
}

/** L'utente della sessione provvisoria del TOTP della richiesta, o null senza un cookie two_factor valido. */
export async function pendingTwoFactorUser(ctx: GenericEndpointContext): Promise<string | null> {
  const cookie = ctx.context.createAuthCookie('two_factor');
  const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
  if (typeof identifier !== 'string' || identifier === '') return null;
  const row = await ctx.context.internalAdapter.findVerificationValue(identifier);
  if (row === null || row === undefined) return null;
  if (!(new Date(row.expiresAt).getTime() > Date.now())) return null;
  return typeof row.value === 'string' && row.value !== '' ? row.value : null;
}

/**
 * Riserva il tentativo dell'utente, oppure lancia il 429 con Retry-After (gli header viaggiano nel terzo argomento
 * dell'APIError: in 1.7.29 quelli scritti con ctx.setHeader in un hook prima si perdono). Con una riserva dal decimo
 * tentativo in su, l'avviso della finestra.
 */
export async function reserveTwoFactorLoginAttempt(
  ctx: GenericEndpointContext,
  userId: string,
  links: TwoFactorAlertLinks,
): Promise<void> {
  const limits = platform.twoFactorFailures;
  const count = await reserveTwoFactorAttempt(userId, limits);
  if (count === null) {
    const refusal = twoFactorRefusal(await readTwoFactorFailures(userId), new Date());
    throw new APIError(
      'TOO_MANY_REQUESTS',
      { code: refusal.code, message: twoFactorRefusalMessage(refusal) },
      { 'Retry-After': String(refusal.retryAfterSeconds) },
    );
  }
  if (count >= limits.alertEmailAt) await alertTwoFactorFailures(ctx, userId, count, links);
}

/**
 * L'avviso «tentativi falliti», una volta per finestra: prenota alerted_at, poi legge l'indirizzo e accoda l'email. Se
 * qualcosa non riesce il log scrive la causa senza l'indirizzo e l'avviso prenotato si libera; il tentativo prosegue.
 */
async function alertTwoFactorFailures(
  ctx: GenericEndpointContext,
  userId: string,
  attempts: number,
  links: TwoFactorAlertLinks,
): Promise<void> {
  let booked = false;
  let email = '';
  try {
    booked = await bookTwoFactorAlert(userId, platform.twoFactorFailures.alertEmailAt);
    if (!booked) return;
    const at = new Date().toISOString();
    const user = await ctx.context.internalAdapter.findUserById(userId);
    if (user === null) throw new Error('utente non trovato');
    email = user.email;
    await enqueueEmail(await getAppBoss(), {
      to: email,
      template: 'two-factor-failures',
      data: { at, attempts, recoveryUrl: links.recoveryUrl, securityUrl: links.securityUrl },
    });
  } catch (error) {
    console.error(
      `Contatore del secondo fattore: l'avviso dei tentativi falliti non è stato accodato ` +
        `(${withoutAddresses(error, email)}); riparte al prossimo tentativo.`,
    );
    if (booked) {
      await releaseTwoFactorAlert(userId).catch((releaseError: unknown) => {
        console.error(
          `Contatore del secondo fattore: l'avviso prenotato non è stato liberato ` +
            `(${withoutAddresses(releaseError, email)}).`,
        );
      });
    }
  }
}

/** Dopo una verifica riuscita: la riga del contatore si cancella; se non riesce resta solo il log. */
export async function clearTwoFactorLoginFailures(userId: string): Promise<void> {
  try {
    await clearTwoFactorFailures(userId);
  } catch (error) {
    console.error(
      `Contatore del secondo fattore: la riga non è stata cancellata dopo l'accesso riuscito ` +
        `(${withoutAddresses(error, '')}); scade con la finestra o con la pulizia notturna.`,
    );
  }
}

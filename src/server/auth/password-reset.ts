// Recupero della password (03 ACC-013, §Better Auth, righe `emailAndPassword` e `verification`; 00 §4.3; ACC-T04, nota
// (8) del piano e note della fase test (a), (i) e (k)).
// - Forma salvata dei link: Better Auth 1.7.29 scrive il link in verification con l'identificatore
//   `reset-password:<token>`; con verification.storeIdentifier salva e cerca al suo posto hashResetIdentifier, cioè
//   `reset-password-sha256:` seguito dallo SHA-256 in base64url dell'identificatore intero. La forma salvata non comincia
//   mai con `reset-password:`: ricerca e consumo riprovano anche con l'identificatore in chiaro, e una riga salvata con
//   quel prefisso varrebbe come token. Il prefisso resta leggibile per cancellare gli altri link dell'utente.
// - Chi riceve un link (databaseHooks.verification.create.before, solo sulle righe del link scritte dentro
//   /request-password-reset): nessuna riga, cioè nessun link e nessuna email, a un utente senza una password
//   (resetCredentialPassword gliene creerebbe una) e quando l'invio non si riserva (al più un link ogni
//   platform.passwordReset.minIntervalSeconds per account, da qualunque indirizzo arrivino le richieste). La risposta di
//   Better Auth resta la stessa in ogni caso.
// - sendResetPassword accoda il link (nei segreti del lavoro, mai in chiaro); se non si accoda, log senza l'indirizzo
//   e riserva cancellata, così l'utente può chiedere subito un altro link.
// - onPasswordReset, dopo la scrittura della password e la revoca delle sessioni: cancella le sessioni provvisorie del
//   TOTP e gli altri link dell'utente, scrive password_reset, accoda la conferma; se la cancellazione non riesce gli
//   altri due passi si fanno lo stesso e poi l'errore risale (500); se non si scrive la riga, l'email non parte.
import { createHash } from 'node:crypto';
import { tryGetCurrentAuthEndpointContext } from '@better-auth/core/context';
import type { GenericEndpointContext } from 'better-auth';
import { platform } from '@/config/platform';
import { withoutAddress } from '@/lib/errors';
import {
  deletePendingVerifications,
  releasePasswordResetEmail,
  reservePasswordResetEmail,
} from '@/server/db/auth-counters';
import { auditUser } from '@/server/db/platform-audit';
import { enqueueEmail } from '@/server/email/enqueue';
import { getAppBoss } from '@/server/jobs/app-boss';
import { loginHosts } from './host-endpoints';
import { requestMeta } from './request-meta';

/** Il prefisso salvato dei link di recupero. */
export const RESET_STORED_PREFIX = 'reset-password-sha256:';

/** Il prefisso dell'identificatore in chiaro dei link, quello che Better Auth passa a storeIdentifier. */
const RESET_IDENTIFIER_PREFIX = 'reset-password:';

/** La forma salvata dell'identificatore `reset-password:<token>` (funzione `hash` di storeIdentifier). */
export async function hashResetIdentifier(identifier: string): Promise<string> {
  return `${RESET_STORED_PREFIX}${createHash('sha256').update(identifier).digest('base64url')}`;
}

/** verification.storeIdentifier: solo i link di recupero si salvano come hash, le altre righe restano in chiaro. */
export const RESET_STORE_IDENTIFIER = {
  default: 'plain',
  overrides: { [RESET_IDENTIFIER_PREFIX]: { hash: hashResetIdentifier } },
} as const;

/** La riga di verification che Better Auth sta per scrivere, con l'identificatore già nella forma salvata. */
interface PendingVerification {
  identifier: string;
  value: string;
}

/** L'email del corpo della richiesta, per toglierla dal log. */
function bodyEmail(context: GenericEndpointContext): string {
  const email = (context.body as { email?: unknown } | undefined)?.email;
  return typeof email === 'string' ? email : '';
}

/**
 * databaseHooks.verification.create.before: decide chi riceve un link di recupero. Agisce solo sulle righe del link
 * scritte dentro /request-password-reset; restituisce false (nessuna riga: Better Auth non chiama sendResetPassword e
 * risponde allo stesso modo) se l'utente non ha una password o se l'invio non si riserva, anche per un errore, che resta
 * nel log senza l'indirizzo. Non cambia mai identifier né value.
 */
export async function beforeResetLinkCreate(
  verification: PendingVerification,
  context: GenericEndpointContext | null | undefined,
): Promise<false | undefined> {
  if (!verification.identifier.startsWith(RESET_STORED_PREFIX)) return undefined;
  if (context === null || context === undefined || context.path !== '/request-password-reset') return undefined;
  const userId = verification.value;
  try {
    const account = await context.context.internalAdapter.findCredentialAccount(userId);
    if (!account?.password) return false;
    const reserved = await reservePasswordResetEmail(userId, platform.passwordReset.minIntervalSeconds);
    return reserved ? undefined : false;
  } catch (error) {
    console.error(
      `Recupero della password: il link non è stato preparato (${withoutAddress(error, bodyEmail(context))}).`,
    );
    return false;
  }
}

interface ResetUser {
  id: string;
  email: string;
}

/** sendResetPassword e onPasswordReset di Better Auth, con i link del dominio dato. */
export function passwordResetCallbacks(publicBaseDomain: string) {
  const appUrl = () => {
    const hosts = loginHosts(publicBaseDomain);
    return `${hosts.protocol}://${hosts.app}`;
  };

  /** Accoda l'email del link; se non si accoda, log senza l'indirizzo e riserva cancellata. */
  async function sendResetPassword({ user, token }: { user: ResetUser; token: string }): Promise<void> {
    try {
      await enqueueEmail(await getAppBoss(), {
        to: user.email,
        template: 'password-reset',
        data: {},
        secrets: { link: `${appUrl()}/recupera-password/${token}` },
      });
    } catch (error) {
      console.error(`Recupero della password: il link non è stato accodato (${withoutAddress(error, user.email)}).`);
      await releasePasswordResetEmail(user.id).catch((releaseError: unknown) => {
        console.error(
          `Recupero della password: la riserva dell'invio non è stata cancellata ` +
            `(${withoutAddress(releaseError, user.email)}).`,
        );
      });
    }
  }

  /**
   * Dopo il reset: le sessioni provvisorie del TOTP e gli altri link dell'utente, la riga password_reset e l'email di
   * conferma, in quest'ordine.
   */
  async function onPasswordReset({ user }: { user: ResetUser }, request?: Request): Promise<void> {
    let cleanupError: unknown;
    try {
      await deletePendingVerifications(user.id, { resetLinks: true });
    } catch (error) {
      cleanupError = error;
    }
    await auditUser({
      userId: user.id,
      action: 'password_reset',
      objectType: 'user',
      objectId: user.id,
      ...requestMeta(tryGetCurrentAuthEndpointContext() ?? { request }),
    });
    try {
      await enqueueEmail(await getAppBoss(), {
        to: user.email,
        template: 'password-reset-done',
        data: { at: new Date().toISOString(), recoveryUrl: `${appUrl()}/recupera-password` },
      });
    } catch (error) {
      console.error(
        `Password reimpostata, ma l'email password-reset-done non è stata accodata ` +
          `(${withoutAddress(error, user.email)}).`,
      );
    }
    if (cleanupError !== undefined) throw cleanupError;
  }

  return { sendResetPassword, onPasswordReset };
}

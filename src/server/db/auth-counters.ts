// Query SQL dirette degli hook di accesso (03 §Better Auth, «Query SQL dirette degli hook di accesso»; ACC-T03).
// Importabile solo da src/server/auth/** (00 R-DATI-3, regola ESLint): i plugin del progetto e le callback della
// configurazione di Better Auth. Gli identificativi di Better Auth stanno tra virgolette doppie (00 §6). Connessione
// dell'app (DATABASE_URL, app_user); gli errori escono come DbError, senza i dati della riga (00 §4.2).
// In ACC-T03: i fattori dell'utente (ACC-008), le righe di twoFactor non verificate, la passkey di un login, le righe
// del link di conferma del primo fattore (factor-enroll:, compresa la cancellazione della riga di una richiesta la cui
// email non si accoda) e is_platform_admin. ACC-T04 vi aggiunge i contatori (login_failures e two_factor_failures,
// ACC-004), known_logins con la riga new_device_login (ACC-005), la riserva dell'invio del link di recupero e la
// cancellazione delle righe 2fa-* e degli altri link (ACC-013). ACC-T04b vi aggiunge la riserva del cambio del numero
// di telefono di recupero (ACC-006, r. 122), con lo stesso aiuto della riserva del link. ADM-T01 vi aggiunge la conferma
// del link di registrazione della passkey del pannello (claimAdminEnrollment, in una transazione) e le date della
// variante amministratore di ACC-008 e di requireAdmin (adminPasskeyDates). Ogni istruzione dei contatori
// e di known_logins passa dalla funzione `query`, cioè da pool.query, una per richiesta e senza transazione (03, note
// della fase test di ACC-T04, (j)); le due riserve sono le uniche in una transazione, perché serve loro il blocco
// consultivo.
import type { PoolClient, QueryResultRow } from 'pg';
import { getPool } from './client';
import { toDbError } from './errors';
import { validIp } from './platform-audit';
import { ACCOUNT_RESET_LOCK_PREFIX } from './two-factor-reset';

async function query<T extends QueryResultRow>(text: string, values: unknown[]): Promise<T[]> {
  try {
    return (await getPool().query<T>(text, values)).rows;
  } catch (error) {
    throw toDbError(error);
  }
}

export interface UserFactors {
  /** Le righe di passkey dell'utente. */
  passkeys: number;
  /** user.twoFactorEnabled: una riga di twoFactor non verificata non conta. */
  totpEnabled: boolean;
}

/** I secondi fattori dell'utente (ACC-008). */
export async function userFactors(userId: string): Promise<UserFactors> {
  const [row] = await query<{ passkeys: number; totpEnabled: boolean | null }>(
    `SELECT (SELECT count(*)::int FROM public."passkey" WHERE "userId" = $1) AS passkeys,
            (SELECT "twoFactorEnabled" FROM public."user" WHERE "id" = $1) AS "totpEnabled"`,
    [userId],
  );
  return { passkeys: row?.passkeys ?? 0, totpEnabled: row?.totpEnabled === true };
}

/** Vero se l'utente ha una riga di twoFactor non verificata (attivazione del TOTP iniziata e non conclusa). */
export async function hasUnverifiedTwoFactor(userId: string): Promise<boolean> {
  const rows = await query(`SELECT 1 FROM public."twoFactor" WHERE "userId" = $1 AND "verified" IS NOT TRUE LIMIT 1`, [
    userId,
  ]);
  return rows.length > 0;
}

/** Cancella le righe di twoFactor non verificate dell'utente (alla registrazione di una passkey, ACC-008). */
export async function deleteUnverifiedTwoFactor(userId: string): Promise<void> {
  await query(`DELETE FROM public."twoFactor" WHERE "userId" = $1 AND "verified" IS NOT TRUE`, [userId]);
}

/** La passkey di un login: id e data di creazione, cercata per credentialID e utente. */
export async function findPasskey(
  credentialID: string,
  userId: string,
): Promise<{ id: string; createdAt: Date | null } | null> {
  const [row] = await query<{ id: string; createdAt: Date | null }>(
    `SELECT "id", "createdAt" FROM public."passkey" WHERE "credentialID" = $1 AND "userId" = $2`,
    [credentialID, userId],
  );
  return row ?? null;
}

/** Il prefisso delle righe di verification del link di conferma del primo fattore. */
export const FACTOR_ENROLL_PREFIX = 'factor-enroll:';

export interface FactorEnrollRequest {
  userId: string;
  /** `factor-enroll:<hash del token>`: solo l'hash, mai il token (00 §4.3). */
  identifier: string;
  /** Validità del link. */
  linkMinutes: number;
  /** Intervallo minimo fra due richieste dello stesso utente. */
  intervalSeconds: number;
}

/**
 * Esegue `run` in una transazione su una connessione presa dal pool e ne restituisce il risultato: COMMIT alla fine,
 * ROLLBACK se `run` lancia. Gli errori escono come DbError.
 */
async function inTransaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  let client: PoolClient;
  try {
    client = await getPool().connect();
  } catch (error) {
    throw toDbError(error);
  }
  // Mentre la connessione è fuori dal pool, pg-pool non ne ascolta gli errori: come in email-suppressions.ts.
  let broken = false;
  const onError = () => {
    broken = true;
  };
  client.on('error', onError);
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    // Un ROLLBACK fallito lascia la connessione in uno stato sconosciuto: si distrugge.
    await client.query('ROLLBACK').catch(() => {
      broken = true;
    });
    throw toDbError(error);
  } finally {
    client.off('error', onError);
    client.release(broken ? new Error('Connessione scartata dopo un errore.') : undefined);
  }
}

/**
 * La richiesta del link di conferma, atomica: in una transazione con un blocco consultivo di transazione sull'utente
 * (pg_advisory_xact_lock, che si libera da sé alla fine), se l'ultima richiesta è più recente dell'intervallo non fa
 * nulla e restituisce false; altrimenti cancella le righe factor-enroll: dell'utente, scrive quella nuova e restituisce
 * true (l'email va accodata). I tempi li dà l'orologio del database, come per gli altri confronti con now() (00 §5).
 */
export async function startFactorEnrollRequest(request: FactorEnrollRequest): Promise<boolean> {
  return inTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${FACTOR_ENROLL_PREFIX}${request.userId}`]);
    const recent = await client.query(
      `SELECT 1 FROM public."verification"
        WHERE "value" = $1 AND "identifier" LIKE '${FACTOR_ENROLL_PREFIX}%'
          AND "createdAt" > now() - make_interval(secs => $2::double precision)
        LIMIT 1`,
      [request.userId, request.intervalSeconds],
    );
    if ((recent.rowCount ?? 0) > 0) return false;
    await client.query(
      `DELETE FROM public."verification" WHERE "value" = $1 AND "identifier" LIKE '${FACTOR_ENROLL_PREFIX}%'`,
      [request.userId],
    );
    await client.query(
      `INSERT INTO public."verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
       VALUES (gen_random_uuid()::text, $1, $2, now() + make_interval(mins => $3::int), now(), now())`,
      [request.identifier, request.userId, request.linkMinutes],
    );
    return true;
  });
}

/**
 * Cancella la riga del link scritta da startFactorEnrollRequest quando l'email non si accoda (03, riga di ACC-T03, nota
 * (o) della sesta revisione): per identificatore, l'hash del token di quella sola richiesta, e utente, così non tocca
 * mai la riga di un'altra richiesta, nemmeno di una arrivata dopo il minuto che ha già cancellato questa.
 */
export async function deleteFactorEnrollRow(identifier: string, userId: string): Promise<void> {
  await query(`DELETE FROM public."verification" WHERE "identifier" = $1 AND "value" = $2`, [identifier, userId]);
}

/** L'utente della riga del link ancora valida, o null se la riga manca o è scaduta. */
export async function factorEnrollOwner(identifier: string): Promise<string | null> {
  const [row] = await query<{ value: string }>(
    `SELECT "value" FROM public."verification" WHERE "identifier" = $1 AND "expiresAt" > now()`,
    [identifier],
  );
  return row?.value ?? null;
}

/** Consuma la riga del link dell'utente con una cancellazione condizionata: vero solo per chi la ottiene. */
export async function consumeFactorEnrollRow(identifier: string, userId: string): Promise<boolean> {
  const rows = await query(
    `DELETE FROM public."verification" WHERE "identifier" = $1 AND "value" = $2 AND "expiresAt" > now() RETURNING 1`,
    [identifier, userId],
  );
  return rows.length === 1;
}

/** is_platform_admin(userId) (02 §Funzioni di piattaforma). */
export async function isPlatformAdmin(userId: string): Promise<boolean> {
  const [row] = await query<{ admin: boolean }>('SELECT public.is_platform_admin($1) AS admin', [userId]);
  return row?.admin === true;
}

// --- Pannello dell'amministratore della piattaforma (07 §Area e accesso, ADM-011; ADM-T01, note (5)-(7)) ---

/** L'esito della conferma di un link di registrazione della passkey del pannello. */
export type AdminEnrollmentClaim =
  | { ok: true; userId: string }
  /** Link non valido (già usato, scaduto, inesistente) o utente non più amministratore: il link resta com'era. */
  | { ok: false; reason: 'invalid' }
  /** Account bloccato da admin:reset-2fa: il link non è consumato. */
  | { ok: false; reason: 'reset_lock' };

/** Annulla la transazione della conferma senza un errore del database. */
class ClaimRefused extends Error {
  constructor(readonly reason: 'invalid' | 'reset_lock') {
    super(`Conferma del link annullata (${reason}).`);
  }
}

/**
 * La conferma del link (ADM-T01, nota (5) del piano), in una sola transazione: admin_enrollment_claim(hash), poi la
 * riga account-reset-lock:<id> valida di verification (ACC-T04b) e platform_admin_since(id). Con il blocco o con
 * l'utente non più amministratore la transazione si annulla e il link resta non usato; un errore di lettura risale.
 */
export async function claimAdminEnrollment(tokenHash: string): Promise<AdminEnrollmentClaim> {
  try {
    return await inTransaction(async (client) => {
      const claimed = await client.query<{ userId: string | null }>(
        'SELECT public.admin_enrollment_claim($1) AS "userId"',
        [tokenHash],
      );
      const userId = claimed.rows[0]?.userId ?? null;
      if (userId === null) throw new ClaimRefused('invalid');
      const lock = await client.query(
        `SELECT 1 FROM public."verification"
          WHERE "identifier" = $1 AND "value" = $2 AND "expiresAt" > now() LIMIT 1`,
        [`${ACCOUNT_RESET_LOCK_PREFIX}${userId}`, userId],
      );
      if ((lock.rowCount ?? 0) > 0) throw new ClaimRefused('reset_lock');
      const admin = await client.query<{ since: Date | null }>('SELECT public.platform_admin_since($1) AS since', [
        userId,
      ]);
      if ((admin.rows[0]?.since ?? null) === null) throw new ClaimRefused('invalid');
      return { ok: true, userId } as const;
    });
  } catch (error) {
    if (error instanceof ClaimRefused) return { ok: false, reason: error.reason };
    throw error;
  }
}

export interface AdminPasskeyDates {
  /** platform_admin_since(userId): la data di nomina, null se l'utente non è un amministratore attivo. */
  platformAdminSince: Date | null;
  /** passkey."createdAt" della passkey con quell'id **e** di quell'utente, null se manca (o senza passkeyId). */
  passkeyCreatedAt: Date | null;
}

/**
 * La data di nomina dell'amministratore e la data di creazione della passkey della sessione, in una query (ADM-T01,
 * note (6) e (7)): la passkey si cerca per id e utente, e un passkeyId nullo non trova nessuna riga.
 */
export async function adminPasskeyDates(userId: string, passkeyId: string | null): Promise<AdminPasskeyDates> {
  const [row] = await query<{ since: Date | null; createdAt: Date | null }>(
    `SELECT public.platform_admin_since($1) AS since,
            (SELECT p."createdAt" FROM public."passkey" AS p WHERE p."id" = $2 AND p."userId" = $1) AS "createdAt"`,
    [userId, passkeyId],
  );
  return { platformAdminSince: row?.since ?? null, passkeyCreatedAt: row?.createdAt ?? null };
}

// --- Ritardo per email dei login con password (03 ACC-004, login_failures; ACC-T04) ---
// Tre istruzioni distinte, una per richiesta: il conteggio dell'hook prima, l'inserimento e la cancellazione
// dell'hook dopo. email_hash è un HMAC (src/server/auth/login-failures.ts): la tabella non contiene indirizzi.

/** Le righe di login_failures dell'email degli ultimi `windowMinutes` minuti. */
export async function countLoginFailures(emailHash: string, windowMinutes: number): Promise<number> {
  const [row] = await query<{ failures: number }>(
    `SELECT count(*)::int AS failures FROM public.login_failures
      WHERE email_hash = $1 AND failed_at > now() - make_interval(mins => $2::int)`,
    [emailHash, windowMinutes],
  );
  return row?.failures ?? 0;
}

/** Una riga di login_failures per l'email, con l'ora del database. */
export async function insertLoginFailure(emailHash: string): Promise<void> {
  await query('INSERT INTO public.login_failures (email_hash) VALUES ($1)', [emailHash]);
}

/** Cancella tutte le righe di login_failures dell'email, anche quelle fuori dalla finestra. */
export async function deleteLoginFailures(emailHash: string): Promise<void> {
  await query('DELETE FROM public.login_failures WHERE email_hash = $1', [emailHash]);
}

// --- Contatore per utente del secondo fattore (03 ACC-004, §Plugin `sessionPolicy`, two_factor_failures) ---

/** Le soglie del contatore (platform.twoFactorFailures), passate come parametri all'istruzione di riserva. */
export interface TwoFactorFailureLimits {
  windowHours: number;
  slowdownAfter: number;
  maxDelaySeconds: number;
  lockAfter: number;
}

/**
 * Riserva un tentativo del secondo fattore dell'utente con un'unica istruzione atomica (03 §`sessionPolicy`): il blocco
 * della riga preso da ON CONFLICT … DO UPDATE serializza le richieste simultanee, e ciascuna vede il count lasciato
 * dalla precedente. A finestra finita il tentativo la fa ripartire (count 1, window_start adesso, alerted_at nullo).
 * Restituisce il count dopo la riserva, oppure null se il tentativo va rifiutato (oltre lockAfter, o prima dell'attesa
 * di min(2^(count − slowdownAfter), maxDelaySeconds) secondi dall'ultimo tentativo): allora la riga non cambia.
 */
export async function reserveTwoFactorAttempt(userId: string, limits: TwoFactorFailureLimits): Promise<number | null> {
  const [row] = await query<{ count: number }>(
    `INSERT INTO public.two_factor_failures AS f (user_id, count, window_start, last_failure_at)
     VALUES ($1, 1, now(), now())
     ON CONFLICT (user_id) DO UPDATE SET
       count = CASE WHEN f.window_start <= now() - make_interval(hours => $2::int) THEN 1 ELSE f.count + 1 END,
       window_start = CASE WHEN f.window_start <= now() - make_interval(hours => $2::int) THEN now()
                           ELSE f.window_start END,
       alerted_at = CASE WHEN f.window_start <= now() - make_interval(hours => $2::int) THEN NULL
                         ELSE f.alerted_at END,
       last_failure_at = now()
     WHERE f.window_start <= now() - make_interval(hours => $2::int)
        OR (f.count < $5::int
            AND (f.count < $3::int
                 OR now() >= f.last_failure_at
                             + make_interval(secs => least(power(2, f.count - $3::int), $4::int)::double precision)))
     RETURNING count`,
    [userId, limits.windowHours, limits.slowdownAfter, limits.maxDelaySeconds, limits.lockAfter],
  );
  return row?.count ?? null;
}

/** La riga del contatore dell'utente, riletta dopo una riserva rifiutata; null se nel frattempo è sparita. */
export async function readTwoFactorFailures(
  userId: string,
): Promise<{ count: number; windowStart: Date; lastFailureAt: Date } | null> {
  const [row] = await query<{ count: number; windowStart: Date; lastFailureAt: Date }>(
    `SELECT count, window_start AS "windowStart", last_failure_at AS "lastFailureAt"
       FROM public.two_factor_failures WHERE user_id = $1`,
    [userId],
  );
  return row ?? null;
}

/**
 * Prenota l'avviso «tentativi falliti» della finestra: vero solo per la richiesta che scrive alerted_at, quando la
 * riga ha almeno `alertAt` tentativi e nessun avviso prenotato.
 */
export async function bookTwoFactorAlert(userId: string, alertAt: number): Promise<boolean> {
  const rows = await query(
    `UPDATE public.two_factor_failures SET alerted_at = now()
      WHERE user_id = $1 AND alerted_at IS NULL AND count >= $2::int
      RETURNING user_id`,
    [userId, alertAt],
  );
  return rows.length === 1;
}

/** Libera l'avviso prenotato che non è partito: riparte al tentativo successivo della stessa finestra. */
export async function releaseTwoFactorAlert(userId: string): Promise<void> {
  await query('UPDATE public.two_factor_failures SET alerted_at = NULL WHERE user_id = $1', [userId]);
}

/** Cancella la riga del contatore dell'utente, dopo una verifica riuscita. */
export async function clearTwoFactorFailures(userId: string): Promise<void> {
  await query('DELETE FROM public.two_factor_failures WHERE user_id = $1', [userId]);
}

// --- Browser già noti (03 ACC-005, known_logins) ---

export interface KnownLogin {
  userId: string;
  /** SHA-256 esadecimale dell'identificativo del cookie __Host-known (src/server/auth/new-device.ts). */
  deviceHash: string;
  ip: string | null;
  userAgent: string | null;
}

/**
 * Registra la coppia (utente, browser) e, solo se è nuova, la riga new_device_login del registro di piattaforma, in
 * un'unica istruzione (atomica di per sé). Restituisce vero se la coppia è nuova: allora parte l'email. L'IP non valido
 * diventa NULL (validIp), mai un errore dell'istruzione.
 */
export async function recordKnownLogin(login: KnownLogin): Promise<boolean> {
  const rows = await query(
    `WITH ins AS (
       INSERT INTO public.known_logins (user_id, device_hash) VALUES ($1, $2)
       ON CONFLICT (user_id, device_hash) DO NOTHING
       RETURNING user_id
     )
     SELECT public.audit_platform('user', ins.user_id, 'new_device_login', 'user', ins.user_id, NULL::jsonb, NULL::jsonb,
                                  $3::inet, $4) FROM ins`,
    [login.userId, login.deviceHash, validIp(login.ip), login.userAgent],
  );
  return rows.length > 0;
}

// --- Riserve di un'azione dell'utente, al più una per intervallo (03 ACC-013; ACC-006, r. 122) ---

/** L'esito di una riserva: presa, oppure no, con i secondi che mancano alla scadenza della riserva in corso. */
export type IntervalReservation = { reserved: true } | { reserved: false; retryAfterSeconds: number };

/**
 * Riserva la riga `identifier` di verification dell'utente per `intervalSeconds`: in una transazione con un blocco
 * consultivo di transazione sull'identificatore (pg_advisory_xact_lock, che serializza le richieste simultanee e si
 * libera da sé alla fine), se c'è una riserva non scaduta non scrive nulla e restituisce i secondi che le mancano,
 * calcolati in SQL, arrotondati per eccesso e almeno 1; altrimenti cancella le riserve scadute, ne scrive una nuova
 * (valore = l'id dell'utente, come le righe factor-enroll:) che scade dopo l'intervallo e la dà per presa. I tempi li
 * dà l'orologio del database (00 §5).
 */
async function reserveInterval(
  identifier: string,
  userId: string,
  intervalSeconds: number,
): Promise<IntervalReservation> {
  return inTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [identifier]);
    const pending = await client.query<{ retryAfterSeconds: number }>(
      `SELECT greatest(ceil(extract(epoch FROM ("expiresAt" - now()))), 1)::int AS "retryAfterSeconds"
         FROM public."verification" WHERE "identifier" = $1 AND "expiresAt" > now()
        ORDER BY "expiresAt" DESC LIMIT 1`,
      [identifier],
    );
    const [current] = pending.rows;
    if (current !== undefined) return { reserved: false, retryAfterSeconds: current.retryAfterSeconds };
    await client.query('DELETE FROM public."verification" WHERE "identifier" = $1', [identifier]);
    await client.query(
      `INSERT INTO public."verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
       VALUES (gen_random_uuid()::text, $1, $2, now() + make_interval(secs => $3::double precision), now(), now())`,
      [identifier, userId, intervalSeconds],
    );
    return { reserved: true };
  });
}

// --- Recupero della password (03 ACC-013) ---

/** Il prefisso della riserva dell'invio del link di recupero: `password-reset-sent:<id dell'utente>`. */
export const PASSWORD_RESET_SENT_PREFIX = 'password-reset-sent:';

/**
 * Riserva l'invio di un link di recupero all'utente, al più uno ogni `intervalSeconds` (reserveInterval, con la riga
 * password-reset-sent:<id>): true se la riserva è presa, false se ce n'è già una non scaduta.
 */
export async function reservePasswordResetEmail(userId: string, intervalSeconds: number): Promise<boolean> {
  const reservation = await reserveInterval(`${PASSWORD_RESET_SENT_PREFIX}${userId}`, userId, intervalSeconds);
  return reservation.reserved;
}

/** Cancella la riserva dell'invio dell'utente (l'email del link non si è accodata): un altro link si chiede subito. */
export async function releasePasswordResetEmail(userId: string): Promise<void> {
  await query('DELETE FROM public."verification" WHERE "identifier" = $1 AND "value" = $2', [
    `${PASSWORD_RESET_SENT_PREFIX}${userId}`,
    userId,
  ]);
}

/** Il prefisso salvato dei link di recupero (verification.storeIdentifier, 03 ACC-013; 00 §4.3). */
const RESET_LINK_PATTERN = 'reset-password-sha256:%';
/** Le sessioni provvisorie del TOTP: righe `2fa-<id>` con valore l'id dell'utente. */
const PENDING_TOTP_PATTERN = '2fa-%';

/**
 * Cancella le sessioni provvisorie del TOTP dell'utente (righe 2fa-*) e, con `resetLinks`, i suoi link di recupero
 * ancora validi: dopo un reset (onPasswordReset) tutte e due, dopo /change-password solo le prime (03 ACC-013, nota
 * (8)(c) del piano di ACC-T04). I prefissi sono parametri, così chi legge i guasti le riconosce.
 */
export async function deletePendingVerifications(userId: string, options: { resetLinks: boolean }): Promise<void> {
  if (options.resetLinks) {
    await query(
      'DELETE FROM public."verification" WHERE "value" = $1 AND ("identifier" LIKE $2 OR "identifier" LIKE $3)',
      [userId, PENDING_TOTP_PATTERN, RESET_LINK_PATTERN],
    );
    return;
  }
  await query('DELETE FROM public."verification" WHERE "value" = $1 AND "identifier" LIKE $2', [
    userId,
    PENDING_TOTP_PATTERN,
  ]);
}

// --- Numero di telefono di recupero (03 ACC-006, r. 122; ACC-T04b, nota (7) del piano) ---

/** Il prefisso della riserva del cambio del numero di recupero: `recovery-phone-changed:<id dell'utente>`. */
export const RECOVERY_PHONE_CHANGED_PREFIX = 'recovery-phone-changed:';

/**
 * Riserva il cambio del numero di recupero dell'utente, al più uno ogni `intervalSeconds`
 * (platform.recoveryPhone.minIntervalSeconds), con la riga recovery-phone-changed:<id> (reserveInterval). Non presa,
 * restituisce i secondi che mancano alla scadenza della riserva in corso: il Retry-After del 429
 * RECOVERY_PHONE_TOO_SOON.
 */
export async function reserveRecoveryPhoneChange(
  userId: string,
  intervalSeconds: number,
): Promise<IntervalReservation> {
  return reserveInterval(`${RECOVERY_PHONE_CHANGED_PREFIX}${userId}`, userId, intervalSeconds);
}

/**
 * Cancella la riserva del cambio del numero dell'utente, per identificatore e valore, quando la scrittura del numero
 * non è riuscita: un errore del server non blocca l'utente per un minuto.
 */
export async function releaseRecoveryPhoneChange(userId: string): Promise<void> {
  await query('DELETE FROM public."verification" WHERE "identifier" = $1 AND "value" = $2', [
    `${RECOVERY_PHONE_CHANGED_PREFIX}${userId}`,
    userId,
  ]);
}

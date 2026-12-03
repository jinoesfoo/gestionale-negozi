// Query SQL dirette degli hook di accesso (03 §Better Auth, «Query SQL dirette degli hook di accesso»; ACC-T03).
// Importabile solo da src/server/auth/** (00 R-DATI-3, regola ESLint): i plugin del progetto e le callback della
// configurazione di Better Auth. Gli identificativi di Better Auth stanno tra virgolette doppie (00 §6). Connessione
// dell'app (DATABASE_URL, app_user); gli errori escono come DbError, senza i dati della riga (00 §4.2).
// In ACC-T03: i fattori dell'utente (ACC-008), le righe di twoFactor non verificate, la passkey di un login, le righe
// del link di conferma del primo fattore (factor-enroll:, compresa la cancellazione della riga di una richiesta la cui
// email non si accoda) e is_platform_admin. ACC-T04 vi aggiunge i contatori,
// known_logins e la cancellazione delle righe 2fa-*.
import type { PoolClient, QueryResultRow } from 'pg';
import { getPool } from './client';
import { toDbError } from './errors';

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
 * La richiesta del link di conferma, atomica: in una transazione con un blocco consultivo di transazione sull'utente
 * (pg_advisory_xact_lock, che si libera da sé alla fine), se l'ultima richiesta è più recente dell'intervallo non fa
 * nulla e restituisce false; altrimenti cancella le righe factor-enroll: dell'utente, scrive quella nuova e restituisce
 * true (l'email va accodata). I tempi li dà l'orologio del database, come per gli altri confronti con now() (00 §5).
 */
export async function startFactorEnrollRequest(request: FactorEnrollRequest): Promise<boolean> {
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
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${FACTOR_ENROLL_PREFIX}${request.userId}`]);
    const recent = await client.query(
      `SELECT 1 FROM public."verification"
        WHERE "value" = $1 AND "identifier" LIKE '${FACTOR_ENROLL_PREFIX}%'
          AND "createdAt" > now() - make_interval(secs => $2::double precision)
        LIMIT 1`,
      [request.userId, request.intervalSeconds],
    );
    if ((recent.rowCount ?? 0) > 0) {
      await client.query('COMMIT');
      return false;
    }
    await client.query(
      `DELETE FROM public."verification" WHERE "value" = $1 AND "identifier" LIKE '${FACTOR_ENROLL_PREFIX}%'`,
      [request.userId],
    );
    await client.query(
      `INSERT INTO public."verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
       VALUES (gen_random_uuid()::text, $1, $2, now() + make_interval(mins => $3::int), now(), now())`,
      [request.identifier, request.userId, request.linkMinutes],
    );
    await client.query('COMMIT');
    return true;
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

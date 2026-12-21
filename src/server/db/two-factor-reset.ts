// admin:reset-2fa (03 ACC-014, r. 79-80 e r. 183; nota (8) del piano di ACC-T04b): le query del comando, con la
// connessione del proprietario ricevuta come parametro (come syncPlatformConfig), e il prefisso della riga del blocco
// dell'account, l'unica costante che leggono anche gli hook di Better Auth (src/server/auth/reset-lock.ts). Il modulo
// non apre connessioni né legge l'ambiente all'importazione.
// Gli errori escono come DbError (toDbError), così runCli e il comando non stampano mai i parametri delle query: email,
// id, motivo e hash della password (00 §4.2). Gli identificativi di Better Auth stanno tra virgolette doppie (00 §6).
// La reimpostazione ha tre passi (nota (8) del piano e punto (1)(k)): (i) writeAccountResetLock scrive la riga del
// blocco, in un'istruzione a sé (già committata quando la funzione ritorna); (ii) il comando aspetta che le richieste
// già partite finiscano e calcola l'hash di una password casuale, fuori dalle transazioni; (iii) resetTwoFactor fa la
// reimpostazione in una transazione che si apre controllando la riga del blocco e si chiude rinnovandola come
// quarantena. Se il passo (iii) non riesce, il comando cancella la riga del blocco con deleteAccountResetLock.
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { toDbError } from './errors';

/** Il prefisso dell'identificatore della riga di verification che blocca l'account durante admin:reset-2fa. */
export const ACCOUNT_RESET_LOCK_PREFIX = 'account-reset-lock:';

/** L'utente cercato per email, con ciò che servono a --lookup e alla scelta della reimpostazione. */
export interface ResetAccount {
  id: string;
  /** user.recoveryPhone, il numero intero (03 ACC-006), o null. */
  recoveryPhone: string | null;
  /** Vero se l'account credential ha una password non vuota. */
  hasPassword: boolean;
  /** is_platform_admin(id). */
  isPlatformAdmin: boolean;
}

type ResetAccountRow = {
  id: string;
  recoveryPhone: string | null;
  hasPassword: boolean | null;
  isPlatformAdmin: boolean | null;
};

/**
 * L'utente con l'email data, già in minuscolo come la salva Better Auth, o null: una sola lettura, senza scritture né
 * righe di registro (anche per --lookup).
 */
export async function findResetAccount(db: NodePgDatabase, email: string): Promise<ResetAccount | null> {
  try {
    const result = await db.execute<ResetAccountRow>(sql`
      SELECT u."id" AS "id", u."recoveryPhone" AS "recoveryPhone",
             EXISTS (
               SELECT 1 FROM public."account" AS a
                WHERE a."userId" = u."id" AND a."providerId" = 'credential'
                  AND a."password" IS NOT NULL AND a."password" <> ''
             ) AS "hasPassword",
             public.is_platform_admin(u."id") AS "isPlatformAdmin"
        FROM public."user" AS u
       WHERE u."email" = ${email}`);
    const row = result.rows[0];
    if (row === undefined) return null;
    return {
      id: row.id,
      recoveryPhone: row.recoveryPhone,
      hasPassword: row.hasPassword === true,
      isPlatformAdmin: row.isPlatformAdmin === true,
    };
  } catch (error) {
    throw toDbError(error);
  }
}

/**
 * Passo (i): scrive la riga `account-reset-lock:<id>` di verification (value = id, valida `lockMinutes` minuti con
 * l'orologio del database) in un'istruzione a sé, quindi committata al ritorno, e ne restituisce l'id.
 */
export async function writeAccountResetLock(db: NodePgDatabase, userId: string, lockMinutes: number): Promise<string> {
  let id: string | undefined;
  try {
    const result = await db.execute<{ id: string }>(sql`
      INSERT INTO public."verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
      VALUES (gen_random_uuid()::text, ${`${ACCOUNT_RESET_LOCK_PREFIX}${userId}`}, ${userId},
              now() + make_interval(mins => ${lockMinutes}::int), now(), now())
      RETURNING "id"`);
    id = result.rows[0]?.id;
  } catch (error) {
    throw toDbError(error);
  }
  if (id === undefined) throw new Error("La riga del blocco dell'account non è stata scritta.");
  return id;
}

/** Cancella la sola riga del blocco scritta dal passo (i), per id (se c'è ancora). */
export async function deleteAccountResetLock(db: NodePgDatabase, lockId: string): Promise<void> {
  try {
    await db.execute(sql`DELETE FROM public."verification" WHERE "id" = ${lockId}`);
  } catch (error) {
    throw toDbError(error);
  }
}

export interface TwoFactorResetInput {
  userId: string;
  /** L'id della riga del blocco scritta dal passo (i). */
  lockId: string;
  /** L'hash della password casuale: va solo nei parametri dell'aggiornamento dell'account. */
  passwordHash: string;
  /** Il motivo, già senza spazi intorno: after della riga two_factor_reset è esattamente { reason }. */
  reason: string;
  /** La quarantena dal commit, in minuti (platform.twoFactorReset.lockMinutes). */
  lockMinutes: number;
}

/** Perché il passo (iii) si è annullato senza errori del database. */
export type TwoFactorResetAbort =
  /** La riga del blocco manca o è scaduta al primo controllo. */
  | 'lock-lost'
  /** La riga del blocco vale meno di 5 secondi al rinnovo finale. */
  | 'lock-expiring'
  /** L'utente non c'è più. */
  | 'user-missing';

export type TwoFactorResetResult =
  | {
      done: true;
      /** Vero se c'era una password non vuota, ora sostituita dall'hash della password casuale. */
      passwordReplaced: boolean;
      /** Il primo minuto dopo la fine della quarantena, `HH:MM` nel fuso di Roma (00 §7). */
      quarantineEndsAt: string;
    }
  | { done: false; abort: TwoFactorResetAbort };

/** Annulla la transazione del passo (iii) senza un errore del database. */
class ResetAborted extends Error {
  static {
    this.prototype.name = 'ResetAborted';
  }

  constructor(readonly abort: TwoFactorResetAbort) {
    super(`Reimpostazione annullata (${abort}).`);
  }
}

/**
 * Passo (iii): la reimpostazione, in una transazione con `SET LOCAL lock_timeout = '30s'`. Prima istruzione: la riga
 * del blocco, per id, ancora valida (`clock_timestamp()`) e bloccata (FOR UPDATE); poi la riga di "user" FOR UPDATE;
 * via le righe di "twoFactor" e "passkey", "twoFactorEnabled" = false e "updatedAt" = now(), la password dell'account
 * credential sostituita (solo se non vuota), le righe trust-device-, 2fa-, factor-enroll:, reset-password-sha256: e
 * password-reset-sent: dell'utente in verification (non le 2fa-attempts-, che hanno il contatore come value), le sue
 * sessioni e la sua riga di two_factor_failures; la riga two_factor_reset con audit_platform (autore l'utente, after
 * esattamente { reason }, senza IP né user-agent); ultima istruzione, il rinnovo del blocco come quarantena di
 * `lockMinutes` dal commit, solo se vale ancora più di 5 secondi. Una riga del blocco mancante, scaduta o in scadenza
 * annulla tutto e restituisce { done: false }; un errore annulla tutto ed esce come DbError.
 */
export async function resetTwoFactor(db: NodePgDatabase, input: TwoFactorResetInput): Promise<TwoFactorResetResult> {
  const { userId, lockId } = input;
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '30s'`);
      const lock = await tx.execute(sql`
        SELECT 1 FROM public."verification"
         WHERE "id" = ${lockId} AND "expiresAt" > clock_timestamp()
           FOR UPDATE`);
      if (lock.rows.length === 0) throw new ResetAborted('lock-lost');
      const user = await tx.execute(sql`SELECT 1 FROM public."user" WHERE "id" = ${userId} FOR UPDATE`);
      if (user.rows.length === 0) throw new ResetAborted('user-missing');

      await tx.execute(sql`DELETE FROM public."twoFactor" WHERE "userId" = ${userId}`);
      await tx.execute(sql`DELETE FROM public."passkey" WHERE "userId" = ${userId}`);
      await tx.execute(
        sql`UPDATE public."user" SET "twoFactorEnabled" = false, "updatedAt" = now() WHERE "id" = ${userId}`,
      );
      const password = await tx.execute(sql`
        UPDATE public."account" SET "password" = ${input.passwordHash}
         WHERE "userId" = ${userId} AND "providerId" = 'credential'
           AND "password" IS NOT NULL AND "password" <> ''`);
      await tx.execute(sql`
        DELETE FROM public."verification"
         WHERE "value" = ${userId}
           AND ("identifier" LIKE 'trust-device-%' OR "identifier" LIKE '2fa-%' OR "identifier" LIKE 'factor-enroll:%'
                OR "identifier" LIKE 'reset-password-sha256:%' OR "identifier" LIKE 'password-reset-sent:%')`);
      await tx.execute(sql`DELETE FROM public."session" WHERE "userId" = ${userId}`);
      await tx.execute(sql`DELETE FROM public.two_factor_failures WHERE user_id = ${userId}`);
      await tx.execute(sql`
        SELECT public.audit_platform('user', ${userId}, 'two_factor_reset', 'user', ${userId}, NULL::jsonb,
                                     ${JSON.stringify({ reason: input.reason })}::jsonb, NULL::inet, NULL::text)`);

      // Ultima istruzione prima del commit: la quarantena conta dal commit, e la riga del passo (i) era ancora valida.
      const renewed = await tx.execute<{ endsAt: string }>(sql`
        UPDATE public."verification"
           SET "expiresAt" = clock_timestamp() + make_interval(mins => ${input.lockMinutes}::int)
         WHERE "id" = ${lockId} AND "expiresAt" > clock_timestamp() + interval '5 seconds'
        RETURNING to_char(date_trunc('minute', "expiresAt" AT TIME ZONE 'Europe/Rome') + interval '1 minute',
                          'HH24:MI') AS "endsAt"`);
      const endsAt = renewed.rows[0]?.endsAt;
      if (endsAt === undefined) throw new ResetAborted('lock-expiring');
      return { done: true, passwordReplaced: (password.rowCount ?? 0) > 0, quarantineEndsAt: endsAt };
    });
  } catch (error) {
    if (error instanceof ResetAborted) return { done: false, abort: error.abort };
    throw toDbError(error);
  }
}

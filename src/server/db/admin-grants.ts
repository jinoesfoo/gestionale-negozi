// admin:grant e admin:revoke (07 §Area e accesso, ADM-001, ADM-011; ADM-T01, nota (3) del piano): le query dei due
// comandi, con la connessione del proprietario ricevuta come parametro (come two-factor-reset.ts). Il modulo non apre
// connessioni né legge l'ambiente all'importazione.
// Ogni comando è una sola transazione del proprietario. Le passkey e le sessioni si cancellano con DELETE diretti, come
// admin:reset-2fa: niente righe session_revoked, perché le righe admin_granted e admin_revoked ne riportano il numero.
// Gli errori escono come DbError (toDbError), così runCli e i comandi non stampano mai i parametri delle query: email,
// id e hash del token (00 §4.2). Gli identificativi di Better Auth stanno tra virgolette doppie (00 §6).
import { createHash, randomBytes } from 'node:crypto';
import { generateId } from '@better-auth/core/utils/id';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { toDbError } from './errors';

/** Validità del link di registrazione della passkey del pannello (07 ADM-011). */
export const ADMIN_ENROLLMENT_LINK_MINUTES = 30;

/** Byte casuali del token del link: 32, cioè 43 caratteri in base64url. */
const TOKEN_BYTES = 32;

/** Lunghezza degli id di Better Auth (generateId). */
const USER_ID_LENGTH = 32;

/** Com'era la riga di platform_admins prima di admin:grant. */
export type AdminNomination = 'new' | 'reactivated' | 'active';

export interface AdminGrantResult {
  /** Il token del link, da stampare: nel database c'è solo il suo hash. */
  token: string;
  userCreated: boolean;
  nomination: AdminNomination;
  passkeysDeleted: number;
  sessionsRevoked: number;
}

/** token_hash di admin_enrollment_tokens: lo SHA-256 esadecimale del token. */
export function adminEnrollmentHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * admin:grant, in una transazione: l'utente con l'email data (già in minuscolo) o uno nuovo senza account
 * (id di 32 caratteri, name = email, emailVerified = true); la riga di platform_admins inserita, riattivata con
 * created_at = now() se era inattiva o lasciata com'è se era attiva; passkey e sessioni dell'utente cancellate; i suoi
 * link non usati cancellati e uno nuovo valido 30 minuti; la riga di piattaforma admin_granted (autore e oggetto
 * l'utente, senza token né hash).
 */
export async function grantPlatformAdmin(db: NodePgDatabase, email: string): Promise<AdminGrantResult> {
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '30s'`);
      let userCreated = false;
      let userId = await findUserId(tx, email);
      if (userId === null) {
        const inserted = await tx.execute<{ id: string }>(sql`
          INSERT INTO public."user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
          VALUES (${generateId(USER_ID_LENGTH)}, ${email}, ${email}, true, now(), now())
          ON CONFLICT ("email") DO NOTHING
          RETURNING "id"`);
        userId = inserted.rows[0]?.id ?? (await findUserId(tx, email));
        userCreated = inserted.rows.length > 0;
        if (userId === null) throw new Error("L'utente non è stato creato.");
      }

      const current = await tx.execute<{ active: boolean }>(
        sql`SELECT active FROM public.platform_admins WHERE user_id = ${userId} FOR UPDATE`,
      );
      let nomination: AdminNomination;
      if (current.rows.length === 0) {
        await tx.execute(
          sql`INSERT INTO public.platform_admins (user_id, active, created_at) VALUES (${userId}, true, now())`,
        );
        nomination = 'new';
      } else if (current.rows[0]!.active) {
        nomination = 'active';
      } else {
        await tx.execute(
          sql`UPDATE public.platform_admins SET active = true, created_at = now() WHERE user_id = ${userId}`,
        );
        nomination = 'reactivated';
      }

      const passkeys = await tx.execute(sql`DELETE FROM public."passkey" WHERE "userId" = ${userId}`);
      const sessions = await tx.execute(sql`DELETE FROM public."session" WHERE "userId" = ${userId}`);
      await deleteUnusedLinks(tx, userId);
      const link = await tx.execute<{ expiresAt: Date }>(sql`
        INSERT INTO public.admin_enrollment_tokens (token_hash, user_id, expires_at)
        VALUES (${adminEnrollmentHash(token)}, ${userId},
                now() + make_interval(mins => ${ADMIN_ENROLLMENT_LINK_MINUTES}::int))
        RETURNING expires_at AS "expiresAt"`);

      const result: AdminGrantResult = {
        token,
        userCreated,
        nomination,
        passkeysDeleted: passkeys.rowCount ?? 0,
        sessionsRevoked: sessions.rowCount ?? 0,
      };
      const after = {
        userCreated,
        nomination,
        passkeysDeleted: result.passkeysDeleted,
        sessionsRevoked: result.sessionsRevoked,
        linkExpiresAt: new Date(link.rows[0]!.expiresAt).toISOString(),
      };
      await tx.execute(sql`
        SELECT public.audit_platform('user', ${userId}, 'admin_granted', 'user', ${userId}, NULL::jsonb,
                                     ${JSON.stringify(after)}::jsonb, NULL::inet, NULL::text)`);
      return result;
    });
  } catch (error) {
    throw toDbError(error);
  }
}

export type AdminRevokeResult = { revoked: true; sessionsRevoked: number } | { revoked: false };

/**
 * admin:revoke, in una transazione: solo con una riga attiva di platform_admins, active = false (created_at resta),
 * sessioni e link non usati dell'utente cancellati e riga di piattaforma admin_revoked con { sessionsRevoked }. Senza
 * una riga attiva (utente sconosciuto, non amministratore o già revocato) nessuna scrittura e { revoked: false }.
 */
export async function revokePlatformAdmin(db: NodePgDatabase, email: string): Promise<AdminRevokeResult> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '30s'`);
      const userId = await findUserId(tx, email);
      if (userId === null) return { revoked: false } as const;
      const updated = await tx.execute(sql`
        UPDATE public.platform_admins SET active = false WHERE user_id = ${userId} AND active RETURNING user_id`);
      if (updated.rows.length === 0) return { revoked: false } as const;

      const sessions = await tx.execute(sql`DELETE FROM public."session" WHERE "userId" = ${userId}`);
      await deleteUnusedLinks(tx, userId);
      const sessionsRevoked = sessions.rowCount ?? 0;
      await tx.execute(sql`
        SELECT public.audit_platform('user', ${userId}, 'admin_revoked', 'user', ${userId}, NULL::jsonb,
                                     ${JSON.stringify({ sessionsRevoked })}::jsonb, NULL::inet, NULL::text)`);
      return { revoked: true, sessionsRevoked } as const;
    });
  } catch (error) {
    throw toDbError(error);
  }
}

type Executor = Pick<NodePgDatabase, 'execute'>;

/** L'id dell'utente con l'email data, bloccato fino alla fine della transazione, o null. */
async function findUserId(tx: Executor, email: string): Promise<string | null> {
  const result = await tx.execute<{ id: string }>(
    sql`SELECT "id" FROM public."user" WHERE "email" = ${email} FOR UPDATE`,
  );
  return result.rows[0]?.id ?? null;
}

/** Cancella i link di registrazione non usati dell'utente: un solo link valido per volta. */
async function deleteUnusedLinks(tx: Executor, userId: string): Promise<void> {
  await tx.execute(sql`DELETE FROM public.admin_enrollment_tokens WHERE user_id = ${userId} AND used_at IS NULL`);
}

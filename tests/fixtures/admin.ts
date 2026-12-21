// Amministratori della piattaforma e link di registrazione della passkey per i test d'integrazione di ADM-T01 (07
// §Area e accesso, ADM-001, ADM-011; 03 §Tabelle). Tutto si scrive e si legge con il proprietario (00 §5): app_user non
// ha permessi su platform_admins e admin_enrollment_tokens. Il token del link è come quello di admin:grant (07, nota (3)
// del piano): 32 byte casuali in base64url (43 caratteri), salvato solo come hash SHA-256 esadecimale. Le righe di
// platform_admins e admin_enrollment_tokens seguono la cancellazione dell'utente (chiavi esterne ON DELETE CASCADE),
// quindi deleteTestUsers basta alla pulizia. Il tempo si sposta retrodatando le righe, mai con orologi finti.
import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { expect } from 'vitest';

/** L'origine del pannello in sviluppo e nei test (PUBLIC_BASE_DOMAIN=localhost). */
export const ADMIN_ORIGIN = 'http://admin.localhost:3000';

/** L'rpID delle passkey in sviluppo e nei test: l'host di app senza porta (03, riga di ACC-T03; 07, nota (1)). */
export const DEV_RP_ID = 'app.localhost';

/** Il link di registrazione stampato da admin:grant in sviluppo e nei test, con il token come gruppo. */
export const ENROLLMENT_LINK = /^http:\/\/admin\.localhost:3000\/registra-passkey\/([A-Za-z0-9_-]{43})$/m;

/** Un token come quello di admin:grant: 32 byte casuali in base64url. */
export function newEnrollmentToken(): string {
  return randomBytes(32).toString('base64url');
}

/** token_hash di admin_enrollment_tokens: lo SHA-256 esadecimale del token. */
export function enrollmentHashOf(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Nomina l'utente amministratore della piattaforma: riga di platform_admins attiva (salvo `active: false`) con
 * created_at = now() meno `createdSecondsAgo` secondi (predefinito un'ora: le passkey scritte dopo dal test sono più
 * recenti della nomina).
 */
export async function nominateAdmin(
  owner: Pool,
  userId: string,
  options: { createdSecondsAgo?: number; active?: boolean } = {},
): Promise<void> {
  await owner.query(
    `INSERT INTO public.platform_admins (user_id, active, created_at)
     VALUES ($1, $2, now() - make_interval(secs => $3::double precision))`,
    [userId, options.active ?? true, options.createdSecondsAgo ?? 3600],
  );
}

export interface PlatformAdminRow {
  active: boolean;
  createdAt: Date;
}

/** La riga di platform_admins dell'utente, o undefined. */
export async function platformAdminOf(owner: Pool, userId: string): Promise<PlatformAdminRow | undefined> {
  const result = await owner.query<PlatformAdminRow>(
    'SELECT active, created_at AS "createdAt" FROM public.platform_admins WHERE user_id = $1',
    [userId],
  );
  return result.rows[0];
}

/** Cambia la riga di platform_admins: active e/o created_at retrodatato di quei secondi. */
export async function changePlatformAdmin(
  owner: Pool,
  userId: string,
  change: { active?: boolean; createdSecondsAgo?: number },
): Promise<void> {
  const result = await owner.query(
    `UPDATE public.platform_admins
        SET active = COALESCE($2::boolean, active),
            created_at = CASE WHEN $3::double precision IS NULL THEN created_at
                              ELSE now() - make_interval(secs => $3::double precision) END
      WHERE user_id = $1`,
    [userId, change.active ?? null, change.createdSecondsAgo ?? null],
  );
  expect(result.rowCount, 'riga di platform_admins da cambiare').toBe(1);
}

/** Retrodata passkey."createdAt" di quei secondi (negativi: nel futuro). */
export async function setPasskeyCreatedAt(owner: Pool, passkeyId: string, secondsAgo: number): Promise<Date> {
  const result = await owner.query<{ createdAt: Date }>(
    `UPDATE public."passkey" SET "createdAt" = now() - make_interval(secs => $2::double precision)
      WHERE "id" = $1 RETURNING "createdAt"`,
    [passkeyId, secondsAgo],
  );
  expect(result.rowCount, 'passkey da retrodatare').toBe(1);
  return result.rows[0]!.createdAt;
}

/** is_platform_admin e platform_admin_since dell'utente, chiamate da app_user come le chiama l'app. */
export async function adminFunctionsOf(app: Pool, userId: string): Promise<{ isAdmin: boolean; since: Date | null }> {
  const result = await app.query<{ is_admin: boolean; since: Date | null }>(
    'SELECT public.is_platform_admin($1) AS is_admin, public.platform_admin_since($1) AS since',
    [userId],
  );
  return { isAdmin: result.rows[0]!.is_admin, since: result.rows[0]!.since };
}

export interface EnrollmentTokenRow {
  tokenHash: string;
  userId: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

/** Scrive un link di registrazione per l'utente: valido `expiresInSeconds` secondi (negativi: scaduto), già usato con `used`. */
export async function insertEnrollmentToken(
  owner: Pool,
  userId: string,
  options: { expiresInSeconds?: number; used?: boolean } = {},
): Promise<string> {
  const token = newEnrollmentToken();
  await owner.query(
    `INSERT INTO public.admin_enrollment_tokens (token_hash, user_id, expires_at, used_at)
     VALUES ($1, $2, now() + make_interval(secs => $3::double precision), CASE WHEN $4::boolean THEN now() END)`,
    [enrollmentHashOf(token), userId, options.expiresInSeconds ?? 30 * 60, options.used ?? false],
  );
  return token;
}

/** Le righe di admin_enrollment_tokens dell'utente, dalla più vecchia. */
export async function enrollmentTokensOf(owner: Pool, userId: string): Promise<EnrollmentTokenRow[]> {
  const result = await owner.query<EnrollmentTokenRow>(
    `SELECT token_hash AS "tokenHash", user_id AS "userId", expires_at AS "expiresAt", used_at AS "usedAt",
            created_at AS "createdAt"
       FROM public.admin_enrollment_tokens WHERE user_id = $1 ORDER BY created_at, token_hash`,
    [userId],
  );
  return result.rows;
}

/** La riga di admin_enrollment_tokens del token, o undefined. */
export async function enrollmentTokenOf(owner: Pool, token: string): Promise<EnrollmentTokenRow | undefined> {
  const result = await owner.query<EnrollmentTokenRow>(
    `SELECT token_hash AS "tokenHash", user_id AS "userId", expires_at AS "expiresAt", used_at AS "usedAt",
            created_at AS "createdAt"
       FROM public.admin_enrollment_tokens WHERE token_hash = $1`,
    [enrollmentHashOf(token)],
  );
  return result.rows[0];
}

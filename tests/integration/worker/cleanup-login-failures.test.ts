import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb, getPool } from '@/server/db/client';
import {
  CLEANUP_LOGIN_FAILURES_CRON,
  CLEANUP_LOGIN_FAILURES_QUEUE,
  cleanupLoginFailures,
} from '@/server/jobs/cleanup-login-failures';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool } from '../../fixtures/db';

// Il lavoro notturno auth.cleanupLoginFailures (03 ACC-004 e ACC-008, §Better Auth, riga `rateLimit`, e §Tabelle; 02
// two_factor_purge_unverified; 05 §Lavori periodici; ACC-T04, note (6) e (7) del piano e (a) della fase test). Il
// gestore cleanupLoginFailures() usa il pool del processo: nel progetto int-worker DATABASE_URL =
// TEST_DATABASE_WORKER_URL, cioè app_worker, il ruolo del worker vero, che su twoFactor non ha permessi. Cancella:
// - le righe di login_failures con failed_at più vecchia di 1 giorno;
// - le righe di two_factor_failures con last_failure_at più vecchia di 48 ore;
// - con two_factor_purge_unverified(), le righe di twoFactor con verified = false e pending_since più vecchia di 15
//   minuti; mai una verificata, nemmeno con verified NULL (in Better Auth 1.7.29 NULL vale come verificato, e la
//   colonna ha DEFAULT true senza NOT NULL: la funzione usa verified = false, non IS NOT TRUE).
// Il database dei test è quello dello sviluppo, condiviso con i file che girano in parallelo: il test controlla solo le
// proprie righe, mai il numero di righe cancellate restituito. Il tempo si sposta retrodatando le righe con il
// proprietario (00 §5). Le righe di twoFactor sono di utenti diversi (indice unico su userId, nota (u) della sesta
// revisione di ACC-T03), e pending_since si retrodata con un UPDATE separato dopo l'inserimento: il trigger
// two_factor_pending_since (BEFORE INSERT) sovrascrive con now() il valore inserito, mentre su UPDATE scatta solo al
// cambio di secret. Le righe di two_factor_failures e twoFactor seguono la cancellazione degli utenti (ON DELETE
// CASCADE); quelle di login_failures hanno un email_hash proprio del test e si cancellano alla fine.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const createdEmailHashes: string[] = [];

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

/** Un email_hash proprio del test: 64 caratteri esadecimali, come l'HMAC-SHA-256 dell'email (03, nota (5) del piano). */
function newEmailHash(): string {
  const hash = createHash('sha256').update(`pulizia-${randomUUID()}`).digest('hex');
  createdEmailHashes.push(hash);
  return hash;
}

beforeAll(async () => {
  const result = await getPool().query<{ current_user: string }>('SELECT current_user');
  expect(result.rows[0]?.current_user, 'il gestore usa il pool del worker').toBe('app_worker');
});

afterAll(async () => {
  if (createdEmailHashes.length > 0) {
    await owner().query('DELETE FROM public.login_failures WHERE email_hash = ANY($1::text[])', [createdEmailHashes]);
  }
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await closeDb();
  await closeRolePools();
});

/**
 * Una riga di twoFactor dell'utente con il verified dato e pending_since di quei minuti fa: inserita e poi retrodatata
 * con un UPDATE separato, perché all'inserimento il trigger mette now() (00 §5). L'età la restituisce lo stesso UPDATE,
 * dopo i trigger: così si vede che il trigger non ha toccato la retrodatazione, senza una lettura successiva che una
 * pulizia arrivata nel frattempo potrebbe trovare già cancellata.
 */
async function insertTwoFactor(userId: string, verified: boolean | null, pendingMinutesAgo: number): Promise<string> {
  const id = randomUUID();
  await owner().query(
    `INSERT INTO public."twoFactor" ("id", "secret", "backupCodes", "userId", "verified")
     VALUES ($1, 'segreto-cifrato', 'codici-cifrati', $2, $3)`,
    [id, userId, verified],
  );
  const backdated = await owner().query<{ minutes: number }>(
    `UPDATE public."twoFactor" SET "pending_since" = now() - make_interval(mins => $2::int) WHERE "id" = $1
     RETURNING extract(epoch FROM now() - "pending_since")::float / 60 AS minutes`,
    [id, pendingMinutesAgo],
  );
  expect(backdated.rows, 'riga di twoFactor retrodatata').toHaveLength(1);
  expect(backdated.rows[0]!.minutes, 'pending_since dopo il trigger').toBeCloseTo(pendingMinutesAgo, 3);
  return id;
}

/** Le righe di twoFactor, fra quelle date, che esistono ancora (id ordinati). */
async function existingTwoFactor(ids: readonly string[]): Promise<string[]> {
  const result = await owner().query<{ id: string }>(
    'SELECT "id" FROM public."twoFactor" WHERE "id" = ANY($1::text[])',
    [ids],
  );
  return result.rows.map((row) => row.id).sort();
}

/** La riga di two_factor_failures dell'utente, con l'ultimo tentativo di quelle ore fa (finestra aperta un'ora prima). */
async function insertTwoFactorFailures(userId: string, lastFailureHoursAgo: number): Promise<void> {
  await owner().query(
    `INSERT INTO public.two_factor_failures (user_id, count, window_start, last_failure_at)
     VALUES ($1, 3, now() - make_interval(hours => $2::int + 1), now() - make_interval(hours => $2::int))`,
    [userId, lastFailureHoursAgo],
  );
}

/** Gli utenti, fra quelli dati, che hanno ancora la riga di two_factor_failures (in ordine, ordinati qui). */
async function usersWithFailures(userIds: readonly string[]): Promise<string[]> {
  const result = await owner().query<{ user_id: string }>(
    'SELECT user_id FROM public.two_factor_failures WHERE user_id = ANY($1::text[])',
    [userIds],
  );
  return result.rows.map((row) => row.user_id).sort();
}

/** Una riga di login_failures per l'hash dato, con failed_at di quelle ore fa (00 §5). */
async function insertLoginFailure(emailHash: string, hoursAgo: number): Promise<void> {
  await owner().query(
    `INSERT INTO public.login_failures (email_hash, failed_at) VALUES ($1, now() - make_interval(hours => $2::int))`,
    [emailHash, hoursAgo],
  );
}

/** Le ore trascorse (arrotondate) dalle righe di login_failures dell'hash dato, dalla più vecchia. */
async function loginFailureHours(emailHash: string): Promise<number[]> {
  const result = await owner().query<{ hours: number }>(
    `SELECT round(extract(epoch FROM now() - failed_at) / 3600)::int AS hours
       FROM public.login_failures WHERE email_hash = $1 ORDER BY failed_at`,
    [emailHash],
  );
  return result.rows.map((row) => row.hours);
}

describe('pulizia notturna degli accessi (auth.cleanupLoginFailures)', () => {
  it('ACC-004 ACC-008: il lavoro è la coda auth.cleanupLoginFailures, pianificata con il cron 30 4 * * * (ogni giorno alle 4:30)', () => {
    expect(CLEANUP_LOGIN_FAILURES_QUEUE).toBe('auth.cleanupLoginFailures');
    expect(CLEANUP_LOGIN_FAILURES_CRON).toBe('30 4 * * *');
  });

  it('ACC-008: cancella la riga di twoFactor non verificata con pending_since di 16 minuti fa e lascia quella non verificata di 14 minuti fa e quelle verificate (verified true, o NULL come la tratta Better Auth), anche di 16 minuti fa', async () => {
    const stale = await insertTwoFactor((await newUser('pulizia-non-verificata-16')).id, false, 16);
    const recent = await insertTwoFactor((await newUser('pulizia-non-verificata-14')).id, false, 14);
    const verified = await insertTwoFactor((await newUser('pulizia-verificata')).id, true, 16);
    const nullVerified = await insertTwoFactor((await newUser('pulizia-verificata-null')).id, null, 16);

    await cleanupLoginFailures();

    expect(await existingTwoFactor([stale, recent, verified, nullVerified])).toEqual(
      [recent, verified, nullVerified].sort(),
    );
  });

  it('ACC-004: cancella la riga di two_factor_failures con last_failure_at di 49 ore fa e lascia quella di 47 ore fa', async () => {
    const old = await newUser('pulizia-contatore-49');
    const kept = await newUser('pulizia-contatore-47');
    await insertTwoFactorFailures(old.id, 49);
    await insertTwoFactorFailures(kept.id, 47);

    await cleanupLoginFailures();

    expect(await usersWithFailures([old.id, kept.id])).toEqual([kept.id]);
  });

  it('ACC-004: cancella la riga di login_failures con failed_at di 25 ore fa e lascia quella di 23 ore fa, per lo stesso email_hash', async () => {
    const emailHash = newEmailHash();
    await insertLoginFailure(emailHash, 25);
    await insertLoginFailure(emailHash, 23);

    await cleanupLoginFailures();

    expect(await loginFailureHours(emailHash)).toEqual([23]);
  });
});

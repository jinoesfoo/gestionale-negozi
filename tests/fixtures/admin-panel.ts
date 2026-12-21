// Aiuti dei test d'integrazione del pannello amministratore di ADM-T03 (07 ADM-004…ADM-014; 02 §Funzioni di
// piattaforma, righe 145-158; note del piano di ADM-T03 e della fase test, 17/12/2026). Come tests/fixtures/shops.ts
// riceve i Pool (del proprietario, di app_user o di app_jobs) come argomento, non importa vitest né moduli di src/ e
// non legge process.env. Le funzioni di piattaforma si chiamano da app_user in una transazione con set_config(…, true),
// come withUser e withShop: con il contesto dato (app.user_id, app.shop_id, vuoti se mancano). Il tempo si sposta
// retrodatando le colonne con il proprietario (00 §5), mai con orologi finti. SQL esplicito con nomi qualificati;
// messaggi italiani senza valori.
import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

/** Il contesto della transazione: app.user_id e app.shop_id (vuoti se mancano). */
export interface SqlContext {
  userId?: string;
  shopId?: string;
}

async function begin(client: PoolClient, context: SqlContext): Promise<void> {
  await client.query('BEGIN');
  await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.shop_id', $2, true)", [
    context.userId ?? '',
    context.shopId ?? '',
  ]);
}

/** Esegue fn sul pool dato in una transazione con il contesto, poi COMMIT (ROLLBACK se fn fallisce). */
export async function committed<T>(
  pool: Pool,
  context: SqlContext,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let ok = false;
  try {
    await begin(client, context);
    const result = await fn(client);
    ok = true;
    return result;
  } finally {
    await client.query(ok ? 'COMMIT' : 'ROLLBACK').catch(() => undefined);
    client.release();
  }
}

/** Esegue fn sul pool dato in una transazione con il contesto, e la annulla sempre. */
export async function rolledBack<T>(
  pool: Pool,
  context: SqlContext,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await begin(client, context);
    return await fn(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

/** Il codice SQLSTATE dell'istruzione eseguita con il contesto in una transazione annullata, oppure null se riesce. */
export async function sqlStateOf(
  pool: Pool,
  context: SqlContext,
  text: string,
  values: unknown[] = [],
): Promise<string | null> {
  return rolledBack(pool, context, async (client) => {
    try {
      await client.query(text, values);
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? 'senza-codice';
    }
  });
}

/** Le colonne del ciclo di vita di shops che le azioni del pannello leggono e scrivono (02 §Tabella `shops`). */
export interface ShopLifecycle {
  status: string;
  status_changed_at: Date;
  created_at: Date;
  closed_at: Date | null;
  reopened_at: Date | null;
  last_activity_at: Date | null;
  grace_started_at: Date | null;
  suspended_at: Date | null;
  failure_reminder_sent_at: Date | null;
  trial_inactivity_warned_at: Date | null;
  purge_notice_sent_at: Date | null;
  purge_requested_at: Date | null;
}

/** Le colonne di data del ciclo di vita che il test può spostare. */
export type LifecycleDateColumn = Exclude<keyof ShopLifecycle, 'status'>;

const DATE_COLUMNS: readonly LifecycleDateColumn[] = [
  'status_changed_at',
  'created_at',
  'closed_at',
  'reopened_at',
  'last_activity_at',
  'grace_started_at',
  'suspended_at',
  'failure_reminder_sent_at',
  'trial_inactivity_warned_at',
  'purge_notice_sent_at',
  'purge_requested_at',
];

/** Le colonne del ciclo di vita del negozio, lette dal proprietario. */
export async function shopLifecycleOf(owner: Pool, shopId: string): Promise<ShopLifecycle> {
  const result = await owner.query<ShopLifecycle>(
    `SELECT status, ${DATE_COLUMNS.join(', ')} FROM public.shops WHERE id = $1::uuid`,
    [shopId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('Negozio di prova non trovato: mancano le sue date.');
  return row;
}

/**
 * Cambia lo stato e le date del ciclo di vita con il proprietario, senza passare dalle funzioni (preparativi): ogni
 * data è now() meno quei secondi (negativi: nel futuro), oppure null.
 */
export async function setShopLifecycle(
  owner: Pool,
  shopId: string,
  change: { status?: string } & Partial<Record<LifecycleDateColumn, number | null>>,
): Promise<void> {
  const sets: string[] = [];
  const values: unknown[] = [shopId];
  if (change.status !== undefined) {
    values.push(change.status);
    sets.push(`status = $${values.length}`);
  }
  for (const column of DATE_COLUMNS) {
    const secondsAgo = change[column];
    if (secondsAgo === undefined) continue;
    if (secondsAgo === null) {
      sets.push(`${column} = NULL`);
    } else {
      values.push(secondsAgo);
      sets.push(`${column} = now() - make_interval(secs => $${values.length}::double precision)`);
    }
  }
  if (sets.length === 0) return;
  const result = await owner.query(`UPDATE public.shops SET ${sets.join(', ')} WHERE id = $1::uuid`, values);
  if (result.rowCount !== 1) throw new Error('Negozio di prova non trovato: il ciclo di vita non è cambiato.');
}

/** Un invito del negozio scritto dal proprietario, con un hash casuale al posto di quello del token; restituisce l'id. */
export async function insertTestInvitation(
  owner: Pool,
  shopId: string,
  invite: { email: string; role: 'owner' | 'manager' | 'accountant'; invitedBy: string; expiresInSeconds?: number },
): Promise<string> {
  const result = await owner.query<{ id: string }>(
    `INSERT INTO public.invitations (shop_id, email, role, token_hash, invited_by, expires_at)
     VALUES ($1::uuid, $2, $3, $4, $5, now() + make_interval(secs => $6::double precision))
     RETURNING id::text AS id`,
    [
      shopId,
      invite.email,
      invite.role,
      randomBytes(32).toString('hex'),
      invite.invitedBy,
      invite.expiresInSeconds ?? 7 * 86_400,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error("L'invito di prova non è stato scritto.");
  return id;
}

export interface TestInvitationRow {
  id: string;
  email: string;
  role: string;
  token_hash: string;
  invited_by: string;
  accepted_at: Date | null;
  /** Secondi alla scadenza (negativi o zero: scaduto). */
  expires_in: number;
}

/** Gli inviti del negozio, dal più vecchio. */
export async function invitationsOf(owner: Pool, shopId: string): Promise<TestInvitationRow[]> {
  const result = await owner.query<TestInvitationRow>(
    `SELECT id::text AS id, email, role, token_hash, invited_by, accepted_at,
            extract(epoch FROM expires_at - clock_timestamp())::float8 AS expires_in
       FROM public.invitations WHERE shop_id = $1::uuid ORDER BY created_at, id`,
    [shopId],
  );
  return result.rows;
}

export interface TestQueuedJob {
  id: string;
  data: Record<string, unknown>;
  state: string;
  singleton_key: string | null;
}

/** I lavori invoicing.sdi dei negozi dati in pgboss.job (connessione di app_jobs), in ordine di creazione. */
export async function invoicingSdiJobs(jobs: Pool, shopIds: readonly string[]): Promise<TestQueuedJob[]> {
  const result = await jobs.query<TestQueuedJob>(
    `SELECT id::text AS id, data, state::text AS state, singleton_key FROM pgboss.job
      WHERE name = 'invoicing.sdi' AND data->>'shopId' = ANY($1::text[])
      ORDER BY created_on, id`,
    [shopIds],
  );
  return result.rows;
}

/** Cancella i lavori invoicing.sdi dei negozi dati (pulizia della prova). */
export async function deleteInvoicingSdiJobs(jobs: Pool, shopIds: readonly string[]): Promise<void> {
  if (shopIds.length === 0) return;
  await jobs.query("DELETE FROM pgboss.job WHERE name = 'invoicing.sdi' AND data->>'shopId' = ANY($1::text[])", [
    shopIds,
  ]);
}

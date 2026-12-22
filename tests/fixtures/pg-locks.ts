// Aiuti per le prove con due transazioni concorrenti sul database dei test (BIL-T09: purge_shop, shops_to_purge e il
// ricontrollo di admin:purge-test-shops sotto il blocco della riga del negozio), sul modello di quelli di
// tests/integration/app/billing-functions.test.ts. Lo schema di una prova:
// 1. il rivale apre la sua transazione e prende il blocco (o scrive), senza confermare;
// 2. la chiamata provata parte senza await (settle) e si ferma sul blocco: waitUntilBlocked lo aspetta guardando
//    pg_locks da una terza connessione;
// 3. il rivale conferma (COMMIT) o annulla (ROLLBACK), e solo dopo si aspetta l'esito della chiamata.
// Il rivale va chiuso sempre, anche quando waitUntilBlocked fallisce, prima di aspettare la chiamata ferma e prima di
// annullare altre transazioni sulla stessa connessione: node-pg mette in coda ogni istruzione dietro quella che aspetta
// il blocco, e un ROLLBACK in coda lascerebbe la prova ferma fino al tempo massimo di Vitest.
import type { Pool, PoolClient } from 'pg';

/**
 * Il pid della connessione. Con un Pool vale solo se il pool ha una sola connessione (max: 1), come quello di
 * createOwnerConnection: pool.query usa sempre quella.
 */
export async function backendPid(connection: PoolClient | Pool): Promise<number> {
  const result = await connection.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  const pid = result.rows[0]?.pid;
  if (pid === undefined) throw new Error('pg_backend_pid() senza risultato.');
  return pid;
}

/**
 * Aspetta, al più `timeoutMs`, che la connessione con quel pid sia ferma su un blocco non ancora concesso, guardando
 * pg_locks dalla connessione `observer` (un'altra connessione, che non partecipa alla prova).
 */
export async function waitUntilBlocked(observer: Pool, pid: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await observer.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM pg_locks WHERE pid = $1 AND NOT granted',
      [pid],
    );
    if ((result.rows[0]?.n ?? 0) > 0) return;
    if (Date.now() > deadline) {
      throw new Error('La chiamata provata non si è fermata ad aspettare il blocco del rivale.');
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Una promessa che non rifiuta mai: l'esito, oppure l'errore. */
export function settle<T>(promise: Promise<T>): Promise<{ value: T } | { error: unknown }> {
  return promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
}

/**
 * Aspetta, al più `timeoutMs`, che una connessione qualsiasi sia ferma su un blocco tenuto dalla connessione con il
 * pid `blockerPid` (pg_blocking_pids), guardando da `observer`. Serve quando la chiamata provata usa una connessione di
 * un pool che la prova non vede, come quello dell'app in una route, di cui non si conosce il pid (OPS-T08, piano
 * rivisto dopo la prima revisione, R4).
 */
export async function waitUntilBlockedBy(observer: Pool, blockerPid: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await observer.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int = ANY (pg_blocking_pids(pid))',
      [blockerPid],
    );
    if ((result.rows[0]?.n ?? 0) > 0) return;
    if (Date.now() > deadline) {
      throw new Error('Nessuna connessione si è fermata ad aspettare il blocco del rivale.');
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

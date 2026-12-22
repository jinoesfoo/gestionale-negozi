// Connessioni con le credenziali del proprietario (01 §Client del database, 00 R-DATI-3): si importa solo dai punti
// di ingresso src/migrate.ts, src/cli.ts, src/isolation-check.ts e dai comandi src/cli/commands/**. L'indirizzo lo
// passa chi chiama, dopo aver validato il proprio ambiente (DATABASE_OWNER_URL, come app_owner).
// Da BIL-T09 (05, note del piano, decisione 9) c'è anche la connessione come app_user di isolation-check
// (ISOLATION_APP_DATABASE_URL), che 01 §Client del database mette in questo file accanto a quella del proprietario.
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

export interface OwnerConnection {
  db: NodePgDatabase;
  /**
   * Il pool della connessione, per createDbContext quando un comando deve impostare il contesto di un negozio
   * (app.shop_id) per una funzione di piattaforma, come billing:test-clock-customer con billing_attach_checkout (BIL-T07).
   */
  pool: Pool;
  /** Chiude la connessione: la chiama chi l'ha aperta, anche in caso di errore. */
  close: () => Promise<void>;
}

export interface OwnerConnectionOptions {
  /**
   * Limite di attesa dei blocchi, in millisecondi (`lock_timeout` come parametro di avvio della connessione). Lo usano
   * le migrazioni (src/migrate.ts, MIGRATION_LOCK_TIMEOUT_MS; 08, piano rivisto di OPS-T08, R1): una migrazione che
   * aspetta un blocco tenuto da una transazione lunga si annulla (55P03) invece di far aspettare dietro di sé le query
   * dell'app. Senza, la connessione resta senza limite (comandi del CLI, isolation-check).
   */
  lockTimeoutMs?: number;
}

/** Una connessione come app_owner, con una sola connessione al database (migrazioni e comandi sono sequenziali). */
export function createOwnerConnection(url: string, options: OwnerConnectionOptions = {}): OwnerConnection {
  const { lockTimeoutMs } = options;
  const pool = new Pool({
    connectionString: url,
    max: 1,
    ...(lockTimeoutMs === undefined ? {} : { options: `-c lock_timeout=${lockTimeoutMs}` }),
  });
  // Come in client.ts: fra una query e l'altra la connessione torna libera nel pool, e se cade lì (database riavviato)
  // il pool emette 'error'; senza ascoltatore il processo terminerebbe con un errore non gestito. La query successiva
  // apre una connessione nuova, o fallisce con il suo errore. Si scrive solo il codice dell'errore, non il messaggio.
  pool.on('error', (error: Error & { code?: string }) => {
    console.error(`Connessione inattiva del proprietario caduta (${error.code ?? 'senza codice'}).`);
  });
  return { db: drizzle({ client: pool }), pool, close: () => pool.end() };
}

export interface IsolationAppConnection {
  /**
   * Il pool di una sola connessione: createDbContext vi apre le transazioni con il contesto del negozio, e il controllo
   * senza contesto di NEG-003 ne riprende la stessa connessione, riusata dopo una di quelle transazioni.
   */
  pool: Pool;
  /** Chiude la connessione: la chiama chi l'ha aperta, anche in caso di errore. */
  close: () => Promise<void>;
}

/**
 * Una connessione come app_user per isolation-check (ISOLATION_APP_DATABASE_URL; 05 BIL-T09, decisione 9), con una
 * sola connessione al database. Crearla non apre nessun collegamento: il primo lo apre la prima query.
 */
export function createIsolationAppConnection(url: string): IsolationAppConnection {
  const pool = new Pool({ connectionString: url, max: 1 });
  // Come per il proprietario: una connessione inattiva che cade emette 'error' sul pool, che senza ascoltatore
  // terminerebbe il processo. Si scrive solo il codice dell'errore, non il messaggio.
  pool.on('error', (error: Error & { code?: string }) => {
    console.error(`Connessione inattiva di app_user caduta (${error.code ?? 'senza codice'}).`);
  });
  // Una connessione presa dal pool e tenuta fuori (il controllo senza contesto di NEG-003 la tiene per tutte le tabelle)
  // non ha l'ascoltatore del pool: se cadesse, 'error' senza ascoltatori terminerebbe il processo prima della pulizia
  // dei negozi di prova. Ognuna ha quindi il suo, che scrive solo il codice; la query in corso fallisce da sé.
  pool.on('connect', (client) => {
    client.on('error', (error: Error & { code?: string }) => {
      console.error(`Connessione di app_user caduta (${error.code ?? 'senza codice'}).`);
    });
  });
  return { pool, close: () => pool.end() };
}

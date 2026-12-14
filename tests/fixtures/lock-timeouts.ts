// Il tempo massimo di attesa di un blocco (lock_timeout) in vigore a ogni istruzione delle transazioni che il codice
// apre su un pool, per le prove delle transazioni che lo impostano con SET LOCAL (05, note della fase codice di
// BIL-T09: il lavoro shops.purge e il comando admin:purge-test-shops aspettano un blocco al più 30 secondi, e un
// negozio bloccato da un'altra sessione fallisce con 55P03 invece di fermare il giro). Il valore si legge con
// SHOW lock_timeout sulla stessa connessione, subito prima di ogni istruzione e subito dopo ogni COMMIT: la prova
// guarda il valore in vigore, non il testo che lo imposta, e vede anche un valore rimasto sulla connessione dopo la
// transazione (un SET senza LOCAL), che tornerebbe al pool per chi la prende dopo. Si registrano le connessioni prese
// con pool.connect() senza argomenti, cioè quelle delle transazioni: le apre così sia il codice che usa pg sia
// drizzle con node-postgres. pool.query e le chiamate con callback passano senza essere registrate.
import type { Pool, PoolClient, QueryResult } from 'pg';
import { expect, vi } from 'vitest';

/** Un'istruzione del codice, con il lock_timeout in vigore subito prima, come lo scrive SHOW (per esempio 30s). */
export interface RecordedStatement {
  text: string;
  lockTimeout: string;
}

export interface LockTimeoutRecord<T> {
  /** Quello che ha restituito la funzione eseguita. */
  result: T;
  /** Le istruzioni nell'ordine in cui il codice le ha mandate, su tutte le connessioni prese durante l'esecuzione. */
  statements: RecordedStatement[];
  /** Il lock_timeout della connessione subito dopo ogni COMMIT, nell'ordine. */
  afterCommit: string[];
}

type Query = (...args: unknown[]) => Promise<QueryResult>;

/** Il testo dell'istruzione: pg la riceve come testo o come oggetto con `text` (drizzle passa { name, text }). */
function statementText(first: unknown): string {
  if (typeof first === 'string') return first.trim();
  const text = (first as { text?: unknown } | null)?.text;
  return typeof text === 'string' ? text.trim() : String(first);
}

/**
 * Esegue `run` registrando le istruzioni mandate sulle connessioni che prende con `pool.connect()`, ciascuna con il
 * lock_timeout in vigore subito prima, e il lock_timeout subito dopo ogni COMMIT. Alla fine toglie le spie, anche se
 * `run` fallisce.
 */
export async function recordLockTimeouts<T>(pool: Pool, run: () => Promise<T>): Promise<LockTimeoutRecord<T>> {
  const statements: RecordedStatement[] = [];
  const afterCommit: string[] = [];
  const restores: (() => void)[] = [];
  const connect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;

  const watch = (client: PoolClient): PoolClient => {
    const query = client.query.bind(client) as Query;
    const show = async () => String((await query('SHOW lock_timeout')).rows[0]?.lock_timeout);
    const spy = vi.spyOn(client, 'query').mockImplementation((async (...args: unknown[]) => {
      // Le chiamate con callback non vengono dal codice provato: passano senza essere registrate.
      if (typeof args.at(-1) === 'function') return query(...args);
      const text = statementText(args[0]);
      statements.push({ text, lockTimeout: await show() });
      const result = await query(...args);
      if (/^commit$/i.test(text)) afterCommit.push(await show());
      return result;
    }) as never);
    restores.push(() => spy.mockRestore());
    return client;
  };

  const connectSpy = vi
    .spyOn(pool, 'connect')
    .mockImplementation(((...args: unknown[]) =>
      args.length > 0 ? connect(...args) : (connect() as Promise<PoolClient>).then(watch)) as never);
  try {
    const result = await run();
    return { result, statements, afterCommit };
  } finally {
    connectSpy.mockRestore();
    for (const restore of restores) restore();
  }
}

/**
 * Le istruzioni registrate sono una sola transazione che, come prima istruzione dopo BEGIN, porta lock_timeout a
 * `timeout`: tutte le istruzioni seguenti, fra cui almeno una che corrisponde a `main`, girano con quel valore, e dopo
 * il COMMIT la connessione torna al valore che aveva prima del BEGIN (SET LOCAL). Il valore di prima deve essere
 * diverso da `timeout`, altrimenti la prova non distinguerebbe nulla.
 */
export function expectLockTimeoutTransaction(record: LockTimeoutRecord<unknown>, main: RegExp, timeout = '30s'): void {
  const { statements, afterCommit } = record;
  const texts = statements.map((statement) => statement.text);
  expect(texts[0], 'la prima istruzione apre la transazione').toMatch(/^begin$/i);
  expect(texts.at(-1), "l'ultima la conclude").toMatch(/^commit$/i);
  expect(
    texts.filter((text) => /^(begin|commit|rollback)$/i.test(text)),
    'una sola transazione',
  ).toHaveLength(2);
  const before = statements[0]?.lockTimeout;
  expect(before, `il valore della connessione prima della transazione non è già ${timeout}`).not.toBe(timeout);
  const following = statements.slice(2, -1);
  expect(following.length, "dopo l'istruzione che imposta il tempo, almeno un'altra").toBeGreaterThan(0);
  expect(following, `ogni istruzione dopo la prima della transazione gira con lock_timeout ${timeout}`).toEqual(
    following.map(({ text }) => ({ text, lockTimeout: timeout })),
  );
  expect(
    texts.some((text) => main.test(text)),
    `un'istruzione come ${String(main)}`,
  ).toBe(true);
  expect(afterCommit, 'dopo il COMMIT la connessione torna al valore di prima').toEqual([before]);
}

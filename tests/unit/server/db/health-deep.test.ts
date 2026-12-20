import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readDeepHealthSnapshot } from '@/server/db/health-deep';

// readDeepHealthSnapshot di src/server/db/health-deep.ts senza database (08 OPS-010; OPS-T04, rilettura anticipata del
// 19/12/2026, B1 e B3), con getDb di client.ts sostituito da un client finto: la transazione registra il testo delle
// query scritte a mano (execute) e risponde alla lettura di pg_stat_archiver con la riga di `state.clockRow`; le
// letture con il generatore di query (select) non trovano righe. Le letture vere sono nel test di integrazione
// tests/integration/app/health-deep.test.ts.
// - B3: il limite di 5 secondi di /api/health/deep abbandona solo la promessa; SET LOCAL statement_timeout, prima di
//   ogni lettura, libera anche la connessione del pool se una lettura aspetta un blocco.
// - B1: le query scritte a mano danno i timestamptz come testo; una data che non si legge fa fallire la lettura (e con
//   lei i controlli dell'istantanea), invece di dare una data non valida con cui ogni confronto di età è falso.

const state = vi.hoisted(() => ({
  executed: [] as string[],
  clockRow: {} as Record<string, unknown>,
  options: undefined as unknown,
}));

const dialect = new PgDialect();

/** La catena del generatore di query: from, where e orderBy la restituiscono, limit non trova righe. */
const emptySelect = {
  from: () => emptySelect,
  where: () => emptySelect,
  orderBy: () => emptySelect,
  limit: async () => [],
};

const fakeTx = {
  execute: async (query: SQL) => {
    const text = dialect.sqlToQuery(query).sql.trim();
    state.executed.push(text);
    return { rows: text.includes('pg_stat_archiver') ? [state.clockRow] : [] };
  },
  select: () => emptySelect,
};

vi.mock('@/server/db/client', () => ({
  getDb: () => ({
    transaction: async (fn: (tx: typeof fakeTx) => Promise<unknown>, options: unknown) => {
      state.options = options;
      return fn(fakeTx);
    },
  }),
}));

const VALID = { dbNow: '2026-12-19T15:00:00.000Z', lastArchivedAt: null, lastFailedAt: null };

beforeEach(() => {
  state.executed = [];
  state.clockRow = { ...VALID };
  state.options = undefined;
});

describe('readDeepHealthSnapshot, senza database', () => {
  it('OPS-010: prima di ogni lettura mette un limite di 5 secondi alle query della transazione (statement_timeout)', async () => {
    const snapshot = await readDeepHealthSnapshot();
    expect(state.executed[0]).toBe("SET LOCAL statement_timeout = '5s'");
    expect(state.executed.slice(1).some((text) => text.includes('pg_stat_archiver'))).toBe(true);
    expect(state.options).toEqual({ isolationLevel: 'repeatable read', accessMode: 'read only' });
    expect(snapshot.dbNow).toEqual(new Date(VALID.dbNow));
  });

  it.each(['dbNow', 'lastArchivedAt', 'lastFailedAt'])(
    'OPS-010: una data del database che non si legge (in %s) fa fallire la lettura, non dà una data non valida',
    async (field) => {
      state.clockRow = { ...VALID, [field]: 'non è una data' };
      await expect(readDeepHealthSnapshot()).rejects.toThrow();
    },
  );

  it('OPS-010: le date valide passano, anche quelle di pg_stat_archiver', async () => {
    state.clockRow = {
      dbNow: VALID.dbNow,
      lastArchivedAt: '2026-12-19T14:59:00.000Z',
      lastFailedAt: '2026-12-18T10:00:00.000Z',
    };
    const snapshot = await readDeepHealthSnapshot();
    expect(snapshot.walArchive).toEqual({
      lastArchivedAt: new Date('2026-12-19T14:59:00.000Z'),
      lastFailedAt: new Date('2026-12-18T10:00:00.000Z'),
    });
  });
});

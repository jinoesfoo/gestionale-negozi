import { afterEach, describe, expect, it, vi } from 'vitest';

// Piano rivisto di OPS-T08 dopo la prima revisione (08, 22/12/2026, R1; 01 §Contenuto dell'immagine, `dist/migrate.js`):
// le migrazioni girano con lock_timeout di 15 secondi, così una migrazione che aspetta un blocco tenuto da una
// transazione lunga (la fotografia di un'esportazione) si annulla invece di far aspettare dietro di sé le query
// dell'app. createOwnerConnection(url, { lockTimeoutMs }) passa il limite a pg come parametro di avvio
// (`options: '-c lock_timeout=<ms>'`); senza l'opzione la connessione resta senza limite (CLI, isolation-check).
// runMigrations(url, { lockTimeoutMs }) usa MIGRATION_LOCK_TIMEOUT_MS (15 000) se non ne riceve uno. La prova sul
// database vero, con un blocco tenuto da un'altra transazione, è in tests/integration/app/migrations.test.ts.

const mocks = vi.hoisted(() => ({
  migrate: vi.fn(async () => undefined),
  syncPlatformConfig: vi.fn(async () => undefined),
  syncModules: vi.fn(async () => undefined),
  close: vi.fn(async () => undefined),
  createOwnerConnection: vi.fn(),
}));

vi.mock('drizzle-orm/node-postgres/migrator', () => ({ migrate: mocks.migrate }));
vi.mock('@/server/db/platform-config', () => ({ syncPlatformConfig: mocks.syncPlatformConfig }));
vi.mock('@/server/db/modules', () => ({ syncModules: mocks.syncModules }));
vi.mock('@/server/db/owner-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/db/owner-client')>();
  mocks.createOwnerConnection.mockImplementation(() => ({ db: {}, pool: {}, close: mocks.close }));
  return { ...actual, createOwnerConnection: mocks.createOwnerConnection };
});

const URL = 'postgres://proprietario:segnaposto@127.0.0.1:1/app';

afterEach(() => {
  vi.clearAllMocks();
});

describe('runMigrations: limite di attesa dei blocchi (FON-004, OPS-030)', () => {
  it('FON-004 OPS-030: MIGRATION_LOCK_TIMEOUT_MS è 15 000 millisecondi', async () => {
    const { MIGRATION_LOCK_TIMEOUT_MS } = await import('@/migrate');
    expect(MIGRATION_LOCK_TIMEOUT_MS).toBe(15_000);
  });

  it('FON-004 OPS-030: senza opzioni runMigrations apre la connessione del proprietario con lockTimeoutMs 15 000, poi migra, sincronizza e chiude', async () => {
    const { runMigrations } = await import('@/migrate');
    await runMigrations(URL);
    expect(mocks.createOwnerConnection).toHaveBeenCalledExactlyOnceWith(URL, { lockTimeoutMs: 15_000 });
    expect(mocks.migrate).toHaveBeenCalledOnce();
    expect(mocks.syncPlatformConfig).toHaveBeenCalledOnce();
    expect(mocks.syncModules).toHaveBeenCalledOnce();
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it('FON-004 OPS-030: con { lockTimeoutMs } runMigrations usa il valore dato', async () => {
    const { runMigrations } = await import('@/migrate');
    await runMigrations(URL, { lockTimeoutMs: 500 });
    expect(mocks.createOwnerConnection).toHaveBeenCalledExactlyOnceWith(URL, { lockTimeoutMs: 500 });
  });

  it('FON-004 OPS-030: se una migrazione fallisce la connessione si chiude lo stesso e l’errore esce', async () => {
    const { runMigrations } = await import('@/migrate');
    const failure = Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
    mocks.migrate.mockRejectedValueOnce(failure);
    await expect(runMigrations(URL)).rejects.toBe(failure);
    expect(mocks.syncPlatformConfig).not.toHaveBeenCalled();
    expect(mocks.close).toHaveBeenCalledOnce();
  });
});

describe('createOwnerConnection: lock_timeout come parametro di avvio (FON-004, OPS-030)', () => {
  it('FON-004 OPS-030: con { lockTimeoutMs } il pool ha options «-c lock_timeout=<ms>», una sola connessione e l’indirizzo dato', async () => {
    const { createOwnerConnection } =
      await vi.importActual<typeof import('@/server/db/owner-client')>('@/server/db/owner-client');
    const connection = createOwnerConnection(URL, { lockTimeoutMs: 1500 });
    try {
      const options = (connection.pool as unknown as { options: Record<string, unknown> }).options;
      expect(options.options).toBe('-c lock_timeout=1500');
      expect(options.max).toBe(1);
      expect(options.connectionString).toBe(URL);
    } finally {
      await connection.close();
    }
  });

  it('FON-004: senza opzioni il pool non ha options (i comandi del CLI e isolation-check restano senza limite)', async () => {
    const { createOwnerConnection } =
      await vi.importActual<typeof import('@/server/db/owner-client')>('@/server/db/owner-client');
    const connection = createOwnerConnection(URL);
    try {
      const options = (connection.pool as unknown as { options: Record<string, unknown> }).options;
      expect(options.options).toBeUndefined();
      expect(options.max).toBe(1);
    } finally {
      await connection.close();
    }
  });
});

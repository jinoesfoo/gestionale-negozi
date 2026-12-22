import { describe, expect, it, vi } from 'vitest';
import { DROP_DATABASE_ATTEMPTS, DROP_DATABASE_WAIT_MS, dropDatabase } from '../../fixtures/db';

// NEG-006 (ACC-T08, note del piano, punto 5): i test con un database usa e getta lo cancellano con dropDatabase, che
// riprova il DROP DATABASE … WITH (FORCE) quando PostgreSQL risponde 42501 («permission denied to terminate process»,
// un processo di autovacuum che il proprietario non superutente non può terminare) o 55006 (database in uso), al più
// DROP_DATABASE_ATTEMPTS volte con DROP_DATABASE_WAIT_MS di attesa; con un altro errore, o all'ultimo tentativo, esce.

const DROP = 'DROP DATABASE IF EXISTS app_prova WITH (FORCE)';
const pgError = (code: string) => Object.assign(new Error(`errore ${code}`), { code });

/** Un client finto che fallisce con gli errori dati, in ordine, e poi riesce. */
function client(failures: Error[]) {
  const queue = [...failures];
  return {
    query: vi.fn(async (text: string) => {
      expect(text).toMatch(/^DROP DATABASE IF EXISTS /);
      const next = queue.shift();
      if (next !== undefined) throw next;
      return { rowCount: 0 };
    }),
  };
}

describe('dropDatabase: il DROP dei database usa e getta con nuovi tentativi (NEG-006)', () => {
  it('NEG-006: senza errori una sola chiamata, con il DROP … WITH (FORCE) del nome dato, e nessuna attesa', async () => {
    const fake = client([]);
    const wait = vi.fn(async () => undefined);
    await dropDatabase(fake, 'app_prova', { wait });
    expect(fake.query.mock.calls).toEqual([[DROP]]);
    expect(wait).not.toHaveBeenCalled();
  });

  it.each(['42501', '55006'])(
    'NEG-006: con %s e poi la riuscita riprova dopo l’attesa: due chiamate, un’attesa di DROP_DATABASE_WAIT_MS',
    async (code) => {
      const fake = client([pgError(code)]);
      const wait = vi.fn(async () => undefined);
      await dropDatabase(fake, 'app_prova', { wait });
      expect(fake.query).toHaveBeenCalledTimes(2);
      expect(wait.mock.calls).toEqual([[DROP_DATABASE_WAIT_MS]]);
    },
  );

  it('NEG-006: con un altro errore non riprova: l’errore esce alla prima chiamata', async () => {
    const failure = pgError('42P04');
    const fake = client([failure]);
    const wait = vi.fn(async () => undefined);
    await expect(dropDatabase(fake, 'app_prova', { wait })).rejects.toBe(failure);
    expect(fake.query).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });

  it('NEG-006: con 42501 a ogni tentativo esce l’ultimo errore dopo DROP_DATABASE_ATTEMPTS chiamate (al più 5 secondi di attesa)', async () => {
    const failures = Array.from({ length: DROP_DATABASE_ATTEMPTS }, () => pgError('42501'));
    const fake = client(failures);
    const wait = vi.fn(async () => undefined);
    await expect(dropDatabase(fake, 'app_prova', { wait })).rejects.toBe(failures.at(-1));
    expect(fake.query).toHaveBeenCalledTimes(DROP_DATABASE_ATTEMPTS);
    expect(wait).toHaveBeenCalledTimes(DROP_DATABASE_ATTEMPTS - 1);
    expect(DROP_DATABASE_ATTEMPTS * DROP_DATABASE_WAIT_MS).toBeLessThanOrEqual(5_000);
  });

  it('NEG-006: un nome che non è un identificatore semplice è rifiutato senza chiamare il database', async () => {
    const fake = client([]);
    await expect(dropDatabase(fake, 'app; DROP TABLE x')).rejects.toThrow('Nome del database usa e getta non valido.');
    expect(fake.query).not.toHaveBeenCalled();
  });
});

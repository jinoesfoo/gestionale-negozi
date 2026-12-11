import { afterEach, describe, expect, it, vi } from 'vitest';
import { command } from '@/cli/commands/ops-row-counts';
import { runCli, type CliIo } from '@/cli/run';
import { createOwnerConnection } from '@/server/db/owner-client';
import { parseRowCountsArgs } from '@/server/ops/backup-runs';
import { validCliEnv } from '../../fixtures/env';

// La connessione del proprietario si sostituisce con una funzione che lancia: un uso sbagliato del comando non deve
// aprirla, e se la aprisse l'errore farebbe uscire il comando con 1, non con 2.
vi.mock('@/server/db/owner-client', () => ({
  createOwnerConnection: vi.fn(() => {
    throw new Error('Connessione del proprietario aperta dalla prova di ops:row-counts.');
  }),
}));

// Gli argomenti di ops:row-counts (08 OPS-004 e §pgBackRest, «Prova di ripristino mensile»; OPS-T01b, note del piano,
// «ops:row-counts»), senza database: i conteggi e l'uscita li provano i test d'integrazione
// (tests/integration/app/ops-cli.test.ts). Il comando non ha argomenti: parseRowCountsArgs([]) dà { type: 'counts' },
// ogni argomento dà { type: 'usage', message } e il comando esce con 2, con il motivo e la riga «Uso: ops:row-counts»
// su stderr, senza aprire connessioni. In fase test il comando è ancora il segnaposto di FON-T06 (codice 64).

const NAME = 'ops:row-counts';

async function runCommand(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const code = await runCli([NAME, ...args], validCliEnv(), { [NAME]: command }, io);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

afterEach(() => {
  vi.mocked(createOwnerConnection).mockClear();
});

const REJECTED: [label: string, args: string[]][] = [
  ['un nome di tabella', ['shops']],
  ['un’opzione', ['--all']],
  ['una stringa vuota', ['']],
];

describe('argomenti di ops:row-counts', () => {
  it('OPS-004: senza argomenti conta', () => {
    expect(parseRowCountsArgs([])).toEqual({ type: 'counts' });
  });

  it.each(REJECTED)('OPS-004: %s è un uso sbagliato, con un messaggio', (_label, args) => {
    expect(parseRowCountsArgs(args)).toMatchObject({ type: 'usage', message: expect.stringMatching(/\S/) });
  });
});

describe('ops:row-counts con runCli', () => {
  it.each(REJECTED)(
    'OPS-004: con %s esce con 2, con il motivo e la riga Uso su stderr, senza aprire connessioni',
    async (_label, args) => {
      const { code, out, err } = await runCommand(args);
      expect(code, err).toBe(2);
      expect(err).toMatch(/^Uso: ops:row-counts/m);
      expect(out).toBe('');
      expect(createOwnerConnection).not.toHaveBeenCalled();
    },
  );

  it('OPS-004: senza argomenti apre la connessione del proprietario con DATABASE_OWNER_URL', async () => {
    const { code } = await runCommand([]);
    expect(createOwnerConnection).toHaveBeenCalledWith(validCliEnv().DATABASE_OWNER_URL);
    expect(code).toBe(1);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { command } from '@/cli/commands/ops-record-host-metrics';
import { runCli, type CliIo } from '@/cli/run';
import { createOwnerConnection } from '@/server/db/owner-client';
import { parseHostMetricsArgs } from '@/server/ops/host-metrics';
import { validCliEnv } from '../../fixtures/env';

// La connessione del proprietario si sostituisce con una funzione che lancia: un uso sbagliato del comando non deve
// aprirla, e se la aprisse l'errore farebbe uscire il comando con 1, non con 2.
vi.mock('@/server/db/owner-client', () => ({
  createOwnerConnection: vi.fn(() => {
    throw new Error('Connessione del proprietario aperta dalla prova di ops:record-host-metrics.');
  }),
}));

// Gli argomenti di ops:record-host-metrics <disk_pct> <mem_pct> (08, riga di OPS-T04 e note del piano, «Metriche
// dell'host»; OPS-010, il controllo del disco), senza database: la riga scritta e il testo stampato li provano i test
// d'integrazione (tests/integration/app/ops-record-host-metrics.test.ts). Lo chiama ogni 5 minuti
// infra/scripts/host-metrics.sh, dal timer host-metrics.
// parseHostMetricsArgs(argomenti) dà { type: 'ok', diskPct, memPct } oppure { type: 'usage', message }: esattamente due
// argomenti, ciascuno fatto solo di cifre (niente segni, punti, spazi, esponenti), con un valore da 0 a 100.
// Un uso sbagliato fa uscire il comando con 2, con il motivo e la riga «Uso: ops:record-host-metrics …» su stderr, prima
// di aprire connessioni (createOwnerConnection). In fase test il comando è ancora il segnaposto di FON-T06 (codice 64) e
// src/server/ops/host-metrics.ts non esiste.

const NAME = 'ops:record-host-metrics';

function memoryIo() {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  return { io, out: () => out.join('\n'), err: () => err.join('\n') };
}

/** Esegue `ops:record-host-metrics <argomenti>` con runCli e un ambiente del CLI valido, come node dist/cli.js. */
async function runCommand(args: string[]) {
  const { io, out, err } = memoryIo();
  const code = await runCli([NAME, ...args], validCliEnv(), { [NAME]: command }, io);
  return { code, out: out(), err: err() };
}

afterEach(() => {
  vi.mocked(createOwnerConnection).mockClear();
});

describe('ops:record-host-metrics: gli argomenti (parseHostMetricsArgs)', () => {
  it.each<[args: string[], diskPct: number, memPct: number]>([
    [['85', '40'], 85, 40],
    [['0', '0'], 0, 0],
    [['100', '100'], 100, 100],
    [['81', '7'], 81, 7],
    [['007', '040'], 7, 40],
  ])('OPS-010: %j è accettato: disco %d, memoria %d', (args, diskPct, memPct) => {
    expect(parseHostMetricsArgs(args)).toEqual({ type: 'ok', diskPct, memPct });
  });

  it.each<[label: string, args: string[]]>([
    ['nessun argomento', []],
    ['un solo argomento', ['85']],
    ['tre argomenti', ['85', '40', '10']],
    ['il disco oltre 100', ['101', '40']],
    ['la memoria oltre 100', ['85', '101']],
    ['un valore negativo', ['-1', '40']],
    ['un decimale', ['85.5', '40']],
    ['un testo', ['abc', '40']],
    ['un valore vuoto', ['', '40']],
    ['un segno più', ['+85', '40']],
    ['uno spazio', [' 85', '40']],
    ['un esponente', ['1e2', '40']],
    ['un valore enorme', ['99999999999999999999', '40']],
    ['il simbolo di percentuale', ['85%', '40']],
  ])('OPS-010: %s è un uso sbagliato', (_label, args) => {
    const parsed = parseHostMetricsArgs(args);
    expect(parsed.type).toBe('usage');
  });
});

describe('ops:record-host-metrics: il comando', () => {
  it.each<[label: string, args: string[]]>([
    ['un valore fuori da 0–100 (101 40)', ['101', '40']],
    ['un valore negativo (-1 40)', ['-1', '40']],
    ['un solo argomento (85)', ['85']],
    ['nessun argomento', []],
  ])(
    'OPS-010: con %s esce con 2, scrive l’uso su stderr e non apre la connessione del proprietario',
    async (_label, args) => {
      const result = await runCommand(args);
      expect(result.code, `stdout: ${result.out}\nstderr: ${result.err}`).toBe(2);
      expect(result.err).toContain(`Uso: ${NAME} <disk_pct> <mem_pct>`);
      expect(result.out).toBe('');
      expect(createOwnerConnection).not.toHaveBeenCalled();
    },
  );

  it('OPS-010: con un uso giusto apre la connessione del proprietario con DATABASE_OWNER_URL (qui finta, che lancia: il comando esce con 1, non con 2 né con il 64 del segnaposto)', async () => {
    const result = await runCommand(['85', '40']);
    expect(createOwnerConnection).toHaveBeenCalledWith(validCliEnv().DATABASE_OWNER_URL);
    // La connessione finta lancia: runCli lo riporta con 1.
    expect(result.code).toBe(1);
  });

  it('OPS-010: la descrizione del comando nomina i due argomenti', () => {
    expect(command.description).toContain('<disk_pct> <mem_pct>');
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { command, createAdminReset2faCommand, parseAdminReset2faArgs } from '@/cli/commands/admin-reset-2fa';
import { runCli, type CliCommand, type CliIo } from '@/cli/run';
import { platform } from '@/config/platform';
import { createOwnerConnection } from '@/server/db/owner-client';
import { validCliEnv } from '../../fixtures/env';

// La connessione del proprietario si sostituisce con una funzione che lancia: un uso sbagliato del comando non deve
// aprirla, e se la aprisse l'errore farebbe uscire il comando con 1, non con 2.
vi.mock('@/server/db/owner-client', () => ({
  createOwnerConnection: vi.fn(() => {
    throw new Error('Connessione del proprietario aperta da un uso sbagliato di admin:reset-2fa.');
  }),
}));

// Gli argomenti di admin:reset-2fa (03 ACC-014, r. 79, r. 80 e r. 183; nota (8) del piano di ACC-T04b), senza database:
// le reimpostazioni vere, il blocco, l'attesa, --lookup, i codici 0, 1 e 3 e il testo stampato li provano i test
// d'integrazione, con il comando lanciato come processo figlio. Le forme sono `admin:reset-2fa <email> --reason
// "<motivo>"` (anche `--reason=<motivo>`) e `admin:reset-2fa <email> --lookup`. parseAdminReset2faArgs(argomenti) dà
// { kind: 'reset', email, reason }, { kind: 'lookup', email } oppure { kind: 'usage', message }: l'email si cerca in
// minuscolo, come la salva Better Auth, e senza spazi intorno; il motivo, che riporta la verifica d'identità fatta, senza
// spazi intorno e di almeno 20 caratteri. Sono usi sbagliati il motivo mancante o più corto, --lookup insieme a
// --reason, un'opzione sconosciuta, l'email mancante e un argomento in più (per esempio un motivo scritto senza
// virgolette): il comando esce con 2, con un messaggio in italiano su stderr, prima di aprire qualsiasi connessione
// (createOwnerConnection) e senza attese né hash. Il modulo esporta anche il costruttore del comando, che riceve
// l'attesa del passo (ii) e la funzione di hash. La descrizione del comando, nel suo file, nomina anche --lookup; le
// durate del blocco (2 minuti) e dell'attesa (10 secondi) stanno in platform.twoFactorReset.

const NAME = 'admin:reset-2fa';
const EMAIL = 'mario.rossi@prove.invalid';
const REASON = 'Richiamata al numero di recupero il 04/12/2026 alle 10:30';
/** Un motivo di 19 caratteri, uno meno del minimo. */
const REASON_19 = 'Verifica di persona';
/** Un motivo di esattamente 20 caratteri, il minimo. */
const REASON_20 = 'Verifica di persona.';

/** Uscite in memoria del CLI. */
function memoryIo() {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  return { io, out: () => out.join('\n'), err: () => err.join('\n') };
}

/** Esegue `admin:reset-2fa <argomenti>` con runCli e un ambiente del CLI valido, come node dist/cli.js. */
async function runCommand(cliCommand: CliCommand, args: string[]) {
  const { io, out, err } = memoryIo();
  const code = await runCli([NAME, ...args], validCliEnv(), { [NAME]: cliCommand }, io);
  return { code, out: out(), err: err() };
}

afterEach(() => {
  vi.mocked(createOwnerConnection).mockClear();
});

describe('argomenti di admin:reset-2fa', () => {
  it('ACC-014: <email> --reason "<motivo>" è una reimpostazione con l’email e il motivo', () => {
    expect(parseAdminReset2faArgs([EMAIL, '--reason', REASON])).toEqual({
      kind: 'reset',
      email: EMAIL,
      reason: REASON,
    });
  });

  it('ACC-014: <email> --lookup è una lettura del numero di recupero, della password e del ruolo', () => {
    expect(parseAdminReset2faArgs([EMAIL, '--lookup'])).toEqual({ kind: 'lookup', email: EMAIL });
  });

  it('ACC-014: --reason=<motivo> vale come --reason <motivo>', () => {
    const joined = parseAdminReset2faArgs([EMAIL, `--reason=${REASON}`]);
    expect(joined).toEqual({ kind: 'reset', email: EMAIL, reason: REASON });
    expect(joined).toEqual(parseAdminReset2faArgs([EMAIL, '--reason', REASON]));
  });

  it('ACC-014: l’email si cerca in minuscolo e senza spazi intorno, come la salva Better Auth', () => {
    expect(parseAdminReset2faArgs(['  Mario.Rossi@Prove.INVALID ', '--lookup'])).toEqual({
      kind: 'lookup',
      email: EMAIL,
    });
    expect(parseAdminReset2faArgs(['MARIO.ROSSI@PROVE.INVALID', '--reason', REASON])).toEqual({
      kind: 'reset',
      email: EMAIL,
      reason: REASON,
    });
  });

  it('ACC-014: il motivo si salva senza spazi intorno, con --reason <motivo> e con --reason=<motivo>', () => {
    const padded = `   ${REASON} \t`;
    expect(parseAdminReset2faArgs([EMAIL, '--reason', padded])).toEqual({
      kind: 'reset',
      email: EMAIL,
      reason: REASON,
    });
    expect(parseAdminReset2faArgs([EMAIL, `--reason=${padded}`])).toEqual({
      kind: 'reset',
      email: EMAIL,
      reason: REASON,
    });
  });

  it('ACC-014: il motivo deve avere almeno 20 caratteri dopo il trim: 20 bastano, 19 no', () => {
    expect(REASON_19).toHaveLength(19);
    expect(REASON_20).toHaveLength(20);
    expect(parseAdminReset2faArgs([EMAIL, '--reason', `  ${REASON_20}  `])).toEqual({
      kind: 'reset',
      email: EMAIL,
      reason: REASON_20,
    });
    expect(parseAdminReset2faArgs([EMAIL, `--reason=${REASON_20}`])).toEqual({
      kind: 'reset',
      email: EMAIL,
      reason: REASON_20,
    });
    expect(parseAdminReset2faArgs([EMAIL, '--reason', REASON_19])).toMatchObject({ kind: 'usage' });
  });

  it.each([
    [
      'un motivo di 19 caratteri dopo il trim, anche se con gli spazi è più lungo',
      [EMAIL, '--reason', `   ${REASON_19}   `],
    ],
    ['un motivo di 19 caratteri con --reason=', [EMAIL, `--reason=${REASON_19}`]],
    ['senza motivo', [EMAIL]],
    ['con --reason senza valore', [EMAIL, '--reason']],
    ['con --reason= vuoto', [EMAIL, '--reason=']],
    ['con un motivo di soli spazi', [EMAIL, '--reason', '                         ']],
    ['con --lookup insieme a --reason', [EMAIL, '--lookup', '--reason', REASON]],
    ['con --reason insieme a --lookup', [EMAIL, '--reason', REASON, '--lookup']],
    ['con --lookup insieme a --reason=', [EMAIL, '--lookup', `--reason=${REASON}`]],
    ['con un’opzione sconosciuta', [EMAIL, '--reason', REASON, '--force']],
    ['con un’opzione sconosciuta simile a --lookup', [EMAIL, '--lookups']],
    ['con un’opzione breve', [EMAIL, '-r', REASON]],
    ['senza argomenti', []],
    ['senza email, con il solo --lookup', ['--lookup']],
    ['senza email, con il solo motivo', ['--reason', REASON]],
    ['con due email', [EMAIL, 'altra.persona@prove.invalid', '--lookup']],
    ['con un argomento in più dopo il motivo', [EMAIL, '--reason', REASON, 'altro']],
    ['con un motivo scritto senza virgolette', [EMAIL, '--reason', 'Richiamata', 'al', 'numero', 'di', 'recupero']],
  ])('ACC-014: %s è un uso sbagliato, con un messaggio', (_label, args) => {
    expect(parseAdminReset2faArgs(args)).toMatchObject({ kind: 'usage', message: expect.stringMatching(/\S/) });
  });
});

describe('admin:reset-2fa usato male', () => {
  const USAGE_CASES: [label: string, args: string[]][] = [
    ['senza argomenti', []],
    ['senza email', ['--reason', REASON]],
    ['senza motivo', [EMAIL]],
    ['con un motivo di 19 caratteri', [EMAIL, '--reason', REASON_19]],
    ['con --lookup insieme a --reason', [EMAIL, '--lookup', '--reason', REASON]],
    ['con un’opzione sconosciuta', [EMAIL, '--reason', REASON, '--force']],
    ['con un argomento in più', [EMAIL, 'altra.persona@prove.invalid', '--lookup']],
  ];

  it.each(USAGE_CASES)(
    'ACC-014: %s il comando esce con 2, scrive un messaggio su stderr e non apre la connessione del proprietario',
    async (_label, args) => {
      const result = await runCommand(command, args);
      expect(result.code).toBe(2);
      expect(result.err.trim()).not.toBe('');
      expect(createOwnerConnection).not.toHaveBeenCalled();
    },
  );

  it.each(USAGE_CASES)(
    'ACC-014: %s il comando costruito con l’attesa e l’hash dei test esce con 2 senza aspettare, senza calcolare hash e senza aprire connessioni',
    async (_label, args) => {
      const wait = vi.fn(async () => undefined);
      const hash = vi.fn(async () => 'hash-dei-test');
      const result = await runCommand(createAdminReset2faCommand({ wait, hash }), args);
      expect(result.code).toBe(2);
      expect(result.err.trim()).not.toBe('');
      expect(wait).not.toHaveBeenCalled();
      expect(hash).not.toHaveBeenCalled();
      expect(createOwnerConnection).not.toHaveBeenCalled();
    },
  );
});

describe('descrizione e configurazione di admin:reset-2fa', () => {
  it('ACC-014: la descrizione del comando nomina le due forme, --reason e --lookup', () => {
    expect(command.description).toContain('--reason');
    expect(command.description).toContain('--lookup');
  });

  it('ACC-014: il comando del modulo è un comando del CLI, come quello del costruttore', () => {
    for (const built of [command, createAdminReset2faCommand(), createAdminReset2faCommand({})]) {
      expect(built.description.trim()).not.toBe('');
      expect(built.run).toBeTypeOf('function');
    }
  });

  it('ACC-014: il blocco dell’account dura 2 minuti e l’attesa 10 secondi: platform.twoFactorReset è { lockMinutes: 2, drainSeconds: 10 }', () => {
    expect(platform).toHaveProperty('twoFactorReset', { lockMinutes: 2, drainSeconds: 10 });
  });
});

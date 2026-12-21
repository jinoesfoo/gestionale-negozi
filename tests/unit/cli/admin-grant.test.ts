import { afterEach, describe, expect, it, vi } from 'vitest';
import { command as grantCommand, parseAdminGrantArgs } from '@/cli/commands/admin-grant';
import { command as revokeCommand, parseAdminRevokeArgs } from '@/cli/commands/admin-revoke';
import { runCli, type CliCommand, type CliIo } from '@/cli/run';
import { createOwnerConnection } from '@/server/db/owner-client';
import { validCliEnv } from '../../fixtures/env';

// La connessione del proprietario si sostituisce con una funzione che lancia: un uso sbagliato dei comandi non deve
// aprirla, e se la aprisse l'errore farebbe uscire il comando con 1, non con 2.
vi.mock('@/server/db/owner-client', () => ({
  createOwnerConnection: vi.fn(() => {
    throw new Error('Connessione del proprietario aperta da un uso sbagliato di admin:grant o admin:revoke.');
  }),
}));

// Gli argomenti di admin:grant e admin:revoke (07 §Area e accesso, ADM-001, ADM-011; ADM-T01, nota (3) del piano),
// senza database: gli effetti, i codici 0, 1 e 3 e il testo stampato li provano i test d'integrazione
// (tests/integration/app/admin-cli.test.ts). La forma è `admin:grant <email>` e `admin:revoke <email>`, nient'altro.
// parseAdminGrantArgs(argomenti) dà { kind: 'grant', email } e parseAdminRevokeArgs(argomenti) { kind: 'revoke', email },
// oppure { kind: 'usage', message }: l'email senza spazi intorno e in minuscolo, come la salva Better Auth, e nella
// forma di un indirizzo (una sola @, una parte prima e un dominio con un punto dopo, nessuno spazio). Sono usi sbagliati
// l'email mancante, ripetuta o non valida e ogni opzione (qualunque argomento che comincia con «-»): il comando esce con
// 2, con un messaggio in italiano e la riga «Uso: …» su stderr, prima di aprire qualsiasi connessione
// (createOwnerConnection). In fase test i due comandi sono ancora i segnaposto di FON-T06: le funzioni degli argomenti
// non ci sono (TypeError) e i comandi escono con 64.

const EMAIL = 'mario.rossi@prove.invalid';

/** Uscite in memoria del CLI. */
function memoryIo() {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  return { io, out: () => out.join('\n'), err: () => err.join('\n') };
}

/** Esegue `<nome> <argomenti>` con runCli e un ambiente del CLI valido, come node dist/cli.js. */
async function runCommand(name: string, cliCommand: CliCommand, args: string[]) {
  const { io, out, err } = memoryIo();
  const code = await runCli([name, ...args], validCliEnv(), { [name]: cliCommand }, io);
  return { code, out: out(), err: err() };
}

afterEach(() => {
  vi.mocked(createOwnerConnection).mockClear();
});

const WRONG: [label: string, args: string[]][] = [
  ['senza argomenti', []],
  ['con due email', [EMAIL, 'altra.persona@prove.invalid']],
  ['con un’opzione dopo l’email', [EMAIL, '--force']],
  ['con un’opzione breve', ['-y', EMAIL]],
  ['con la sola opzione', ['--email=mario.rossi@prove.invalid']],
  ['con un’email senza @', ['mario.rossi.prove.invalid']],
  ['con un’email senza dominio', ['mario.rossi@']],
  ['con un’email senza punto nel dominio', ['mario.rossi@prove']],
  ['con un’email con due @', ['mario@rossi@prove.invalid']],
  ['con un’email con uno spazio in mezzo', ['mario rossi@prove.invalid']],
  ['con un’email di soli spazi', ['   ']],
];

describe('argomenti di admin:grant', () => {
  it('ADM-011: <email> è una nomina con l’email', () => {
    expect(parseAdminGrantArgs([EMAIL])).toEqual({ kind: 'grant', email: EMAIL });
  });

  it('ADM-011: l’email si cerca in minuscolo e senza spazi intorno, come la salva Better Auth', () => {
    expect(parseAdminGrantArgs(['  Mario.Rossi@Prove.INVALID '])).toEqual({ kind: 'grant', email: EMAIL });
  });

  it.each(WRONG)('ADM-011: %s è un uso sbagliato, con un messaggio', (_label, args) => {
    const parsed = parseAdminGrantArgs(args);
    expect(parsed).toMatchObject({ kind: 'usage', message: expect.stringMatching(/\S/) });
  });

  it.each(WRONG)(
    'ADM-011: admin:grant %s esce con 2, con il messaggio e la riga Uso su stderr, senza aprire connessioni',
    async (_label, args) => {
      const { code, out, err } = await runCommand('admin:grant', grantCommand, args);
      expect(code).toBe(2);
      expect(err).toContain('Uso: admin:grant <email>');
      expect(out).toBe('');
      expect(createOwnerConnection).not.toHaveBeenCalled();
    },
  );
});

describe('argomenti di admin:revoke', () => {
  it('ADM-001: <email> è una revoca con l’email', () => {
    expect(parseAdminRevokeArgs([EMAIL])).toEqual({ kind: 'revoke', email: EMAIL });
  });

  it('ADM-001: l’email si cerca in minuscolo e senza spazi intorno', () => {
    expect(parseAdminRevokeArgs(['\tMARIO.ROSSI@PROVE.INVALID  '])).toEqual({ kind: 'revoke', email: EMAIL });
  });

  it.each(WRONG)('ADM-001: %s è un uso sbagliato, con un messaggio', (_label, args) => {
    expect(parseAdminRevokeArgs(args)).toMatchObject({ kind: 'usage', message: expect.stringMatching(/\S/) });
  });

  it.each(WRONG)(
    'ADM-001: admin:revoke %s esce con 2, con il messaggio e la riga Uso su stderr, senza aprire connessioni',
    async (_label, args) => {
      const { code, out, err } = await runCommand('admin:revoke', revokeCommand, args);
      expect(code).toBe(2);
      expect(err).toContain('Uso: admin:revoke <email>');
      expect(out).toBe('');
      expect(createOwnerConnection).not.toHaveBeenCalled();
    },
  );
});

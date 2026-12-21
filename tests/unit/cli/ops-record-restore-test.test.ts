import { afterEach, describe, expect, it, vi } from 'vitest';
import { command } from '@/cli/commands/ops-record-restore-test';
import { runCli, type CliIo } from '@/cli/run';
import { createOwnerConnection } from '@/server/db/owner-client';
import { parseRecordRestoreTestArgs } from '@/server/ops/backup-runs';
import { validCliEnv } from '../../fixtures/env';

// La connessione del proprietario si sostituisce con una funzione che lancia: un uso sbagliato del comando non deve
// aprirla, e se la aprisse l'errore farebbe uscire il comando con 1, non con 2.
vi.mock('@/server/db/owner-client', () => ({
  createOwnerConnection: vi.fn(() => {
    throw new Error('Connessione del proprietario aperta dalla prova di ops:record-restore-test.');
  }),
}));

// Gli argomenti di ops:record-restore-test (08 OPS-004; OPS-T01b, note del piano, «ops:record-restore-test»), senza
// database: la riga scritta la provano i test d'integrazione (tests/integration/app/ops-cli.test.ts).
// parseRecordRestoreTestArgs(argomenti) dà { type: 'record', record: { kind: 'restore_test', ok, durationS: null,
// sizeBytes: null, message: <nota> } } oppure { type: 'usage', message }. Argomenti: uno solo fra --ok e --failed e
// --note <testo>, obbligatoria, in qualunque ordine, ciascuno una volta; nient'altro. La nota si pulisce come il
// messaggio di ops:record-backup (caratteri di controllo in spazi, spazi ai lati tolti), non deve restare vuota e ha al
// più 2000 caratteri: una più lunga è un uso sbagliato, perché il comando si lancia a mano e si può correggere.
// Un uso sbagliato fa uscire il comando con 2, con il motivo e la riga «Uso: ops:record-restore-test …» su stderr, senza
// aprire connessioni. In fase test il comando è ancora il segnaposto di FON-T06 (codice 64).

const NAME = 'ops:record-restore-test';
const NOTE =
  'Prova del 15/12/2026: backup 20261213-033001F, conteggi uguali (shops 3, user 5, memberships 6, subscriptions 3, ' +
  'audit_log 120), durata 40 minuti, utente';

const restore = (ok: boolean, message: string) => ({
  type: 'record',
  record: { kind: 'restore_test', ok, durationS: null, sizeBytes: null, message },
});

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
  ['senza argomenti', []],
  ['senza --note', ['--ok']],
  ['senza --ok né --failed', ['--note', NOTE]],
  ['--ok e --failed insieme', ['--ok', '--failed', '--note', NOTE]],
  ['--note senza valore', ['--ok', '--note']],
  ['--note vuota', ['--ok', '--note', '']],
  ['--note di soli spazi e ritorni a capo', ['--ok', '--note', ' \n\t ']],
  ['--note ripetuta', ['--ok', '--note', 'uno', '--note', 'due']],
  ['--note di 2001 caratteri', ['--ok', '--note', 'n'.repeat(2001)]],
  ['--note=testo', ['--ok', `--note=${NOTE}`]],
  ['--kind (non è di questo comando)', ['--kind', 'restore_test', '--ok', '--note', NOTE]],
  ['--duration-s (non è di questo comando)', ['--ok', '--note', NOTE, '--duration-s', '60']],
  ['--message al posto di --note', ['--ok', '--message', NOTE]],
  ['un’opzione sconosciuta', ['--ok', '--note', NOTE, '--force']],
  ['un argomento in più', ['--ok', '--note', NOTE, 'avanzo']],
];

describe('argomenti di ops:record-restore-test', () => {
  it('OPS-004: --ok --note <testo> è una prova riuscita con la nota', () => {
    expect(parseRecordRestoreTestArgs(['--ok', '--note', NOTE])).toEqual(restore(true, NOTE));
  });

  it('OPS-004: --failed --note <testo> è una prova fallita con la nota', () => {
    expect(parseRecordRestoreTestArgs(['--failed', '--note', 'conteggi diversi'])).toEqual(
      restore(false, 'conteggi diversi'),
    );
  });

  it('OPS-004: le opzioni valgono in qualunque ordine', () => {
    expect(parseRecordRestoreTestArgs(['--note', NOTE, '--ok'])).toEqual(restore(true, NOTE));
  });

  it('OPS-004: la nota si pulisce: caratteri di controllo in spazi e spazi ai lati tolti', () => {
    expect(parseRecordRestoreTestArgs(['--ok', '--note', '\n riga uno\nriga\u001b due\t'])).toEqual(
      restore(true, 'riga uno riga  due'),
    );
  });

  it('OPS-004: una nota di 2000 caratteri resta intera', () => {
    const note = 'n'.repeat(2000);
    expect(parseRecordRestoreTestArgs(['--ok', '--note', note])).toEqual(restore(true, note));
  });

  it.each(REJECTED)('OPS-004: %s è un uso sbagliato, con un messaggio', (_label, args) => {
    expect(parseRecordRestoreTestArgs(args)).toMatchObject({ type: 'usage', message: expect.stringMatching(/\S/) });
  });
});

describe('ops:record-restore-test con runCli', () => {
  it.each(REJECTED)(
    'OPS-004: %s esce con 2, con il motivo e la riga Uso su stderr, senza aprire connessioni',
    async (_label, args) => {
      const { code, out, err } = await runCommand(args);
      expect(code, err).toBe(2);
      expect(err).toMatch(/^Uso: ops:record-restore-test /m);
      expect(out).toBe('');
      expect(createOwnerConnection).not.toHaveBeenCalled();
    },
  );

  it('OPS-004: con argomenti giusti apre la connessione del proprietario con DATABASE_OWNER_URL', async () => {
    const { code } = await runCommand(['--ok', '--note', NOTE]);
    expect(createOwnerConnection).toHaveBeenCalledWith(validCliEnv().DATABASE_OWNER_URL);
    expect(code).toBe(1);
  });
});

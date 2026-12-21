import { afterEach, describe, expect, it, vi } from 'vitest';
import { command } from '@/cli/commands/ops-record-backup';
import { runCli, type CliIo } from '@/cli/run';
import { createOwnerConnection } from '@/server/db/owner-client';
import { parseRecordBackupArgs } from '@/server/ops/backup-runs';
import { validCliEnv } from '../../fixtures/env';

// La connessione del proprietario si sostituisce con una funzione che lancia: un uso sbagliato del comando non deve
// aprirla, e se la aprisse l'errore farebbe uscire il comando con 1, non con 2.
vi.mock('@/server/db/owner-client', () => ({
  createOwnerConnection: vi.fn(() => {
    throw new Error('Connessione del proprietario aperta dalla prova di ops:record-backup.');
  }),
}));

// Gli argomenti di ops:record-backup (08 OPS-003 e OPS-008; §pgBackRest, «Pianificazione» e «Copia specchio»; OPS-T01b,
// note del piano, «ops:record-backup, forma normale» e «forma --args-from-env»), senza database: le righe scritte e il
// testo stampato li provano i test d'integrazione (tests/integration/app/ops-cli.test.ts).
// parseRecordBackupArgs(argomenti, leggiVariabile) dà { type: 'record', record: { kind, ok, durationS, sizeBytes,
// message } } oppure { type: 'usage', message }.
// - Forma normale (backup.sh e la prova mensile): --kind full|diff|mirror|mirror_check, uno solo fra --ok e --failed,
//   poi facoltativi --duration-s <n>, --size-bytes <n> (sole cifre, interi fino a 2^53−1) e --message <testo>; ogni
//   opzione al più una volta, niente --opzione=valore, niente argomenti in più. Il messaggio si pulisce: i caratteri di
//   controllo diventano spazi, gli spazi ai lati si tolgono, un messaggio vuoto vale come assente, oltre 500 caratteri
//   si tronca a 500 con «…» in fondo. La forma normale non legge variabili d'ambiente.
// - Forma --args-from-env (il comando forzato di produzione): gli argomenti sono esattamente --kind mirror e
//   --args-from-env SSH_ORIGINAL_COMMAND, in qualunque ordine. La variabile, al più 200 caratteri, si divide sugli spazi:
//   ammessi --kind mirror, --ok true|false (obbligatorio), --duration-s, --bytes e --objects con sole cifre, ciascuno
//   al più una volta; --bytes va in sizeBytes e --objects dà il messaggio «oggetti: <n>». Ogni altra cosa è un uso
//   sbagliato, con un messaggio che non ripete il contenuto della variabile.
// Un uso sbagliato fa uscire il comando con 2, con il motivo e la riga «Uso: ops:record-backup …» su stderr, prima di
// aprire connessioni (createOwnerConnection); un uso giusto apre la connessione del proprietario con DATABASE_OWNER_URL.
// In fase test il comando è ancora il segnaposto di FON-T06 (codice 64) e src/server/ops/backup-runs.ts non esiste.

const NAME = 'ops:record-backup';
const VARIABLE = 'SSH_ORIGINAL_COMMAND';
const FROM_ENV = ['--kind', 'mirror', '--args-from-env', VARIABLE];
/** Il valore più grande ammesso: 2^53−1. */
const MAX_SAFE = '9007199254740991';
/** Un pezzo riconoscibile che non deve mai comparire nei messaggi. */
const MARKER = 'MARCATORE-DELLA-VARIABILE';

/** Il lettore dell'ambiente per la forma --args-from-env: solo SSH_ORIGINAL_COMMAND, con il valore dato. */
function envWith(value: string | undefined) {
  return vi.fn((name: string) => (name === VARIABLE ? value : undefined));
}

/** Il lettore dell'ambiente della forma normale: non deve essere chiamato. */
const noEnv = () => vi.fn<(name: string) => string | undefined>(() => undefined);

const record = (fields: {
  kind: string;
  ok: boolean;
  durationS?: number | null;
  sizeBytes?: number | null;
  message?: string | null;
}) => ({
  type: 'record',
  record: {
    kind: fields.kind,
    ok: fields.ok,
    durationS: fields.durationS ?? null,
    sizeBytes: fields.sizeBytes ?? null,
    message: fields.message ?? null,
  },
});

function memoryIo() {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  return { io, out: () => out.join('\n'), err: () => err.join('\n') };
}

/** Esegue `ops:record-backup <argomenti>` con runCli e un ambiente del CLI valido, come node dist/cli.js. */
async function runCommand(args: string[]) {
  const { io, out, err } = memoryIo();
  const code = await runCli([NAME, ...args], validCliEnv(), { [NAME]: command }, io);
  return { code, out: out(), err: err() };
}

afterEach(() => {
  vi.mocked(createOwnerConnection).mockClear();
  vi.unstubAllEnvs();
});

// --- Forma normale ------------------------------------------------------------------------------------------------------

const NORMAL_ACCEPTED: [label: string, args: string[], expected: ReturnType<typeof record>][] = [
  [
    'la registrazione di un backup riuscito di backup.sh',
    ['--kind', 'full', '--ok', '--duration-s', '1234', '--size-bytes', '4500000'],
    record({ kind: 'full', ok: true, durationS: 1234, sizeBytes: 4_500_000 }),
  ],
  [
    'la registrazione di un backup fallito di backup.sh',
    ['--kind', 'diff', '--failed', '--duration-s', '3', '--message', 'pgbackrest backup terminato con codice 55'],
    record({ kind: 'diff', ok: false, durationS: 3, message: 'pgbackrest backup terminato con codice 55' }),
  ],
  [
    'la verifica mensile dello specchio',
    ['--kind', 'mirror_check', '--ok', '--message', 'rclone check --one-way riuscito'],
    record({ kind: 'mirror_check', ok: true, message: 'rclone check --one-way riuscito' }),
  ],
  ['una copia specchio fallita, senza altro', ['--kind', 'mirror', '--failed'], record({ kind: 'mirror', ok: false })],
  [
    'le opzioni in un altro ordine',
    ['--size-bytes', '0', '--ok', '--duration-s', '0', '--kind', 'diff'],
    record({ kind: 'diff', ok: true, durationS: 0, sizeBytes: 0 }),
  ],
  [
    'la dimensione più grande ammessa (2^53−1)',
    ['--kind', 'full', '--ok', '--size-bytes', MAX_SAFE],
    record({ kind: 'full', ok: true, sizeBytes: Number(MAX_SAFE) }),
  ],
];

const NORMAL_REJECTED: [label: string, args: string[]][] = [
  ['senza argomenti', []],
  ['senza --kind', ['--ok', '--duration-s', '5']],
  ['--kind senza valore', ['--ok', '--kind']],
  ['--kind restore_test (ha il suo comando)', ['--kind', 'restore_test', '--ok']],
  ['--kind incr', ['--kind', 'incr', '--ok']],
  ['--kind in maiuscolo', ['--kind', 'FULL', '--ok']],
  ['--kind ripetuto', ['--kind', 'full', '--kind', 'diff', '--ok']],
  ['senza --ok né --failed', ['--kind', 'full', '--duration-s', '5']],
  ['--ok e --failed insieme', ['--kind', 'full', '--ok', '--failed']],
  ['--ok ripetuto', ['--kind', 'full', '--ok', '--ok']],
  ['--duration-s senza valore', ['--kind', 'full', '--ok', '--duration-s']],
  ['--duration-s seguito da un’opzione', ['--kind', 'full', '--duration-s', '--ok']],
  ['--duration-s negativo', ['--kind', 'full', '--ok', '--duration-s', '-1']],
  ['--duration-s con la virgola', ['--kind', 'full', '--ok', '--duration-s', '1.5']],
  ['--duration-s ripetuto', ['--kind', 'full', '--ok', '--duration-s', '1', '--duration-s', '2']],
  ['--size-bytes non numerico', ['--kind', 'full', '--ok', '--size-bytes', 'abc']],
  ['--size-bytes in notazione esponenziale', ['--kind', 'full', '--ok', '--size-bytes', '1e3']],
  ['--size-bytes esadecimale', ['--kind', 'full', '--ok', '--size-bytes', '0x10']],
  ['--size-bytes con il segno +', ['--kind', 'full', '--ok', '--size-bytes', '+5']],
  ['--size-bytes con uno spazio', ['--kind', 'full', '--ok', '--size-bytes', ' 12']],
  ['--size-bytes vuoto', ['--kind', 'full', '--ok', '--size-bytes', '']],
  ['--size-bytes oltre 2^53−1', ['--kind', 'full', '--ok', '--size-bytes', '9007199254740992']],
  ['--size-bytes=5', ['--kind', 'full', '--ok', '--size-bytes=5']],
  ['--kind=full', ['--kind=full', '--ok']],
  ['--message senza valore', ['--kind', 'full', '--failed', '--message']],
  ['--message ripetuto', ['--kind', 'full', '--failed', '--message', 'uno', '--message', 'due']],
  ['un’opzione sconosciuta', ['--kind', 'full', '--ok', '--force']],
  ['--bytes (solo della forma --args-from-env)', ['--kind', 'mirror', '--ok', '--bytes', '5']],
  ['--objects (solo della forma --args-from-env)', ['--kind', 'mirror', '--ok', '--objects', '5']],
  ['un argomento in più', ['--kind', 'full', '--ok', 'avanzo']],
];

describe('ops:record-backup: forma normale', () => {
  it.each(NORMAL_ACCEPTED)('OPS-003: accetta %s', (_label, args, expected) => {
    const readEnv = noEnv();
    expect(parseRecordBackupArgs(args, readEnv)).toEqual(expected);
    expect(readEnv, 'la forma normale non legge variabili d’ambiente').not.toHaveBeenCalled();
  });

  it.each(NORMAL_REJECTED)('OPS-003: %s è un uso sbagliato, con un messaggio', (_label, args) => {
    expect(parseRecordBackupArgs(args, noEnv())).toMatchObject({ type: 'usage', message: expect.stringMatching(/\S/) });
  });

  it.each<[label: string, message: string, expected: string | null]>([
    ['un ritorno a capo diventa uno spazio', 'riga uno\nriga due', 'riga uno riga due'],
    ['tabulazioni e ritorni a capo ai lati si tolgono', '\tinizio e fine\n', 'inizio e fine'],
    ['il carattere ESC (sequenze del terminale) diventa uno spazio', 'a\u001b[31mb', 'a [31mb'],
    ['il carattere DEL diventa uno spazio', 'a\u007fb', 'a b'],
    ['un messaggio di soli spazi vale come assente', '   ', null],
    ['un messaggio di soli caratteri di controllo vale come assente', '\n\t\r', null],
    ['le lettere accentate e i simboli restano', 'però: 100% — «fine»', 'però: 100% — «fine»'],
  ])('OPS-003: il messaggio si pulisce: %s', (_label, message, expected) => {
    expect(parseRecordBackupArgs(['--kind', 'full', '--failed', '--message', message], noEnv())).toEqual(
      record({ kind: 'full', ok: false, message: expected }),
    );
  });

  it('OPS-003: un messaggio di 500 caratteri resta intero', () => {
    const message = 'x'.repeat(500);
    expect(parseRecordBackupArgs(['--kind', 'full', '--failed', '--message', message], noEnv())).toEqual(
      record({ kind: 'full', ok: false, message }),
    );
  });

  it('OPS-003: un messaggio più lungo di 500 caratteri si tronca a 500, con «…» in fondo, e la riga si scrive', () => {
    const message = `${'a'.repeat(400)}${'b'.repeat(300)}`;
    const parsed = parseRecordBackupArgs(['--kind', 'diff', '--failed', '--message', message], noEnv());
    expect(parsed).toMatchObject({ type: 'record' });
    const written = parsed.type === 'record' ? (parsed.record.message ?? '') : '';
    expect(written).toHaveLength(500);
    expect(written.endsWith('…')).toBe(true);
    expect(written.slice(0, 499)).toBe(message.slice(0, 499));
  });
});

// --- Forma --args-from-env ------------------------------------------------------------------------------------------

const FROM_ENV_ACCEPTED: [label: string, value: string, expected: ReturnType<typeof record>][] = [
  [
    'la registrazione di una copia riuscita di backup-mirror.sh',
    '--ok true --duration-s 95 --bytes 123456 --objects 7',
    record({ kind: 'mirror', ok: true, durationS: 95, sizeBytes: 123_456, message: 'oggetti: 7' }),
  ],
  ['una copia fallita, senza altro', '--ok false', record({ kind: 'mirror', ok: false })],
  [
    'una copia fallita con la durata',
    '--ok false --duration-s 30',
    record({ kind: 'mirror', ok: false, durationS: 30 }),
  ],
  [
    'un altro ordine, con --kind mirror ripetuto nella variabile',
    '--objects 3 --kind mirror --ok true',
    record({ kind: 'mirror', ok: true, message: 'oggetti: 3' }),
  ],
  [
    'zero oggetti e zero byte (la chiamata valida di check-mirror-record.sh)',
    '--ok true --duration-s 0 --bytes 0 --objects 0',
    record({ kind: 'mirror', ok: true, durationS: 0, sizeBytes: 0, message: 'oggetti: 0' }),
  ],
  ['spazi in più fra le parti e ai lati', '  --ok   true  ', record({ kind: 'mirror', ok: true })],
  ['una variabile di 200 caratteri', `--ok true${' '.repeat(191)}`, record({ kind: 'mirror', ok: true })],
  [
    'i byte più grandi ammessi (2^53−1)',
    `--ok true --bytes ${MAX_SAFE}`,
    record({ kind: 'mirror', ok: true, sizeBytes: Number(MAX_SAFE) }),
  ],
];

const FROM_ENV_REJECTED: [label: string, value: string | undefined][] = [
  ['la variabile assente (collegamento senza comando)', undefined],
  ['la variabile vuota', ''],
  ['la variabile di soli spazi', '   '],
  ['--kind full', '--kind full --ok true'],
  ['--kind diff', '--kind diff --ok true'],
  ['--kind mirror_check', '--kind mirror_check --ok true'],
  ['--message', '--ok true --message prova'],
  ['--size-bytes (nella variabile si scrive --bytes)', '--ok true --size-bytes 5'],
  ['--failed (nella variabile si scrive --ok false)', '--failed'],
  ['--ok senza valore', '--ok'],
  ['--ok yes', '--ok yes'],
  ['--ok TRUE', '--ok TRUE'],
  ['--ok=true', '--ok=true'],
  ['senza --ok', '--duration-s 5 --bytes 10'],
  ['--ok ripetuto', '--ok true --ok true'],
  ['--objects ripetuto', '--ok true --objects 1 --objects 2'],
  ['un’opzione sconosciuta', '--ok true --sconosciuta 1'],
  ['--bytes non numerico', '--ok true --bytes abc'],
  ['--bytes negativo', '--ok true --bytes -5'],
  ['--bytes con la virgola', '--ok true --bytes 1.5'],
  ['--bytes senza valore', '--ok true --bytes'],
  ['--bytes oltre 2^53−1', '--ok true --bytes 9007199254740992'],
  ['--duration-s non numerico', '--ok true --duration-s 5s'],
  ['--objects non numerico', '--ok true --objects tre'],
  ['un argomento in più', '--ok true avanzo'],
  ['un punto e virgola (nessuna shell legge la variabile, ma non è ammesso)', '--ok true; --bytes 5'],
  ['una variabile di 201 caratteri', `--ok true${' '.repeat(192)}`],
];

const FROM_ENV_ARGS_REJECTED: [label: string, args: string[]][] = [
  ['un’altra variabile', ['--kind', 'mirror', '--args-from-env', 'ALTRA_VARIABILE']],
  ['--kind full con --args-from-env', ['--kind', 'full', '--args-from-env', VARIABLE]],
  ['senza --kind', ['--args-from-env', VARIABLE]],
  ['--args-from-env senza nome', ['--kind', 'mirror', '--args-from-env']],
  ['--args-from-env ripetuto', [...FROM_ENV, '--args-from-env', VARIABLE]],
  ['--ok insieme a --args-from-env', ['--kind', 'mirror', '--ok', '--args-from-env', VARIABLE]],
  ['--message insieme a --args-from-env', [...FROM_ENV, '--message', 'prova']],
  ['--args-from-env=SSH_ORIGINAL_COMMAND', ['--kind', 'mirror', `--args-from-env=${VARIABLE}`]],
];

describe('ops:record-backup: forma --args-from-env (comando forzato della copia specchio)', () => {
  it.each(FROM_ENV_ACCEPTED)('OPS-008: accetta %s', (_label, value, expected) => {
    const readEnv = envWith(value);
    expect(parseRecordBackupArgs(FROM_ENV, readEnv)).toEqual(expected);
    expect(readEnv.mock.calls.map(([name]) => name)).toEqual([VARIABLE]);
  });

  it('OPS-008: gli argomenti --args-from-env SSH_ORIGINAL_COMMAND --kind mirror, in quest’ordine, valgono lo stesso', () => {
    expect(parseRecordBackupArgs(['--args-from-env', VARIABLE, '--kind', 'mirror'], envWith('--ok true'))).toEqual(
      record({ kind: 'mirror', ok: true }),
    );
  });

  it.each(FROM_ENV_REJECTED)('OPS-008: rifiuta nella variabile %s', (_label, value) => {
    expect(parseRecordBackupArgs(FROM_ENV, envWith(value))).toMatchObject({
      type: 'usage',
      message: expect.stringMatching(/\S/),
    });
  });

  it.each(FROM_ENV_ARGS_REJECTED)('OPS-008: rifiuta negli argomenti del comando %s', (_label, args) => {
    const readEnv = envWith('--ok true');
    expect(parseRecordBackupArgs(args, readEnv)).toMatchObject({ type: 'usage', message: expect.stringMatching(/\S/) });
    expect(readEnv, 'nessun’altra variabile si legge').not.toHaveBeenCalledWith('ALTRA_VARIABILE');
  });

  it.each([
    ['un’opzione sconosciuta', `--ok true --${MARKER} 1`],
    ['un valore non numerico', `--ok true --bytes ${MARKER}`],
    ['un --kind sbagliato', `--kind ${MARKER} --ok true`],
    ['un argomento in più', `--ok true ${MARKER}`],
  ])('OPS-008: il messaggio di un rifiuto non ripete il contenuto della variabile (%s)', (_label, value) => {
    const parsed = parseRecordBackupArgs(FROM_ENV, envWith(value));
    expect(parsed).toMatchObject({ type: 'usage' });
    expect(JSON.stringify(parsed)).not.toContain(MARKER);
  });
});

// --- Il comando con runCli ---------------------------------------------------------------------------------------------

describe('ops:record-backup con runCli', () => {
  it.each(NORMAL_REJECTED)(
    'OPS-003: %s esce con 2, con il motivo e la riga Uso su stderr, senza aprire connessioni',
    async (_label, args) => {
      const { code, out, err } = await runCommand(args);
      expect(code, err).toBe(2);
      expect(err).toMatch(/^Uso: ops:record-backup /m);
      expect(out).toBe('');
      expect(createOwnerConnection).not.toHaveBeenCalled();
    },
  );

  it.each(FROM_ENV_REJECTED)(
    'OPS-008: con nella variabile %s esce con 2 senza aprire connessioni, e stderr non ripete la variabile',
    async (_label, value) => {
      vi.stubEnv(VARIABLE, value === undefined ? undefined : `${value} ${MARKER}`);
      const { code, out, err } = await runCommand(FROM_ENV);
      expect(code, err).toBe(2);
      expect(err).toMatch(/^Uso: ops:record-backup /m);
      expect(err).not.toContain(MARKER);
      expect(out).toBe('');
      expect(createOwnerConnection).not.toHaveBeenCalled();
    },
  );

  it('OPS-003: con argomenti giusti apre la connessione del proprietario con DATABASE_OWNER_URL', async () => {
    const { code } = await runCommand(['--kind', 'full', '--ok', '--duration-s', '5', '--size-bytes', '10']);
    expect(createOwnerConnection).toHaveBeenCalledWith(validCliEnv().DATABASE_OWNER_URL);
    // La connessione finta lancia: runCli lo riporta con 1.
    expect(code).toBe(1);
  });

  it('OPS-008: con --args-from-env e una variabile giusta legge SSH_ORIGINAL_COMMAND e apre la connessione del proprietario', async () => {
    vi.stubEnv(VARIABLE, '--ok true --duration-s 5 --bytes 10 --objects 2');
    const { code } = await runCommand(FROM_ENV);
    expect(createOwnerConnection).toHaveBeenCalledWith(validCliEnv().DATABASE_OWNER_URL);
    expect(code).toBe(1);
  });
});

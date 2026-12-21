// Gli argomenti dei comandi ops:record-backup, ops:record-restore-test e ops:row-counts, senza database (08 OPS-003,
// OPS-004 e OPS-008; §pgBackRest, «Pianificazione», «Copia specchio» e «Prova di ripristino mensile»; OPS-T01b, note del
// piano). Le query stanno nei file dei comandi, in src/cli/commands/.
// - ops:record-backup, forma normale (backup.sh e la prova mensile): --kind full|diff|mirror|mirror_check, uno solo fra
//   --ok e --failed, poi facoltativi --duration-s <n>, --size-bytes <n> e --message <testo>.
// - ops:record-backup, forma --args-from-env (solo il comando forzato di produzione della copia specchio): gli argomenti
//   sono esattamente --kind mirror e --args-from-env SSH_ORIGINAL_COMMAND; la variabile, al più 200 caratteri, porta
//   --ok true|false e, facoltativi, --duration-s, --bytes e --objects con sole cifre (e --kind mirror). Nessun testo
//   libero arriva da SSH: i messaggi di rifiuto sono fissi e non ripetono mai il contenuto della variabile.
// - ops:record-restore-test: uno solo fra --ok e --failed, e --note <testo>, obbligatoria.
// - ops:row-counts: nessun argomento.
// Ogni opzione compare al più una volta; niente --opzione=valore e niente argomenti in più. I numeri sono fatti di sole
// cifre ASCII, interi fino a 2^53−1.

/** I tipi di riga che ops:record-backup accetta in --kind (restore_test ha il suo comando). */
export const RECORD_BACKUP_KINDS = ['full', 'diff', 'mirror', 'mirror_check'] as const;
export type RecordBackupKind = (typeof RECORD_BACKUP_KINDS)[number];

/** La riga da scrivere in ops_backup_runs. */
export interface BackupRunRecord {
  kind: RecordBackupKind | 'restore_test';
  ok: boolean;
  /** Secondi fra l'inizio e la fine; null: le due ore coincidono. */
  durationS: number | null;
  sizeBytes: number | null;
  message: string | null;
}

export type UsageError = { type: 'usage'; message: string };
export type ParsedRecord = { type: 'record'; record: BackupRunRecord } | UsageError;
export type ParsedRowCounts = { type: 'counts' } | UsageError;

/** Il nome dell'unica variabile che la forma --args-from-env può leggere. */
export const ARGS_FROM_ENV_VARIABLE = 'SSH_ORIGINAL_COMMAND';
const MAX_ENV_LENGTH = 200;
const MAX_MESSAGE_LENGTH = 500;
const MAX_NOTE_LENGTH = 2000;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const usage = (message: string): UsageError => ({ type: 'usage', message });

/** Un intero di sole cifre ASCII fino a 2^53−1, altrimenti null. */
function parseCount(text: string): number | null {
  if (!/^[0-9]+$/.test(text)) return null;
  const value = BigInt(text);
  return value <= MAX_SAFE ? Number(value) : null;
}

/** I caratteri di controllo diventano spazi e gli spazi ai lati si tolgono; il risultato vuoto vale null. */
function clean(text: string): string | null {
  const cleaned = text.replace(/\p{Cc}/gu, ' ').trim();
  return cleaned === '' ? null : cleaned;
}

/** Il messaggio di ops:record-backup pulito; oltre 500 caratteri si tronca a 500, con «…» in fondo. */
export function cleanMessage(text: string): string | null {
  const cleaned = clean(text);
  if (cleaned === null) return null;
  const chars = Array.from(cleaned);
  return chars.length <= MAX_MESSAGE_LENGTH ? cleaned : `${chars.slice(0, MAX_MESSAGE_LENGTH - 1).join('')}…`;
}

/** Come si legge un'opzione: un interruttore senza valore, oppure seguita da un valore. */
type OptionShape = 'flag' | 'value';

/**
 * Le opzioni degli argomenti, ciascuna al più una volta: --nome → valore ('' per un interruttore). Un argomento che non
 * è un'opzione nota (compresa la forma --opzione=valore), una ripetizione o un valore mancante sono un uso sbagliato.
 */
function readOptions(
  args: readonly string[],
  shapes: Readonly<Record<string, OptionShape>>,
): { type: 'options'; options: Map<string, string> } | UsageError {
  const options = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    const shape = Object.hasOwn(shapes, arg) ? shapes[arg] : undefined;
    if (shape === undefined) {
      if (/^--[a-z-]+=/.test(arg)) return usage('La forma --opzione=valore non è ammessa: scrivi --opzione valore.');
      return usage(arg.startsWith('-') ? `Opzione sconosciuta: ${arg}.` : `Argomento in più: ${arg}.`);
    }
    if (options.has(arg)) return usage(`L'opzione ${arg} compare più di una volta.`);
    if (shape === 'flag') {
      options.set(arg, '');
      continue;
    }
    const value = args[index + 1];
    if (value === undefined) return usage(`Manca il valore di ${arg}.`);
    options.set(arg, value);
    index += 1;
  }
  return { type: 'options', options };
}

/** Uno solo fra --ok e --failed. */
function readOutcome(options: Map<string, string>): boolean | UsageError {
  const ok = options.has('--ok');
  if (ok === options.has('--failed')) return usage('Serve una sola fra --ok e --failed.');
  return ok;
}

/** Un numero facoltativo: null se l'opzione manca. */
function readOptionalCount(options: Map<string, string>, name: string): number | null | UsageError {
  const text = options.get(name);
  if (text === undefined) return null;
  const value = parseCount(text);
  return value === null ? usage(`${name} vuole un numero intero di sole cifre, fino a 2^53−1.`) : value;
}

const isUsage = (value: unknown): value is UsageError =>
  typeof value === 'object' && value !== null && (value as { type?: unknown }).type === 'usage';

const isRecordBackupKind = (value: string): value is RecordBackupKind =>
  (RECORD_BACKUP_KINDS as readonly string[]).includes(value);

const NORMAL_SHAPES: Readonly<Record<string, OptionShape>> = {
  '--kind': 'value',
  '--ok': 'flag',
  '--failed': 'flag',
  '--duration-s': 'value',
  '--size-bytes': 'value',
  '--message': 'value',
  '--args-from-env': 'value',
};

/**
 * Gli argomenti di ops:record-backup. `readEnv` legge una variabile d'ambiente: la chiama solo la forma
 * --args-from-env, una volta, con SSH_ORIGINAL_COMMAND, dopo aver controllato gli argomenti.
 */
export function parseRecordBackupArgs(
  args: readonly string[],
  readEnv: (name: string) => string | undefined,
): ParsedRecord {
  const read = readOptions(args, NORMAL_SHAPES);
  if (read.type === 'usage') return read;
  const { options } = read;

  if (options.has('--args-from-env')) return parseFromEnv(options, readEnv);

  const kind = options.get('--kind');
  if (kind === undefined) return usage('Manca --kind.');
  if (!isRecordBackupKind(kind)) return usage(`--kind ammette solo ${RECORD_BACKUP_KINDS.join(', ')}.`);
  const ok = readOutcome(options);
  if (isUsage(ok)) return ok;
  const durationS = readOptionalCount(options, '--duration-s');
  if (isUsage(durationS)) return durationS;
  const sizeBytes = readOptionalCount(options, '--size-bytes');
  if (isUsage(sizeBytes)) return sizeBytes;
  const message = options.get('--message');
  return {
    type: 'record',
    record: { kind, ok, durationS, sizeBytes, message: message === undefined ? null : cleanMessage(message) },
  };
}

/** I nomi delle opzioni della variabile, con la loro lettura. */
const FROM_ENV_SHAPES: Readonly<Record<string, OptionShape>> = {
  '--kind': 'value',
  '--ok': 'value',
  '--duration-s': 'value',
  '--bytes': 'value',
  '--objects': 'value',
};

/** La forma --args-from-env: gli argomenti sono esattamente --kind mirror e --args-from-env SSH_ORIGINAL_COMMAND. */
function parseFromEnv(options: Map<string, string>, readEnv: (name: string) => string | undefined): ParsedRecord {
  if (options.size !== 2 || options.get('--kind') !== 'mirror') {
    return usage(
      'Con --args-from-env gli argomenti sono soltanto --kind mirror e --args-from-env SSH_ORIGINAL_COMMAND.',
    );
  }
  if (options.get('--args-from-env') !== ARGS_FROM_ENV_VARIABLE) {
    return usage(`--args-from-env legge soltanto ${ARGS_FROM_ENV_VARIABLE}.`);
  }

  // Da qui i messaggi sono fissi: il contenuto della variabile non si ripete mai.
  const value = readEnv(ARGS_FROM_ENV_VARIABLE);
  if (value === undefined || value.trim() === '') {
    return usage(`${ARGS_FROM_ENV_VARIABLE} è assente o vuota: il collegamento non ha portato un comando.`);
  }
  if (value.length > MAX_ENV_LENGTH) {
    return usage(`${ARGS_FROM_ENV_VARIABLE} è più lunga di ${MAX_ENV_LENGTH} caratteri.`);
  }

  const parts = value.trim().split(/\s+/);
  const fromEnv = new Map<string, string>();
  for (let index = 0; index < parts.length; index += 2) {
    const name = parts[index] ?? '';
    if (!Object.hasOwn(FROM_ENV_SHAPES, name)) {
      return usage(
        `${ARGS_FROM_ENV_VARIABLE} contiene un'opzione non ammessa: valgono solo --kind mirror, --ok true|false, ` +
          '--duration-s, --bytes e --objects.',
      );
    }
    if (fromEnv.has(name)) return usage(`${ARGS_FROM_ENV_VARIABLE}: l'opzione ${name} compare più di una volta.`);
    const optionValue = parts[index + 1];
    if (optionValue === undefined) return usage(`${ARGS_FROM_ENV_VARIABLE}: manca il valore di ${name}.`);
    fromEnv.set(name, optionValue);
  }

  const kind = fromEnv.get('--kind');
  if (kind !== undefined && kind !== 'mirror') {
    return usage(`${ARGS_FROM_ENV_VARIABLE}: --kind ammette solo mirror.`);
  }
  const okText = fromEnv.get('--ok');
  if (okText === undefined) return usage(`${ARGS_FROM_ENV_VARIABLE}: manca --ok true|false.`);
  if (okText !== 'true' && okText !== 'false') {
    return usage(`${ARGS_FROM_ENV_VARIABLE}: --ok ammette solo true o false.`);
  }
  const counts: Record<'--duration-s' | '--bytes' | '--objects', number | null> = {
    '--duration-s': null,
    '--bytes': null,
    '--objects': null,
  };
  for (const name of ['--duration-s', '--bytes', '--objects'] as const) {
    const text = fromEnv.get(name);
    if (text === undefined) continue;
    const count = parseCount(text);
    if (count === null) {
      return usage(`${ARGS_FROM_ENV_VARIABLE}: ${name} vuole un numero intero di sole cifre, fino a 2^53−1.`);
    }
    counts[name] = count;
  }
  const objects = counts['--objects'];
  return {
    type: 'record',
    record: {
      kind: 'mirror',
      ok: okText === 'true',
      durationS: counts['--duration-s'],
      sizeBytes: counts['--bytes'],
      message: objects === null ? null : `oggetti: ${objects}`,
    },
  };
}

const RESTORE_TEST_SHAPES: Readonly<Record<string, OptionShape>> = {
  '--ok': 'flag',
  '--failed': 'flag',
  '--note': 'value',
};

/** Gli argomenti di ops:record-restore-test: --ok|--failed e --note <testo> (al più 2000 caratteri, non vuota). */
export function parseRecordRestoreTestArgs(args: readonly string[]): ParsedRecord {
  const read = readOptions(args, RESTORE_TEST_SHAPES);
  if (read.type === 'usage') return read;
  const { options } = read;
  const ok = readOutcome(options);
  if (isUsage(ok)) return ok;
  const text = options.get('--note');
  if (text === undefined) return usage('Manca --note.');
  const note = clean(text);
  if (note === null) return usage('La nota è vuota.');
  if (Array.from(note).length > MAX_NOTE_LENGTH) {
    return usage(`La nota è più lunga di ${MAX_NOTE_LENGTH} caratteri: accorciala.`);
  }
  return { type: 'record', record: { kind: 'restore_test', ok, durationS: null, sizeBytes: null, message: note } };
}

/** Gli argomenti di ops:row-counts: nessuno. */
export function parseRowCountsArgs(args: readonly string[]): ParsedRowCounts {
  return args.length === 0 ? { type: 'counts' } : usage('ops:row-counts non ha argomenti.');
}

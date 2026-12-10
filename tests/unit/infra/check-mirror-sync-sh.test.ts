import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ALL_VALUES,
  BAD_ENV_FILES,
  CHECK_STDERR,
  CHECK_STDOUT,
  type FakeAnswers,
  leakedValues,
  MIRROR_ENV,
  MirrorSandbox,
  RCLONE_CONFIG,
  type ScriptRun,
} from '../../fixtures/mirror-scripts';

// infra/scripts/check-mirror-sync.sh, il controllo mensile dello specchio (08 OPS-008 e §pgBackRest, «Copia specchio» e
// «Prova di ripristino mensile»; OPS-T01b, note del piano, «check-mirror-sync.sh»). Claude lo lancia con
// `ssh test bash /srv/app/infra/scripts/check-mirror-sync.sh`. Senza argomenti (altrimenti 2). Legge da sé
// backup-mirror.env (MIRROR_ENV_DIR, predefinita /srv/app/env) come backup-mirror.sh, vuole rclone 1.75.1 o successivo
// ed esegue `rclone check mirrorsrc:<MIRROR_SRC_BUCKET> mirrordst:<MIRROR_DST_BUCKET> --one-way --min-age 26h` con i due
// remoti delle variabili RCLONE_CONFIG_*, buttando l'uscita. `--min-age 26h` (ritorno al piano dell'11/12/2026): la
// produzione archivia i WAL di continuo e lo specchio si allinea una volta per notte, quindi si confrontano solo i file
// che l'ultima copia notturna deve già aver portato. Sullo standard output stampa una sola riga: «riuscito» (uscita 0) o
// «fallito» (uscita 1, anche per un errore del file di ambiente o della versione). Sugli errori può nominare le
// variabili del file di ambiente, mai un valore. Non prende il blocco di dc: legge soltanto.

const SCRIPT = 'check-mirror-sync.sh';
const SUITE_OPTIONS = { timeout: 30_000 };
const CHECK_ARGS = [
  'check',
  `mirrorsrc:${MIRROR_ENV.MIRROR_SRC_BUCKET}`,
  `mirrordst:${MIRROR_ENV.MIRROR_DST_BUCKET}`,
  '--one-way',
  '--min-age',
  '26h',
];

let box: MirrorSandbox;

beforeEach(() => {
  box = new MirrorSandbox();
});

afterEach(() => {
  box.cleanup();
});

const run = (answers: FakeAnswers = {}, args: string[] = []) => box.run(SCRIPT, args, answers);

/** Nessun valore del file di ambiente e nessuna riga di rclone nell'uscita o negli errori. */
function expectNothingLeaked(result: ScriptRun): void {
  const output = `${result.stdout}\n${result.stderr}`;
  expect(leakedValues(output, ALL_VALUES), 'valori del file di ambiente nell’uscita').toEqual([]);
  expect(output).not.toContain(CHECK_STDOUT);
  expect(output).not.toContain(CHECK_STDERR);
}

describe('check-mirror-sync.sh', SUITE_OPTIONS, () => {
  it('OPS-008: con lo specchio allineato (rclone check 0) stampa solo «riuscito» e termina con 0', () => {
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('riuscito\n');
    expect(result.stderr).toBe('');
    expect(result.rcloneCalls).toEqual([['version'], CHECK_ARGS]);
    expect(result.rcloneEnv).toEqual(RCLONE_CONFIG);
    expect(result.sshCalls).toEqual([]);
  });

  it.each([1, 3, 124])(
    'OPS-008: con rclone check che termina con %i stampa solo «fallito» e termina con 1, senza le righe di rclone',
    (code) => {
      const result = run({ checkCode: code });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stdout).toBe('fallito\n');
      expectNothingLeaked(result);
    },
  );

  it('OPS-008: l’uscita di rclone non arriva mai, nemmeno quando riesce', () => {
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.rcloneCalls).toContainEqual(CHECK_ARGS);
    expectNothingLeaked(result);
  });

  it.each(BAD_ENV_FILES)(
    'OPS-008: con backup-mirror.env %s stampa «fallito» e termina con 1, senza rclone check e senza valori',
    (_label, text, named) => {
      const result = run({ envText: text });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stdout).toBe('fallito\n');
      expect(result.stderr).toContain(named);
      expect(result.rcloneCalls.filter((call) => call[0] === 'check')).toEqual([]);
      expectNothingLeaked(result);
    },
  );

  it('OPS-008: senza backup-mirror.env stampa «fallito» e termina con 1, senza rclone check', () => {
    const result = run({ envText: null });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toBe('fallito\n');
    expect(result.rcloneCalls.filter((call) => call[0] === 'check')).toEqual([]);
  });

  it('OPS-008: con rclone più vecchio della 1.75.1 stampa «fallito» e termina con 1, senza rclone check', () => {
    const result = run({ version: 'rclone v1.60.1-DEV\n' });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toBe('fallito\n');
    expect(result.rcloneCalls.filter((call) => call[0] === 'check')).toEqual([]);
  });

  it('OPS-008: non prende il blocco di dc: con il blocco preso da un altro risponde subito «riuscito»', async () => {
    await box.holdLock();
    const started = Date.now();
    const result = box.run(SCRIPT, [], {}, { BACKUP_MIRROR_LOCK_WAIT: '30' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('riuscito\n');
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it.each([[['adesso']], [['--verbose']]])('OPS-008: con gli argomenti %j termina con 2, senza rclone', (args) => {
    const result = run({}, args);
    expect(result.status, result.stderr).toBe(2);
    expect(result.rcloneCalls).toEqual([]);
  });
});

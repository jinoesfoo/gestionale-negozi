import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ALL_VALUES,
  BAD_ENV_FILES,
  type FakeAnswers,
  leakedValues,
  MirrorSandbox,
  REMOTE_STDERR,
  REMOTE_STDOUT,
  type ScriptRun,
  sshPrefix,
} from '../../fixtures/mirror-scripts';

// infra/scripts/check-mirror-record.sh, la prova del comando forzato di produzione con la chiave dedicata della copia
// specchio (08 OPS-008; OPS-T01b, testo del compito e note del piano, «check-mirror-record.sh»). Claude lo lancia dopo il
// rilascio v* con `ssh test bash /srv/app/infra/scripts/check-mirror-record.sh`. Senza argomenti (altrimenti 2). Legge
// da sé backup-mirror.env (MIRROR_ENV_DIR, predefinita /srv/app/env) come backup-mirror.sh e chiama ssh con le stesse
// opzioni (chiave dedicata, backup-mirror.known_hosts, StrictHostKeyChecking=yes, IdentitiesOnly, BatchMode,
// ConnectTimeout=30, deploy@<MIRROR_RECORD_SSH_HOST>, `--`), buttando l'uscita del comando remoto. Fa, nell'ordine,
// quattro chiamate che la produzione deve rifiutare con il codice 2 (uso sbagliato, senza scrivere):
//   --kind full --ok true | --ok true --message prova | --ok true --sconosciuta 1 | --ok true --bytes abc
// e una chiamata valida, `--ok true --duration-s 0 --bytes 0 --objects 0`, che deve terminare con 0 (scrive la riga):
// così il 64 del segnaposto di FON-T06 non passa per un rifiuto. Sullo standard output una sola riga: «riuscito»
// (uscita 0) se tutti i codici sono quelli attesi, altrimenti «fallito» (uscita 1, anche per un errore del file di
// ambiente). Sugli errori può nominare le variabili del file di ambiente, mai un valore. Non usa rclone.

const SCRIPT = 'check-mirror-record.sh';
const SUITE_OPTIONS = { timeout: 30_000 };

const REJECTED = [
  '--kind full --ok true',
  '--ok true --message prova',
  '--ok true --sconosciuta 1',
  '--ok true --bytes abc',
];
const VALID = '--ok true --duration-s 0 --bytes 0 --objects 0';

/** Le risposte della produzione con OPS-T01b rilasciato: 2 ai quattro rifiuti, 0 alla chiamata valida. */
const RELEASED: Readonly<Record<string, number>> = {
  ...Object.fromEntries(REJECTED.map((remote) => [remote, 2])),
  [VALID]: 0,
};

let box: MirrorSandbox;

beforeEach(() => {
  box = new MirrorSandbox();
});

afterEach(() => {
  box.cleanup();
});

const run = (answers: FakeAnswers = {}, args: string[] = []) => box.run(SCRIPT, args, answers);

/** Nessun valore del file di ambiente e nessuna riga del comando remoto nell'uscita o negli errori. */
function expectNothingLeaked(result: ScriptRun): void {
  const output = `${result.stdout}\n${result.stderr}`;
  expect(leakedValues(output, ALL_VALUES), 'valori del file di ambiente nell’uscita').toEqual([]);
  expect(output).not.toContain(REMOTE_STDOUT);
  expect(output).not.toContain(REMOTE_STDERR);
}

describe('check-mirror-record.sh', SUITE_OPTIONS, () => {
  it('OPS-008: con la produzione che rifiuta le quattro chiamate (2) e accetta quella valida (0) stampa solo «riuscito» e termina con 0', () => {
    const result = run({ sshCodes: RELEASED, sshCode: 99 });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('riuscito\n');
    expectNothingLeaked(result);
  });

  it('OPS-008: le cinque chiamate, nell’ordine, con le opzioni di ssh di backup-mirror.sh e `--` dopo la destinazione', () => {
    const result = run({ sshCodes: RELEASED, sshCode: 99 });
    const prefix = sshPrefix(box.knownHostsPath);
    expect(result.sshCalls.map((call) => call.slice(0, prefix.length))).toEqual(Array(5).fill(prefix));
    expect(result.sshCalls.map((call) => call.slice(prefix.length).join(' '))).toEqual([...REJECTED, VALID]);
    expect(result.rcloneCalls).toEqual([]);
  });

  it.each<[label: string, answers: FakeAnswers]>([
    ['il segnaposto di FON-T06 (64 a tutte le chiamate)', { sshCode: 64 }],
    ['una chiave dell’host sbagliata (255 a tutte le chiamate)', { sshCode: 255 }],
    ['--message accettato (0)', { sshCodes: { ...RELEASED, '--ok true --message prova': 0 }, sshCode: 99 }],
    ['--kind full accettato (0)', { sshCodes: { ...RELEASED, '--kind full --ok true': 0 }, sshCode: 99 }],
    [
      'un’opzione sconosciuta rifiutata con 1 invece di 2',
      { sshCodes: { ...RELEASED, '--ok true --sconosciuta 1': 1 }, sshCode: 99 },
    ],
    ['--bytes abc accettato (0)', { sshCodes: { ...RELEASED, '--ok true --bytes abc': 0 }, sshCode: 99 }],
    ['la chiamata valida rifiutata (2)', { sshCodes: { ...RELEASED, [VALID]: 2 }, sshCode: 99 }],
    ['la chiamata valida fallita (1)', { sshCodes: { ...RELEASED, [VALID]: 1 }, sshCode: 99 }],
  ])('OPS-008: con %s stampa solo «fallito» e termina con 1', (_label, answers) => {
    const result = run(answers);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toBe('fallito\n');
    expectNothingLeaked(result);
  });

  it.each(BAD_ENV_FILES)(
    'OPS-008: con backup-mirror.env %s stampa «fallito» e termina con 1, senza ssh e senza valori',
    (_label, text, named) => {
      const result = run({ envText: text, sshCodes: RELEASED });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stdout).toBe('fallito\n');
      expect(result.stderr).toContain(named);
      expect(result.sshCalls).toEqual([]);
      expectNothingLeaked(result);
    },
  );

  it('OPS-008: senza backup-mirror.env stampa «fallito» e termina con 1, senza ssh', () => {
    const result = run({ envText: null, sshCodes: RELEASED });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toBe('fallito\n');
    expect(result.sshCalls).toEqual([]);
  });

  it.each([[['adesso']], [['--ok']]])('OPS-008: con gli argomenti %j termina con 2, senza ssh', (args) => {
    const result = run({ sshCodes: RELEASED }, args);
    expect(result.status, result.stderr).toBe(2);
    expect(result.sshCalls).toEqual([]);
  });
});

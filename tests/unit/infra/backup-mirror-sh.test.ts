import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BAD_ENV_FILES,
  BAD_ENV_LINES,
  type FakeAnswers,
  leakedValues,
  MIRROR_ENV,
  MirrorSandbox,
  mirrorEnvText,
  RCLONE_CONFIG,
  REMOTE_STDERR,
  REMOTE_STDOUT,
  SCRIPTS_DIR,
  SECRET_VALUES,
  scriptText,
  sshPrefix,
  type ScriptRun,
} from '../../fixtures/mirror-scripts';

// infra/scripts/backup-mirror.sh, lanciato ogni notte alle 5:30 dal timer backup-mirror del server di test (08 OPS-008
// e OPS-003; §pgBackRest, «Copia specchio»; OPS-T01b, note del piano, «Lettura di backup-mirror.env» e
// «backup-mirror.sh»). Senza argomenti (altrimenti 2, prima di tutto). Prende il blocco di /srv/app/dc come backup.sh
// (DC_ROOT/dc.lock sul descrittore 9, attesa al più BACKUP_MIRROR_LOCK_WAIT secondi, predefiniti 1200, DC_LOCKED=1
// esportata), legge backup-mirror.env dalla cartella MIRROR_ENV_DIR (predefinita /srv/app/env) senza eseguirlo, vuole
// rclone 1.75.1 o successivo (da `rclone version`), poi esegue
//   timeout 3h rclone sync mirrorsrc:<MIRROR_SRC_BUCKET> mirrordst:<MIRROR_DST_BUCKET> --checksum --stats-one-line \
//     --use-json-log --stats-log-level NOTICE
// con i due remoti definiti dalle variabili RCLONE_CONFIG_* esportate (mai chiavi sulla riga di comando). Dall'ultima
// riga JSON delle statistiche di rclone legge byte e oggetti copiati (bytes e transfers) e registra l'esito in
// produzione con
//   ssh -i <MIRROR_RECORD_SSH_KEY> -o UserKnownHostsFile=<MIRROR_ENV_DIR>/backup-mirror.known_hosts
//     -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=30
//     deploy@<MIRROR_RECORD_SSH_HOST> -- --ok true --duration-s <n> --bytes <n> --objects <n>
// oppure `-- --ok false --duration-s <n>` se rclone fallisce o le statistiche non si leggono. Il codice 64 di ssh (il
// segnaposto di FON-T06 in produzione, fino al rilascio v*) dà un avviso e la registrazione si salta; ogni altro codice
// diverso da 0, compreso il 255 di una chiave dell'host sbagliata, è un errore. Uscita: 0 copia riuscita e registrata
// (o registrazione saltata con 64), 1 negli altri casi, 2 per un argomento. Le uscite di rclone e del comando remoto
// passano nel journal; le chiavi S3 mai. Qui con i programmi finti di tests/fixtures/mirror-scripts.ts.

const SCRIPT = 'backup-mirror.sh';
const SUITE_OPTIONS = { timeout: 30_000 };

const SYNC_ARGS = [
  'sync',
  `mirrorsrc:${MIRROR_ENV.MIRROR_SRC_BUCKET}`,
  `mirrordst:${MIRROR_ENV.MIRROR_DST_BUCKET}`,
  '--checksum',
  '--stats-one-line',
  '--use-json-log',
  '--stats-log-level',
  'NOTICE',
];

/** Una riga JSON di log di rclone con le statistiche (`stats`), come la scrive --use-json-log. */
function statsLine(stats: string, msg = 'Transferred: 117.738 MiB / 117.738 MiB, 100%, 9.811 MiB/s, ETA 0s'): string {
  return `{"time":"2026-12-09T05:30:12.345678+01:00","level":"notice","msg":"${msg}","stats":{${stats}},"source":"accounting/stats.go:520"}`;
}

// Le statistiche dell'ultima riga: bytes 123456789 e transfers 7, con totalBytes, serverSideCopyBytes e totalTransfers
// diversi, perché si legga proprio la chiave giusta.
const FINAL_STATS = statsLine(
  '"bytes":123456789,"checks":40,"deletedDirs":0,"deletes":2,"elapsedTime":12.0,"errors":0,"eta":null,' +
    '"fatalError":false,"renames":0,"retryError":false,"serverSideCopies":0,"serverSideCopyBytes":5,' +
    '"serverSideMoveBytes":0,"serverSideMoves":0,"speed":10288065.75,"totalBytes":999999999,"totalChecks":40,' +
    '"totalTransfers":11,"transferTime":11.9,"transfers":7',
);
// Una riga di statistiche intermedia, con un trasferimento in corso: non è l'ultima e non conta.
const PERIODIC_STATS = statsLine(
  '"bytes":1000,"checks":3,"totalBytes":5000,"totalTransfers":5,' +
    '"transferring":[{"bytes":500,"name":"pgbackrest/archive/main/x","size":5000}],"transfers":1',
  'Transferred: 1000 B / 5000 B, 20%',
);
const INFO_LINE =
  '{"time":"2026-12-09T05:30:01.000000+01:00","level":"notice","msg":"PROVA-RCLONE-LOG: inizio della copia","source":"x"}';
const SYNC_STDERR = [INFO_LINE, PERIODIC_STATS, FINAL_STATS, ''].join('\n');
const OK_SYNC: FakeAnswers = { sync: { stderr: SYNC_STDERR, stdout: 'PROVA-RCLONE-STDOUT\n' } };

/** Il comando remoto della registrazione, con la durata ridotta a <n> se è fatta di sole cifre. */
function remoteOf(call: readonly string[]): string[] {
  const index = call.indexOf('--');
  const remote = index < 0 ? ['senza --', ...call] : call.slice(index + 1);
  return remote.map((arg, i) => (remote[i - 1] === '--duration-s' && /^\d+$/.test(arg) ? '<n>' : arg));
}

/** La durata della registrazione, se c'è. */
function durationOf(call: readonly string[]): number | undefined {
  const index = call.indexOf('--duration-s');
  return index < 0 ? undefined : Number(call[index + 1]);
}

let box: MirrorSandbox;

beforeEach(() => {
  box = new MirrorSandbox();
});

afterEach(() => {
  box.cleanup();
});

const run = (answers: FakeAnswers = OK_SYNC, args: string[] = [], env: Record<string, string> = {}) =>
  box.run(SCRIPT, args, answers, env);

/** Nessuna chiave S3 nell'uscita, negli errori o sulla riga di comando di un programma. */
function expectNoSecrets(result: ScriptRun): void {
  const commandLines = [...result.rcloneCalls, ...result.sshCalls, ...result.timeoutCalls].flat().join('\n');
  expect(leakedValues(`${result.stdout}\n${result.stderr}`, SECRET_VALUES), 'chiavi nell’uscita').toEqual([]);
  expect(leakedValues(commandLines, SECRET_VALUES), 'chiavi sulla riga di comando').toEqual([]);
}

const syncCalls = (result: ScriptRun) => result.rcloneCalls.filter((call) => call[0] === 'sync');

describe('backup-mirror.sh: copia riuscita e registrazione', SUITE_OPTIONS, () => {
  it('OPS-008: legge la versione, esegue rclone sync dall’origine allo specchio con le opzioni della specifica, sotto timeout 3h, e termina con 0', () => {
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.rcloneCalls).toEqual([['version'], SYNC_ARGS]);
    expect(result.timeoutCalls.filter((call) => call[1] === 'rclone' && call[2] === 'sync')).toEqual([
      ['3h', 'rclone', ...SYNC_ARGS],
    ]);
  });

  it('OPS-008: i due remoti si definiscono solo con le variabili RCLONE_CONFIG_* (tipo s3, Hetzner, chiavi, regione, endpoint; NO_CHECK_BUCKET per lo specchio)', () => {
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.rcloneEnv).toEqual(RCLONE_CONFIG);
  });

  it('OPS-008, OPS-003: registra in produzione con ssh, la chiave dell’host fissata e `--` dopo la destinazione: --ok true, la durata, i byte e gli oggetti dell’ultima riga delle statistiche', () => {
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.sshCalls).toHaveLength(1);
    const call = result.sshCalls[0] ?? [];
    expect(call.slice(0, sshPrefix(box.knownHostsPath).length)).toEqual(sshPrefix(box.knownHostsPath));
    expect(remoteOf(call)).toEqual(['--ok', 'true', '--duration-s', '<n>', '--bytes', '123456789', '--objects', '7']);
  });

  it('OPS-003: la durata registrata è quella della copia, in secondi interi', () => {
    const result = run({ sync: { stderr: SYNC_STDERR, seconds: 2 } });
    expect(result.status, result.stderr).toBe(0);
    const duration = durationOf(result.sshCalls[0] ?? []);
    expect(duration).toBeGreaterThanOrEqual(2);
    expect(duration).toBeLessThan(10);
  });

  it('OPS-008: legge bytes e transfers anche con le chiavi delle statistiche in un altro ordine', () => {
    const stats = statsLine('"transfers":3,"totalTransfers":9,"totalBytes":777777,"bytes":4242');
    const result = run({ sync: { stderr: `${INFO_LINE}\n${stats}\n` } });
    expect(result.status, result.stderr).toBe(0);
    expect(remoteOf(result.sshCalls[0] ?? [])).toEqual([
      '--ok',
      'true',
      '--duration-s',
      '<n>',
      '--bytes',
      '4242',
      '--objects',
      '3',
    ]);
  });

  it('OPS-008: le uscite di rclone e del comando remoto arrivano al journal (stdout e stderr dello script)', () => {
    const result = run();
    const output = `${result.stdout}\n${result.stderr}`;
    expect(output).toContain('PROVA-RCLONE-STDOUT');
    expect(output).toContain('PROVA-RCLONE-LOG: inizio della copia');
    expect(output).toContain(REMOTE_STDOUT);
    expect(output).toContain(REMOTE_STDERR);
  });

  it('OPS-008: nessuna chiave S3 nell’uscita né sulla riga di comando di rclone, ssh o timeout', () => {
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(syncCalls(result)).toHaveLength(1);
    expect(result.sshCalls).toHaveLength(1);
    expectNoSecrets(result);
  });
});

describe('backup-mirror.sh: copia fallita', SUITE_OPTIONS, () => {
  it.each([
    ['un errore di rclone (codice 5)', 5],
    ['il limite di 3 ore (codice 124 di timeout)', 124],
  ])(
    'OPS-008: con %s registra --ok false con la durata, scrive l’errore con il codice e termina con 1',
    (_label, code) => {
      const result = run({ sync: { stderr: `${INFO_LINE}\n${FINAL_STATS}\n`, code } });
      expect(result.status, result.stderr).toBe(1);
      expect(result.sshCalls.map(remoteOf)).toEqual([['--ok', 'false', '--duration-s', '<n>']]);
      expect(result.stderr).toMatch(new RegExp(`^backup-mirror\\.sh: errore: .*\\b${code}\\b`, 'm'));
      expectNoSecrets(result);
    },
  );

  it.each([
    ['nessuna riga di statistiche', `${INFO_LINE}\n`],
    ['statistiche senza bytes', `${statsLine('"checks":1,"transfers":2')}\n`],
    ['statistiche senza transfers', `${statsLine('"bytes":10,"checks":1')}\n`],
  ])(
    'OPS-008: con rclone riuscito ma %s registra --ok false con la durata, scrive l’errore e termina con 1',
    (_label, stderr) => {
      const result = run({ sync: { stderr } });
      expect(result.status, result.stderr).toBe(1);
      expect(result.sshCalls.map(remoteOf)).toEqual([['--ok', 'false', '--duration-s', '<n>']]);
      expect(result.stderr).toMatch(/^backup-mirror\.sh: errore: .*statistiche/m);
    },
  );
});

describe('backup-mirror.sh: esito della registrazione', SUITE_OPTIONS, () => {
  it('OPS-008: con il codice 64 di ssh (segnaposto di FON-T06 in produzione) scrive un avviso con il codice e, con la copia riuscita, termina con 0', () => {
    const result = run({ ...OK_SYNC, sshCode: 64 });
    expect(result.status, result.stderr).toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toMatch(/^backup-mirror\.sh: avviso: .*\b64\b/m);
  });

  it('OPS-008: con il codice 64 di ssh e la copia fallita termina con 1', () => {
    const result = run({ sync: { stderr: SYNC_STDERR, code: 5 }, sshCode: 64 });
    expect(result.status, result.stderr).toBe(1);
  });

  it.each([
    ['255: chiave dell’host sbagliata o assente in backup-mirror.known_hosts, o collegamento rifiutato', 255],
    ['2: comando rifiutato dalla produzione', 2],
    ['1: errore del comando in produzione', 1],
    ['75: blocco di dc occupato in produzione', 75],
  ])('OPS-008: con il codice %s di ssh scrive l’errore con il codice e termina con 1', (_label, code) => {
    const result = run({ ...OK_SYNC, sshCode: code });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toMatch(new RegExp(`^backup-mirror\\.sh: errore: .*\\b${code}\\b`, 'm'));
    expectNoSecrets(result);
  });
});

describe('backup-mirror.sh: backup-mirror.env', SUITE_OPTIONS, () => {
  it.each(BAD_ENV_FILES)(
    'OPS-008: con il file %s termina con 1 nominando la variabile, senza rclone sync né ssh e senza valori',
    (_label, text, named) => {
      const result = run({ ...OK_SYNC, envText: text });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain(named);
      expect(syncCalls(result)).toEqual([]);
      expect(result.sshCalls).toEqual([]);
      expectNoSecrets(result);
    },
  );

  it.each(BAD_ENV_LINES)(
    'OPS-008: con una riga in forma non ammessa (%s) termina con 1 nominando la riga 15, senza rclone sync né ssh',
    (_label, line) => {
      const result = run({ ...OK_SYNC, envText: `${mirrorEnvText()}${line}\n` });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toMatch(/\b15\b/);
      expect(syncCalls(result)).toEqual([]);
      expect(result.sshCalls).toEqual([]);
    },
  );

  it('OPS-008: il file non si esegue: un valore $(…) è una forma non ammessa, e il comando dentro non gira', () => {
    const witness = join(box.root, 'eseguito');
    const result = run({
      ...OK_SYNC,
      envText: mirrorEnvText({ ...MIRROR_ENV, MIRROR_SRC_BUCKET: `$(touch ${witness})` }),
    });
    expect(result.status, result.stderr).toBe(1);
    expect(existsSync(witness), 'il comando nel file di ambiente è stato eseguito').toBe(false);
    expect(syncCalls(result)).toEqual([]);
  });

  it('OPS-008: senza il file termina con 1 nominando backup-mirror.env, senza rclone sync né ssh', () => {
    const result = run({ ...OK_SYNC, envText: null });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('backup-mirror.env');
    expect(syncCalls(result)).toEqual([]);
    expect(result.sshCalls).toEqual([]);
  });

  it('OPS-008: con il file leggibile da altri (permessi 644) termina con 1 nominando i permessi, senza rclone sync né ssh', () => {
    const result = run({ ...OK_SYNC, envMode: 0o644 });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('backup-mirror.env');
    expect(result.stderr).toMatch(/permessi/);
    expect(syncCalls(result)).toEqual([]);
  });

  it('OPS-008: commenti e righe vuote sono ammessi (il file di prova li ha)', () => {
    expect(mirrorEnvText()).toMatch(/^# /);
    const result = run();
    expect(result.status, result.stderr).toBe(0);
  });
});

describe('backup-mirror.sh: versione di rclone', SUITE_OPTIONS, () => {
  it.each(['rclone v1.75.1', 'rclone v1.76.0', 'rclone v1.80.12', 'rclone v2.0.0'])(
    'OPS-008: con «%s» esegue la copia',
    (line) => {
      const result = run({ ...OK_SYNC, version: `${line}\n- os/version: ubuntu 26.04\n` });
      expect(result.status, result.stderr).toBe(0);
      expect(syncCalls(result)).toHaveLength(1);
    },
  );

  it.each(['rclone v1.75.0', 'rclone v1.60.1-DEV', 'rclone v1.9.99', 'versione sconosciuta'])(
    'OPS-008: con «%s» (più vecchia della 1.75.1, o illeggibile) termina con 1 nominando la 1.75.1, senza copia né ssh',
    (line) => {
      const result = run({ ...OK_SYNC, version: `${line}\n` });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('1.75.1');
      expect(syncCalls(result)).toEqual([]);
      expect(result.sshCalls).toEqual([]);
    },
  );
});

describe('backup-mirror.sh: argomenti e blocco di /srv/app/dc', SUITE_OPTIONS, () => {
  it.each([[['adesso']], [['--dry-run']], [['']]])(
    'OPS-008: con gli argomenti %j termina con 2 e scrive l’uso, senza rclone né ssh',
    (args) => {
      const result = run(OK_SYNC, args);
      expect(result.status, result.stderr).toBe(2);
      expect(result.stderr).toMatch(/^backup-mirror\.sh: uso: /m);
      expect(result.rcloneCalls).toEqual([]);
      expect(result.sshCalls).toEqual([]);
    },
  );

  it('OPS-008, FON-006: durante rclone sync tiene il blocco di DC_ROOT/dc.lock, con DC_LOCKED=1', () => {
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    const sync = result.rcloneLock.find((entry) => entry[0] === 'sync');
    expect(sync).toEqual(['sync', 'DC_LOCKED=1', 'blocco occupato']);
  });

  it('OPS-008, FON-006: con il blocco preso da un altro e BACKUP_MIRROR_LOCK_WAIT=1 termina con 1 nominando dc.lock, senza rclone né ssh', async () => {
    await box.holdLock();
    const result = run(OK_SYNC, [], { BACKUP_MIRROR_LOCK_WAIT: '1' });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('dc.lock');
    expect(result.rcloneCalls).toEqual([]);
    expect(result.sshCalls).toEqual([]);
  });

  it('OPS-008, FON-006: il controllo dell’uso viene prima del blocco: con il blocco preso da un altro, un argomento dà subito 2', async () => {
    await box.holdLock();
    const started = Date.now();
    const result = run(OK_SYNC, ['adesso']);
    expect(result.status, result.stderr).toBe(2);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('OPS-008, FON-006: se DC_ROOT non esiste termina con 1 nominando dc.lock, senza rclone né ssh', () => {
    const result = run(OK_SYNC, [], { DC_ROOT: join(box.root, 'non-esiste') });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('dc.lock');
    expect(result.rcloneCalls).toEqual([]);
    expect(result.sshCalls).toEqual([]);
  });

  it('OPS-008, FON-006: senza BACKUP_MIRROR_LOCK_WAIT aspetta il blocco al più 1200 secondi (20 minuti): il valore predefinito nel testo dello script', () => {
    expect(scriptText(SCRIPT)).toMatch(/BACKUP_MIRROR_LOCK_WAIT:-1200\b/);
  });
});

describe('opzioni di ssh negli script della copia specchio', SUITE_OPTIONS, () => {
  it('OPS-008, FON-007: check-ssh-options.sh non trova forme che saltano il controllo della chiave dell’host, e i quattro file della copia specchio esistono (li scansiona)', () => {
    for (const file of ['backup-mirror.sh', 'check-mirror-sync.sh', 'check-mirror-record.sh', 'mirror-env.sh']) {
      expect(existsSync(join(SCRIPTS_DIR, file)), `manca infra/scripts/${file}`).toBe(true);
    }
    const checker = fileURLToPath(new URL('../../../infra/scripts/check-ssh-options.sh', import.meta.url));
    const result = spawnSync('bash', [checker], { encoding: 'utf8', timeout: 20_000 });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  });
});

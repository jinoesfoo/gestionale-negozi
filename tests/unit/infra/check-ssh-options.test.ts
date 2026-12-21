import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Il controllo delle opzioni di ssh (01 §CI/CD e FON-T08, note del piano, «`check-ssh-options.sh`»; FON-006, FON-007):
// infra/scripts/check-ssh-options.sh legge ogni file normale sotto <radice>/.github/ e <radice>/infra/scripts/, tranne
// sé stesso, e termina con 1 se trova, senza distinguere le maiuscole, StrictHostKeyChecking con un valore che spegne il
// controllo della chiave dell'host (no, off, false, accept-new; dopo = o dopo spazi, con un apice facoltativo),
// ssh-keyscan o UserKnownHostsFile verso /dev/null. Per ogni forma scrive «<percorso>:<riga>: <forma>», mai la riga
// intera, e con GITHUB_ACTIONS=true anche «::error file=<percorso>,line=<riga>::<forma>»; con un uso sbagliato termina
// con 2. I suoi modelli hanno una lettera fra parentesi quadre (ssh-[k]eyscan), così né lo script né una sua citazione
// fanno scattare il controllo. Il repository vero lo deve superare.
// Le prove girano su alberi finti in una cartella temporanea, in due modi: lo script copiato in
// <albero>/infra/scripts/ e lanciato senza argomenti (la radice è due livelli sopra lo script), oppure lo script del
// repository con l'albero come argomento. Solo bash, find e sort veri, niente rete. Un dispositivo a caratteri non si
// crea senza privilegi: lo prova il repository vero nella sandbox di Claude Code, dove .github/CODEOWNERS lo è.

const SCRIPT = fileURLToPath(new URL('../../../infra/scripts/check-ssh-options.sh', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** Lo script, come percorso dalla radice: lui stesso non si controlla. */
const SELF = 'infra/scripts/check-ssh-options.sh';

/** Il primo dei percorsi che esiste. */
function firstExisting(...paths: string[]): string {
  const found = paths.find((path) => existsSync(path));
  if (found === undefined) throw new Error(`Nessuno di questi percorsi esiste: ${paths.join(', ')}`);
  return found;
}

const BASH = firstExisting('/usr/bin/bash', '/bin/bash');
const MKFIFO = firstExisting('/usr/bin/mkfifo', '/bin/mkfifo');

/** Il tempo massimo di un'esecuzione dello script: un FIFO aperto per sbaglio lo farebbe scadere. */
const SPAWN_TIMEOUT_MS = 15_000;
/**
 * Le opzioni del describe esterno, che i describe interni e le loro prove ereditano: sotto carico il limite predefinito
 * di Vitest (5 s) non basta.
 */
const SUITE_OPTIONS = { timeout: 30_000 };

/** Un segno in coda alle righe con le forme vietate: se compare nell'uscita, lo script ha stampato la riga intera. */
const WHOLE_LINE = 'SEGNO-DELLA-RIGA-INTERA';

/** Una forma vietata, scritta in una riga, e la forma che lo script deve stampare. */
interface Forbidden {
  line: string;
  found: string;
}

const STRICT_NO = 'StrictHostKeyChecking=no';
const STRICT_OFF = 'StrictHostKeyChecking=off';
const STRICT_FALSE = 'StrictHostKeyChecking=false';
const STRICT_ACCEPT_NEW = 'StrictHostKeyChecking=accept-new';
const KEYSCAN = 'ssh-keyscan';
const DEV_NULL = 'UserKnownHostsFile=/dev/null';

const FORBIDDEN: Forbidden[] = [
  // Ogni valore vietato, dopo =.
  { line: 'ssh -o StrictHostKeyChecking=no deploy@145.14.158.72 "$SHA"', found: STRICT_NO },
  { line: 'ssh -o StrictHostKeyChecking=off deploy@145.14.158.72 "$SHA"', found: STRICT_OFF },
  { line: 'ssh -o StrictHostKeyChecking=false deploy@145.14.158.72 "$SHA"', found: STRICT_FALSE },
  { line: 'ssh -o StrictHostKeyChecking=accept-new deploy@145.14.158.72 "$SHA"', found: STRICT_ACCEPT_NEW },
  // La forma con lo spazio di ssh_config(5), fra apici dopo -o o in un file di configurazione, anche con le tabulazioni.
  { line: "ssh -o 'StrictHostKeyChecking no' deploy@145.14.158.72", found: STRICT_NO },
  { line: 'ssh -o "StrictHostKeyChecking accept-new" deploy@145.14.158.72', found: STRICT_ACCEPT_NEW },
  { line: '    StrictHostKeyChecking   off', found: STRICT_OFF },
  { line: '\tStrictHostKeyChecking\tfalse', found: STRICT_FALSE },
  // Spazi intorno a =, il valore fra apici, -o attaccato all'opzione.
  { line: '    StrictHostKeyChecking = no', found: STRICT_NO },
  { line: 'ssh -o StrictHostKeyChecking="accept-new" deploy@145.14.158.72', found: STRICT_ACCEPT_NEW },
  { line: "ssh -o StrictHostKeyChecking='off' deploy@145.14.158.72", found: STRICT_OFF },
  { line: 'ssh -oStrictHostKeyChecking=false deploy@145.14.158.72', found: STRICT_FALSE },
  // Maiuscole e minuscole, nella parola e nel valore.
  { line: 'ssh -o stricthostkeychecking=NO deploy@145.14.158.72', found: STRICT_NO },
  { line: 'ssh -o STRICTHOSTKEYCHECKING=Accept-New deploy@145.14.158.72', found: STRICT_ACCEPT_NEW },
  { line: '    StrictHostKeyChecking OFF', found: STRICT_OFF },
  { line: 'ssh -o StrictHostKeyChecking=False deploy@145.14.158.72', found: STRICT_FALSE },
  // L'apice dopo la parola, l'apice preceduto da una barra rovesciata (\" in una stringa fra virgolette doppie, in YAML o
  // nella shell) e l'apice raddoppiato di una stringa YAML fra apici singoli: tolte le virgolette, ssh riceve la stessa
  // opzione; anche la parola fra virgolette di ssh_config(5) (nota della fase test, 30/11/2026).
  { line: 'ssh -o "StrictHostKeyChecking"="no" deploy@145.14.158.72', found: STRICT_NO },
  {
    line: '        run: "ssh -o StrictHostKeyChecking=\\"accept-new\\" deploy@145.14.158.72"',
    found: STRICT_ACCEPT_NEW,
  },
  { line: '        run: "ssh -o \\"StrictHostKeyChecking\\"=\\"no\\" deploy@145.14.158.72"', found: STRICT_NO },
  { line: '    "StrictHostKeyChecking" no', found: STRICT_NO },
  { line: "        run: 'ssh -o StrictHostKeyChecking=''off'' deploy@145.14.158.72'", found: STRICT_OFF },
  // ssh-keyscan in qualunque punto e in qualunque forma.
  { line: 'ssh-keyscan -H 145.14.158.72 >> "$RUNNER_TEMP/known_hosts"', found: KEYSCAN },
  { line: '        run: /usr/bin/ssh-keyscan -t ed25519 foondaco.it', found: KEYSCAN },
  { line: 'chiavi="$(SSH-KEYSCAN 91.108.122.251)"', found: KEYSCAN },
  // UserKnownHostsFile verso /dev/null, con = o con lo spazio, fra apici, in maiuscolo.
  { line: 'ssh -o UserKnownHostsFile=/dev/null deploy@145.14.158.72', found: DEV_NULL },
  { line: "ssh -o 'UserKnownHostsFile /dev/null' deploy@145.14.158.72", found: DEV_NULL },
  { line: 'ssh -o UserKnownHostsFile="/dev/null" deploy@145.14.158.72', found: DEV_NULL },
  { line: '    userknownhostsfile = /dev/null', found: DEV_NULL },
  { line: 'ssh -o USERKNOWNHOSTSFILE=/dev/null deploy@145.14.158.72', found: DEV_NULL },
  { line: "ssh -o 'UserKnownHostsFile'='/dev/null' deploy@145.14.158.72", found: DEV_NULL },
  { line: "        run: 'ssh -o UserKnownHostsFile=''/dev/null'' deploy@145.14.158.72'", found: DEV_NULL },
  { line: '        run: "ssh -o UserKnownHostsFile=\\"/dev/null\\" deploy@145.14.158.72"', found: DEV_NULL },
];

/** Righe ammesse: le opzioni dei flussi di rilascio, valori che non spengono il controllo, frasi e comandi vicini. */
const ALLOWED = [
  'ssh -i "$RUNNER_TEMP/deploy_key" -o UserKnownHostsFile="$RUNNER_TEMP/known_hosts" -o StrictHostKeyChecking=yes \\',
  '  -o BatchMode=yes -o IdentitiesOnly=yes -o ServerAliveInterval=30 -o ConnectTimeout=30 deploy@145.14.158.72 "$SHA"',
  'ssh -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/home/runner/work/_temp/known_hosts deploy@91.108.122.251',
  "ssh -o 'StrictHostKeyChecking yes' -o 'UserKnownHostsFile /srv/app/known_hosts' deploy@91.108.122.251",
  '        run: "ssh -o StrictHostKeyChecking=\\"yes\\" -o UserKnownHostsFile=\\"$RUNNER_TEMP/known_hosts\\" deploy@145.14.158.72"',
  'ssh -o "StrictHostKeyChecking"="yes" -o "UserKnownHostsFile"="/srv/app/known_hosts" deploy@91.108.122.251',
  "        run: 'ssh -o StrictHostKeyChecking=''yes'' -o UserKnownHostsFile=''/srv/app/known_hosts'' deploy@91.108.122.251'",
  '    StrictHostKeyChecking ask',
  '    StrictHostKeyChecking=true',
  '    UserKnownHostsFile ~/.ssh/known_hosts_rilasci',
  '# StrictHostKeyChecking non si spegne mai: resta yes, e il file degli host non è mai /dev/null.',
  '# UserKnownHostsFile verso il file scritto dal job, con il segreto KNOWN_HOSTS.',
  'ssh-keygen -lf "$RUNNER_TEMP/known_hosts"',
  'umask 077 && printf \'%s\\n\' "$KNOWN_HOSTS" > "$RUNNER_TEMP/known_hosts"',
  'exec 2>/dev/null',
];

/** Le forme vietate scritte con una lettera fra parentesi quadre, come nella specifica e nei modelli dello script. */
const BRACKET_QUOTES = [
  '# Mai StrictHostKeyChecking=[n]o né StrictHostKeyChecking=[a]ccept-new, mai ssh-[k]eyscan nel job.',
  '# Né StrictHostKeyChecking=[o]ff, né StrictHostKeyChecking [f]alse, né UserKnownHostsFile=/dev/[n]ull.',
];

/** Dove ogni forma vietata va trovata: un file in ognuna delle cartelle controllate, con la forma alla riga `number`. */
const PLACES = [
  { rel: '.github/workflows/rilascio.yml', number: 3 },
  { rel: '.github/scripts/accesso.sh', number: 5 },
  { rel: 'infra/scripts/accesso.sh', number: 7 },
];

/** File fuori dalle due cartelle controllate: le forme vietate lì non contano. */
const OUTSIDE = [
  'docs/note.md',
  'infra/README.md',
  'infra/caddy/Caddyfile',
  'infra/scripts-vecchi/accesso.sh',
  'infra/accesso.sh',
  'github/workflows/rilascio.yml',
  '.github-copia/workflows/rilascio.yml',
  'scripts/accesso.sh',
  'tests/unit/accesso.test.ts',
  'accesso.sh',
];

type Mode = 'copia' | 'radice';
const MODES: Mode[] = ['copia', 'radice'];

let root: string;
/** Il repository finto. */
let tree: string;
/** La cartella corrente dello script: vuota, fuori dall'albero. */
let workDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fon-t08-ssh-options-'));
  tree = join(root, 'repository');
  workDir = join(root, 'lavoro');
  for (const dir of ['.github/workflows', '.github/scripts', 'infra/scripts']) {
    mkdirSync(join(tree, dir), { recursive: true });
  }
  mkdirSync(workDir);
  copyFileSync(SCRIPT, join(tree, SELF));
  chmodSync(join(tree, SELF), 0o755);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Scrive un file dell'albero, con le cartelle che mancano. */
function writeTree(rel: string, content: string | Buffer): string {
  const path = join(tree, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

/** Il testo di un file con `line` alla riga `number`, fra righe di riempimento. */
function textWith(number: number, line: string): string {
  const lines = Array.from({ length: number + 1 }, (_, index) => `# riga ${index + 1} di riempimento`);
  lines[number - 1] = line;
  return `${lines.join('\n')}\n`;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  lines: string[];
}

/** Lancia `bash <argomenti>` con un ambiente scritto per intero. */
function runBash(args: string[], env: Record<string, string> = {}): Run {
  const childEnv: Record<string, string> = { PATH: '/usr/bin:/bin', ...env };
  const result = spawnSync(BASH, args, {
    cwd: workDir,
    // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
    env: childEnv as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: SPAWN_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, lines: result.stdout.split('\n') };
}

/** Il controllo dell'albero finto: la copia senza argomenti, oppure lo script del repository con la radice. */
function check(mode: Mode, env: Record<string, string> = {}): Run {
  return runBash(mode === 'copia' ? [join(tree, SELF)] : [SCRIPT, tree], env);
}

/** Le righe dei problemi: tutte quelle dell'uscita tranne la riga finale e le annotazioni. */
const findings = (run: Run): string[] =>
  run.lines.filter(
    (line) => line !== '' && !line.startsWith('OK: ') && !line.startsWith('ERRORE: ') && !line.startsWith('::'),
  );

const annotations = (run: Run): string[] => run.lines.filter((line) => line.startsWith('::'));

/** Il controllo è passato: codice 0, una riga OK e nessun problema. */
function expectPassed(run: Run): void {
  expect(run.status, run.stdout + run.stderr).toBe(0);
  expect(run.stdout).toMatch(/^OK: /m);
  expect(findings(run)).toEqual([]);
  expect(run.stderr).toBe('');
}

/** Il controllo è fallito con esattamente questi problemi, una riga ERRORE alla fine e mai una riga intera. */
function expectFailed(run: Run, expected: string[]): void {
  expect(run.status, run.stdout + run.stderr).toBe(1);
  expect([...findings(run)].sort()).toEqual([...expected].sort());
  expect(run.stdout).toMatch(/^ERRORE: /m);
  expect(run.stdout).not.toMatch(/^OK: /m);
  expect(run.stdout).not.toContain(WHOLE_LINE);
}

describe('controllo delle opzioni di ssh (infra/scripts/check-ssh-options.sh)', SUITE_OPTIONS, () => {
  describe('il repository vero', () => {
    it('FON-006, FON-007: il repository vero supera il controllo, con lo script lanciato senza argomenti come in ci.yml', () => {
      expectPassed(runBash([SCRIPT]));
    });

    it('FON-006, FON-007: il repository vero supera il controllo anche con la radice come argomento', () => {
      expectPassed(runBash([SCRIPT, REPO_ROOT]));
    });
  });

  describe.each(MODES)('alberi finti (%s)', (mode) => {
    it.each(FORBIDDEN)(
      'FON-006, FON-007: la riga $line fa fallire il controllo in .github/workflows/, .github/scripts/ e infra/scripts/, con file, riga e forma',
      ({ line, found }) => {
        for (const place of PLACES) writeTree(place.rel, textWith(place.number, `${line} # ${WHOLE_LINE}`));
        const run = check(mode);
        expectFailed(
          run,
          PLACES.map((place) => `${place.rel}:${place.number}: ${found}`),
        );
        expect(annotations(run)).toEqual([]);
      },
    );

    it('FON-006, FON-007: le forme ammesse (StrictHostKeyChecking=yes, UserKnownHostsFile verso un file vero) passano', () => {
      for (const place of PLACES) writeTree(place.rel, `${ALLOWED.join('\n')}\n`);
      expectPassed(check(mode));
    });

    it('FON-006, FON-007: le forme scritte con una lettera fra parentesi quadre, come nella specifica, non fanno scattare il controllo', () => {
      for (const place of PLACES) writeTree(place.rel, `${BRACKET_QUOTES.join('\n')}\n`);
      expectPassed(check(mode));
    });

    it('FON-006, FON-007: una copia dello script con un altro nome, in infra/scripts/ e in .github/, non fa scattare il controllo: i modelli non trovano il proprio testo', () => {
      const text = readFileSync(SCRIPT, 'utf8');
      writeTree('infra/scripts/copia-del-controllo.sh', text);
      writeTree('.github/scripts/copia-del-controllo.sh', text);
      writeTree('.github/workflows/citazione.yml', `# ${text.split('\n').join('\n# ')}\n`);
      expectPassed(check(mode));
    });

    it('FON-006, FON-007: lo script stesso (<radice>/infra/scripts/check-ssh-options.sh) non si controlla', () => {
      appendFileSync(join(tree, SELF), FORBIDDEN.map((form) => `# ${form.line}`).join('\n'));
      expectPassed(check(mode));
    });

    it('FON-006, FON-007: si salta solo quel percorso: un file con lo stesso nome in un’altra cartella si controlla', () => {
      writeTree('.github/scripts/check-ssh-options.sh', 'ssh -o StrictHostKeyChecking=no h\n');
      writeTree('infra/scripts/sotto/check-ssh-options.sh', textWith(2, 'ssh-keyscan h'));
      expectFailed(check(mode), [
        `.github/scripts/check-ssh-options.sh:1: ${STRICT_NO}`,
        `infra/scripts/sotto/check-ssh-options.sh:2: ${KEYSCAN}`,
      ]);
    });

    it('FON-006, FON-007: le forme vietate nei file fuori da .github/ e da infra/scripts/ non contano', () => {
      for (const rel of OUTSIDE) writeTree(rel, textWith(2, FORBIDDEN.map((form) => form.line).join(' ; ')));
      writeTree('.github/scripts/dentro.sh', textWith(4, 'ssh -o StrictHostKeyChecking=no h'));
      expectFailed(check(mode), [`.github/scripts/dentro.sh:4: ${STRICT_NO}`]);
    });

    it('FON-006, FON-007: segnala ogni forma di ogni file, con la riga giusta: sottocartelle, nomi con spazi, righe CRLF, ultima riga senza a capo, più forme sulla stessa riga', () => {
      writeTree('.github/dependabot.yml', textWith(2, '# ssh -o StrictHostKeyChecking=no'));
      writeTree('.github/ISSUE_TEMPLATE/segnalazione.md', textWith(4, 'Usa ssh-keyscan per leggere la chiave'));
      writeTree(
        '.github/workflows/con spazi nel nome.yml',
        textWith(2, '  run: ssh -o UserKnownHostsFile=/dev/null h'),
      );
      writeTree('infra/scripts/sotto/cartella/profonda.sh', 'ssh -o StrictHostKeyChecking=accept-new h\n');
      writeTree('infra/scripts/crlf.sh', 'uno\r\ndue\r\nssh -o StrictHostKeyChecking=no h\r\nquattro\r\n');
      writeTree('infra/scripts/senza-a-capo.sh', 'uno\ndue\nssh -o StrictHostKeyChecking=off');
      writeTree(
        'infra/scripts/tre-forme.sh',
        textWith(6, 'ssh-keyscan h >> kh && ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null h'),
      );
      expectFailed(check(mode), [
        `.github/dependabot.yml:2: ${STRICT_NO}`,
        `.github/ISSUE_TEMPLATE/segnalazione.md:4: ${KEYSCAN}`,
        `.github/workflows/con spazi nel nome.yml:2: ${DEV_NULL}`,
        `infra/scripts/sotto/cartella/profonda.sh:1: ${STRICT_ACCEPT_NEW}`,
        `infra/scripts/crlf.sh:3: ${STRICT_NO}`,
        `infra/scripts/senza-a-capo.sh:3: ${STRICT_OFF}`,
        `infra/scripts/tre-forme.sh:6: ${KEYSCAN}`,
        `infra/scripts/tre-forme.sh:6: ${STRICT_NO}`,
        `infra/scripts/tre-forme.sh:6: ${DEV_NULL}`,
      ]);
    });

    it('FON-006, FON-007: i file binari (con un byte nullo) si saltano; un file di testo con lettere accentate, in UTF-8 o Latin-1, si legge', () => {
      const forms = Buffer.from('ssh -o StrictHostKeyChecking=no h\nssh-keyscan h\n');
      writeTree('.github/workflows/immagine.bin', Buffer.concat([Buffer.from([0x89, 0x50, 0x00, 0x0a]), forms]));
      writeTree('infra/scripts/programma', Buffer.concat([forms, Buffer.from([0x00, 0x01, 0x02])]));
      writeTree(
        'infra/scripts/accenti.sh',
        Buffer.concat([
          Buffer.from('# perché è così: caffè\n', 'utf8'),
          Buffer.from([0x23, 0x20, 0x70, 0x65, 0x72, 0x63, 0x68, 0xe8, 0x0a]),
          Buffer.from('ssh-keyscan h\n'),
        ]),
      );
      expectFailed(check(mode), [`infra/scripts/accenti.sh:3: ${KEYSCAN}`]);
    });

    it('FON-006, FON-007: un FIFO e un collegamento simbolico verso un FIFO si saltano senza errori e senza fermarsi', () => {
      execFileSync(MKFIFO, [join(tree, '.github/workflows/tubo')]);
      execFileSync(MKFIFO, [join(tree, 'infra/scripts/tubo')]);
      symlinkSync('../workflows/tubo', join(tree, '.github/scripts/verso-il-tubo'));
      writeTree('infra/scripts/dopo.sh', textWith(2, 'ssh -o UserKnownHostsFile=/dev/null h'));
      const run = check(mode);
      expectFailed(run, [`infra/scripts/dopo.sh:2: ${DEV_NULL}`]);
      expect(run.stderr).toBe('');
    });

    it.skipIf(process.getuid?.() === 0)(
      'FON-006, FON-007: un file normale che non si legge fa fallire il controllo, e lo nomina',
      () => {
        chmodSync(writeTree('.github/workflows/chiuso.yml', 'name: chiuso\n'), 0o000);
        expectFailed(check(mode), ['.github/workflows/chiuso.yml: file non leggibile']);
      },
    );

    it('FON-006, FON-007: con GITHUB_ACTIONS=true aggiunge l’annotazione ::error con file e riga per ogni problema', () => {
      for (const place of PLACES) writeTree(place.rel, textWith(place.number, `ssh-keyscan h # ${WHOLE_LINE}`));
      writeTree('.github/scripts/nome,con:segni%.sh', 'ssh -o StrictHostKeyChecking=no h\n');
      const run = check(mode, { GITHUB_ACTIONS: 'true' });
      expectFailed(run, [
        ...PLACES.map((place) => `${place.rel}:${place.number}: ${KEYSCAN}`),
        `.github/scripts/nome,con:segni%.sh:1: ${STRICT_NO}`,
      ]);
      expect([...annotations(run)].sort()).toEqual(
        [
          ...PLACES.map((place) => `::error file=${place.rel},line=${place.number}::${KEYSCAN}`),
          `::error file=.github/scripts/nome%2Ccon%3Asegni%25.sh,line=1::${STRICT_NO}`,
        ].sort(),
      );
    });

    it.skipIf(process.getuid?.() === 0)(
      'FON-006, FON-007: con GITHUB_ACTIONS=true un file che non si legge ha l’annotazione ::error senza riga',
      () => {
        chmodSync(writeTree('infra/scripts/chiuso.sh', 'true\n'), 0o000);
        const run = check(mode, { GITHUB_ACTIONS: 'true' });
        expectFailed(run, ['infra/scripts/chiuso.sh: file non leggibile']);
        expect(annotations(run)).toEqual(['::error file=infra/scripts/chiuso.sh::file non leggibile']);
      },
    );

    it.each(['false', '1', 'TRUE'])(
      'FON-006, FON-007: con GITHUB_ACTIONS=%s nessuna annotazione, solo le righe dei problemi',
      (value) => {
        writeTree('.github/workflows/rilascio.yml', textWith(3, 'ssh -o StrictHostKeyChecking=no h'));
        const run = check(mode, { GITHUB_ACTIONS: value });
        expectFailed(run, [`.github/workflows/rilascio.yml:3: ${STRICT_NO}`]);
        expect(annotations(run)).toEqual([]);
      },
    );
  });

  describe('uso', () => {
    it('FON-006, FON-007: con una radice che non esiste termina con 2 e la nomina, senza controllare nulla', () => {
      const missing = join(root, 'non-esiste');
      const run = runBash([SCRIPT, missing]);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain(missing);
      expect(run.stdout).toBe('');
    });

    it('FON-006, FON-007: con una radice che è un file termina con 2', () => {
      const file = writeTree('un-file', 'testo\n');
      const run = runBash([SCRIPT, file]);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain(file);
      expect(run.stdout).toBe('');
    });

    it('FON-006, FON-007: con due argomenti termina con 2', () => {
      const run = runBash([SCRIPT, tree, tree]);
      expect(run.status).toBe(2);
      expect(run.stderr).toMatch(/^uso: /m);
      expect(run.stdout).toBe('');
    });
  });
});

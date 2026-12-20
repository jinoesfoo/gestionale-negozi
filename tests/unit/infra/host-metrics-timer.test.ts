import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Il servizio e il timer delle metriche dell'host, su tutti e due i server (08, riga di OPS-T04 e note del piano,
// «Metriche dell'host»; OPS-010, il controllo del disco):
// - infra/systemd/host-metrics.service: [Unit] con una Description; [Service] con Type=oneshot,
//   ExecStart=/usr/bin/bash /srv/app/infra/scripts/host-metrics.sh, SyslogIdentifier=host-metrics e un TimeoutStartSec
//   sopra i 240 secondi dell'attesa del blocco di dc (host-metrics.sh); nessuna [Install], perché lo avvia solo il timer;
// - infra/systemd/host-metrics.timer: OnCalendar=*:0/5 (ogni 5 minuti, ai minuti multipli di 5),
//   Unit=host-metrics.service, Persistent=false (una rilevazione saltata non si recupera: la segnala
//   /api/health/deep, che vuole una rilevazione di al più 60 minuti), WantedBy=timers.target, una Description.
// I file si leggono come li legge systemd (systemd.syntax(7)), come in backup-mirror-timer.test.ts; il calendario e la
// durata si calcolano con `systemd-analyze` del computer. L'installazione sui server sta nella lista di controllo
// docs/verifiche/ops-t04.md. In fase test i due file non esistono.

const ROOT = new URL('../../../', import.meta.url);
const SERVICE = 'infra/systemd/host-metrics.service';
const TIMER = 'infra/systemd/host-metrics.timer';
const CALENDAR = '*:0/5';
/** L'attesa massima del blocco di dc in host-metrics.sh, in secondi. */
const LOCK_WAIT_S = 240;

function read(path: string): string {
  const full = fileURLToPath(new URL(path, ROOT));
  expect(existsSync(full), `manca il file ${path}`).toBe(true);
  return readFileSync(full, 'utf8');
}

/** Un file di unità: sezione → chiave → valori nell'ordine del file. */
type Unit = Map<string, Map<string, string[]>>;

/** Sezioni e chiavi come le legge systemd: righe continuate con `\`, commenti `#` e `;`, spazi ai lati di `=`. */
function parseUnit(text: string): Unit {
  const unit: Unit = new Map();
  const add = (section: string, key: string, value: string) => {
    const keys = unit.get(section) ?? new Map<string, string[]>();
    keys.set(key, [...(keys.get(key) ?? []), value]);
    unit.set(section, keys);
  };
  let section = '';
  let pending = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#') || line.startsWith(';')) continue;
    if (line.endsWith('\\')) {
      pending += `${line.slice(0, -1)} `;
      continue;
    }
    const full = `${pending}${line}`.trim();
    pending = '';
    if (full === '') continue;
    const header = /^\[([^\]]+)\]$/.exec(full);
    if (header?.[1] !== undefined) {
      section = header[1];
      if (!unit.has(section)) unit.set(section, new Map());
      continue;
    }
    const equals = full.indexOf('=');
    if (section === '' || equals <= 0) add('', '', full);
    else add(section, full.slice(0, equals).trim(), full.slice(equals + 1).trim());
  }
  return unit;
}

/** La chiave c'è una volta sola, con il valore atteso (o con un valore qualsiasi non vuoto). */
function keyProblems(unit: Unit, section: string, key: string, expected?: string): string[] {
  const found = unit.get(section)?.get(key) ?? [];
  const ok = found.length === 1 && (expected === undefined ? found[0] !== '' : found[0] === expected);
  return ok ? [] : [`[${section}] ${key}: atteso ${expected ?? 'un valore'}, trovati ${JSON.stringify(found)}`];
}

function malformedProblems(unit: Unit): string[] {
  const lines = unit.get('')?.get('') ?? [];
  return lines.length === 0 ? [] : [`righe fuori da una sezione o senza «=»: ${JSON.stringify(lines)}`];
}

// --- systemd-analyze ---------------------------------------------------------------------------------------------------

const ANALYZE_ENV: Record<string, string> = { PATH: '/usr/bin:/bin', TZ: 'UTC', LC_ALL: 'C' };

function analyze(args: string[]): string {
  const result = spawnSync('systemd-analyze', args, {
    // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
    env: ANALYZE_ENV as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: 15_000,
  });
  if (result.error) throw result.error;
  expect(result.status, `systemd-analyze ${args.join(' ')}: ${result.stderr}`).toBe(0);
  return result.stdout;
}

/** Le prossime `iterations` scadenze di un calendario dopo `base`, come le scrive systemd-analyze (in UTC). */
function elapses(calendar: string, base: string, iterations: number): string[] {
  return analyze(['calendar', `--iterations=${iterations}`, `--base-time=${base}`, calendar])
    .split('\n')
    .flatMap((line) => {
      const match = /^\s*(?:Next elapse|Iteration #\d+):\s+(.*\S)\s*$/.exec(line);
      return match?.[1] === undefined ? [] : [match[1]];
    });
}

/** Una durata di systemd («6min», «300s», «5min 30s») in secondi, letta da `systemd-analyze timespan`. */
function timespanSeconds(value: string): number {
  // Con LC_ALL=C la riga dei microsecondi è «us:», con un ambiente UTF-8 «μs:».
  const match = /^\s*(?:μs|us):\s*(\d+)\s*$/m.exec(analyze(['timespan', value]));
  if (match?.[1] === undefined) throw new Error(`durata non riconosciuta da systemd-analyze: ${value}`);
  return Number(match[1]) / 1_000_000;
}

// --- Test ------------------------------------------------------------------------------------------------------------

describe('servizio delle metriche dell’host (infra/systemd/host-metrics.service)', () => {
  it('OPS-010: oneshot che lancia /usr/bin/bash /srv/app/infra/scripts/host-metrics.sh, con una Description, SyslogIdentifier=host-metrics e senza [Install] (lo avvia solo il timer)', () => {
    const unit = parseUnit(read(SERVICE));
    expect([
      ...malformedProblems(unit),
      ...keyProblems(unit, 'Unit', 'Description'),
      ...keyProblems(unit, 'Service', 'Type', 'oneshot'),
      ...keyProblems(unit, 'Service', 'ExecStart', '/usr/bin/bash /srv/app/infra/scripts/host-metrics.sh'),
      ...keyProblems(unit, 'Service', 'SyslogIdentifier', 'host-metrics'),
      ...(unit.has('Install') ? ['[Install] non previsto: il servizio lo avvia solo il timer'] : []),
    ]).toEqual([]);
  });

  it(`OPS-010: TimeoutStartSec c'è una volta sola e supera i ${LOCK_WAIT_S} secondi dell'attesa del blocco di dc`, () => {
    const unit = parseUnit(read(SERVICE));
    expect(keyProblems(unit, 'Service', 'TimeoutStartSec')).toEqual([]);
    const value = unit.get('Service')?.get('TimeoutStartSec')?.[0] ?? '';
    expect(timespanSeconds(value)).toBeGreaterThan(LOCK_WAIT_S);
  });
});

describe('timer delle metriche dell’host (infra/systemd/host-metrics.timer)', () => {
  it('OPS-010: OnCalendar=*:0/5, Unit=host-metrics.service, Persistent=false, WantedBy=timers.target, una Description e nessun RandomizedDelaySec', () => {
    const unit = parseUnit(read(TIMER));
    const delayed = [...unit].filter(([, keys]) => keys.has('RandomizedDelaySec')).map(([name]) => `[${name}]`);
    expect([
      ...malformedProblems(unit),
      ...keyProblems(unit, 'Unit', 'Description'),
      ...keyProblems(unit, 'Timer', 'OnCalendar', CALENDAR),
      ...keyProblems(unit, 'Timer', 'Unit', 'host-metrics.service'),
      ...keyProblems(unit, 'Timer', 'Persistent', 'false'),
      ...keyProblems(unit, 'Install', 'WantedBy', 'timers.target'),
      ...(delayed.length > 0 ? [`RandomizedDelaySec non previsto: ${delayed.join(', ')}`] : []),
    ]).toEqual([]);
  });

  it('OPS-010: il calendario del timer scatta ogni 5 minuti, ai minuti multipli di 5, anche attraverso il passaggio all’ora legale', () => {
    const found = parseUnit(read(TIMER)).get('Timer')?.get('OnCalendar') ?? [];
    expect(found, `${TIMER}: una sola riga OnCalendar in [Timer]`).toHaveLength(1);
    expect(elapses(found[0] ?? '', '2027-03-28 00:52:00 UTC', 5)).toEqual([
      'Sun 2027-03-28 00:55:00 UTC',
      'Sun 2027-03-28 01:00:00 UTC',
      'Sun 2027-03-28 01:05:00 UTC',
      'Sun 2027-03-28 01:10:00 UTC',
      'Sun 2027-03-28 01:15:00 UTC',
    ]);
  });

  it('OPS-010: lo strumento: systemd-analyze calcola il calendario della specifica e la durata dei 4 minuti', () => {
    expect(elapses(CALENDAR, '2027-01-01 10:03:00 UTC', 2)).toEqual([
      'Fri 2027-01-01 10:05:00 UTC',
      'Fri 2027-01-01 10:10:00 UTC',
    ]);
    expect(timespanSeconds('4min')).toBe(240);
  });
});

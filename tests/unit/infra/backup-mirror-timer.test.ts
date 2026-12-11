import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Il servizio e il timer della copia specchio, solo sul server di test (08 OPS-008, «alle 5:30 Europe/Rome, dopo il
// backup»; §pgBackRest, «Copia specchio»; OPS-T01b, note del piano, «Timer»):
// - infra/systemd/backup-mirror.service: [Unit] con una Description; [Service] con Type=oneshot,
//   ExecStart=/usr/bin/bash /srv/app/infra/scripts/backup-mirror.sh, TimeoutStartSec=4h (sopra le 3 ore del timeout di
//   rclone più i 20 minuti di attesa del blocco: lo script registra anche una copia interrotta) e
//   SyslogIdentifier=backup-mirror; nessuna [Install], perché lo avvia solo il timer;
// - infra/systemd/backup-mirror.timer: OnCalendar=*-*-* 05:30:00 Europe/Rome, Unit=backup-mirror.service,
//   Persistent=false (una copia saltata la segnala /api/health/deep, OPS-010), WantedBy=timers.target, una Description,
//   nessun RandomizedDelaySec.
// I file si leggono come li legge systemd (systemd.syntax(7)), come in backup-timers.test.ts, e il calendario si
// calcola con `systemd-analyze calendar` del computer (TZ=UTC) attorno ai due cambi dell'ora del 2027: le 5:30 stanno
// fuori dall'ora che manca o si ripete, quindi il timer scatta una volta ogni notte alle 5:30 di Roma. L'installazione
// sul server di test sta nella lista di controllo docs/verifiche/ops-t01b.md.

const ROOT = new URL('../../../', import.meta.url);
const SERVICE = 'infra/systemd/backup-mirror.service';
const TIMER = 'infra/systemd/backup-mirror.timer';
const CALENDAR = '*-*-* 05:30:00 Europe/Rome';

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

// --- Calendario ------------------------------------------------------------------------------------------------------

const ANALYZE_ENV: Record<string, string> = { PATH: '/usr/bin:/bin', TZ: 'UTC', LC_ALL: 'C' };

/** Le prossime `iterations` scadenze di un calendario dopo `base`, come le scrive systemd-analyze (in UTC). */
function elapses(calendar: string, base: string, iterations: number): string[] {
  const result = spawnSync(
    'systemd-analyze',
    ['calendar', `--iterations=${iterations}`, `--base-time=${base}`, calendar],
    {
      // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
      env: ANALYZE_ENV as NodeJS.ProcessEnv,
      encoding: 'utf8',
      timeout: 15_000,
    },
  );
  if (result.error) throw result.error;
  expect(result.status, `systemd-analyze calendar '${calendar}': ${result.stderr}`).toBe(0);
  return result.stdout.split('\n').flatMap((line) => {
    const match = /^\s*(?:Next elapse|Iteration #\d+):\s+(.*\S)\s*$/.exec(line);
    return match?.[1] === undefined ? [] : [match[1]];
  });
}

/** Un istante scritto da systemd-analyze («Sun 2027-03-28 03:30:00 UTC»), in millisecondi. */
function parseElapse(text: string): number {
  const match = /^[A-Z][a-z]{2} (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) UTC$/.exec(text);
  if (match === null) throw new Error(`istante non riconosciuto: ${text}`);
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  return Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1, hour ?? 0, minute ?? 0, second ?? 0);
}

const ROME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Rome',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Data (AAAA-MM-GG) e ora (HH:MM) di Roma di un istante. */
function inRome(ms: number): { date: string; time: string } {
  const parts = new Map(ROME.formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.get(type) ?? '?';
  return { date: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}` };
}

/** Le date (AAAA-MM-GG) di `count` giorni di fila, a partire da `firstDate`. */
function nightsAfter(firstDate: string, count: number): string[] {
  const [year, month, day] = firstDate.split('-').map(Number);
  return Array.from({ length: count }, (_, offset) =>
    new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (day ?? 1) + offset)).toISOString().slice(0, 10),
  );
}

// --- Test ------------------------------------------------------------------------------------------------------------

describe('servizio della copia specchio (infra/systemd/backup-mirror.service)', () => {
  it('OPS-008: oneshot che lancia /usr/bin/bash /srv/app/infra/scripts/backup-mirror.sh, con una Description, SyslogIdentifier=backup-mirror e senza [Install] (lo avvia solo il timer)', () => {
    const unit = parseUnit(read(SERVICE));
    expect([
      ...malformedProblems(unit),
      ...keyProblems(unit, 'Unit', 'Description'),
      ...keyProblems(unit, 'Service', 'Type', 'oneshot'),
      ...keyProblems(unit, 'Service', 'ExecStart', '/usr/bin/bash /srv/app/infra/scripts/backup-mirror.sh'),
      ...keyProblems(unit, 'Service', 'SyslogIdentifier', 'backup-mirror'),
      ...(unit.has('Install') ? ['[Install] non previsto: il servizio lo avvia solo il timer'] : []),
    ]).toEqual([]);
  });

  it('OPS-008: TimeoutStartSec=4h, sopra le 3 ore del timeout di rclone e i 20 minuti di attesa del blocco: backup-mirror.sh registra anche una copia interrotta', () => {
    expect(keyProblems(parseUnit(read(SERVICE)), 'Service', 'TimeoutStartSec', '4h')).toEqual([]);
  });
});

describe('timer della copia specchio (infra/systemd/backup-mirror.timer)', () => {
  it('OPS-008: OnCalendar alle 5:30 di Roma, Unit=backup-mirror.service, Persistent=false, WantedBy=timers.target, una Description e nessun RandomizedDelaySec', () => {
    const unit = parseUnit(read(TIMER));
    const delayed = [...unit].filter(([, keys]) => keys.has('RandomizedDelaySec')).map(([name]) => `[${name}]`);
    expect([
      ...malformedProblems(unit),
      ...keyProblems(unit, 'Unit', 'Description'),
      ...keyProblems(unit, 'Timer', 'OnCalendar', CALENDAR),
      ...keyProblems(unit, 'Timer', 'Unit', 'backup-mirror.service'),
      ...keyProblems(unit, 'Timer', 'Persistent', 'false'),
      ...keyProblems(unit, 'Install', 'WantedBy', 'timers.target'),
      ...(delayed.length > 0 ? [`RandomizedDelaySec non previsto: ${delayed.join(', ')}`] : []),
    ]).toEqual([]);
  });

  it.each([
    ['2027-03-20 12:00:00 UTC', '2027-03-21', 'il passaggio all’ora legale (28/03/2027)'],
    ['2027-10-20 12:00:00 UTC', '2027-10-21', 'il ritorno all’ora solare (31/10/2027)'],
  ])(
    'OPS-008: dal %s le prime 14 scadenze sono una per notte, alle 5:30 di Roma, attraverso %s',
    (base, firstNight) => {
      const found = elapses(unitCalendar() ?? '', base, 14);
      expect(found.map((text) => inRome(parseElapse(text)))).toEqual(
        nightsAfter(firstNight, 14).map((date) => ({ date, time: '05:30' })),
      );
    },
  );

  it('OPS-008: lo strumento: systemd-analyze calcola il calendario della specifica nella notte del passaggio all’ora legale (03:30 UTC, 5:30 di Roma)', () => {
    expect(elapses(CALENDAR, '2027-03-27 12:00:00 UTC', 2)).toEqual([
      'Sun 2027-03-28 03:30:00 UTC',
      'Mon 2027-03-29 03:30:00 UTC',
    ]);
  });
});

/** Il calendario scritto nel file del timer: una sola riga OnCalendar in [Timer]. */
function unitCalendar(): string | undefined {
  const found = parseUnit(read(TIMER)).get('Timer')?.get('OnCalendar') ?? [];
  expect(found, `${TIMER}: una sola riga OnCalendar in [Timer]`).toHaveLength(1);
  return found[0];
}

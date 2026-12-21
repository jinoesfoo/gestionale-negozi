import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SystemView } from '@/app/x-admin/(pannello)/sistema/system-view';
import type { CertificateStatus, SystemStatus } from '@/server/admin/system-status';
import type { BackupRun, OpsStatus, RunGroup } from '@/server/db/ops-status';

// La vista della pagina Sistema, src/app/x-admin/(pannello)/sistema/system-view.tsx (07 ADM-009 e §Letture; ADM-T07,
// nota (5) del piano), disegnata con dati simulati. Contratto della fase test:
// - un <main> con <h1>Sistema</h1>, poi una <section> per voce, ognuna con il suo <h2>, in questo ordine: «Versione»,
//   «Backup», «Prova di ripristino», «Errori recenti» (solo con il link a Sentry), «Code dei lavori», «Certificati»,
//   «Copia specchio», «Verifica dello specchio», «Disco e memoria»;
// - le date come gg/mm/aaaa hh:mm nel fuso Europe/Rome;
// - per backup, prova di ripristino, copia specchio e verifica: l'ultima esecuzione con data, «riuscita» o «non
//   riuscita», durata («durata 2 min 5 s», «durata 45 s», «durata 1 h 2 min») e dimensione se c'è («dimensione 1,5 GB»,
//   unità decimali), il messaggio se c'è; per il backup anche il tipo («completo» o «differenziale»); se l'ultima non è
//   riuscita, «Ultima riuscita: <data>» oppure «Nessuna esecuzione riuscita»; senza righe «Nessuna esecuzione
//   registrata»;
// - le code in una tabella con le colonne Coda, In attesa, Attive, Fallite, e la riga «Lavori falliti nell'ultima ora:»;
// - i certificati in un elenco, un <li> per ciascuno, che comincia con il nome («{{DOMINIO}}» o «*.{{DOMINIO}}»), con la
//   data e i giorni rimasti («fra 30 giorni», «fra 1 giorno», «fra meno di un giorno», «scaduto»), oppure «non
//   raggiungibile»; quello che scade prima ha «scade per prima», solo se tutte e due le date sono note (a pari data
//   tutti e due);
// - il link a Sentry solo se sentryProjectUrl non è null; senza, la pagina non nomina Sentry;
// - una fonte non disponibile mostra «non disponibile» nella sua sola sezione: le righe operative valgono per backup,
//   prova di ripristino, copia specchio, verifica e disco e memoria.

const NOW = new Date('2026-12-06T10:00:00Z');
const DOMAIN = 'negozi-prova.test';
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const SENTRY_URL = 'https://sentry.example/organizations/prova/projects/app/';

function run(overrides: Partial<BackupRun> & Pick<BackupRun, 'kind'>): BackupRun {
  return {
    id: '0193a1b2-0000-7000-8000-000000000001',
    startedAt: new Date('2026-12-05T02:00:00Z'),
    finishedAt: new Date('2026-12-05T02:02:05Z'),
    ok: true,
    sizeBytes: null,
    message: null,
    ...overrides,
  };
}

const BACKUP_OK: RunGroup = {
  latest: run({ kind: 'full', sizeBytes: 1_500_000_000 }),
  lastSuccessAt: new Date('2026-12-05T02:02:05Z'),
};

function ops(overrides: Partial<OpsStatus> = {}): OpsStatus {
  return {
    backup: BACKUP_OK,
    // Una data estiva: in Europe/Rome è UTC+2.
    restoreTest: {
      latest: run({
        kind: 'restore_test',
        startedAt: new Date('2026-07-01T01:00:00Z'),
        finishedAt: new Date('2026-07-01T01:30:00Z'),
      }),
      lastSuccessAt: new Date('2026-07-01T01:30:00Z'),
    },
    mirror: {
      latest: run({
        kind: 'mirror',
        ok: false,
        startedAt: new Date('2026-12-06T04:30:00Z'),
        finishedAt: new Date('2026-12-06T04:31:00Z'),
        message: 'rclone: tempo scaduto',
      }),
      lastSuccessAt: new Date('2026-12-05T04:32:00Z'),
    },
    mirrorCheck: { latest: null, lastSuccessAt: null },
    hostMetric: { recordedAt: new Date('2026-12-06T09:55:00Z'), diskUsedPct: 42, memUsedPct: 63 },
    ...overrides,
  };
}

function certificate(kind: 'root' | 'wildcard', expiresAt: Date | null): CertificateStatus {
  return {
    name: kind === 'root' ? DOMAIN : `*.${DOMAIN}`,
    sni: kind === 'root' ? DOMAIN : `app.${DOMAIN}`,
    expiresAt: expiresAt === null ? { available: false } : { available: true, value: expiresAt },
  };
}

function status(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    now: NOW,
    version: 'v2026.12.1',
    ops: { available: true, value: ops() },
    queues: {
      available: true,
      value: [
        { name: 'billing.sync', queued: 0, active: 0, failed: 0 },
        { name: 'email.send', queued: 3, active: 1, failed: 2 },
      ],
    },
    failedJobs: { available: true, value: 4 },
    sentryProjectUrl: null,
    certificates: {
      root: certificate('root', new Date('2027-01-05T12:00:00Z')),
      wildcard: certificate('wildcard', new Date('2027-02-04T12:00:00Z')),
    },
    ...overrides,
  };
}

function render(value: SystemStatus): string {
  return renderToStaticMarkup(createElement(SystemView, { status: value }));
}

function decode(value: string): string {
  return value
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Il testo di un pezzo di HTML: senza marcatori, con gli spazi ridotti a uno e senza spazi prima della punteggiatura. */
function textOf(fragment: string): string {
  return decode(fragment.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.:;)])/g, '$1')
    .replace(/\(\s+/g, '(')
    .trim();
}

function headings(html: string): string[] {
  return [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((match) => textOf(match[1]!));
}

/** L'HTML della sezione con il titolo dato: dal suo <h2> al successivo. */
function section(html: string, heading: string): string {
  const found = html.split(/(?=<h2[\s>])/).find((part) => {
    const title = /^<h2[^>]*>([\s\S]*?)<\/h2>/.exec(part);
    return title !== null && textOf(title[1]!) === heading;
  });
  expect(found, `sezione «${heading}»`).toBeDefined();
  return found!;
}

function sectionText(html: string, heading: string): string {
  return textOf(section(html, heading));
}

/** Le righe di una tabella: il testo di ogni cella. */
function tableRows(fragment: string): string[][] {
  return [...fragment.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((row) =>
    [...row[1]!.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((cell) => textOf(cell[1]!)),
  );
}

/** Le voci dell'elenco dei certificati: radice e jolly, dal nome con cui cominciano. */
function certificateItems(html: string): { root: string; wildcard: string } {
  const items = [...section(html, 'Certificati').matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((match) =>
    textOf(match[1]!),
  );
  expect(items).toHaveLength(2);
  const wildcard = items.find((item) => item.startsWith(`*.${DOMAIN}`));
  const root = items.find((item) => item.startsWith(DOMAIN));
  expect(root, 'voce della radice').toBeDefined();
  expect(wildcard, 'voce del jolly').toBeDefined();
  return { root: root!, wildcard: wildcard! };
}

const ALL_HEADINGS = [
  'Versione',
  'Backup',
  'Prova di ripristino',
  'Code dei lavori',
  'Certificati',
  'Copia specchio',
  'Verifica dello specchio',
  'Disco e memoria',
];

const OPS_SECTIONS = ['Backup', 'Prova di ripristino', 'Copia specchio', 'Verifica dello specchio', 'Disco e memoria'];

describe('SystemView (src/app/x-admin/(pannello)/sistema/system-view.tsx)', () => {
  it('ADM-009: mostra il titolo «Sistema» e le sezioni nell’ordine, con la versione in esecuzione', () => {
    const html = render(status());
    expect(html).toMatch(/<main[\s>][\s\S]*<h1[^>]*>Sistema<\/h1>[\s\S]*<\/main>/);
    expect(html.match(/<section[\s>]/g)).toHaveLength(ALL_HEADINGS.length);
    expect(headings(html)).toEqual(ALL_HEADINGS);
    expect(sectionText(html, 'Versione')).toContain('v2026.12.1');
  });

  it('ADM-009 OPS-003 OPS-004 OPS-008: backup, prova di ripristino, copia specchio e verifica mostrano data (gg/mm/aaaa hh:mm, Europe/Rome), esito, durata, dimensione e messaggio dell’ultima esecuzione, e l’ultima riuscita quando l’ultima non lo è', () => {
    const html = render(status());

    const backup = sectionText(html, 'Backup');
    expect(backup).toContain('05/12/2026 03:02');
    expect(backup).toMatch(/\briuscita\b/);
    expect(backup).not.toContain('non riuscita');
    expect(backup).toContain('completo');
    expect(backup).toMatch(/durata:? 2 min 5 s\b/);
    expect(backup).toMatch(/dimensione:? 1,5 GB\b/);
    expect(backup).not.toContain('Ultima riuscita');

    const restore = sectionText(html, 'Prova di ripristino');
    expect(restore).toContain('01/07/2026 03:30');
    expect(restore).toMatch(/\briuscita\b/);
    expect(restore).not.toContain('non riuscita');
    expect(restore).toMatch(/durata:? 30 min\b/);

    const mirror = sectionText(html, 'Copia specchio');
    expect(mirror).toContain('06/12/2026 05:31');
    expect(mirror).toContain('non riuscita');
    expect(mirror).toContain('rclone: tempo scaduto');
    expect(mirror).toMatch(/Ultima riuscita:? 05\/12\/2026 05:32/);

    expect(sectionText(html, 'Verifica dello specchio')).toContain('Nessuna esecuzione registrata');
  });

  it('ADM-009 OPS-003: tabella dei casi di un’esecuzione (tipo, esito, durata, dimensione, ultima riuscita)', () => {
    const cases: ReadonlyArray<{
      label: string;
      group: RunGroup;
      contains: readonly (string | RegExp)[];
      absent: readonly string[];
    }> = [
      {
        label: 'differenziale non riuscito, con messaggio e un riuscito prima',
        group: {
          latest: run({
            kind: 'diff',
            ok: false,
            startedAt: new Date('2026-12-06T02:00:00Z'),
            finishedAt: new Date('2026-12-06T02:00:45Z'),
            message: 'pgbackrest: errore 82',
          }),
          lastSuccessAt: new Date('2026-12-04T02:00:00Z'),
        },
        contains: [
          '06/12/2026 03:00',
          'non riuscita',
          'differenziale',
          'pgbackrest: errore 82',
          /durata:? 45 s\b/,
          /Ultima riuscita:? 04\/12\/2026 03:00/,
        ],
        absent: ['dimensione', 'Nessuna esecuzione riuscita'],
      },
      {
        label: 'non riuscito senza nessun riuscito',
        group: { latest: run({ kind: 'full', ok: false }), lastSuccessAt: null },
        contains: ['non riuscita', 'Nessuna esecuzione riuscita'],
        absent: ['Ultima riuscita'],
      },
      {
        label: 'riuscito lungo, con dimensione in MB',
        group: {
          latest: run({
            kind: 'full',
            startedAt: new Date('2026-12-05T01:00:00Z'),
            finishedAt: new Date('2026-12-05T02:02:05Z'),
            sizeBytes: 734_000_000,
          }),
          lastSuccessAt: new Date('2026-12-05T02:02:05Z'),
        },
        contains: [/durata:? 1 h 2 min\b/, /dimensione:? 734 MB\b/, 'completo'],
        absent: ['non riuscita', 'Ultima riuscita', 'Nessuna esecuzione'],
      },
      {
        label: 'dimensione piccola',
        group: { latest: run({ kind: 'diff', sizeBytes: 512 }), lastSuccessAt: new Date('2026-12-05T02:02:05Z') },
        contains: [/dimensione:? 512 B\b/, 'differenziale'],
        absent: ['non riuscita'],
      },
      {
        label: 'nessuna riga',
        group: { latest: null, lastSuccessAt: null },
        contains: ['Nessuna esecuzione registrata'],
        absent: ['riuscita', 'durata'],
      },
    ];
    for (const { label, group, contains, absent } of cases) {
      const backup = sectionText(render(status({ ops: { available: true, value: ops({ backup: group }) } })), 'Backup');
      for (const expected of contains) {
        if (typeof expected === 'string') expect(backup, label).toContain(expected);
        else expect(backup, label).toMatch(expected);
      }
      for (const unexpected of absent) expect(backup, label).not.toContain(unexpected);
    }
  });

  it('ADM-009: le code in una tabella con in attesa, attive e fallite, e i lavori falliti dell’ultima ora', () => {
    const html = render(status());
    const queues = section(html, 'Code dei lavori');
    expect(tableRows(queues)).toEqual([
      ['Coda', 'In attesa', 'Attive', 'Fallite'],
      ['billing.sync', '0', '0', '0'],
      ['email.send', '3', '1', '2'],
    ]);
    expect(textOf(queues)).toMatch(/Lavori falliti nell'ultima ora:? 4\b/);
  });

  it('ADM-009: senza sentryProjectUrl la pagina non mostra il link a Sentry né lo nomina; con un valore mostra «Errori recenti» con il link', () => {
    const without = render(status({ sentryProjectUrl: null }));
    expect(headings(without)).toEqual(ALL_HEADINGS);
    expect(without.toLowerCase()).not.toContain('sentry');

    const withLink = render(status({ sentryProjectUrl: SENTRY_URL }));
    expect(headings(withLink)).toEqual([
      'Versione',
      'Backup',
      'Prova di ripristino',
      'Errori recenti',
      'Code dei lavori',
      'Certificati',
      'Copia specchio',
      'Verifica dello specchio',
      'Disco e memoria',
    ]);
    const errors = section(withLink, 'Errori recenti');
    expect(errors).toMatch(new RegExp(`<a [^>]*href="${SENTRY_URL.replace(/[.?/]/g, '\\$&')}"`));
    expect(textOf(errors)).toContain('Sentry');
  });

  it('ADM-009 OPS-010: mostra le due scadenze con i giorni rimasti e mette in evidenza la più vicina, provata con la radice e con il jolly come più vicino', () => {
    const rootFirst = certificateItems(render(status()));
    expect(rootFirst.root).toContain(`${DOMAIN}`);
    expect(rootFirst.root).toContain('05/01/2027 13:00');
    expect(rootFirst.root).toContain('fra 30 giorni');
    expect(rootFirst.root).toContain('scade per prima');
    expect(rootFirst.wildcard).toContain('04/02/2027 13:00');
    expect(rootFirst.wildcard).toContain('fra 60 giorni');
    expect(rootFirst.wildcard).not.toContain('scade per prima');

    const wildcardFirst = certificateItems(
      render(
        status({
          certificates: {
            root: certificate('root', new Date('2027-02-04T12:00:00Z')),
            wildcard: certificate('wildcard', new Date('2027-01-05T12:00:00Z')),
          },
        }),
      ),
    );
    expect(wildcardFirst.wildcard).toContain('05/01/2027 13:00');
    expect(wildcardFirst.wildcard).toContain('scade per prima');
    expect(wildcardFirst.root).toContain('04/02/2027 13:00');
    expect(wildcardFirst.root).not.toContain('scade per prima');
  });

  it('ADM-009 OPS-010: tabella dei casi dei certificati: non raggiungibile (nessuno in evidenza), pari data (tutti e due), giorni rimasti e scaduto', () => {
    const later = new Date('2027-02-04T12:00:00Z');
    const cases: ReadonlyArray<{
      label: string;
      root: Date | null;
      wildcard: Date | null;
      rootHas: readonly string[];
      wildcardHas: readonly string[];
      marked: { root: boolean; wildcard: boolean };
    }> = [
      {
        label: 'radice non raggiungibile',
        root: null,
        wildcard: later,
        rootHas: ['non raggiungibile'],
        wildcardHas: ['04/02/2027 13:00'],
        marked: { root: false, wildcard: false },
      },
      {
        label: 'jolly non raggiungibile',
        root: later,
        wildcard: null,
        rootHas: ['04/02/2027 13:00'],
        wildcardHas: ['non raggiungibile'],
        marked: { root: false, wildcard: false },
      },
      {
        label: 'tutti e due non raggiungibili',
        root: null,
        wildcard: null,
        rootHas: ['non raggiungibile'],
        wildcardHas: ['non raggiungibile'],
        marked: { root: false, wildcard: false },
      },
      {
        label: 'pari data',
        root: later,
        wildcard: later,
        rootHas: ['04/02/2027 13:00'],
        wildcardHas: ['04/02/2027 13:00'],
        marked: { root: true, wildcard: true },
      },
      {
        label: 'un giorno e mezzo, mezza giornata',
        root: new Date(NOW.getTime() + DAY_MS + 12 * HOUR_MS),
        wildcard: new Date(NOW.getTime() + 12 * HOUR_MS),
        rootHas: ['fra 1 giorno'],
        wildcardHas: ['fra meno di un giorno'],
        marked: { root: false, wildcard: true },
      },
      {
        label: 'scaduto',
        root: new Date(NOW.getTime() - HOUR_MS),
        wildcard: later,
        rootHas: ['scaduto'],
        wildcardHas: ['fra 60 giorni'],
        marked: { root: true, wildcard: false },
      },
    ];
    for (const { label, root, wildcard, rootHas, wildcardHas, marked } of cases) {
      const items = certificateItems(
        render(
          status({ certificates: { root: certificate('root', root), wildcard: certificate('wildcard', wildcard) } }),
        ),
      );
      for (const expected of rootHas) expect(items.root, `${label}: radice`).toContain(expected);
      for (const expected of wildcardHas) expect(items.wildcard, `${label}: jolly`).toContain(expected);
      expect(items.root.includes('scade per prima'), `${label}: radice in evidenza`).toBe(marked.root);
      expect(items.wildcard.includes('scade per prima'), `${label}: jolly in evidenza`).toBe(marked.wildcard);
      if (root !== null) expect(items.root, `${label}: radice`).not.toContain('non raggiungibile');
      if (wildcard !== null) expect(items.wildcard, `${label}: jolly`).not.toContain('non raggiungibile');
    }
  });

  it('ADM-009: mostra l’ultimo uso di disco e memoria con la data, oppure «Nessuna rilevazione»', () => {
    const metrics = sectionText(render(status()), 'Disco e memoria');
    expect(metrics).toMatch(/Disco:? 42 ?%/);
    expect(metrics).toMatch(/Memoria:? 63 ?%/);
    expect(metrics).toContain('06/12/2026 10:55');

    const empty = sectionText(
      render(status({ ops: { available: true, value: ops({ hostMetric: null }) } })),
      'Disco e memoria',
    );
    expect(empty).toContain('Nessuna rilevazione');
  });

  it('ADM-009: una fonte non disponibile mostra «non disponibile» nella sua sola sezione, e il resto della pagina c’è', () => {
    const opsDown = render(status({ ops: { available: false } }));
    expect(headings(opsDown)).toEqual(ALL_HEADINGS);
    for (const heading of OPS_SECTIONS) expect(sectionText(opsDown, heading), heading).toContain('non disponibile');
    for (const heading of ['Versione', 'Code dei lavori', 'Certificati']) {
      expect(sectionText(opsDown, heading), heading).not.toContain('non disponibile');
    }
    expect(tableRows(section(opsDown, 'Code dei lavori'))).toHaveLength(3);

    const queuesDown = render(status({ queues: { available: false } }));
    const queues = section(queuesDown, 'Code dei lavori');
    expect(textOf(queues)).toContain('non disponibile');
    expect(tableRows(queues)).toEqual([]);
    expect(textOf(queues)).toMatch(/Lavori falliti nell'ultima ora:? 4\b/);
    for (const heading of OPS_SECTIONS) {
      expect(sectionText(queuesDown, heading), heading).not.toContain('non disponibile');
    }

    const failedDown = render(status({ failedJobs: { available: false } }));
    const failed = section(failedDown, 'Code dei lavori');
    expect(textOf(failed)).toMatch(/Lavori falliti nell'ultima ora:? non disponibile/);
    expect(tableRows(failed)).toHaveLength(3);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadSystemStatus, type QueueCounts, type SystemStatusSources } from '@/server/admin/system-status';
import type { OpsStatus } from '@/server/db/ops-status';

// La raccolta dei dati della pagina Sistema, loadSystemStatus di src/server/admin/system-status.ts (07 ADM-009 e
// §Letture; ADM-T07, nota (5) del piano). Le fonti sono dipendenze sostituibili: qui sono tutte finte. La raccolta
// legge le fonti insieme, chiede le due scadenze con SNI {{DOMINIO}} (radice) e app.{{DOMINIO}} (jolly *.{{DOMINIO}}),
// tratta sentryProjectUrl assente, vuoto o di soli spazi come assente (null) e non fallisce mai: una fonte guasta,
// anche con un errore lanciato subito, diventa { available: false } nella sua sola sezione.

const NOW = new Date('2026-12-06T10:00:00Z');
const DOMAIN = 'negozi-prova.test';

const OPS: OpsStatus = {
  backup: {
    latest: {
      id: '0193a1b2-0000-7000-8000-000000000001',
      kind: 'full',
      startedAt: new Date('2026-12-05T02:00:00Z'),
      finishedAt: new Date('2026-12-05T02:02:05Z'),
      ok: true,
      sizeBytes: 1_500_000_000,
      message: null,
    },
    lastSuccessAt: new Date('2026-12-05T02:02:05Z'),
  },
  restoreTest: { latest: null, lastSuccessAt: null },
  mirror: { latest: null, lastSuccessAt: null },
  mirrorCheck: { latest: null, lastSuccessAt: null },
  hostMetric: { recordedAt: new Date('2026-12-06T09:55:00Z'), diskUsedPct: 42, memUsedPct: 63 },
};

const QUEUE_COUNTS: readonly QueueCounts[] = [
  { name: 'billing.sync', queued: 0, active: 0, failed: 0 },
  { name: 'email.send', queued: 3, active: 1, failed: 2 },
];

const ROOT_EXPIRY = new Date('2027-01-05T12:00:00Z');
const WILDCARD_EXPIRY = new Date('2027-02-04T12:00:00Z');

/** Fonti finte che rispondono tutte; `overrides` sostituisce quelle della prova. */
function sources(overrides: Partial<SystemStatusSources> = {}): SystemStatusSources {
  return {
    now: () => NOW,
    version: () => 'v2026.12.1',
    domain: () => DOMAIN,
    sentryProjectUrl: () => undefined,
    readOps: vi.fn(async () => OPS),
    readQueues: vi.fn(async () => QUEUE_COUNTS),
    countFailedJobs: vi.fn(async () => 4),
    certificateExpiry: vi.fn(async (sni: string) => (sni === DOMAIN ? ROOT_EXPIRY : WILDCARD_EXPIRY)),
    ...overrides,
  };
}

const FAILURE = new Error('fonte guasta (prova)');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('loadSystemStatus (src/server/admin/system-status.ts)', () => {
  it('ADM-009: raccoglie versione, righe operative, code, lavori falliti dell’ultima ora, link a Sentry e le due scadenze, con SNI {{DOMINIO}} per la radice e app.{{DOMINIO}} per il jolly', async () => {
    const used = sources({ sentryProjectUrl: () => 'https://sentry.example/organizations/prova/projects/app/' });
    const status = await loadSystemStatus(used);
    expect(status).toEqual({
      now: NOW,
      version: 'v2026.12.1',
      ops: { available: true, value: OPS },
      queues: { available: true, value: QUEUE_COUNTS },
      failedJobs: { available: true, value: 4 },
      sentryProjectUrl: 'https://sentry.example/organizations/prova/projects/app/',
      certificates: {
        root: { name: DOMAIN, sni: DOMAIN, expiresAt: { available: true, value: ROOT_EXPIRY } },
        wildcard: { name: `*.${DOMAIN}`, sni: `app.${DOMAIN}`, expiresAt: { available: true, value: WILDCARD_EXPIRY } },
      },
    });
    expect(used.certificateExpiry).toHaveBeenCalledTimes(2);
    expect(
      vi
        .mocked(used.certificateExpiry)
        .mock.calls.map(([sni]) => sni)
        .sort(),
    ).toEqual([DOMAIN, `app.${DOMAIN}`].sort());
    expect(used.readOps).toHaveBeenCalledTimes(1);
    expect(used.readQueues).toHaveBeenCalledTimes(1);
    expect(used.countFailedJobs).toHaveBeenCalledTimes(1);
  });

  it('ADM-009: sentryProjectUrl assente, vuoto o di soli spazi vale come assente (null); con un valore resta quel valore', async () => {
    const cases: ReadonlyArray<{ label: string; value: string | undefined; expected: string | null }> = [
      { label: 'assente', value: undefined, expected: null },
      { label: 'vuoto', value: '', expected: null },
      { label: 'di soli spazi', value: '   ', expected: null },
      {
        label: 'valorizzato',
        value: 'https://sentry.example/organizations/prova/projects/app/',
        expected: 'https://sentry.example/organizations/prova/projects/app/',
      },
    ];
    for (const { label, value, expected } of cases) {
      const status = await loadSystemStatus(sources({ sentryProjectUrl: () => value }));
      expect(status.sentryProjectUrl, label).toBe(expected);
    }
  });

  it('ADM-009: le fonti si leggono insieme, non una dopo l’altra (le due scadenze comprese)', async () => {
    const pending: Array<() => void> = [];
    /** Una fonte che risponde solo quando tutte le fonti sono state chiamate. */
    function held<T>(value: T): () => Promise<T> {
      return () =>
        new Promise<T>((resolve) => {
          pending.push(() => resolve(value));
        });
    }
    const certificateExpiry = vi.fn(
      (sni: string) =>
        new Promise<Date>((resolve) => {
          pending.push(() => resolve(sni === DOMAIN ? ROOT_EXPIRY : WILDCARD_EXPIRY));
        }),
    );
    const loading = loadSystemStatus(
      sources({
        readOps: vi.fn(held(OPS)),
        readQueues: vi.fn(held(QUEUE_COUNTS)),
        countFailedJobs: vi.fn(held(4)),
        certificateExpiry,
      }),
    );
    // Cinque letture in attesa insieme: le righe operative, le code, i lavori falliti e i due certificati.
    await vi.waitFor(() => expect(pending).toHaveLength(5), { timeout: 2_000 });
    for (const resolve of pending) resolve();
    const status = await loading;
    expect(status.ops).toEqual({ available: true, value: OPS });
    expect(status.certificates.root.expiresAt).toEqual({ available: true, value: ROOT_EXPIRY });
    expect(status.certificates.wildcard.expiresAt).toEqual({ available: true, value: WILDCARD_EXPIRY });
  });

  it('ADM-009: una fonte guasta, che rifiuti o che lanci subito, diventa «non disponibile» ({ available: false }) nella sua sola sezione; le altre ci sono', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const throwing = () => {
      throw FAILURE;
    };
    const rejecting = async () => {
      throw FAILURE;
    };
    const full = await loadSystemStatus(sources());
    type Section = 'ops' | 'queues' | 'failedJobs' | 'root' | 'wildcard';
    const sectionOf = (status: typeof full, section: Section) =>
      section === 'root' || section === 'wildcard' ? status.certificates[section].expiresAt : status[section];
    const cases: ReadonlyArray<{ label: string; broken: Partial<SystemStatusSources>; down: readonly Section[] }> = [
      { label: 'righe operative (rifiuta)', broken: { readOps: rejecting }, down: ['ops'] },
      { label: 'righe operative (lancia)', broken: { readOps: throwing }, down: ['ops'] },
      { label: 'code (rifiuta)', broken: { readQueues: rejecting }, down: ['queues'] },
      { label: 'code (lancia)', broken: { readQueues: throwing }, down: ['queues'] },
      { label: 'lavori falliti (rifiuta)', broken: { countFailedJobs: rejecting }, down: ['failedJobs'] },
      { label: 'lavori falliti (lancia)', broken: { countFailedJobs: throwing }, down: ['failedJobs'] },
      {
        label: 'solo il jolly',
        broken: {
          certificateExpiry: async (sni: string) => {
            if (sni === DOMAIN) return ROOT_EXPIRY;
            throw FAILURE;
          },
        },
        down: ['wildcard'],
      },
      {
        label: 'solo la radice',
        broken: {
          certificateExpiry: async (sni: string) => {
            if (sni === DOMAIN) throw FAILURE;
            return WILDCARD_EXPIRY;
          },
        },
        down: ['root'],
      },
      {
        label: 'tutti e due i certificati (lancia)',
        broken: { certificateExpiry: throwing },
        down: ['root', 'wildcard'],
      },
      {
        label: 'tutte le fonti',
        broken: { readOps: rejecting, readQueues: throwing, countFailedJobs: rejecting, certificateExpiry: rejecting },
        down: ['ops', 'queues', 'failedJobs', 'root', 'wildcard'],
      },
    ];
    for (const { label, broken, down } of cases) {
      const status = await loadSystemStatus(sources(broken));
      for (const section of ['ops', 'queues', 'failedJobs', 'root', 'wildcard'] as const) {
        expect(sectionOf(status, section), `${label}: ${section}`).toEqual(
          down.includes(section) ? { available: false } : sectionOf(full, section),
        );
      }
      expect(status.version, label).toBe('v2026.12.1');
      expect(status.now, label).toEqual(NOW);
      expect(status.certificates.root.sni, label).toBe(DOMAIN);
      expect(status.certificates.wildcard.sni, label).toBe(`app.${DOMAIN}`);
    }
  });
});

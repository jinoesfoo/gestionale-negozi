// I dati della pagina Sistema del pannello (07 ADM-009 e §Letture; ADM-T07, nota (5) del piano): versione in
// esecuzione, righe operative (backup, prova di ripristino, copia specchio e sua verifica, uso di disco e memoria),
// lunghezza delle code, lavori falliti dell'ultima ora, link al progetto Sentry e scadenza dei due certificati serviti
// da Caddy (radice {{DOMINIO}}, SNI {{DOMINIO}}; jolly *.{{DOMINIO}}, SNI app.{{DOMINIO}}). Le fonti si leggono tutte
// insieme e sono sostituibili nei test. Una fonte guasta diventa { available: false } nella sua sola sezione, con un
// messaggio nel log: la pagina c'è sempre. Chi chiama ha già controllato l'accesso (requireAdmin).
import { appVersion } from '@/config/env';
import { platform } from '@/config/platform';
import { type OpsStatus, readOpsStatus } from '@/server/db/ops-status';
import { getAppBoss } from '@/server/jobs/app-boss';
import { countRecentFailedJobs } from '@/server/jobs/failed-jobs';
import { QUEUES } from '@/server/jobs/queues';
import { certificateExpiry } from '@/server/ops/cert';

/** Il valore di una fonte, oppure la fonte non disponibile. */
export type Available<T> = { readonly available: true; readonly value: T } | { readonly available: false };

/** I conteggi di una coda: in attesa (queuedCount), attivi (activeCount) e falliti conservati (failedCount). */
export interface QueueCounts {
  readonly name: string;
  readonly queued: number;
  readonly active: number;
  readonly failed: number;
}

/** Un certificato: il nome che copre ({{DOMINIO}} o *.{{DOMINIO}}), l'SNI con cui si legge e la scadenza. */
export interface CertificateStatus {
  readonly name: string;
  readonly sni: string;
  readonly expiresAt: Available<Date>;
}

export interface SystemStatus {
  /** L'istante della lettura, per i giorni rimasti ai certificati. */
  readonly now: Date;
  readonly version: string;
  readonly ops: Available<OpsStatus>;
  /** Le code di src/server/jobs/queues.ts, nel loro ordine. */
  readonly queues: Available<readonly QueueCounts[]>;
  readonly failedJobs: Available<number>;
  /** L'URL del progetto Sentry, oppure null se assente o vuoto: allora la pagina non mostra la voce. */
  readonly sentryProjectUrl: string | null;
  readonly certificates: { readonly root: CertificateStatus; readonly wildcard: CertificateStatus };
}

/** Le fonti della pagina. */
export interface SystemStatusSources {
  readonly now: () => Date;
  readonly version: () => string;
  /** {{DOMINIO}} dell'ambiente (PUBLIC_BASE_DOMAIN). */
  readonly domain: () => string;
  readonly sentryProjectUrl: () => string | undefined;
  readonly readOps: () => Promise<OpsStatus>;
  readonly readQueues: () => Promise<readonly QueueCounts[]>;
  readonly countFailedJobs: () => Promise<number>;
  readonly certificateExpiry: (sni: string) => Promise<Date>;
}

/** I conteggi delle code del progetto, nell'ordine di QUEUES; una coda che manca è un errore della fonte. */
async function readProjectQueues(): Promise<readonly QueueCounts[]> {
  const boss = await getAppBoss();
  const found = new Map((await boss.getQueues(QUEUES.map((queue) => queue.name))).map((queue) => [queue.name, queue]));
  return QUEUES.map(({ name }) => {
    const queue = found.get(name);
    if (queue === undefined) throw new Error(`La coda ${name} non esiste.`);
    return { name, queued: queue.queuedCount, active: queue.activeCount, failed: queue.failedCount };
  });
}

const DEFAULT_SOURCES: SystemStatusSources = {
  now: () => new Date(),
  version: () => appVersion(process.env),
  domain: () => (process.env.PUBLIC_BASE_DOMAIN || 'localhost').toLowerCase(),
  sentryProjectUrl: () => platform.sentryProjectUrl,
  readOps: () => readOpsStatus(),
  readQueues: readProjectQueues,
  countFailedJobs: async () => countRecentFailedJobs((await getAppBoss()).getDb()),
  certificateExpiry: (sni) => certificateExpiry(sni),
};

/** Legge una fonte: il suo valore, oppure { available: false } con il motivo nel log (mai l'errore alla pagina). */
async function attempt<T>(label: string, read: () => Promise<T>): Promise<Available<T>> {
  try {
    return { available: true, value: await read() };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'errore senza messaggio';
    console.error(`Pagina Sistema: ${label} non disponibile (${reason}).`);
    return { available: false };
  }
}

/** Lo stato del sistema per la pagina Sistema; non fallisce mai. */
export async function loadSystemStatus(overrides: Partial<SystemStatusSources> = {}): Promise<SystemStatus> {
  const sources: SystemStatusSources = { ...DEFAULT_SOURCES, ...overrides };
  const now = sources.now();
  const domain = sources.domain();
  const rootSni = domain;
  const wildcardSni = `app.${domain}`;
  const [ops, queues, failedJobs, rootExpiry, wildcardExpiry] = await Promise.all([
    attempt('righe operative', sources.readOps),
    attempt('code dei lavori', sources.readQueues),
    attempt('lavori falliti', sources.countFailedJobs),
    attempt(`certificato ${rootSni}`, () => sources.certificateExpiry(rootSni)),
    attempt(`certificato ${wildcardSni}`, () => sources.certificateExpiry(wildcardSni)),
  ]);
  const sentryProjectUrl = sources.sentryProjectUrl()?.trim();
  return {
    now,
    version: sources.version(),
    ops,
    queues,
    failedJobs,
    sentryProjectUrl: sentryProjectUrl === undefined || sentryProjectUrl === '' ? null : sentryProjectUrl,
    certificates: {
      root: { name: domain, sni: rootSni, expiresAt: rootExpiry },
      wildcard: { name: `*.${domain}`, sni: wildcardSni, expiresAt: wildcardExpiry },
    },
  };
}

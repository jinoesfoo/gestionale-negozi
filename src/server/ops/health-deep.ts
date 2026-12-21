// GET /api/health/deep (08 OPS-010; OPS-T04, note del piano del 17/12/2026, «/api/health/deep»): il controllo
// approfondito che il servizio di controllo esterno (OPS-011) chiama con il token HEALTH_TOKEN, nell'header
// x-health-token o nel parametro k. Il token si controlla prima di qualunque lettura; poi le fonti si leggono tutte
// insieme, ciascuna con un limite di tempo, e la risposta è 200 {"status":"ok"} oppure 503 {"status":"fail",
// "failing":[…]} con i soli nomi dei controlli falliti, nell'ordine di DEEP_CHECK_NAMES. Una fonte guasta o che non
// risponde in tempo fa fallire i suoi controlli. Le età di backup, WAL, disco, copia specchio e prova di ripristino si
// misurano da now() del database (dbNow, 00 §5); le scadenze dei certificati dall'ora del processo. Con il token giusto
// e ?sentry=prova la richiesta lancia l'errore di prova di Sentry (OPS-012), senza leggere nulla.
import { createHash, timingSafeEqual } from 'node:crypto';
import { type DeepHealthSnapshot, readDeepHealthSnapshot } from '@/server/db/health-deep';
import { pingDatabase } from '@/server/db/ping';
import { staleSdiRowIds } from '@/server/db/sdi-invoices';
import { getAppBoss } from '@/server/jobs/app-boss';
import { countRecentFailedJobs } from '@/server/jobs/failed-jobs';
import { certificateExpiry } from '@/server/ops/cert';

/** I nomi dei controlli, nell'ordine della risposta. */
export const DEEP_CHECK_NAMES = [
  'database',
  'backup',
  'wal_archive',
  'failed_jobs',
  'disk',
  'certificate_root',
  'certificate_wildcard',
  'mirror',
  'restore_test',
  'sdi',
] as const;

export type DeepCheckName = (typeof DEEP_CHECK_NAMES)[number];

export interface DeepHealthResult {
  readonly ok: boolean;
  /** I controlli falliti, nell'ordine di DEEP_CHECK_NAMES, senza doppioni. */
  readonly failing: readonly DeepCheckName[];
}

/** Le fonti del controllo, sostituibili nei test. */
export interface DeepHealthSources {
  /** APP_ENV: copia specchio e prova di ripristino si controllano solo in prod. */
  readonly appEnv: () => 'dev' | 'test' | 'prod';
  /** {{DOMINIO}} dell'ambiente (PUBLIC_BASE_DOMAIN), per l'SNI dei due certificati. */
  readonly domain: () => string;
  /** L'ora del processo, da cui si misurano le scadenze dei certificati. */
  readonly now: () => Date;
  /** Risolve se il database risponde. */
  readonly pingDatabase: () => Promise<unknown>;
  readonly readSnapshot: () => Promise<DeepHealthSnapshot>;
  /** I lavori falliti nell'ultima ora, in tutte le code. */
  readonly countFailedJobs: () => Promise<number>;
  /** Gli id delle righe di sdi_invoices_stale(3). */
  readonly staleSdiRowIds: () => Promise<readonly string[]>;
  /** La scadenza del certificato servito da Caddy per l'SNI dato. */
  readonly certificateExpiry: (sni: string) => Promise<Date>;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Il limite di tempo di ogni fonte. */
const DEFAULT_TIMEOUT_MS = 5_000;
/** Età massima dell'ultimo backup riuscito (full o diff). */
const BACKUP_MAX_AGE_MS = 26 * HOUR_MS;
/** Età massima dell'ultima copia specchio riuscita (OPS-008), solo in prod. */
const MIRROR_MAX_AGE_MS = 48 * HOUR_MS;
/** Età massima dell'ultima prova di ripristino riuscita (OPS-004), solo in prod. */
const RESTORE_TEST_MAX_AGE_MS = 40 * DAY_MS;
/** Uso massimo del disco, in percento. */
const DISK_MAX_USED_PCT = 80;
/** Età massima dell'ultima rilevazione del disco (il timer host-metrics la scrive ogni 5 minuti). */
const DISK_METRIC_MAX_AGE_MS = 60 * MINUTE_MS;
/** Un certificato che scade entro questo tempo fa fallire il controllo. */
const CERTIFICATE_MIN_VALIDITY_MS = 14 * DAY_MS;
/** Il massimo di lavori falliti nell'ultima ora. */
const FAILED_JOBS_MAX = 5;
/** I giorni di sdi_invoices_stale: righe error o rejected più vecchie di così (05 BIL-016, 07 ADM-014). */
const SDI_STALE_DAYS = 3;

/** APP_ENV del processo; un valore sconosciuto vale come prod, che ha più controlli. */
function processAppEnv(): 'dev' | 'test' | 'prod' {
  const value = process.env.APP_ENV;
  return value === 'dev' || value === 'test' ? value : 'prod';
}

/** Le fonti vere: database, pg-boss dell'app e Caddy; `overrides` ne sostituisce alcune (test). */
export function defaultDeepHealthSources(overrides: Partial<DeepHealthSources> = {}): DeepHealthSources {
  return {
    appEnv: processAppEnv,
    domain: () => (process.env.PUBLIC_BASE_DOMAIN || 'localhost').toLowerCase(),
    now: () => new Date(),
    pingDatabase,
    readSnapshot: readDeepHealthSnapshot,
    countFailedJobs: async () => countRecentFailedJobs((await getAppBoss()).getDb()),
    staleSdiRowIds: () => staleSdiRowIds(SDI_STALE_DAYS),
    certificateExpiry: (sni) => certificateExpiry(sni),
    ...overrides,
  };
}

type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };

/**
 * Legge una fonte entro `timeoutMs`: il suo valore, oppure { ok: false } se rifiuta, lancia subito o non risponde in
 * tempo, con il motivo nel log (mai nella risposta).
 */
async function settle<T>(label: string, read: () => Promise<T>, timeoutMs: number): Promise<Outcome<T>> {
  let logged = false;
  const failed = (reason: string): Outcome<T> => {
    // Una fonte che rifiuta dopo il tempo scaduto non scrive una seconda riga.
    if (!logged) console.error(`Controllo approfondito: ${label} non disponibile (${reason}).`);
    logged = true;
    return { ok: false };
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Outcome<T>>((resolve) => {
    timer = setTimeout(() => resolve(failed(`tempo scaduto, ${timeoutMs} ms`)), timeoutMs);
  });
  let reading: Promise<Outcome<T>>;
  try {
    reading = read().then(
      (value): Outcome<T> => ({ ok: true, value }),
      (error: unknown) => failed(error instanceof Error ? error.message : 'errore senza messaggio'),
    );
  } catch (error) {
    reading = Promise.resolve(failed(error instanceof Error ? error.message : 'errore senza messaggio'));
  }
  try {
    return await Promise.race([reading, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Vero se `at` manca o è più vecchio di `maxAgeMs` rispetto a `reference`; una data non valida conta come vecchia. */
function olderThan(at: Date | null, reference: Date, maxAgeMs: number): boolean {
  // Scritto come «non entro il limite»: con NaN il confronto è falso e il controllo fallisce (B1 della rilettura).
  return at === null || !(reference.getTime() - at.getTime() <= maxAgeMs);
}

/** I controlli che dipendono dall'istantanea in ogni ambiente, e quelli della sola produzione. */
const SNAPSHOT_CHECKS: readonly DeepCheckName[] = ['backup', 'wal_archive', 'disk'];
const PROD_SNAPSHOT_CHECKS: readonly DeepCheckName[] = ['mirror', 'restore_test'];

/** I controlli dell'istantanea che falliscono; con l'istantanea non letta, tutti i suoi. */
function snapshotFailures(snapshot: Outcome<DeepHealthSnapshot>, prod: boolean): DeepCheckName[] {
  if (!snapshot.ok) return prod ? [...SNAPSHOT_CHECKS, ...PROD_SNAPSHOT_CHECKS] : [...SNAPSHOT_CHECKS];
  const { dbNow, lastBackupOkAt, lastMirrorOkAt, lastRestoreTestOkAt, hostMetric, walArchive } = snapshot.value;
  const failing: DeepCheckName[] = [];
  if (olderThan(lastBackupOkAt, dbNow, BACKUP_MAX_AGE_MS)) failing.push('backup');
  // Un errore di archiviazione più recente dell'ultimo WAL archiviato, o un errore senza nessun WAL archiviato. Scritto
  // come «non archiviato dopo l'errore»: con una data non valida (NaN) il confronto è falso e il controllo fallisce
  // (revisione di OPS-T04, 19/12/2026).
  const { lastArchivedAt, lastFailedAt } = walArchive;
  if (lastFailedAt !== null && !(lastArchivedAt !== null && lastFailedAt.getTime() <= lastArchivedAt.getTime())) {
    failing.push('wal_archive');
  }
  if (
    hostMetric === null ||
    hostMetric.diskUsedPct > DISK_MAX_USED_PCT ||
    olderThan(hostMetric.recordedAt, dbNow, DISK_METRIC_MAX_AGE_MS)
  ) {
    failing.push('disk');
  }
  if (prod) {
    if (olderThan(lastMirrorOkAt, dbNow, MIRROR_MAX_AGE_MS)) failing.push('mirror');
    if (olderThan(lastRestoreTestOkAt, dbNow, RESTORE_TEST_MAX_AGE_MS)) failing.push('restore_test');
  }
  return failing;
}

/**
 * I certificati che falliscono: ogni certificato non letto, con il suo nome; fra quelli letti, il più vicino alla
 * scadenza (la radice a parità), se scade entro 14 giorni dall'ora del processo.
 */
function certificateFailures(root: Outcome<Date>, wildcard: Outcome<Date>, now: Date): DeepCheckName[] {
  const certificates = [
    { name: 'certificate_root', outcome: root },
    { name: 'certificate_wildcard', outcome: wildcard },
  ] as const;
  const failing: DeepCheckName[] = [];
  let nearest: { readonly name: DeepCheckName; readonly expiresAt: Date } | undefined;
  for (const { name, outcome } of certificates) {
    if (!outcome.ok) failing.push(name);
    else if (nearest === undefined || outcome.value.getTime() < nearest.expiresAt.getTime()) {
      nearest = { name, expiresAt: outcome.value };
    }
  }
  if (nearest !== undefined && nearest.expiresAt.getTime() - now.getTime() <= CERTIFICATE_MIN_VALIDITY_MS) {
    failing.push(nearest.name);
  }
  return failing;
}

/** Il controllo approfondito: legge le fonti in parallelo e restituisce i controlli falliti. Non rifiuta. */
export async function evaluateDeepHealth(
  sources: DeepHealthSources,
  options: { timeoutMs?: number } = {},
): Promise<DeepHealthResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const prod = sources.appEnv() === 'prod';
  const domain = sources.domain();
  const rootSni = domain;
  const wildcardSni = `app.${domain}`;
  const [ping, snapshot, failedJobs, staleSdi, root, wildcard] = await Promise.all([
    settle('database', sources.pingDatabase, timeoutMs),
    settle('righe operative', sources.readSnapshot, timeoutMs),
    settle('lavori falliti', sources.countFailedJobs, timeoutMs),
    settle('fatture SDI', sources.staleSdiRowIds, timeoutMs),
    settle(`certificato ${rootSni}`, () => sources.certificateExpiry(rootSni), timeoutMs),
    settle(`certificato ${wildcardSni}`, () => sources.certificateExpiry(wildcardSni), timeoutMs),
  ]);

  const failed = new Set<DeepCheckName>();
  if (!ping.ok) failed.add('database');
  for (const name of snapshotFailures(snapshot, prod)) failed.add(name);
  if (!failedJobs.ok || failedJobs.value > FAILED_JOBS_MAX) failed.add('failed_jobs');
  for (const name of certificateFailures(root, wildcard, sources.now())) failed.add(name);
  if (!staleSdi.ok || staleSdi.value.length > 0) failed.add('sdi');

  const failing = DEEP_CHECK_NAMES.filter((name) => failed.has(name));
  return { ok: failing.length === 0, failing };
}

export interface DeepHealthHandlerDeps {
  /** HEALTH_TOKEN; assente o vuoto, ogni richiesta riceve 401. */
  readonly token: () => string | undefined;
  readonly evaluate: () => Promise<DeepHealthResult>;
  /** L'errore di prova di Sentry, lanciato con il token giusto e ?sentry=prova (OPS-012). */
  readonly testError: () => Error;
}

const NO_STORE = { 'cache-control': 'no-store' } as const;

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/** Vero se il token ricevuto è quello configurato; confronto a tempo costante sulle impronte, anche a lunghezze diverse. */
function tokenMatches(received: string | null, expected: string | undefined): boolean {
  if (expected === undefined || expected === '' || received === null || received === '') return false;
  return timingSafeEqual(sha256(received), sha256(expected));
}

/** Il gestore di GET /api/health/deep. */
export function createDeepHealthHandler(deps: DeepHealthHandlerDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    const url = new URL(request.url);
    // Un header vuoto vale come assente: conta k (seconda revisione di OPS-T04, 20/12/2026).
    const header = request.headers.get('x-health-token');
    const received = header === null || header === '' ? url.searchParams.get('k') : header;
    if (!tokenMatches(received, deps.token())) {
      return Response.json({ status: 'unauthorized' }, { status: 401, headers: NO_STORE });
    }
    if (url.searchParams.get('sentry') === 'prova') throw deps.testError();
    const result = await deps.evaluate();
    return result.ok
      ? Response.json({ status: 'ok' }, { status: 200, headers: NO_STORE })
      : Response.json({ status: 'fail', failing: result.failing }, { status: 503, headers: NO_STORE });
  };
}

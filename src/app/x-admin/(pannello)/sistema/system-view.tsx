// La vista della pagina Sistema del pannello (07 ADM-009 e §Letture; ADM-T07, nota (5) del piano e nota della fase
// test): disegna lo stato letto da loadSystemStatus, senza dati propri. Una <section> per voce, ognuna con il suo
// <h2>; le date come gg/mm/aaaa hh:mm nel fuso Europe/Rome; una fonte non disponibile lo dice nella sua sola sezione.
// La voce «Errori recenti» (link al progetto Sentry) c'è solo se sentryProjectUrl è valorizzato.
import type { ReactNode } from 'react';
import type { Available, CertificateStatus, QueueCounts, SystemStatus } from '@/server/admin/system-status';
import type { BackupKind, HostMetric, OpsStatus, RunGroup } from '@/server/db/ops-status';

const DAY_MS = 86_400_000;
const NOT_AVAILABLE = 'non disponibile';

const DATE_TIME = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const DECIMAL = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 1 });
const INTEGER = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 0 });
const SIZE_UNITS = ['B', 'kB', 'MB', 'GB', 'TB'] as const;

const KIND_LABELS: Readonly<Partial<Record<BackupKind, string>>> = { full: 'completo', diff: 'differenziale' };

/** gg/mm/aaaa hh:mm in Europe/Rome. */
function formatDateTime(date: Date): string {
  const parts = Object.fromEntries(DATE_TIME.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
}

/** La durata fra due istanti: «45 s», «2 min 5 s», «1 h 2 min». */
function formatDuration(startedAt: Date, finishedAt: Date): string {
  const seconds = Math.max(0, Math.round((finishedAt.getTime() - startedAt.getTime()) / 1000));
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) {
    const rest = seconds % 60;
    return `${Math.floor(seconds / 60)} min${rest === 0 ? '' : ` ${rest} s`}`;
  }
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${Math.floor(seconds / 3600)} h${minutes === 0 ? '' : ` ${minutes} min`}`;
}

/** La dimensione in unità decimali, con al più un decimale: «512 B», «734 MB», «1,5 GB». */
function formatSize(bytes: number): string {
  let value = bytes;
  let unit = 0;
  // 999,95 si arrotonda a 1000: si passa già all'unità successiva.
  while (value >= 999.95 && unit < SIZE_UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${DECIMAL.format(value)} ${SIZE_UNITS[unit]}`;
}

/** Il tempo rimasto a un certificato: «fra 30 giorni», «fra 1 giorno», «fra meno di un giorno». */
function timeLeft(expiresAt: Date, now: Date): string {
  const days = Math.floor((expiresAt.getTime() - now.getTime()) / DAY_MS);
  if (days === 0) return 'fra meno di un giorno';
  if (days === 1) return 'fra 1 giorno';
  return `fra ${days} giorni`;
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

/** L'ultima esecuzione di un gruppo di ops_backup_runs, con l'ultima riuscita quando l'ultima non lo è. */
function RunSummary({ group, showKind }: { group: RunGroup; showKind: boolean }) {
  const { latest, lastSuccessAt } = group;
  if (latest === null) return <p>Nessuna esecuzione registrata.</p>;
  const kind = showKind ? KIND_LABELS[latest.kind] : undefined;
  return (
    <>
      <p>
        Ultima esecuzione: <time dateTime={latest.finishedAt.toISOString()}>{formatDateTime(latest.finishedAt)}</time>,{' '}
        {latest.ok ? 'riuscita' : 'non riuscita'}
        {kind === undefined ? '' : ` (${kind})`}; durata {formatDuration(latest.startedAt, latest.finishedAt)}
        {latest.sizeBytes === null ? '' : `; dimensione ${formatSize(latest.sizeBytes)}`}.
      </p>
      {latest.message === null || latest.message === '' ? null : <p>Messaggio: {latest.message}</p>}
      {latest.ok ? null : lastSuccessAt === null ? (
        <p>Nessuna esecuzione riuscita.</p>
      ) : (
        <p>
          Ultima riuscita: <time dateTime={lastSuccessAt.toISOString()}>{formatDateTime(lastSuccessAt)}</time>
        </p>
      )}
    </>
  );
}

function OpsGroup({
  ops,
  pick,
  showKind = false,
}: {
  ops: Available<OpsStatus>;
  pick: (value: OpsStatus) => RunGroup;
  showKind?: boolean;
}) {
  if (!ops.available) return <p>Stato {NOT_AVAILABLE}.</p>;
  return <RunSummary group={pick(ops.value)} showKind={showKind} />;
}

function HostMetricSummary({ metric }: { metric: HostMetric | null }) {
  if (metric === null) return <p>Nessuna rilevazione.</p>;
  return (
    <p>
      Disco: {metric.diskUsedPct}% · Memoria: {metric.memUsedPct}% (rilevato il{' '}
      <time dateTime={metric.recordedAt.toISOString()}>{formatDateTime(metric.recordedAt)}</time>)
    </p>
  );
}

function QueueTable({ queues }: { queues: readonly QueueCounts[] }) {
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">Coda</th>
          <th scope="col">In attesa</th>
          <th scope="col">Attive</th>
          <th scope="col">Fallite</th>
        </tr>
      </thead>
      <tbody>
        {queues.map((queue) => (
          <tr key={queue.name}>
            <td>{queue.name}</td>
            <td>{INTEGER.format(queue.queued)}</td>
            <td>{INTEGER.format(queue.active)}</td>
            <td>{INTEGER.format(queue.failed)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CertificateItem({
  certificate,
  label,
  now,
  first,
}: {
  certificate: CertificateStatus;
  label: string;
  now: Date;
  first: boolean;
}) {
  const { expiresAt } = certificate;
  if (!expiresAt.available) {
    return (
      <li>
        {certificate.name} ({label}): non raggiungibile
      </li>
    );
  }
  const date = <time dateTime={expiresAt.value.toISOString()}>{formatDateTime(expiresAt.value)}</time>;
  const expired = expiresAt.value.getTime() <= now.getTime();
  return (
    <li>
      {certificate.name} ({label}):{' '}
      {expired ? (
        <>scaduto il {date}</>
      ) : (
        <>
          scade il {date}, {timeLeft(expiresAt.value, now)}
        </>
      )}
      {first ? (
        <>
          {' '}
          <strong>scade per prima</strong>
        </>
      ) : null}
    </li>
  );
}

function Certificates({ root, wildcard, now }: { root: CertificateStatus; wildcard: CertificateStatus; now: Date }) {
  // In evidenza quello che scade prima (a pari data tutti e due), solo se tutte e due le date sono note.
  const both = root.expiresAt.available && wildcard.expiresAt.available;
  const rootTime = root.expiresAt.available ? root.expiresAt.value.getTime() : Infinity;
  const wildcardTime = wildcard.expiresAt.available ? wildcard.expiresAt.value.getTime() : Infinity;
  const nearest = Math.min(rootTime, wildcardTime);
  return (
    <ul>
      <CertificateItem certificate={root} label="radice" now={now} first={both && rootTime === nearest} />
      <CertificateItem certificate={wildcard} label="jolly" now={now} first={both && wildcardTime === nearest} />
    </ul>
  );
}

export function SystemView({ status }: { status: SystemStatus }) {
  const { ops, queues, failedJobs } = status;
  return (
    <main>
      <h1>Sistema</h1>
      <Section id="sistema-versione" title="Versione">
        <p>{status.version}</p>
      </Section>
      <Section id="sistema-backup" title="Backup">
        <OpsGroup ops={ops} pick={(value) => value.backup} showKind />
      </Section>
      <Section id="sistema-ripristino" title="Prova di ripristino">
        <OpsGroup ops={ops} pick={(value) => value.restoreTest} />
      </Section>
      {status.sentryProjectUrl === null ? null : (
        <Section id="sistema-errori" title="Errori recenti">
          <p>
            <a href={status.sentryProjectUrl}>Apri il progetto in Sentry</a>
          </p>
        </Section>
      )}
      <Section id="sistema-code" title="Code dei lavori">
        {queues.available ? <QueueTable queues={queues.value} /> : <p>Code {NOT_AVAILABLE}.</p>}
        <p>
          Lavori falliti nell&apos;ultima ora: {failedJobs.available ? INTEGER.format(failedJobs.value) : NOT_AVAILABLE}
        </p>
      </Section>
      <Section id="sistema-certificati" title="Certificati">
        <Certificates root={status.certificates.root} wildcard={status.certificates.wildcard} now={status.now} />
      </Section>
      <Section id="sistema-specchio" title="Copia specchio">
        <OpsGroup ops={ops} pick={(value) => value.mirror} />
      </Section>
      <Section id="sistema-verifica-specchio" title="Verifica dello specchio">
        <OpsGroup ops={ops} pick={(value) => value.mirrorCheck} />
      </Section>
      <Section id="sistema-host" title="Disco e memoria">
        {ops.available ? <HostMetricSummary metric={ops.value.hostMetric} /> : <p>Rilevazione {NOT_AVAILABLE}.</p>}
      </Section>
    </main>
  );
}

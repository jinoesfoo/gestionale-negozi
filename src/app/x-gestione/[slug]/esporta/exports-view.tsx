// La vista della pagina Esportazione dei dati, /n/<slug>/esporta (08 OPS-030, OPS-031, §Esportazione; note del piano di
// OPS-T08, decisioni 4 e 5, e nota della fase test, «Pagine»), senza dati propri: exports sono le esportazioni del
// negozio dalla più recente, notice l'esito della richiesta letto dalla query (?esito=richiesta o in-corso), now
// l'istante della pagina. Il banner di fatturazione lo mette la pagina. La richiesta è un modulo HTML method="post"
// senza campi, che funziona anche senza JavaScript; finché un'esportazione è queued o running il modulo non c'è.
// «Scarica» è un collegamento alla route di download (non un modulo né un fetch: la CSP di OPS-T09 non lo ferma), solo
// per le esportazioni pronte non ancora scadute; una pronta oltre la scadenza (exports.cleanup la chiude alle 4:10) si
// mostra già «Scaduta».
// purgeAt (piano rivisto dopo la prima revisione, R2) è, per un negozio chiuso, il primo momento in cui può essere
// cancellato (le 3:00 di Roma del giorno di shops_to_purge), o null: con purgeAt un paragrafo sopra la tabella dice
// quel giorno, perché con i dati del negozio si cancellano anche le esportazioni, prima della loro scadenza. La frase è
// un solo testo, senza parti separate nell'HTML.
import { platform } from '@/config/platform';
import type { ExportStatus, ShopExportRow } from '@/server/db/exports';

/** L'esito della richiesta, dalla query della pagina. */
export type ExportsNotice = 'richiesta' | 'in-corso';

const STATUS_LABELS: Readonly<Record<ExportStatus, string>> = {
  queued: 'In coda',
  running: 'In preparazione',
  ready: 'Pronta',
  failed: 'Non riuscita',
  expired: 'Scaduta',
};

const NOTICES: Readonly<Record<ExportsNotice, string>> = {
  richiesta: "Esportazione richiesta: riceverai un'email quando è pronta.",
  'in-corso': "C'è già un'esportazione in preparazione.",
};

const NONE = '—';
const BYTES_PER_MB = 1_000_000;

const DATE_TIME = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const MEGABYTES = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const DAY = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/** Un istante come gg/mm/aaaa HH:MM nel fuso di Roma. */
function formatDateTime(date: Date): string {
  const parts = Object.fromEntries(DATE_TIME.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
}

/** La dimensione in MB (milioni di byte) con una cifra decimale e la virgola: «1,2 MB». */
function formatSize(bytes: number): string {
  if (bytes < BYTES_PER_MB / 20) return 'meno di 0,1 MB';
  return `${MEGABYTES.format(bytes / BYTES_PER_MB)} MB`;
}

/** Vero se l'esportazione si può scaricare adesso: pronta, con la scadenza dopo now. */
function downloadable(item: ShopExportRow, now: Date): boolean {
  return item.status === 'ready' && item.expiresAt !== null && item.expiresAt.getTime() > now.getTime();
}

export function ExportsView({
  slug,
  exports,
  notice,
  now,
  purgeAt,
}: {
  slug: string;
  exports: readonly ShopExportRow[];
  notice: ExportsNotice | null;
  now: Date;
  /** Per un negozio chiuso, il primo momento in cui può essere cancellato; null per un negozio aperto. */
  purgeAt: Date | null;
}) {
  const inProgress = exports.some((item) => item.status === 'queued' || item.status === 'running');
  return (
    <>
      <h1>Esportazione dei dati</h1>
      <p>
        {`L'esportazione è un file ZIP con tutti i dati del negozio: i dati del negozio, i membri, ogni tabella in ` +
          `formato CSV e JSON e i file caricati. Resta scaricabile per ${platform.exportRetentionDays} giorni ` +
          `dalla richiesta.`}
      </p>
      {purgeAt === null ? null : (
        <p>
          {`Il negozio è chiuso: i suoi dati, e con loro le esportazioni, saranno cancellati il ` +
            `${DAY.format(purgeAt)} alle 3:00. Scarica l'esportazione prima di allora.`}
        </p>
      )}
      {notice === null ? null : <p role="status">{NOTICES[notice]}</p>}
      {inProgress ? (
        <p>Un&apos;esportazione è in preparazione: riceverai un&apos;email quando è pronta.</p>
      ) : (
        <form method="post" action={`/n/${slug}/api/exports`}>
          <button type="submit">Richiedi l&apos;esportazione</button>
        </form>
      )}
      {exports.length === 0 ? (
        <p>Nessuna esportazione</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Richiesta il</th>
              <th scope="col">Stato</th>
              <th scope="col">Dimensione</th>
              <th scope="col">Scadenza</th>
              <th scope="col">File</th>
            </tr>
          </thead>
          <tbody>
            {exports.map((item) => {
              const ready = item.status === 'ready';
              const canDownload = downloadable(item, now);
              return (
                <tr key={item.id}>
                  <td>{formatDateTime(item.createdAt)}</td>
                  <td>{ready && !canDownload ? STATUS_LABELS.expired : STATUS_LABELS[item.status]}</td>
                  <td>{ready && item.sizeBytes !== null ? formatSize(item.sizeBytes) : NONE}</td>
                  <td>{ready && item.expiresAt !== null ? formatDateTime(item.expiresAt) : NONE}</td>
                  <td>{canDownload ? <a href={`/n/${slug}/api/exports/${item.id}/download`}>Scarica</a> : NONE}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}

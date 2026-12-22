// La costruzione di un'esportazione dei dati di un negozio (08 OPS-030, OPS-032 e §Esportazione; 02 NEG-008, NEG-014;
// note del piano di OPS-T08, decisioni 6 e 14, e «ZIP» della nota della fase test). La chiama il lavoro exports.build
// (src/server/jobs/exports-build.ts), che si occupa dei tentativi e delle email. Passi:
// (a) claimExport: la riga passa a running se è queued o running, altrimenti l'esito è skipped e non si scrive nulla
//     (anche per l'id di un'esportazione di un altro negozio, o di un negozio già cancellato). Se il negozio non
//     esiste più (exportShopExists, in una transazione nuova), prima di skipped si cancellano tutte le versioni della
//     chiave dell'esportazione: lo ZIP che un tentativo precedente ha caricato e non ha potuto cancellare (dopo
//     shop_deleted, o con completeExport fallito) non resta nell'archivio (terza revisione, punto 1). Con il negozio
//     presente non si cancella nulla: lo ZIP di una riga ready resta;
// (b) nella fotografia, se il negozio non c'è più, skipped senza scrivere;
// (c)-(f) dentro withExportSnapshot (sola lettura, repeatable read) si scoprono le tabelle (exportTables), si elencano i
//     file correnti del negozio tranne le esportazioni precedenti (listShopFiles), e lo ZIP si scrive in streaming
//     verso shops/<shopId>/exports/<exportId>.zip (uploadStream, tipo application/zip), con le voci aperte una alla
//     volta (zip.ts): LEGGIMI.txt, negozio.csv e .json (la riga di shops, tutte le colonne in ordine di attnum),
//     membri.csv e .json (name, email, role, status, anche le membership disattivate), tabelle/<t>.csv e .json per
//     ogni tabella, file/<percorso> per ogni file. Ogni tabella si legge due volte con il suo cursore, una per formato,
//     nella stessa fotografia;
// (g) dopo il caricamento, in una transazione nuova, se il negozio è stato cancellato nel frattempo si cancellano tutte
//     le versioni della chiave (shop_deleted); altrimenti la riga diventa ready con chiave, dimensione e scadenza. Se
//     la riga non è più running (chiusa da exports.cleanup come bloccata) l'oggetto appena scritto si cancella, e l'esito
//     è skipped;
// (h) la scrittura dello ZIP ha un limite di BUILD_TIME_LIMIT_MS (100 minuti, sotto le 2 ore di expireInSeconds del
//     lavoro). Ogni errore esce come ExportBuildError con il passo e un codice (di PostgreSQL, dell'archivio, di Node o
//     il nome dell'errore), con un messaggio fisso: nessun dato del negozio (OPS-012).
// Il contenuto dichiarato (decisione 14): anche IP e browser di audit_log e terms_acceptances, perché sono dati del
// negozio; le fatture della piattaforma sotto platform/invoices/ non ci sono (non stanno sotto shops/<id>/).
import { Readable } from 'node:stream';
import { platform } from '@/config/platform';
import {
  claimExport,
  completeExport,
  type ExportSnapshot,
  exportShopExists,
  withExportSnapshot,
} from '@/server/db/exports-build';
import { deleteAllVersions, shopFilesPrefix, StorageError } from '@/server/storage/delete-all-versions';
import type { Storage } from '@/server/storage/s3';
import { listShopFiles, readObjectStream, type ShopFile } from '@/server/storage/shop-files';
import { uploadStream } from '@/server/storage/upload-stream';
import { csvStream, jsonStream } from './format';
import { exportableColumns } from './redact';
import { type ExportTable, exportTables } from './tables';
import { type ZipEntry, zipEntries } from './zip';

/** Il limite di tempo della scrittura dello ZIP: 100 minuti. */
export const BUILD_TIME_LIMIT_MS = 100 * 60 * 1000;

/** Il tipo dell'oggetto scritto. */
const ZIP_CONTENT_TYPE = 'application/zip';

/** I dati del lavoro exports.build, accodati dalla richiesta dell'esportazione. */
export interface ExportBuildInput {
  exportId: string;
  shopId: string;
}

/** L'esito della costruzione. */
export type ExportBuildOutcome =
  | { outcome: 'ready'; sizeBytes: number; expiresAt: Date; requestedBy: string }
  | { outcome: 'skipped' }
  | { outcome: 'shop_deleted' };

/** Il passo in cui la costruzione si è fermata. */
export type ExportBuildStep =
  'setup' | 'claim' | 'read' | 'files' | 'zip' | 'upload' | 'complete' | 'cleanup' | 'timeout';

/** Un codice che si può scrivere nei log e nei messaggi: lettere, cifre, «_», «.» e «-». */
const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Il codice di un errore, mai il messaggio: per StorageError il passo e il codice dell'archivio; altrimenti la proprietà
 * `code` (il codice SQLSTATE di DbError, quello di Node o di archiver) o il nome, se si possono scrivere.
 */
export function exportErrorCode(error: unknown): string {
  if (error instanceof ExportBuildError) return error.code;
  if (error instanceof StorageError) return `${error.step}.${error.code}`;
  const { code, name } = (typeof error === 'object' && error !== null ? error : {}) as {
    code?: unknown;
    name?: unknown;
  };
  for (const candidate of [code, name]) {
    if (typeof candidate === 'string' && SAFE_CODE.test(candidate)) return candidate;
  }
  return 'unknown';
}

/** Un errore della costruzione: solo il passo e il codice, mai dati del negozio. */
export class ExportBuildError extends Error {
  static {
    this.prototype.name = 'ExportBuildError';
  }

  constructor(
    readonly step: ExportBuildStep,
    readonly code: string,
  ) {
    super(`Esportazione non riuscita (passo ${step}, codice ${code}).`);
  }
}

/** Il risultato di `run`; un suo errore diventa ExportBuildError(step, codice), se non lo è già. */
async function atStep<T>(step: ExportBuildStep, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ExportBuildError) throw error;
    throw new ExportBuildError(step, exportErrorCode(error));
  }
}

/** La chiave dell'oggetto dell'esportazione (il vincolo CHECK di exports.object_key). */
export function exportObjectKey(shopId: string, exportId: string): string {
  return `${shopFilesPrefix(shopId)}exports/${exportId}.zip`;
}

/** Il testo di LEGGIMI.txt: che cosa contiene lo ZIP e com'è fatto, per leggerlo senza la piattaforma. */
export function readmeText(): string {
  return [
    `Esportazione dei dati del negozio da ${platform.productName}`,
    '',
    'Questo archivio contiene tutti i dati del negozio, leggibili senza la piattaforma:',
    '- negozio.csv e negozio.json: i dati del negozio, compresi quelli fiscali;',
    '- membri.csv e membri.json: le persone del negozio, con nome, email, ruolo (role: owner titolare, manager ' +
      'responsabile, accountant contabile) e stato (status: active attivo, inactive disattivato);',
    '- la cartella tabelle: per ogni tabella del negozio un file CSV e un file JSON con lo stesso nome, con tutte le ' +
      'sue righe;',
    '- la cartella file: i file del negozio, con i loro percorsi (le esportazioni precedenti non ci sono).',
    '',
    'Il formato:',
    '- CSV: testo UTF-8, separatore virgola, una riga per record; la prima riga ha i nomi delle colonne; i campi con ' +
      'virgole, virgolette o a capo sono fra virgolette doppie, con le virgolette interne raddoppiate (RFC 4180); un ' +
      'valore mancante è un campo vuoto;',
    '- JSON: un array di oggetti, uno per riga, con le stesse colonne del CSV; un valore mancante è null;',
    '- date e ore nel formato ISO 8601, in UTC (per esempio 2026-12-21T09:30:00.000Z); i giorni come AAAA-MM-GG;',
    '- valori sì/no come true e false; dati strutturati come testo JSON nel CSV e come oggetti nel JSON; dati ' +
      'binari in base64.',
    '',
    'Per aprire un CSV con un foglio di calcolo (Excel, LibreOffice), importalo indicando le colonne come testo: i ' +
      'valori restano come sono, e un valore che comincia con =, +, - o @ non viene preso per una formula.',
    '',
    'Non ci sono i campi segreti, come gli hash dei codici d’invito e i segreti cifrati del negozio. Ci sono invece ' +
      'gli indirizzi IP e i browser registrati nelle tabelle del negozio, che sono dati del negozio.',
    '',
  ].join('\n');
}

/** Il contenuto di un file del negozio: la richiesta all'archivio parte solo quando lo ZIP arriva alla sua voce. */
function fileStream(storage: Storage, ctx: { shopId: string }, key: string): Readable {
  return Readable.from(
    (async function* () {
      yield* await readObjectStream(storage, ctx, key);
    })(),
    { objectMode: false },
  );
}

/** Le voci dello ZIP, nell'ordine dell'archivio: ognuna apre il suo cursore o il suo file solo quando serve. */
function zipContent(
  snapshot: ExportSnapshot,
  shop: { shopColumns: string[]; tables: ExportTable[]; files: ShopFile[] },
  storage: Storage,
  ctx: { shopId: string },
): ZipEntry[] {
  const prefix = shopFilesPrefix(ctx.shopId);
  const entries: ZipEntry[] = [
    { name: 'LEGGIMI.txt', open: () => Readable.from([Buffer.from(readmeText(), 'utf8')], { objectMode: false }) },
    { name: 'negozio.csv', open: () => csvStream(shop.shopColumns, snapshot.shopRows(shop.shopColumns)) },
    { name: 'negozio.json', open: () => jsonStream(snapshot.shopRows(shop.shopColumns)) },
    { name: 'membri.csv', open: () => csvStream(['name', 'email', 'role', 'status'], snapshot.members()) },
    { name: 'membri.json', open: () => jsonStream(snapshot.members()) },
  ];
  for (const table of shop.tables) {
    entries.push(
      {
        name: `tabelle/${table.name}.csv`,
        open: () => csvStream(table.columns, snapshot.tableRows(table.name, table.columns)),
      },
      { name: `tabelle/${table.name}.json`, open: () => jsonStream(snapshot.tableRows(table.name, table.columns)) },
    );
  }
  for (const file of shop.files) {
    entries.push({
      name: `file/${file.key.slice(prefix.length)}`,
      open: () => fileStream(storage, ctx, file.key),
    });
  }
  return entries;
}

/**
 * Scrive lo ZIP delle voci sotto la chiave, entro BUILD_TIME_LIMIT_MS, e restituisce i byte scritti. Si aspetta la fine
 * di tutte e due le parti (scrittura delle voci e caricamento) prima di uscire: dopo, nessuna voce legge più la
 * transazione. L'errore che esce è il limite di tempo, se è scaduto, altrimenti il primo in ordine di tempo, con il suo
 * passo (zip o upload): gli altri ne sono la conseguenza.
 */
async function writeZip(
  storage: Storage,
  ctx: { shopId: string },
  key: string,
  entries: ZipEntry[],
): Promise<{ sizeBytes: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new ExportBuildError('timeout', 'TimeLimit')), BUILD_TIME_LIMIT_MS);
  // Il primo errore è la causa: una voce che fallisce ferma il caricamento, e un caricamento che fallisce ferma lo ZIP.
  let first: { step: 'zip' | 'upload'; reason: unknown } | undefined;
  const noteFailure = (step: 'zip' | 'upload') => (reason: unknown) => {
    first ??= { step, reason };
    throw reason;
  };
  try {
    const zip = zipEntries(entries, { signal: controller.signal });
    const [written, uploaded] = await Promise.allSettled([
      zip.finished.catch(noteFailure('zip')),
      uploadStream(storage, ctx, key, zip.stream, ZIP_CONTENT_TYPE, { signal: controller.signal }).catch(
        noteFailure('upload'),
      ),
    ]);
    if (written.status === 'fulfilled' && uploaded.status === 'fulfilled') return uploaded.value;
    // Uno ZIP che non si è chiuso bene non resta nell'archivio, anche se il caricamento fosse finito.
    if (uploaded.status === 'fulfilled') await deleteAllVersions(storage, key).catch(() => undefined);
    if (controller.signal.aborted) throw new ExportBuildError('timeout', 'TimeLimit');
    throw new ExportBuildError(first?.step ?? 'zip', exportErrorCode(first?.reason));
  } finally {
    clearTimeout(timer);
  }
}

/** Costruisce l'esportazione: dalla presa in carico della riga alla riga ready (o all'esito che dice perché no). */
export async function buildExport(input: ExportBuildInput, storage: Storage): Promise<ExportBuildOutcome> {
  const { exportId, shopId } = input;
  const ctx = { shopId };
  const key = exportObjectKey(shopId, exportId);
  const claimed = await atStep('claim', () => claimExport(shopId, exportId));
  if (claimed === null) {
    if (!(await atStep('claim', () => exportShopExists(shopId)))) {
      await atStep('cleanup', () => deleteAllVersions(storage, key));
    }
    return { outcome: 'skipped' };
  }

  const written = await atStep('read', () =>
    withExportSnapshot(shopId, async (snapshot) => {
      if (!(await snapshot.shopExists())) return null;
      const tables = await exportTables((text, values) => snapshot.query(text, values));
      const shopColumns = exportableColumns('shops', await snapshot.shopColumns());
      const files = await atStep('files', () =>
        listShopFiles(storage, ctx, { excludePrefixes: [`${shopFilesPrefix(shopId)}exports/`] }),
      );
      return writeZip(storage, ctx, key, zipContent(snapshot, { shopColumns, tables, files }, storage, ctx));
    }),
  );
  if (written === null) return { outcome: 'skipped' };

  const completed = await atStep('complete', () =>
    completeExport(shopId, exportId, { objectKey: key, sizeBytes: written.sizeBytes }),
  );
  if (completed.status !== 'ready') {
    await atStep('cleanup', () => deleteAllVersions(storage, key));
    return completed.status === 'shop_deleted' ? { outcome: 'shop_deleted' } : { outcome: 'skipped' };
  }
  return {
    outcome: 'ready',
    sizeBytes: written.sizeBytes,
    expiresAt: completed.expiresAt,
    requestedBy: claimed.requestedBy,
  };
}

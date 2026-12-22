// La cancellazione di tutte le versioni di una cartella o di un file dell'archivio (05 BIL-013, §Lavori periodici per
// shops.purge e BIL-T09, note del piano: decisioni 11 e 13, «Controlli sul pacchetto installato», «Scelte fissate dai
// test» e correzioni della revisione del 13/12/2026, punto 2; 08 §Esportazione, nota di BIL-T09). La usano il lavoro
// shops.purge, admin:purge-test-shops e isolation-check con shopFilesPrefix(id), cioè shops/<id>/. OPS-T08 la userà
// anche con la chiave esatta di un'esportazione (shops/<id>/exports/<export_id>.zip, in exports.cleanup ed
// exports.build) e, in shops.purge, una seconda volta con shops/<id>/ dopo purge_shop (05 §Lavori periodici; 08
// §Esportazione). Accetta solo prefissi shops/<uuid minuscolo>/ seguiti al più da un percorso relativo senza segmenti
// vuoti, «.» o «..». Un prefisso che finisce con «/» è una cartella; uno senza «/» finale è un solo file, la chiave
// esatta: per S3 un prefisso è un semplice inizio di testo, e l'elenco di …/2026-12.zip comprende anche le chiavi
// vicine, come …/2026-12.zip.bak e …/2026-12.zip/parte.txt, che un file non tocca. Prima legge tutto l'elenco:
// ListObjectVersions paginato a mano con KeyMarker e VersionIdMarker (l'SDK non ha un paginatore per questo comando),
// versioni e delete marker, con una guardia contro i marcatori che si ripetono; se l'elenco non riesce non cancella
// nulla. Poi cancella, nell'ordine dell'elenco, tutte le voci di una cartella o quelle della chiave di un file, a
// blocchi di 1000 con DeleteObjects, VersionId e Quiet; se la richiesta è rifiutata (il CRC32 che l'SDK manda sempre
// per DeleteObjects non è mai stato provato su Hetzner) ripiega su DeleteObject per ogni voce di quel blocco, già
// provato da OPS-T03. Alla fine verifica: una cartella si rilegge con una lettura sola e deve risultare vuota, un file
// si rilegge per intero e non deve avere più voci della chiave. Un pageSize che non è un intero da 1 a 1000 è
// RangeError, prima di qualunque chiamata; tutti gli altri errori sono StorageError con il passo e un codice (di questo
// modulo, di S3 o di Node): mai prefisso, chiavi, versioni, bucket né il messaggio dell'SDK, che può contenerli.
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  type DeleteObjectsCommandOutput,
  ListObjectVersionsCommand,
  type ListObjectVersionsCommandInput,
  type ListObjectVersionsCommandOutput,
} from '@aws-sdk/client-s3';
import type { Storage } from './s3';

/**
 * Il passo in cui l'operazione sull'archivio si è fermata: per la cancellazione prefix, list, delete e verify; per la
 * scrittura e la lettura di un file (objects.ts, piano rivisto di BIL-T11, R4) key, put e get; per il link firmato di
 * download-url.ts (OPS-T08) sign.
 */
export type StorageStep = 'prefix' | 'list' | 'delete' | 'verify' | 'key' | 'put' | 'get' | 'sign';

/**
 * Un errore dell'archivio con il solo passo e il codice: InvalidPrefix, PaginationStuck, UnexpectedKey,
 * MissingVersionId, NotEmpty, DeleteFailed o UnknownError di questo modulo; oppure il codice dell'archivio
 * (AccessDenied, SlowDown…: il nome dell'errore dell'SDK, o il Code di un errore per oggetto di DeleteObjects),
 * TimeoutError per un tempo scaduto, il `code` di Node (ECONNREFUSED…) o, per un errore generico senza un `code` che
 * si possa scrivere, il suo nome (Error, TypeError…). Il messaggio non riporta mai prefisso, chiavi, versioni, bucket
 * né il testo dell'SDK.
 */
export class StorageError extends Error {
  static {
    this.prototype.name = 'StorageError';
  }

  constructor(
    readonly step: StorageStep,
    readonly code: string,
  ) {
    super(`Archivio dei file: passo ${step} non riuscito (codice ${code}).`);
  }
}

/** Le voci di ogni DeleteObjects: al più 1000, il massimo di S3. */
export const DELETE_BATCH_SIZE = 1000;

/** MaxKeys di una pagina dell'elenco: al più 1000, il massimo di S3 e il valore predefinito. */
const MAX_PAGE_SIZE = 1000;

/** L'inizio di ogni prefisso ammesso: shops/<uuid minuscolo, di qualunque versione>/. */
const SHOP_PREFIX = /^shops\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\//;

/** Un codice che si può scrivere nei log e negli avvisi: lettere, cifre e trattini bassi, come quelli di S3 e di Node. */
const SAFE_CODE = /^[A-Za-z0-9_]{1,64}$/;

/** I nomi delle classi d'errore di JavaScript, che non dicono nulla dell'archivio: per questi conta `code`. */
const GENERIC_NAMES: ReadonlySet<string> = new Set([
  'Error',
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
]);

/** Il prefisso dei file di un negozio. */
export function shopFilesPrefix(shopId: string): string {
  return `shops/${shopId}/`;
}

/**
 * Vero solo per shops/<uuid minuscolo>/ seguito al più da un percorso relativo di segmenti non vuoti, nessuno «.» o
 * «..», separati da «/» (con una «/» finale ammessa).
 */
export function isAllowedPrefix(prefix: string): boolean {
  const start = SHOP_PREFIX.exec(prefix);
  if (start === null) return false;
  const rest = prefix.slice(start[0].length);
  if (rest === '') return true;
  const path = rest.endsWith('/') ? rest.slice(0, -1) : rest;
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

export interface DeleteAllVersionsOptions {
  /** MaxKeys di ogni pagina dell'elenco (e della verifica di un file): un intero da 1 a 1000, predefinito 1000. */
  pageSize?: number;
}

/** Una versione o un delete marker da cancellare. */
interface ListedVersion {
  Key: string;
  VersionId: string;
}

/** Una versione o un delete marker di una pagina dell'elenco, come li dà l'archivio: Key e VersionId possono mancare. */
interface PageEntry {
  Key?: string;
  VersionId?: string;
}

/** I passi che leggono l'elenco: la lettura prima della cancellazione e la verifica finale. */
type ReadStep = Extract<StorageStep, 'list' | 'verify'>;

/** I marcatori da cui parte una pagina dell'elenco. */
type ListMarkers = Pick<ListObjectVersionsCommandInput, 'KeyMarker' | 'VersionIdMarker'>;

/** Il testo come codice, se si può scrivere; altrimenti undefined. */
function safeCode(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_CODE.test(value) ? value : undefined;
}

/**
 * Il codice di un errore lanciato dall'SDK, mai il messaggio. Prima il nome, se si può scrivere e non è quello di una
 * classe d'errore di JavaScript: per gli errori di S3 è il codice dell'archivio (AccessDenied, SlowDown, NoSuchBucket),
 * per i tempi scaduti TimeoutError (anche quando l'errore ha `code` ETIMEDOUT). Altrimenti la proprietà `code`, se si
 * può scrivere: gli errori di sistema di Node, che si chiamano solo Error, hanno ECONNREFUSED o ENOTFOUND. Altrimenti il
 * nome generico (Error, TypeError…). UnknownError per un valore che non è un Error, o se né il nome né `code` si
 * possono scrivere.
 */
export function storageErrorCode(error: unknown): string {
  if (!(error instanceof Error)) return 'UnknownError';
  const name = safeCode(error.name);
  if (name !== undefined && !GENERIC_NAMES.has(name)) return name;
  return safeCode((error as { code?: unknown }).code) ?? name ?? 'UnknownError';
}

/** Il risultato di `run`; un suo errore diventa StorageError(step, codice dell'errore). */
async function atStep<T>(step: StorageStep, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new StorageError(step, storageErrorCode(error));
  }
}

/** La chiave della voce, che deve iniziare con il prefisso: senza Key, o fuori dal prefisso, UnexpectedKey. */
function keyUnder(entry: PageEntry, prefix: string, step: ReadStep): string {
  const { Key } = entry;
  if (Key === undefined || !Key.startsWith(prefix)) throw new StorageError(step, 'UnexpectedKey');
  return Key;
}

/**
 * I marcatori della pagina dopo una pagina troncata: NextKeyMarker e NextVersionIdMarker. Senza NextKeyMarker, o con
 * una coppia di marcatori già usata in questa lettura (l'elenco non avanza), PaginationStuck al passo della lettura.
 */
function nextMarkers(page: ListObjectVersionsCommandOutput, used: Set<string>, step: ReadStep): ListMarkers {
  const keyMarker = page.NextKeyMarker;
  const versionIdMarker = page.NextVersionIdMarker === '' ? undefined : page.NextVersionIdMarker;
  if (keyMarker === undefined || keyMarker === '') throw new StorageError(step, 'PaginationStuck');
  const pair = JSON.stringify([keyMarker, versionIdMarker ?? null]);
  if (used.has(pair)) throw new StorageError(step, 'PaginationStuck');
  used.add(pair);
  return versionIdMarker === undefined
    ? { KeyMarker: keyMarker }
    : { KeyMarker: keyMarker, VersionIdMarker: versionIdMarker };
}

/**
 * Legge l'elenco del prefisso dall'inizio, a pagine di pageSize con KeyMarker e VersionIdMarker della pagina
 * precedente, e passa a `visit` le voci di ogni pagina, prima Versions e poi DeleteMarkers; una pagina troncata si
 * segue anche se è senza voci. La guardia dei marcatori è di questa lettura: parte vuota e ricorda tutte le coppie
 * usate, non solo quella della pagina precedente. Gli errori dell'SDK sono StorageError al passo della lettura.
 */
async function readAllPages(
  storage: Storage,
  prefix: string,
  pageSize: number,
  step: ReadStep,
  visit: (entry: PageEntry) => void,
): Promise<void> {
  const usedMarkers = new Set<string>();
  let markers: ListMarkers = {};
  for (;;) {
    const input = { Bucket: storage.bucket, Prefix: prefix, MaxKeys: pageSize, ...markers };
    const page = await atStep(step, () => storage.client.send(new ListObjectVersionsCommand(input)));
    for (const entry of [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]) visit(entry);
    if (page.IsTruncated !== true) return;
    markers = nextMarkers(page, usedMarkers, step);
  }
}

/**
 * Le voci da cancellare, nell'ordine dell'elenco: per una cartella tutte, per un file (`exactKey`, uguale al
 * prefisso) solo quelle con Key uguale alla chiave. Una voce senza Key o fuori dal prefisso è UnexpectedKey,
 * controllata per prima; le voci delle chiavi vicine di un file si saltano senza guardarne il VersionId; una voce da
 * cancellare senza VersionId, o con VersionId vuoto, è MissingVersionId.
 */
async function listAllVersions(
  storage: Storage,
  prefix: string,
  pageSize: number,
  exactKey: string | undefined,
): Promise<ListedVersion[]> {
  const listed: ListedVersion[] = [];
  await readAllPages(storage, prefix, pageSize, 'list', (entry) => {
    const key = keyUnder(entry, prefix, 'list');
    if (exactKey !== undefined && key !== exactKey) return;
    // Senza VersionId una DeleteObject creerebbe un delete marker invece di togliere la versione.
    const { VersionId } = entry;
    if (VersionId === undefined || VersionId === '') throw new StorageError('list', 'MissingVersionId');
    listed.push({ Key: key, VersionId });
  });
  return listed;
}

/**
 * Cancella un blocco con DeleteObjects; se la richiesta è rifiutata, con una DeleteObject per voce, nello stesso
 * ordine. Un errore per oggetto nella risposta è StorageError('delete', Code), o StorageError('delete',
 * 'DeleteFailed') se il Code manca o non si può scrivere.
 */
async function deleteBatch(storage: Storage, batch: readonly ListedVersion[]): Promise<void> {
  let output: DeleteObjectsCommandOutput;
  try {
    output = await storage.client.send(
      new DeleteObjectsCommand({
        Bucket: storage.bucket,
        Delete: { Objects: batch.map(({ Key, VersionId }) => ({ Key, VersionId })), Quiet: true },
      }),
    );
  } catch {
    for (const { Key, VersionId } of batch) {
      await atStep('delete', () =>
        storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key, VersionId })),
      );
    }
    return;
  }
  const failure = output.Errors?.[0];
  if (failure !== undefined) throw new StorageError('delete', safeCode(failure.Code) ?? 'DeleteFailed');
}

/**
 * La verifica di una cartella: rilegge il prefisso con una lettura sola (MaxKeys 1). Una versione o un delete marker
 * rimasti, o una pagina troncata anche senza voci, sono StorageError('verify', 'NotEmpty'), senza seguire le pagine.
 */
async function verifyEmpty(storage: Storage, prefix: string): Promise<void> {
  const page = await atStep('verify', () =>
    storage.client.send(new ListObjectVersionsCommand({ Bucket: storage.bucket, Prefix: prefix, MaxKeys: 1 })),
  );
  const left = (page.Versions?.length ?? 0) + (page.DeleteMarkers?.length ?? 0);
  if (left > 0 || page.IsTruncated === true) throw new StorageError('verify', 'NotEmpty');
}

/**
 * La verifica di un file: rilegge tutto l'elenco del prefisso (la chiave) dall'inizio, a pagine di pageSize, con una
 * guardia sua, che parte vuota e ricorda tutte le coppie: la verifica rilegge di proposito le pagine già lette
 * dall'elenco, con le stesse coppie di marcatori, che una guardia condivisa prenderebbe per un elenco che non avanza.
 * PaginationStuck, UnexpectedKey e gli errori dell'SDK si danno subito, al passo verify; solo dopo l'ultima pagina, se
 * una pagina qualunque aveva una voce con Key uguale alla chiave, con o senza VersionId, StorageError('verify',
 * 'NotEmpty'). Le chiavi vicine non contano. Una lettura con MaxKeys 1 non basta: la prima voce sarebbe della chiave
 * solo se l'archivio elencasse sempre nell'ordine binario delle chiavi, e per SeaweedFS non è provato.
 */
async function verifyKeyGone(storage: Storage, key: string, pageSize: number): Promise<void> {
  let left = false;
  await readAllPages(storage, key, pageSize, 'verify', (entry) => {
    if (keyUnder(entry, key, 'verify') === key) left = true;
  });
  if (left) throw new StorageError('verify', 'NotEmpty');
}

/**
 * Cancella tutte le versioni e tutti i delete marker di una cartella (un prefisso che finisce con «/») o di un file
 * (un prefisso senza «/» finale, la chiave esatta, senza le chiavi vicine) e restituisce quanti erano: per una
 * cartella le voci elencate, per un file le voci della chiave. Un prefisso non ammesso è StorageError('prefix',
 * 'InvalidPrefix') e un pageSize che non è un intero da 1 a 1000 RangeError, tutti e due prima di qualunque chiamata.
 * Senza voci da cancellare non chiama DeleteObjects, ma la verifica finale gira lo stesso: una cartella vuota, o un
 * file che non c'è (anche una sottocartella scritta senza «/», come shops/<id>/exports; shops/<id> senza «/» è un
 * prefisso non ammesso, InvalidPrefix), dà { deleted: 0 } senza errore.
 */
export async function deleteAllVersions(
  storage: Storage,
  prefix: string,
  options: DeleteAllVersionsOptions = {},
): Promise<{ deleted: number }> {
  if (!isAllowedPrefix(prefix)) throw new StorageError('prefix', 'InvalidPrefix');
  const pageSize = options.pageSize ?? MAX_PAGE_SIZE;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw new RangeError(`pageSize deve essere un intero da 1 a ${MAX_PAGE_SIZE}.`);
  }
  const exactKey = prefix.endsWith('/') ? undefined : prefix;
  const listed = await listAllVersions(storage, prefix, pageSize, exactKey);
  for (let start = 0; start < listed.length; start += DELETE_BATCH_SIZE) {
    await deleteBatch(storage, listed.slice(start, start + DELETE_BATCH_SIZE));
  }
  if (exactKey === undefined) await verifyEmpty(storage, prefix);
  else await verifyKeyGone(storage, exactKey, pageSize);
  return { deleted: listed.length };
}

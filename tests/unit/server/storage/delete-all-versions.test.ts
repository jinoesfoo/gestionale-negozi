import {
  DeleteObjectCommand,
  type DeleteObjectCommandInput,
  DeleteObjectsCommand,
  type DeleteObjectsCommandInput,
  ListObjectVersionsCommand,
  type ListObjectVersionsCommandInput,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import {
  DELETE_BATCH_SIZE,
  deleteAllVersions,
  isAllowedPrefix,
  shopFilesPrefix,
  StorageError,
  type StorageStep,
} from '@/server/storage/delete-all-versions';
import type { Storage } from '@/server/storage/s3';

// La cancellazione di tutte le versioni dei file di un negozio (05 §Lavori periodici, shops.purge; BIL-013; 05 BIL-T09,
// note del piano, decisione 11, e decisione 13 per «se i file non si cancellano il database non si tocca»; per i file
// singoli le correzioni della revisione del 13/12/2026, punto 2, e 08 §Esportazione, nota di BIL-T09).
// deleteAllVersions(storage, prefix, { pageSize }):
// - accetta solo prefissi shops/<uuid minuscolo>/ seguiti al più da un percorso relativo di segmenti non vuoti, né «.»
//   né «..» (quelli più profondi servono a OPS-T08): un altro prefisso è StorageError('prefix', 'InvalidPrefix') senza
//   nessuna chiamata; pageSize (MaxKeys di ogni pagina) è un intero da 1 a 1000, predefinito 1000, altrimenti
//   RangeError prima di qualunque chiamata;
// - un prefisso che finisce con «/» (compreso shops/<id>/) è una cartella; uno senza «/» finale è un solo file, la
//   chiave esatta. Per S3 un prefisso è solo un inizio di testo: l'elenco di …/2026-12.zip comprende anche le chiavi
//   vicine …/2026-12.zip.bak e …/2026-12.zip/parte.txt, quello di …/2026-1 anche 2026-10.zip, e un file non le tocca;
// - prima legge tutto l'elenco: ListObjectVersions paginato con KeyMarker e VersionIdMarker della pagina precedente,
//   versioni e delete marker. Dopo una pagina troncata con NextVersionIdMarker vuoto o assente la pagina dopo si
//   chiede con il solo KeyMarker (mai con un VersionIdMarker vuoto), e per la guardia il marcatore vuoto vale come
//   assente; una pagina troncata senza NextKeyMarker o con NextKeyMarker vuoto (subito, senza una lettura con KeyMarker
//   vuoto), o con una coppia di marcatori già usata (la guardia le ricorda tutte, non solo quella della pagina
//   precedente), è PaginationStuck, una voce senza Key o con una chiave fuori dal prefisso UnexpectedKey (controllata
//   per prima, prima del VersionId), una voce senza VersionId o con VersionId vuoto MissingVersionId, un errore
//   lanciato dall'archivio il suo codice (qui sotto); se l'elenco non riesce non cancella nulla. Per un file le voci
//   delle chiavi vicine si saltano senza controllarne il VersionId;
// - poi cancella, nell'ordine dell'elenco (per ogni pagina prima Versions, poi DeleteMarkers), a blocchi di
//   DELETE_BATCH_SIZE (1000) con DeleteObjects, VersionId e Quiet: per una cartella tutte le voci, per un file solo le
//   versioni e i delete marker con Key uguale alla chiave; un errore per oggetto (Errors) è StorageError('delete',
//   Code), o StorageError('delete', 'DeleteFailed') se Code manca, è vuoto, è più lungo di 64 caratteri o non è fatto
//   solo di lettere, cifre e _ (per esempio contiene la chiave); se DeleteObjects è rifiutata (eccezione: il CRC32 che
//   l'SDK manda sempre non è mai stato provato su Hetzner) ripiega su DeleteObject per ogni voce di quel blocco;
// - alla fine verifica. Una cartella si rilegge con una sola lettura con MaxKeys 1: una voce qualunque, o una pagina
//   troncata anche senza voci, è (verify, NotEmpty), senza seguire le pagine. Un file si rilegge tutto dall'inizio, a
//   pagine di pageSize con i marcatori come l'elenco e con una guardia sua, che parte vuota (rilegge di proposito le
//   coppie di marcatori già usate dall'elenco) e ricorda anche lei tutte le coppie; le pagine troncate si seguono anche
//   senza voci, PaginationStuck, UnexpectedKey e gli errori dell'SDK si danno subito al passo verify, e solo dopo
//   l'ultima pagina è NotEmpty se una pagina qualunque aveva una voce della chiave, con o senza VersionId (le chiavi
//   vicine non contano), anche se era fra quelle mandate a DeleteObjects;
// - restituisce { deleted }: per una cartella le voci elencate, per un file le voci della chiave.
// Il codice di un errore lanciato dall'archivio (lo stesso in ogni passo; la tabella dei codici è provata sulla prima
// lettura dell'elenco) è, nell'ordine: il nome dell'errore, se si può scrivere (lettere, cifre e _, al più 64
// caratteri) e non è quello di una classe d'errore di JavaScript (Error, AggregateError, EvalError, RangeError,
// ReferenceError, SyntaxError, TypeError, URIError), cioè il codice di S3 (AccessDenied, SlowDown) o TimeoutError
// per i tempi scaduti dell'SDK, anche quando l'errore ha code ETIMEDOUT o ECONNRESET; altrimenti la proprietà code,
// se si può scrivere: il codice di Node (ECONNREFUSED, ENOTFOUND, anche di un AggregateError; ERR_INVALID_ARG_TYPE di
// un TypeError), anche quando il nome non si può scrivere; altrimenti il nome generico (Error, TypeError);
// UnknownError per un valore lanciato che non è un Error (un oggetto qualunque, anche con name e code, o null) e per
// un nome che non si può scrivere (con la chiave, con i trattini dell'id del negozio, o di 65 lettere) senza un code
// che si possa scrivere.
// Il messaggio di StorageError nomina passo e codice, mai prefisso, chiavi, versioni, bucket o testo dell'SDK. Qui
// l'archivio è un secchio versionato in memoria, con la paginazione di S3 (pagine di MaxKeys voci, versioni e delete
// marker insieme, marcatori dell'ultima voce), che registra le chiamate; le prove sull'emulatore vero sono in
// tests/integration/worker/storage.test.ts.

/** Id uuidv7, come quelli di shops (DEFAULT uuidv7()). */
const SHOP = '019b2f4a-8c3d-7e1f-a2b3-c4d5e6f7a8b9';
/** Id uuidv4 di un altro negozio. */
const OTHER = '3f2b8c1e-5d4a-4b6f-9e7d-1a2b3c4d5e6f';
const PREFIX = `shops/${SHOP}/`;
const OTHER_PREFIX = `shops/${OTHER}/`;
const BUCKET = 'secchio-prova-bilt09';
/** Il segno di ogni VersionId delle prove: un messaggio di StorageError non deve mai contenerlo. */
const VERSION_MARK = 'qvx';
/** Il testo dei messaggi d'errore dell'SDK finto: un messaggio di StorageError non deve mai contenerlo. */
const SDK_DETAIL = 'dettaglio-riservato-sdk';

/** Una versione o un delete marker del secchio finto. */
interface Entry {
  Key: string;
  VersionId: string;
  marker: boolean;
}

let versionCounter = 0;
const nextVersionId = () => {
  versionCounter += 1;
  return `${VERSION_MARK}${String(versionCounter).padStart(6, '0')}`;
};
const version = (key: string): Entry => ({ Key: key, VersionId: nextVersionId(), marker: false });
const deleteMarker = (key: string): Entry => ({ Key: key, VersionId: nextVersionId(), marker: true });
const idOf = ({ Key, VersionId }: Entry) => ({ Key, VersionId });
/** Ordine per chiave e VersionId (per unità di codice, senza regole della lingua), per confrontare insiemi. */
const byKeyAndVersion = (a: { Key?: string; VersionId?: string }, b: { Key?: string; VersionId?: string }) => {
  const left = `${a.Key} ${a.VersionId}`;
  const right = `${b.Key} ${b.VersionId}`;
  return left < right ? -1 : left > right ? 1 : 0;
};

/** Un errore come quelli dell'SDK: il nome è il codice di S3, il messaggio contiene bucket e prefisso. */
const sdkError = (name: string) =>
  new S3ServiceException({
    name,
    $fault: 'client',
    $metadata: { httpStatusCode: 400 },
    message: `${SDK_DETAIL}: ${BUCKET} ${PREFIX}`,
  });

type Call =
  | { command: 'ListObjectVersions'; input: ListObjectVersionsCommandInput }
  | { command: 'DeleteObjects'; input: DeleteObjectsCommandInput }
  | { command: 'DeleteObject'; input: DeleteObjectCommandInput };

/** Una pagina di ListObjectVersions, anche malformata. */
interface ListPage {
  IsTruncated?: boolean;
  NextKeyMarker?: string;
  NextVersionIdMarker?: string;
  Versions?: { Key?: string; VersionId?: string }[];
  DeleteMarkers?: { Key?: string; VersionId?: string }[];
}

/** L'ultima pagina dell'elenco, con le sole voci date in Versions o in DeleteMarkers. */
const lastPageWith = (field: 'Versions' | 'DeleteMarkers', items: { Key?: string; VersionId?: string }[]): ListPage =>
  field === 'Versions' ? { IsTruncated: false, Versions: items } : { IsTruncated: false, DeleteMarkers: items };

/** Oltre questo numero di chiamate il secchio finto risponde con un errore: ferma un ciclo senza fine. */
const CALL_LIMIT = 5_000;

/** Un secchio versionato in memoria, con la paginazione di S3, che registra ogni chiamata. */
class FakeBucket {
  readonly calls: Call[] = [];
  /** Le versioni e i delete marker, nell'ordine dell'elenco (chiave, poi dalla versione più recente). */
  entries: Entry[];
  /** Se restituisce una pagina, la chiamata di elenco numero `index` (da 0) risponde così invece che dal secchio. */
  listPage?: (input: ListObjectVersionsCommandInput, index: number) => ListPage | undefined;
  /** Prima di ogni DeleteObjects (numero `index`): può lanciare, o restituire la risposta senza cancellare nulla. */
  deleteObjects?: (input: DeleteObjectsCommandInput, index: number) => object | undefined;
  /** Prima di ogni DeleteObject (numero `index`): può lanciare. */
  deleteObject?: (input: DeleteObjectCommandInput, index: number) => void;

  constructor(entries: readonly Entry[]) {
    this.entries = [...entries];
  }

  storage(): Storage {
    const send = (command: unknown): Promise<unknown> => this.send(command);
    return { client: { send } as unknown as Storage['client'], bucket: BUCKET };
  }

  /** Gli input delle chiamate del comando dato, nell'ordine. */
  inputsOf(command: 'ListObjectVersions'): ListObjectVersionsCommandInput[];
  inputsOf(command: 'DeleteObjects'): DeleteObjectsCommandInput[];
  inputsOf(command: 'DeleteObject'): DeleteObjectCommandInput[];
  inputsOf(command: Call['command']): Call['input'][] {
    return this.calls.filter((call) => call.command === command).map((call) => call.input);
  }

  commands(): string[] {
    return this.calls.map((call) => call.command);
  }

  /** Le voci rimaste sotto il prefisso. */
  remaining(prefix: string): Entry[] {
    return this.entries.filter((entry) => entry.Key.startsWith(prefix));
  }

  private async send(command: unknown): Promise<unknown> {
    if (this.calls.length >= CALL_LIMIT) throw new Error('Troppe chiamate al secchio finto: un ciclo senza fine?');
    if (command instanceof ListObjectVersionsCommand) {
      const index = this.inputsOf('ListObjectVersions').length;
      this.calls.push({ command: 'ListObjectVersions', input: command.input });
      this.checkBucket(command.input.Bucket);
      return { $metadata: {}, ...(this.listPage?.(command.input, index) ?? this.list(command.input)) };
    }
    if (command instanceof DeleteObjectsCommand) {
      const index = this.inputsOf('DeleteObjects').length;
      this.calls.push({ command: 'DeleteObjects', input: command.input });
      this.checkBucket(command.input.Bucket);
      const response = this.deleteObjects?.(command.input, index);
      if (response !== undefined) return { $metadata: {}, ...response };
      for (const object of command.input.Delete?.Objects ?? []) this.remove(object.Key, object.VersionId);
      return { $metadata: {} };
    }
    if (command instanceof DeleteObjectCommand) {
      const index = this.inputsOf('DeleteObject').length;
      this.calls.push({ command: 'DeleteObject', input: command.input });
      this.checkBucket(command.input.Bucket);
      this.deleteObject?.(command.input, index);
      this.remove(command.input.Key, command.input.VersionId);
      return { $metadata: {} };
    }
    throw new Error('Comando inatteso per il secchio finto.');
  }

  private checkBucket(bucket: string | undefined): void {
    if (bucket !== BUCKET) throw sdkError('NoSuchBucket');
  }

  private remove(key: string | undefined, versionId: string | undefined): void {
    this.entries = this.entries.filter((entry) => entry.Key !== key || entry.VersionId !== versionId);
  }

  /** ListObjectVersions come S3: le voci dopo i marcatori, al più MaxKeys, con i marcatori dell'ultima se tronca. */
  private list(input: ListObjectVersionsCommandInput): ListPage {
    const matching = this.entries.filter((entry) => entry.Key.startsWith(input.Prefix ?? ''));
    let start = 0;
    const keyMarker = input.KeyMarker;
    if (keyMarker !== undefined && input.VersionIdMarker !== undefined) {
      start = matching.findIndex((entry) => entry.Key === keyMarker && entry.VersionId === input.VersionIdMarker) + 1;
      if (start === 0) throw sdkError('InvalidArgument');
    } else if (keyMarker !== undefined) {
      // Senza VersionIdMarker S3 riparte dopo tutte le versioni della chiave.
      start = matching.findLastIndex((entry) => entry.Key <= keyMarker) + 1;
    }
    const max = input.MaxKeys ?? 1000;
    const page = matching.slice(start, start + max);
    const truncated = start + max < matching.length;
    const last = page.at(-1);
    const versions = page.filter((entry) => !entry.marker).map(idOf);
    const markers = page.filter((entry) => entry.marker).map(idOf);
    return {
      IsTruncated: truncated,
      ...(truncated && last !== undefined ? { NextKeyMarker: last.Key, NextVersionIdMarker: last.VersionId } : {}),
      ...(versions.length > 0 ? { Versions: versions } : {}),
      ...(markers.length > 0 ? { DeleteMarkers: markers } : {}),
    };
  }
}

/** L'errore lanciato da `run`, sincrono o asincrono. */
async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('La chiamata doveva fallire.');
}

/**
 * L'errore di `run` è uno StorageError con il passo e il codice dati, e il messaggio li nomina senza riportare id dei
 * negozi, bucket, VersionId, testo dell'SDK né i frammenti in più.
 */
async function expectStorageError(
  run: () => Promise<unknown>,
  step: StorageStep,
  code: string,
  extraFragments: readonly string[] = [],
): Promise<void> {
  const error = await errorOf(run);
  expect(error).toBeInstanceOf(StorageError);
  expect(error).toBeInstanceOf(Error);
  const storageError = error as StorageError;
  expect({ name: storageError.name, step: storageError.step, code: storageError.code }).toEqual({
    name: 'StorageError',
    step,
    code,
  });
  expect(storageError.message).toContain(step);
  expect(storageError.message).toContain(code);
  for (const fragment of [SHOP, SHOP.toUpperCase(), OTHER, BUCKET, VERSION_MARK, SDK_DETAIL, ...extraFragments]) {
    expect(storageError.message).not.toContain(fragment);
  }
}

/** Le voci di un negozio con più versioni, delete marker, una chiave annidata e l'oggetto «cartella». */
function shopEntries(): Entry[] {
  return [
    version(PREFIX),
    version(`${PREFIX}a.txt`),
    version(`${PREFIX}a.txt`),
    deleteMarker(`${PREFIX}b.txt`),
    version(`${PREFIX}b.txt`),
    version(`${PREFIX}fiscale/2026/doc.txt`),
  ];
}

/** `count` versioni di chiavi diverse sotto il prefisso, già nell'ordine dell'elenco. */
function manyVersions(count: number): Entry[] {
  return Array.from({ length: count }, (_, i) => version(`${PREFIX}file-${String(i).padStart(5, '0')}.txt`));
}

const verification = { Bucket: BUCKET, Prefix: PREFIX, MaxKeys: 1 };

/** La chiave di un file del negozio: un prefisso senza «/» finale, che vale solo per questa chiave. */
const FILE_KEY = `${PREFIX}exports/2026-12.zip`;
/** Pezzi della chiave del file che un messaggio di StorageError non deve contenere. */
const FILE_FRAGMENTS = ['exports', '2026-12', '.zip'];
/** Una pagina dell'elenco del file con pageSize 2, senza marcatori o dopo la voce data. */
const filePage = { Bucket: BUCKET, Prefix: FILE_KEY, MaxKeys: 2 };
const fileAfter = (entry: Entry) => ({ ...filePage, KeyMarker: entry.Key, VersionIdMarker: entry.VersionId });

/** I dati «a pagine» di un file, le voci della chiave e quelle delle chiavi vicine. */
interface PagedFile {
  v1: Entry;
  v2: Entry;
  marker: Entry;
  bak: Entry;
  old: Entry;
  part: Entry;
  /** Tutte le voci, nell'ordine dell'elenco. */
  entries: Entry[];
  /** Le voci della chiave, nell'ordine di lettura (per ogni pagina prima Versions, poi DeleteMarkers). */
  key: Entry[];
  /** Le voci delle chiavi vicine, che devono restare. */
  neighbours: Entry[];
}

/**
 * I dati «a pagine» del piano, in quest'ordine: v1, v2 e un delete marker della chiave, poi una versione ciascuna di
 * …/2026-12.zip.bak, …/2026-12.zip.old e …/2026-12.zip/parte.txt. Le chiavi sono nell'ordine binario di S3 («.» viene
 * prima di «/»); per la stessa chiave S3 elencherebbe invece dalla voce più recente (delete marker, v2, v1), come nel
 * caso dell'ordine degli Objects: il secchio finto segue l'ordine dell'array. Con pageSize 2 l'elenco del file è di tre
 * pagine: [v1, v2], [delete marker, …zip.bak] e
 * […zip.old, …zip/parte.txt]; dopo la cancellazione la verifica legge […zip.bak, …zip.old] e […zip/parte.txt]. Le
 * letture di ListObjectVersions sono quindi, da 0: tre dell'elenco (0, 1, 2) e due della verifica (3, 4).
 */
function pagedFile(): PagedFile {
  const v1 = version(FILE_KEY);
  const v2 = version(FILE_KEY);
  const marker = deleteMarker(FILE_KEY);
  const bak = version(`${FILE_KEY}.bak`);
  const old = version(`${FILE_KEY}.old`);
  const part = version(`${FILE_KEY}/parte.txt`);
  return {
    v1,
    v2,
    marker,
    bak,
    old,
    part,
    entries: [v1, v2, marker, bak, old, part],
    key: [v1, v2, marker],
    neighbours: [bak, old, part],
  };
}

describe('shopFilesPrefix, DELETE_BATCH_SIZE e StorageError (BIL-013)', () => {
  it('BIL-013: il prefisso dei file di un negozio è shops/<id>/ ed è ammesso; i blocchi di DeleteObjects sono da 1000', () => {
    expect(shopFilesPrefix(SHOP)).toBe(`shops/${SHOP}/`);
    expect(shopFilesPrefix(OTHER)).toBe(`shops/${OTHER}/`);
    expect(isAllowedPrefix(shopFilesPrefix(SHOP))).toBe(true);
    expect(DELETE_BATCH_SIZE).toBe(1000);
  });

  it('BIL-013: StorageError porta passo e codice, si chiama StorageError e il messaggio li nomina', () => {
    const error = new StorageError('list', 'PaginationStuck');
    expect(error).toBeInstanceOf(Error);
    expect({ name: error.name, step: error.step, code: error.code }).toEqual({
      name: 'StorageError',
      step: 'list',
      code: 'PaginationStuck',
    });
    expect(error.message).toContain('list');
    expect(error.message).toContain('PaginationStuck');
  });
});

const ALLOWED = [
  { label: 'di un negozio (uuidv7)', prefix: `shops/${SHOP}/` },
  { label: 'di un negozio (uuidv4)', prefix: `shops/${OTHER}/` },
  { label: 'di una cartella del negozio', prefix: `shops/${SHOP}/exports/` },
  { label: 'di un file del negozio', prefix: `shops/${SHOP}/exports/2026-12.zip` },
  { label: 'di una cartella annidata', prefix: `shops/${SHOP}/fiscale/2026/` },
];

const REFUSED = [
  { label: 'vuoto', prefix: '' },
  { label: '«shops»', prefix: 'shops' },
  { label: '«shops/»', prefix: 'shops/' },
  { label: 'senza la barra dopo l’id', prefix: `shops/${SHOP}` },
  { label: 'con l’id in maiuscolo', prefix: `shops/${SHOP.toUpperCase()}/` },
  { label: 'con la barra iniziale', prefix: `/shops/${SHOP}/` },
  { label: 'dentro un’altra cartella', prefix: `x/shops/${SHOP}/` },
  { label: 'con un id che non è un uuid', prefix: 'shops/not-a-uuid/' },
  { label: 'con un carattere dopo l’uuid', prefix: `shops/${SHOP}x/` },
  { label: 'con un segmento vuoto', prefix: `shops/${SHOP}//x` },
  { label: 'con un segmento vuoto finale', prefix: `shops/${SHOP}/x//` },
  { label: 'con «..» verso un altro negozio', prefix: `shops/${SHOP}/../${OTHER}/` },
  { label: 'con «..» finale', prefix: `shops/${SHOP}/x/..` },
  { label: 'con «.»', prefix: `shops/${SHOP}/./x` },
];

describe('isAllowedPrefix (BIL-013)', () => {
  it.each(ALLOWED)('BIL-013: ammette il prefisso $label', ({ prefix }) => {
    expect(isAllowedPrefix(prefix)).toBe(true);
  });

  it.each(REFUSED)('BIL-013: rifiuta il prefisso $label', ({ prefix }) => {
    expect(isAllowedPrefix(prefix)).toBe(false);
  });

  it.each(REFUSED)(
    'BIL-013: deleteAllVersions rifiuta il prefisso $label con StorageError(prefix, InvalidPrefix) senza chiamare l’archivio',
    async ({ prefix }) => {
      const fake = new FakeBucket([...shopEntries(), version(`${OTHER_PREFIX}a.txt`)]);
      const extra = prefix.length > 'shops/'.length ? [prefix, 'not-a-uuid'] : ['not-a-uuid'];
      await expectStorageError(() => deleteAllVersions(fake.storage(), prefix), 'prefix', 'InvalidPrefix', extra);
      expect(fake.calls).toEqual([]);
      expect(fake.entries).toHaveLength(7);
    },
  );
});

describe('deleteAllVersions (BIL-013)', () => {
  it('BIL-013: cancella con il loro VersionId tutte le versioni e i delete marker sotto il prefisso, con Quiet, e lascia i file degli altri negozi', async () => {
    const entries = shopEntries();
    const other = version(`${OTHER_PREFIX}a.txt`);
    const fake = new FakeBucket([...entries, other]);

    expect(await deleteAllVersions(fake.storage(), PREFIX)).toEqual({ deleted: 6 });

    expect(fake.commands()).toEqual(['ListObjectVersions', 'DeleteObjects', 'ListObjectVersions']);
    expect(fake.inputsOf('ListObjectVersions')).toEqual([
      { Bucket: BUCKET, Prefix: PREFIX, MaxKeys: 1000 },
      verification,
    ]);
    const [batch] = fake.inputsOf('DeleteObjects');
    expect(batch).toMatchObject({ Bucket: BUCKET, Delete: { Quiet: true } });
    expect([...(batch?.Delete?.Objects ?? [])].sort(byKeyAndVersion)).toEqual(entries.map(idOf).sort(byKeyAndVersion));
    expect(fake.remaining(PREFIX)).toEqual([]);
    expect(fake.remaining(OTHER_PREFIX)).toEqual([other]);
  });

  it('BIL-013: legge l’elenco a pagine di pageSize con KeyMarker e VersionIdMarker della pagina precedente (anche sulla stessa chiave), tutto prima di cancellare', async () => {
    const entries = [
      version(`${PREFIX}a.txt`),
      version(`${PREFIX}a.txt`),
      version(`${PREFIX}a.txt`),
      version(`${PREFIX}a.txt`),
      deleteMarker(`${PREFIX}b.txt`),
      version(`${PREFIX}b.txt`),
      version(`${PREFIX}c.txt`),
    ];
    const fake = new FakeBucket(entries);

    expect(await deleteAllVersions(fake.storage(), PREFIX, { pageSize: 2 })).toEqual({ deleted: 7 });

    const page = { Bucket: BUCKET, Prefix: PREFIX, MaxKeys: 2 };
    const after = (entry: Entry) => ({ ...page, KeyMarker: entry.Key, VersionIdMarker: entry.VersionId });
    expect(fake.inputsOf('ListObjectVersions')).toEqual([
      page,
      after(entries[1]!),
      after(entries[3]!),
      after(entries[5]!),
      verification,
    ]);
    expect(fake.commands()).toEqual([
      'ListObjectVersions',
      'ListObjectVersions',
      'ListObjectVersions',
      'ListObjectVersions',
      'DeleteObjects',
      'ListObjectVersions',
    ]);
    const [batch] = fake.inputsOf('DeleteObjects');
    expect([...(batch?.Delete?.Objects ?? [])].sort(byKeyAndVersion)).toEqual(entries.map(idOf).sort(byKeyAndVersion));
    expect(fake.remaining(PREFIX)).toEqual([]);
  });

  it.each([1, 1000])('BIL-013: pageSize %i è ammesso ed è il MaxKeys di ogni pagina dell’elenco', async (pageSize) => {
    const fake = new FakeBucket([version(`${PREFIX}a.txt`), deleteMarker(`${PREFIX}b.txt`), version(`${PREFIX}c.txt`)]);
    expect(await deleteAllVersions(fake.storage(), PREFIX, { pageSize })).toEqual({ deleted: 3 });
    const lists = fake.inputsOf('ListObjectVersions');
    expect(lists.at(-1)).toEqual(verification);
    expect(lists.slice(0, -1).map((input) => input.MaxKeys)).toEqual(pageSize === 1 ? [1, 1, 1] : [1000]);
    expect(fake.remaining(PREFIX)).toEqual([]);
  });

  it.each([0, -1, 1001, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'BIL-013: pageSize %s non è un intero da 1 a 1000: RangeError prima di qualunque chiamata',
    async (pageSize) => {
      const fake = new FakeBucket(shopEntries());
      expect(await errorOf(() => deleteAllVersions(fake.storage(), PREFIX, { pageSize }))).toBeInstanceOf(RangeError);
      expect(fake.calls).toEqual([]);
    },
  );

  it('BIL-013: 2500 versioni si cancellano con tre DeleteObjects da 1000, 1000 e 500, nell’ordine dell’elenco, con Quiet', async () => {
    const entries = manyVersions(2500);
    const ids = entries.map(idOf);
    const fake = new FakeBucket(entries);

    expect(await deleteAllVersions(fake.storage(), PREFIX)).toEqual({ deleted: 2500 });

    expect(fake.inputsOf('DeleteObjects')).toEqual([
      { Bucket: BUCKET, Delete: { Objects: ids.slice(0, 1000), Quiet: true } },
      { Bucket: BUCKET, Delete: { Objects: ids.slice(1000, 2000), Quiet: true } },
      { Bucket: BUCKET, Delete: { Objects: ids.slice(2000), Quiet: true } },
    ]);
    expect(fake.commands()).toEqual([
      'ListObjectVersions',
      'ListObjectVersions',
      'ListObjectVersions',
      'DeleteObjects',
      'DeleteObjects',
      'DeleteObjects',
      'ListObjectVersions',
    ]);
    expect(fake.inputsOf('DeleteObject')).toEqual([]);
    expect(fake.remaining(PREFIX)).toEqual([]);
  });

  it('BIL-013: una risposta di DeleteObjects con Errors vuoto non è un errore', async () => {
    const fake = new FakeBucket(shopEntries());
    fake.deleteObjects = (input) => {
      for (const object of input.Delete?.Objects ?? []) {
        fake.entries = fake.entries.filter((entry) => entry.Key !== object.Key || entry.VersionId !== object.VersionId);
      }
      return { Errors: [] };
    };
    expect(await deleteAllVersions(fake.storage(), PREFIX)).toEqual({ deleted: 6 });
    expect(fake.remaining(PREFIX)).toEqual([]);
  });

  it.each([
    { label: 'con il Code AccessDenied', error: { Code: 'AccessDenied' }, code: 'AccessDenied' },
    { label: 'senza Code', error: {}, code: 'DeleteFailed' },
  ])(
    'BIL-013: un errore per oggetto nella risposta di DeleteObjects ($label) è StorageError(delete, $code), senza ripiego né verifica',
    async ({ error, code }) => {
      const entries = shopEntries();
      const fake = new FakeBucket(entries);
      fake.deleteObjects = () => ({
        Errors: [
          { Key: entries[1]!.Key, VersionId: entries[1]!.VersionId, Message: `${SDK_DETAIL} ${BUCKET}`, ...error },
        ],
      });
      await expectStorageError(() => deleteAllVersions(fake.storage(), PREFIX), 'delete', code);
      expect(fake.commands()).toEqual(['ListObjectVersions', 'DeleteObjects']);
    },
  );

  // Il Code di Errors è testo del server: se non si può scrivere vale DeleteFailed, così una chiave o un prefisso non
  // finiscono nel messaggio, nel log o nell'avviso (caso aggiunto in fase test il 14/12/2026).
  it.each([
    { label: 'con il Code vuoto', error: { Code: '' } },
    { label: 'con un Code che contiene la chiave', error: { Code: `Negato:${PREFIX}a.txt` } },
    { label: 'con un Code di 65 lettere', error: { Code: 'A'.repeat(65) } },
  ])(
    'BIL-013: un errore per oggetto nella risposta di DeleteObjects ($label) è StorageError(delete, DeleteFailed), senza ripiego né verifica',
    async ({ error }) => {
      const entries = shopEntries();
      const fake = new FakeBucket(entries);
      fake.deleteObjects = () => ({
        Errors: [
          { Key: entries[1]!.Key, VersionId: entries[1]!.VersionId, Message: `${SDK_DETAIL} ${BUCKET}`, ...error },
        ],
      });

      await expectStorageError(() => deleteAllVersions(fake.storage(), PREFIX), 'delete', 'DeleteFailed', [
        'Negato',
        'AAAA',
      ]);
      expect(fake.commands()).toEqual(['ListObjectVersions', 'DeleteObjects']);
    },
  );

  it('BIL-013: se DeleteObjects è rifiutata (eccezione) ripiega su DeleteObject con Bucket, Key e VersionId per ogni voce del blocco, nell’ordine, e riesce', async () => {
    const entries = shopEntries();
    const fake = new FakeBucket(entries);
    fake.deleteObjects = () => {
      throw sdkError('NotImplemented');
    };

    expect(await deleteAllVersions(fake.storage(), PREFIX)).toEqual({ deleted: 6 });

    const [batch] = fake.inputsOf('DeleteObjects');
    const objects = batch?.Delete?.Objects ?? [];
    expect([...objects].sort(byKeyAndVersion)).toEqual(entries.map(idOf).sort(byKeyAndVersion));
    expect(fake.inputsOf('DeleteObject')).toEqual(
      objects.map((object) => ({ Bucket: BUCKET, Key: object.Key, VersionId: object.VersionId })),
    );
    expect(fake.commands()).toEqual([
      'ListObjectVersions',
      'DeleteObjects',
      ...Array<string>(6).fill('DeleteObject'),
      'ListObjectVersions',
    ]);
    expect(fake.inputsOf('ListObjectVersions').at(-1)).toEqual(verification);
    expect(fake.remaining(PREFIX)).toEqual([]);
  });

  it('BIL-013: il ripiego vale solo per il blocco rifiutato: con 2500 versioni e il secondo DeleteObjects rifiutato, DeleteObject per le sue 1000 voci e DeleteObjects per gli altri blocchi', async () => {
    const entries = manyVersions(2500);
    const ids = entries.map(idOf);
    const fake = new FakeBucket(entries);
    fake.deleteObjects = (_input, index) => {
      if (index === 1) throw sdkError('InvalidRequest');
      return undefined;
    };

    expect(await deleteAllVersions(fake.storage(), PREFIX)).toEqual({ deleted: 2500 });

    expect(fake.inputsOf('DeleteObjects').map((input) => input.Delete?.Objects)).toEqual([
      ids.slice(0, 1000),
      ids.slice(1000, 2000),
      ids.slice(2000),
    ]);
    expect(fake.inputsOf('DeleteObject')).toEqual(ids.slice(1000, 2000).map((id) => ({ Bucket: BUCKET, ...id })));
    expect(fake.commands()).toEqual([
      'ListObjectVersions',
      'ListObjectVersions',
      'ListObjectVersions',
      'DeleteObjects',
      'DeleteObjects',
      ...Array<string>(1000).fill('DeleteObject'),
      'DeleteObjects',
      'ListObjectVersions',
    ]);
    expect(fake.remaining(PREFIX)).toEqual([]);
  });

  it('BIL-013: se anche DeleteObject del ripiego fallisce l’errore è StorageError(delete, nome dell’errore) e la verifica non parte', async () => {
    const fake = new FakeBucket(shopEntries());
    fake.deleteObjects = () => {
      throw sdkError('NotImplemented');
    };
    fake.deleteObject = (_input, index) => {
      if (index === 1) throw sdkError('AccessDenied');
    };

    await expectStorageError(() => deleteAllVersions(fake.storage(), PREFIX), 'delete', 'AccessDenied');
    expect(fake.inputsOf('ListObjectVersions')).toHaveLength(1);
    expect(fake.commands().slice(0, 4)).toEqual([
      'ListObjectVersions',
      'DeleteObjects',
      'DeleteObject',
      'DeleteObject',
    ]);
  });

  it.each([
    { label: 'una versione', entry: () => version(`${PREFIX}caricato-durante.txt`) },
    { label: 'un delete marker', entry: () => deleteMarker(`${PREFIX}caricato-durante.txt`) },
  ])(
    'BIL-013: se alla verifica finale (MaxKeys 1) sotto il prefisso resta $label è StorageError(verify, NotEmpty)',
    async ({ entry }) => {
      const fake = new FakeBucket(shopEntries());
      const late = entry();
      // Un file caricato mentre la cancellazione era in corso: non era nell'elenco, quindi resta.
      fake.deleteObjects = () => {
        fake.entries.push(late);
        return undefined;
      };

      await expectStorageError(() => deleteAllVersions(fake.storage(), PREFIX), 'verify', 'NotEmpty', [late.Key]);
      expect(fake.inputsOf('ListObjectVersions').at(-1)).toEqual(verification);
      expect(fake.remaining(PREFIX)).toEqual([late]);
    },
  );

  it('BIL-013: un errore dell’SDK nella verifica finale è StorageError(verify, nome dell’errore)', async () => {
    const fake = new FakeBucket(shopEntries());
    fake.listPage = (_input, index) => {
      if (index === 1) throw sdkError('InternalError');
      return undefined;
    };
    await expectStorageError(() => deleteAllVersions(fake.storage(), PREFIX), 'verify', 'InternalError');
    expect(fake.commands()).toEqual(['ListObjectVersions', 'DeleteObjects', 'ListObjectVersions']);
  });

  it('BIL-013: una pagina troncata senza NextKeyMarker è StorageError(list, PaginationStuck), e non si cancella nulla', async () => {
    const entries = shopEntries();
    const fake = new FakeBucket(entries);
    fake.listPage = () => ({ IsTruncated: true, Versions: [idOf(entries[0]!)] });

    await expectStorageError(() => deleteAllVersions(fake.storage(), PREFIX), 'list', 'PaginationStuck');
    expect(fake.inputsOf('DeleteObjects')).toEqual([]);
    expect(fake.inputsOf('DeleteObject')).toEqual([]);
    expect(fake.entries).toEqual(entries);
  });

  it('BIL-013: una pagina con gli stessi KeyMarker e VersionIdMarker della precedente è StorageError(list, PaginationStuck), e non si cancella nulla', async () => {
    const entries = shopEntries();
    const fake = new FakeBucket(entries);
    const stuck = entries[1]!;
    fake.listPage = (_input, index) => ({
      IsTruncated: true,
      NextKeyMarker: stuck.Key,
      NextVersionIdMarker: stuck.VersionId,
      Versions: [idOf(entries[index % entries.length]!)],
    });

    await expectStorageError(
      () => deleteAllVersions(fake.storage(), PREFIX, { pageSize: 2 }),
      'list',
      'PaginationStuck',
    );
    expect(fake.inputsOf('ListObjectVersions')[1]).toEqual({
      Bucket: BUCKET,
      Prefix: PREFIX,
      MaxKeys: 2,
      KeyMarker: stuck.Key,
      VersionIdMarker: stuck.VersionId,
    });
    expect(fake.inputsOf('DeleteObjects')).toEqual([]);
    expect(fake.inputsOf('DeleteObject')).toEqual([]);
    expect(fake.entries).toEqual(entries);
  });

  it.each([
    { field: 'Versions', key: `${OTHER_PREFIX}intruso.txt` },
    { field: 'DeleteMarkers', key: `${OTHER_PREFIX}intruso.txt` },
    { field: 'Versions', key: `shops/${SHOP}` },
  ] as const)(
    'BIL-013: una voce in $field con una chiave fuori dal prefisso è StorageError(list, UnexpectedKey), e non si cancella nulla anche se la prima pagina era buona',
    async ({ field, key }) => {
      const entries = shopEntries();
      const fake = new FakeBucket(entries);
      const intruder = { Key: key, VersionId: nextVersionId() };
      fake.listPage = (_input, index) => (index === 1 ? lastPageWith(field, [intruder]) : undefined);

      await expectStorageError(
        () => deleteAllVersions(fake.storage(), PREFIX, { pageSize: 2 }),
        'list',
        'UnexpectedKey',
        ['intruso'],
      );
      expect(fake.inputsOf('ListObjectVersions')).toHaveLength(2);
      expect(fake.inputsOf('DeleteObjects')).toEqual([]);
      expect(fake.inputsOf('DeleteObject')).toEqual([]);
      expect(fake.entries).toEqual(entries);
    },
  );

  it.each(['Versions', 'DeleteMarkers'] as const)(
    'BIL-013: una voce in %s senza VersionId è StorageError(list, MissingVersionId), e non si cancella nulla',
    async (field) => {
      const entries = shopEntries();
      const fake = new FakeBucket(entries);
      fake.listPage = (_input, index) =>
        index === 1 ? lastPageWith(field, [{ Key: `${PREFIX}senza-versione.txt` }]) : undefined;

      await expectStorageError(
        () => deleteAllVersions(fake.storage(), PREFIX, { pageSize: 2 }),
        'list',
        'MissingVersionId',
        ['senza-versione'],
      );
      expect(fake.inputsOf('DeleteObjects')).toEqual([]);
      expect(fake.inputsOf('DeleteObject')).toEqual([]);
      expect(fake.entries).toEqual(entries);
    },
  );

  it('BIL-013: un errore dell’SDK nell’elenco è StorageError(list, nome dell’errore) senza il messaggio dell’SDK, e non si cancella nulla', async () => {
    const entries = shopEntries();
    const fake = new FakeBucket(entries);
    fake.listPage = (_input, index) => {
      if (index === 1) throw sdkError('SlowDown');
      return undefined;
    };

    await expectStorageError(() => deleteAllVersions(fake.storage(), PREFIX, { pageSize: 2 }), 'list', 'SlowDown');
    expect(fake.inputsOf('DeleteObjects')).toEqual([]);
    expect(fake.inputsOf('DeleteObject')).toEqual([]);
    expect(fake.entries).toEqual(entries);
  });

  it('BIL-013: sotto un prefisso vuoto non chiama DeleteObjects, fa comunque la verifica e restituisce { deleted: 0 }', async () => {
    const other = version(`${OTHER_PREFIX}a.txt`);
    const fake = new FakeBucket([other]);

    expect(await deleteAllVersions(fake.storage(), PREFIX)).toEqual({ deleted: 0 });

    expect(fake.inputsOf('ListObjectVersions')).toEqual([
      { Bucket: BUCKET, Prefix: PREFIX, MaxKeys: 1000 },
      verification,
    ]);
    expect(fake.commands()).toEqual(['ListObjectVersions', 'ListObjectVersions']);
    expect(fake.entries).toEqual([other]);
  });

  it('BIL-013: cancella sotto un prefisso più profondo del negozio (shops/<id>/exports/) senza toccare il resto del negozio', async () => {
    const exportsPrefix = `${PREFIX}exports/`;
    const kept = [version(`${PREFIX}a.txt`), version(`${PREFIX}exports-vecchie/x.zip`)];
    const removed = [version(`${exportsPrefix}2026-11.zip`), deleteMarker(`${exportsPrefix}2026-12.zip`)];
    const fake = new FakeBucket([...kept, ...removed]);

    expect(await deleteAllVersions(fake.storage(), exportsPrefix)).toEqual({ deleted: 2 });

    expect(fake.inputsOf('ListObjectVersions')).toEqual([
      { Bucket: BUCKET, Prefix: exportsPrefix, MaxKeys: 1000 },
      { Bucket: BUCKET, Prefix: exportsPrefix, MaxKeys: 1 },
    ]);
    expect(fake.entries).toEqual(kept);
  });
});

// Casi aggiunti in fase test il 14/12/2026, dopo una ricerca in sola lettura dei comportamenti che nessun test
// fermava: il codice degli errori lanciati dall'archivio (05 BIL-T09, codici d'errore; commenti di StorageError e del
// codice degli errori in delete-all-versions.ts). Gli errori dei casi di prima erano tutti S3ServiceException, con un
// nome di S3 e senza code: qui ci sono gli errori di Node, i tempi scaduti, i nomi generici e i valori che non si
// possono scrivere.

/** Un valore lanciato dall'archivio alla prima lettura dell'elenco e il codice di StorageError che ne viene. */
interface ErrorCodeCase {
  label: string;
  thrown: () => unknown;
  code: string;
}

/** I nomi delle classi d'errore di JavaScript, che non dicono nulla dell'archivio: per questi vale code. */
const GENERIC_ERROR_NAMES = [
  'Error',
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
];

const ERROR_CODE_CASES: ErrorCodeCase[] = [
  // L'archivio irraggiungibile: un errore di sistema di Node con code ECONNREFUSED, con ciascuno dei nomi generici.
  ...GENERIC_ERROR_NAMES.map((name) => ({
    label: `${name} con code ECONNREFUSED`,
    thrown: () =>
      Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:9000 ${SDK_DETAIL} ${PREFIX}`), {
        name,
        code: 'ECONNREFUSED',
      }),
    code: 'ECONNREFUSED',
  })),
  {
    // Così Node rifiuta localhost quando ha due indirizzi, IPv4 e IPv6, e nessuno dei due risponde.
    label: 'AggregateError di Node con code ECONNREFUSED',
    thrown: () => Object.assign(new AggregateError([], `${SDK_DETAIL} 127.0.0.1`), { code: 'ECONNREFUSED' }),
    code: 'ECONNREFUSED',
  },
  {
    label: 'Error di Node con code ENOTFOUND',
    thrown: () => Object.assign(new Error(`getaddrinfo ENOTFOUND ${BUCKET}.example`), { code: 'ENOTFOUND' }),
    code: 'ENOTFOUND',
  },
  {
    label: 'TypeError di Node con code ERR_INVALID_ARG_TYPE',
    thrown: () => Object.assign(new TypeError(SDK_DETAIL), { code: 'ERR_INVALID_ARG_TYPE' }),
    code: 'ERR_INVALID_ARG_TYPE',
  },
  {
    label: 'un nome che non si può scrivere, con code ECONNREFUSED',
    thrown: () => Object.assign(new Error(SDK_DETAIL), { name: `Negato ${PREFIX}`, code: 'ECONNREFUSED' }),
    code: 'ECONNREFUSED',
  },
  // Un nome che non è generico vince su code: i tempi scaduti del gestore HTTP dell'SDK (@smithy/node-http-handler),
  // quello della richiesta con code ETIMEDOUT e gli ECONNRESET, EPIPE ed ETIMEDOUT del socket rinominati.
  {
    label: 'TimeoutError con code ETIMEDOUT (tempo della richiesta scaduto)',
    thrown: () => Object.assign(new Error(SDK_DETAIL), { name: 'TimeoutError', code: 'ETIMEDOUT' }),
    code: 'TimeoutError',
  },
  {
    label: 'ECONNRESET che il gestore HTTP ha rinominato TimeoutError',
    thrown: () =>
      Object.assign(new Error(`socket hang up ${SDK_DETAIL}`), { code: 'ECONNRESET', name: 'TimeoutError' }),
    code: 'TimeoutError',
  },
  // Un nome generico senza un code che si possa scrivere: vale il nome, non UnknownError.
  { label: 'TypeError senza code', thrown: () => new TypeError(`${SDK_DETAIL} ${PREFIX}`), code: 'TypeError' },
  {
    label: 'Error con un code che non si può scrivere',
    thrown: () => Object.assign(new Error(SDK_DETAIL), { code: `Negato ${PREFIX}` }),
    code: 'Error',
  },
  // Un valore che non è un Error, anche con name e code, e un nome che non si può scrivere senza code: UnknownError.
  {
    label: 'un oggetto che non è un Error, con name e code',
    thrown: () => ({ name: 'AccessDenied', code: 'ECONNREFUSED', message: SDK_DETAIL }),
    code: 'UnknownError',
  },
  { label: 'null', thrown: () => null, code: 'UnknownError' },
  { label: 'un nome con la chiave', thrown: () => sdkError(`Negato ${PREFIX}a.txt`), code: 'UnknownError' },
  // Il trattino non è fra i caratteri che si scrivono: l'id del negozio (o il bucket) non diventa mai un codice.
  { label: 'un nome con i trattini, come l’id del negozio', thrown: () => sdkError(SHOP), code: 'UnknownError' },
  { label: 'un nome di 65 lettere', thrown: () => sdkError('A'.repeat(65)), code: 'UnknownError' },
];

describe('deleteAllVersions: il codice degli errori dell’archivio (BIL-013)', () => {
  it.each(ERROR_CODE_CASES)(
    'BIL-013: un errore dell’archivio nell’elenco ($label) è StorageError(list, $code), senza il testo dell’errore, e non si cancella nulla',
    async ({ thrown, code }) => {
      const entries = shopEntries();
      const fake = new FakeBucket(entries);
      fake.listPage = () => {
        throw thrown();
      };

      await expectStorageError(() => deleteAllVersions(fake.storage(), PREFIX), 'list', code, [
        '127.0.0.1',
        'Negato',
        'AAAA',
      ]);
      expect(fake.commands()).toEqual(['ListObjectVersions']);
      expect(fake.entries).toEqual(entries);
    },
  );

  it('BIL-013: un nome dell’errore di 64 lettere, il massimo che si scrive, è il codice: StorageError(list, quel nome), e non si cancella nulla', async () => {
    const entries = shopEntries();
    const fake = new FakeBucket(entries);
    const name = 'A'.repeat(64);
    fake.listPage = () => {
      throw sdkError(name);
    };

    await expectStorageError(() => deleteAllVersions(fake.storage(), PREFIX), 'list', name);
    expect(fake.commands()).toEqual(['ListObjectVersions']);
    expect(fake.entries).toEqual(entries);
  });
});

/** Una pagina della verifica del file che risponde al posto del secchio, e l'errore che ne viene. */
interface VerifyPageCase {
  label: string;
  page: (data: PagedFile) => ListPage;
  code: string;
}

const VERIFY_PAGE_CASES: VerifyPageCase[] = [
  {
    label: 'un errore dell’SDK',
    page: () => {
      throw sdkError('InternalError');
    },
    code: 'InternalError',
  },
  {
    label: 'una pagina troncata senza NextKeyMarker',
    page: (data) => ({ IsTruncated: true, Versions: [idOf(data.part)] }),
    code: 'PaginationStuck',
  },
  {
    label: 'una pagina troncata che non avanza',
    page: (data) => ({
      IsTruncated: true,
      NextKeyMarker: data.old.Key,
      NextVersionIdMarker: data.old.VersionId,
      Versions: [idOf(data.part)],
    }),
    code: 'PaginationStuck',
  },
  {
    label: 'una voce di un altro negozio',
    page: () => lastPageWith('Versions', [{ Key: `${OTHER_PREFIX}intruso.txt`, VersionId: nextVersionId() }]),
    code: 'UnexpectedKey',
  },
  {
    label: 'una voce di un altro file del negozio',
    page: () => lastPageWith('Versions', [{ Key: `${PREFIX}exports/2026-11.zip`, VersionId: nextVersionId() }]),
    code: 'UnexpectedKey',
  },
  {
    label: 'una voce della chiave senza VersionId',
    page: () => lastPageWith('Versions', [{ Key: FILE_KEY }]),
    code: 'NotEmpty',
  },
];

/**
 * Le pagine della seconda lettura della verifica che danno un errore diverso da NotEmpty quando la prima lettura ha
 * già visto una voce della chiave: l'errore vince, perché NotEmpty si decide solo dopo l'ultima pagina. La seconda
 * lettura parte dai marcatori di …zip.bak, l'ultima voce della prima pagina [versione nuova, …zip.bak].
 */
const PRECEDENCE_CASES: VerifyPageCase[] = [
  {
    label: 'una pagina troncata senza NextKeyMarker',
    page: (data) => ({ IsTruncated: true, Versions: [idOf(data.old)] }),
    code: 'PaginationStuck',
  },
  {
    label: 'una pagina troncata che non avanza',
    page: (data) => ({
      IsTruncated: true,
      NextKeyMarker: data.bak.Key,
      NextVersionIdMarker: data.bak.VersionId,
      Versions: [idOf(data.old)],
    }),
    code: 'PaginationStuck',
  },
  {
    label: 'una voce di un altro negozio',
    page: () => lastPageWith('Versions', [{ Key: `${OTHER_PREFIX}intruso.txt`, VersionId: nextVersionId() }]),
    code: 'UnexpectedKey',
  },
];

describe('deleteAllVersions di un file: prefisso senza «/» finale, la chiave esatta (BIL-013)', () => {
  it('BIL-013: per un file cancella in un solo DeleteObjects, con Quiet, v1, v2 e il delete marker della chiave nell’ordine di lettura, verifica con { Bucket, Prefix: chiave, MaxKeys: 1000 } e restituisce { deleted: 3 }; le chiavi vicine, gli altri file del negozio e il file di un altro negozio restano', async () => {
    const v1 = version(FILE_KEY);
    const v2 = version(FILE_KEY);
    const marker = deleteMarker(FILE_KEY);
    const bak = version(`${FILE_KEY}.bak`);
    const part = version(`${FILE_KEY}/parte.txt`);
    const others = shopEntries();
    const otherShop = version(`${OTHER_PREFIX}exports/2026-12.zip`);
    const fake = new FakeBucket([...others, v1, v2, marker, bak, part, otherShop]);

    expect(await deleteAllVersions(fake.storage(), FILE_KEY)).toEqual({ deleted: 3 });

    expect(fake.commands()).toEqual(['ListObjectVersions', 'DeleteObjects', 'ListObjectVersions']);
    expect(fake.inputsOf('ListObjectVersions')).toEqual([
      { Bucket: BUCKET, Prefix: FILE_KEY, MaxKeys: 1000 },
      { Bucket: BUCKET, Prefix: FILE_KEY, MaxKeys: 1000 },
    ]);
    // Una pagina sola: Versions [v1, v2, …zip.bak, …zip/parte.txt], DeleteMarkers [delete marker].
    expect(fake.inputsOf('DeleteObjects')).toEqual([
      { Bucket: BUCKET, Delete: { Objects: [v1, v2, marker].map(idOf), Quiet: true } },
    ]);
    expect(fake.entries).toEqual([...others, bak, part, otherShop]);
  });

  it('BIL-013: per un file con pageSize 2 legge l’elenco in tre pagine, cancella con un solo DeleteObjects v1, v2 e il delete marker, poi la verifica rilegge il prefisso dall’inizio in due pagine, tutte con MaxKeys 2, e restituisce { deleted: 3 }; le tre chiavi vicine restano', async () => {
    const data = pagedFile();
    const fake = new FakeBucket(data.entries);

    expect(await deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 })).toEqual({ deleted: 3 });

    expect(fake.inputsOf('ListObjectVersions')).toEqual([
      filePage,
      fileAfter(data.v2),
      fileAfter(data.bak),
      filePage,
      fileAfter(data.old),
    ]);
    expect(fake.commands()).toEqual([
      'ListObjectVersions',
      'ListObjectVersions',
      'ListObjectVersions',
      'DeleteObjects',
      'ListObjectVersions',
      'ListObjectVersions',
    ]);
    expect(fake.inputsOf('DeleteObjects')).toEqual([
      { Bucket: BUCKET, Delete: { Objects: data.key.map(idOf), Quiet: true } },
    ]);
    expect(fake.entries).toEqual(data.neighbours);
  });

  it('BIL-013: un prefisso senza «/» finale che è solo l’inizio di altre chiavi (…/exports/2026-1) è una chiave che non c’è: { deleted: 0 }, nessun DeleteObjects né DeleteObject, e l’elenco e la verifica, ciascuno con la sua guardia, leggono le stesse due pagine con MaxKeys 2', async () => {
    const partial = `${PREFIX}exports/2026-1`;
    const entries = [
      version(`${PREFIX}exports/2026-10.zip`),
      version(`${PREFIX}exports/2026-11.zip`),
      version(`${PREFIX}exports/2026-12.zip`),
    ];
    const fake = new FakeBucket(entries);

    expect(await deleteAllVersions(fake.storage(), partial, { pageSize: 2 })).toEqual({ deleted: 0 });

    const page = { Bucket: BUCKET, Prefix: partial, MaxKeys: 2 };
    const afterNovember = { ...page, KeyMarker: entries[1]!.Key, VersionIdMarker: entries[1]!.VersionId };
    // Con una guardia condivisa fra elenco e verifica, la quarta lettura ripeterebbe i marcatori già usati.
    expect(fake.inputsOf('ListObjectVersions')).toEqual([page, afterNovember, page, afterNovember]);
    expect(fake.commands()).toEqual(Array<string>(4).fill('ListObjectVersions'));
    expect(fake.entries).toEqual(entries);
  });

  it.each([
    { label: 'una versione', entry: () => version(FILE_KEY) },
    { label: 'un delete marker', entry: () => deleteMarker(FILE_KEY) },
  ])(
    'BIL-013: per un file con pageSize 2, se durante DeleteObjects si aggiunge in coda $label della chiave la verifica è StorageError(verify, NotEmpty), con l’ultima lettura a MaxKeys 2 e le tre chiavi vicine intatte',
    async ({ entry }) => {
      const data = pagedFile();
      const fake = new FakeBucket(data.entries);
      const late = entry();
      // Un file caricato mentre la cancellazione era in corso: non era nell'elenco, quindi resta.
      fake.deleteObjects = () => {
        fake.entries.push(late);
        return undefined;
      };

      await expectStorageError(
        () => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }),
        'verify',
        'NotEmpty',
        FILE_FRAGMENTS,
      );
      expect(fake.inputsOf('ListObjectVersions').at(-1)?.MaxKeys).toBe(2);
      expect(fake.entries).toEqual([...data.neighbours, late]);
    },
  );

  it('BIL-013: per un file con pageSize 2, una chiave vicina aggiunta durante DeleteObjects non conta per la verifica: { deleted: 3 }', async () => {
    const data = pagedFile();
    const fake = new FakeBucket(data.entries);
    const late = version(`${FILE_KEY}.tmp`);
    fake.deleteObjects = () => {
      fake.entries.push(late);
      return undefined;
    };

    expect(await deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 })).toEqual({ deleted: 3 });
    expect(fake.entries).toEqual([...data.neighbours, late]);
  });

  it.each(VERIFY_PAGE_CASES)(
    'BIL-013: per un file con pageSize 2, alla seconda lettura della verifica $label è StorageError(verify, $code), dopo cinque ListObjectVersions e un DeleteObjects',
    async ({ page, code }) => {
      const data = pagedFile();
      const fake = new FakeBucket(data.entries);
      fake.listPage = (_input, index) => (index === 4 ? page(data) : undefined);

      await expectStorageError(() => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }), 'verify', code, [
        ...FILE_FRAGMENTS,
        'intruso',
      ]);
      expect(fake.inputsOf('ListObjectVersions')).toHaveLength(5);
      expect(fake.inputsOf('DeleteObjects')).toHaveLength(1);
    },
  );

  it('BIL-013: per un file con pageSize 2, la verifica segue anche una pagina troncata senza voci (dalla pagina dopo, con i suoi marcatori) e restituisce { deleted: 3 }', async () => {
    const data = pagedFile();
    const fake = new FakeBucket(data.entries);
    fake.listPage = (_input, index) =>
      index === 3
        ? { IsTruncated: true, NextKeyMarker: data.bak.Key, NextVersionIdMarker: data.bak.VersionId }
        : undefined;

    expect(await deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 })).toEqual({ deleted: 3 });

    // La quinta lettura parte da …zip.bak: il secchio risponde con …zip.old e …zip/parte.txt, senza troncare.
    expect(fake.inputsOf('ListObjectVersions')).toEqual([
      filePage,
      fileAfter(data.v2),
      fileAfter(data.bak),
      filePage,
      fileAfter(data.bak),
    ]);
    expect(fake.entries).toEqual(data.neighbours);
  });

  it('BIL-013: per un file con pageSize 2 la verifica decide dopo l’ultima pagina: una versione della chiave messa in testa all’elenco durante DeleteObjects e un errore dell’SDK alla seconda lettura della verifica danno StorageError(verify, nome dell’errore), non NotEmpty', async () => {
    const data = pagedFile();
    const fake = new FakeBucket(data.entries);
    fake.deleteObjects = () => {
      fake.entries.unshift(version(FILE_KEY));
      return undefined;
    };
    fake.listPage = (_input, index) => {
      if (index === 4) throw sdkError('InternalError');
      return undefined;
    };

    await expectStorageError(
      () => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }),
      'verify',
      'InternalError',
      FILE_FRAGMENTS,
    );
    expect(fake.inputsOf('ListObjectVersions')).toHaveLength(5);
  });

  it('BIL-013: per un file con pageSize 2, una versione della chiave messa in testa all’elenco durante DeleteObjects, quindi nella prima pagina della verifica e non nell’ultima, dà StorageError(verify, NotEmpty) dopo l’ultima pagina; le tre chiavi vicine restano', async () => {
    const data = pagedFile();
    const fake = new FakeBucket(data.entries);
    const late = version(FILE_KEY);
    // Nell'ordine binario di S3 la chiave viene prima delle chiavi vicine: la verifica la legge nella prima pagina.
    fake.deleteObjects = () => {
      fake.entries.unshift(late);
      return undefined;
    };

    await expectStorageError(
      () => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }),
      'verify',
      'NotEmpty',
      FILE_FRAGMENTS,
    );

    // La verifica legge [la versione nuova, …zip.bak], troncata, poi da …zip.bak […zip.old, …zip/parte.txt].
    expect(fake.inputsOf('ListObjectVersions')).toEqual([
      filePage,
      fileAfter(data.v2),
      fileAfter(data.bak),
      filePage,
      fileAfter(data.bak),
    ]);
    expect(fake.entries).toEqual([late, ...data.neighbours]);
  });

  it('BIL-013: per un file, se DeleteObjects è rifiutata ripiega su DeleteObject con Bucket, Key e VersionId solo per le tre voci della chiave, nell’ordine degli Objects tentati, e restituisce { deleted: 3 }; le chiavi vicine restano', async () => {
    const data = pagedFile();
    const fake = new FakeBucket(data.entries);
    fake.deleteObjects = () => {
      throw sdkError('NotImplemented');
    };

    expect(await deleteAllVersions(fake.storage(), FILE_KEY)).toEqual({ deleted: 3 });

    const [batch] = fake.inputsOf('DeleteObjects');
    const objects = batch?.Delete?.Objects ?? [];
    expect([...objects].sort(byKeyAndVersion)).toEqual(data.key.map(idOf).sort(byKeyAndVersion));
    expect(fake.inputsOf('DeleteObject')).toEqual(
      objects.map((object) => ({ Bucket: BUCKET, Key: object.Key, VersionId: object.VersionId })),
    );
    expect(fake.commands()).toEqual([
      'ListObjectVersions',
      'DeleteObjects',
      'DeleteObject',
      'DeleteObject',
      'DeleteObject',
      'ListObjectVersions',
    ]);
    expect(fake.entries).toEqual(data.neighbours);
  });

  it('BIL-013: per un file con pageSize 2, una voce di un altro negozio nella seconda pagina dell’elenco è StorageError(list, UnexpectedKey), e non si cancella nulla', async () => {
    const data = pagedFile();
    const fake = new FakeBucket(data.entries);
    const intruder = { Key: `${OTHER_PREFIX}intruso.txt`, VersionId: nextVersionId() };
    fake.listPage = (_input, index) => (index === 1 ? lastPageWith('Versions', [intruder]) : undefined);

    await expectStorageError(
      () => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }),
      'list',
      'UnexpectedKey',
      [...FILE_FRAGMENTS, 'intruso'],
    );
    expect(fake.inputsOf('ListObjectVersions')).toHaveLength(2);
    expect(fake.inputsOf('DeleteObjects')).toEqual([]);
    expect(fake.inputsOf('DeleteObject')).toEqual([]);
    expect(fake.entries).toEqual(data.entries);
  });

  it.each(['Versions', 'DeleteMarkers'] as const)(
    'BIL-013: per un file con pageSize 2, una voce in %s della chiave vicina …zip.bak senza VersionId, nell’ultima pagina dell’elenco, non ferma la cancellazione: un solo DeleteObjects con v1, v2 e il delete marker, la verifica in due letture e { deleted: 3 }',
    async (field) => {
      const data = pagedFile();
      const fake = new FakeBucket(data.entries);
      // Al posto della pagina con …zip.old e …zip/parte.txt (non all'indice 1, che ha il delete marker della chiave).
      fake.listPage = (_input, index) => (index === 2 ? lastPageWith(field, [{ Key: data.bak.Key }]) : undefined);

      expect(await deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 })).toEqual({ deleted: 3 });

      expect(fake.inputsOf('DeleteObjects')).toEqual([
        { Bucket: BUCKET, Delete: { Objects: data.key.map(idOf), Quiet: true } },
      ]);
      expect(fake.inputsOf('ListObjectVersions')).toEqual([
        filePage,
        fileAfter(data.v2),
        fileAfter(data.bak),
        filePage,
        fileAfter(data.old),
      ]);
      expect(fake.entries).toEqual(data.neighbours);
    },
  );

  it.each(['Versions', 'DeleteMarkers'] as const)(
    'BIL-013: per un file con pageSize 2, una voce in %s della chiave senza VersionId nell’elenco è StorageError(list, MissingVersionId), e non si cancella nulla',
    async (field) => {
      const data = pagedFile();
      const fake = new FakeBucket(data.entries);
      fake.listPage = (_input, index) => (index === 1 ? lastPageWith(field, [{ Key: FILE_KEY }]) : undefined);

      await expectStorageError(
        () => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }),
        'list',
        'MissingVersionId',
        FILE_FRAGMENTS,
      );
      expect(fake.inputsOf('DeleteObjects')).toEqual([]);
      expect(fake.inputsOf('DeleteObject')).toEqual([]);
      expect(fake.entries).toEqual(data.entries);
    },
  );

  // Casi aggiunti in fase test dopo due riletture indipendenti dei test (05 BIL-T09, correzioni della revisione del
  // 13/12/2026, punto 3): provano regole del punto 2 e della fase codice che i casi dell'elenco non provavano.

  it.each(['Versions', 'DeleteMarkers'] as const)(
    'BIL-013: per un file con pageSize 2, una voce in %s della chiave con VersionId vuoto nell’elenco è StorageError(list, MissingVersionId), e non si cancella nulla',
    async (field) => {
      const data = pagedFile();
      const fake = new FakeBucket(data.entries);
      fake.listPage = (_input, index) =>
        index === 1 ? lastPageWith(field, [{ Key: FILE_KEY, VersionId: '' }]) : undefined;

      await expectStorageError(
        () => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }),
        'list',
        'MissingVersionId',
        FILE_FRAGMENTS,
      );
      expect(fake.inputsOf('DeleteObjects')).toEqual([]);
      expect(fake.inputsOf('DeleteObject')).toEqual([]);
      expect(fake.entries).toEqual(data.entries);
    },
  );

  it.each(['Versions', 'DeleteMarkers'] as const)(
    'BIL-013: per un file con pageSize 2, una voce in %s della chiave vicina …zip.bak con VersionId vuoto, nell’ultima pagina dell’elenco, non ferma la cancellazione: un solo DeleteObjects con v1, v2 e il delete marker e { deleted: 3 }',
    async (field) => {
      const data = pagedFile();
      const fake = new FakeBucket(data.entries);
      fake.listPage = (_input, index) =>
        index === 2 ? lastPageWith(field, [{ Key: data.bak.Key, VersionId: '' }]) : undefined;

      expect(await deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 })).toEqual({ deleted: 3 });

      expect(fake.inputsOf('DeleteObjects')).toEqual([
        { Bucket: BUCKET, Delete: { Objects: data.key.map(idOf), Quiet: true } },
      ]);
      expect(fake.inputsOf('ListObjectVersions')).toEqual([
        filePage,
        fileAfter(data.v2),
        fileAfter(data.bak),
        filePage,
        fileAfter(data.old),
      ]);
      expect(fake.entries).toEqual(data.neighbours);
    },
  );

  it.each([
    {
      field: 'Versions',
      label: 'di un altro negozio, senza VersionId',
      entry: () => ({ Key: `${OTHER_PREFIX}intruso.txt` }),
    },
    {
      field: 'DeleteMarkers',
      label: 'di un altro negozio, senza VersionId',
      entry: () => ({ Key: `${OTHER_PREFIX}intruso.txt` }),
    },
    { field: 'Versions', label: 'senza Key né VersionId', entry: () => ({}) },
    { field: 'DeleteMarkers', label: 'senza Key né VersionId', entry: () => ({}) },
  ] as const)(
    'BIL-013: per un file con pageSize 2, una voce in $field $label, nella seconda pagina dell’elenco, è StorageError(list, UnexpectedKey): la chiave si controlla prima del VersionId, e non si cancella nulla',
    async ({ field, entry }) => {
      const data = pagedFile();
      const fake = new FakeBucket(data.entries);
      fake.listPage = (_input, index) => (index === 1 ? lastPageWith(field, [entry()]) : undefined);

      await expectStorageError(
        () => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }),
        'list',
        'UnexpectedKey',
        [...FILE_FRAGMENTS, 'intruso'],
      );
      expect(fake.inputsOf('ListObjectVersions')).toHaveLength(2);
      expect(fake.inputsOf('DeleteObjects')).toEqual([]);
      expect(fake.inputsOf('DeleteObject')).toEqual([]);
      expect(fake.entries).toEqual(data.entries);
    },
  );

  it.each(['Versions', 'DeleteMarkers'] as const)(
    'BIL-013: per un file con pageSize 2, una voce in %s senza Key ma con il suo VersionId, nella seconda pagina dell’elenco, è StorageError(list, UnexpectedKey), e non si cancella nulla',
    async (field) => {
      const data = pagedFile();
      const fake = new FakeBucket(data.entries);
      fake.listPage = (_input, index) =>
        index === 1 ? lastPageWith(field, [{ VersionId: nextVersionId() }]) : undefined;

      await expectStorageError(
        () => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }),
        'list',
        'UnexpectedKey',
        FILE_FRAGMENTS,
      );
      expect(fake.inputsOf('ListObjectVersions')).toHaveLength(2);
      expect(fake.inputsOf('DeleteObjects')).toEqual([]);
      expect(fake.inputsOf('DeleteObject')).toEqual([]);
      expect(fake.entries).toEqual(data.entries);
    },
  );

  it('BIL-013: per un file con pageSize 2, una voce di un altro file dello stesso negozio (…/exports/2026-11.zip) nella seconda pagina dell’elenco è StorageError(list, UnexpectedKey), e non si cancella nulla', async () => {
    const data = pagedFile();
    const fake = new FakeBucket(data.entries);
    const sameShop = { Key: `${PREFIX}exports/2026-11.zip`, VersionId: nextVersionId() };
    fake.listPage = (_input, index) => (index === 1 ? lastPageWith('Versions', [sameShop]) : undefined);

    await expectStorageError(
      () => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }),
      'list',
      'UnexpectedKey',
      [...FILE_FRAGMENTS, '2026-11'],
    );
    expect(fake.inputsOf('ListObjectVersions')).toHaveLength(2);
    expect(fake.inputsOf('DeleteObjects')).toEqual([]);
    expect(fake.inputsOf('DeleteObject')).toEqual([]);
    expect(fake.entries).toEqual(data.entries);
  });

  it('BIL-013: per un file con pageSize 2, un elenco che ripete una coppia di marcatori già usata, anche non della pagina precedente (v2, …zip.bak, v2), è StorageError(list, PaginationStuck) dopo tre letture, e non si cancella nulla', async () => {
    const data = pagedFile();
    const fake = new FakeBucket(data.entries);
    fake.listPage = (_input, index) => {
      const next = index % 2 === 0 ? data.v2 : data.bak;
      return { IsTruncated: true, NextKeyMarker: next.Key, NextVersionIdMarker: next.VersionId };
    };

    await expectStorageError(
      () => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }),
      'list',
      'PaginationStuck',
      FILE_FRAGMENTS,
    );
    expect(fake.inputsOf('ListObjectVersions')).toEqual([filePage, fileAfter(data.v2), fileAfter(data.bak)]);
    expect(fake.inputsOf('DeleteObjects')).toEqual([]);
    expect(fake.inputsOf('DeleteObject')).toEqual([]);
    expect(fake.entries).toEqual(data.entries);
  });

  it('BIL-013: per un file con pageSize 2, la guardia della verifica ricorda tutte le coppie: pagine troncate senza voci con i marcatori di …zip.bak, di …zip.old e di nuovo di …zip.bak danno StorageError(verify, PaginationStuck) dopo sei letture', async () => {
    const data = pagedFile();
    const fake = new FakeBucket(data.entries);
    fake.listPage = (_input, index) => {
      if (index < 3) return undefined;
      const next = index % 2 === 1 ? data.bak : data.old;
      return { IsTruncated: true, NextKeyMarker: next.Key, NextVersionIdMarker: next.VersionId };
    };

    await expectStorageError(
      () => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }),
      'verify',
      'PaginationStuck',
      FILE_FRAGMENTS,
    );
    expect(fake.inputsOf('ListObjectVersions')).toEqual([
      filePage,
      fileAfter(data.v2),
      fileAfter(data.bak),
      filePage,
      fileAfter(data.bak),
      fileAfter(data.old),
    ]);
    expect(fake.inputsOf('DeleteObjects')).toEqual([
      { Bucket: BUCKET, Delete: { Objects: data.key.map(idOf), Quiet: true } },
    ]);
    expect(fake.entries).toEqual(data.neighbours);
  });

  it('BIL-013: per un file con pageSize 2 la guardia distingue le coppie di marcatori, non solo le chiavi: con una versione della chiave e cinque di …zip.bak, l’elenco e la verifica leggono più pagine che finiscono su …zip.bak, e il risultato è { deleted: 1 }', async () => {
    const key = version(FILE_KEY);
    const backups = Array.from({ length: 5 }, () => version(`${FILE_KEY}.bak`));
    const fake = new FakeBucket([key, ...backups]);

    expect(await deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 })).toEqual({ deleted: 1 });

    expect(fake.inputsOf('ListObjectVersions')).toEqual([
      filePage,
      fileAfter(backups[0]!),
      fileAfter(backups[2]!),
      filePage,
      fileAfter(backups[1]!),
      fileAfter(backups[3]!),
    ]);
    expect(fake.inputsOf('DeleteObjects')).toEqual([{ Bucket: BUCKET, Delete: { Objects: [idOf(key)], Quiet: true } }]);
    expect(fake.entries).toEqual(backups);
  });

  it('BIL-013: per un file gli Objects di DeleteObjects seguono l’ordine dell’elenco, pagina per pagina prima Versions e poi DeleteMarkers: con le voci come le dà S3, dalla più recente, sono v2, il delete marker e v1', async () => {
    const v1 = version(FILE_KEY);
    const v2 = version(FILE_KEY);
    const marker = deleteMarker(FILE_KEY);
    const bak = version(`${FILE_KEY}.bak`);
    // Per ogni chiave S3 elenca dalla versione più recente: il delete marker, poi v2, poi v1.
    const fake = new FakeBucket([marker, v2, v1, bak]);

    expect(await deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 })).toEqual({ deleted: 3 });

    // Prima pagina: Versions [v2] e DeleteMarkers [delete marker]; seconda pagina: [v1, …zip.bak].
    expect(fake.inputsOf('DeleteObjects')).toEqual([
      { Bucket: BUCKET, Delete: { Objects: [v2, marker, v1].map(idOf), Quiet: true } },
    ]);
    expect(fake.inputsOf('ListObjectVersions')).toEqual([filePage, fileAfter(v2), filePage]);
    expect(fake.entries).toEqual([bak]);
  });

  it('BIL-013: per un file un errore per oggetto nella risposta di DeleteObjects è StorageError(delete, Code), senza ripiego né verifica', async () => {
    const data = pagedFile();
    const fake = new FakeBucket(data.entries);
    fake.deleteObjects = () => ({
      Errors: [
        { Key: data.v1.Key, VersionId: data.v1.VersionId, Code: 'AccessDenied', Message: `${SDK_DETAIL} ${BUCKET}` },
      ],
    });

    await expectStorageError(
      () => deleteAllVersions(fake.storage(), FILE_KEY),
      'delete',
      'AccessDenied',
      FILE_FRAGMENTS,
    );
    expect(fake.commands()).toEqual(['ListObjectVersions', 'DeleteObjects']);
    expect(fake.inputsOf('DeleteObjects')).toEqual([
      { Bucket: BUCKET, Delete: { Objects: data.key.map(idOf), Quiet: true } },
    ]);
  });

  it('BIL-013: per un file con pageSize 2, se DeleteObjects risponde senza Errors ma non cancella nulla, la verifica rilegge le voci della chiave e dà StorageError(verify, NotEmpty) dopo l’ultima pagina; tutte le voci restano', async () => {
    const data = pagedFile();
    const fake = new FakeBucket(data.entries);
    // Una risposta Quiet senza Errors che non ha tolto nulla: è il caso per cui esiste la verifica finale.
    fake.deleteObjects = () => ({});

    await expectStorageError(
      () => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }),
      'verify',
      'NotEmpty',
      FILE_FRAGMENTS,
    );
    expect(fake.inputsOf('DeleteObjects')).toEqual([
      { Bucket: BUCKET, Delete: { Objects: data.key.map(idOf), Quiet: true } },
    ]);
    expect(fake.inputsOf('ListObjectVersions')).toEqual([
      filePage,
      fileAfter(data.v2),
      fileAfter(data.bak),
      filePage,
      fileAfter(data.v2),
      fileAfter(data.bak),
    ]);
    expect(fake.entries).toEqual(data.entries);
  });

  it.each(PRECEDENCE_CASES)(
    'BIL-013: per un file con pageSize 2, con una versione della chiave messa in testa durante DeleteObjects (quindi nella prima pagina della verifica), $label alla seconda lettura della verifica è StorageError(verify, $code), non NotEmpty',
    async ({ page, code }) => {
      const data = pagedFile();
      const fake = new FakeBucket(data.entries);
      fake.deleteObjects = () => {
        fake.entries.unshift(version(FILE_KEY));
        return undefined;
      };
      fake.listPage = (_input, index) => (index === 4 ? page(data) : undefined);

      await expectStorageError(() => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }), 'verify', code, [
        ...FILE_FRAGMENTS,
        'intruso',
      ]);
      expect(fake.inputsOf('ListObjectVersions')).toEqual([
        filePage,
        fileAfter(data.v2),
        fileAfter(data.bak),
        filePage,
        fileAfter(data.bak),
      ]);
    },
  );

  it('BIL-013: per un file con pageSize 2, una voce di un altro negozio nella prima pagina della verifica, troncata, è StorageError(verify, UnexpectedKey) subito, senza leggere la pagina dopo', async () => {
    const data = pagedFile();
    const fake = new FakeBucket(data.entries);
    const intruder = { Key: `${OTHER_PREFIX}intruso.txt`, VersionId: nextVersionId() };
    fake.listPage = (_input, index) =>
      index === 3
        ? {
            IsTruncated: true,
            NextKeyMarker: data.bak.Key,
            NextVersionIdMarker: data.bak.VersionId,
            Versions: [intruder],
          }
        : undefined;

    await expectStorageError(
      () => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize: 2 }),
      'verify',
      'UnexpectedKey',
      [...FILE_FRAGMENTS, 'intruso'],
    );
    expect(fake.inputsOf('ListObjectVersions')).toHaveLength(4);
  });

  it('BIL-013: una cartella scritta senza «/» finale (shops/<id>/exports) è una chiave esatta che non c’è: { deleted: 0 } senza cancellazioni, e restano le esportazioni e exports-vecchie/', async () => {
    const withoutSlash = `${PREFIX}exports`;
    const entries = [
      version(`${PREFIX}a.txt`),
      version(`${PREFIX}exports/2026-11.zip`),
      deleteMarker(`${PREFIX}exports/2026-12.zip`),
      version(`${PREFIX}exports-vecchie/x.zip`),
    ];
    const fake = new FakeBucket(entries);

    expect(await deleteAllVersions(fake.storage(), withoutSlash)).toEqual({ deleted: 0 });

    expect(fake.inputsOf('ListObjectVersions')).toEqual([
      { Bucket: BUCKET, Prefix: withoutSlash, MaxKeys: 1000 },
      { Bucket: BUCKET, Prefix: withoutSlash, MaxKeys: 1000 },
    ]);
    expect(fake.commands()).toEqual(['ListObjectVersions', 'ListObjectVersions']);
    expect(fake.entries).toEqual(entries);
  });

  it.each([0, 1001, 1.5])(
    'BIL-013: per un file, pageSize %s non è un intero da 1 a 1000: RangeError prima di qualunque chiamata',
    async (pageSize) => {
      const fake = new FakeBucket(pagedFile().entries);
      expect(await errorOf(() => deleteAllVersions(fake.storage(), FILE_KEY, { pageSize }))).toBeInstanceOf(RangeError);
      expect(fake.calls).toEqual([]);
    },
  );
});

// Casi delle cartelle aggiunti in fase test dopo due riletture indipendenti dei test (05 BIL-T09, correzioni della
// revisione del 13/12/2026, punto 3). Per una cartella vale «tutto come oggi, chiamate comprese»: questi casi fissano
// quello che i test delle cartelle di prima non vedevano, e passano già con il codice di oggi.
describe('deleteAllVersions di una cartella: la verifica, la guardia e i controlli dell’elenco restano come prima (BIL-013)', () => {
  const firstPage = { Bucket: BUCKET, Prefix: PREFIX, MaxKeys: 1000 };

  it('BIL-013: per una cartella la verifica finale è una sola lettura con MaxKeys 1: con due voci rimaste (pagina troncata) è StorageError(verify, NotEmpty), senza seguire le pagine', async () => {
    const fake = new FakeBucket(shopEntries());
    const first = version(`${PREFIX}caricato-1.txt`);
    const second = version(`${PREFIX}caricato-2.txt`);
    fake.deleteObjects = () => {
      fake.entries.push(first, second);
      return undefined;
    };

    await expectStorageError(() => deleteAllVersions(fake.storage(), PREFIX), 'verify', 'NotEmpty', ['caricato']);
    expect(fake.inputsOf('ListObjectVersions')).toEqual([firstPage, verification]);
    expect(fake.commands()).toEqual(['ListObjectVersions', 'DeleteObjects', 'ListObjectVersions']);
    expect(fake.remaining(PREFIX)).toEqual([first, second]);
  });

  it('BIL-013: per una cartella una pagina della verifica troncata senza voci è StorageError(verify, NotEmpty), senza seguirla', async () => {
    const fake = new FakeBucket(shopEntries());
    fake.listPage = (_input, index) =>
      index === 1
        ? { IsTruncated: true, NextKeyMarker: `${PREFIX}z.txt`, NextVersionIdMarker: nextVersionId() }
        : undefined;

    await expectStorageError(() => deleteAllVersions(fake.storage(), PREFIX), 'verify', 'NotEmpty');
    expect(fake.inputsOf('ListObjectVersions')).toEqual([firstPage, verification]);
    expect(fake.commands()).toEqual(['ListObjectVersions', 'DeleteObjects', 'ListObjectVersions']);
    expect(fake.remaining(PREFIX)).toEqual([]);
  });

  it('BIL-013: per una cartella, se DeleteObjects risponde senza Errors ma non cancella nulla, la verifica finale (MaxKeys 1) trova la voce rimasta: StorageError(verify, NotEmpty)', async () => {
    const only = version(`${PREFIX}a.txt`);
    const fake = new FakeBucket([only]);
    fake.deleteObjects = () => ({});

    await expectStorageError(() => deleteAllVersions(fake.storage(), PREFIX), 'verify', 'NotEmpty');
    expect(fake.inputsOf('ListObjectVersions')).toEqual([firstPage, verification]);
    expect(fake.entries).toEqual([only]);
  });

  it('BIL-013: per una cartella con pageSize 2, un elenco che ripete una coppia di marcatori già usata, anche non della pagina precedente (A, B, A), è StorageError(list, PaginationStuck) dopo tre letture, e non si cancella nulla', async () => {
    const entries = shopEntries();
    const fake = new FakeBucket(entries);
    const a = entries[1]!;
    const b = entries[3]!;
    fake.listPage = (_input, index) => {
      const next = index % 2 === 0 ? a : b;
      return {
        IsTruncated: true,
        NextKeyMarker: next.Key,
        NextVersionIdMarker: next.VersionId,
        Versions: [idOf(entries[index % entries.length]!)],
      };
    };

    await expectStorageError(
      () => deleteAllVersions(fake.storage(), PREFIX, { pageSize: 2 }),
      'list',
      'PaginationStuck',
    );
    const page = { Bucket: BUCKET, Prefix: PREFIX, MaxKeys: 2 };
    expect(fake.inputsOf('ListObjectVersions')).toEqual([
      page,
      { ...page, KeyMarker: a.Key, VersionIdMarker: a.VersionId },
      { ...page, KeyMarker: b.Key, VersionIdMarker: b.VersionId },
    ]);
    expect(fake.inputsOf('DeleteObjects')).toEqual([]);
    expect(fake.inputsOf('DeleteObject')).toEqual([]);
    expect(fake.entries).toEqual(entries);
  });

  it.each(['Versions', 'DeleteMarkers'] as const)(
    'BIL-013: per una cartella, una voce in %s con VersionId vuoto è StorageError(list, MissingVersionId), e non si cancella nulla',
    async (field) => {
      const entries = shopEntries();
      const fake = new FakeBucket(entries);
      fake.listPage = (_input, index) =>
        index === 1 ? lastPageWith(field, [{ Key: `${PREFIX}senza-versione.txt`, VersionId: '' }]) : undefined;

      await expectStorageError(
        () => deleteAllVersions(fake.storage(), PREFIX, { pageSize: 2 }),
        'list',
        'MissingVersionId',
        ['senza-versione'],
      );
      expect(fake.inputsOf('DeleteObjects')).toEqual([]);
      expect(fake.inputsOf('DeleteObject')).toEqual([]);
      expect(fake.entries).toEqual(entries);
    },
  );

  it.each(['Versions', 'DeleteMarkers'] as const)(
    'BIL-013: per una cartella, una voce in %s fuori dal prefisso e senza VersionId è StorageError(list, UnexpectedKey): la chiave si controlla prima del VersionId, e non si cancella nulla',
    async (field) => {
      const entries = shopEntries();
      const fake = new FakeBucket(entries);
      fake.listPage = (_input, index) =>
        index === 1 ? lastPageWith(field, [{ Key: `${OTHER_PREFIX}intruso.txt` }]) : undefined;

      await expectStorageError(
        () => deleteAllVersions(fake.storage(), PREFIX, { pageSize: 2 }),
        'list',
        'UnexpectedKey',
        ['intruso'],
      );
      expect(fake.inputsOf('DeleteObjects')).toEqual([]);
      expect(fake.inputsOf('DeleteObject')).toEqual([]);
      expect(fake.entries).toEqual(entries);
    },
  );

  // Marcatori vuoti o assenti di una pagina troncata (casi aggiunti in fase test il 14/12/2026): un archivio che non
  // segue S3 alla lettera può mandare un marcatore vuoto al posto di uno assente. Un VersionIdMarker vuoto, che
  // l'archivio rifiuterebbe (come il secchio finto, InvalidArgument), non si manda mai; un KeyMarker vuoto, che per S3
  // farebbe ripartire l'elenco dall'inizio, nemmeno.

  it.each([
    { label: 'vuoto', marker: { NextVersionIdMarker: '' } },
    { label: 'assente', marker: {} },
  ])(
    'BIL-013: per una cartella con pageSize 3, una pagina troncata con NextKeyMarker e NextVersionIdMarker $label si segue con il solo KeyMarker, e tutte le voci si cancellano',
    async ({ marker }) => {
      const entries = shopEntries();
      const fake = new FakeBucket(entries);
      // La prima pagina finisce sull'ultima versione di a.txt: dal solo KeyMarker il secchio riparte dopo tutte le
      // versioni della chiave, con b.txt e fiscale/2026/doc.txt in una pagina non troncata, e non salta nessuna voce.
      fake.listPage = (_input, index) =>
        index === 0
          ? {
              IsTruncated: true,
              NextKeyMarker: entries[2]!.Key,
              ...marker,
              Versions: [entries[0]!, entries[1]!, entries[2]!].map(idOf),
            }
          : undefined;

      expect(await deleteAllVersions(fake.storage(), PREFIX, { pageSize: 3 })).toEqual({ deleted: 6 });

      const page = { Bucket: BUCKET, Prefix: PREFIX, MaxKeys: 3 };
      expect(fake.inputsOf('ListObjectVersions')).toEqual([
        page,
        { ...page, KeyMarker: entries[2]!.Key },
        verification,
      ]);
      expect(fake.remaining(PREFIX)).toEqual([]);
    },
  );

  it('BIL-013: per una cartella con pageSize 2, per la guardia un NextVersionIdMarker vuoto vale come assente: una pagina troncata con NextKeyMarker a.txt e NextVersionIdMarker vuoto, poi una con lo stesso NextKeyMarker e senza NextVersionIdMarker, sono la stessa coppia: StorageError(list, PaginationStuck) dopo due letture, e non si cancella nulla', async () => {
    const entries = shopEntries();
    const fake = new FakeBucket(entries);
    const key = entries[2]!.Key;
    fake.listPage = (_input, index) => ({
      IsTruncated: true,
      NextKeyMarker: key,
      ...(index === 0 ? { NextVersionIdMarker: '' } : {}),
      Versions: [idOf(entries[index % entries.length]!)],
    });

    await expectStorageError(
      () => deleteAllVersions(fake.storage(), PREFIX, { pageSize: 2 }),
      'list',
      'PaginationStuck',
    );
    const page = { Bucket: BUCKET, Prefix: PREFIX, MaxKeys: 2 };
    expect(fake.inputsOf('ListObjectVersions')).toEqual([page, { ...page, KeyMarker: key }]);
    expect(fake.inputsOf('DeleteObjects')).toEqual([]);
    expect(fake.inputsOf('DeleteObject')).toEqual([]);
    expect(fake.entries).toEqual(entries);
  });

  it.each([
    { label: 'e un NextVersionIdMarker', marker: () => ({ NextVersionIdMarker: nextVersionId() }) },
    { label: 'e senza NextVersionIdMarker', marker: () => ({}) },
  ])(
    'BIL-013: per una cartella con pageSize 2, una pagina troncata con NextKeyMarker vuoto $label è StorageError(list, PaginationStuck) subito, senza una lettura con KeyMarker vuoto, e non si cancella nulla',
    async ({ marker }) => {
      const entries = shopEntries();
      const fake = new FakeBucket(entries);
      const markers = marker();
      fake.listPage = () => ({ IsTruncated: true, NextKeyMarker: '', ...markers, Versions: [idOf(entries[0]!)] });

      await expectStorageError(
        () => deleteAllVersions(fake.storage(), PREFIX, { pageSize: 2 }),
        'list',
        'PaginationStuck',
      );
      expect(fake.inputsOf('ListObjectVersions')).toEqual([{ Bucket: BUCKET, Prefix: PREFIX, MaxKeys: 2 }]);
      expect(fake.inputsOf('DeleteObjects')).toEqual([]);
      expect(fake.inputsOf('DeleteObject')).toEqual([]);
      expect(fake.entries).toEqual(entries);
    },
  );
});

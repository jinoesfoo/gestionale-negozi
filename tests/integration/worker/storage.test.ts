import { randomUUID } from 'node:crypto';
import {
  DeleteObjectCommand,
  type DeleteObjectCommandInput,
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteAllVersions, shopFilesPrefix, StorageError } from '@/server/storage/delete-all-versions';
import { createStorage, storageConfigFromEnv } from '@/server/storage/s3';

// deleteAllVersions sull'emulatore S3 con versioning (05 BIL-T09: «Test: BIL-013 (compreso deleteAllVersions contro
// l'emulatore con versioning: dopo la chiamata ListObjectVersions sul prefisso non restituisce né versioni né delete
// marker, e un prefisso di un altro negozio resta intatto)»; note del piano, decisione 11 e «Controlli sul pacchetto
// installato»: da provare qui il comportamento di SeaweedFS 4.53 con versioni, delete marker e paginazione).
// Il client è quello del worker: createStorage(storageConfigFromEnv(...)) con le variabili S3_* di .env.test, che il
// setup del progetto int-worker carica in process.env (l'emulatore di infra/compose.dev.yml, bucket versionato
// app-dev, in locale e in CI). Il bucket è condiviso con i dati dello sviluppo e con gli altri file di test: la prova
// scrive, elenca e cancella solo sotto shops/<uuid casuale>/ dei negozi finti di questo file (A, B, un prefisso vuoto,
// quello della prova del ripiego e i due delle prove di un file, cioè di un prefisso senza «/» finale: correzioni della
// revisione del 13/12/2026, punto 2), e alla fine li ripulisce con un client dell'SDK indipendente dal codice in prova,
// come shops-purge-job.test.ts: con deleteAllVersions, se fosse guasta, le versioni resterebbero nel bucket condiviso.
// Le prove di un file non usano chiavi sotto la chiave stessa (…/2026-12.zip/parte.txt): un file e una «cartella» con
// lo stesso nome non sono provati su SeaweedFS.
// Un middleware del passo initialize registra i comandi mandati dal client, per controllare che l'elenco sia stato
// letto a più pagine prima di cancellare, e che senza voci da togliere (prefisso vuoto, …/exports/2026-1) non sia
// partito nessun DeleteObject né DeleteObjects. La prova del ripiego (decisione 11) usa un secondo client del worker,
// con un middleware dello stesso passo che rifiuta DeleteObjects con NotImplemented, come un fornitore che non accetta
// il checksum CRC32. Il comportamento dell'emulatore su cui contano queste prove (versioni, delete marker, paginazione
// e, per le prove di un file, il Prefix senza «/» finale come semplice inizio di testo, punto (d): senza, le due prove
// passerebbero anche con un deleteAllVersions che cancella le chiavi vicine) è confermato con il solo SDK da
// storage-emulator.test.ts. Un'ultima prova, con S3_ENDPOINT su una porta dove non risponde nessuno (127.0.0.1:1),
// conferma con l'errore vero dell'SDK il codice ECONNREFUSED del passo list, che il test unitario prova con le forme
// degli errori lette nei pacchetti installati.

const S3_VARIABLES = ['S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const;
type S3Variable = (typeof S3_VARIABLES)[number];

/** Le variabili S3_* di process.env; se ne manca una l'errore la nomina, senza valori. */
function s3Env(): Record<S3Variable, string> {
  const env: Partial<Record<S3Variable, string>> = {};
  for (const name of S3_VARIABLES) {
    const value = process.env[name];
    if (value === undefined || value === '') {
      throw new Error(`Manca ${name} in .env.test: confrontalo con .env.test.example.`);
    }
    env[name] = value;
  }
  return env as Record<S3Variable, string>;
}

const SHOP_A = randomUUID();
const SHOP_B = randomUUID();
const SHOP_EMPTY = randomUUID();
const SHOP_FALLBACK = randomUUID();
const SHOP_FILE = randomUUID();
const SHOP_PARTIAL = randomUUID();
const PREFIX_A = `shops/${SHOP_A}/`;
const PREFIX_B = `shops/${SHOP_B}/`;
const PREFIX_EMPTY = `shops/${SHOP_EMPTY}/`;
const PREFIX_FALLBACK = `shops/${SHOP_FALLBACK}/`;
const PREFIX_FILE = `shops/${SHOP_FILE}/`;
const PREFIX_PARTIAL = `shops/${SHOP_PARTIAL}/`;

/** Il valore di createStorage: il client dell'SDK e il bucket. */
interface S3Storage {
  client: S3Client;
  bucket: string;
}

let storage: S3Storage | undefined;
/** I comandi mandati dal client, nell'ordine (nome della classe del comando). */
const commands: string[] = [];

function s3(): S3Storage {
  if (storage === undefined) throw new Error('Client dell’archivio non creato: vedi l’errore di beforeAll.');
  return storage;
}

let raw: S3Client | undefined;

/**
 * Il client dell'SDK per la pulizia e per i controlli della prova del ripiego, indipendente da createStorage (il codice
 * in prova), come quello di shops-purge-job.test.ts: stile path verso l'emulatore e checksum solo dove l'API li richiede.
 */
function rawS3(): S3Storage {
  const env = s3Env();
  raw ??= new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return { client: raw, bucket: env.S3_BUCKET };
}

interface StoredVersion {
  key: string;
  versionId: string;
}

interface Listing {
  versions: StoredVersion[];
  deleteMarkers: StoredVersion[];
}

/** Confronto per unità di codice, senza regole della lingua. */
const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
const byKeyAndVersion = (a: StoredVersion, b: StoredVersion) =>
  compareText(a.key, b.key) || compareText(a.versionId, b.versionId);

/** Tutte le versioni e tutti i delete marker sotto il prefisso, con il client dell'SDK (tutte le pagine), in ordine. */
async function listVersions(prefix: string): Promise<Listing> {
  const { client, bucket } = rawS3();
  const versions: StoredVersion[] = [];
  const deleteMarkers: StoredVersion[] = [];
  let keyMarker: string | undefined;
  let versionIdMarker: string | undefined;
  for (let page = 0; page < 50; page += 1) {
    const output = await client.send(
      new ListObjectVersionsCommand({
        Bucket: bucket,
        Prefix: prefix,
        KeyMarker: keyMarker,
        VersionIdMarker: versionIdMarker,
      }),
    );
    for (const entry of output.Versions ?? []) {
      versions.push({ key: entry.Key ?? '', versionId: entry.VersionId ?? '' });
    }
    for (const entry of output.DeleteMarkers ?? []) {
      deleteMarkers.push({ key: entry.Key ?? '', versionId: entry.VersionId ?? '' });
    }
    if (output.IsTruncated !== true) {
      return { versions: versions.sort(byKeyAndVersion), deleteMarkers: deleteMarkers.sort(byKeyAndVersion) };
    }
    keyMarker = output.NextKeyMarker;
    versionIdMarker = output.NextVersionIdMarker;
  }
  throw new Error('ListObjectVersions non finisce: i marcatori delle pagine si ripetono.');
}

/**
 * Toglie dal bucket ogni versione e ogni delete marker rimasti sotto il prefisso, con DeleteObject e VersionId (pulizia
 * del test, con il client dell'SDK). Mai una chiave fuori dal prefisso (il bucket è condiviso), né una voce senza
 * VersionId, per la quale DeleteObject creerebbe un delete marker.
 */
async function removeAllVersions(prefix: string): Promise<void> {
  const { client, bucket } = rawS3();
  const { versions, deleteMarkers } = await listVersions(prefix);
  for (const entry of [...versions, ...deleteMarkers]) {
    if (!entry.key.startsWith(prefix) || entry.versionId === '') continue;
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: entry.key, VersionId: entry.versionId }));
  }
}

beforeAll(() => {
  const created: S3Storage = createStorage(storageConfigFromEnv(s3Env()));
  created.client.middlewareStack.add(
    (next, context) => (args) => {
      commands.push(context.commandName ?? 'sconosciuto');
      return next(args);
    },
    { step: 'initialize', name: 'bilT09CommandLog' },
  );
  storage = created;
});

afterAll(async () => {
  if (storage === undefined) return;
  const client = storage;
  try {
    // Tutti i prefissi di questo file, con il client dell'SDK e non con deleteAllVersions: se il codice in prova fosse
    // guasto, le versioni resterebbero nel bucket condiviso.
    const results = await Promise.allSettled(
      [PREFIX_A, PREFIX_B, PREFIX_EMPTY, PREFIX_FALLBACK, PREFIX_FILE, PREFIX_PARTIAL].map((prefix) =>
        removeAllVersions(prefix),
      ),
    );
    const failed = results.filter((result) => result.status === 'rejected').length;
    if (failed > 0) throw new Error(`Pulizia dei file di prova non riuscita per ${failed} prefissi.`);
  } finally {
    client.client.destroy();
    raw?.destroy();
  }
});

async function put(key: string, body: string): Promise<void> {
  const { client, bucket } = s3();
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'text/plain' }));
}

/** DeleteObject senza VersionId: con il versioning crea un delete marker. */
async function removeLatest(key: string): Promise<void> {
  const { client, bucket } = s3();
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

/** Le chiavi delle versioni e dei delete marker sotto un prefisso di questo file (pochi: una pagina sola). */
async function versionsUnder(prefix: string): Promise<{ versions: string[]; markers: string[] }> {
  const { client, bucket } = s3();
  const page = await client.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: prefix }));
  expect(page.IsTruncated ?? false).toBe(false);
  return {
    versions: (page.Versions ?? []).map((entry) => entry.Key ?? '').sort(),
    markers: (page.DeleteMarkers ?? []).map((entry) => entry.Key ?? '').sort(),
  };
}

/** Il contenuto della versione corrente di ogni chiave data, con il client dell'SDK. */
async function contents(keys: readonly string[]): Promise<Record<string, string | undefined>> {
  const { client, bucket } = rawS3();
  const read: Record<string, string | undefined> = {};
  for (const key of keys) {
    const output = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    read[key] = await output.Body?.transformToString();
  }
  return read;
}

describe('deleteAllVersions sull’emulatore S3 con versioning (BIL-013)', () => {
  it('BIL-013: dopo deleteAllVersions ListObjectVersions sul prefisso del negozio non restituisce né versioni né delete marker, e il prefisso di un altro negozio resta intatto', async () => {
    // Negozio A: due versioni di foto.jpg e poi un delete marker; due versioni di un documento annidato; un file
    // cancellato (una versione e un delete marker). Negozio B: un documento che deve restare.
    await put(`${PREFIX_A}foto.jpg`, 'prima versione');
    await put(`${PREFIX_A}foto.jpg`, 'seconda versione');
    await removeLatest(`${PREFIX_A}foto.jpg`);
    await put(`${PREFIX_A}fiscale/2026/doc.txt`, 'documento, prima versione');
    await put(`${PREFIX_A}fiscale/2026/doc.txt`, 'documento, seconda versione');
    await put(`${PREFIX_A}vecchio.txt`, 'file cancellato');
    await removeLatest(`${PREFIX_A}vecchio.txt`);
    await put(`${PREFIX_B}fiscale/2026/doc.txt`, 'documento del negozio B');

    // L'emulatore ha tenuto tutte le versioni: 5 versioni e 2 delete marker sotto A.
    expect(await versionsUnder(PREFIX_A)).toEqual({
      versions: [
        `${PREFIX_A}fiscale/2026/doc.txt`,
        `${PREFIX_A}fiscale/2026/doc.txt`,
        `${PREFIX_A}foto.jpg`,
        `${PREFIX_A}foto.jpg`,
        `${PREFIX_A}vecchio.txt`,
      ],
      markers: [`${PREFIX_A}foto.jpg`, `${PREFIX_A}vecchio.txt`],
    });

    commands.length = 0;
    expect(await deleteAllVersions(s3(), shopFilesPrefix(SHOP_A), { pageSize: 2 })).toEqual({ deleted: 7 });

    // Con 7 voci e pagine da 2 l'elenco ha richiesto più pagine, tutte lette prima della prima cancellazione, e alla
    // fine la verifica ha riletto il prefisso.
    const firstDelete = commands.findIndex((name) => name.startsWith('DeleteObject'));
    expect(firstDelete).toBeGreaterThanOrEqual(2);
    expect(commands.slice(0, firstDelete).every((name) => name === 'ListObjectVersionsCommand')).toBe(true);
    expect(commands.at(-1)).toBe('ListObjectVersionsCommand');

    expect(await versionsUnder(PREFIX_A)).toEqual({ versions: [], markers: [] });
    expect(await versionsUnder(PREFIX_B)).toEqual({ versions: [`${PREFIX_B}fiscale/2026/doc.txt`], markers: [] });
    const { client, bucket } = s3();
    const kept = await client.send(new GetObjectCommand({ Bucket: bucket, Key: `${PREFIX_B}fiscale/2026/doc.txt` }));
    expect(await kept.Body?.transformToString()).toBe('documento del negozio B');
  });

  it('BIL-013: sotto un prefisso senza file non cancella nulla e restituisce { deleted: 0 }', async () => {
    commands.length = 0;
    expect(await deleteAllVersions(s3(), shopFilesPrefix(SHOP_EMPTY))).toEqual({ deleted: 0 });
    expect(commands.filter((name) => name.startsWith('DeleteObject'))).toEqual([]);
    expect(await versionsUnder(PREFIX_EMPTY)).toEqual({ versions: [], markers: [] });
  });

  it('BIL-013: se l’archivio rifiuta DeleteObjects, deleteAllVersions ripiega su DeleteObject con VersionId e il prefisso resta vuoto', async () => {
    // Due versioni di un documento e poi un delete marker: 3 voci.
    await put(`${PREFIX_FALLBACK}fiscale/2026/doc.txt`, 'documento, prima versione');
    await put(`${PREFIX_FALLBACK}fiscale/2026/doc.txt`, 'documento, seconda versione');
    await removeLatest(`${PREFIX_FALLBACK}fiscale/2026/doc.txt`);
    const before = await listVersions(PREFIX_FALLBACK);
    expect(before.versions).toHaveLength(2);
    expect(before.deleteMarkers).toHaveLength(1);

    // Un secondo client del worker. Il suo middleware del passo initialize registra i comandi, con Key e VersionId di
    // ogni DeleteObject, e finché rejectDeleteObjects è acceso rifiuta DeleteObjects prima che parta la richiesta, con
    // l'errore NotImplemented (501) di un fornitore che non accetta il checksum CRC32 (decisione 11).
    const rejecting: S3Storage = createStorage(storageConfigFromEnv(s3Env()));
    const sent: string[] = [];
    const singleDeletes: StoredVersion[] = [];
    let rejectDeleteObjects = false;
    rejecting.client.middlewareStack.add(
      (next, context) => async (args) => {
        const name = context.commandName ?? 'sconosciuto';
        sent.push(name);
        if (name === 'DeleteObjectCommand') {
          const input = args.input as DeleteObjectCommandInput;
          singleDeletes.push({ key: input.Key ?? '', versionId: input.VersionId ?? '' });
        }
        if (rejectDeleteObjects && name === 'DeleteObjectsCommand') {
          throw new S3ServiceException({
            name: 'NotImplemented',
            $fault: 'server',
            $metadata: { httpStatusCode: 501 },
            message: 'DeleteObjects rifiutata dalla prova del ripiego (BIL-T09).',
          });
        }
        return next(args);
      },
      { step: 'initialize', name: 'bilT09RejectDeleteObjects' },
    );
    rejectDeleteObjects = true;
    try {
      expect(await deleteAllVersions(rejecting, shopFilesPrefix(SHOP_FALLBACK))).toEqual({ deleted: 3 });
    } finally {
      rejectDeleteObjects = false;
      rejecting.client.destroy();
    }

    // DeleteObjects tentata e rifiutata, poi DeleteObject per ciascuna delle 3 voci, e alla fine la verifica che rilegge
    // il prefisso.
    expect(sent).toEqual([
      'ListObjectVersionsCommand',
      'DeleteObjectsCommand',
      'DeleteObjectCommand',
      'DeleteObjectCommand',
      'DeleteObjectCommand',
      'ListObjectVersionsCommand',
    ]);
    expect([...singleDeletes].sort(byKeyAndVersion), 'DeleteObject con il VersionId di ogni voce elencata').toEqual(
      [...before.versions, ...before.deleteMarkers].sort(byKeyAndVersion),
    );
    expect(await listVersions(PREFIX_FALLBACK), 'nessuna versione né delete marker sul prefisso').toEqual({
      versions: [],
      deleteMarkers: [],
    });
  });

  it('BIL-013: deleteAllVersions di un file (prefisso senza «/» finale) toglie solo le due versioni e il delete marker della chiave esatta: { deleted: 3 }, e sotto exports/ restano una versione di 2026-10.zip e una di 2026-12.zip.bak, con il loro contenuto, senza delete marker', async () => {
    const key = `${PREFIX_FILE}exports/2026-12.zip`;
    const october = `${PREFIX_FILE}exports/2026-10.zip`;
    await put(key, 'esportazione, prima versione');
    await put(key, 'esportazione, seconda versione');
    await removeLatest(key);
    await put(`${key}.bak`, 'copia dell’esportazione');
    await put(october, 'esportazione di ottobre');
    expect(await versionsUnder(`${PREFIX_FILE}exports/`)).toEqual({
      versions: [october, key, key, `${key}.bak`],
      markers: [key],
    });

    expect(await deleteAllVersions(s3(), key)).toEqual({ deleted: 3 });

    expect(await versionsUnder(`${PREFIX_FILE}exports/`)).toEqual({ versions: [october, `${key}.bak`], markers: [] });
    expect(await contents([october, `${key}.bak`])).toEqual({
      [october]: 'esportazione di ottobre',
      [`${key}.bak`]: 'copia dell’esportazione',
    });
  });

  it('BIL-013: deleteAllVersions di un prefisso senza «/» finale che è solo l’inizio di altre chiavi (…/exports/2026-1) dà { deleted: 0 } senza nessun DeleteObject né DeleteObjects, e le versioni e i contenuti di 2026-10.zip, 2026-11.zip e 2026-12.zip restano come prima', async () => {
    const files: Record<string, string> = {
      [`${PREFIX_PARTIAL}exports/2026-10.zip`]: 'esportazione di ottobre',
      [`${PREFIX_PARTIAL}exports/2026-11.zip`]: 'esportazione di novembre',
      [`${PREFIX_PARTIAL}exports/2026-12.zip`]: 'esportazione di dicembre',
    };
    for (const [key, body] of Object.entries(files)) await put(key, body);
    const before = await listVersions(PREFIX_PARTIAL);
    expect(before.versions).toHaveLength(3);
    expect(before.deleteMarkers).toEqual([]);

    commands.length = 0;
    expect(await deleteAllVersions(s3(), `${PREFIX_PARTIAL}exports/2026-1`)).toEqual({ deleted: 0 });

    expect(commands.filter((name) => name.startsWith('DeleteObject'))).toEqual([]);
    expect(await listVersions(PREFIX_PARTIAL)).toEqual(before);
    expect(await contents(Object.keys(files))).toEqual(files);
  });

  it('BIL-013: con l’archivio irraggiungibile (S3_ENDPOINT su una porta dove non risponde nessuno) deleteAllVersions rifiuta con StorageError(list, ECONNREFUSED), con l’errore vero dell’SDK, senza id del negozio, bucket né indirizzo nel messaggio', async () => {
    const unreachable: S3Storage = createStorage(
      storageConfigFromEnv({ ...s3Env(), S3_ENDPOINT: 'http://127.0.0.1:1' }),
    );
    const shop = randomUUID();
    try {
      const error = await deleteAllVersions(unreachable, shopFilesPrefix(shop)).then(
        () => undefined,
        (rejected: unknown) => rejected,
      );
      expect(error).toBeInstanceOf(StorageError);
      const storageError = error as StorageError;
      expect({ name: storageError.name, step: storageError.step, code: storageError.code }).toEqual({
        name: 'StorageError',
        step: 'list',
        code: 'ECONNREFUSED',
      });
      for (const fragment of [shop, unreachable.bucket, '127.0.0.1']) {
        expect(storageError.message).not.toContain(fragment);
      }
    } finally {
      unreachable.client.destroy();
    }
  });
});

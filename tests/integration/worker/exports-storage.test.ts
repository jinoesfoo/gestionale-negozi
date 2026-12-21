import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { DeleteObjectCommand, ListObjectVersionsCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { StorageError } from '@/server/storage/delete-all-versions';
import { DOWNLOAD_URL_SECONDS, getDownloadUrl } from '@/server/storage/download-url';
import { listShopFiles, readObjectStream } from '@/server/storage/shop-files';
import { UPLOAD_PART_BYTES, UPLOAD_QUEUE_SIZE, uploadStream } from '@/server/storage/upload-stream';
import { closeInvoiceFilesClient, readObject, s3Env, testStorage, writeObject } from '../../fixtures/invoice-files';

// Le funzioni dell'archivio dell'esportazione sull'emulatore S3 (08 NEG-008, OPS-031, §Esportazione; note del piano di
// OPS-T08, decisione 3), con il client del worker (createStorage sulle variabili S3_* di .env.test, che il setup di
// int-worker carica: l'emulatore SeaweedFS di infra/compose.dev.yml, bucket versionato app-dev, stile path):
// - uploadStream(storage, { shopId }, key, body, contentType) di src/server/storage/upload-stream.ts: Upload di
//   @aws-sdk/lib-storage con parti da UPLOAD_PART_BYTES (8 MiB), UPLOAD_QUEUE_SIZE (2) alla volta; un corpo di 9 MiB
//   da uno stream diventa un caricamento in più parti (8 MiB + 1 MiB), uno piccolo una PutObject; restituisce
//   { sizeBytes }, i byte caricati. Una chiave fuori da shops/<ctx.shopId>/ o non ammessa (isAllowedObjectKey) è
//   StorageError('key', 'InvalidKey') senza nessuna chiamata all'archivio;
// - getDownloadUrl(storage, { shopId }, key, { filename }) di src/server/storage/download-url.ts: un link firmato GET
//   di DOWNLOAD_URL_SECONDS (900) secondi, con ResponseContentDisposition `attachment; filename="<filename>"`; fetch del
//   link restituisce il file con quell'intestazione; stesso controllo della chiave, senza chiamate;
// - listShopFiles(storage, { shopId }, { excludePrefixes }) e readObjectStream(storage, ctx, key) di
//   src/server/storage/shop-files.ts: le chiavi correnti sotto shops/<id>/ (una volta sola, con la dimensione della
//   versione corrente; non le chiavi con un delete marker; non quelle sotto i prefissi esclusi, scritti come chiavi
//   intere, per esempio shops/<id>/exports/), e la lettura in streaming di un file del negozio (stesso controllo della
//   chiave). Il comportamento dell'emulatore con lib-storage e con i link firmati lo conferma col solo SDK
//   storage-emulator-exports.test.ts.
// Un middleware del passo initialize registra i comandi mandati dal client in prova, con la chiave e la dimensione del
// corpo. Il bucket è condiviso: ogni prova scrive solo sotto shops/<uuid casuale>/ di negozi finti di questo file, e
// alla fine il file toglie ogni versione e ogni delete marker sotto quei prefissi con un client dell'SDK indipendente.
// I moduli nascono in fase codice: finché mancano, le prove falliscono.

const MIB = 1024 * 1024;
const SHOP = randomUUID();
const OTHER_SHOP = randomUUID();
const LIST_SHOP = randomUUID();
const PREFIXES = [SHOP, OTHER_SHOP, LIST_SHOP].map((id) => `shops/${id}/`);
const FILENAME = 'esportazione-prova-2026-12-21.zip';

/** Un file del negozio come lo dà listShopFiles (contratto della fase test). */
interface ShopFile {
  key: string;
  size: number;
}

interface SentCommand {
  name: string;
  key: string | undefined;
  /** La dimensione del corpo (UploadPart e PutObject con un corpo in memoria), se si conosce. */
  bodyBytes: number | undefined;
  partNumber: number | undefined;
}

const sent: SentCommand[] = [];

/** L'archivio in prova: il client del worker, con il registro dei comandi. */
const storage = testStorage();
storage.client.middlewareStack.add(
  (next, context) => (args) => {
    const input = args.input as { Key?: string; Body?: unknown; PartNumber?: number };
    const body = input.Body;
    sent.push({
      name: context.commandName ?? 'sconosciuto',
      key: input.Key,
      bodyBytes: body instanceof Uint8Array ? body.byteLength : typeof body === 'string' ? body.length : undefined,
      partNumber: input.PartNumber,
    });
    return next(args);
  },
  { step: 'initialize', name: 'opsT08CommandLog' },
);

let raw: S3Client | undefined;

/** Il client dell'SDK per controlli e pulizia, indipendente dal codice in prova. */
function rawS3(): { client: S3Client; bucket: string } {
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

/** Versioni e delete marker sotto il prefisso (tutte le pagine), come coppie chiave e VersionId. */
async function listVersions(prefix: string): Promise<{ key: string; versionId: string; marker: boolean }[]> {
  const { client, bucket } = rawS3();
  const entries: { key: string; versionId: string; marker: boolean }[] = [];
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
      entries.push({ key: entry.Key ?? '', versionId: entry.VersionId ?? '', marker: false });
    }
    for (const entry of output.DeleteMarkers ?? []) {
      entries.push({ key: entry.Key ?? '', versionId: entry.VersionId ?? '', marker: true });
    }
    if (output.IsTruncated !== true) return entries;
    keyMarker = output.NextKeyMarker;
    versionIdMarker = output.NextVersionIdMarker;
  }
  throw new Error('ListObjectVersions non finisce: i marcatori delle pagine si ripetono.');
}

/** Toglie ogni versione e ogni delete marker sotto il prefisso (pulizia, mai fuori dal prefisso). */
async function removeAllVersions(prefix: string): Promise<void> {
  const { client, bucket } = rawS3();
  for (const entry of await listVersions(prefix)) {
    if (!entry.key.startsWith(prefix) || entry.versionId === '') continue;
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: entry.key, VersionId: entry.versionId }));
  }
}

/** Un byte deterministico per posizione: il contenuto si ricostruisce e si confronta senza tenerlo due volte. */
const byteAt = (position: number) => (position * 31 + (position >> 13)) & 0xff;

/** Uno stream di `total` byte deterministici, a pezzi da 64 KiB (non allineati alle parti da 8 MiB). */
function generatedStream(total: number): Readable {
  const chunkSize = 64 * 1024 + 7;
  return Readable.from(
    (function* () {
      for (let start = 0; start < total; start += chunkSize) {
        const chunk = Buffer.alloc(Math.min(chunkSize, total - start));
        for (let index = 0; index < chunk.length; index += 1) chunk[index] = byteAt(start + index);
        yield chunk;
      }
    })(),
  );
}

/** Lo sha256 dei `total` byte deterministici. */
function generatedHash(total: number): string {
  const hash = createHash('sha256');
  const chunk = Buffer.alloc(MIB);
  for (let start = 0; start < total; start += MIB) {
    const length = Math.min(MIB, total - start);
    for (let index = 0; index < length; index += 1) chunk[index] = byteAt(start + index);
    hash.update(chunk.subarray(0, length));
  }
  return hash.digest('hex');
}

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/** Tutto il contenuto di uno stream. */
async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}

/** L'errore con cui la promessa rifiuta (il test fallisce se si risolve). */
async function rejection(run: Promise<unknown>): Promise<unknown> {
  const outcome = await run.then(
    () => 'risolta',
    (error: unknown) => ({ error }),
  );
  expect(outcome, 'la chiamata rifiuta').not.toBe('risolta');
  return (outcome as { error: unknown }).error;
}

/** Controlla che l'errore sia StorageError('key', 'InvalidKey'). */
function expectInvalidKey(error: unknown): void {
  expect(error).toBeInstanceOf(StorageError);
  expect(error).toMatchObject({ step: 'key', code: 'InvalidKey' });
}

/** Le chiavi rifiutate per il negozio SHOP: di un altro negozio, delle fatture, cartelle, «..», senza file. */
const FOREIGN_KEYS = [
  `shops/${OTHER_SHOP}/exports/${randomUUID()}.zip`,
  `platform/invoices/2026/${randomUUID()}.pdf`,
  `shops/${SHOP}/exports/`,
  `shops/${SHOP}/../${OTHER_SHOP}/exports/x.zip`,
  `shops/${SHOP}`,
  `shops/${SHOP.toUpperCase()}/exports/x.zip`,
];

beforeEach(() => {
  sent.length = 0;
});

afterAll(async () => {
  try {
    const results = await Promise.allSettled(PREFIXES.map((prefix) => removeAllVersions(prefix)));
    const failed = results.filter((result) => result.status === 'rejected').length;
    if (failed > 0) throw new Error(`Pulizia dei file di prova non riuscita per ${failed} prefissi.`);
  } finally {
    storage.client.destroy();
    raw?.destroy();
    closeInvoiceFilesClient();
  }
});

describe('uploadStream: caricamento in streaming sotto shops/<id>/ (NEG-008, OPS-030)', () => {
  it('OPS-030: le costanti del caricamento sono parti da 8 MiB, 2 alla volta', () => {
    expect(UPLOAD_PART_BYTES).toBe(8 * MIB);
    expect(UPLOAD_QUEUE_SIZE).toBe(2);
  });

  it('OPS-030 NEG-008: uno stream di 9 MiB diventa un caricamento in più parti (8 MiB e 1 MiB) sotto la chiave data: l’oggetto è completo, con il tipo dato, e sizeBytes è 9 MiB', async () => {
    const key = `shops/${SHOP}/exports/${randomUUID()}.zip`;
    const total = 9 * MIB;

    const result = await uploadStream(storage, { shopId: SHOP }, key, generatedStream(total), 'application/zip');

    expect(result).toEqual({ sizeBytes: total });
    const names = sent.map((command) => command.name);
    expect(names).toContain('CreateMultipartUploadCommand');
    expect(names).toContain('CompleteMultipartUploadCommand');
    expect(names).not.toContain('PutObjectCommand');
    expect(names).not.toContain('AbortMultipartUploadCommand');
    const parts = sent
      .filter((command) => command.name === 'UploadPartCommand')
      .sort((a, b) => (a.partNumber ?? 0) - (b.partNumber ?? 0))
      .map((command) => [command.partNumber, command.bodyBytes]);
    expect(parts, 'due parti: 8 MiB e il resto').toEqual([
      [1, 8 * MIB],
      [2, 1 * MIB],
    ]);
    expect(
      sent.filter((command) => command.key !== key),
      'ogni comando usa la chiave data',
    ).toEqual([]);
    const stored = await readObject(key);
    expect(stored?.contentType).toBe('application/zip');
    expect(stored?.body.length).toBe(total);
    expect(sha256(stored!.body), 'il contenuto è quello dello stream').toBe(generatedHash(total));
  });

  it('OPS-030: un corpo piccolo si carica con una PutObject, e sizeBytes sono i suoi byte', async () => {
    const key = `shops/${SHOP}/exports/${randomUUID()}.zip`;
    const body = Buffer.from('un archivio piccolo, «àèé»', 'utf8');

    const result = await uploadStream(storage, { shopId: SHOP }, key, Readable.from([body]), 'application/zip');

    expect(result).toEqual({ sizeBytes: body.length });
    expect(sent.map((command) => command.name)).toEqual(['PutObjectCommand']);
    const stored = await readObject(key);
    expect(stored?.body.equals(body)).toBe(true);
    expect(stored?.contentType).toBe('application/zip');
  });

  it.each(FOREIGN_KEYS)(
    'NEG-008: la chiave %s fuori da shops/<ctx.shopId>/ o non ammessa è rifiutata con StorageError key InvalidKey, senza chiamate all’archivio e senza scrivere',
    async (key) => {
      const error = await rejection(
        uploadStream(storage, { shopId: SHOP }, key, Readable.from([Buffer.from('non deve arrivare')]), 'text/plain'),
      );

      expectInvalidKey(error);
      expect(sent, 'nessun comando all’archivio').toEqual([]);
      if (key.startsWith(`shops/${OTHER_SHOP}/`)) expect(await listVersions(key)).toEqual([]);
    },
  );
});

describe('getDownloadUrl: il link firmato di 15 minuti (NEG-008, OPS-031)', () => {
  it('OPS-031: DOWNLOAD_URL_SECONDS è 900', () => {
    expect(DOWNLOAD_URL_SECONDS).toBe(900);
  });

  it('OPS-031 NEG-008: il link firmato del file del negozio punta all’archivio, scade in 900 secondi e, scaricato con fetch, dà il file con content-disposition attachment e il nome dato', async () => {
    const key = `shops/${SHOP}/exports/${randomUUID()}.zip`;
    const content = `esportazione di prova ${randomUUID()}`;
    await writeObject(key, content, 'application/zip');

    const url = await getDownloadUrl(storage, { shopId: SHOP }, key, { filename: FILENAME });

    const endpoint = s3Env().S3_ENDPOINT.replace(/\/$/, '');
    expect(url.startsWith(`${endpoint}/`), 'il link porta all’archivio').toBe(true);
    const parsed = new URL(url);
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(decodeURIComponent(parsed.pathname)).toContain(key);
    expect(parsed.searchParams.get('response-content-disposition')).toBe(`attachment; filename="${FILENAME}"`);

    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(`attachment; filename="${FILENAME}"`);
    expect(await response.text()).toBe(content);
  });

  it.each(FOREIGN_KEYS)(
    'NEG-008: getDownloadUrl rifiuta la chiave %s con StorageError key InvalidKey, senza chiamate',
    async (key) => {
      const error = await rejection(getDownloadUrl(storage, { shopId: SHOP }, key, { filename: FILENAME }));

      expectInvalidKey(error);
      expect(sent).toEqual([]);
    },
  );

  it.each(['esportazione prova.zip', 'esportazione"x.zip', '../esportazione.zip', 'esportazione\r\n.zip', 'è.zip'])(
    'OPS-031: un nome di file con caratteri fuori da [A-Za-z0-9._-] (%j) è RangeError, senza chiamate',
    async (filename) => {
      const key = `shops/${SHOP}/exports/${randomUUID()}.zip`;
      const error = await rejection(getDownloadUrl(storage, { shopId: SHOP }, key, { filename }));

      expect(error).toBeInstanceOf(RangeError);
      expect(sent).toEqual([]);
    },
  );
});

describe('listShopFiles e readObjectStream: i file correnti del negozio (NEG-008, OPS-030)', () => {
  it('OPS-030 NEG-008: listShopFiles dà ogni chiave corrente sotto shops/<id>/ una volta sola, con la dimensione della versione corrente; non una chiave con un delete marker, non quelle sotto i prefissi esclusi, non quelle di un altro negozio', async () => {
    const prefix = `shops/${LIST_SHOP}/`;
    const { client, bucket } = rawS3();
    const put = (key: string, body: string) =>
      client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'text/plain' }));
    await put(`${prefix}listino.txt`, 'prima versione, più lunga della seconda');
    await put(`${prefix}listino.txt`, 'seconda');
    await put(`${prefix}vecchio.txt`, 'poi cancellato');
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: `${prefix}vecchio.txt` }));
    await put(`${prefix}fiscale/2026/registro.csv`, 'a,b\n1,2\n');
    await put(`${prefix}exports/${randomUUID()}.zip`, 'esportazione precedente');
    await put(`shops/${OTHER_SHOP}/altro.txt`, 'di un altro negozio');

    const files: ShopFile[] = await listShopFiles(
      storage,
      { shopId: LIST_SHOP },
      {
        excludePrefixes: [`${prefix}exports/`],
      },
    );

    const listed = files.map(({ key, size }) => ({ key, size })).sort((a, b) => (a.key < b.key ? -1 : 1));
    expect(listed).toEqual([
      { key: `${prefix}fiscale/2026/registro.csv`, size: Buffer.byteLength('a,b\n1,2\n') },
      { key: `${prefix}listino.txt`, size: Buffer.byteLength('seconda') },
    ]);

    const all: ShopFile[] = await listShopFiles(storage, { shopId: LIST_SHOP }, { excludePrefixes: [] });
    expect(
      all.map(({ key }) => key).filter((key) => key.startsWith(`${prefix}exports/`)),
      'senza prefissi esclusi compare anche l’esportazione precedente',
    ).toHaveLength(1);
    expect(all.every(({ key }) => key.startsWith(prefix))).toBe(true);
  });

  it('OPS-030: readObjectStream legge in streaming tutto il file del negozio (9 MiB)', async () => {
    const key = `shops/${SHOP}/documenti/${randomUUID()}.bin`;
    const total = 9 * MIB;
    await uploadStream(storage, { shopId: SHOP }, key, generatedStream(total), 'application/octet-stream');

    const stream = await readObjectStream(storage, { shopId: SHOP }, key);

    expect(stream).toBeInstanceOf(Readable);
    const body = await collect(stream);
    expect(body.length).toBe(total);
    expect(sha256(body)).toBe(generatedHash(total));
  });

  it('NEG-008: readObjectStream rifiuta la chiave di un altro negozio con StorageError key InvalidKey, senza chiamate', async () => {
    const key = `shops/${OTHER_SHOP}/altro-${randomUUID()}.txt`;
    await writeObject(key, 'di un altro negozio', 'text/plain');
    sent.length = 0;

    const error = await rejection(readObjectStream(storage, { shopId: SHOP }, key));

    expectInvalidKey(error);
    expect(sent).toEqual([]);
  });
});

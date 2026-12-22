import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, ListObjectVersionsCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { closeInvoiceFilesClient, readObject, s3Env, testStorage } from '../../fixtures/invoice-files';

// Il comportamento dell'emulatore S3 e di node-postgres su cui conta l'esportazione dei negozi (08 §Esportazione; note
// del piano di OPS-T08, «Punti da controllare in fase test»: Upload e getSignedUrl sull'emulatore SeaweedFS con lo
// stile path, il nome del file scaricato con ResponseContentDisposition, DECLARE … CURSOR con un parametro nel
// protocollo esteso di node-postgres). Come storage-emulator.test.ts il file usa solo le librerie, nessun modulo nuovo
// di src/server/storage/: passa già in fase test e conferma quello che exports-storage.test.ts ed
// exports-build.test.ts danno per scontato:
// (a) Upload di @aws-sdk/lib-storage 3.1189.0, con partSize 8 MiB e queueSize 2 (i valori di UPLOAD_PART_BYTES e
//     UPLOAD_QUEUE_SIZE), carica uno stream di 9 MiB in più parti (CreateMultipartUpload, due UploadPart da 8 MiB e
//     1 MiB, CompleteMultipartUpload) e un corpo piccolo con una PutObject, con lo stile path (host dell'endpoint e
//     /<bucket>/<chiave>), e l'oggetto letto dopo è completo;
// (b) getSignedUrl di @aws-sdk/s3-request-presigner con ResponseContentDisposition e expiresIn 900 dà un link
//     (X-Amz-Expires=900) che fetch scarica, con l'intestazione content-disposition chiesta e il contenuto giusto;
// (c) con node-postgres (rolePool('worker'), il ruolo app_worker del lavoro exports.build) DECLARE c NO SCROLL CURSOR
//     FOR SELECT … WHERE x = $1, con il parametro passato a parte (protocollo esteso), e poi FETCH 500 FROM c
//     funzionano dentro una transazione in sola lettura e repeatable read, a blocchi fino alla fine. Se PostgreSQL o il
//     driver rifiutano il parametro nel DECLARE, la prova lo dice con il codice e il messaggio: allora l'uuid del negozio,
//     già controllato, si scrive nel testo della query (note del piano).
// Il client S3 è quello del codice (createStorage sulle variabili S3_* di .env.test, aiuto testStorage di
// tests/fixtures/invoice-files.ts, modulo esistente da BIL-T09), con un middleware del passo build che registra comando,
// host e percorso di ogni richiesta e uno del passo initialize che registra la dimensione delle parti. Il bucket è
// condiviso: il file scrive solo sotto il suo shops/<uuid casuale>/, e alla fine ne toglie ogni versione e ogni delete
// marker.

const MIB = 1024 * 1024;
const PREFIX = `shops/${randomUUID()}/`;
const DISPOSITION = 'attachment; filename="esportazione-prova-2026-12-21.zip"';

interface SentRequest {
  name: string;
  hostname: string | undefined;
  path: string | undefined;
}

const requests: SentRequest[] = [];
const partSizes: { partNumber: number | undefined; bytes: number | undefined }[] = [];

const storage = testStorage();
storage.client.middlewareStack.add(
  (next, context) => (args) => {
    const request = args.request as { hostname?: string; path?: string };
    requests.push({ name: context.commandName ?? 'sconosciuto', hostname: request.hostname, path: request.path });
    return next(args);
  },
  { step: 'build', name: 'opsT08RequestLog' },
);
storage.client.middlewareStack.add(
  (next, context) => (args) => {
    if (context.commandName === 'UploadPartCommand') {
      const input = args.input as { PartNumber?: number; Body?: unknown };
      partSizes.push({
        partNumber: input.PartNumber,
        bytes: input.Body instanceof Uint8Array ? input.Body.byteLength : undefined,
      });
    }
    return next(args);
  },
  { step: 'initialize', name: 'opsT08PartLog' },
);

/** Un byte deterministico per posizione. */
const byteAt = (position: number) => (position * 17 + (position >> 11)) & 0xff;

/** Uno stream di `total` byte deterministici, a pezzi non allineati alle parti. */
function generatedStream(total: number): Readable {
  const chunkSize = 100_003;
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

/** Lo stile path: host dell'endpoint e percorso /<bucket>/<chiave>. */
function expectPathStyle(key: string): void {
  const { S3_ENDPOINT, S3_BUCKET } = s3Env();
  const hostname = new URL(S3_ENDPOINT).hostname;
  expect(requests.length, 'almeno una richiesta').toBeGreaterThan(0);
  for (const request of requests) {
    expect(request.hostname, `${request.name}: host dell'endpoint`).toBe(hostname);
    expect(decodeURIComponent(request.path ?? ''), `${request.name}: /<bucket>/<chiave>`).toBe(`/${S3_BUCKET}/${key}`);
  }
}

async function removeAllVersions(prefix: string): Promise<void> {
  const { client, bucket } = storage;
  for (let round = 0; round < 50; round += 1) {
    const page = await client.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: prefix }));
    const entries = [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])].filter(
      (entry) => entry.Key?.startsWith(prefix) === true && (entry.VersionId ?? '') !== '',
    );
    if (entries.length === 0) return;
    for (const entry of entries) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: entry.Key, VersionId: entry.VersionId }));
    }
  }
  throw new Error('Pulizia dei file di prova non finita.');
}

beforeEach(() => {
  requests.length = 0;
  partSizes.length = 0;
});

afterAll(async () => {
  try {
    await removeAllVersions(PREFIX);
  } finally {
    storage.client.destroy();
    closeInvoiceFilesClient();
    await closeRolePools();
  }
});

describe('emulatore S3 e node-postgres: il comportamento su cui conta l’esportazione (OPS-030, OPS-031)', () => {
  it('OPS-030: (emulatore) Upload di lib-storage con partSize 8 MiB e queueSize 2 carica uno stream di 9 MiB in più parti (8 MiB e 1 MiB), con lo stile path, e l’oggetto è completo', async () => {
    const key = `${PREFIX}exports/${randomUUID()}.zip`;
    const total = 9 * MIB;
    const upload = new Upload({
      client: storage.client,
      params: { Bucket: storage.bucket, Key: key, Body: generatedStream(total), ContentType: 'application/zip' },
      partSize: 8 * MIB,
      queueSize: 2,
      leavePartsOnError: false,
    });

    await upload.done();

    const names = requests.map((request) => request.name);
    expect(names.filter((name) => name !== 'UploadPartCommand')).toEqual([
      'CreateMultipartUploadCommand',
      'CompleteMultipartUploadCommand',
    ]);
    expect(names.filter((name) => name === 'UploadPartCommand')).toHaveLength(2);
    expect([...partSizes].sort((a, b) => (a.partNumber ?? 0) - (b.partNumber ?? 0))).toEqual([
      { partNumber: 1, bytes: 8 * MIB },
      { partNumber: 2, bytes: 1 * MIB },
    ]);
    expectPathStyle(key);
    const stored = await readObject(key);
    expect(stored?.contentType).toBe('application/zip');
    expect(stored?.body.length).toBe(total);
    expect(createHash('sha256').update(stored!.body).digest('hex')).toBe(generatedHash(total));
  });

  it('OPS-030: (emulatore) Upload di lib-storage con un corpo piccolo da uno stream fa una sola PutObject, con lo stile path', async () => {
    const key = `${PREFIX}exports/${randomUUID()}.zip`;
    const body = Buffer.from('archivio piccolo');
    const upload = new Upload({
      client: storage.client,
      params: { Bucket: storage.bucket, Key: key, Body: Readable.from([body]), ContentType: 'application/zip' },
      partSize: 8 * MIB,
      queueSize: 2,
      leavePartsOnError: false,
    });

    await upload.done();

    expect(requests.map((request) => request.name)).toEqual(['PutObjectCommand']);
    expectPathStyle(key);
    expect((await readObject(key))?.body.equals(body)).toBe(true);
  });

  it('OPS-031: (emulatore) getSignedUrl con ResponseContentDisposition e expiresIn 900 dà un link con X-Amz-Expires=900 che fetch scarica con content-disposition attachment e il nome del file', async () => {
    const key = `${PREFIX}exports/${randomUUID()}.zip`;
    const content = Buffer.from(`contenuto dell’esportazione ${randomUUID()}`);
    await new Upload({
      client: storage.client,
      params: { Bucket: storage.bucket, Key: key, Body: content, ContentType: 'application/zip' },
    }).done();

    const url = await getSignedUrl(
      storage.client,
      new GetObjectCommand({ Bucket: storage.bucket, Key: key, ResponseContentDisposition: DISPOSITION }),
      { expiresIn: 900 },
    );

    const { S3_ENDPOINT, S3_BUCKET } = s3Env();
    expect(url.startsWith(`${S3_ENDPOINT.replace(/\/$/, '')}/${S3_BUCKET}/`), 'stile path').toBe(true);
    const parsed = new URL(url);
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(parsed.searchParams.get('response-content-disposition')).toBe(DISPOSITION);

    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(DISPOSITION);
    expect(Buffer.from(await response.arrayBuffer()).equals(content)).toBe(true);
  });

  it('OPS-032: (node-postgres) come app_worker, in una transazione in sola lettura e repeatable read, DECLARE c NO SCROLL CURSOR FOR SELECT … WHERE shop_id = $1 con il parametro a parte e poi FETCH 500 FROM c restituiscono le righe a blocchi di 500 fino alla fine', async () => {
    const shopA = randomUUID();
    const shopB = randomUUID();
    const client = await rolePool('worker').connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const role = await client.query<{ current_user: string }>('SELECT current_user');
      expect(role.rows[0]?.current_user).toBe('app_worker');
      try {
        await client.query(
          `DECLARE c NO SCROLL CURSOR FOR
             SELECT t.n, t.shop_id::text AS shop_id
               FROM (SELECT g AS n, (CASE WHEN g % 2 = 0 THEN '${shopA}' ELSE '${shopB}' END)::uuid AS shop_id
                       FROM generate_series(1, 1100) AS g) AS t
              WHERE t.shop_id = $1
              ORDER BY t.n`,
          [shopA],
        );
      } catch (error) {
        const { code, message } = error as { code?: string; message?: string };
        expect.fail(
          `DECLARE … CURSOR con un parametro rifiutata (SQLSTATE ${code ?? 'senza codice'}: ${message ?? ''}): ` +
            'il lavoro exports.build deve scrivere l’uuid del negozio nel testo della query.',
        );
      }
      const blocks: number[][] = [];
      for (let round = 0; round < 10; round += 1) {
        const fetched = await client.query<{ n: number; shop_id: string }>('FETCH 500 FROM c');
        expect(fetched.rows.every((row) => row.shop_id === shopA)).toBe(true);
        blocks.push(fetched.rows.map((row) => row.n));
        if (fetched.rows.length === 0) break;
      }
      expect(blocks.map((block) => block.length)).toEqual([500, 50, 0]);
      expect(blocks.flat()).toEqual(Array.from({ length: 550 }, (_, index) => 2 * (index + 1)));
      await client.query('CLOSE c');
      await client.query('COMMIT');
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });
});

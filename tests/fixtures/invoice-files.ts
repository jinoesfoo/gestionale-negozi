// I file dei documenti della fattura elettronica nell'archivio della piattaforma (05, piano rivisto di BIL-T11, R4),
// letti e cancellati nei test con un client dell'SDK indipendente dal codice in prova, sull'emulatore S3 delle
// variabili S3_* di .env.test (come tests/integration/worker/storage.test.ts). Le chiavi sono quelle della decisione:
// platform/invoices/<anno di document_date>/<id della riga>.pdf e .xml, fuori da shops/.
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { createStorage, storageConfigFromEnv } from '@/server/storage/s3';

const S3_VARIABLES = ['S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const;
type S3Variable = (typeof S3_VARIABLES)[number];

/** Le variabili S3_* di process.env; se ne manca una l'errore la nomina, senza valori. */
export function s3Env(): Record<S3Variable, string> {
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

/** L'archivio come lo crea il codice (createStorage), per passarlo ai lavori in prova. */
export function testStorage(): { client: S3Client; bucket: string } {
  return createStorage(storageConfigFromEnv(s3Env()));
}

let checker: { client: S3Client; bucket: string } | undefined;

/** Un client dell'SDK separato, per controllare e ripulire senza passare dal codice in prova. */
function independent(): { client: S3Client; bucket: string } {
  checker ??= createStorage(storageConfigFromEnv(s3Env()));
  return checker;
}

/** La chiave attesa di un file di un documento (R4). */
export function expectedInvoiceKey(row: { id: string; documentDate: string }, format: 'pdf' | 'xml'): string {
  return `platform/invoices/${row.documentDate.slice(0, 4)}/${row.id}.${format}`;
}

/** Il contenuto e il tipo di un oggetto, o null se non c'è. */
export async function readObject(key: string): Promise<{ body: Buffer; contentType: string | null } | null> {
  const { client, bucket } = independent();
  try {
    const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const bytes = await result.Body?.transformToByteArray();
    return { body: Buffer.from(bytes ?? new Uint8Array()), contentType: result.ContentType ?? null };
  } catch (error) {
    if (error instanceof S3ServiceException && (error.name === 'NoSuchKey' || error.$metadata.httpStatusCode === 404)) {
      return null;
    }
    throw error;
  }
}

/** Scrive un oggetto con il client di controllo (per preparare un file «già salvato»). */
export async function writeObject(key: string, body: string, contentType: string): Promise<void> {
  const { client, bucket } = independent();
  await client.send(
    new PutObjectCommand({ Bucket: bucket, Key: key, Body: Buffer.from(body, 'latin1'), ContentType: contentType }),
  );
}

/** Cancella tutte le versioni e i delete marker delle chiavi date (pulizia dei test, bucket versionato). */
export async function deleteObjectsEverywhere(keys: readonly string[]): Promise<void> {
  const { client, bucket } = independent();
  for (const key of keys) {
    const listed = await client.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: key }));
    const entries = [...(listed.Versions ?? []), ...(listed.DeleteMarkers ?? [])].filter((entry) => entry.Key === key);
    for (const entry of entries) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key, VersionId: entry.VersionId }));
    }
  }
}

/** Chiude il client di controllo. */
export function closeInvoiceFilesClient(): void {
  checker?.client.destroy();
  checker = undefined;
}

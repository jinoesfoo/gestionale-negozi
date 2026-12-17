// Scrivere e leggere un file nell'archivio della piattaforma (05, piano rivisto di BIL-T11, R4: PDF e XML dei documenti
// della fattura elettronica; OPS-T08 riuserà le stesse funzioni per le esportazioni dei negozi). Si ammettono solo due
// forme di chiave: platform/invoices/<anno>/<uuid>.pdf o .xml, fuori da shops/ perché la cancellazione di un negozio
// (deleteAllVersions accetta solo shops/<uuid>/) non li tocchi, e un file sotto shops/<uuid>/. Gli errori sono
// StorageError con il passo (key, put, get) e il codice dell'SDK, mai chiave, bucket o testo dell'SDK (00 §4.2).
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { isAllowedPrefix, StorageError, storageErrorCode } from './delete-all-versions';
import type { Storage } from './s3';

const INVOICE_KEY =
  /^platform\/invoices\/\d{4}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|xml)$/;

/** Vero per la chiave di un file delle fatture o di un file di un negozio (non una cartella). */
export function isAllowedObjectKey(key: string): boolean {
  if (INVOICE_KEY.test(key)) return true;
  return key.startsWith('shops/') && !key.endsWith('/') && isAllowedPrefix(key) && key.split('/').length > 2;
}

function checkKey(key: string): void {
  if (!isAllowedObjectKey(key)) throw new StorageError('key', 'InvalidKey');
}

/** Scrive il file con il suo tipo. */
export async function putObject(storage: Storage, key: string, body: Uint8Array, contentType: string): Promise<void> {
  checkKey(key);
  try {
    await storage.client.send(
      new PutObjectCommand({ Bucket: storage.bucket, Key: key, Body: body, ContentType: contentType }),
    );
  } catch (error) {
    throw new StorageError('put', storageErrorCode(error));
  }
}

/** Il file non c'è: NoSuchKey o NotFound, o comunque una risposta 404. */
function isMissing(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  const status = (error as { $metadata?: { httpStatusCode?: unknown } } | null)?.$metadata?.httpStatusCode;
  return name === 'NoSuchKey' || name === 'NotFound' || status === 404;
}

/** Il file per intero e il suo tipo, o null se non c'è. */
export async function getObject(
  storage: Storage,
  key: string,
): Promise<{ body: Uint8Array; contentType: string | null } | null> {
  checkKey(key);
  try {
    const result = await storage.client.send(new GetObjectCommand({ Bucket: storage.bucket, Key: key }));
    const body = (await result.Body?.transformToByteArray()) ?? new Uint8Array();
    return { body, contentType: result.ContentType ?? null };
  } catch (error) {
    if (isMissing(error)) return null;
    throw new StorageError('get', storageErrorCode(error));
  }
}

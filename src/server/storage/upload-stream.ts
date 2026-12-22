// La scrittura in streaming di un file di un negozio (02 NEG-008; 08 §Esportazione; note del piano di OPS-T08,
// decisione 3): la usa exports.build per lo ZIP, di cui la lunghezza non si conosce in anticipo (PutObject la vuole).
// La chiave deve essere quella di un file sotto shops/<ctx.shopId>/ (checkShopObjectKey), controllata prima di toccare
// il client e prima di leggere il corpo. Il caricamento è Upload di @aws-sdk/lib-storage, con parti da
// UPLOAD_PART_BYTES (8 MiB) e UPLOAD_QUEUE_SIZE (2) alla volta: in memoria restano al più circa 16 MiB più la parte
// in formazione. Un corpo più corto di una parte diventa una sola PutObject; un errore (dell'archivio o del corpo)
// annulla il caricamento in più parti (leavePartsOnError false, AbortMultipartUpload) e ferma anche il corpo, così chi
// lo produce (lo ZIP) se ne accorge. I byte si contano mentre passano: { sizeBytes } è la dimensione dell'oggetto
// scritto. Gli errori sono StorageError('put', codice), senza chiave né bucket; il segnale facoltativo interrompe il
// caricamento (il limite di tempo dell'esportazione).
import { type Readable, Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Upload } from '@aws-sdk/lib-storage';
import { StorageError, storageErrorCode } from './delete-all-versions';
import type { Storage } from './s3';
import { checkShopObjectKey, sdkClient, type ShopStorageCtx } from './shop-object';

/** La dimensione di ogni parte del caricamento in più parti: 8 MiB. */
export const UPLOAD_PART_BYTES = 8 * 1024 * 1024;
/** Le parti caricate insieme: 2. */
export const UPLOAD_QUEUE_SIZE = 2;

export interface UploadStreamOptions {
  /** Interrompe il caricamento (per esempio allo scadere di un limite di tempo). */
  signal?: AbortSignal;
}

/** Il risultato del caricamento: i byte scritti. */
export interface UploadStreamResult {
  sizeBytes: number;
}

/** Uno stream che lascia passare i byte e li conta. */
class ByteCounter extends Transform {
  bytes = 0;

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    this.bytes += chunk.length;
    callback(null, chunk);
  }
}

/** Carica il corpo sotto la chiave del negozio, con il tipo dato, e restituisce i byte scritti. */
export async function uploadStream(
  storage: Storage,
  ctx: ShopStorageCtx,
  key: string,
  body: Readable,
  contentType: string,
  options: UploadStreamOptions = {},
): Promise<UploadStreamResult> {
  checkShopObjectKey(ctx, key);
  const client = sdkClient(storage, 'put');
  const counter = new ByteCounter();
  // Il corpo passa dal contatore, uno stream di Node: lib-storage riconosce solo stream.Readable (lo ZIP di archiver è
  // uno stream di readable-stream). pipeline propaga un errore del corpo al contatore, e quindi al caricamento, e
  // l'arresto del contatore al corpo; il suo esito si legge da `piped`.
  const piped = pipeline(body, counter).then(
    () => undefined,
    (error: unknown) => error,
  );
  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  if (options.signal?.aborted === true) abortController.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const upload = new Upload({
    client,
    params: { Bucket: storage.bucket, Key: key, Body: counter, ContentType: contentType },
    partSize: UPLOAD_PART_BYTES,
    queueSize: UPLOAD_QUEUE_SIZE,
    leavePartsOnError: false,
    abortController,
  });
  try {
    await upload.done();
  } catch (error) {
    const failure = new StorageError('put', storageErrorCode(error));
    // Il caricamento si è fermato: si ferma anche il corpo, che altrimenti resterebbe in attesa di essere letto.
    counter.destroy(failure);
    throw failure;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
  const bodyError = await piped;
  if (bodyError !== undefined) throw new StorageError('put', storageErrorCode(bodyError));
  return { sizeBytes: counter.bytes };
}

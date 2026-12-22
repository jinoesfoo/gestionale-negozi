// Il link firmato per scaricare un file di un negozio (08 OPS-031 e §Esportazione; 02 NEG-008; note del piano di
// OPS-T08, decisioni 3 e 5): lo usa la route di download delle esportazioni, dopo il controllo del permesso data.export
// e la lettura della riga in withShop. La chiave deve essere quella di un file sotto shops/<ctx.shopId>/
// (checkShopObjectKey, prima di tutto il resto); il nome del file, che finisce nell'intestazione Content-Disposition
// della risposta dell'archivio, ammette solo lettere senza accenti, cifre, «.», «-» e «_» (altrimenti RangeError, senza
// il nome nel messaggio). Il link è un GET firmato con getSignedUrl sul client dell'archivio, valido
// DOWNLOAD_URL_SECONDS secondi, con ResponseContentDisposition `attachment; filename="<nome>"`: la firma si calcola in
// locale, senza richieste all'archivio e senza leggere il database. Un errore della firma è StorageError('sign', codice),
// senza chiave né bucket. Il link non va nei log: porta la firma (il filtro di Sentry di OPS-T04 ne toglie i parametri).
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { StorageError, storageErrorCode } from './delete-all-versions';
import type { Storage } from './s3';
import { checkShopObjectKey, sdkClient, type ShopStorageCtx } from './shop-object';

/** La durata del link firmato: 15 minuti (OPS-031). */
export const DOWNLOAD_URL_SECONDS = 900;

/** Il nome del file scaricato: solo caratteri che non vanno sostituiti né messi fra virgolette in un'intestazione. */
const FILENAME = /^[A-Za-z0-9._-]+$/;

export interface DownloadUrlOptions {
  /** Il nome con cui il browser salva il file, per esempio esportazione-<slug>-<aaaa-mm-gg>.zip. */
  filename: string;
}

/** Il link firmato, valido 15 minuti, che scarica il file del negozio con il nome dato. */
export async function getDownloadUrl(
  storage: Storage,
  ctx: ShopStorageCtx,
  key: string,
  options: DownloadUrlOptions,
): Promise<string> {
  checkShopObjectKey(ctx, key);
  if (!FILENAME.test(options.filename)) {
    throw new RangeError('Nome del file non valido: sono ammessi solo lettere senza accenti, cifre, «.», «-» e «_».');
  }
  const client = sdkClient(storage, 'sign');
  const command = new GetObjectCommand({
    Bucket: storage.bucket,
    Key: key,
    ResponseContentDisposition: `attachment; filename="${options.filename}"`,
  });
  try {
    return await getSignedUrl(client, command, { expiresIn: DOWNLOAD_URL_SECONDS });
  } catch (error) {
    throw new StorageError('sign', storageErrorCode(error));
  }
}

// I controlli comuni alle funzioni dell'archivio che lavorano sui file di un negozio (02 NEG-008; 08 §Esportazione;
// note del piano di OPS-T08, decisione 3): il link firmato (download-url.ts), il caricamento in streaming
// (upload-stream.ts) e la lettura dei file del negozio (shop-files.ts). Una chiave si accetta solo se è la chiave di un
// file ammessa da isAllowedObjectKey (objects.ts: niente «..», «.», «//», maiuscole nell'uuid, cartelle) e comincia con
// shops/<ctx.shopId>/: la chiave di un altro negozio e quella delle fatture della piattaforma (platform/invoices/…)
// sono rifiutate con StorageError('key', 'InvalidKey'), prima di qualunque uso del client e senza la chiave nel
// messaggio. Upload di @aws-sdk/lib-storage e getSignedUrl di @aws-sdk/s3-request-presigner vogliono il client intero
// dell'SDK (configurazione e catena dei middleware, non solo `send`): sdkClient lo riconosce, e un archivio con un client
// parziale è StorageError(passo, 'UnsupportedClient').
import { S3Client } from '@aws-sdk/client-s3';
import { shopFilesPrefix, StorageError, type StorageStep } from './delete-all-versions';
import { isAllowedObjectKey } from './objects';
import type { Storage } from './s3';

/** Il negozio a cui appartengono i file: solo l'id, che non si legge dal database. */
export interface ShopStorageCtx {
  shopId: string;
}

/** Vero solo per la chiave di un file del negozio del contesto. */
export function isShopObjectKey(ctx: ShopStorageCtx, key: string): boolean {
  return isAllowedObjectKey(key) && key.startsWith(shopFilesPrefix(ctx.shopId));
}

/** Rifiuta con StorageError('key', 'InvalidKey') una chiave che non è di un file del negozio del contesto. */
export function checkShopObjectKey(ctx: ShopStorageCtx, key: string): void {
  if (!isShopObjectKey(ctx, key)) throw new StorageError('key', 'InvalidKey');
}

/** Il client intero dell'SDK dell'archivio; un client con il solo `send` è StorageError(step, 'UnsupportedClient'). */
export function sdkClient(storage: Storage, step: StorageStep): S3Client {
  if (storage.client instanceof S3Client) return storage.client;
  throw new StorageError(step, 'UnsupportedClient');
}

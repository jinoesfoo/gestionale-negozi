// I file di un negozio nell'archivio, per l'esportazione (08 OPS-030 e §Esportazione; 02 NEG-008; note del piano di
// OPS-T08, decisione 6 (e)): l'elenco dei file correnti sotto shops/<ctx.shopId>/ e la lettura in streaming di uno di
// essi. L'elenco è ListObjectsV2, paginato con ContinuationToken: solo le chiavi correnti, una volta sola, con la
// dimensione della versione corrente (non le versioni precedenti né le chiavi il cui ultimo stato è un delete marker),
// senza quelle che cominciano con uno dei prefissi esclusi (scritti come chiavi intere, per esempio
// shops/<id>/exports/). I segnaposto delle cartelle (chiavi che finiscono con «/», senza contenuto) si saltano; una chiave
// fuori dal prefisso, o sotto il prefisso ma non ammessa da isAllowedObjectKey (segmenti vuoti, «.» o «..»), è
// StorageError('list', 'UnexpectedKey'), e un elenco che non avanza StorageError('list', 'PaginationStuck'). La lettura
// controlla la chiave come upload-stream.ts e download-url.ts (checkShopObjectKey, prima di qualunque chiamata) e
// restituisce il corpo di GetObject così come arriva, uno stream di Node; un errore è StorageError('get', codice). Nei
// messaggi mai chiavi, prefissi o bucket.
import { Readable } from 'node:stream';
import { GetObjectCommand, ListObjectsV2Command, type ListObjectsV2CommandOutput } from '@aws-sdk/client-s3';
import { isAllowedPrefix, shopFilesPrefix, StorageError, storageErrorCode } from './delete-all-versions';
import type { Storage } from './s3';
import { checkShopObjectKey, isShopObjectKey, type ShopStorageCtx } from './shop-object';

/** Un file corrente del negozio: la chiave intera e la dimensione in byte della versione corrente. */
export interface ShopFile {
  key: string;
  size: number;
}

export interface ListShopFilesOptions {
  /** I prefissi da saltare, come chiavi intere (shops/<id>/exports/). */
  excludePrefixes: readonly string[];
}

/** Le chiavi di una pagina dell'elenco: al più 1000, il massimo di S3. */
const PAGE_SIZE = 1000;

/** Una pagina dell'elenco; un errore dell'SDK è StorageError('list', codice). */
async function listPage(storage: Storage, prefix: string, token: string | undefined) {
  try {
    return await storage.client.send(
      new ListObjectsV2Command({
        Bucket: storage.bucket,
        Prefix: prefix,
        MaxKeys: PAGE_SIZE,
        ContinuationToken: token,
      }),
    );
  } catch (error) {
    throw new StorageError('list', storageErrorCode(error));
  }
}

/** Il segnalibro della pagina successiva, o undefined alla fine; un segnalibro mancante o già usato è PaginationStuck. */
function nextToken(page: ListObjectsV2CommandOutput, used: Set<string>): string | undefined {
  if (page.IsTruncated !== true) return undefined;
  const token = page.NextContinuationToken;
  if (token === undefined || token === '' || used.has(token)) throw new StorageError('list', 'PaginationStuck');
  used.add(token);
  return token;
}

/** I file correnti del negozio sotto shops/<ctx.shopId>/, tranne quelli sotto i prefissi esclusi. */
export async function listShopFiles(
  storage: Storage,
  ctx: ShopStorageCtx,
  options: ListShopFilesOptions,
): Promise<ShopFile[]> {
  const prefix = shopFilesPrefix(ctx.shopId);
  if (!isAllowedPrefix(prefix)) throw new StorageError('prefix', 'InvalidPrefix');
  const files: ShopFile[] = [];
  const usedTokens = new Set<string>();
  let token: string | undefined;
  do {
    const page = await listPage(storage, prefix, token);
    for (const entry of page.Contents ?? []) {
      const key = entry.Key;
      if (key === undefined || !key.startsWith(prefix)) throw new StorageError('list', 'UnexpectedKey');
      if (options.excludePrefixes.some((excluded) => key.startsWith(excluded))) continue;
      if (key.endsWith('/')) continue;
      if (!isShopObjectKey(ctx, key)) throw new StorageError('list', 'UnexpectedKey');
      files.push({ key, size: entry.Size ?? 0 });
    }
    token = nextToken(page, usedTokens);
  } while (token !== undefined);
  return files;
}

/** Il contenuto del file del negozio, in streaming. */
export async function readObjectStream(storage: Storage, ctx: ShopStorageCtx, key: string): Promise<Readable> {
  checkShopObjectKey(ctx, key);
  let body: unknown;
  try {
    body = (await storage.client.send(new GetObjectCommand({ Bucket: storage.bucket, Key: key }))).Body;
  } catch (error) {
    throw new StorageError('get', storageErrorCode(error));
  }
  if (!(body instanceof Readable)) throw new StorageError('get', 'UnexpectedBody');
  return body;
}

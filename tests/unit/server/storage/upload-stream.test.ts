import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { StorageError } from '@/server/storage/delete-all-versions';
import type { Storage } from '@/server/storage/s3';
import { UPLOAD_PART_BYTES, UPLOAD_QUEUE_SIZE, uploadStream } from '@/server/storage/upload-stream';

// La scrittura in streaming di un file di un negozio, src/server/storage/upload-stream.ts (02 NEG-008; 08
// §Esportazione; note del piano di OPS-T08, decisione 3). Contratto della fase test:
// - uploadStream(storage, { shopId }, chiave, corpo: Readable, tipo) carica il corpo con Upload di @aws-sdk/lib-storage
//   (caricamento multipart: la lunghezza non si conosce in anticipo), con parti da UPLOAD_PART_BYTES = 8 MiB e
//   UPLOAD_QUEUE_SIZE = 2 parti alla volta (in memoria al più circa 16 MiB), leavePartsOnError false; restituisce
//   { sizeBytes }, i byte caricati; un errore dell'archivio è StorageError('put', codice);
// - rifiuta con StorageError('key', 'InvalidKey'), senza chiamate al client e senza leggere il corpo, ogni chiave che
//   non è ammessa da isAllowedObjectKey (objects.ts) o che non comincia con shops/<ctx.shopId>/: la chiave di un altro
//   negozio e quella delle fatture della piattaforma (platform/invoices/…) comprese.
// Il caricamento vero, sull'emulatore S3, lo provano i test di integrazione del worker (exports.build): qui il client è
// finto e registra i comandi, e il corpo registra ogni lettura. In fase test il modulo non esiste: il file fallisce al
// caricamento.

const BUCKET = 'bucket-di-prova';
const SHOP_ID = '019b2c3d-0000-7a8b-9c0d-1e2f3a4b5c6d';
const OTHER_SHOP_ID = '019b2c3d-1111-7a8b-9c0d-1e2f3a4b5c6d';
const EXPORT_ID = '019b2c3d-4e5f-7a8b-9c0d-1e2f3a4b5c6d';
const EXPORT_KEY = `shops/${SHOP_ID}/exports/${EXPORT_ID}.zip`;

type Sent = { name: string; input: Record<string, unknown> };

function fakeStorage() {
  const sent: Sent[] = [];
  const storage: Storage = {
    bucket: BUCKET,
    client: {
      send: (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
        sent.push({ name: command.constructor.name, input: command.input });
        return { $metadata: {} };
      }) as unknown as Storage['client']['send'],
    },
  };
  return { sent, storage };
}

/** Un corpo che conta le letture: chi lo legge (read, 'data', pipe, iterazione) fa chiamare read(). */
function countingBody() {
  const counter = { reads: 0 };
  const body = new Readable({
    read() {
      counter.reads += 1;
      this.push(Buffer.from('PK contenuto dello zip'));
      this.push(null);
    },
  });
  return { body, counter };
}

describe('uploadStream (src/server/storage/upload-stream.ts)', () => {
  it('NEG-008: le parti sono da 8 MiB (UPLOAD_PART_BYTES) e se ne caricano 2 alla volta (UPLOAD_QUEUE_SIZE)', () => {
    expect(UPLOAD_PART_BYTES).toBe(8 * 1024 * 1024);
    expect(UPLOAD_QUEUE_SIZE).toBe(2);
  });

  it.each([
    ['la chiave di un altro negozio', SHOP_ID, `shops/${OTHER_SHOP_ID}/exports/${EXPORT_ID}.zip`],
    ['una chiave con «..» che esce dal negozio', SHOP_ID, `shops/${SHOP_ID}/../${OTHER_SHOP_ID}/exports/x.zip`],
    ['una chiave con «//»', SHOP_ID, `shops/${SHOP_ID}//exports/${EXPORT_ID}.zip`],
    ['una chiave in maiuscolo', SHOP_ID, EXPORT_KEY.toUpperCase()],
    ['un negozio e una chiave in maiuscolo', SHOP_ID.toUpperCase(), `shops/${SHOP_ID.toUpperCase()}/exports/x.zip`],
    ['la cartella delle esportazioni', SHOP_ID, `shops/${SHOP_ID}/exports/`],
    ['una chiave fuori da shops/', SHOP_ID, `exports/${EXPORT_ID}.zip`],
    ['la chiave di un file delle fatture della piattaforma', SHOP_ID, `platform/invoices/2026/${EXPORT_ID}.pdf`],
    ['una chiave vuota', SHOP_ID, ''],
  ])(
    'NEG-008: %s è StorageError key InvalidKey, senza chiamate al client e senza leggere il corpo',
    async (_label, shopId, key) => {
      const { sent, storage } = fakeStorage();
      const { body, counter } = countingBody();
      const error = await (async () => uploadStream(storage, { shopId }, key, body, 'application/zip'))().catch(
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(StorageError);
      expect(error).toMatchObject({ step: 'key', code: 'InvalidKey' });
      for (const secret of [OTHER_SHOP_ID, EXPORT_ID]) expect((error as Error).message).not.toContain(secret);
      expect(sent).toEqual([]);
      // Nessuno ha letto il corpo: read() mai chiamato, nessun 'data' né pipe (readableFlowing resta null).
      await new Promise((resolve) => setImmediate(resolve));
      expect(counter.reads).toBe(0);
      expect(body.readableFlowing).toBeNull();
    },
  );
});

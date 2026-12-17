import { GetObjectCommand, PutObjectCommand, S3ServiceException } from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { isAllowedPrefix, StorageError } from '@/server/storage/delete-all-versions';
import { getObject, isAllowedObjectKey, putObject } from '@/server/storage/objects';
import type { Storage } from '@/server/storage/s3';

// Scrivere e leggere un file nell'archivio della piattaforma (05, piano rivisto di BIL-T11, R4: PDF e XML dei
// documenti della fattura elettronica; OPS-T08 riuserà le stesse funzioni per le esportazioni),
// src/server/storage/objects.ts, con un client finto che registra i comandi.
// - isAllowedObjectKey(chiave): vero per platform/invoices/<anno di 4 cifre>/<uuid minuscolo>.pdf o .xml, e per un file
//   sotto shops/<uuid minuscolo>/ (percorso relativo di segmenti non vuoti, né «.» né «..», senza «/» finale); falso
//   per ogni altra chiave.
// - putObject(storage, chiave, contenuto, tipo): PutObjectCommand con Bucket, Key, Body e ContentType; una chiave non
//   ammessa è StorageError('key', 'InvalidKey') senza nessuna chiamata; un errore dell'archivio è StorageError('put',
//   codice) con il codice dell'SDK (il nome dell'errore), mai chiave, bucket o testo dell'SDK nel messaggio.
// - getObject(storage, chiave): GetObjectCommand; { body, contentType } con il contenuto letto per intero; null se il
//   file non c'è (NoSuchKey, o 404); un altro errore è StorageError('get', codice); una chiave non ammessa è
//   StorageError('key', 'InvalidKey') senza chiamate.
// - i file delle fatture stanno fuori da shops/: deleteAllVersions (BIL-T09) non accetta i loro prefissi, quindi la
//   cancellazione di un negozio non li tocca (R4).

const BUCKET = 'bucket-di-prova';
const ROW_ID = '019b2c3d-4e5f-7a8b-9c0d-1e2f3a4b5c6d';
const SHOP_ID = '019b2c3d-0000-7a8b-9c0d-1e2f3a4b5c6d';
const INVOICE_KEY = `platform/invoices/2026/${ROW_ID}.pdf`;
const SDK_DETAIL = 'testo interno dell’SDK';

type Sent = { name: string; input: Record<string, unknown> };

function fakeStorage(respond: (command: unknown) => unknown = () => ({ $metadata: {} })) {
  const sent: Sent[] = [];
  const storage: Storage = {
    bucket: BUCKET,
    client: {
      send: (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
        sent.push({ name: command.constructor.name, input: command.input });
        return respond(command);
      }) as unknown as Storage['client']['send'],
    },
  };
  return { sent, storage };
}

const sdkError = (name: string, status = 400) =>
  new S3ServiceException({
    name,
    $fault: 'client',
    $metadata: { httpStatusCode: status },
    message: `${SDK_DETAIL}: ${BUCKET} ${INVOICE_KEY}`,
  });

describe('chiavi ammesse dell’archivio (R4)', () => {
  it.each([
    [INVOICE_KEY, true],
    [`platform/invoices/2026/${ROW_ID}.xml`, true],
    [`shops/${SHOP_ID}/exports/2026-12.zip`, true],
    [`platform/invoices/26/${ROW_ID}.pdf`, false],
    [`platform/invoices/2026/${ROW_ID}.html`, false],
    [`platform/invoices/2026/non-un-uuid.pdf`, false],
    [`platform/invoices/2026/${ROW_ID.toUpperCase()}.pdf`, false],
    [`platform/altro/2026/${ROW_ID}.pdf`, false],
    [`/platform/invoices/2026/${ROW_ID}.pdf`, false],
    [`shops/${SHOP_ID}/`, false],
    [`shops/${SHOP_ID}/../altro.pdf`, false],
    [`shops/${SHOP_ID}//file.pdf`, false],
    ['shops/non-un-uuid/file.pdf', false],
    ['', false],
  ])('BIL-016: la chiave «%s» è ammessa: %s', (key, allowed) => {
    expect(isAllowedObjectKey(key)).toBe(allowed);
  });

  it('BIL-016 BIL-013: deleteAllVersions non accetta i prefissi dei file delle fatture, che stanno fuori da shops/', () => {
    expect(isAllowedPrefix('platform/')).toBe(false);
    expect(isAllowedPrefix('platform/invoices/')).toBe(false);
    expect(isAllowedPrefix(INVOICE_KEY)).toBe(false);
  });
});

describe('putObject (R4)', () => {
  it('BIL-016: scrive il file con Bucket, Key, Body e ContentType', async () => {
    const { sent, storage } = fakeStorage();
    const body = new TextEncoder().encode('%PDF-1.4 prova');
    await putObject(storage, INVOICE_KEY, body, 'application/pdf');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe(PutObjectCommand.name);
    expect(sent[0]?.input).toMatchObject({ Bucket: BUCKET, Key: INVOICE_KEY, ContentType: 'application/pdf' });
    expect(Buffer.from(sent[0]?.input.Body as Uint8Array).toString('latin1')).toBe('%PDF-1.4 prova');
  });

  it('BIL-016: una chiave non ammessa è StorageError key InvalidKey, senza chiamate', async () => {
    const { sent, storage } = fakeStorage();
    const error = await putObject(storage, 'platform/altro.pdf', new Uint8Array(), 'application/pdf').catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(StorageError);
    expect(error).toMatchObject({ step: 'key', code: 'InvalidKey' });
    expect(sent).toEqual([]);
  });

  it('BIL-016 00§4.2: un errore dell’archivio è StorageError put con il codice dell’SDK, senza chiave, bucket né testo dell’SDK', async () => {
    const { storage } = fakeStorage(() => {
      throw sdkError('AccessDenied', 403);
    });
    const error = (await putObject(storage, INVOICE_KEY, new Uint8Array(), 'application/pdf').catch(
      (caught: unknown) => caught,
    )) as StorageError;
    expect(error).toBeInstanceOf(StorageError);
    expect(error).toMatchObject({ step: 'put', code: 'AccessDenied' });
    for (const secret of [INVOICE_KEY, BUCKET, SDK_DETAIL]) expect(error.message).not.toContain(secret);
  });
});

describe('getObject (R4)', () => {
  it('BIL-016: legge il file per intero e il suo tipo', async () => {
    const { sent, storage } = fakeStorage(() => ({
      $metadata: {},
      ContentType: 'application/pdf',
      Body: { transformToByteArray: async () => new TextEncoder().encode('%PDF-1.4 salvato') },
    }));
    const object = await getObject(storage, INVOICE_KEY);
    expect(object?.contentType).toBe('application/pdf');
    expect(Buffer.from(object?.body ?? new Uint8Array()).toString('latin1')).toBe('%PDF-1.4 salvato');
    expect(sent[0]?.name).toBe(GetObjectCommand.name);
    expect(sent[0]?.input).toEqual({ Bucket: BUCKET, Key: INVOICE_KEY });
  });

  it.each([
    ['NoSuchKey', 404],
    ['NotFound', 404],
  ])('BIL-016: un file che non c’è (%s, %i) dà null', async (name, status) => {
    const { storage } = fakeStorage(() => {
      throw sdkError(name, status);
    });
    expect(await getObject(storage, INVOICE_KEY)).toBeNull();
  });

  it('BIL-016: un altro errore è StorageError get con il codice dell’SDK; una chiave non ammessa è key InvalidKey senza chiamate', async () => {
    const failing = fakeStorage(() => {
      throw sdkError('SlowDown', 503);
    });
    const error = (await getObject(failing.storage, INVOICE_KEY).catch((caught: unknown) => caught)) as StorageError;
    expect(error).toMatchObject({ step: 'get', code: 'SlowDown' });
    for (const secret of [INVOICE_KEY, BUCKET, SDK_DETAIL]) expect(error.message).not.toContain(secret);
    const { sent, storage } = fakeStorage();
    await expect(getObject(storage, '../segreto')).rejects.toMatchObject({ step: 'key', code: 'InvalidKey' });
    expect(sent).toEqual([]);
  });
});

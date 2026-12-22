import { describe, expect, it } from 'vitest';
import { StorageError } from '@/server/storage/delete-all-versions';
import { DOWNLOAD_URL_SECONDS, getDownloadUrl } from '@/server/storage/download-url';
import { createStorage, type Storage } from '@/server/storage/s3';

// Il link firmato per scaricare un file di un negozio, src/server/storage/download-url.ts (08 OPS-031 e §Esportazione;
// 02 NEG-008; note del piano di OPS-T08, decisioni 3 e 5). Contratto della fase test:
// - getDownloadUrl(storage, { shopId }, chiave, { filename }) restituisce il link firmato di un GET della chiave, valido
//   DOWNLOAD_URL_SECONDS = 900 secondi (15 minuti), che fa scaricare il file con il nome dato
//   (ResponseContentDisposition: 'attachment; filename="<filename>"'), firmato con getSignedUrl di
//   @aws-sdk/s3-request-presigner sul client dell'archivio; non legge il database e non fa richieste di rete;
// - rifiuta con StorageError('key', 'InvalidKey') (di @/server/storage/delete-all-versions), prima di qualunque uso del
//   client, ogni chiave che non è ammessa da isAllowedObjectKey (objects.ts: «..», «//», maiuscole, una cartella, fuori
//   da shops/) o che non comincia con shops/<ctx.shopId>/: la chiave di un altro negozio e quella delle fatture della
//   piattaforma (platform/invoices/…, ammessa da isAllowedObjectKey ma di nessun negozio);
// - un filename con caratteri fuori da [A-Za-z0-9._-] (spazi, virgolette, «/», a capo, accenti, «;») è RangeError: il
//   nome finisce in un'intestazione HTTP.
// Il client finto registra i comandi mandati, come in objects.test.ts; il link vero si firma con il client dell'SDK di
// createStorage, con un endpoint fittizio (http://127.0.0.1:9, stile path perché è un indirizzo IP) e credenziali
// finte: la firma si calcola in locale, senza richieste. In fase test il modulo non esiste: il file fallisce al
// caricamento.

const BUCKET = 'bucket-di-prova';
const ENDPOINT = 'http://127.0.0.1:9';
const ACCESS_KEY_ID = 'AKIAPROVAFINTA';
const SECRET_ACCESS_KEY = 'segreto-finto-della-prova';
const SHOP_ID = '019b2c3d-0000-7a8b-9c0d-1e2f3a4b5c6d';
const OTHER_SHOP_ID = '019b2c3d-1111-7a8b-9c0d-1e2f3a4b5c6d';
const EXPORT_ID = '019b2c3d-4e5f-7a8b-9c0d-1e2f3a4b5c6d';
const EXPORT_KEY = `shops/${SHOP_ID}/exports/${EXPORT_ID}.zip`;
const FILENAME = 'esportazione-bottega-rossi-2026-12-21.zip';

type Sent = { name: string; input: Record<string, unknown> };

/** Un archivio con un client finto che registra i comandi mandati e risponde senza errori. */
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

/** L'archivio con il client vero dell'SDK, verso un endpoint fittizio: firma senza andare in rete. */
function realStorage(): Storage {
  return createStorage({
    endpoint: ENDPOINT,
    region: 'eu-central-1',
    bucket: BUCKET,
    accessKeyId: ACCESS_KEY_ID,
    secretAccessKey: SECRET_ACCESS_KEY,
  });
}

/** L'esito della chiamata come promessa, anche se la funzione lanciasse l'errore prima di restituirla. */
function attempt(storage: Storage, shopId: string, key: string, filename = FILENAME): Promise<string> {
  return (async () => getDownloadUrl(storage, { shopId }, key, { filename }))();
}

const INVALID_KEYS: [string, string, string][] = [
  ['la chiave di un altro negozio', SHOP_ID, `shops/${OTHER_SHOP_ID}/exports/${EXPORT_ID}.zip`],
  ['una chiave con «..» che esce dal negozio', SHOP_ID, `shops/${SHOP_ID}/../${OTHER_SHOP_ID}/exports/x.zip`],
  ['una chiave con «.»', SHOP_ID, `shops/${SHOP_ID}/./exports/${EXPORT_ID}.zip`],
  ['una chiave con «//»', SHOP_ID, `shops/${SHOP_ID}//exports/${EXPORT_ID}.zip`],
  ['una chiave in maiuscolo', SHOP_ID, EXPORT_KEY.toUpperCase()],
  ['un negozio e una chiave in maiuscolo', SHOP_ID.toUpperCase(), `shops/${SHOP_ID.toUpperCase()}/exports/x.zip`],
  ['la cartella del negozio', SHOP_ID, `shops/${SHOP_ID}/`],
  ['la cartella delle esportazioni', SHOP_ID, `shops/${SHOP_ID}/exports/`],
  ['una chiave fuori da shops/', SHOP_ID, `exports/${EXPORT_ID}.zip`],
  ['una chiave con la «/» iniziale', SHOP_ID, `/${EXPORT_KEY}`],
  ['la chiave di un file delle fatture della piattaforma', SHOP_ID, `platform/invoices/2026/${EXPORT_ID}.pdf`],
  ['una chiave vuota', SHOP_ID, ''],
];

describe('getDownloadUrl (src/server/storage/download-url.ts)', () => {
  it('OPS-031: il link firmato vale 900 secondi (DOWNLOAD_URL_SECONDS)', () => {
    expect(DOWNLOAD_URL_SECONDS).toBe(900);
  });

  it.each(INVALID_KEYS)(
    'NEG-008 OPS-031: %s è StorageError key InvalidKey, senza nessuna chiamata al client',
    async (_label, shopId, key) => {
      const { sent, storage } = fakeStorage();
      const error = await attempt(storage, shopId, key).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(StorageError);
      expect(error).toMatchObject({ step: 'key', code: 'InvalidKey' });
      expect(sent).toEqual([]);
    },
  );

  it.each(INVALID_KEYS)(
    'NEG-008 OPS-031: %s non dà un link nemmeno con il client vero dell’SDK',
    async (_label, shopId, key) => {
      await expect(attempt(realStorage(), shopId, key)).rejects.toMatchObject({ step: 'key', code: 'InvalidKey' });
    },
  );

  it('NEG-008 OPS-031: il messaggio dell’errore non riporta la chiave', async () => {
    const key = `shops/${OTHER_SHOP_ID}/exports/${EXPORT_ID}.zip`;
    const error = (await attempt(fakeStorage().storage, SHOP_ID, key).catch((caught: unknown) => caught)) as Error;
    expect(error).toBeInstanceOf(StorageError);
    for (const secret of [OTHER_SHOP_ID, EXPORT_ID, key]) expect(error.message).not.toContain(secret);
  });

  it.each([
    ['uno spazio', 'esportazione 2026.zip'],
    ['le virgolette', 'esporta"zione.zip'],
    ['una «/»', 'cartella/esportazione.zip'],
    ['una «\\»', 'cartella\\esportazione.zip'],
    ['un a capo', 'esportazione\n.zip'],
    ['un ritorno a capo', 'esportazione\r\nSet-Cookie: x.zip'],
    ['un «;»', 'esportazione.zip; filename=altro.zip'],
    ['una lettera accentata', 'caffè.zip'],
  ])('OPS-031: un filename con %s è RangeError, senza chiamate', async (_label, filename) => {
    const { sent, storage } = fakeStorage();
    await expect(attempt(storage, SHOP_ID, EXPORT_KEY, filename)).rejects.toBeInstanceOf(RangeError);
    await expect(attempt(realStorage(), SHOP_ID, EXPORT_KEY, filename)).rejects.toBeInstanceOf(RangeError);
    expect(sent).toEqual([]);
  });

  it('NEG-008 OPS-031: per una chiave del negozio firma un GET di quella chiave nel bucket, valido 900 secondi, che scarica il file con il nome dato', async () => {
    const link = await attempt(realStorage(), SHOP_ID, EXPORT_KEY);
    expect(link.startsWith(`${ENDPOINT}/`)).toBe(true);
    const url = new URL(link);
    expect(url.pathname).toBe(`/${BUCKET}/${EXPORT_KEY}`);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get('response-content-disposition')).toBe(`attachment; filename="${FILENAME}"`);
    expect(link).toContain(`response-content-disposition=${encodeURIComponent(`attachment; filename="${FILENAME}"`)}`);
    expect(link).not.toContain(SECRET_ACCESS_KEY);
  });

  it('NEG-008: firma anche un altro file sotto shops/<id>/ dello stesso negozio, con il nome dato', async () => {
    const key = `shops/${SHOP_ID}/documenti/listino_2026.pdf`;
    const url = new URL(await attempt(realStorage(), SHOP_ID, key, 'listino_2026.pdf'));
    expect(url.pathname).toBe(`/${BUCKET}/${key}`);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(url.searchParams.get('response-content-disposition')).toBe('attachment; filename="listino_2026.pdf"');
  });

  it('NEG-008: un filename con lettere maiuscole, cifre, punti, trattini e trattini bassi è ammesso', async () => {
    const url = new URL(await attempt(realStorage(), SHOP_ID, EXPORT_KEY, 'Esportazione_Bottega-2026.12.ZIP'));
    expect(url.searchParams.get('response-content-disposition')).toBe(
      'attachment; filename="Esportazione_Bottega-2026.12.ZIP"',
    );
  });

  it('OPS-031: firmare non manda nessun comando al client (il link si calcola in locale)', async () => {
    const storage = realStorage();
    const send = storage.client.send.bind(storage.client);
    const sent: unknown[] = [];
    storage.client.send = (async (command: unknown) => {
      sent.push(command);
      return send(command as never);
    }) as unknown as Storage['client']['send'];
    await attempt(storage, SHOP_ID, EXPORT_KEY);
    expect(sent).toEqual([]);
  });
});

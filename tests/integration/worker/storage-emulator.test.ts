import { randomUUID } from 'node:crypto';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { afterAll, describe, expect, it } from 'vitest';

// Il comportamento dell'emulatore S3 su cui contano le prove di BIL-T09 sull'archivio vero (05 BIL-T09, note del piano,
// «Controlli sul pacchetto installato»: «Da controllare con i test: [...] il comportamento di SeaweedFS 4.53 (versioni,
// delete marker, paginazione)»). Il file usa solo l'SDK, nessun modulo di src/server/storage/: passa già in fase test e
// conferma, prima che i test si fermino, quello che storage.test.ts (deleteAllVersions) e shops-purge-job.test.ts
// (lavoro shops.purge) danno per scontato:
// (a) nel bucket versionato ogni PutObject lascia una versione e DeleteObject senza VersionId un delete marker, e
//     ListObjectVersions sul prefisso li restituisce tutti, ognuno con il suo VersionId, anche per una chiave annidata,
//     senza cartelle implicite (nessuna chiave che finisce con «/»);
// (b) la paginazione con MaxKeys, NextKeyMarker e NextVersionIdMarker restituisce ogni voce una volta sola, una pagina
//     troncata porta sempre tutti e due i marcatori (quelli da cui deleteAllVersions chiede la pagina dopo) e l'ordine
//     è lo stesso a ogni elenco;
// (c) DeleteObjects (con il checksum CRC32 che l'SDK manda sempre) e DeleteObject, con VersionId, tolgono davvero le
//     versioni e i delete marker indicati, senza crearne di nuovi;
// (d) ListObjectVersions con un Prefix che non finisce con «/» è un semplice inizio di testo: con la chiave di un file
//     tornano le sue versioni e i suoi delete marker e anche le chiavi che la continuano (…/2026-12.zip.bak), con un
//     pezzo di nome (…/2026-1) tutte le chiavi che iniziano così, e nessun'altra. Per questo deleteAllVersions di un file
//     cancella solo la chiave esatta (05 BIL-T09, correzioni della revisione del 13/12/2026, punto 2).
// Se una di queste prove fallisce, le prove che contano su quel comportamento vanno riviste prima di fermare i test.
// Il client è come quello di shops-purge-job.test.ts: variabili S3_* di .env.test, che il setup di int-worker carica in
// process.env (l'emulatore SeaweedFS 4.53 di infra/compose.dev.yml, bucket versionato app-dev, in locale e in CI),
// stile path, checksum solo dove l'API li richiede. Il bucket è condiviso con i dati dello sviluppo e con gli altri file
// di test: ogni prova scrive, elenca e cancella solo sotto il suo shops/<uuid casuale>/, e alla fine il file toglie con
// l'SDK ogni versione e ogni delete marker rimasti sotto quei prefissi.

/** La variabile dell'ambiente dei test (setup di int-worker, da .env.test); il messaggio non riporta valori. */
function testEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`Manca ${name}: il setup dei test di integrazione la carica da .env.test.`);
  }
  return value;
}

let s3: S3Client | undefined;

/** Il client S3 del test: stile path verso l'emulatore (un indirizzo IP) e checksum solo dove l'API li richiede. */
function storage(): { client: S3Client; bucket: string } {
  s3 ??= new S3Client({
    endpoint: testEnv('S3_ENDPOINT'),
    region: testEnv('S3_REGION'),
    credentials: { accessKeyId: testEnv('S3_ACCESS_KEY_ID'), secretAccessKey: testEnv('S3_SECRET_ACCESS_KEY') },
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return { client: s3, bucket: testEnv('S3_BUCKET') };
}

/** I prefissi scritti da questo file: alla fine se ne tolgono tutte le versioni e tutti i delete marker rimasti. */
const prefixes: string[] = [];

/** Un prefisso nuovo, come quello dei file di un negozio: shops/<uuid casuale>/. */
function newPrefix(): string {
  const prefix = `shops/${randomUUID()}/`;
  prefixes.push(prefix);
  return prefix;
}

/** Una voce di ListObjectVersions, versione o delete marker; Key e VersionId mancanti diventano ''. */
interface Entry {
  kind: 'version' | 'marker';
  key: string;
  versionId: string;
}

/** Una pagina di ListObjectVersions: versioni e delete marker insieme, con il troncamento e i marcatori. */
interface Page {
  isTruncated: boolean;
  nextKeyMarker: string | undefined;
  nextVersionIdMarker: string | undefined;
  entries: Entry[];
}

/** Il punto da cui parte una pagina: NextKeyMarker e NextVersionIdMarker della pagina precedente. */
interface Marker {
  key: string;
  versionId: string;
}

/** Confronto per unità di codice, senza regole della lingua. */
const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
const byEntry = (a: Entry, b: Entry) =>
  compareText(a.kind, b.kind) || compareText(a.key, b.key) || compareText(a.versionId, b.versionId);
/** Le voci in un ordine fisso (tipo, chiave, VersionId), per confrontare insiemi. */
const sorted = (entries: readonly Entry[]) => [...entries].sort(byEntry);
/** La coppia (Key, VersionId) di una voce, come testo. */
const pairOf = (entry: Entry) => JSON.stringify([entry.key, entry.versionId]);

/** Una pagina di ListObjectVersions sul prefisso, con MaxKeys e marcatori se dati. */
async function listPage(prefix: string, maxKeys?: number, marker?: Marker): Promise<Page> {
  const { client, bucket } = storage();
  const output = await client.send(
    new ListObjectVersionsCommand({
      Bucket: bucket,
      Prefix: prefix,
      MaxKeys: maxKeys,
      KeyMarker: marker?.key,
      VersionIdMarker: marker?.versionId,
    }),
  );
  const entryOf =
    (kind: Entry['kind']) =>
    (entry: { Key?: string; VersionId?: string }): Entry => ({
      kind,
      key: entry.Key ?? '',
      versionId: entry.VersionId ?? '',
    });
  return {
    isTruncated: output.IsTruncated === true,
    nextKeyMarker: output.NextKeyMarker,
    nextVersionIdMarker: output.NextVersionIdMarker,
    entries: [
      ...(output.Versions ?? []).map(entryOf('version')),
      ...(output.DeleteMarkers ?? []).map(entryOf('marker')),
    ],
  };
}

/** Oltre questo numero di pagine l'elenco non finisce: i marcatori non avanzano. */
const PAGE_LIMIT = 50;

/**
 * Tutte le pagine di ListObjectVersions sul prefisso con MaxKeys dato, ognuna dai marcatori della precedente. Una pagina
 * troncata deve portare NextKeyMarker e NextVersionIdMarker, diversi da quelli da cui è partita.
 */
async function walk(prefix: string, maxKeys: number): Promise<Page[]> {
  const pages: Page[] = [];
  let marker: Marker | undefined;
  while (pages.length < PAGE_LIMIT) {
    const page = await listPage(prefix, maxKeys, marker);
    pages.push(page);
    if (!page.isTruncated) return pages;
    const where = `MaxKeys ${maxKeys}, pagina ${pages.length} troncata`;
    expect(page.nextKeyMarker ?? '', `${where}: NextKeyMarker`).not.toBe('');
    expect(page.nextVersionIdMarker ?? '', `${where}: NextVersionIdMarker`).not.toBe('');
    const next: Marker = { key: page.nextKeyMarker ?? '', versionId: page.nextVersionIdMarker ?? '' };
    expect(next, `${where}: i marcatori avanzano`).not.toEqual(marker);
    marker = next;
  }
  throw new Error(`ListObjectVersions con MaxKeys ${maxKeys} non finisce in ${PAGE_LIMIT} pagine.`);
}

/** Tutte le voci sotto il prefisso (tutte le pagine), senza controlli: per la pulizia. */
async function listAll(prefix: string): Promise<Entry[]> {
  const entries: Entry[] = [];
  let marker: Marker | undefined;
  for (let index = 0; index < PAGE_LIMIT; index += 1) {
    const page = await listPage(prefix, undefined, marker);
    entries.push(...page.entries);
    if (!page.isTruncated) return entries;
    marker = { key: page.nextKeyMarker ?? '', versionId: page.nextVersionIdMarker ?? '' };
  }
  throw new Error('ListObjectVersions non finisce: i marcatori delle pagine si ripetono.');
}

/**
 * Toglie dal bucket ogni versione e ogni delete marker rimasti sotto il prefisso, con DeleteObject e VersionId (pulizia
 * del test). Mai una chiave fuori dal prefisso (il bucket è condiviso), né una voce senza VersionId, per la quale
 * DeleteObject creerebbe un delete marker.
 */
async function removeAllVersions(prefix: string): Promise<void> {
  const { client, bucket } = storage();
  for (const entry of await listAll(prefix)) {
    if (!entry.key.startsWith(prefix) || entry.versionId === '') continue;
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: entry.key, VersionId: entry.versionId }));
  }
}

/**
 * I file di prova sotto il prefisso: due versioni di a.txt, b.txt cancellato senza VersionId (la sua versione e un
 * delete marker) e la chiave annidata fiscale/2026/c.txt. In tutto 4 versioni e 1 delete marker.
 */
async function writeSample(prefix: string): Promise<void> {
  const { client, bucket } = storage();
  const put = (key: string, body: string) =>
    client.send(
      new PutObjectCommand({ Bucket: bucket, Key: `${prefix}${key}`, Body: body, ContentType: 'text/plain' }),
    );
  await put('a.txt', 'a.txt, prima versione');
  await put('a.txt', 'a.txt, seconda versione');
  await put('b.txt', 'b.txt, poi cancellato');
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: `${prefix}b.txt` }));
  await put('fiscale/2026/c.txt', 'documento annidato');
}

afterAll(async () => {
  try {
    const results = await Promise.allSettled(prefixes.map((prefix) => removeAllVersions(prefix)));
    const failed = results.filter((result) => result.status === 'rejected').length;
    if (failed > 0) throw new Error(`Pulizia dei file di prova non riuscita per ${failed} prefissi.`);
  } finally {
    s3?.destroy();
  }
});

describe('emulatore S3 con versioning: il comportamento su cui contano le prove dell’archivio (BIL-013)', () => {
  it('BIL-013: (emulatore) ListObjectVersions sul prefisso restituisce le 4 versioni (due PutObject sulla stessa chiave, una chiave poi cancellata, una chiave annidata) e il delete marker lasciato da DeleteObject senza VersionId, ognuno con il suo VersionId, senza cartelle implicite (nessuna chiave che finisce con «/»)', async () => {
    const prefix = newPrefix();
    await writeSample(prefix);

    const page = await listPage(prefix);

    expect(page.isTruncated, 'poche voci: una pagina sola').toBe(false);
    expect(
      page.entries.map((entry) => entry.key).filter((key) => key.endsWith('/')),
      'nessuna cartella implicita fra le voci',
    ).toEqual([]);
    expect(
      page.entries.filter((entry) => entry.versionId === '').map((entry) => entry.key),
      'ogni versione e ogni delete marker hanno il loro VersionId',
    ).toEqual([]);
    const keysOf = (kind: Entry['kind']) =>
      page.entries
        .filter((entry) => entry.kind === kind)
        .map((entry) => entry.key)
        .sort(compareText);
    expect(keysOf('version'), 'due versioni di a.txt, la versione di b.txt e quella della chiave annidata').toEqual([
      `${prefix}a.txt`,
      `${prefix}a.txt`,
      `${prefix}b.txt`,
      `${prefix}fiscale/2026/c.txt`,
    ]);
    expect(keysOf('marker'), 'il delete marker di b.txt').toEqual([`${prefix}b.txt`]);
    const pairs = page.entries.map(pairOf);
    expect(new Set(pairs).size, 'le coppie (Key, VersionId) sono tutte diverse').toBe(pairs.length);
  });

  it('BIL-013: (emulatore) con MaxKeys 1 e poi 2, seguendo NextKeyMarker e NextVersionIdMarker, ogni coppia (Key, VersionId) compare una volta sola e le pagine insieme sono l’elenco completo; ogni pagina troncata porta tutti e due i marcatori, e un secondo elenco ha lo stesso ordine', async () => {
    const prefix = newPrefix();
    await writeSample(prefix);
    const full = await listPage(prefix);
    expect(full.isTruncated).toBe(false);
    expect(full.entries, '4 versioni e 1 delete marker').toHaveLength(5);

    /** Le voci delle pagine con MaxKeys dato, nell'ordine delle pagine, dopo i controlli. */
    const pagedEntries = async (maxKeys: number): Promise<Entry[]> => {
      const pages = await walk(prefix, maxKeys);
      for (const page of pages) {
        expect(page.entries.length, `MaxKeys ${maxKeys}: voci di una pagina`).toBeLessThanOrEqual(maxKeys);
      }
      const entries = pages.flatMap((page) => page.entries);
      const pairs = entries.map(pairOf);
      expect(
        pairs.filter((pair, index) => pairs.indexOf(pair) !== index),
        `MaxKeys ${maxKeys}: coppie (Key, VersionId) ripetute`,
      ).toEqual([]);
      expect(sorted(entries), `MaxKeys ${maxKeys}: le pagine insieme sono l’elenco completo`).toEqual(
        sorted(full.entries),
      );
      return entries;
    };

    const byOne = await pagedEntries(1);
    await pagedEntries(2);

    // Con MaxKeys 1 la sequenza delle pagine è l'ordine completo delle voci: riletta, è la stessa.
    expect(await pagedEntries(1), 'un secondo elenco a pagine ha lo stesso ordine').toEqual(byOne);
    expect(await listPage(prefix), 'un secondo elenco completo ha lo stesso ordine').toEqual(full);
  });

  it('BIL-013: (emulatore) DeleteObjects con VersionId e Quiet su metà delle voci (compreso il delete marker) risponde senza Errors, DeleteObject con VersionId toglie le altre, e poi ListObjectVersions sul prefisso non restituisce né versioni né delete marker: le versioni sono tolte davvero, non nascoste da delete marker nuovi', async () => {
    const prefix = newPrefix();
    await writeSample(prefix);
    const { client, bucket } = storage();
    const listed = (await listPage(prefix)).entries;
    expect(listed, '4 versioni e 1 delete marker').toHaveLength(5);
    expect(listed.every((entry) => entry.key.startsWith(prefix) && entry.versionId !== '')).toBe(true);
    // Prima il delete marker, poi le versioni: metà delle voci (arrotondata per eccesso) con DeleteObjects, il resto con
    // DeleteObject.
    const ordered = [
      ...listed.filter((entry) => entry.kind === 'marker'),
      ...listed.filter((entry) => entry.kind === 'version'),
    ];
    const half = Math.ceil(ordered.length / 2);
    const batch = ordered.slice(0, half);
    const rest = ordered.slice(half);
    expect(batch.some((entry) => entry.kind === 'marker')).toBe(true);

    const output = await client.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: batch.map((entry) => ({ Key: entry.key, VersionId: entry.versionId })), Quiet: true },
      }),
    );

    expect(
      (output.Errors ?? []).map((error) => `${error.Code ?? 'senza Code'} ${error.Key ?? ''}`),
      'nessun errore per oggetto',
    ).toEqual([]);
    expect(
      sorted((await listPage(prefix)).entries),
      'tolte proprio le voci del blocco, senza delete marker nuovi',
    ).toEqual(sorted(rest));

    for (const entry of rest) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: entry.key, VersionId: entry.versionId }));
    }

    const after = await listPage(prefix);
    expect(after.isTruncated).toBe(false);
    expect(after.entries, 'nessuna versione né delete marker sul prefisso').toEqual([]);
    // Anche con MaxKeys 1, come la verifica finale di deleteAllVersions.
    expect((await listPage(prefix, 1)).entries).toEqual([]);
  });

  it('BIL-013: (emulatore) ListObjectVersions con un Prefix che non finisce con «/» è un inizio di testo: con la chiave …/exports/2026-12.zip tornano le sue due versioni e il suo delete marker, ognuno con il suo VersionId, e la versione di …/2026-12.zip.bak; con …/exports/2026-1 anche quella di 2026-10.zip; 2026-09.zip non compare mai', async () => {
    const prefix = newPrefix();
    const { client, bucket } = storage();
    const key = `${prefix}exports/2026-12.zip`;
    const put = (name: string, body: string) =>
      client.send(new PutObjectCommand({ Bucket: bucket, Key: name, Body: body, ContentType: 'text/plain' }));
    await put(key, 'esportazione, prima versione');
    await put(key, 'esportazione, seconda versione');
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    await put(`${key}.bak`, 'copia dell’esportazione');
    await put(`${prefix}exports/2026-10.zip`, 'esportazione di ottobre');
    await put(`${prefix}exports/2026-09.zip`, 'esportazione di settembre');

    /** Tipo e chiave delle voci, in un ordine fisso. */
    const kindsAndKeys = (page: Page) => sorted(page.entries).map((entry) => `${entry.kind} ${entry.key}`);

    const exact = await listPage(key);
    expect(exact.isTruncated, 'poche voci: una pagina sola').toBe(false);
    expect(kindsAndKeys(exact), 'le voci della chiave e quella di …zip.bak').toEqual([
      `marker ${key}`,
      `version ${key}`,
      `version ${key}`,
      `version ${key}.bak`,
    ]);
    const own = exact.entries.filter((entry) => entry.key === key);
    expect(
      own.filter((entry) => entry.versionId === ''),
      'ogni voce della chiave ha il suo VersionId',
    ).toEqual([]);
    expect(new Set(own.map((entry) => entry.versionId)).size, 'tre VersionId diversi').toBe(3);

    const partial = await listPage(`${prefix}exports/2026-1`);
    expect(partial.isTruncated, 'poche voci: una pagina sola').toBe(false);
    expect(kindsAndKeys(partial), 'le chiavi che iniziano con …/exports/2026-1').toEqual([
      `marker ${key}`,
      `version ${prefix}exports/2026-10.zip`,
      `version ${key}`,
      `version ${key}`,
      `version ${key}.bak`,
    ]);

    for (const page of [exact, partial]) {
      expect(
        page.entries.filter((entry) => entry.key.includes('2026-09')),
        '2026-09.zip non compare',
      ).toEqual([]);
    }
  });
});

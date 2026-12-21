import { randomBytes } from 'node:crypto';
import { DeleteObjectCommand, ListObjectVersionsCommand, S3Client } from '@aws-sdk/client-s3';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@/server/db/client';
import { createFixtureShop } from '@/server/db/isolation/fixtures';
import { exportsCleanupJob } from '@/server/jobs/exports-cleanup';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { type ExportRow, type ExportStatus, exportKey, exportOf, insertExport } from '../../fixtures/exports';
import { closeInvoiceFilesClient, s3Env, testStorage, writeObject } from '../../fixtures/invoice-files';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';

// Il lavoro `exports.cleanup` (08 OPS-031 e §Esportazione; note del piano di OPS-T08, decisione 7; contratto della fase
// test): exportsCleanupJob({ storage }) di src/server/jobs/exports-cleanup.ts, con il pool del processo (app_worker,
// DATABASE_URL del worker) e l'archivio dato (createStorage sulle variabili S3_* di .env.test, l'emulatore SeaweedFS
// con il bucket versionato). Per ogni riga di exports_to_expire() (righe non expired più vecchie di
// exportRetentionDays, 7, e righe queued o running più vecchie di un giorno; escluse quelle dei negozi is_test con
// purge_requested_at) ricontrolla la chiave, cancella tutte le versioni di shops/<negozio>/exports/<id>.zip (anche
// quando object_key è NULL: la chiave si ricostruisce da negozio e id), poi in withShop porta la riga a expired (da
// ready o failed: conta in `expired`) o a failed (da queued o running bloccate: conta in `stale`). Un errore su una riga
// non ferma le altre; alla fine, se ce n'è almeno uno, il lavoro termina con un errore che dice solo quanti.
// exports_to_expire() è globale: il lavoro tratta anche le righe degli altri file che girano in parallelo sullo stesso
// database. Per questo i conteggi si controllano come «almeno» e le righe per id; le righe vecchie (retrodatate con il
// proprietario, 00 §5) le scrive solo questo file. Il tempo non si ferma: una riga ready di 6 giorni resta fuori per
// un giorno intero. Negozi e file hanno id casuali e si tolgono alla fine. Il modulo e la tabella nascono in fase
// codice: finché mancano, le prove falliscono.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const REQUESTED_BY = `prova-ops-t08-pulizia-${RUN}`;
const DAY_MINUTES = 24 * 60;

const shops: TestShop[] = [];
const fixtureShopIds: string[] = [];
const prefixes: string[] = [];

async function newShop(label: string): Promise<TestShop> {
  const shop = await createTestShop(owner(), label);
  shops.push(shop);
  prefixes.push(`shops/${shop.id}/`);
  return shop;
}

async function exportRow(
  shop: { id: string },
  status: ExportStatus,
  createdMinutesAgo: number,
  options: { withKey?: boolean } = {},
): Promise<ExportRow> {
  return insertExport(owner(), { shopId: shop.id, requestedBy: REQUESTED_BY, status, createdMinutesAgo, ...options });
}

let raw: S3Client | undefined;

/** Il client dell'SDK per controlli e pulizia, indipendente dal codice in prova. */
function rawS3(): { client: S3Client; bucket: string } {
  const env = s3Env();
  raw ??= new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return { client: raw, bucket: env.S3_BUCKET };
}

/** Versioni e delete marker della chiave esatta (non delle chiavi che la continuano). */
async function versionsOf(key: string): Promise<{ versionId: string; marker: boolean }[]> {
  const { client, bucket } = rawS3();
  const output = await client.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: key }));
  expect(output.IsTruncated ?? false, 'poche voci: una pagina sola').toBe(false);
  return [
    ...(output.Versions ?? [])
      .filter((entry) => entry.Key === key)
      .map((entry) => ({ versionId: entry.VersionId ?? '', marker: false })),
    ...(output.DeleteMarkers ?? [])
      .filter((entry) => entry.Key === key)
      .map((entry) => ({ versionId: entry.VersionId ?? '', marker: true })),
  ];
}

/** Toglie ogni versione e ogni delete marker sotto il prefisso (pulizia, mai fuori dal prefisso). */
async function removeAllVersions(prefix: string): Promise<void> {
  const { client, bucket } = rawS3();
  for (let round = 0; round < 50; round += 1) {
    const page = await client.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: prefix }));
    const entries = [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])].filter(
      (entry) => entry.Key?.startsWith(prefix) === true && (entry.VersionId ?? '') !== '',
    );
    if (entries.length === 0) return;
    for (const entry of entries) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: entry.Key, VersionId: entry.VersionId }));
    }
  }
  throw new Error('Pulizia dei file di prova non finita.');
}

/** L'errore con cui il lavoro termina (il test fallisce se finisce bene). */
async function rejection(run: Promise<unknown>): Promise<Error> {
  const outcome = await run.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(outcome, 'il lavoro termina con errore').toBeInstanceOf(Error);
  return outcome as Error;
}

afterAll(async () => {
  try {
    await deleteTestShops(owner(), [...shops.map((shop) => shop.id), ...fixtureShopIds]);
    const results = await Promise.allSettled(prefixes.map((prefix) => removeAllVersions(prefix)));
    const failed = results.filter((result) => result.status === 'rejected').length;
    if (failed > 0) throw new Error(`Pulizia dei file di prova non riuscita per ${failed} prefissi.`);
  } finally {
    raw?.destroy();
    closeInvoiceFilesClient();
    await closeDb();
    await closeRolePools();
  }
});

describe('lavoro exports.cleanup (OPS-031)', () => {
  it('OPS-031: una ready di 8 giorni perde tutte le versioni del file e diventa expired; una failed di 8 giorni (senza object_key) perde il file della chiave ricostruita e diventa expired; una queued di 2 giorni diventa failed; ready di 6 giorni, running di un’ora ed expired di 30 giorni restano come sono; i conteggi sono almeno quelli di queste righe', async () => {
    const shop = await newShop('pulizia');
    const busy = await newShop('pul-attiva');

    const oldReady = await exportRow(shop, 'ready', 8 * DAY_MINUTES);
    const oldReadyKey = exportKey(shop.id, oldReady.id);
    expect(oldReady.objectKey).toBe(oldReadyKey);
    await writeObject(oldReadyKey, 'esportazione, prima versione', 'application/zip');
    await writeObject(oldReadyKey, 'esportazione, seconda versione', 'application/zip');
    expect(await versionsOf(oldReadyKey), 'due versioni del file').toHaveLength(2);

    const recentReady = await exportRow(shop, 'ready', 6 * DAY_MINUTES);
    const recentReadyKey = exportKey(shop.id, recentReady.id);
    await writeObject(recentReadyKey, 'esportazione ancora valida', 'application/zip');

    const oldFailed = await exportRow(shop, 'failed', 8 * DAY_MINUTES);
    expect(oldFailed.objectKey, 'una failed non ha object_key').toBeNull();
    const oldFailedKey = exportKey(shop.id, oldFailed.id);
    // Un caricamento rimasto a metà dell'esportazione non riuscita: la chiave si ricostruisce da negozio e id.
    await writeObject(oldFailedKey, 'pezzo di un caricamento non riuscito', 'application/zip');

    const stuck = await exportRow(shop, 'queued', 2 * DAY_MINUTES);
    expect(stuck.objectKey).toBeNull();

    // Una sola esportazione queued o running per negozio (exports_one_active): la running è di un altro negozio.
    const running = await exportRow(busy, 'running', 60);

    const expired = await exportRow(shop, 'expired', 30 * DAY_MINUTES);
    const expiredKey = exportKey(shop.id, expired.id);
    // Un file sotto la chiave di una riga già expired: il lavoro non la tratta più, quindi il file resta.
    await writeObject(expiredKey, 'file che il lavoro non tocca', 'application/zip');

    const untouched = [recentReady, running, expired];

    const result = await exportsCleanupJob({ storage: testStorage() });

    expect(result.expired, 'almeno la ready e la failed di 8 giorni').toBeGreaterThanOrEqual(2);
    expect(result.stale, 'almeno la queued di 2 giorni').toBeGreaterThanOrEqual(1);
    expect(result.errors, 'senza errori il lavoro finisce bene').toBe(0);

    expect((await exportOf(owner(), oldReady.id))?.status).toBe('expired');
    expect(await versionsOf(oldReadyKey), 'nessuna versione né delete marker della ready scaduta').toEqual([]);
    expect((await exportOf(owner(), oldFailed.id))?.status).toBe('expired');
    expect(await versionsOf(oldFailedKey), 'nessuna versione della chiave ricostruita').toEqual([]);
    expect((await exportOf(owner(), stuck.id))?.status).toBe('failed');

    for (const row of untouched) {
      expect(await exportOf(owner(), row.id), `riga ${row.status} intatta`).toEqual(row);
    }
    expect(await versionsOf(recentReadyKey), 'il file della ready di 6 giorni resta').toHaveLength(1);
    expect(await versionsOf(expiredKey), 'il file sotto la chiave della riga expired resta').toHaveLength(1);
  });

  it('OPS-031: le righe di un negozio is_test con purge_requested_at non si toccano (exports_to_expire le esclude), anche una ready di 8 giorni', async () => {
    const suffix = randomBytes(4).toString('hex');
    const shop = await createFixtureShop(owner(), {
      subdomain: `ops-t08-pul-test-${suffix}`,
      name: 'Negozio di collaudo OPS-T08',
      userId: `prova-ops-t08-pul-test-${suffix}`,
      isTest: true,
      purgeRequested: true,
    });
    fixtureShopIds.push(shop.id);
    prefixes.push(`shops/${shop.id}/`);
    const row = await exportRow(shop, 'ready', 8 * DAY_MINUTES);
    const key = exportKey(shop.id, row.id);
    await writeObject(key, 'esportazione di un negozio di collaudo', 'application/zip');

    await exportsCleanupJob({ storage: testStorage() });

    expect(await exportOf(owner(), row.id)).toEqual(row);
    expect(await versionsOf(key)).toHaveLength(1);
  });

  it('OPS-031: un errore dell’archivio su una riga non ferma le altre: quella resta ready con il suo file, le altre scadono; alla fine il lavoro termina con un errore che dice quanti, senza id né chiavi', async () => {
    const blockedShop = await newShop('pul-blocco');
    const freeShop = await newShop('pul-libero');
    const blocked = await exportRow(blockedShop, 'ready', 8 * DAY_MINUTES);
    const blockedKey = exportKey(blockedShop.id, blocked.id);
    await writeObject(blockedKey, 'file che l’archivio non lascia cancellare', 'application/zip');
    const free = await exportRow(freeShop, 'ready', 8 * DAY_MINUTES);
    const freeKey = exportKey(freeShop.id, free.id);
    await writeObject(freeKey, 'file da cancellare', 'application/zip');

    // L'archivio rifiuta ogni comando che riguarda la chiave bloccata (elenco, cancellazione singola o a blocchi).
    const storage = testStorage();
    storage.client.middlewareStack.add(
      (next) => (args) => {
        const input = args.input as {
          Key?: string;
          Prefix?: string;
          Delete?: { Objects?: { Key?: string }[] };
        };
        const touchesBlocked =
          input.Key === blockedKey ||
          (input.Prefix !== undefined && blockedKey.startsWith(input.Prefix)) ||
          (input.Delete?.Objects ?? []).some((object) => object.Key === blockedKey);
        if (touchesBlocked) {
          throw Object.assign(new Error('accesso negato dall’archivio di prova'), { name: 'AccessDenied' });
        }
        return next(args);
      },
      { step: 'initialize', name: 'opsT08BlockOneKey' },
    );

    let error: Error;
    try {
      error = await rejection(exportsCleanupJob({ storage }));
    } finally {
      storage.client.destroy();
    }

    expect((await exportOf(owner(), blocked.id))?.status, 'la riga bloccata resta ready').toBe('ready');
    expect(await versionsOf(blockedKey), 'il suo file resta').toHaveLength(1);
    expect((await exportOf(owner(), free.id))?.status, 'l’altra riga scade lo stesso').toBe('expired');
    expect(await versionsOf(freeKey)).toEqual([]);

    const counts = (error.message.match(/\d+/g) ?? []).map(Number);
    expect(
      counts.some((count) => count >= 1),
      'il messaggio dice quante righe non sono riuscite',
    ).toBe(true);
    for (const value of [blocked.id, blockedShop.id, blockedKey, blockedShop.subdomain, blockedShop.name]) {
      expect(error.message).not.toContain(value);
    }
  });
});

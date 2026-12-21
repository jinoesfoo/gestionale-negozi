import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@/server/db/client';
import { runInvoicingSdi } from '@/server/invoicing/issue';
import { runInvoicingPollStatus } from '@/server/invoicing/poll-status';
import type { DocumentInput } from '@/server/invoicing/provider';
import { createFakeInvoicingProvider } from '@/server/invoicing/providers/fake';
import { closeRolePools, rolePool } from '../../fixtures/db';
import {
  closeInvoiceFilesClient,
  deleteObjectsEverywhere,
  expectedInvoiceKey,
  readObject,
  testStorage,
} from '../../fixtures/invoice-files';
import { filesSavedAtOf, insertSdiInvoice, sdiInvoiceById } from '../../fixtures/sdi-invoices';
import { COMPLETE_FISCAL_DATA, setFiscalData } from '../../fixtures/shop-billing';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';
import { FakeStripe } from '../../fixtures/stripe-fake';

// Il lavoro `invoicing.pollStatus` (05 BIL-016, §Fattura elettronica e §Lavori periodici; note del piano di BIL-T11,
// decisioni 5, 13 e 18), runInvoicingPollStatus({ provider, boss, adminAlertEmail }) di
// src/server/invoicing/poll-status.ts, sul database vero con il fornitore finto. Legge con sdi_invoices_pending_status()
// le righe sent e le queued create da più di 15 minuti di tutti i negozi:
// - per una riga sent chiede getStatus al fornitore e, in withShop del suo negozio, la porta ad accepted o a rejected
//   (con il motivo in error e l'avviso sdi_rejected ad ADMIN_ALERT_EMAIL, modello invoicing-alert, con id della riga,
//   numero del documento e motivo); se è ancora sent non la tocca;
// - per una riga queued riaccoda invoicing.sdi { shopId, stripeInvoiceId, kind, refundId, sdiInvoiceId } con la stessa
//   singletonKey di billing.sync (la fattura Stripe, o il rimborso);
// - un errore del fornitore su una riga non ferma le altre: si conta in errors, e la riga resta com'è.
// L'esito è { accepted, rejected, stillSent, requeued, errors }. Il database è condiviso: la funzione restituisce anche
// le righe degli altri file, che il fornitore finto di questo file non conosce (errore contato, riga intatta); le prove
// guardano solo le proprie righe. Il tempo si sposta retrodatando created_at (00 §5).
// Dal piano rivisto di BIL-T11 (R4) il giro salva anche i documenti: con l'archivio fra le dipendenze (`storage`, quello
// del worker: createStorage sulle variabili S3_*), dopo gli stati legge con sdi_invoices_without_files(0) le righe sent e
// accepted senza files_saved_at dei negozi non is_test, scarica dal fornitore PDF e XML (downloadDocument con il formato
// pdf e xml), li scrive in platform/invoices/<anno di document_date>/<id>.pdf e .xml con il loro tipo, poi segna
// files_saved_at; un errore del fornitore o dell'archivio su una riga si conta in filesErrors, lascia files_saved_at
// nullo e non ferma le altre righe; filesSaved conta le righe salvate. Senza `storage` (le prove qui sopra) non salva
// nulla. `shopIds`, solo per i test, limita il salvataggio ai negozi dati: il database e il bucket sono condivisi con
// gli altri file. I file scritti si cancellano alla fine con un client indipendente.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const ADMIN = 'avvisi-bilt11-poll@example.com';
const shops: TestShop[] = [];
let counter = 0;

const writtenKeys: string[] = [];

afterAll(async () => {
  await deleteObjectsEverywhere(writtenKeys);
  closeInvoiceFilesClient();
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await closeRolePools();
  await closeDb();
});

function fakeBoss() {
  const sent: { name: string; data: Record<string, unknown>; options?: Record<string, unknown> }[] = [];
  return {
    sent,
    send: async (name: string, data: object, options?: object) => {
      sent.push({
        name,
        data: data as Record<string, unknown>,
        ...(options === undefined ? {} : { options: options as Record<string, unknown> }),
      });
      return `job-${sent.length}`;
    },
  };
}

async function newShop(): Promise<TestShop> {
  counter += 1;
  const shop = await createTestShop(owner(), `ipoll-${counter}`);
  shops.push(shop);
  await setFiscalData(owner(), shop.id, COMPLETE_FISCAL_DATA);
  return shop;
}

const INPUT: DocumentInput = {
  kind: 'invoice',
  rowId: 'qualsiasi',
  documentNumber: '1',
  documentDate: '2026-12-15',
  customer: {
    legalName: 'Bottega Prova S.r.l.',
    vatNumber: '01234567890',
    taxCode: null,
    sdiCode: 'ABC1234',
    pec: null,
    street: 'Via Roma 1',
    zip: '10121',
    city: 'Torino',
    province: 'TO',
  },
  lines: [{ description: 'Abbonamento', amountCents: 4900 }],
  bolloCents: 0,
  regime: 'Regime forfettario',
  stripeInvoiceNumber: null,
  linkedInvoice: null,
};

describe('invoicing.pollStatus (BIL-016)', () => {
  it('BIL-016: porta una riga sent ad accepted quando il fornitore la dà consegnata, e lascia sent quella ancora in viaggio', async () => {
    const shop = await newShop();
    const provider = createFakeInvoicingProvider();
    const delivered = await provider.issueInvoice(INPUT, `chiave-${RUN}-1`);
    const traveling = await provider.issueInvoice(INPUT, `chiave-${RUN}-2`);
    provider.setStatus(delivered.providerId, 'accepted');
    provider.setStatus(traveling.providerId, 'sent');
    const one = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_p1`,
      status: 'sent',
      providerId: delivered.providerId,
    });
    const two = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_p2`,
      status: 'sent',
      providerId: traveling.providerId,
    });
    const boss = fakeBoss();
    const result = await runInvoicingPollStatus({ provider, boss, adminAlertEmail: ADMIN });
    expect(result.accepted).toBeGreaterThanOrEqual(1);
    expect(result.stillSent).toBeGreaterThanOrEqual(1);
    expect((await sdiInvoiceById(owner(), one.id))?.status).toBe('accepted');
    expect((await sdiInvoiceById(owner(), two.id))?.status).toBe('sent');
  });

  it('BIL-016: una riga sent che il fornitore dà scartata (anche invoice-error) diventa rejected con il motivo in error, e parte l’avviso sdi_rejected con riga, numero del documento e motivo', async () => {
    const shop = await newShop();
    const provider = createFakeInvoicingProvider();
    const issued = await provider.issueInvoice(INPUT, `chiave-${RUN}-3`);
    provider.setStatus(issued.providerId, 'rejected', 'invoice-error');
    const row = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_p3`,
      status: 'sent',
      providerId: issued.providerId,
    });
    const boss = fakeBoss();
    await runInvoicingPollStatus({ provider, boss, adminAlertEmail: ADMIN });
    expect(await sdiInvoiceById(owner(), row.id)).toMatchObject({ status: 'rejected', error: 'invoice-error' });
    const alerts = boss.sent
      .filter((job) => job.name === 'email.send' && job.data.template === 'invoicing-alert')
      .map((job) => job.data.data as Record<string, unknown>)
      .filter((data) => data.sdiInvoiceId === row.id);
    expect(alerts).toEqual([
      expect.objectContaining({
        kind: 'sdi_rejected',
        shopId: shop.id,
        documentNumber: row.documentNumber,
        stripeInvoiceId: `in_${RUN}_p3`,
        reason: 'invoice-error',
      }),
    ]);
  });

  it('BIL-016: riaccoda invoicing.sdi per una riga queued creata da più di 15 minuti (non per una da 14), con i dati della riga e la singletonKey del documento', async () => {
    const shop = await newShop();
    const old = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_q1`,
      kind: 'credit_note',
      refundId: `re_${RUN}_q1`,
      createdMinutesAgo: 16,
    });
    const recent = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_q2`,
      createdMinutesAgo: 14,
    });
    const boss = fakeBoss();
    await runInvoicingPollStatus({ provider: createFakeInvoicingProvider(), boss, adminAlertEmail: ADMIN });
    const jobs = boss.sent.filter((job) => job.name === 'invoicing.sdi');
    expect(jobs.filter((job) => job.data.sdiInvoiceId === old.id)).toEqual([
      {
        name: 'invoicing.sdi',
        data: {
          shopId: shop.id,
          stripeInvoiceId: `in_${RUN}_q1`,
          kind: 'credit_note',
          refundId: `re_${RUN}_q1`,
          sdiInvoiceId: old.id,
        },
        options: expect.objectContaining({ singletonKey: `re_${RUN}_q1` }),
      },
    ]);
    expect(jobs.filter((job) => job.data.sdiInvoiceId === recent.id)).toEqual([]);
  });

  it('BIL-016: arresto fra il commit di billing.sync e l’accodamento: la riga queued di 16 minuti fa, riaccodata due volte, è emessa una sola volta', async () => {
    const shop = await newShop();
    const row = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_crash`,
      createdMinutesAgo: 16,
    });
    const provider = createFakeInvoicingProvider();
    const boss = fakeBoss();
    await runInvoicingPollStatus({ provider, boss, adminAlertEmail: ADMIN });
    await runInvoicingPollStatus({ provider, boss, adminAlertEmail: ADMIN });
    const jobs = boss.sent.filter((job) => job.name === 'invoicing.sdi' && job.data.sdiInvoiceId === row.id);
    expect(jobs).toHaveLength(2);
    for (const job of jobs) {
      await runInvoicingSdi(
        { provider, stripe: new FakeStripe(), boss, adminAlertEmail: ADMIN },
        job.data as Parameters<typeof runInvoicingSdi>[1],
      );
    }
    expect(provider.issued.filter((item) => item.idempotencyKey === row.id)).toHaveLength(1);
    expect((await sdiInvoiceById(owner(), row.id))?.status).toBe('sent');
  });

  it('BIL-016: un errore del fornitore su una riga non ferma le altre: la riga sconosciuta resta sent, l’errore si conta, l’altra si aggiorna', async () => {
    const shop = await newShop();
    const provider = createFakeInvoicingProvider();
    const issued = await provider.issueInvoice(INPUT, `chiave-${RUN}-5`);
    provider.setStatus(issued.providerId, 'accepted');
    const unknown = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_e1`,
      status: 'sent',
      providerId: `fake-sconosciuto-${RUN}`,
    });
    const known = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_e2`,
      status: 'sent',
      providerId: issued.providerId,
    });
    const result = await runInvoicingPollStatus({ provider, boss: fakeBoss(), adminAlertEmail: ADMIN });
    expect(result.errors).toBeGreaterThanOrEqual(1);
    expect((await sdiInvoiceById(owner(), unknown.id))?.status).toBe('sent');
    expect((await sdiInvoiceById(owner(), known.id))?.status).toBe('accepted');
  });
});

describe('invoicing.pollStatus: il salvataggio dei documenti nell’archivio (BIL-016, piano rivisto R4)', () => {
  const keysOf = (row: { id: string; documentDate: string }) => {
    const keys = [expectedInvoiceKey(row, 'pdf'), expectedInvoiceKey(row, 'xml')];
    writtenKeys.push(...keys);
    return keys;
  };

  it('BIL-016: salva PDF e XML di una riga appena consegnata e di una già accepted, nelle chiavi platform/invoices/<anno>/<id>, e segna files_saved_at', async () => {
    const shop = await newShop();
    const provider = createFakeInvoicingProvider();
    const issued = await provider.issueInvoice(INPUT, `chiave-${RUN}-f1`);
    provider.setStatus(issued.providerId, 'accepted');
    const justDelivered = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_f1`,
      status: 'sent',
      providerId: issued.providerId,
      issuedAt: new Date(),
    });
    const accepted = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_f2`,
      status: 'accepted',
      providerId: `fake-${RUN}-f2`,
      documentDate: '2025-12-31',
      issuedAt: new Date('2025-12-31T10:00:00Z'),
    });
    const result = await runInvoicingPollStatus({
      provider,
      boss: fakeBoss(),
      adminAlertEmail: ADMIN,
      storage: testStorage(),
      shopIds: [shop.id],
    });
    expect(result.filesSaved).toBe(2);
    expect(result.filesErrors).toBe(0);
    for (const [row, providerId] of [
      [justDelivered, issued.providerId],
      [accepted, `fake-${RUN}-f2`],
    ] as const) {
      const [pdfKey, xmlKey] = keysOf(row);
      const pdf = await readObject(pdfKey!);
      expect(pdf?.contentType).toBe('application/pdf');
      expect(pdf?.body.toString('latin1').startsWith('%PDF-')).toBe(true);
      expect(pdf?.body.toString('latin1')).toContain(providerId);
      const xml = await readObject(xmlKey!);
      expect(xml?.contentType).toBe('application/xml');
      expect(xml?.body.toString('utf8')).toContain(providerId);
      expect(await filesSavedAtOf(owner(), row.id)).toBeInstanceOf(Date);
    }
    expect(keysOf(accepted)[0]).toBe(`platform/invoices/2025/${accepted.id}.pdf`);
  });

  it('BIL-016: non salva le righe queued, error e rejected, quelle che hanno già i file né quelle di un negozio is_test', async () => {
    const shop = await newShop();
    const testShop = await newShop();
    await owner().query('UPDATE public.shops SET is_test = true WHERE id = $1::uuid', [testShop.id]);
    const skipped = [
      await insertSdiInvoice(owner(), { shopId: shop.id, stripeInvoiceId: `in_${RUN}_s1` }),
      await insertSdiInvoice(owner(), {
        shopId: shop.id,
        stripeInvoiceId: `in_${RUN}_s2`,
        status: 'error',
        error: 'http_503',
      }),
      await insertSdiInvoice(owner(), {
        shopId: shop.id,
        stripeInvoiceId: `in_${RUN}_s3`,
        status: 'rejected',
        providerId: `fake-${RUN}-s3`,
      }),
      await insertSdiInvoice(owner(), {
        shopId: shop.id,
        stripeInvoiceId: `in_${RUN}_s4`,
        status: 'accepted',
        providerId: `fake-${RUN}-s4`,
        filesSavedAt: new Date('2026-01-01T00:00:00Z'),
      }),
      await insertSdiInvoice(owner(), {
        shopId: testShop.id,
        stripeInvoiceId: `in_${RUN}_s5`,
        status: 'accepted',
        providerId: `fake-${RUN}-s5`,
      }),
    ];
    const result = await runInvoicingPollStatus({
      provider: createFakeInvoicingProvider(),
      boss: fakeBoss(),
      adminAlertEmail: ADMIN,
      storage: testStorage(),
      shopIds: [shop.id, testShop.id],
    });
    expect(result.filesSaved).toBe(0);
    for (const row of skipped) {
      for (const key of keysOf(row)) expect(await readObject(key)).toBeNull();
    }
    expect(await filesSavedAtOf(owner(), skipped[3]!.id)).toEqual(new Date('2026-01-01T00:00:00Z'));
    expect(await filesSavedAtOf(owner(), skipped[4]!.id)).toBeNull();
  });

  it('BIL-016: un errore del fornitore nel download si conta in filesErrors, lascia files_saved_at nullo e non ferma le altre righe', async () => {
    const shop = await newShop();
    const failing = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_d1`,
      status: 'accepted',
      providerId: `fake-error-${RUN}-d1`,
    });
    const good = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_d2`,
      status: 'accepted',
      providerId: `fake-${RUN}-d2`,
    });
    const result = await runInvoicingPollStatus({
      provider: createFakeInvoicingProvider(),
      boss: fakeBoss(),
      adminAlertEmail: ADMIN,
      storage: testStorage(),
      shopIds: [shop.id],
    });
    expect(result.filesErrors).toBe(1);
    expect(result.filesSaved).toBe(1);
    expect(await filesSavedAtOf(owner(), failing.id)).toBeNull();
    for (const key of keysOf(failing)) expect(await readObject(key)).toBeNull();
    expect(await filesSavedAtOf(owner(), good.id)).toBeInstanceOf(Date);
    for (const key of keysOf(good)) expect(await readObject(key)).not.toBeNull();
  });

  it('BIL-016: un errore dell’archivio si conta in filesErrors e lascia files_saved_at nullo; gli stati si aggiornano lo stesso', async () => {
    const shop = await newShop();
    const provider = createFakeInvoicingProvider();
    const issued = await provider.issueInvoice(INPUT, `chiave-${RUN}-a1`);
    provider.setStatus(issued.providerId, 'accepted');
    const row = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_a1`,
      status: 'sent',
      providerId: issued.providerId,
    });
    const brokenStorage = {
      bucket: 'bucket-di-prova',
      client: {
        send: async () => {
          throw Object.assign(new Error('archivio non raggiungibile'), { name: 'Error', code: 'ECONNREFUSED' });
        },
      },
    } as unknown as ReturnType<typeof testStorage>;
    const result = await runInvoicingPollStatus({
      provider,
      boss: fakeBoss(),
      adminAlertEmail: ADMIN,
      storage: brokenStorage,
      shopIds: [shop.id],
    });
    expect(result.filesErrors).toBe(1);
    expect(result.filesSaved).toBe(0);
    expect((await sdiInvoiceById(owner(), row.id))?.status).toBe('accepted');
    expect(await filesSavedAtOf(owner(), row.id)).toBeNull();
  });

  it('BIL-016: senza archivio fra le dipendenze non salva nulla e non conta errori dei file', async () => {
    const shop = await newShop();
    const row = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_n1`,
      status: 'accepted',
      providerId: `fake-${RUN}-n1`,
    });
    const result = await runInvoicingPollStatus({
      provider: createFakeInvoicingProvider(),
      boss: fakeBoss(),
      adminAlertEmail: ADMIN,
      shopIds: [shop.id],
    });
    expect(result.filesSaved).toBe(0);
    expect(result.filesErrors).toBe(0);
    expect(await filesSavedAtOf(owner(), row.id)).toBeNull();
  });
});

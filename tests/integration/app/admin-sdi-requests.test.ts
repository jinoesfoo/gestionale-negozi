import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { requestSdiInvoice } from '@/server/admin/sdi-requests';
import { closeDb } from '@/server/db/client';
import { getAppBoss, stopAppBoss } from '@/server/jobs/app-boss';
import { nominateAdmin } from '../../fixtures/admin';
import { deleteInvoicingSdiJobs, invoicingSdiJobs } from '../../fixtures/admin-panel';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { captureConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { insertSdiInvoice, sdiInvoiceById, type SdiRow, type SdiStatus } from '../../fixtures/sdi-invoices';
import { createTestShop, deleteTestShops, shopAudit, type TestShop } from '../../fixtures/shops';

// I pulsanti «ritenta» e «riemetti» dell'elenco delle fatture del pannello (07 ADM-014 e ADM-010; 05 BIL-016 e
// §Fattura elettronica; nota del piano di ADM-T03 (10) e della fase test (b) e (c), 17/12/2026):
// requestSdiInvoice(adminId, shopId, rowId, mode, meta) di src/server/admin/sdi-requests.ts, con mode `retry` o
// `reissue` e meta { ip, userAgent } della richiesta. Il server rilegge la riga di sdi_invoices del negozio e ne
// ricontrolla lo stato prima di accodare (00 §4.5): «ritenta» solo sulle righe error, «riemetti» solo sulle righe
// rejected il cui documento (fattura Stripe o rimborso) non ha già una riga non rejected. In withShop({ actor: 'admin' })
// la riga di registro del negozio (sdi_invoice_retry_requested o sdi_invoice_reissue_requested, object_type
// 'sdi_invoice', object_id l'id della riga, after con kind, stripeInvoiceId e refundId, actor_type 'admin',
// l'amministratore, IP e user agent), poi invoicing.sdi con enqueueInvoicingSdi e i dati esatti della riga:
// { shopId, stripeInvoiceId, kind: 'invoice' } per una fattura, { shopId, stripeInvoiceId, kind: 'credit_note', refundId }
// per una nota di credito, più reissue: true per «riemetti», mai sdiInvoiceId; la singletonKey è quella di
// enqueueInvoicingSdi (la fattura, o il rimborso per le note di credito). Esiti: { ok: true } oppure { ok: false, code }
// con NOT_FOUND (riga sconosciuta o di un altro negozio), WRONG_STATUS, ALREADY_REISSUED (nessuna riga di registro,
// nessun lavoro) e QUEUE_UNAVAILABLE (accodamento non riuscito: la riga di registro resta). La riga di sdi_invoices non
// cambia mai. I lavori si leggono in pgboss.job con app_jobs e si cancellano alla fine; il guasto della coda è uno spy
// su send dell'istanza pg-boss dell'app. L'esecuzione di «riemetti» con il fornitore finto sta nei test del worker. In
// fase test il modulo src/server/admin/sdi-requests.ts non esiste: il file fallisce al caricamento.

const owner = () => rolePool('owner');
const jobs = () => rolePool('jobs');
const RUN = randomBytes(4).toString('hex');
const META = {
  ip: '198.51.100.23',
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15',
};
const ACTIONS = ['sdi_invoice_retry_requested', 'sdi_invoice_reissue_requested'];
const users: TestUser[] = [];
const shops: TestShop[] = [];
let counter = 0;

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await deleteInvoicingSdiJobs(
    jobs(),
    shops.map((shop) => shop.id),
  );
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await deleteTestUsers(
    owner(),
    users.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

async function newAdmin(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  users.push(user);
  await nominateAdmin(owner(), user.id);
  return user;
}

async function newShop(): Promise<TestShop> {
  counter += 1;
  const shop = await createTestShop(owner(), `adm3f-${counter}`);
  shops.push(shop);
  return shop;
}

/** Una riga di sdi_invoices del negozio nello stato dato, con un documento nuovo (o quello dato). */
async function sdiRow(
  shop: TestShop,
  status: SdiStatus,
  options: { kind?: 'invoice' | 'credit_note'; stripeInvoiceId?: string; refundId?: string } = {},
): Promise<SdiRow> {
  counter += 1;
  const kind = options.kind ?? 'invoice';
  return insertSdiInvoice(owner(), {
    shopId: shop.id,
    stripeInvoiceId: options.stripeInvoiceId ?? `in_adm3_${RUN}_${counter}`,
    kind,
    refundId: kind === 'credit_note' ? (options.refundId ?? `re_adm3_${RUN}_${counter}`) : null,
    status,
    providerId: status === 'queued' || status === 'error' ? null : `fake-adm3-${RUN}-${counter}`,
    error: status === 'error' ? 'http_502' : status === 'rejected' ? 'error:00200' : null,
  });
}

/** Nessuna riga di registro dei pulsanti e nessun lavoro invoicing.sdi per il negozio. */
async function expectNothingDone(shop: TestShop): Promise<void> {
  expect(await shopAudit(owner(), shop.id, ACTIONS)).toEqual([]);
  expect(await invoicingSdiJobs(jobs(), [shop.id])).toEqual([]);
}

describe('requestSdiInvoice: ritenta (ADM-014)', () => {
  it('ADM-014 ADM-010: «ritenta» su una fattura in error accoda invoicing.sdi con { shopId, stripeInvoiceId, kind: invoice } e scrive sdi_invoice_retry_requested con actor_type admin, IP e user agent; la riga non cambia', async () => {
    const admin = await newAdmin('ritenta');
    const shop = await newShop();
    const row = await sdiRow(shop, 'error');

    expect(await requestSdiInvoice(admin.id, shop.id, row.id, 'retry', META)).toEqual({ ok: true });
    expect(await invoicingSdiJobs(jobs(), [shop.id])).toEqual([
      expect.objectContaining({
        data: { shopId: shop.id, stripeInvoiceId: row.stripeInvoiceId, kind: 'invoice' },
        singleton_key: row.stripeInvoiceId,
      }),
    ]);
    expect(await shopAudit(owner(), shop.id, ACTIONS)).toEqual([
      expect.objectContaining({
        action: 'sdi_invoice_retry_requested',
        actor_type: 'admin',
        actor_user_id: admin.id,
        object_type: 'sdi_invoice',
        object_id: row.id,
        after: expect.objectContaining({ kind: 'invoice', stripeInvoiceId: row.stripeInvoiceId }),
        ip: META.ip,
        user_agent: META.userAgent,
      }),
    ]);
    expect(await sdiInvoiceById(owner(), row.id)).toEqual(row);
  });

  it('ADM-014 ADM-010: «ritenta» su una nota di credito in error accoda invoicing.sdi con kind credit_note e il suo refundId', async () => {
    const admin = await newAdmin('ritenta-nc');
    const shop = await newShop();
    const row = await sdiRow(shop, 'error', { kind: 'credit_note' });

    expect(await requestSdiInvoice(admin.id, shop.id, row.id, 'retry', META)).toEqual({ ok: true });
    expect(await invoicingSdiJobs(jobs(), [shop.id])).toEqual([
      expect.objectContaining({
        data: { shopId: shop.id, stripeInvoiceId: row.stripeInvoiceId, kind: 'credit_note', refundId: row.refundId },
        singleton_key: row.refundId,
      }),
    ]);
    expect(await shopAudit(owner(), shop.id, ACTIONS)).toEqual([
      expect.objectContaining({
        action: 'sdi_invoice_retry_requested',
        object_id: row.id,
        after: expect.objectContaining({
          kind: 'credit_note',
          stripeInvoiceId: row.stripeInvoiceId,
          refundId: row.refundId,
        }),
      }),
    ]);
  });

  it.each(['queued', 'sent', 'accepted', 'rejected'] as const)(
    'ADM-014: «ritenta» su una riga %s → WRONG_STATUS, senza riga di registro né lavoro',
    async (status) => {
      const admin = await newAdmin('ritenta-no');
      const shop = await newShop();
      const row = await sdiRow(shop, status);
      expect(await requestSdiInvoice(admin.id, shop.id, row.id, 'retry', META)).toEqual({
        ok: false,
        code: 'WRONG_STATUS',
      });
      await expectNothingDone(shop);
    },
  );
});

describe('requestSdiInvoice: riemetti (ADM-014)', () => {
  it('ADM-014 ADM-010 R-DATI-9: «riemetti» su una fattura rejected accoda invoicing.sdi con reissue: true e scrive sdi_invoice_reissue_requested; la riga rejected non cambia', async () => {
    const admin = await newAdmin('riemetti');
    const shop = await newShop();
    const row = await sdiRow(shop, 'rejected');

    expect(await requestSdiInvoice(admin.id, shop.id, row.id, 'reissue', META)).toEqual({ ok: true });
    expect(await invoicingSdiJobs(jobs(), [shop.id])).toEqual([
      expect.objectContaining({
        data: { shopId: shop.id, stripeInvoiceId: row.stripeInvoiceId, kind: 'invoice', reissue: true },
        singleton_key: row.stripeInvoiceId,
      }),
    ]);
    expect(await shopAudit(owner(), shop.id, ACTIONS)).toEqual([
      expect.objectContaining({
        action: 'sdi_invoice_reissue_requested',
        actor_type: 'admin',
        actor_user_id: admin.id,
        object_type: 'sdi_invoice',
        object_id: row.id,
        after: expect.objectContaining({ kind: 'invoice', stripeInvoiceId: row.stripeInvoiceId }),
        ip: META.ip,
        user_agent: META.userAgent,
      }),
    ]);
    expect(await sdiInvoiceById(owner(), row.id)).toEqual(row);
  });

  it('ADM-014: «riemetti» su una nota di credito rejected accoda kind credit_note con il refundId e reissue: true', async () => {
    const admin = await newAdmin('riemetti-nc');
    const shop = await newShop();
    const row = await sdiRow(shop, 'rejected', { kind: 'credit_note' });

    expect(await requestSdiInvoice(admin.id, shop.id, row.id, 'reissue', META)).toEqual({ ok: true });
    expect((await invoicingSdiJobs(jobs(), [shop.id])).map((job) => job.data)).toEqual([
      {
        shopId: shop.id,
        stripeInvoiceId: row.stripeInvoiceId,
        kind: 'credit_note',
        refundId: row.refundId,
        reissue: true,
      },
    ]);
  });

  it.each(['queued', 'sent', 'accepted', 'error'] as const)(
    'ADM-014: «riemetti» su una riga %s → WRONG_STATUS, senza riga di registro né lavoro',
    async (status) => {
      const admin = await newAdmin('riemetti-no');
      const shop = await newShop();
      const row = await sdiRow(shop, status);
      expect(await requestSdiInvoice(admin.id, shop.id, row.id, 'reissue', META)).toEqual({
        ok: false,
        code: 'WRONG_STATUS',
      });
      await expectNothingDone(shop);
    },
  );

  it('ADM-014: «riemetti» su una riga rejected il cui documento ha già una riga non rejected → ALREADY_REISSUED, senza riga di registro né lavoro', async () => {
    const admin = await newAdmin('riemetti-gia');
    const shop = await newShop();
    const rejected = await sdiRow(shop, 'rejected');
    await sdiRow(shop, 'queued', { stripeInvoiceId: rejected.stripeInvoiceId });

    expect(await requestSdiInvoice(admin.id, shop.id, rejected.id, 'reissue', META)).toEqual({
      ok: false,
      code: 'ALREADY_REISSUED',
    });
    await expectNothingDone(shop);
  });
});

describe('requestSdiInvoice: righe non trovate e coda (ADM-014)', () => {
  it('ADM-014 NEG-005: una riga sconosciuta, o di un altro negozio, → NOT_FOUND per entrambi i pulsanti, senza riga di registro né lavoro', async () => {
    const admin = await newAdmin('fatt-ignota');
    const shop = await newShop();
    const other = await newShop();
    const foreignError = await sdiRow(other, 'error');
    const foreignRejected = await sdiRow(other, 'rejected');

    for (const mode of ['retry', 'reissue'] as const) {
      expect(await requestSdiInvoice(admin.id, shop.id, randomUUID(), mode, META), `${mode}: id sconosciuto`).toEqual({
        ok: false,
        code: 'NOT_FOUND',
      });
    }
    expect(await requestSdiInvoice(admin.id, shop.id, foreignError.id, 'retry', META)).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
    expect(await requestSdiInvoice(admin.id, shop.id, foreignRejected.id, 'reissue', META)).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
    await expectNothingDone(shop);
    await expectNothingDone(other);
  });

  it('ADM-014 ADM-010 00§4.2: se invoicing.sdi non si accoda l’esito è QUEUE_UNAVAILABLE e la riga di registro resta', async () => {
    const admin = await newAdmin('fatt-coda');
    const shop = await newShop();
    const row = await sdiRow(shop, 'error');
    vi.spyOn(await getAppBoss(), 'send').mockRejectedValue(new Error('coda dei lavori non raggiungibile'));

    const { result } = await captureConsole(() => requestSdiInvoice(admin.id, shop.id, row.id, 'retry', META));
    expect(result).toEqual({ ok: false, code: 'QUEUE_UNAVAILABLE' });
    vi.restoreAllMocks();
    expect(await invoicingSdiJobs(jobs(), [shop.id])).toEqual([]);
    expect(await shopAudit(owner(), shop.id, ACTIONS)).toEqual([
      expect.objectContaining({ action: 'sdi_invoice_retry_requested', object_id: row.id, actor_type: 'admin' }),
    ]);
  });
});

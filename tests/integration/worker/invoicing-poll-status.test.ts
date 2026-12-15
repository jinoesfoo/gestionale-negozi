import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@/server/db/client';
import { runInvoicingSdi } from '@/server/invoicing/issue';
import { runInvoicingPollStatus } from '@/server/invoicing/poll-status';
import type { DocumentInput } from '@/server/invoicing/provider';
import { createFakeInvoicingProvider } from '@/server/invoicing/providers/fake';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { insertSdiInvoice, sdiInvoiceById } from '../../fixtures/sdi-invoices';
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

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const ADMIN = 'avvisi-bilt11-poll@example.com';
const shops: TestShop[] = [];
let counter = 0;

afterAll(async () => {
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

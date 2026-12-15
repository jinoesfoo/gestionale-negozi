// Il lavoro `invoicing.sdi` (05 BIL-016 e §Fattura elettronica, passi 1–5; 08 OPS-020; note del piano di BIL-T11,
// decisioni 2, 3, 6 e 13, e correzione di dettaglio 2 della fase test). Nessuna chiamata esterna (Stripe o fornitore)
// dentro una transazione; le transazioni sono withShop di sistema. Nell'ordine:
// - prima transazione: le righe del documento e la decisione del passo 2 (decideIssue); la rilettura di Stripe della
//   riemissione (passo 1) avviene solo quando la decisione è di inserire una riga, cioè con reissue e una riga rejected,
//   così un «riemetti» rifiutato non chiama Stripe; la riga nuova copia numero e data della rejected più recente
//   (decisione 6) e nasce con insertSdiDocumentTx, che blocca il documento e non duplica;
// - passo 3: per una riga che esisteva già senza provider_id, prima findByIdempotencyKey (id della riga, numero e data);
//   altrimenti l'emissione, con chiave l'id della riga e i dati del negozio letti da shops;
// - passo 4: provider_id, sent, issued_at e la riga di registro sdi_invoice_issued, in una transazione; se il commit
//   fallisce il lavoro fallisce, e il tentativo dopo ritrova il documento al passo 3;
// - passo 5: un errore del fornitore salva status error con il codice dell'errore e fa fallire il lavoro (pg-boss
//   ritenta, 5 tentativi dichiarati sulla coda).
import type Stripe from 'stripe';
import { audit } from '@/server/audit';
import {
  documentRowsTx,
  insertSdiDocumentTx,
  invoicingConfig,
  invoicingConfigTx,
  issuedInvoiceTx,
  markSdiErrorTx,
  markSdiIssuedTx,
  type SdiDocumentKey,
  type SdiRowData,
  shopCustomerTx,
  shopStripeCustomerTx,
} from '@/server/db/sdi-invoices';
import { withShop } from '@/server/db/context';
import { enqueueEmail } from '@/server/email/enqueue';
import type { InvoicingAlertData } from '@/server/email/templates/invoicing-alert';
import { creditNoteDocument, type DocumentAmounts, invoiceDocument } from './document';
import { decideIssue } from './issue-decision';
import { type DocumentInput, type InvoicingProvider, providerErrorCode } from './provider';
import type { InvoicingJobSender, InvoicingSdiJobData } from './queue';

/** Il client Stripe che serve alla riemissione: fattura, righe e rimborso. */
export interface InvoicingStripe {
  invoices: {
    retrieve(id: string): Promise<Stripe.Invoice>;
    listLineItems(id: string, params?: { limit?: number }): AsyncIterable<Stripe.InvoiceLineItem>;
  };
  refunds: { retrieve(id: string): Promise<Stripe.Refund> };
  charges: { retrieve(id: string): Promise<Stripe.Charge> };
}

export interface InvoicingSdiDeps {
  provider: InvoicingProvider;
  stripe: InvoicingStripe;
  boss: InvoicingJobSender;
  adminAlertEmail: string;
  /** Solo per i test: chiamata nella transazione del passo 4, prima del commit. */
  beforeIssuedCommit?: () => Promise<void>;
}

export type InvoicingSdiOutcome =
  | 'issued'
  | 'found'
  | 'already_issued'
  | 'rejected_only'
  | 'row_missing'
  | 'reissue_refused'
  | 'refund_not_succeeded'
  | 'customer_mismatch';

export interface InvoicingSdiResult {
  outcome: InvoicingSdiOutcome;
  sdiInvoiceId?: string;
}

async function alert(deps: InvoicingSdiDeps, data: InvoicingAlertData): Promise<void> {
  try {
    await enqueueEmail(deps.boss, { to: deps.adminAlertEmail, template: 'invoicing-alert', data });
  } catch {
    console.error(`invoicing.sdi: avviso ${data.kind} non accodato.`);
  }
}

const idOf = (value: unknown): string | null =>
  typeof value === 'string'
    ? value
    : value !== null && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string'
      ? (value as { id: string }).id
      : null;

/**
 * Il contenuto del documento riletto da Stripe per la riemissione (passo 1), con il cliente Stripe da confrontare con
 * quello del negozio; null se il rimborso non è succeeded. Per una nota di credito si rilegge il rimborso (il cliente è
 * il suo, o quello della sua charge) e il numero della fattura Stripe resta quello della riga rejected.
 */
async function rereadDocument(
  deps: InvoicingSdiDeps,
  key: SdiDocumentKey,
  source: SdiRowData,
): Promise<{ amounts: DocumentAmounts; stripeInvoiceNumber: string | null; customer: string | null } | null> {
  const config = await invoicingConfig();
  if (key.kind === 'credit_note') {
    const refund = await deps.stripe.refunds.retrieve(key.refundId ?? '');
    if (refund.status !== 'succeeded') return null;
    let customer = idOf(refund.customer);
    const chargeId = idOf(refund.charge);
    if (customer === null && chargeId !== null)
      customer = idOf((await deps.stripe.charges.retrieve(chargeId)).customer);
    const number = source.stripeInvoiceNumber;
    const amounts = creditNoteDocument({ refundCents: refund.amount ?? 0, stripeInvoiceNumber: number }, config);
    return amounts === null ? null : { amounts, stripeInvoiceNumber: number, customer };
  }
  const invoice = await deps.stripe.invoices.retrieve(key.stripeInvoiceId);
  const customer = idOf(invoice.customer);
  const number = invoice.number ?? null;
  const first = invoice.lines?.data ?? [];
  const lines: Stripe.InvoiceLineItem[] = [];
  if (invoice.lines?.has_more === true) {
    for await (const line of deps.stripe.invoices.listLineItems(key.stripeInvoiceId, { limit: 100 })) lines.push(line);
  } else {
    lines.push(...first);
  }
  const amounts = invoiceDocument(
    {
      totalCents: invoice.total ?? 0,
      amountPaidCents: invoice.amount_paid ?? 0,
      discountCents: (invoice.total_discount_amounts ?? []).reduce((sum, item) => sum + (item.amount ?? 0), 0),
      lines: lines.map((line) => ({ description: line.description ?? null, amountCents: line.amount })),
    },
    config,
  );
  return amounts === null ? null : { amounts, stripeInvoiceNumber: number, customer };
}

export async function runInvoicingSdi(deps: InvoicingSdiDeps, job: InvoicingSdiJobData): Promise<InvoicingSdiResult> {
  const ctx = { shopId: job.shopId, userId: null, actor: 'system' as const };
  const key: SdiDocumentKey = { kind: job.kind, stripeInvoiceId: job.stripeInvoiceId, refundId: job.refundId ?? null };
  const reissue = job.reissue === true;
  const documentAlert = {
    shopId: job.shopId,
    stripeInvoiceId: job.stripeInvoiceId,
    ...(job.refundId === undefined ? {} : { refundId: job.refundId }),
  };

  // Passo 2: le righe del documento e la decisione.
  const rows = await withShop(ctx, (tx) => documentRowsTx(tx, key));
  const decision = decideIssue(rows, reissue);
  const rowById = (id: string): SdiRowData => {
    const found = rows.find((item) => item.id === id);
    if (found === undefined) throw new Error('invoicing.sdi: riga del documento non trovata.');
    return found;
  };
  let row: SdiRowData;
  let fresh = false;
  switch (decision.kind) {
    case 'done':
      return { outcome: 'already_issued', sdiInvoiceId: decision.row.id };
    case 'rejected_only':
      await alert(deps, { kind: 'rejected_only', ...documentAlert });
      return { outcome: 'rejected_only' };
    case 'row_missing':
      console.error('invoicing.sdi: row_missing (nessuna riga del documento).');
      await alert(deps, { kind: 'row_missing', ...documentAlert });
      return { outcome: 'row_missing' };
    case 'reissue_refused':
      console.error('invoicing.sdi: reissue_refused (nessuna riga rejected da riemettere).');
      return { outcome: 'reissue_refused' };
    case 'issue':
      row = rowById(decision.row.id);
      break;
    case 'insert': {
      // Passo 1: la riemissione rilegge Stripe e ricalcola righe, importo e bollo.
      const source = rowById(decision.source.id);
      const reread = await rereadDocument(deps, key, source);
      if (reread === null) return { outcome: 'refund_not_succeeded' };
      const inserted = await withShop(ctx, async (tx) => {
        const customer = await shopStripeCustomerTx(tx, job.shopId);
        if (reread.customer === null || reread.customer !== customer) return null;
        return insertSdiDocumentTx(
          tx,
          {
            ...key,
            shopId: job.shopId,
            amountCents: reread.amounts.amountCents,
            bolloCents: reread.amounts.bolloCents,
            lines: reread.amounts.lines,
            stripeInvoiceNumber: reread.stripeInvoiceNumber,
          },
          { reuseNumberOf: { documentNumber: source.documentNumber, documentDate: source.documentDate } },
        );
      });
      if (inserted === null) return { outcome: 'customer_mismatch' };
      if (inserted.outcome === 'rejected_only') return { outcome: 'rejected_only' };
      if (inserted.outcome === 'exists' && (inserted.row.status === 'sent' || inserted.row.status === 'accepted')) {
        return { outcome: 'already_issued', sdiInvoiceId: inserted.row.id };
      }
      row = inserted.row;
      fresh = inserted.outcome === 'inserted';
      break;
    }
  }

  // Passo 3: il documento presso il fornitore, ritrovato o emesso.
  let providerId = row.providerId;
  let outcome: InvoicingSdiOutcome = 'issued';
  try {
    if (providerId === null && !fresh) {
      const found = await deps.provider.findByIdempotencyKey(row.id, {
        documentNumber: row.documentNumber,
        documentDate: row.documentDate,
      });
      if (found !== null) {
        providerId = found.providerId;
        outcome = 'found';
      }
    }
    if (providerId === null) {
      const current = row;
      const input: DocumentInput = await withShop(ctx, async (tx) => {
        const config = await invoicingConfigTx(tx);
        const linked = current.kind === 'credit_note' ? await issuedInvoiceTx(tx, current.stripeInvoiceId) : null;
        return {
          kind: current.kind,
          rowId: current.id,
          documentNumber: current.documentNumber,
          documentDate: current.documentDate,
          customer: await shopCustomerTx(tx, job.shopId),
          lines: current.lines,
          bolloCents: current.bolloCents,
          regime: config.regime,
          stripeInvoiceNumber: current.stripeInvoiceNumber,
          linkedInvoice: linked,
        };
      });
      const issued =
        current.kind === 'credit_note'
          ? await deps.provider.issueCreditNote(input, current.id)
          : await deps.provider.issueInvoice(input, current.id);
      providerId = issued.providerId;
    }
  } catch (error) {
    // Passo 5: l'errore del fornitore resta sulla riga, con il solo codice; il lavoro fallisce e pg-boss ritenta.
    const code = providerErrorCode(error);
    const failed = row;
    await withShop(ctx, (tx) => markSdiErrorTx(tx, failed.id, code));
    console.error(`invoicing.sdi: errore del fornitore (${code}).`);
    throw error;
  }

  // Passo 4: il documento emesso, con la riga di registro, in una transazione.
  const issuedRow = row;
  const issuedProviderId = providerId;
  await withShop(ctx, async (tx) => {
    await markSdiIssuedTx(tx, issuedRow.id, issuedProviderId);
    await audit(tx, {
      actorType: 'system',
      action: 'sdi_invoice_issued',
      objectType: 'sdi_invoice',
      objectId: issuedRow.id,
      after: { kind: issuedRow.kind, documentNumber: issuedRow.documentNumber, providerId: issuedProviderId },
    });
    if (deps.beforeIssuedCommit !== undefined) await deps.beforeIssuedCommit();
  });
  return { outcome, sdiInvoiceId: issuedRow.id };
}

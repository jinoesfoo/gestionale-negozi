// I pulsanti «Ritenta» e «Riemetti» dell'elenco delle fatture del pannello (07 ADM-014 e ADM-010; 05 BIL-016 e §Fattura
// elettronica; ADM-T03, note (10) del piano e (b), (c) della fase test, 17/12/2026). In withShop({ shopId, userId:
// adminId, actor: 'admin' }) il server rilegge la riga di sdi_invoices del negozio e ne ricontrolla lo stato prima di
// accodare (00 §4.5): «ritenta» solo su una riga error, «riemetti» solo su una riga rejected il cui documento (la
// fattura Stripe, o il rimborso per una nota di credito) non ha già una riga non rejected; poi la riga di registro
// (sdi_invoice_retry_requested o sdi_invoice_reissue_requested, con IP e user agent). Dopo il commit invoicing.sdi con
// enqueueInvoicingSdi e i dati esatti { shopId, stripeInvoiceId, kind, refundId? }, più reissue: true per «riemetti»,
// mai sdiInvoiceId. Un accodamento non riuscito è QUEUE_UNAVAILABLE e la riga di registro resta, come per gli inviti.
// La riga di sdi_invoices non cambia mai qui: la scrive solo il worker.
import { audit } from '@/server/audit';
import { isLowercaseUuid } from '@/server/db/admin-writes';
import { withShop } from '@/server/db/context';
import { documentRowsTx, sdiRowTx } from '@/server/db/sdi-invoices';
import { enqueueInvoicingSdi, type InvoicingSdiJobData } from '@/server/invoicing/queue';
import { getAppBoss } from '@/server/jobs/app-boss';

export type SdiRequestMode = 'retry' | 'reissue';

export type SdiRequestCode = 'NOT_FOUND' | 'WRONG_STATUS' | 'ALREADY_REISSUED' | 'QUEUE_UNAVAILABLE';

export type SdiRequestResult = { ok: true } | { ok: false; code: SdiRequestCode };

type Checked = { ok: true; data: InvoicingSdiJobData } | { ok: false; code: SdiRequestCode };

const ACTIONS: Readonly<Record<SdiRequestMode, string>> = {
  retry: 'sdi_invoice_retry_requested',
  reissue: 'sdi_invoice_reissue_requested',
};

/** Ritenta l'invio di una riga in errore o riemette un documento scartato dallo SDI (ADM-014). */
export async function requestSdiInvoice(
  adminId: string,
  shopId: string,
  rowId: string,
  mode: SdiRequestMode,
  meta: { ip: string | null; userAgent: string | null },
): Promise<SdiRequestResult> {
  if (!isLowercaseUuid(shopId) || !isLowercaseUuid(rowId)) return { ok: false, code: 'NOT_FOUND' };
  if (mode !== 'retry' && mode !== 'reissue') return { ok: false, code: 'WRONG_STATUS' };

  const checked = await withShop({ shopId, userId: adminId, actor: 'admin' }, async (tx): Promise<Checked> => {
    const row = await sdiRowTx(tx, rowId);
    if (row === null || row.shopId !== shopId) return { ok: false, code: 'NOT_FOUND' };
    if (row.status !== (mode === 'retry' ? 'error' : 'rejected')) return { ok: false, code: 'WRONG_STATUS' };
    if (mode === 'reissue') {
      const rows = await documentRowsTx(tx, row);
      if (rows.some((other) => other.status !== 'rejected')) return { ok: false, code: 'ALREADY_REISSUED' };
    }
    await audit(tx, {
      actorType: 'admin',
      action: ACTIONS[mode],
      objectType: 'sdi_invoice',
      objectId: row.id,
      after: { kind: row.kind, stripeInvoiceId: row.stripeInvoiceId, refundId: row.refundId },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    const data: InvoicingSdiJobData =
      row.kind === 'credit_note' && row.refundId !== null
        ? { shopId, stripeInvoiceId: row.stripeInvoiceId, kind: 'credit_note', refundId: row.refundId }
        : { shopId, stripeInvoiceId: row.stripeInvoiceId, kind: 'invoice' };
    if (mode === 'reissue') data.reissue = true;
    return { ok: true, data };
  });
  if (!checked.ok) return checked;

  try {
    await enqueueInvoicingSdi(await getAppBoss(), checked.data);
  } catch (error) {
    // Solo il nome dell'errore: il messaggio di pg-boss o del database può riportare i dati del lavoro.
    console.error(
      `Richiesta della fattura elettronica registrata, ma invoicing.sdi non è stato accodato (${
        error instanceof Error ? error.name : 'errore'
      }).`,
    );
    return { ok: false, code: 'QUEUE_UNAVAILABLE' };
  }
  return { ok: true };
}

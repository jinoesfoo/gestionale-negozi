// Le righe, l'importo e il bollo di un documento della fattura elettronica (05 BIL-016 e §Fattura elettronica; note del
// piano di BIL-T11, decisioni 7 e 10), funzioni pure (00 §5). Il bollo è compreso nel prezzo (caso (b), scelta
// provvisoria dell'utente): oltre la soglia bolloCents si toglie dalla riga positiva più grande e diventa la riga
// «Bollo in fattura», e il totale del documento resta l'importo di Stripe. Soglia e importo vengono da platform_config.
import type { DocumentLine } from './provider';

export const BOLLO_LINE_DESCRIPTION = 'Bollo in fattura';
const DEFAULT_LINE_DESCRIPTION = 'Abbonamento';
const DISCOUNT_LINE_DESCRIPTION = 'Sconto';

/** I valori invoicing.* di platform_config. */
export interface InvoicingConfig {
  regime: string;
  bolloThresholdCents: number;
  bolloCents: number;
}

/** Le righe, il totale (bollo compreso) e il bollo di un documento. */
export interface DocumentAmounts {
  lines: DocumentLine[];
  amountCents: number;
  bolloCents: number;
  /** Vero se Stripe ha incassato un importo diverso dal totale (saldo del cliente applicato, decisione 10). */
  amountMismatch: boolean;
}

/** Un documento che non si può comporre: lines_total_mismatch, bollo_split. */
export class DocumentError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'DocumentError';
    this.code = code;
  }
}

/** Il bollo compreso nel prezzo: se il totale supera la soglia, la riga positiva più grande cede l'importo del bollo. */
function withBollo(
  lines: DocumentLine[],
  totalCents: number,
  config: InvoicingConfig,
): { lines: DocumentLine[]; bolloCents: number } {
  if (totalCents <= config.bolloThresholdCents || config.bolloCents <= 0) return { lines, bolloCents: 0 };
  let largest = -1;
  lines.forEach((line, index) => {
    if (line.amountCents > 0 && (largest < 0 || line.amountCents > (lines[largest]?.amountCents ?? 0))) largest = index;
  });
  const target = lines[largest];
  if (target === undefined || target.amountCents < config.bolloCents) {
    throw new DocumentError('bollo_split', 'Nessuna riga del documento può comprendere il bollo.');
  }
  const split = lines.map((line, index) =>
    index === largest ? { ...line, amountCents: line.amountCents - config.bolloCents } : line,
  );
  return {
    lines: [...split, { description: BOLLO_LINE_DESCRIPTION, amountCents: config.bolloCents }],
    bolloCents: config.bolloCents,
  };
}

const sum = (lines: readonly DocumentLine[]) => lines.reduce((total, line) => total + line.amountCents, 0);

/** Il documento di una fattura Stripe pagata; null con un totale ≤ 0 (nessuna fattura, BIL-016). */
export function invoiceDocument(
  source: {
    totalCents: number;
    amountPaidCents: number;
    discountCents: number;
    lines: readonly { description: string | null; amountCents: number }[];
  },
  config: InvoicingConfig,
): DocumentAmounts | null {
  if (source.totalCents <= 0) return null;
  const lines: DocumentLine[] = source.lines.map((line) => ({
    description: line.description?.trim() || DEFAULT_LINE_DESCRIPTION,
    amountCents: line.amountCents,
  }));
  if (source.discountCents > 0)
    lines.push({ description: DISCOUNT_LINE_DESCRIPTION, amountCents: -source.discountCents });
  if (sum(lines) !== source.totalCents) {
    throw new DocumentError('lines_total_mismatch', 'Le righe della fattura Stripe non fanno il suo totale.');
  }
  const bollo = withBollo(lines, source.totalCents, config);
  return {
    lines: bollo.lines,
    amountCents: source.totalCents,
    bolloCents: bollo.bolloCents,
    amountMismatch: source.amountPaidCents !== source.totalCents,
  };
}

/** Il documento della nota di credito di un rimborso; null con un importo ≤ 0. */
export function creditNoteDocument(
  source: { refundCents: number; stripeInvoiceNumber: string | null },
  config: InvoicingConfig,
): DocumentAmounts | null {
  if (source.refundCents <= 0) return null;
  const description =
    source.stripeInvoiceNumber === null ? 'Rimborso' : `Rimborso della fattura ${source.stripeInvoiceNumber}`;
  const bollo = withBollo([{ description, amountCents: source.refundCents }], source.refundCents, config);
  return { lines: bollo.lines, amountCents: source.refundCents, bolloCents: bollo.bolloCents, amountMismatch: false };
}

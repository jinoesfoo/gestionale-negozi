// La decisione del passo 2 di `invoicing.sdi` (05 §Fattura elettronica, passo 2; note del piano di BIL-T11, decisione
// 6), funzione pura sulle righe di sdi_invoices dello stesso documento (00 §5).

export type SdiRowStatus = 'queued' | 'sent' | 'accepted' | 'rejected' | 'error';

/** Lo stato di una riga del documento, come lo legge la prima transazione del lavoro. */
export interface DocumentRowState {
  id: string;
  status: SdiRowStatus;
  providerId: string | null;
  createdAt: Date;
  documentNumber: string;
  documentDate: string;
}

export type IssueDecision =
  | { kind: 'done'; row: DocumentRowState }
  | { kind: 'issue'; row: DocumentRowState }
  | { kind: 'rejected_only' }
  | { kind: 'reissue_refused' }
  | { kind: 'row_missing' }
  | { kind: 'insert'; source: DocumentRowState };

/** La riga rejected più recente: created_at, poi id. */
function latest(rows: readonly DocumentRowState[]): DocumentRowState | undefined {
  return [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))[0];
}

/** Che cosa fa il lavoro con le righe del documento e il segno reissue. */
export function decideIssue(rows: readonly DocumentRowState[], reissue: boolean): IssueDecision {
  const current = rows.find((row) => row.status !== 'rejected');
  if (current !== undefined) {
    return current.status === 'sent' || current.status === 'accepted'
      ? { kind: 'done', row: current }
      : { kind: 'issue', row: current };
  }
  const rejected = rows.filter((row) => row.status === 'rejected');
  if (!reissue) return rejected.length > 0 ? { kind: 'rejected_only' } : { kind: 'row_missing' };
  const source = latest(rejected);
  return source === undefined ? { kind: 'reissue_refused' } : { kind: 'insert', source };
}

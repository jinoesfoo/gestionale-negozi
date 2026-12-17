import { describe, expect, it } from 'vitest';
import { decideIssue, type DocumentRowState } from '@/server/invoicing/issue-decision';

// La decisione del passo 2 di `invoicing.sdi` (05 §Fattura elettronica, passo 2; note del piano di BIL-T11, decisione 6),
// funzione pura di src/server/invoicing/issue-decision.ts (00 §5: tabelle di casi), sulle righe di sdi_invoices dello
// stesso documento (la fattura Stripe con kind invoice, oppure il rimborso con kind credit_note), in quest'ordine:
// - una riga non rejected (al massimo una, per gli indici unici parziali), con o senza reissue: se è sent o accepted
//   → done (il lavoro termina), altrimenti → issue con quella riga (nuovo tentativo, o il secondo «riemetti» che
//   ritrova la riga appena riemessa);
// - solo righe rejected e reissue assente → rejected_only (nessuna riga, nessun nuovo tentativo, avviso);
// - reissue con nessuna riga rejected (quindi nessuna riga) → reissue_refused;
// - nessuna riga e reissue assente → row_missing (avviso);
// - reissue con almeno una riga rejected e nessuna non rejected → insert, con source la riga rejected più recente
//   (created_at, poi id), di cui la riga nuova copia numero e data del documento (decisione 6).

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 15, 9, minutes));

function row(id: string, status: DocumentRowState['status'], minutes: number): DocumentRowState {
  return {
    id,
    status,
    providerId: status === 'queued' || status === 'error' ? null : `fake-${id}`,
    createdAt: at(minutes),
    documentNumber: `N-${id}`,
    documentDate: '2026-12-15',
  };
}

describe('decideIssue (BIL-016)', () => {
  it.each([
    ['sent', false, 'done'],
    ['accepted', false, 'done'],
    ['sent', true, 'done'],
    ['accepted', true, 'done'],
    ['queued', false, 'issue'],
    ['error', false, 'issue'],
    ['queued', true, 'issue'],
    ['error', true, 'issue'],
  ] as const)(
    'BIL-016: con una riga non rejected %s e reissue %s la decisione è %s, sulla stessa riga',
    (status, reissue, kind) => {
      const only = row('a', status, 1);
      expect(decideIssue([row('r', 'rejected', 0), only], reissue)).toEqual({ kind, row: only });
    },
  );

  it('BIL-016: con sole righe rejected e senza reissue: rejected_only', () => {
    expect(decideIssue([row('r1', 'rejected', 0), row('r2', 'rejected', 5)], false)).toEqual({ kind: 'rejected_only' });
  });

  it('BIL-016: reissue senza righe rejected (e quindi senza righe): reissue_refused', () => {
    expect(decideIssue([], true)).toEqual({ kind: 'reissue_refused' });
  });

  it('BIL-016: nessuna riga e reissue assente: row_missing', () => {
    expect(decideIssue([], false)).toEqual({ kind: 'row_missing' });
  });

  it('BIL-016: reissue con righe rejected e nessuna non rejected: insert dalla riga rejected più recente (created_at, poi id)', () => {
    const older = row('r1', 'rejected', 0);
    const newer = row('r2', 'rejected', 5);
    const sameTimeHigherId = row('r3', 'rejected', 5);
    expect(decideIssue([newer, older], true)).toEqual({ kind: 'insert', source: newer });
    expect(decideIssue([older, sameTimeHigherId, newer], true)).toEqual({ kind: 'insert', source: sameTimeHigherId });
  });
});

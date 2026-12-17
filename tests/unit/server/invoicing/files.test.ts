import { describe, expect, it } from 'vitest';
import { invoiceDownloadFilename, invoiceFileKey } from '@/server/invoicing/files';
import { isAllowedObjectKey } from '@/server/storage/objects';

// I file dei documenti della fattura elettronica (05, piano rivisto di BIL-T11, R4), src/server/invoicing/files.ts:
// - invoiceFileKey({ id, documentDate }, formato): platform/invoices/<anno di document_date>/<id della riga>.pdf o .xml,
//   una chiave che l'archivio ammette;
// - invoiceDownloadFilename({ kind, documentNumber, documentDate }): il nome del PDF scaricato dalla pagina /fatture,
//   fattura-<numero>-<data>.pdf o nota-di-credito-<numero>-<data>.pdf (il nome non viene più dal fornitore).

const ID = '019b2c3d-4e5f-7a8b-9c0d-1e2f3a4b5c6d';

describe('file dei documenti (R4)', () => {
  it('BIL-016: la chiave del PDF e dell’XML sta sotto platform/invoices/<anno>/ con l’id della riga, ed è ammessa dall’archivio', () => {
    const row = { id: ID, documentDate: '2026-12-15' };
    expect(invoiceFileKey(row, 'pdf')).toBe(`platform/invoices/2026/${ID}.pdf`);
    expect(invoiceFileKey(row, 'xml')).toBe(`platform/invoices/2026/${ID}.xml`);
    expect(invoiceFileKey({ id: ID, documentDate: '2027-01-02' }, 'pdf')).toBe(`platform/invoices/2027/${ID}.pdf`);
    expect(isAllowedObjectKey(invoiceFileKey(row, 'pdf'))).toBe(true);
    expect(isAllowedObjectKey(invoiceFileKey(row, 'xml'))).toBe(true);
  });

  it('BIL-016: il nome del PDF scaricato dice il tipo, il numero e la data del documento', () => {
    expect(invoiceDownloadFilename({ kind: 'invoice', documentNumber: '12', documentDate: '2026-12-15' })).toBe(
      'fattura-12-2026-12-15.pdf',
    );
    expect(invoiceDownloadFilename({ kind: 'credit_note', documentNumber: '13', documentDate: '2026-12-16' })).toBe(
      'nota-di-credito-13-2026-12-16.pdf',
    );
  });
});

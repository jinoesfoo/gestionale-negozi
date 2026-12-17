// I file dei documenti della fattura elettronica nell'archivio della piattaforma (05, piano rivisto di BIL-T11, R4): la
// chiave di PDF e XML, fuori da shops/ perché restino dopo la cancellazione del negozio (con issued_invoices_archive,
// per i 10 anni di platform.issuedInvoicesRetentionYears), e il nome del PDF scaricato dalla pagina /fatture, che non
// viene più dal fornitore.

/** Il formato di un file di un documento. */
export type InvoiceFileFormat = 'pdf' | 'xml';

/** La chiave del file: platform/invoices/<anno di document_date>/<id della riga>.<formato>. */
export function invoiceFileKey(row: { id: string; documentDate: string }, format: InvoiceFileFormat): string {
  return `platform/invoices/${row.documentDate.slice(0, 4)}/${row.id}.${format}`;
}

/** Il tipo del contenuto di un formato. */
export function invoiceFileContentType(format: InvoiceFileFormat): string {
  return format === 'pdf' ? 'application/pdf' : 'application/xml';
}

/** Il nome del PDF scaricato: fattura-<numero>-<data>.pdf o nota-di-credito-<numero>-<data>.pdf. */
export function invoiceDownloadFilename(row: {
  kind: 'invoice' | 'credit_note';
  documentNumber: string;
  documentDate: string;
}): string {
  const prefix = row.kind === 'credit_note' ? 'nota-di-credito' : 'fattura';
  return `${prefix}-${row.documentNumber}-${row.documentDate}.pdf`;
}

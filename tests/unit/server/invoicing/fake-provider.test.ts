import { describe, expect, it } from 'vitest';
import { DocumentNotFoundError, type DocumentInput, InvoicingProviderError } from '@/server/invoicing/provider';
import { createFakeInvoicingProvider } from '@/server/invoicing/providers/fake';

// Il fornitore SDI finto (05 §Fattura elettronica: «salva in memoria per chiave di idempotenza, findByIdempotencyKey
// restituisce il documento già emesso con quella chiave, risponde accepted alla seconda interrogazione,
// downloadDocument restituisce un PDF fittizio con l'id del documento, può simulare rejected ed errori»; note del piano
// di BIL-T11, decisioni 4 e 5), src/server/invoicing/providers/fake.ts, usato in sviluppo, in CI e dai test dei lavori.
// - issueInvoice / issueCreditNote(input, chiave): un documento nuovo, con providerId «fake-<n>», registrato in
//   `issued`; con una chiave già usata restituisce lo stesso documento senza una seconda emissione.
// - findByIdempotencyKey(chiave, { documentNumber, documentDate }): il documento emesso con quella chiave, o null.
// - getStatus(providerId): { status: 'sent', reason: null } alla prima interrogazione, poi { status: 'accepted' }; con
//   rejectNext() il prossimo documento emesso, alla seconda interrogazione, è { status: 'rejected', reason: 'rejected' };
//   setStatus(providerId, status, reason) fissa la risposta; un providerId sconosciuto → DocumentNotFoundError.
// - failNext(code): la prossima emissione fallisce con InvoicingProviderError di quel codice e non salva nulla.
// - downloadDocument(providerId, formato): senza stato (la usa anche l'app, che non ha la memoria del worker): con il
//   formato pdf (predefinito) un PDF fittizio che contiene il providerId, contentType application/pdf, filename
//   <providerId>.pdf; con xml (piano rivisto di BIL-T11, R4: il salvataggio nell'archivio) un XML fittizio che contiene il
//   providerId, contentType application/xml, filename <providerId>.xml; un providerId che comincia con «fake-missing» →
//   DocumentNotFoundError, con «fake-error» → InvoicingProviderError http_500 (per i test della route e del
//   salvataggio).

const INPUT: DocumentInput = {
  kind: 'invoice',
  rowId: '019b2c3d-4e5f-7a8b-9c0d-1e2f3a4b5c6d',
  documentNumber: '12',
  documentDate: '2026-12-15',
  customer: {
    legalName: 'Bottega Rossi S.n.c.',
    vatNumber: '09876543210',
    taxCode: null,
    sdiCode: 'ABC1234',
    pec: null,
    street: 'Corso Italia 10',
    zip: '20122',
    city: 'Milano',
    province: 'MI',
  },
  lines: [{ description: 'Piano Bottega', amountCents: 4900 }],
  bolloCents: 0,
  regime: 'Regime forfettario',
  stripeInvoiceNumber: 'ABCD-0007',
  linkedInvoice: null,
};

const DOC = { documentNumber: '12', documentDate: '2026-12-15' };

describe('fornitore SDI finto (BIL-016)', () => {
  it('BIL-016: emette un documento con un providerId nuovo e lo registra; la stessa chiave restituisce lo stesso documento senza una seconda emissione', async () => {
    const fake = createFakeInvoicingProvider();
    const first = await fake.issueInvoice(INPUT, 'chiave-1');
    const again = await fake.issueInvoice(INPUT, 'chiave-1');
    const other = await fake.issueCreditNote({ ...INPUT, kind: 'credit_note' }, 'chiave-2');
    expect(first.providerId).toMatch(/^fake-\d+$/);
    expect(again).toEqual(first);
    expect(other.providerId).not.toBe(first.providerId);
    expect(fake.issued.map(({ idempotencyKey, kind }) => ({ idempotencyKey, kind }))).toEqual([
      { idempotencyKey: 'chiave-1', kind: 'invoice' },
      { idempotencyKey: 'chiave-2', kind: 'credit_note' },
    ]);
    expect(fake.issued[0]?.input).toEqual(INPUT);
  });

  it('BIL-016: findByIdempotencyKey ritrova il documento emesso con quella chiave, e null per una chiave mai usata', async () => {
    const fake = createFakeInvoicingProvider();
    const { providerId } = await fake.issueInvoice(INPUT, 'chiave-1');
    expect(await fake.findByIdempotencyKey('chiave-1', DOC)).toEqual({ providerId });
    expect(await fake.findByIdempotencyKey('chiave-mai-usata', DOC)).toBeNull();
  });

  it('BIL-016: getStatus risponde sent alla prima interrogazione e accepted alla seconda', async () => {
    const fake = createFakeInvoicingProvider();
    const { providerId } = await fake.issueInvoice(INPUT, 'chiave-1');
    expect(await fake.getStatus(providerId)).toEqual({ status: 'sent', reason: null });
    expect(await fake.getStatus(providerId)).toEqual({ status: 'accepted', reason: null });
    expect(await fake.getStatus(providerId)).toEqual({ status: 'accepted', reason: null });
  });

  it('BIL-016: con rejectNext il prossimo documento è rejected alla seconda interrogazione; setStatus fissa la risposta', async () => {
    const fake = createFakeInvoicingProvider();
    fake.rejectNext();
    const rejected = await fake.issueInvoice(INPUT, 'chiave-1');
    const normal = await fake.issueInvoice(INPUT, 'chiave-2');
    expect(await fake.getStatus(rejected.providerId)).toEqual({ status: 'sent', reason: null });
    expect(await fake.getStatus(rejected.providerId)).toEqual({ status: 'rejected', reason: 'rejected' });
    expect((await fake.getStatus(normal.providerId)).status).toBe('sent');
    fake.setStatus(normal.providerId, 'rejected', 'invoice-error');
    expect(await fake.getStatus(normal.providerId)).toEqual({ status: 'rejected', reason: 'invoice-error' });
  });

  it('BIL-016: getStatus di un documento sconosciuto rifiuta con DocumentNotFoundError', async () => {
    const fake = createFakeInvoicingProvider();
    await expect(fake.getStatus('fake-999')).rejects.toBeInstanceOf(DocumentNotFoundError);
  });

  it('BIL-016: con failNext la prossima emissione fallisce con InvoicingProviderError del codice dato e non salva nulla; quella dopo riesce', async () => {
    const fake = createFakeInvoicingProvider();
    fake.failNext('http_503');
    const error = await fake.issueInvoice(INPUT, 'chiave-1').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InvoicingProviderError);
    expect((error as InvoicingProviderError).code).toBe('http_503');
    expect(fake.issued).toEqual([]);
    expect(await fake.findByIdempotencyKey('chiave-1', DOC)).toBeNull();
    await expect(fake.issueInvoice(INPUT, 'chiave-1')).resolves.toMatchObject({ providerId: expect.any(String) });
    expect(fake.issued).toHaveLength(1);
  });

  it('BIL-016: downloadDocument restituisce un PDF fittizio con l’id del documento, anche da un fornitore finto nuovo (senza memoria, come nell’app)', async () => {
    const fake = createFakeInvoicingProvider();
    const { providerId } = await fake.issueInvoice(INPUT, 'chiave-1');
    const fresh = createFakeInvoicingProvider();
    for (const provider of [fake, fresh]) {
      const document = await provider.downloadDocument(providerId);
      expect(document.contentType).toBe('application/pdf');
      expect(document.filename).toBe(`${providerId}.pdf`);
      const text = Buffer.from(document.body).toString('latin1');
      expect(text.startsWith('%PDF-')).toBe(true);
      expect(text).toContain(providerId);
    }
  });

  it('BIL-016: downloadDocument con il formato xml restituisce un XML fittizio con l’id del documento (R4)', async () => {
    const document = await createFakeInvoicingProvider().downloadDocument('fake-7', 'xml');
    expect(document.contentType).toBe('application/xml');
    expect(document.filename).toBe('fake-7.xml');
    const text = Buffer.from(document.body).toString('utf8');
    expect(text.startsWith('<?xml')).toBe(true);
    expect(text).toContain('fake-7');
  });

  it('BIL-016: downloadDocument di «fake-missing…» rifiuta con DocumentNotFoundError, di «fake-error…» con InvoicingProviderError http_500', async () => {
    const fake = createFakeInvoicingProvider();
    await expect(fake.downloadDocument('fake-missing-1')).rejects.toBeInstanceOf(DocumentNotFoundError);
    await expect(fake.downloadDocument('fake-missing-1', 'xml')).rejects.toBeInstanceOf(DocumentNotFoundError);
    const error = await fake.downloadDocument('fake-error-1').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InvoicingProviderError);
    expect(error).not.toBeInstanceOf(DocumentNotFoundError);
    expect((error as InvoicingProviderError).code).toBe('http_500');
  });
});

import { describe, expect, it } from 'vitest';
import {
  BOLLO_LINE_DESCRIPTION,
  creditNoteDocument,
  DocumentError,
  invoiceDocument,
  type InvoicingConfig,
} from '@/server/invoicing/document';

// Le righe, l'importo e il bollo di un documento della fattura elettronica (05 BIL-016 e §Fattura elettronica; note
// del piano di BIL-T11, decisioni 7 e 10), funzioni pure di src/server/invoicing/document.ts (00 §5: tabelle di casi).
// - invoiceDocument({ totalCents, amountPaidCents, discountCents, lines }, config): le righe della fattura Stripe,
//   descrizione (vuota o nulla: «Abbonamento») e importo, anche negative (ripartizioni proporzionali); uno sconto
//   (discountCents > 0) diventa una riga «Sconto» negativa; la somma delle righe deve fare totalCents, altrimenti
//   DocumentError con il codice lines_total_mismatch. Con totalCents ≤ 0 nessun documento (null).
// - creditNoteDocument({ refundCents, stripeInvoiceNumber }, config): una riga «Rimborso della fattura <numero>» (senza
//   numero, «Rimborso») con l'importo del rimborso; con refundCents ≤ 0 nessun documento.
// - Bollo compreso nel prezzo (decisione 7, caso (b)): se il totale supera bolloThresholdCents (77,47 €: 7747 no, 7748
//   sì), bolloCents si toglie dalla riga positiva più grande (la prima, a parità) e si aggiunge la riga
//   «Bollo in fattura» dello stesso importo; il totale del documento (amountCents) resta quello di Stripe, bollo
//   compreso. Se quella riga è più piccola del bollo, DocumentError con il codice bollo_split.
// - amountMismatch: vero se amountPaidCents è diverso da totalCents (saldo del cliente applicato: si fattura il totale
//   e billing.sync avvisa l'amministratore, decisione 10).

const CONFIG: InvoicingConfig = {
  regime: 'Operazione effettuata in regime forfettario',
  bolloThresholdCents: 7747,
  bolloCents: 200,
};

const line = (description: string | null, amountCents: number) => ({ description, amountCents });

describe('invoiceDocument (BIL-016)', () => {
  it('BIL-016: una fattura da 80 € ha la riga di bollo: 78 € di servizio e 2 € di «Bollo in fattura», totale 80 €, bollo 200', () => {
    const doc = invoiceDocument(
      { totalCents: 8000, amountPaidCents: 8000, discountCents: 0, lines: [line('Piano Professionale', 8000)] },
      CONFIG,
    );
    expect(doc).toEqual({
      lines: [line('Piano Professionale', 7800), line(BOLLO_LINE_DESCRIPTION, 200)],
      amountCents: 8000,
      bolloCents: 200,
      amountMismatch: false,
    });
    expect(BOLLO_LINE_DESCRIPTION).toBe('Bollo in fattura');
  });

  it('BIL-016: una fattura da 50 € non ha la riga di bollo', () => {
    const doc = invoiceDocument(
      { totalCents: 5000, amountPaidCents: 5000, discountCents: 0, lines: [line('Piano Bottega', 5000)] },
      CONFIG,
    );
    expect(doc).toEqual({
      lines: [line('Piano Bottega', 5000)],
      amountCents: 5000,
      bolloCents: 0,
      amountMismatch: false,
    });
  });

  it.each([
    [7747, 0],
    [7748, 200],
  ])(
    'BIL-016: la soglia del bollo è «supera 77,47 €»: con un totale di %i centesimi il bollo vale %i',
    (total, bollo) => {
      const doc = invoiceDocument(
        { totalCents: total, amountPaidCents: total, discountCents: 0, lines: [line('Piano', total)] },
        CONFIG,
      );
      expect(doc?.bolloCents).toBe(bollo);
      expect(doc?.amountCents).toBe(total);
      expect(doc?.lines.reduce((sum, item) => sum + item.amountCents, 0)).toBe(total);
    },
  );

  it('BIL-016: soglia e importo del bollo vengono dalla configurazione (platform_config), non da valori fissi', () => {
    const doc = invoiceDocument(
      { totalCents: 3000, amountPaidCents: 3000, discountCents: 0, lines: [line('Piano', 3000)] },
      { ...CONFIG, bolloThresholdCents: 2000, bolloCents: 300 },
    );
    expect(doc?.lines).toEqual([line('Piano', 2700), line(BOLLO_LINE_DESCRIPTION, 300)]);
    expect(doc?.bolloCents).toBe(300);
  });

  it('BIL-016: le ripartizioni proporzionali restano righe, anche negative, e il bollo si toglie dalla riga positiva più grande', () => {
    const doc = invoiceDocument(
      {
        totalCents: 9500,
        amountPaidCents: 9500,
        discountCents: 0,
        lines: [
          line('Tempo non usato di Bottega', -2400),
          line('Tempo rimanente di Professionale', 3000),
          line('Professionale', 7900),
          line('WhatsApp', 1000),
        ],
      },
      CONFIG,
    );
    expect(doc?.lines).toEqual([
      line('Tempo non usato di Bottega', -2400),
      line('Tempo rimanente di Professionale', 3000),
      line('Professionale', 7700),
      line('WhatsApp', 1000),
      line(BOLLO_LINE_DESCRIPTION, 200),
    ]);
    expect(doc?.amountCents).toBe(9500);
  });

  it('BIL-016: a parità di importo il bollo si toglie dalla prima riga positiva più grande', () => {
    const doc = invoiceDocument(
      { totalCents: 9000, amountPaidCents: 9000, discountCents: 0, lines: [line('A', 4500), line('B', 4500)] },
      CONFIG,
    );
    expect(doc?.lines).toEqual([line('A', 4300), line('B', 4500), line(BOLLO_LINE_DESCRIPTION, 200)]);
  });

  it('BIL-016: uno sconto diventa una riga «Sconto» negativa, prima del bollo', () => {
    const doc = invoiceDocument(
      { totalCents: 7000, amountPaidCents: 7000, discountCents: 900, lines: [line('Professionale', 7900)] },
      CONFIG,
    );
    expect(doc?.lines).toEqual([line('Professionale', 7900), line('Sconto', -900)]);
    expect(doc?.bolloCents).toBe(0);
  });

  it('BIL-016: una riga senza descrizione (nulla o di soli spazi) si chiama «Abbonamento»', () => {
    const doc = invoiceDocument(
      { totalCents: 3000, amountPaidCents: 3000, discountCents: 0, lines: [line(null, 1000), line('   ', 2000)] },
      CONFIG,
    );
    expect(doc?.lines).toEqual([line('Abbonamento', 1000), line('Abbonamento', 2000)]);
  });

  it.each([0, -500])('BIL-016: una fattura Stripe con totale %i (≤ 0) non produce nessun documento', (total) => {
    expect(
      invoiceDocument(
        { totalCents: total, amountPaidCents: 0, discountCents: 0, lines: [line('Credito', total)] },
        CONFIG,
      ),
    ).toBeNull();
  });

  it('BIL-016: con il saldo del cliente applicato (amount_paid diverso dal totale) si fattura il totale e amountMismatch è vero', () => {
    const doc = invoiceDocument(
      { totalCents: 4900, amountPaidCents: 2500, discountCents: 0, lines: [line('Bottega', 4900)] },
      CONFIG,
    );
    expect(doc?.amountCents).toBe(4900);
    expect(doc?.amountMismatch).toBe(true);
  });

  it('BIL-016: righe che non fanno il totale fanno fallire con DocumentError lines_total_mismatch', () => {
    let error: unknown;
    try {
      invoiceDocument(
        { totalCents: 5000, amountPaidCents: 5000, discountCents: 0, lines: [line('Bottega', 4900)] },
        CONFIG,
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(DocumentError);
    expect((error as DocumentError).code).toBe('lines_total_mismatch');
  });

  it('BIL-016: se la riga positiva più grande è più piccola del bollo il documento non si scompone: DocumentError bollo_split', () => {
    const lines = Array.from({ length: 80 }, (_, index) => line(`Voce ${index + 1}`, 100));
    let error: unknown;
    try {
      invoiceDocument({ totalCents: 8000, amountPaidCents: 8000, discountCents: 0, lines }, CONFIG);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(DocumentError);
    expect((error as DocumentError).code).toBe('bollo_split');
  });
});

describe('creditNoteDocument (BIL-016)', () => {
  it('BIL-016: un rimborso parziale di 30 € produce una nota di credito di una riga «Rimborso della fattura <numero>», senza bollo', () => {
    expect(creditNoteDocument({ refundCents: 3000, stripeInvoiceNumber: 'ABCD-0007' }, CONFIG)).toEqual({
      lines: [line('Rimborso della fattura ABCD-0007', 3000)],
      amountCents: 3000,
      bolloCents: 0,
      amountMismatch: false,
    });
  });

  it('BIL-016: senza il numero della fattura Stripe la riga si chiama «Rimborso»', () => {
    expect(creditNoteDocument({ refundCents: 1000, stripeInvoiceNumber: null }, CONFIG)?.lines).toEqual([
      line('Rimborso', 1000),
    ]);
  });

  it('BIL-016: la nota di credito oltre la soglia ha il bollo compreso, come la fattura (decisione 7)', () => {
    expect(creditNoteDocument({ refundCents: 8000, stripeInvoiceNumber: 'ABCD-0007' }, CONFIG)).toEqual({
      lines: [line('Rimborso della fattura ABCD-0007', 7800), line(BOLLO_LINE_DESCRIPTION, 200)],
      amountCents: 8000,
      bolloCents: 200,
      amountMismatch: false,
    });
  });

  it.each([0, -100])('BIL-016: un rimborso di %i centesimi (≤ 0) non produce nessuna nota di credito', (cents) => {
    expect(creditNoteDocument({ refundCents: cents, stripeInvoiceNumber: 'ABCD-0007' }, CONFIG)).toBeNull();
  });
});

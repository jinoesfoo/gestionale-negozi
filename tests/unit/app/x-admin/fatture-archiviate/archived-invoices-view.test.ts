import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ArchivedInvoicesView } from '@/app/x-admin/(pannello)/fatture-archiviate/archived-invoices-view';
import {
  archivedRow,
  type ArchivedInvoiceRow,
  euroText,
  formsOf,
  linkParams,
  rowWith,
  textOf,
} from '../../../../fixtures/admin-views';

// La vista delle fatture archiviate dei negozi cancellati, src/app/x-admin/(pannello)/fatture-archiviate/
// archived-invoices-view.tsx (07 §Letture e scritture, ADM-014; 05 §Tabelle issued_invoices_archive; ADM-T03, note (12)
// del piano e (g) della fase test, 17/12/2026), disegnata con dati simulati. Componente senza dati propri, con le
// proprietà { invoices, search, page, hasNext }: invoices sono le righe di listArchivedInvoices già tagliate a 50 dalla
// pagina, search il testo cercato (parametro q, '' se manca), page la pagina corrente (da 1), hasNext se esiste una
// pagina dopo. Contratto della fase test:
// - un <main> con <h1>Fatture archiviate</h1>;
// - un solo modulo, la ricerca: senza azione server (GET), con il campo q che mostra il testo cercato; nessun altro
//   modulo né pulsante (sola lettura);
// - una riga di tabella (<tr>) per fattura con numero e data del documento (gg/mm/aaaa da AAAA-MM-GG), il tipo
//   (invoice «Fattura», credit_note «Nota di credito»), la ragione sociale, la P.IVA (o il codice fiscale se la P.IVA
//   manca) e l'importo in euro it-IT;
// - senza righe, «Nessuna fattura archiviata»;
// - i collegamenti alle pagine vicine sono /fatture-archiviate con q (se c'è) e pagina, come nell'elenco dei negozi.

const FIRST = archivedRow();
const SECOND = archivedRow({
  id: '0193f000-0000-7000-8000-0000000000d2',
  shopLegalName: 'Anna Bianchi',
  shopVatNumber: null,
  shopTaxCode: 'BNCNNA80A41H501X',
  kind: 'credit_note',
  refundId: 're_Archivio002',
  status: 'sent',
  amountCents: 1500,
  documentNumber: 'ARC-0002',
  documentDate: '2026-03-15',
});

function render(
  props: { invoices?: ArchivedInvoiceRow[]; search?: string; page?: number; hasNext?: boolean } = {},
): string {
  return renderToStaticMarkup(
    createElement(ArchivedInvoicesView, {
      invoices: props.invoices ?? [FIRST, SECOND],
      search: props.search ?? '',
      page: props.page ?? 1,
      hasNext: props.hasNext ?? false,
    }),
  );
}

describe('ArchivedInvoicesView (src/app/x-admin/(pannello)/fatture-archiviate/archived-invoices-view.tsx)', () => {
  it('ADM-014 BIL-016: mostra il titolo e una riga per fattura con numero e data del documento, tipo, ragione sociale, P.IVA e importo', () => {
    const html = render();
    expect(html).toMatch(/<main[\s>][\s\S]*<h1[^>]*>Fatture archiviate<\/h1>[\s\S]*<\/main>/);
    const first = textOf(rowWith(html, 'ARC-0001'));
    expect(first).toContain('03/02/2026');
    expect(first).toContain('Fattura');
    expect(first).toContain('Merceria Bianchi di Anna Bianchi');
    expect(first).toContain('09876543210');
    expect(first).toContain(euroText(4900));
  });

  it('ADM-014 BIL-016: una nota di credito senza P.IVA mostra il codice fiscale', () => {
    const second = textOf(rowWith(render(), 'ARC-0002'));
    expect(second).toContain('15/03/2026');
    expect(second).toContain('Nota di credito');
    expect(second).toContain('BNCNNA80A41H501X');
    expect(second).toContain(euroText(1500));
    expect(second).not.toMatch(/\b(undefined|null|NaN)\b/);
  });

  it('ADM-014: è in sola lettura: l’unico modulo è la ricerca, senza azione server, con il campo q che mostra il testo cercato', () => {
    const html = render({ search: 'Bianchi' });
    const forms = formsOf(html);
    expect(forms).toHaveLength(1);
    expect(forms[0]!.action).toBeNull();
    expect(forms[0]!.fields).toContain('q');
    expect(forms[0]!.values.q).toBe('Bianchi');
    expect(html.replace(forms[0]!.html, '')).not.toMatch(/<button\b/);
  });

  it('ADM-014: senza righe dice «Nessuna fattura archiviata»', () => {
    expect(textOf(render({ invoices: [] }))).toContain('Nessuna fattura archiviata');
  });

  it('ADM-014: a pagina 2 con una pagina dopo ci sono i collegamenti alla 3 e alla 1, con la ricerca', () => {
    const html = render({ search: 'Bianchi', page: 2, hasNext: true });
    const params = linkParams(html, '/fatture-archiviate');
    const next = params.filter((p) => p.get('pagina') === '3');
    expect(next).toHaveLength(1);
    expect(next[0]!.get('q')).toBe('Bianchi');
    const previous = params.filter(
      (p) => p.get('pagina') === '1' || (p.get('pagina') === null && p.get('q') === 'Bianchi'),
    );
    expect(previous.length).toBeGreaterThanOrEqual(1);
  });

  it('ADM-014: a pagina 1 senza una pagina dopo non ci sono collegamenti ad altre pagine', () => {
    const html = render({ page: 1, hasNext: false });
    expect(linkParams(html, '/fatture-archiviate').filter((p) => p.get('pagina') !== null)).toEqual([]);
  });
});

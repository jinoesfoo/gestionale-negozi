import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { InvoicesView } from '@/app/x-admin/(pannello)/fatture/invoices-view';
import { adminNotice } from '@/server/admin/notices';
import { sdiErrorLabel } from '@/server/admin/sdi-errors';
import {
  euroText,
  fakeAction,
  formsFor,
  formsOf,
  linkParams,
  links,
  roleTexts,
  rowWith,
  sdiRow,
  type SdiListRow,
  selectOptions,
  textOf,
} from '../../../../fixtures/admin-views';

// La vista dell'elenco delle fatture elettroniche, src/app/x-admin/(pannello)/fatture/invoices-view.tsx (07 ADM-014,
// 05 BIL-016; ADM-T03, note (10), (12) del piano e (g) della fase test, 17/12/2026), disegnata con dati simulati.
// Componente senza dati propri, con le proprietà { invoices, status, page, hasNext, notice, actions }: invoices sono le
// righe di listSdiInvoices già tagliate a 50 dalla pagina, status il filtro corrente (uno dei cinque stati, oppure null
// per tutti), page la pagina corrente (da 1), hasNext se esiste una pagina dopo, notice il messaggio dell'esito
// (adminNotice) oppure null, actions le azioni server { retry, reissue }. Contratto della fase test:
// - un <main> con <h1>Fatture</h1>;
// - un filtro per stato: un modulo senza azione server (GET) con un select stato che offre i cinque stati (queued, sent,
//   accepted, rejected, error; un'opzione «tutti» con valore vuoto è ammessa), con lo stato corrente selezionato;
// - una riga di tabella (<tr>) per fattura con il nome del negozio (collegato a /negozi/<shopId>), il numero e la data
//   del documento (gg/mm/aaaa da AAAA-MM-GG), il tipo (invoice «Fattura», credit_note «Nota di credito»), l'importo in
//   euro it-IT, lo stato in italiano (queued «In coda», sent «Inviata», accepted «Consegnata», rejected «Scartata»,
//   error «Errore»; maiuscole libere) e, se c'è, l'errore come lo scrive sdiErrorLabel;
// - «Ritenta» (modulo con l'azione retry) solo sulle righe error; «Riemetti» (azione reissue) solo sulle righe rejected
//   con reissued falso; una riga rejected con reissued vero dice «riemessa», senza pulsanti; nessun modulo sulle righe
//   queued, sent e accepted. I due moduli mandano solo i campi nascosti shopId e rowId (l'id della riga): il server
//   rilegge la riga e ricontrolla lo stato prima di accodare (00 §4.5);
// - senza fatture, «Nessuna fattura»;
// - i collegamenti alle pagine vicine sono /fatture con stato (se c'è) e pagina, come nell'elenco dei negozi;
// - il messaggio dell'esito in un elemento role="status" (kind ok) o role="alert" (kind error).

const ACTIONS = { retry: fakeAction('retry'), reissue: fakeAction('reissue') };

const SHOP_B = '0193f000-0000-7000-8000-0000000000b2';

const QUEUED = sdiRow({ id: '0193f000-0000-7000-8000-0000000003c1', status: 'queued', documentNumber: 'PRV-0001' });
const SENT = sdiRow({ id: '0193f000-0000-7000-8000-0000000003c2', status: 'sent', documentNumber: 'PRV-0002' });
const ACCEPTED = sdiRow({
  id: '0193f000-0000-7000-8000-0000000003c3',
  status: 'accepted',
  documentNumber: 'PRV-0003',
});
const ERROR = sdiRow({
  id: '0193f000-0000-7000-8000-0000000003c4',
  status: 'error',
  error: 'http_502',
  documentNumber: 'PRV-0004',
  documentDate: '2026-12-07',
  amountCents: 4900,
  issuedAt: null,
});
const REJECTED = sdiRow({
  id: '0193f000-0000-7000-8000-0000000003c5',
  shopId: SHOP_B,
  shopName: 'Merceria Bianchi',
  shopSubdomain: 'merceria-bianchi',
  kind: 'credit_note',
  refundId: 're_Prova005',
  status: 'rejected',
  error: 'error:00404',
  documentNumber: 'PRV-0005',
  documentDate: '2026-12-09',
  amountCents: 1500,
  reissued: false,
});
const REISSUED = sdiRow({
  id: '0193f000-0000-7000-8000-0000000003c6',
  status: 'rejected',
  error: 'not_found',
  documentNumber: 'PRV-0006',
  reissued: true,
});

const ALL = [QUEUED, SENT, ACCEPTED, ERROR, REJECTED, REISSUED];

const STATES = ['queued', 'sent', 'accepted', 'rejected', 'error'];

function render(
  props: {
    invoices?: SdiListRow[];
    status?: SdiListRow['status'] | null;
    page?: number;
    hasNext?: boolean;
    notice?: ReturnType<typeof adminNotice>;
  } = {},
): string {
  return renderToStaticMarkup(
    createElement(InvoicesView, {
      invoices: props.invoices ?? ALL,
      status: props.status ?? null,
      page: props.page ?? 1,
      hasNext: props.hasNext ?? false,
      notice: props.notice ?? null,
      actions: ACTIONS,
    }),
  );
}

describe('InvoicesView (src/app/x-admin/(pannello)/fatture/invoices-view.tsx)', () => {
  it('ADM-014: mostra il titolo «Fatture» e una riga per fattura, con negozio, numero e data del documento, importo, tipo e stato', () => {
    const html = render();
    expect(html).toMatch(/<main[\s>][\s\S]*<h1[^>]*>Fatture<\/h1>[\s\S]*<\/main>/);
    for (const row of ALL) expect(() => rowWith(html, row.documentNumber), row.documentNumber).not.toThrow();

    const error = textOf(rowWith(html, 'PRV-0004'));
    expect(error).toContain('Ferramenta Rossi');
    expect(error).toContain('07/12/2026');
    expect(error).toContain(euroText(4900));
    expect(error).toContain('Fattura');
    expect(error.toLowerCase()).toContain('errore');

    const rejected = textOf(rowWith(html, 'PRV-0005'));
    expect(rejected).toContain('Merceria Bianchi');
    expect(rejected).toContain('09/12/2026');
    expect(rejected).toContain(euroText(1500));
    expect(rejected).toContain('Nota di credito');
    expect(rejected.toLowerCase()).toContain('scartata');
  });

  it.each([
    [QUEUED.documentNumber, 'queued', 'in coda'],
    [SENT.documentNumber, 'sent', 'inviata'],
    [ACCEPTED.documentNumber, 'accepted', 'consegnata'],
  ])('ADM-014: lo stato della riga %s (%s) si scrive «%s»', (documentNumber, _status, label) => {
    expect(textOf(rowWith(render(), documentNumber)).toLowerCase()).toContain(label);
  });

  it('ADM-014: il nome del negozio porta al suo dettaglio /negozi/<shopId>', () => {
    const html = render();
    expect(links(rowWith(html, 'PRV-0005')).map((link) => link.href)).toContain(`/negozi/${SHOP_B}`);
  });

  it('ADM-014 BIL-016: l’errore di una riga si mostra come lo scrive sdiErrorLabel', () => {
    const html = render();
    expect(textOf(rowWith(html, 'PRV-0004'))).toContain(textOf(sdiErrorLabel('http_502')!));
    expect(textOf(rowWith(html, 'PRV-0005'))).toContain(textOf(sdiErrorLabel('error:00404')!));
    expect(textOf(rowWith(html, 'PRV-0006'))).toContain(textOf(sdiErrorLabel('not_found')!));
  });

  it('ADM-014: «Ritenta» c’è solo sulla riga error, con i soli campi nascosti shopId e rowId', () => {
    const html = render();
    const retry = formsFor(html, 'retry');
    expect(retry).toHaveLength(1);
    expect(retry[0]!.hidden).toEqual({ shopId: ERROR.shopId, rowId: ERROR.id });
    expect(retry[0]!.text).toContain('Ritenta');
    expect(formsFor(rowWith(html, 'PRV-0004'), 'retry')).toHaveLength(1);
  });

  it('ADM-014: «Riemetti» c’è solo sulla riga rejected non ancora riemessa, con i soli campi nascosti shopId e rowId', () => {
    const html = render();
    const reissue = formsFor(html, 'reissue');
    expect(reissue).toHaveLength(1);
    expect(reissue[0]!.hidden).toEqual({ shopId: SHOP_B, rowId: REJECTED.id });
    expect(reissue[0]!.text).toContain('Riemetti');
    expect(formsFor(rowWith(html, 'PRV-0005'), 'reissue')).toHaveLength(1);
  });

  it('ADM-014: una riga rejected già riemessa dice «riemessa» e non ha pulsanti', () => {
    const row = rowWith(render(), 'PRV-0006');
    expect(textOf(row).toLowerCase()).toContain('riemessa');
    expect(formsOf(row)).toEqual([]);
    expect(row).not.toMatch(/<button\b/);
  });

  it('ADM-014: le righe queued, sent e accepted non hanno moduli né pulsanti', () => {
    const html = render();
    for (const number of ['PRV-0001', 'PRV-0002', 'PRV-0003']) {
      const row = rowWith(html, number);
      expect(formsOf(row), number).toEqual([]);
      expect(row, number).not.toMatch(/<button\b/);
    }
  });

  it('ADM-014: «Ritenta» non c’è sulle righe rejected e «Riemetti» non c’è sulle righe error', () => {
    const html = render();
    expect(formsOf(rowWith(html, 'PRV-0004')).map((form) => form.action)).toEqual(['retry']);
    expect(formsOf(rowWith(html, 'PRV-0005')).map((form) => form.action)).toEqual(['reissue']);
  });

  it('ADM-014: il filtro per stato è un modulo senza azione server che offre i cinque stati, con quello corrente selezionato', () => {
    const html = render({ status: 'rejected' });
    const filters = formsOf(html).filter((form) => form.fields.includes('stato'));
    expect(filters).toHaveLength(1);
    expect(filters[0]!.action).toBeNull();
    const options = selectOptions(filters[0]!.html, 'stato');
    expect(
      options
        .map((option) => option.value)
        .filter((value) => value !== '')
        .sort(),
    ).toEqual([...STATES].sort());
    expect(options.filter((option) => option.selected).map((option) => option.value)).toEqual(['rejected']);
  });

  it('ADM-014: senza fatture dice «Nessuna fattura»', () => {
    expect(textOf(render({ invoices: [] }))).toContain('Nessuna fattura');
  });

  it('ADM-014: a pagina 2 con una pagina dopo ci sono i collegamenti alla 3 e alla 1, con il filtro', () => {
    const html = render({ status: 'error', page: 2, hasNext: true });
    const params = linkParams(html, '/fatture');
    const next = params.filter((p) => p.get('pagina') === '3');
    expect(next).toHaveLength(1);
    expect(next[0]!.get('stato')).toBe('error');
    const previous = params.filter(
      (p) => p.get('pagina') === '1' || (p.get('pagina') === null && p.get('stato') === 'error'),
    );
    expect(previous.length).toBeGreaterThanOrEqual(1);
    for (const p of previous) expect(p.get('stato')).toBe('error');
  });

  it('ADM-014: a pagina 1 senza una pagina dopo non ci sono collegamenti ad altre pagine', () => {
    const html = render({ page: 1, hasNext: false });
    expect(linkParams(html, '/fatture').filter((p) => p.get('pagina') !== null)).toEqual([]);
  });

  it('ADM-014 ADM-010: il messaggio dell’esito sta in role="status" se riuscito, in role="alert" se non riuscito', () => {
    const ok = adminNotice('tentativo-accodato')!;
    const okHtml = render({ notice: ok });
    expect(roleTexts(okHtml, 'status')).toEqual([textOf(ok.text)]);
    expect(roleTexts(okHtml, 'alert')).toEqual([]);
    const error = adminNotice('gia-riemessa')!;
    const errorHtml = render({ notice: error });
    expect(roleTexts(errorHtml, 'alert')).toEqual([textOf(error.text)]);
    expect(roleTexts(errorHtml, 'status')).toEqual([]);
  });
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ShopsView } from '@/app/x-admin/(pannello)/negozi/shops-view';
import { plans } from '@/config/plans';
import { MODULES } from '@/modules/registry';
import {
  formsOf,
  linkParams,
  links,
  rowWith,
  shopRow,
  type ShopListRow,
  tableRows,
  textOf,
} from '../../../../fixtures/admin-views';

// La vista dell'elenco dei negozi, src/app/x-admin/(pannello)/negozi/shops-view.tsx (07 ADM-004; ADM-T03, note (12)
// del piano e (g) della fase test, 17/12/2026), disegnata con dati simulati. Componente senza dati propri, con le
// proprietà { shops, search, page, hasNext }: shops sono le righe di listShops già tagliate a 50 dalla pagina, search
// il testo cercato (parametro q, '' se manca), page la pagina corrente (da 1) e hasNext se esiste una pagina dopo.
// Contratto della fase test:
// - un <main> con <h1>Negozi</h1>;
// - un modulo di ricerca senza azione server (GET sulla stessa pagina) con il campo q, che mostra il testo cercato;
// - una riga di tabella (<tr>) per negozio con: il nome, collegato al dettaglio /negozi/<id>; il sottodominio; la P.IVA
//   (se c'è); lo stato in italiano (trial «In prova», active «Attivo», payment_processing «Pagamento in corso»,
//   payment_failed «Pagamento non riuscito», suspended «Sospeso», closed «Chiuso»; maiuscole libere); il nome del piano
//   da src/config/plans.ts; i nomi dei moduli attivi dal registro (src/modules/registry.ts); ultimo accesso e data di
//   creazione come gg/mm/aaaa nel fuso Europe/Rome; i dati fiscali «completi» o «incompleti»;
// - senza negozi, «Nessun negozio»;
// - i collegamenti alle pagine vicine sono /negozi con q (se c'è) e pagina: «dopo» (pagina + 1) solo con hasNext,
//   «prima» (pagina − 1, oppure senza pagina per la prima) solo da pagina 2 in poi.

const STATUS_LABELS = {
  trial: 'In prova',
  active: 'Attivo',
  payment_processing: 'Pagamento in corso',
  payment_failed: 'Pagamento non riuscito',
  suspended: 'Sospeso',
  closed: 'Chiuso',
} as const;

const BIANCHI = shopRow({
  id: '0193f000-0000-7000-8000-0000000000a2',
  name: 'Merceria Bianchi',
  subdomain: 'merceria-bianchi',
  vatNumber: null,
  status: 'trial',
  isTest: true,
  planCode: null,
  activeModules: [],
  lastActivityAt: new Date('2026-11-05T10:00:00Z'),
  createdAt: new Date('2026-11-01T09:00:00Z'),
  fiscalComplete: false,
});

function render(props: { shops: ShopListRow[]; search?: string; page?: number; hasNext?: boolean }): string {
  return renderToStaticMarkup(
    createElement(ShopsView, {
      shops: props.shops,
      search: props.search ?? '',
      page: props.page ?? 1,
      hasNext: props.hasNext ?? false,
    }),
  );
}

const moduleName = (code: string) => MODULES.find((module) => module.code === code)!.name;
const planName = (code: string) => plans.find((plan) => plan.code === code)!.name;

describe('ShopsView (src/app/x-admin/(pannello)/negozi/shops-view.tsx)', () => {
  it('ADM-004: mostra il titolo «Negozi» e una riga per negozio', () => {
    const html = render({ shops: [shopRow(), BIANCHI] });
    expect(html).toMatch(/<main[\s>][\s\S]*<h1[^>]*>Negozi<\/h1>[\s\S]*<\/main>/);
    expect(tableRows(html).filter((row) => /Ferramenta Rossi|Merceria Bianchi/.test(textOf(row)))).toHaveLength(2);
  });

  it('ADM-004: la riga di un negozio mostra nome, sottodominio, P.IVA, stato, piano, moduli attivi, ultimo accesso e data di creazione (gg/mm/aaaa a Roma) e dati fiscali completi', () => {
    const html = render({ shops: [shopRow(), BIANCHI] });
    const row = textOf(rowWith(html, 'Ferramenta Rossi'));
    expect(row).toContain('ferramenta-rossi');
    expect(row).toContain('01234567890');
    expect(row.toLowerCase()).toContain(STATUS_LABELS.active.toLowerCase());
    expect(row).toContain(planName('professionale'));
    expect(row).toContain(moduleName('cassa'));
    expect(row).toContain(moduleName('whatsapp'));
    // Ultimo accesso: 23:30 UTC del 16/12 è il 17/12 a Roma; creazione: 22:30 UTC del 31/03 è l'01/04 (ora legale).
    expect(row).toContain('17/12/2026');
    expect(row).toContain('01/04/2026');
    expect(row).not.toContain('16/12/2026');
    expect(row).not.toContain('31/03/2026');
    expect(row).toMatch(/\bcompleti\b/);
    expect(row).not.toMatch(/incompleti/);
  });

  it('ADM-004: un negozio senza P.IVA, senza piano e senza moduli attivi mostra stato, date e dati fiscali incompleti', () => {
    const html = render({ shops: [shopRow(), BIANCHI] });
    const row = textOf(rowWith(html, 'Merceria Bianchi'));
    expect(row).toContain('merceria-bianchi');
    expect(row.toLowerCase()).toContain(STATUS_LABELS.trial.toLowerCase());
    expect(row).toContain('05/11/2026');
    expect(row).toContain('01/11/2026');
    expect(row).toMatch(/\bincompleti\b/);
    for (const plan of plans) expect(row).not.toContain(plan.name);
    expect(row).not.toMatch(/\b(undefined|null|NaN)\b/);
  });

  it.each(Object.entries(STATUS_LABELS))('ADM-004: lo stato %s si scrive «%s»', (status, label) => {
    const html = render({ shops: [shopRow({ status: status as ShopListRow['status'] })] });
    expect(textOf(rowWith(html, 'Ferramenta Rossi')).toLowerCase()).toContain(label.toLowerCase());
  });

  it('ADM-004: il nome del negozio porta al suo dettaglio /negozi/<id>', () => {
    const html = render({ shops: [shopRow(), BIANCHI] });
    const hrefs = links(rowWith(html, 'Ferramenta Rossi')).map((link) => link.href);
    expect(hrefs).toContain(`/negozi/${shopRow().id}`);
    expect(links(rowWith(html, 'Merceria Bianchi')).map((link) => link.href)).toContain(`/negozi/${BIANCHI.id}`);
  });

  it('ADM-004: la ricerca è un modulo senza azione server con il campo q, che mostra il testo cercato', () => {
    const html = render({ shops: [shopRow()], search: 'rossi' });
    const search = formsOf(html).filter((form) => form.fields.includes('q'));
    expect(search).toHaveLength(1);
    expect(search[0]!.action).toBeNull();
    expect(search[0]!.values.q).toBe('rossi');
  });

  it('ADM-004: senza negozi dice «Nessun negozio»', () => {
    const html = render({ shops: [] });
    expect(textOf(html)).toContain('Nessun negozio');
  });

  it('ADM-004: a pagina 2 con una pagina dopo ci sono i collegamenti alla 3 e alla 1, con la ricerca', () => {
    const html = render({ shops: [shopRow()], search: 'rossi', page: 2, hasNext: true });
    const params = linkParams(html, '/negozi');
    const next = params.filter((p) => p.get('pagina') === '3');
    expect(next).toHaveLength(1);
    expect(next[0]!.get('q')).toBe('rossi');
    const previous = params.filter(
      (p) => p.get('pagina') === '1' || (p.get('pagina') === null && p.get('q') === 'rossi'),
    );
    expect(previous.length).toBeGreaterThanOrEqual(1);
    for (const p of previous) expect(p.get('q')).toBe('rossi');
  });

  it('ADM-004: a pagina 1 senza una pagina dopo non ci sono collegamenti ad altre pagine', () => {
    const html = render({ shops: [shopRow()], page: 1, hasNext: false });
    expect(linkParams(html, '/negozi').filter((p) => p.get('pagina') !== null)).toEqual([]);
  });

  it('ADM-004: a pagina 1 con una pagina dopo c’è solo il collegamento alla 2', () => {
    const html = render({ shops: [shopRow()], page: 1, hasNext: true });
    const pages = linkParams(html, '/negozi')
      .map((p) => p.get('pagina'))
      .filter((value) => value !== null);
    expect(pages).toEqual(['2']);
  });
});

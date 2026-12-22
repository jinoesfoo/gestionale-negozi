import { type ComponentProps, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ShopAuditView } from '@/app/x-gestione/[slug]/registro/shop-audit-view';
import {
  attributes,
  formsOf,
  linkParams,
  openTags,
  rowWith,
  selectOptions,
  textOf,
} from '../../../../fixtures/admin-views';

// La vista del registro del negozio, src/app/x-gestione/[slug]/registro/shop-audit-view.tsx (08 OPS-022; note del piano
// di OPS-T08, decisione 12), disegnata con dati simulati. Componente senza dati propri, con le proprietà { slug, rows,
// members, actions, filters, page, hasNext }: rows sono le righe del registro del negozio già tagliate a 50 dalla
// pagina ({ id, createdAt, actorType, actorUserId, actorName, actorEmail, action, objectType, objectId, before, after,
// ip }), members i membri del negozio per il filtro ({ userId, name, email }), actions le azioni presenti nel registro
// del negozio, filters i filtri correnti ({ user, action, from, to }, ognuno null se assente), page la pagina (da 1),
// hasNext se esiste una pagina dopo. Il banner di fatturazione lo mette la pagina. Contratto della fase test:
// - <h1>Registro</h1>;
// - un modulo GET (method assente o get; action assente o /n/<slug>/registro) con i soli campi visibili utente
//   (select: opzione vuota «Tutti», i membri per id con nome ed email, sistema «Sistema», amministratore
//   «Amministratore»), azione (select: opzione vuota «Tutte» e le azioni), da e a (input type="date"), con i valori
//   correnti selezionati o scritti;
// - una riga di tabella (<tr>) per riga del registro con data e ora (gg/mm/aaaa HH:MM:SS nel fuso di Roma), chi (nome ed
//   email per un utente; «Sistema» per system; «Amministratore» per admin; l'id dell'utente se nome ed email mancano,
//   cioè l'utente non esiste più), l'azione con il suo codice, l'oggetto (object_type object_id) e l'IP (vuoto se
//   NULL);
// - before e after, se almeno uno non è null, dentro un <details> come JSON (qui si confronta senza spazi, così il
//   JSON può essere compatto o indentato); nessun <details> per le righe con tutti e due null; i caratteri speciali
//   sono sostituiti (un before con <script> non diventa un marcatore);
// - senza righe «Nessuna riga»;
// - i collegamenti alle pagine vicine /n/<slug>/registro?…&pagina=N conservano i filtri (utente, azione, da, a); a
//   pagina 1 nessun collegamento alla precedente, con hasNext falso nessuno alla successiva;
// - mai «undefined» o «NaN» nell'HTML, né «null» fuori dal JSON di before e after.
// Il tipo delle proprietà si ricava dal componente: nessun nome di tipo è fissato qui. In fase test il modulo non
// esiste: il file fallisce al caricamento.

type Props = ComponentProps<typeof ShopAuditView>;
type AuditRow = Props['rows'][number];

const SLUG = 'bottega-rossi';
const PATH = `/n/${SLUG}/registro`;

const ANNA = { userId: 'utente-anna-0001', name: 'Anna Rossi', email: 'anna@esempio.test' };
const BRUNO = { userId: 'utente-bruno-0002', name: 'Bruno Verdi', email: 'bruno@esempio.test' };
const MEMBERS = [ANNA, BRUNO];
const ACTIONS = ['member_invited', 'billing_state_changed', 'shop_closed_by_admin', 'export_requested'];

function auditRow(overrides: Partial<AuditRow> & Pick<AuditRow, 'id' | 'objectId'>): AuditRow {
  return {
    createdAt: new Date('2026-12-01T09:00:00Z'),
    actorType: 'user',
    actorUserId: ANNA.userId,
    actorName: ANNA.name,
    actorEmail: ANNA.email,
    action: 'member_invited',
    objectType: 'invitation',
    before: null,
    after: null,
    ip: null,
    ...overrides,
  };
}

const USER_ROW = auditRow({
  id: 'riga-0001',
  // 08:05:09 UTC del 15/07 sono le 10:05:09 a Roma (ora legale, UTC+2).
  createdAt: new Date('2026-07-15T08:05:09Z'),
  objectId: 'oggetto-0001',
  after: { email: 'nuovo@esempio.test', role: 'cashier' },
  ip: '203.0.113.7',
});
const SYSTEM_ROW = auditRow({
  id: 'riga-0002',
  // 23:30:45 UTC del 20/12 è il 21/12 alle 00:30:45 a Roma (ora solare, UTC+1).
  createdAt: new Date('2026-12-20T23:30:45Z'),
  actorType: 'system',
  actorUserId: null,
  actorName: null,
  actorEmail: null,
  action: 'billing_state_changed',
  objectType: 'shop',
  objectId: 'oggetto-0002',
  before: { status: 'trial' },
  after: { status: 'active' },
});
const ADMIN_ROW = auditRow({
  id: 'riga-0003',
  createdAt: new Date('2026-12-02T10:00:00Z'),
  actorType: 'admin',
  actorUserId: 'amministratore-0009',
  actorName: null,
  actorEmail: null,
  action: 'shop_closed_by_admin',
  objectType: 'shop',
  objectId: 'oggetto-0003',
  ip: '198.51.100.9',
});
const FORMER_ROW = auditRow({
  id: 'riga-0004',
  createdAt: new Date('2026-12-03T11:00:00Z'),
  actorUserId: 'utente-cancellato-0123',
  actorName: null,
  actorEmail: null,
  action: 'export_requested',
  objectType: 'export',
  objectId: 'oggetto-0004',
});
const SCRIPT_ROW = auditRow({
  id: 'riga-0005',
  createdAt: new Date('2026-12-04T12:00:00Z'),
  action: 'member_role_changed',
  objectType: 'membership',
  objectId: 'oggetto-0005',
  before: { nota: '<script>alert("x")</script> & <b>grassetto</b>' },
  after: null,
});

const ROWS = [USER_ROW, SYSTEM_ROW, ADMIN_ROW, FORMER_ROW, SCRIPT_ROW];

const NO_FILTERS = { user: null, action: null, from: null, to: null };
const FILTERS = { user: ANNA.userId, action: 'member_invited', from: '2026-12-01', to: '2026-12-20' };

function render(props: Partial<Props> = {}): string {
  return renderToStaticMarkup(
    createElement(ShopAuditView, {
      slug: props.slug ?? SLUG,
      rows: props.rows ?? ROWS,
      members: props.members ?? MEMBERS,
      actions: props.actions ?? ACTIONS,
      filters: props.filters ?? NO_FILTERS,
      page: props.page ?? 1,
      hasNext: props.hasNext ?? false,
    }),
  );
}

/** Il modulo dei filtri: l'unico con il campo utente. */
function filterForm(html: string) {
  const forms = formsOf(html).filter((form) => form.fields.includes('utente'));
  expect(forms).toHaveLength(1);
  return forms[0]!;
}

/** I <details> del pezzo di HTML. */
function detailsOf(fragment: string): string[] {
  return [...fragment.matchAll(/<details\b[^>]*>[\s\S]*?<\/details>/g)].map(([details]) => details);
}

/** Il testo senza spazi: il JSON si confronta così, compatto o indentato. */
const compact = (value: string) => value.replace(/\s+/g, '');

describe('ShopAuditView (src/app/x-gestione/[slug]/registro/shop-audit-view.tsx)', () => {
  it('OPS-022: mostra il titolo «Registro» e una riga per riga del registro', () => {
    const html = render();
    expect(html).toMatch(/<h1[^>]*>Registro<\/h1>/);
    for (const row of ROWS) expect(() => rowWith(html, row.objectId!), row.id).not.toThrow();
  });

  it('OPS-022: il filtro è un modulo GET con i soli campi utente, azione, da e a', () => {
    const form = filterForm(render());
    const open = attributes(/^<form\b[^>]*>/.exec(form.html)![0]);
    expect([undefined, 'get']).toContain(open.method?.toLowerCase());
    expect([undefined, PATH]).toContain(open.action);
    expect([...form.fields].sort()).toEqual(['a', 'azione', 'da', 'utente']);
    for (const name of ['da', 'a']) {
      const input = openTags(form.html, 'input').find((tag) => attributes(tag).name === name);
      expect(input, name).toBeDefined();
      expect(attributes(input!).type, name).toBe('date');
    }
  });

  it('OPS-022: il filtro per utente offre «Tutti», i membri con nome ed email, «Sistema» e «Amministratore»', () => {
    const options = selectOptions(filterForm(render()).html, 'utente');
    expect(options.map((option) => option.value).sort()).toEqual(
      ['', ANNA.userId, BRUNO.userId, 'sistema', 'amministratore'].sort(),
    );
    const byValue = new Map(options.map((option) => [option.value, option.text]));
    expect(byValue.get('')).toBe('Tutti');
    expect(byValue.get('sistema')).toBe('Sistema');
    expect(byValue.get('amministratore')).toBe('Amministratore');
    for (const member of MEMBERS) {
      expect(byValue.get(member.userId), member.name).toContain(member.name);
      expect(byValue.get(member.userId), member.name).toContain(member.email);
    }
  });

  it('OPS-022: il filtro per azione offre «Tutte» e le azioni del registro del negozio, con il loro codice', () => {
    const options = selectOptions(filterForm(render()).html, 'azione');
    expect(options.map((option) => option.value).sort()).toEqual(['', ...ACTIONS].sort());
    expect(options.find((option) => option.value === '')?.text).toBe('Tutte');
    for (const action of ACTIONS) expect(options.find((option) => option.value === action)?.text).toContain(action);
  });

  it('OPS-022: i filtri correnti sono selezionati e scritti nei campi', () => {
    const form = filterForm(render({ filters: FILTERS }));
    const selected = (name: string) =>
      selectOptions(form.html, name)
        .filter((option) => option.selected)
        .map((option) => option.value);
    expect(selected('utente')).toEqual([ANNA.userId]);
    expect(selected('azione')).toEqual(['member_invited']);
    expect(form.values.da).toBe('2026-12-01');
    expect(form.values.a).toBe('2026-12-20');
  });

  it.each([
    ['sistema', 'sistema'],
    ['amministratore', 'amministratore'],
  ])('OPS-022: il filtro utente=%s seleziona l’opzione %s', (user, value) => {
    const form = filterForm(render({ filters: { ...NO_FILTERS, user } }));
    const selected = selectOptions(form.html, 'utente').filter((option) => option.selected);
    expect(selected.map((option) => option.value)).toEqual([value]);
  });

  it('OPS-022: la riga di un utente ha data e ora con i secondi (gg/mm/aaaa HH:MM:SS, ora legale di Roma), nome ed email, il codice dell’azione, l’oggetto e l’IP', () => {
    const text = textOf(rowWith(render(), 'oggetto-0001'));
    expect(text).toContain('15/07/2026 10:05:09');
    expect(text).toContain(ANNA.name);
    expect(text).toContain(ANNA.email);
    expect(text).toContain('member_invited');
    expect(text).toContain('invitation oggetto-0001');
    expect(text).toContain('203.0.113.7');
  });

  it('OPS-022: una riga di sistema dice «Sistema», con la data dell’ora solare di Roma e senza IP', () => {
    const text = textOf(rowWith(render(), 'oggetto-0002'));
    expect(text).toContain('21/12/2026 00:30:45');
    expect(text).toContain('Sistema');
    expect(text).toContain('billing_state_changed');
    expect(text).toContain('shop oggetto-0002');
    expect(text).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });

  it('OPS-022: una riga di un amministratore dice «Amministratore»', () => {
    const text = textOf(rowWith(render(), 'oggetto-0003'));
    expect(text).toContain('Amministratore');
    expect(text).toContain('shop_closed_by_admin');
    expect(text).toContain('198.51.100.9');
  });

  it('OPS-022: la riga di un utente che non esiste più (senza nome né email) mostra il suo id', () => {
    const text = textOf(rowWith(render(), 'oggetto-0004'));
    expect(text).toContain('utente-cancellato-0123');
    expect(text).toContain('export_requested');
  });

  it('OPS-022: before e after stanno in un <details> come JSON solo nelle righe dove almeno uno non è null', () => {
    const html = render();
    const all = detailsOf(html);
    expect(all).toHaveLength(3);
    const texts = all.map((details) => compact(textOf(details)));
    // La riga dell'invito ha solo after, quella di sistema tutti e due, quella con lo script solo before.
    expect(texts.filter((text) => text.includes(compact(JSON.stringify(USER_ROW.after))))).toHaveLength(1);
    const system = texts.filter((text) => text.includes(compact(JSON.stringify(SYSTEM_ROW.before))));
    expect(system).toHaveLength(1);
    expect(system[0]).toContain(compact(JSON.stringify(SYSTEM_ROW.after)));
    expect(texts.filter((text) => text.includes(compact(JSON.stringify(SCRIPT_ROW.before))))).toHaveLength(1);
    // Nessun <details> per le righe dell'amministratore e dell'utente cancellato.
    expect(detailsOf(rowWith(html, 'oggetto-0003'))).toEqual([]);
    expect(detailsOf(rowWith(html, 'oggetto-0004'))).toEqual([]);
  });

  it('OPS-022: i caratteri speciali di before e after sono sostituiti: un <script> resta testo', () => {
    const html = render({ rows: [SCRIPT_ROW] });
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<b>grassetto/);
    expect(html).toContain('&lt;script&gt;');
    const [details] = detailsOf(html);
    expect(compact(textOf(details!))).toContain(compact(JSON.stringify(SCRIPT_ROW.before)));
  });

  it('OPS-022: senza righe dice «Nessuna riga»', () => {
    expect(textOf(render({ rows: [] }))).toContain('Nessuna riga');
  });

  it('OPS-022: a pagina 2 con una pagina dopo ci sono i collegamenti alla 3 e alla 1, che conservano tutti i filtri', () => {
    const html = render({ filters: FILTERS, page: 2, hasNext: true });
    const params = linkParams(html, PATH);
    const keepsFilters = (p: URLSearchParams) =>
      p.get('utente') === FILTERS.user &&
      p.get('azione') === FILTERS.action &&
      p.get('da') === FILTERS.from &&
      p.get('a') === FILTERS.to;
    const next = params.filter((p) => p.get('pagina') === '3');
    expect(next).toHaveLength(1);
    expect(keepsFilters(next[0]!)).toBe(true);
    // La pagina 1 si può scrivere con pagina=1 o senza il parametro.
    expect(params.some((p) => (p.get('pagina') === '1' || p.get('pagina') === null) && keepsFilters(p))).toBe(true);
  });

  it('OPS-022: con il filtro «sistema» il collegamento alla pagina dopo porta utente=sistema', () => {
    const html = render({ filters: { ...NO_FILTERS, user: 'sistema' }, page: 1, hasNext: true });
    const next = linkParams(html, PATH).filter((p) => p.get('pagina') === '2');
    expect(next).toHaveLength(1);
    expect(next[0]!.get('utente')).toBe('sistema');
  });

  it('OPS-022: a pagina 1 senza una pagina dopo non ci sono collegamenti ad altre pagine', () => {
    const html = render({ filters: FILTERS, page: 1, hasNext: false });
    expect(linkParams(html, PATH).filter((p) => p.get('pagina') !== null)).toEqual([]);
  });

  it('OPS-022: a pagina 1 con una pagina dopo c’è solo il collegamento alla 2', () => {
    const html = render({ page: 1, hasNext: true });
    expect(
      linkParams(html, PATH)
        .map((p) => p.get('pagina'))
        .filter((page) => page !== null),
    ).toEqual(['2']);
  });

  it('OPS-022: a pagina 3 senza una pagina dopo c’è solo il collegamento alla 2', () => {
    const html = render({ page: 3, hasNext: false });
    expect(
      linkParams(html, PATH)
        .map((p) => p.get('pagina'))
        .filter((page) => page !== null),
    ).toEqual(['2']);
  });

  it('OPS-022: nell’HTML non compaiono «undefined» o «NaN», né «null» fuori dal JSON di before e after, con valori mancanti, filtri vuoti e pieni e tutte e due le pagine vicine', () => {
    for (const filters of [NO_FILTERS, FILTERS]) {
      const html = render({ filters, page: 2, hasNext: true });
      expect(html).not.toMatch(/\bundefined\b/);
      expect(html).not.toMatch(/\bNaN\b/);
      expect(html.replace(/<details\b[^>]*>[\s\S]*?<\/details>/g, '')).not.toMatch(/\bnull\b/);
    }
  });
});

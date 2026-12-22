import { type ComponentProps, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PlatformAuditView } from '@/app/x-admin/(pannello)/registro/platform-audit-view';
import { attributes, formsOf, linkParams, openTags, rowWith, textOf } from '../../../../fixtures/admin-views';

// La vista del registro di piattaforma del pannello, src/app/x-admin/(pannello)/registro/platform-audit-view.tsx (08
// OPS-022, che rimanda al pannello le righe con shop_id NULL, e OPS-020; 07 §Letture; note del piano di OPS-T08,
// decisione 13), disegnata con dati simulati (la voce «Registro» del menu la prova panel-menu.test.ts). Componente
// senza dati propri, con le proprietà { rows, filters, page, hasNext }: rows sono le righe di admin_platform_audit già
// tagliate a 50 dalla pagina ({ id, createdAt, actorType, actorUserId, actorEmail, action, objectType, objectId, before,
// after, ip, userAgent }), filters i filtri correnti ({ action, user, from, to }, ognuno null se assente), page la
// pagina (da 1), hasNext se esiste una pagina dopo. Contratto della fase test:
// - un <main> con <h1>Registro</h1>;
// - un modulo GET (method assente o get; action assente o /registro) con i soli campi visibili azione e utente (input
//   di testo: l'utente per id o email) e da e a (input type="date"), con i valori correnti scritti;
// - una riga di tabella (<tr>) per riga con data e ora (gg/mm/aaaa HH:MM:SS nel fuso di Roma), chi (l'email, oppure
//   l'id se l'email manca, cioè l'utente non esiste più; «Sistema» per system; «Amministratore» per admin senza email),
//   l'azione con il suo codice, l'oggetto (object_type object_id) e l'IP (vuoto se NULL); before e after, se almeno
//   uno non è null, dentro un <details> come JSON (confrontato senza spazi); i caratteri speciali sostituiti;
// - senza righe «Nessuna riga»;
// - i collegamenti alle pagine vicine /registro?…&pagina=N conservano i filtri (azione, utente, da, a);
// - mai «undefined» o «NaN» nell'HTML, né «null» fuori dal JSON di before e after.
// Il tipo delle proprietà si ricava dal componente: nessun nome di tipo è fissato qui. In fase test la vista non
// esiste: il file fallisce al caricamento.

type Props = ComponentProps<typeof PlatformAuditView>;
type AuditRow = Props['rows'][number];

const PATH = '/registro';

function auditRow(overrides: Partial<AuditRow> & Pick<AuditRow, 'id' | 'objectId'>): AuditRow {
  return {
    createdAt: new Date('2026-12-01T09:00:00Z'),
    actorType: 'user',
    actorUserId: 'utente-anna-0001',
    actorEmail: 'anna@esempio.test',
    action: 'password_reset',
    objectType: 'user',
    before: null,
    after: null,
    ip: null,
    userAgent: null,
    ...overrides,
  };
}

const USER_ROW = auditRow({
  id: 'riga-0001',
  // 08:05:09 UTC del 15/07 sono le 10:05:09 a Roma (ora legale, UTC+2).
  createdAt: new Date('2026-07-15T08:05:09Z'),
  objectId: 'oggetto-0001',
  ip: '203.0.113.7',
  userAgent: 'Mozilla/5.0 (prova)',
});
const SYSTEM_ROW = auditRow({
  id: 'riga-0002',
  // 23:30:45 UTC del 20/12 è il 21/12 alle 00:30:45 a Roma (ora solare, UTC+1).
  createdAt: new Date('2026-12-20T23:30:45Z'),
  actorType: 'system',
  actorUserId: null,
  actorEmail: null,
  action: 'email_suppressed',
  objectType: 'email',
  objectId: 'oggetto-0002',
  before: { soppressa: false },
  after: { soppressa: true },
});
const ADMIN_WITH_EMAIL = auditRow({
  id: 'riga-0003',
  createdAt: new Date('2026-12-02T10:00:00Z'),
  actorType: 'admin',
  actorUserId: 'amministratore-0009',
  actorEmail: 'admin@esempio.test',
  action: 'two_factor_reset',
  objectType: 'user',
  objectId: 'oggetto-0003',
  ip: '198.51.100.9',
});
const ADMIN_WITHOUT_EMAIL = auditRow({
  id: 'riga-0004',
  createdAt: new Date('2026-12-03T11:00:00Z'),
  actorType: 'admin',
  actorUserId: null,
  actorEmail: null,
  action: 'admin_granted',
  objectType: 'user',
  objectId: 'oggetto-0004',
});
const FORMER_ROW = auditRow({
  id: 'riga-0005',
  createdAt: new Date('2026-12-04T12:00:00Z'),
  actorUserId: 'utente-cancellato-0123',
  actorEmail: null,
  action: 'pwned_check_skipped',
  objectId: 'oggetto-0005',
});
const SCRIPT_ROW = auditRow({
  id: 'riga-0006',
  createdAt: new Date('2026-12-05T13:00:00Z'),
  action: 'new_device_login',
  objectType: 'session',
  objectId: 'oggetto-0006',
  before: null,
  after: { browser: '<script>alert("x")</script> & <b>grassetto</b>' },
});

const ROWS = [USER_ROW, SYSTEM_ROW, ADMIN_WITH_EMAIL, ADMIN_WITHOUT_EMAIL, FORMER_ROW, SCRIPT_ROW];

const NO_FILTERS = { action: null, user: null, from: null, to: null };
const FILTERS = { action: 'password_reset', user: 'anna@esempio.test', from: '2026-12-01', to: '2026-12-20' };

function render(props: Partial<Props> = {}): string {
  return renderToStaticMarkup(
    createElement(PlatformAuditView, {
      rows: props.rows ?? ROWS,
      filters: props.filters ?? NO_FILTERS,
      page: props.page ?? 1,
      hasNext: props.hasNext ?? false,
    }),
  );
}

/** Il modulo dei filtri: l'unico con il campo azione. */
function filterForm(html: string) {
  const forms = formsOf(html).filter((form) => form.fields.includes('azione'));
  expect(forms).toHaveLength(1);
  return forms[0]!;
}

function detailsOf(fragment: string): string[] {
  return [...fragment.matchAll(/<details\b[^>]*>[\s\S]*?<\/details>/g)].map(([details]) => details);
}

const compact = (value: string) => value.replace(/\s+/g, '');

describe('PlatformAuditView (src/app/x-admin/(pannello)/registro/platform-audit-view.tsx)', () => {
  it('OPS-022: mostra un <main> con il titolo «Registro» e una riga per riga del registro di piattaforma', () => {
    const html = render();
    expect(html).toMatch(/<main[\s>][\s\S]*<h1[^>]*>Registro<\/h1>[\s\S]*<\/main>/);
    for (const row of ROWS) expect(() => rowWith(html, row.objectId!), row.id).not.toThrow();
  });

  it('OPS-022: il filtro è un modulo GET con i soli campi azione e utente (testo) e da e a (date), con i valori correnti', () => {
    const form = filterForm(render({ filters: FILTERS }));
    const open = attributes(/^<form\b[^>]*>/.exec(form.html)![0]);
    expect([undefined, 'get']).toContain(open.method?.toLowerCase());
    expect([undefined, PATH]).toContain(open.action);
    expect([...form.fields].sort()).toEqual(['a', 'azione', 'da', 'utente']);
    const typeOf = (name: string) => {
      const input = openTags(form.html, 'input').find((tag) => attributes(tag).name === name);
      expect(input, name).toBeDefined();
      return attributes(input!).type;
    };
    expect([undefined, 'text']).toContain(typeOf('azione'));
    expect([undefined, 'text']).toContain(typeOf('utente'));
    expect(typeOf('da')).toBe('date');
    expect(typeOf('a')).toBe('date');
    expect(form.values).toEqual({
      azione: 'password_reset',
      utente: 'anna@esempio.test',
      da: '2026-12-01',
      a: '2026-12-20',
    });
  });

  it('OPS-022: la riga di un utente ha data e ora con i secondi (ora legale di Roma), l’email, il codice dell’azione, l’oggetto e l’IP', () => {
    const text = textOf(rowWith(render(), 'oggetto-0001'));
    expect(text).toContain('15/07/2026 10:05:09');
    expect(text).toContain('anna@esempio.test');
    expect(text).toContain('password_reset');
    expect(text).toContain('user oggetto-0001');
    expect(text).toContain('203.0.113.7');
  });

  it('OPS-022: una riga di sistema dice «Sistema», con la data dell’ora solare di Roma e senza IP', () => {
    const text = textOf(rowWith(render(), 'oggetto-0002'));
    expect(text).toContain('21/12/2026 00:30:45');
    expect(text).toContain('Sistema');
    expect(text).toContain('email_suppressed');
    expect(text).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });

  it('OPS-022: la riga di un amministratore mostra la sua email; senza email dice «Amministratore»', () => {
    const html = render();
    const withEmail = textOf(rowWith(html, 'oggetto-0003'));
    expect(withEmail).toContain('admin@esempio.test');
    expect(withEmail).toContain('two_factor_reset');
    expect(withEmail).toContain('198.51.100.9');
    expect(textOf(rowWith(html, 'oggetto-0004'))).toContain('Amministratore');
  });

  it('OPS-022: la riga di un utente che non esiste più (senza email) mostra il suo id', () => {
    const text = textOf(rowWith(render(), 'oggetto-0005'));
    expect(text).toContain('utente-cancellato-0123');
    expect(text).toContain('pwned_check_skipped');
  });

  it('OPS-022: before e after stanno in un <details> come JSON solo nelle righe dove almeno uno non è null', () => {
    const html = render();
    const texts = detailsOf(html).map((details) => compact(textOf(details)));
    expect(texts).toHaveLength(2);
    const system = texts.filter((text) => text.includes(compact(JSON.stringify(SYSTEM_ROW.before))));
    expect(system).toHaveLength(1);
    expect(system[0]).toContain(compact(JSON.stringify(SYSTEM_ROW.after)));
    expect(texts.filter((text) => text.includes(compact(JSON.stringify(SCRIPT_ROW.after))))).toHaveLength(1);
    for (const objectId of ['oggetto-0001', 'oggetto-0003', 'oggetto-0004', 'oggetto-0005']) {
      expect(detailsOf(rowWith(html, objectId)), objectId).toEqual([]);
    }
  });

  it('OPS-022: i caratteri speciali di before e after sono sostituiti: un <script> resta testo', () => {
    const html = render({ rows: [SCRIPT_ROW] });
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<b>grassetto/);
    expect(html).toContain('&lt;script&gt;');
    const [details] = detailsOf(html);
    expect(compact(textOf(details!))).toContain(compact(JSON.stringify(SCRIPT_ROW.after)));
  });

  it('OPS-022: senza righe dice «Nessuna riga»', () => {
    expect(textOf(render({ rows: [] }))).toContain('Nessuna riga');
  });

  it('OPS-022: a pagina 2 con una pagina dopo ci sono i collegamenti alla 3 e alla 1, che conservano tutti i filtri', () => {
    const html = render({ filters: FILTERS, page: 2, hasNext: true });
    const params = linkParams(html, PATH);
    const keepsFilters = (p: URLSearchParams) =>
      p.get('azione') === FILTERS.action &&
      p.get('utente') === FILTERS.user &&
      p.get('da') === FILTERS.from &&
      p.get('a') === FILTERS.to;
    const next = params.filter((p) => p.get('pagina') === '3');
    expect(next).toHaveLength(1);
    expect(keepsFilters(next[0]!)).toBe(true);
    // La pagina 1 si può scrivere con pagina=1 o senza il parametro.
    expect(params.some((p) => (p.get('pagina') === '1' || p.get('pagina') === null) && keepsFilters(p))).toBe(true);
  });

  it('OPS-022: a pagina 1 senza una pagina dopo non ci sono collegamenti ad altre pagine; con una pagina dopo solo alla 2', () => {
    expect(
      linkParams(render({ filters: FILTERS, page: 1, hasNext: false }), PATH).filter((p) => p.get('pagina') !== null),
    ).toEqual([]);
    expect(
      linkParams(render({ page: 1, hasNext: true }), PATH)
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

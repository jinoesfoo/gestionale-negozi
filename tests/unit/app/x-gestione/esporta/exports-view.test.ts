import { type ComponentProps, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ExportsView } from '@/app/x-gestione/[slug]/esporta/exports-view';
import { attributes, formsOf, links, openTags, roleTexts, rowWith, textOf } from '../../../../fixtures/admin-views';

// La vista della pagina Esportazione dei dati del negozio, src/app/x-gestione/[slug]/esporta/exports-view.tsx (08
// OPS-030, OPS-031 e §Esportazione; note del piano di OPS-T08, decisioni 4 e 5), disegnata con dati simulati.
// Componente senza dati propri, con le proprietà { slug, exports, notice, now, purgeAt } (purgeAt dal piano rivisto
// dopo la prima revisione, R2: l'istante della cancellazione di un negozio chiuso, o null): exports sono le esportazioni del
// negozio dalla più recente ({ id, status, createdAt, sizeBytes, expiresAt }), notice l'esito della richiesta
// ('richiesta', 'in-corso' oppure null), now l'istante della pagina. Il banner di fatturazione lo mette la pagina, non
// la vista. Contratto della fase test:
// - <h1>Esportazione dei dati</h1> e un paragrafo che dice che cosa contiene (tabelle in CSV e JSON, membri, file) e
//   per quanti giorni resta scaricabile (7 giorni);
// - se nessuna esportazione è queued o running, un modulo <form method="post" action="/n/<slug>/api/exports"> con il
//   solo <button type="submit">Richiedi l'esportazione</button>, senza nessun campo (funziona senza JavaScript); se una
//   lo è, nessun modulo e la frase «Un'esportazione è in preparazione: riceverai un'email quando è pronta.»;
// - una riga di tabella (<tr>) per esportazione con la data della richiesta (gg/mm/aaaa HH:MM nel fuso di Roma), lo
//   stato in italiano (queued «In coda», running «In preparazione», ready «Pronta», failed «Non riuscita», expired
//   «Scaduta»), per le ready la dimensione in MB con una cifra decimale e la virgola (1 234 567 byte: «1,2 MB») e la
//   scadenza (gg/mm/aaaa HH:MM), e il collegamento «Scarica» verso /n/<slug>/api/exports/<id>/download solo per le
//   ready con expiresAt dopo now (un collegamento, non un modulo né un fetch: la CSP di OPS-T09 non lo ferma);
// - senza esportazioni «Nessuna esportazione»;
// - notice 'richiesta': un elemento role="status" con «Esportazione richiesta: riceverai un'email quando è pronta.»;
//   'in-corso': role="status" con «C'è già un'esportazione in preparazione.»; null: nessuno dei due messaggi;
// - mai «undefined», «null» o «NaN» nell'HTML.
// Il tipo delle proprietà si ricava dal componente: nessun nome di tipo è fissato qui. In fase test il modulo non
// esiste: il file fallisce al caricamento.

type Props = ComponentProps<typeof ExportsView>;
type ExportItem = Props['exports'][number];

const SLUG = 'bottega-rossi';
// 21/12/2026 11:00 a Roma (ora solare, UTC+1).
const NOW = new Date('2026-12-21T10:00:00Z');
/** Le 3:00 di Roma del 24/12/2026 (ora solare, UTC+1): purgeAt di un negozio chiuso (R2 del piano rivisto). */
const PURGE_AT = new Date('2026-12-24T02:00:00Z');

const READY: ExportItem = {
  id: '0193f000-0000-7000-8000-00000000e001',
  status: 'ready',
  // 23:30 UTC del 20/12 è il 21/12 alle 00:30 a Roma (ora solare).
  createdAt: new Date('2026-12-20T23:30:00Z'),
  sizeBytes: 1_234_567,
  expiresAt: new Date('2026-12-27T23:30:00Z'),
};
const READY_EXPIRED: ExportItem = {
  id: '0193f000-0000-7000-8000-00000000e002',
  status: 'ready',
  // 08:05 UTC del 15/07 sono le 10:05 a Roma (ora legale, UTC+2).
  createdAt: new Date('2026-07-15T08:05:00Z'),
  sizeBytes: 2_500_000,
  expiresAt: new Date('2026-07-22T08:05:00Z'),
};
const READY_AT_NOW: ExportItem = {
  id: '0193f000-0000-7000-8000-00000000e003',
  status: 'ready',
  createdAt: new Date('2026-12-14T10:00:00Z'),
  sizeBytes: 3_000_000,
  expiresAt: NOW,
};
const FAILED: ExportItem = {
  id: '0193f000-0000-7000-8000-00000000e004',
  status: 'failed',
  createdAt: new Date('2026-12-10T16:45:00Z'),
  sizeBytes: null,
  expiresAt: null,
};
const EXPIRED: ExportItem = {
  id: '0193f000-0000-7000-8000-00000000e005',
  status: 'expired',
  createdAt: new Date('2026-11-02T09:15:00Z'),
  sizeBytes: 4_000_000,
  expiresAt: new Date('2026-11-09T09:15:00Z'),
};
const QUEUED: ExportItem = {
  id: '0193f000-0000-7000-8000-00000000e006',
  status: 'queued',
  createdAt: new Date('2026-12-21T09:58:00Z'),
  sizeBytes: null,
  expiresAt: null,
};
const RUNNING: ExportItem = { ...QUEUED, id: '0193f000-0000-7000-8000-00000000e007', status: 'running' };

/** Le esportazioni concluse, senza nessuna in corso. */
const DONE = [READY, READY_AT_NOW, FAILED, EXPIRED, READY_EXPIRED];

const REQUESTED = "Esportazione richiesta: riceverai un'email quando è pronta.";
const ALREADY_RUNNING = "C'è già un'esportazione in preparazione.";
const PREPARING = "Un'esportazione è in preparazione: riceverai un'email quando è pronta.";

function render(props: Partial<Props> = {}): string {
  return renderToStaticMarkup(
    createElement(ExportsView, {
      slug: props.slug ?? SLUG,
      exports: props.exports ?? DONE,
      notice: props.notice ?? null,
      now: props.now ?? NOW,
      purgeAt: props.purgeAt ?? null,
    }),
  );
}

const downloadHref = (id: string) => `/n/${SLUG}/api/exports/${id}/download`;

/** I moduli verso la route della richiesta. */
function requestForms(html: string) {
  return formsOf(html).filter(
    (form) => attributes(/^<form\b[^>]*>/.exec(form.html)![0]).action === `/n/${SLUG}/api/exports`,
  );
}

describe('ExportsView (src/app/x-gestione/[slug]/esporta/exports-view.tsx)', () => {
  it('OPS-030: mostra il titolo «Esportazione dei dati» e dice che cosa contiene (tabelle CSV e JSON, membri, file) e che resta 7 giorni', () => {
    const html = render();
    expect(html).toMatch(/<h1[^>]*>Esportazione dei dati<\/h1>/);
    const paragraphs = [...html.matchAll(/<p\b[^>]*>[\s\S]*?<\/p>/g)].map(([p]) => textOf(p)).join(' ');
    expect(paragraphs).toContain('CSV');
    expect(paragraphs).toContain('JSON');
    expect(paragraphs.toLowerCase()).toContain('membri');
    expect(paragraphs.toLowerCase()).toContain('file');
    expect(paragraphs).toContain('7 giorni');
  });

  it('OPS-030: senza esportazioni in corso c’è il modulo POST verso /n/<slug>/api/exports con il solo pulsante «Richiedi l’esportazione», senza campi', () => {
    const html = render();
    const forms = requestForms(html);
    expect(forms).toHaveLength(1);
    const form = forms[0]!;
    expect(attributes(/^<form\b[^>]*>/.exec(form.html)![0]).method?.toLowerCase()).toBe('post');
    expect(form.fields).toEqual([]);
    expect(form.hidden).toEqual({});
    expect(openTags(form.html, 'input')).toEqual([]);
    expect(openTags(form.html, 'select')).toEqual([]);
    expect(openTags(form.html, 'textarea')).toEqual([]);
    const buttons = [...form.html.matchAll(/(<button\b[^>]*>)([\s\S]*?)<\/button>/g)];
    expect(buttons).toHaveLength(1);
    expect(attributes(buttons[0]![1]!).type).toBe('submit');
    expect(textOf(buttons[0]![2]!)).toBe("Richiedi l'esportazione");
    expect(formsOf(html)).toHaveLength(1);
    expect(textOf(html)).not.toContain(PREPARING);
  });

  it.each([
    ['queued', QUEUED],
    ['running', RUNNING],
  ])(
    'OPS-030: con un’esportazione %s non c’è il modulo e c’è la frase «Un’esportazione è in preparazione: …»',
    (_status, active) => {
      const html = render({ exports: [active, ...DONE] });
      expect(formsOf(html)).toEqual([]);
      expect(html).not.toMatch(/<button\b/);
      expect(textOf(html)).toContain(PREPARING);
    },
  );

  it.each([
    ['queued', '21/12/2026 10:58', 'In coda', QUEUED],
    ['running', '21/12/2026 10:58', 'In preparazione', RUNNING],
    ['failed', '10/12/2026 17:45', 'Non riuscita', FAILED],
    ['expired', '02/11/2026 10:15', 'Scaduta', EXPIRED],
    ['ready', '21/12/2026 00:30', 'Pronta', READY],
  ])('OPS-030: lo stato %s (richiesta del %s) si scrive «%s»', (_status, created, label, item) => {
    expect(textOf(rowWith(render({ exports: [item] }), created))).toContain(label);
  });

  it('OPS-030: la riga di un’esportazione pronta ha la data della richiesta e la scadenza (gg/mm/aaaa HH:MM di Roma, ora solare), la dimensione «1,2 MB» e «Scarica»', () => {
    const html = render();
    const row = rowWith(html, '21/12/2026 00:30');
    const text = textOf(row);
    expect(text).toContain('Pronta');
    expect(text).toContain('1,2 MB');
    expect(text).toContain('28/12/2026 00:30');
    expect(links(row)).toEqual([{ href: downloadHref(READY.id), text: 'Scarica' }]);
  });

  it('OPS-030: la data della richiesta segue l’ora legale di Roma (08:05 UTC di luglio sono le 10:05)', () => {
    const html = render();
    const text = textOf(rowWith(html, '15/07/2026 10:05'));
    expect(text).toContain('22/07/2026 10:05');
  });

  it('OPS-031: «Scarica» c’è solo per le esportazioni pronte non ancora scadute (expiresAt dopo now)', () => {
    const html = render({ exports: [READY, READY_AT_NOW, READY_EXPIRED, FAILED, EXPIRED, QUEUED] });
    const downloads = links(html).filter((link) => link.text === 'Scarica');
    expect(downloads).toEqual([{ href: downloadHref(READY.id), text: 'Scarica' }]);
    for (const item of [READY_AT_NOW, READY_EXPIRED, FAILED, EXPIRED, QUEUED]) {
      expect(html, item.status).not.toContain(downloadHref(item.id));
    }
    expect(links(rowWith(html, '14/12/2026 11:00'))).toEqual([]);
    expect(links(rowWith(html, '15/07/2026 10:05'))).toEqual([]);
  });

  it('OPS-031: con now oltre la scadenza anche l’esportazione pronta non ha più «Scarica»', () => {
    const html = render({ exports: [READY], now: new Date('2026-12-28T00:00:00Z') });
    expect(links(html).filter((link) => link.text === 'Scarica')).toEqual([]);
    expect(html).not.toContain(downloadHref(READY.id));
  });

  it('OPS-030: le righe non pronte non hanno né dimensione né collegamenti', () => {
    const html = render({ exports: [FAILED, QUEUED] });
    for (const needle of ['10/12/2026 17:45', '21/12/2026 10:58']) {
      const row = rowWith(html, needle);
      expect(textOf(row), needle).not.toContain('MB');
      expect(links(row), needle).toEqual([]);
    }
  });

  it('OPS-030: senza esportazioni dice «Nessuna esportazione» e offre il modulo della richiesta', () => {
    const html = render({ exports: [] });
    expect(textOf(html)).toContain('Nessuna esportazione');
    expect(requestForms(html)).toHaveLength(1);
  });

  it('OPS-030: notice «richiesta» mostra in un role="status" «Esportazione richiesta: riceverai un’email quando è pronta.»', () => {
    const html = render({ exports: [QUEUED, ...DONE], notice: 'richiesta' });
    expect(roleTexts(html, 'status')).toContain(REQUESTED);
    expect(textOf(html)).not.toContain(ALREADY_RUNNING);
  });

  it('OPS-030: notice «in-corso» mostra in un role="status" «C’è già un’esportazione in preparazione.»', () => {
    const html = render({ exports: [RUNNING, ...DONE], notice: 'in-corso' });
    expect(roleTexts(html, 'status')).toContain(ALREADY_RUNNING);
    expect(textOf(html)).not.toContain(REQUESTED);
  });

  it('OPS-030: senza notice nessuno dei due messaggi', () => {
    const text = textOf(render({ notice: null }));
    expect(text).not.toContain(REQUESTED);
    expect(text).not.toContain(ALREADY_RUNNING);
    expect(roleTexts(render({ notice: null }), 'status')).toEqual([]);
  });

  it('OPS-030 OPS-031: nell’HTML non compaiono «undefined», «null» o «NaN», con tutti gli stati, valori mancanti e tutti e due i messaggi', () => {
    for (const notice of ['richiesta', 'in-corso', null] as const) {
      for (const purgeAt of [null, PURGE_AT]) {
        const html = render({ exports: [QUEUED, RUNNING, ...DONE], notice, purgeAt });
        expect(html).not.toMatch(/\bundefined\b/);
        expect(html).not.toMatch(/\bnull\b/);
        expect(html).not.toMatch(/\bNaN\b/);
      }
    }
  });

  // Piano rivisto di OPS-T08 dopo la prima revisione (08, 22/12/2026, R2): purgeAt è l'istante (le 3:00 di Roma) del
  // giorno più vicino in cui il negozio chiuso può essere cancellato, o null per un negozio aperto. Con purgeAt la pagina
  // dice sopra la tabella, in un paragrafo, che i dati del negozio, e con loro le esportazioni, saranno cancellati quel
  // giorno alle 3:00; la colonna «Scadenza» resta quella del file.
  it('OPS-031 BIL-013: con purgeAt la pagina dice in un paragrafo che i dati del negozio, e con loro le esportazioni, saranno cancellati il gg/mm/aaaa alle 3:00 di Roma; la scadenza delle righe non cambia', () => {
    const html = render({ purgeAt: PURGE_AT });
    const text = textOf(html);
    expect(text).toContain('saranno cancellati il 24/12/2026 alle 3:00');
    expect(text).toMatch(/esportazioni/);
    expect(html).toMatch(/<p\b[^>]*>[^<]*saranno cancellati il 24\/12\/2026 alle 3:00/);
    // La riga dell'esportazione pronta ha ancora la sua scadenza (28/12/2026 00:30 di Roma).
    expect(textOf(rowWith(html, '1,2 MB'))).toContain('28/12/2026 00:30');

    // Ora legale: le 01:00 UTC del 24/07 sono le 3:00 di Roma.
    expect(textOf(render({ purgeAt: new Date('2026-07-24T01:00:00Z') }))).toContain(
      'saranno cancellati il 24/07/2026 alle 3:00',
    );
  });

  it('OPS-031: senza purgeAt (negozio aperto) nessuna frase sulla cancellazione', () => {
    expect(textOf(render({ purgeAt: null }))).not.toMatch(/cancellat/);
  });
});

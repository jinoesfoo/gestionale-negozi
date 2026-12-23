// Il testo definitivo delle condizioni del servizio in src/config/terms.ts (08 OPS-047 e OPS-048; OPS-T11, note del
// piano, «Testo delle condizioni»): il file resta senza import (lo prova terms.test.ts di ACC-T06); il testo è a sezioni
// (titolo e paragrafi) con l'accordo sul trattamento dei dati (art. 28 GDPR) come allegato; la versione è la data del
// testo, AAAA-MM-GG, non più il segnaposto di ACC-T06; le clausole da approvare una per una (artt. 1341-1342 c.c.) sono
// quattro, nell'ordine: limitazioni di responsabilità, sospensione e chiusura, recesso, foro; `clausesTitle` è il titolo
// del loro elenco. `text` resta (lo usa terms.test.ts). Il blocco pubblicato di docs/legale/condizioni-del-servizio.md
// è uguale al testo (aiuto in legal-text.ts). In fase test il campo sections manca: i test falliscono sulle asserzioni.
import { describe, expect, it } from 'vitest';
import { TERMS } from '@/config/terms';
import { compact, isIsoDate, publishedBlock, repoFile, sectionsText, termsMarkdown } from './legal-text';

const terms = TERMS as typeof TERMS & {
  readonly sections?: readonly { readonly title: string; readonly paragraphs: readonly string[] }[];
  readonly clausesTitle?: string;
};
const sections = () => terms.sections ?? [];
const allText = () => compact(`${sectionsText(sections())} ${TERMS.clauses.map((clause) => clause.text).join(' ')}`);

describe('TERMS: testo definitivo (OPS-T11)', () => {
  it('OPS-048 OPS-047: la versione è la data del testo (AAAA-MM-GG), non il segnaposto di ACC-T06', () => {
    expect(TERMS.version).not.toBe('2026-12-segnaposto');
    expect(isIsoDate(TERMS.version), TERMS.version).toBe(true);
    expect(TERMS.title).not.toMatch(/provvisorio|segnaposto/i);
  });

  it('OPS-047: le clausole da approvare una per una sono le quattro degli artt. 1341-1342 c.c., nell’ordine', () => {
    expect(TERMS.clauses.map((clause) => clause.id)).toEqual([
      'limitazione-responsabilita',
      'sospensione-chiusura',
      'recesso',
      'foro-competente',
    ]);
    const [limits, suspension, withdrawal, court] = TERMS.clauses.map((clause) => clause.text);
    expect(limits).toMatch(/responsabilit/i);
    expect(suspension).toMatch(/sospen/i);
    expect(suspension).toMatch(/chiusura/i);
    expect(withdrawal).toMatch(/recesso/i);
    expect(court).toMatch(/foro/i);
    expect(terms.clausesTitle ?? '').toMatch(/1341/);
    expect(terms.clausesTitle ?? '').toMatch(/1342/);
  });

  it('OPS-047: il testo è a sezioni con titolo e paragrafi non vuoti, senza segnaposto', () => {
    expect(sections().length).toBeGreaterThanOrEqual(5);
    for (const section of sections()) {
      expect(section.title.trim(), 'titolo di sezione').not.toBe('');
      expect(section.paragraphs.length, section.title).toBeGreaterThan(0);
      for (const paragraph of section.paragraphs) expect(paragraph.trim(), section.title).not.toBe('');
    }
    expect(allText()).not.toMatch(/segnaposto|provvisori|lorem|TODO/i);
  });

  it('OPS-047: le condizioni dicono i prezzi «IVA esclusa, se dovuta» e la conservazione decennale dei documenti fiscali a carico del negozio tramite l’esportazione', () => {
    const text = allText();
    expect(text).toContain('IVA esclusa, se dovuta');
    expect(text).toMatch(/dieci anni|10 anni/);
    expect(text).toMatch(/esportazione/i);
    expect(text).toMatch(/conservazione/i);
  });

  it('OPS-047: l’accordo sul trattamento dei dati (art. 28 GDPR) è un allegato, con i sub-responsabili, l’avviso preventivo per i nuovi e la cancellazione o restituzione dei dati a fine contratto', () => {
    const annexStart = sections().findIndex((section) => /allegato/i.test(section.title));
    expect(annexStart, 'una sezione «Allegato»').toBeGreaterThanOrEqual(0);
    const annex = sectionsText(sections().slice(annexStart));
    expect(annex).toMatch(/art\. 28/);
    expect(annex).toMatch(/sub-responsabili/i);
    expect(annex).toMatch(/\/sub-responsabili/);
    expect(annex).toMatch(/avvis/i);
    expect(annex).toMatch(/restituzione/i);
    expect(annex).toMatch(/cancellazione/i);
  });

  it('OPS-047: il blocco pubblicato di docs/legale/condizioni-del-servizio.md è uguale al testo di src/config/terms.ts', () => {
    const model = repoFile('docs/legale/condizioni-del-servizio.md');
    expect(publishedBlock(model)).toBe(
      termsMarkdown({
        title: TERMS.title,
        version: TERMS.version,
        sections: sections(),
        clausesTitle: terms.clausesTitle ?? '',
        clauses: TERMS.clauses,
      }),
    );
  });
});

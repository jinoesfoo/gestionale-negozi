// L'informativa privacy per gli utenti della piattaforma, pubblicata su /privacy da src/config/privacy.ts (08 OPS-047;
// OPS-T11, note del piano e piano rivisto): PRIVACY ha titolo, versione (la data del testo, AAAA-MM-GG) e sezioni con
// titolo e paragrafi; dice la permanenza dei dati cancellati nei backup (circa 38 giorni) e nella copia specchio (circa
// 46 giorni dalla cancellazione nell'origine, BIL-013), il numero di telefono di recupero (ACC-T04b), la copia di
// riscontro delle fatture emesse che resta 10 anni dopo la cancellazione del negozio (issued_invoices_archive, 05
// §Tabelle), i sub-responsabili con il collegamento alla pagina, i diritti e il reclamo al Garante. Il file non ha
// import. Il blocco pubblicato di docs/legale/informativa-privacy.md è uguale al testo. In fase test il modulo manca:
// il file fallisce al caricamento.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PRIVACY } from '@/config/privacy';
import { isIsoDate, publishedBlock, repoFile, sectionedMarkdown, sectionsText } from './legal-text';

const text = () => sectionsText(PRIVACY.sections);

describe('PRIVACY', () => {
  it('OPS-047: ha titolo, versione AAAA-MM-GG e sezioni con titolo e paragrafi non vuoti, senza segnaposto', () => {
    expect(PRIVACY.title).toMatch(/privacy|trattamento/i);
    expect(isIsoDate(PRIVACY.version), PRIVACY.version).toBe(true);
    expect(PRIVACY.sections.length).toBeGreaterThanOrEqual(5);
    for (const section of PRIVACY.sections) {
      expect(section.title.trim()).not.toBe('');
      expect(section.paragraphs.length, section.title).toBeGreaterThan(0);
      for (const paragraph of section.paragraphs) expect(paragraph.trim(), section.title).not.toBe('');
    }
    expect(text()).not.toMatch(/segnaposto|lorem|TODO/i);
  });

  it('OPS-047 BIL-013: dice quanto restano i dati cancellati nei backup (circa 38 giorni) e nella copia specchio (circa 46 giorni)', () => {
    expect(text()).toMatch(/38 giorni/);
    expect(text()).toMatch(/46 giorni/);
    expect(text()).toMatch(/backup/i);
    expect(text()).toMatch(/specchio/i);
  });

  it('OPS-047: dichiara il numero di telefono di recupero e la copia di riscontro delle fatture emesse conservata 10 anni', () => {
    expect(text()).toMatch(/numero di (telefono|cellulare)/i);
    expect(text()).toMatch(/recupero/i);
    expect(text()).toMatch(/copia di riscontro/i);
    expect(text()).toMatch(/10 anni|dieci anni/);
    expect(text()).toMatch(/fattur/i);
  });

  it('OPS-047 OPS-043: rimanda ai sub-responsabili (/sub-responsabili), ai trasferimenti fuori dall’Unione europea e al reclamo al Garante', () => {
    expect(text()).toMatch(/\/sub-responsabili/);
    expect(text()).toMatch(/Stati Uniti/);
    expect(text()).toMatch(/Garante/);
    expect(text()).toMatch(/diritt/i);
  });

  it('OPS-047: src/config/privacy.ts non ha import', () => {
    const source = readFileSync(new URL('../../../src/config/privacy.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/^\s*import\s/m);
  });

  it('OPS-047: il blocco pubblicato di docs/legale/informativa-privacy.md è uguale al testo di src/config/privacy.ts', () => {
    expect(publishedBlock(repoFile('docs/legale/informativa-privacy.md'))).toBe(sectionedMarkdown(PRIVACY));
  });
});

// I modelli dei documenti legali in docs/legale/ (08 OPS-047; OPS-T11, note del piano e piano rivisto, «Nomi dei
// file»), letti come testo: l'indice README.md (con la revisione del legale da fare prima del lancio, [VERIFICA]) e i
// sei modelli, ciascuno con i punti che OPS-047 chiede. I blocchi pubblicati di condizioni, informativa privacy e
// sub-responsabili si confrontano con i testi di src/config/ in terms-final.test.ts, privacy.test.ts e
// subprocessors.test.ts. In fase test la cartella manca: i test falliscono alla lettura.
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compact, repoFile } from '../config/legal-text';

const FOLDER = 'docs/legale';
const MODELS = [
  'condizioni-del-servizio.md',
  'informativa-privacy.md',
  'registro-dei-trattamenti.md',
  'informativa-lavoratori.md',
  'sub-responsabili.md',
  'conservazione-fatture.md',
] as const;

const doc = (name: string) => compact(repoFile(`${FOLDER}/${name}`));

describe('docs/legale/', () => {
  it('OPS-047: ci sono l’indice e i sei modelli', () => {
    for (const name of ['README.md', ...MODELS]) {
      expect(existsSync(new URL(`../../../${FOLDER}/${name}`, import.meta.url)), name).toBe(true);
    }
  });

  it('OPS-047: l’indice elenca i sei modelli e dice che vanno rivisti da un legale prima del lancio, e la conservazione con il commercialista', () => {
    const index = doc('README.md');
    for (const name of MODELS) expect(index, name).toContain(name);
    expect(index).toMatch(/legale/i);
    expect(index).toMatch(/prima del lancio/i);
    expect(index).toMatch(/\[VERIFICA/);
    expect(index).toMatch(/commercialista/i);
    expect(index).toMatch(/src\/config\/terms\.ts/);
    expect(index).toMatch(/src\/config\/privacy\.ts/);
    expect(index).toMatch(/src\/config\/subprocessors\.ts/);
  });

  it('OPS-047: ogni modello dice in testa che è un modello da far rivedere a un legale', () => {
    for (const name of MODELS) {
      const head = doc(name).slice(0, 800);
      expect(head, name).toMatch(/modello/i);
      expect(head, name).toMatch(/legale/i);
    }
  });

  it('OPS-047: le condizioni del servizio hanno l’approvazione specifica e separata delle clausole (artt. 1341-1342 c.c.) e l’accordo art. 28 come allegato', () => {
    const terms = doc('condizioni-del-servizio.md');
    expect(terms).toMatch(/1341/);
    expect(terms).toMatch(/1342/);
    expect(terms).toMatch(/Allegato/);
    expect(terms).toMatch(/art\. 28/);
  });

  it('OPS-047: il registro dei trattamenti ha la parte come responsabile (dati dei negozi) e come titolare (utenti e fatturazione), con la prova di ripristino mensile e la copia di riscontro delle fatture emesse', () => {
    const register = doc('registro-dei-trattamenti.md');
    expect(register).toMatch(/come responsabile/i);
    expect(register).toMatch(/come titolare/i);
    expect(register).toMatch(/dati dei negozi/i);
    expect(register).toMatch(/fatturazione/i);
    expect(register).toMatch(/prova di ripristino/i);
    expect(register).toMatch(/alcune ore/i);
    expect(register).toMatch(/issued_invoices_archive/);
    expect(register).toMatch(/10 anni|dieci anni/);
    expect(register).toMatch(/38 giorni/);
    expect(register).toMatch(/46 giorni/);
  });

  it('OPS-047: l’informativa per i lavoratori dei negozi cita l’art. 4 dello Statuto dei lavoratori e il registro delle azioni, da consegnare dal titolare', () => {
    const workers = doc('informativa-lavoratori.md');
    expect(workers).toMatch(/art\. 4/);
    expect(workers).toMatch(/Statuto dei lavoratori/);
    expect(workers).toMatch(/registro delle azioni/i);
    expect(workers).toMatch(/titolare/i);
  });

  it('OPS-047: l’elenco dei sub-responsabili ha i trasferimenti negli Stati Uniti (Stripe, Sentry, GitHub) con la loro base giuridica e l’avviso preventivo per i nuovi', () => {
    const list = doc('sub-responsabili.md');
    for (const name of ['Stripe', 'Sentry', 'GitHub']) expect(list, name).toContain(name);
    expect(list).toMatch(/Stati Uniti/);
    expect(list).toMatch(/Data Privacy Framework/);
    expect(list).toMatch(/clausole contrattuali tipo/i);
    expect(list).toMatch(/avvis/i);
  });

  it('OPS-047: la nota sulla conservazione delle fatture emesse dalla piattaforma: conservazione a norma presso il fornitore SDI [VERIFICA con il commercialista], copia in platform/invoices/, issued_invoices_archive per 10 anni', () => {
    const invoices = doc('conservazione-fatture.md');
    expect(invoices).toMatch(/conservazione a norma/i);
    expect(invoices).toMatch(/SDI/);
    expect(invoices).toMatch(/\[VERIFICA con il commercialista/);
    expect(invoices).toMatch(/Agenzia delle Entrate/);
    expect(invoices).toContain('platform/invoices/');
    expect(invoices).toContain('issued_invoices_archive');
    expect(invoices).toMatch(/10 anni|dieci anni/);
    expect(invoices).toMatch(/emittente/i);
  });
});

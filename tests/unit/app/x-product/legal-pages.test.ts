// Le tre pagine pubbliche del sito del prodotto (08 OPS-043 e OPS-047; OPS-T11, note del piano): il proxy riscrive
// l'host del prodotto in /x-product (02 §Instradamento), quindi /condizioni, /privacy e /sub-responsabili sono
// src/app/x-product/{condizioni,privacy,sub-responsabili}/page.tsx. Sono pagine statiche, senza richiesta né
// database: si disegnano con renderToStaticMarkup.
// - /condizioni: <h1> con TERMS.title, la versione, il fornitore (nome e partita IVA di platform.invoicing.issuer),
//   ogni sezione (titolo e paragrafi, l'allegato dell'accordo sul trattamento dei dati compreso), il titolo
//   dell'elenco delle clausole e il testo di ogni clausola, i collegamenti relativi a /privacy e /sub-responsabili;
// - /privacy: <h1> con PRIVACY.title, la versione e ogni sezione, il collegamento a /sub-responsabili;
// - /sub-responsabili: <h1> «Sub-responsabili del trattamento», per ognuno nome, servizio, sede, paese, trasferimento
//   fuori dall'Unione europea (paese e base, oppure «nessuno») e data di aggiunta GG/MM/AAAA, e il collegamento a
//   /condizioni (l'accordo sul trattamento dei dati).
// Il controllo delle risposte HTTP vere sta in tests/e2e/terms.spec.ts. In fase test le pagine e i moduli mancano: il
// file fallisce al caricamento.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import TermsPage from '@/app/x-product/condizioni/page';
import PrivacyPage from '@/app/x-product/privacy/page';
import SubprocessorsPage from '@/app/x-product/sub-responsabili/page';
import { platform } from '@/config/platform';
import { PRIVACY } from '@/config/privacy';
import { SUBPROCESSORS } from '@/config/subprocessors';
import { TERMS } from '@/config/terms';
import { compact, italianDate, transferText } from '../../config/legal-text';

type PageComponent = () => React.ReactNode | Promise<React.ReactNode>;

async function render(page: PageComponent): Promise<{ html: string; text: string }> {
  const html = renderToStaticMarkup(await page());
  const text = compact(
    html
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&'),
  );
  return { html, text };
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const issuer = platform.invoicing.issuer;
const ISSUER_NAME = issuer.companyName ?? `${issuer.firstName ?? ''} ${issuer.lastName ?? ''}`.trim();

describe('pagine pubbliche dei documenti legali (src/app/x-product/)', () => {
  it('OPS-047: /condizioni mostra titolo, versione, fornitore, tutte le sezioni con l’allegato, le clausole e i collegamenti a /privacy e /sub-responsabili', async () => {
    const { html, text } = await render(TermsPage as PageComponent);
    expect(html).toMatch(new RegExp(`<h1[^>]*>${escapeRegExp(TERMS.title)}</h1>`));
    expect(text).toContain(TERMS.version);
    expect(text).toContain(ISSUER_NAME);
    expect(text).toContain(issuer.vatNumber);
    for (const section of TERMS.sections) {
      expect(text, section.title).toContain(compact(section.title));
      for (const paragraph of section.paragraphs) expect(text, section.title).toContain(compact(paragraph));
    }
    expect(text).toContain(compact(TERMS.clausesTitle));
    for (const clause of TERMS.clauses) expect(text, clause.id).toContain(compact(clause.text));
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/sub-responsabili"');
  });

  it('OPS-047: /privacy mostra titolo, versione, tutte le sezioni e il collegamento a /sub-responsabili', async () => {
    const { html, text } = await render(PrivacyPage as PageComponent);
    expect(html).toMatch(new RegExp(`<h1[^>]*>${escapeRegExp(PRIVACY.title)}</h1>`));
    expect(text).toContain(PRIVACY.version);
    for (const section of PRIVACY.sections) {
      expect(text, section.title).toContain(compact(section.title));
      for (const paragraph of section.paragraphs) expect(text, section.title).toContain(compact(paragraph));
    }
    expect(html).toContain('href="/sub-responsabili"');
  });

  it('OPS-043: /sub-responsabili mostra per ogni fornitore nome, servizio, sede, paese, trasferimento e data di aggiunta, e il collegamento a /condizioni', async () => {
    const { html, text } = await render(SubprocessorsPage as PageComponent);
    expect(html).toMatch(/<h1[^>]*>Sub-responsabili del trattamento<\/h1>/);
    for (const entry of SUBPROCESSORS) {
      for (const value of [
        entry.name,
        entry.service,
        entry.location,
        entry.country,
        transferText(entry.transfer),
        italianDate(entry.addedOn),
      ]) {
        expect(text, `${entry.id}: ${value}`).toContain(compact(value));
      }
    }
    expect(html).toContain('href="/condizioni"');
  });
});

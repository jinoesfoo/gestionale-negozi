import { readFileSync } from 'node:fs';

// Aiuto dei test dei testi legali pubblicati (08 OPS-043 e OPS-047; OPS-T11, note del piano: «I testi pubblicati
// (terms.ts, privacy.ts, subprocessors.ts) sono uguali ai modelli: lo controlla un test»). Ogni modello di docs/legale/
// che ha un testo pubblicato lo contiene fra i due commenti PUBLISHED_START e PUBLISHED_END; il resto del file (note per
// il legale, [VERIFICA], istruzioni) non si pubblica. I test confrontano quel blocco con il testo che le pagine
// mostrano, scritto in Markdown dalle funzioni qui sotto, dopo aver compattato gli spazi (così l'a capo di Prettier
// non conta). Forme:
// - condizioni: `# <title>`, `Versione <version>`, per ogni sezione `## <titolo>` e i paragrafi, poi
//   `## <clausesTitle>` e una riga `- <testo>` per clausola, nell'ordine di TERMS;
// - informativa privacy: `# <title>`, `Versione <version>`, per ogni sezione `## <titolo>` e i paragrafi;
// - sub-responsabili: per ognuno `## <nome>` e le righe `- Servizio: …`, `- Sede: <sede>, <paese>`,
//   `- Trasferimento fuori dall'Unione europea: <paese>, <base>` (oppure `nessuno`), `- Aggiunto il: GG/MM/AAAA`.

export const PUBLISHED_START = '<!-- inizio del testo pubblicato -->';
export const PUBLISHED_END = '<!-- fine del testo pubblicato -->';

export interface Section {
  readonly title: string;
  readonly paragraphs: readonly string[];
}

export interface SectionedText {
  readonly title: string;
  readonly version: string;
  readonly sections: readonly Section[];
}

export interface Transfer {
  readonly country: string;
  readonly basis: string;
}

export interface SubprocessorEntry {
  readonly name: string;
  readonly service: string;
  readonly location: string;
  readonly country: string;
  readonly transfer: Transfer | null;
  readonly addedOn: string;
}

export const compact = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Il file di docs/legale/ (o un altro file del repository), dal percorso relativo alla radice. */
export function repoFile(path: string): string {
  return readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
}

/** Il blocco pubblicato del modello, compattato; un errore se i due commenti mancano, sono ripetuti o in ordine inverso. */
export function publishedBlock(markdown: string): string {
  const start = markdown.indexOf(PUBLISHED_START);
  const end = markdown.indexOf(PUBLISHED_END);
  if (start < 0 || end < 0 || end < start) throw new Error('Il modello non ha il blocco del testo pubblicato.');
  if (markdown.indexOf(PUBLISHED_START, start + 1) >= 0 || markdown.indexOf(PUBLISHED_END, end + 1) >= 0) {
    throw new Error('Il modello ha più di un blocco del testo pubblicato.');
  }
  return compact(markdown.slice(start + PUBLISHED_START.length, end));
}

function sectionsMarkdown(sections: readonly Section[]): string[] {
  return sections.flatMap((section) => [`## ${section.title}`, ...section.paragraphs]);
}

export function sectionedMarkdown(text: SectionedText): string {
  return compact([`# ${text.title}`, `Versione ${text.version}`, ...sectionsMarkdown(text.sections)].join('\n\n'));
}

export function termsMarkdown(
  terms: SectionedText & { readonly clausesTitle: string; readonly clauses: readonly { readonly text: string }[] },
): string {
  return compact(
    [
      sectionedMarkdown(terms),
      `## ${terms.clausesTitle}`,
      terms.clauses.map((clause) => `- ${clause.text}`).join('\n'),
    ].join('\n\n'),
  );
}

/** AAAA-MM-GG → GG/MM/AAAA. */
export function italianDate(iso: string): string {
  const [year, month, day] = iso.split('-');
  return `${day}/${month}/${year}`;
}

export function transferText(transfer: Transfer | null): string {
  return transfer === null ? 'nessuno' : `${transfer.country}, ${transfer.basis}`;
}

export function subprocessorsMarkdown(list: readonly SubprocessorEntry[]): string {
  return compact(
    list
      .map((entry) =>
        [
          `## ${entry.name}`,
          [
            `- Servizio: ${entry.service}`,
            `- Sede: ${entry.location}, ${entry.country}`,
            `- Trasferimento fuori dall'Unione europea: ${transferText(entry.transfer)}`,
            `- Aggiunto il: ${italianDate(entry.addedOn)}`,
          ].join('\n'),
        ].join('\n\n'),
      )
      .join('\n\n'),
  );
}

/** Tutto il testo delle sezioni, compattato, per cercare le frasi che i requisiti chiedono. */
export function sectionsText(sections: readonly Section[]): string {
  return compact(sections.flatMap((section) => [section.title, ...section.paragraphs]).join(' '));
}

/** Vero se la stringa è una data AAAA-MM-GG esistente. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

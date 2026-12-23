// I pezzi comuni delle pagine che mostrano i documenti legali (08 OPS-043, OPS-047 e OPS-048; OPS-T11, note del
// piano): le tre pagine pubbliche del sito del prodotto, la pagina /n/<slug>/condizioni del gestionale e la pagina
// dell'invito. Le sezioni si mostrano come titolo e paragrafi di solo testo (nessun collegamento dentro un paragrafo:
// il testo resta uguale al modello di docs/legale/); il fornitore viene da platform.invoicing.issuer, perché non sta
// nel testo delle condizioni.
import { platform } from '@/config/platform';
import type { LegalLinks } from './legal-links';

interface Section {
  readonly title: string;
  readonly paragraphs: readonly string[];
}

const issuer = platform.invoicing.issuer;

/** Il nome del fornitore: la ragione sociale, oppure nome e cognome della ditta individuale. */
export const ISSUER_NAME = issuer.companyName ?? `${issuer.firstName ?? ''} ${issuer.lastName ?? ''}`.trim();

/** Il fornitore: nome, partita IVA e sede. */
export function IssuerLine() {
  return (
    <p>
      Fornitore: {ISSUER_NAME}, partita IVA {issuer.vatNumber}, {issuer.street}, {issuer.zip} {issuer.city} (
      {issuer.province}).
    </p>
  );
}

/** Le sezioni del documento, con i titoli al livello dato. */
export function DocumentSections({ sections, level }: { sections: readonly Section[]; level: 2 | 3 }) {
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <>
      {sections.map((section) => (
        <section key={section.title}>
          <Heading>{section.title}</Heading>
          {section.paragraphs.map((paragraph, index) => (
            <p key={index}>{paragraph}</p>
          ))}
        </section>
      ))}
    </>
  );
}

/** I collegamenti alle tre pagine pubbliche del sito del prodotto. */
export function LegalLinksNav({ links }: { links: LegalLinks }) {
  return (
    <nav aria-label="Documenti legali">
      <ul>
        <li>
          <a href={links.terms}>Condizioni del servizio, con l&apos;accordo sul trattamento dei dati</a>
        </li>
        <li>
          <a href={links.privacy}>Informativa sul trattamento dei dati personali</a>
        </li>
        <li>
          <a href={links.subprocessors}>Sub-responsabili del trattamento</a>
        </li>
      </ul>
    </nav>
  );
}

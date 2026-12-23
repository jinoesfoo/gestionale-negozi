// La pagina pubblica delle condizioni del servizio sul sito del prodotto, /condizioni (08 OPS-047; OPS-T11, note del
// piano): titolo, versione, fornitore, le sezioni con l'allegato dell'accordo sul trattamento dei dati (art. 28 GDPR) e
// le clausole da approvare una per una, dal testo di src/config/terms.ts. Pagina statica, senza richiesta né database.
import { TERMS } from '@/config/terms';
import { DocumentSections, IssuerLine } from '@/lib/legal-documents';

export default function TermsPublicPage() {
  return (
    <main>
      <h1>{TERMS.title}</h1>
      <p>Versione {TERMS.version}</p>
      <IssuerLine />
      <DocumentSections sections={TERMS.sections} level={2} />
      <section>
        <h2>{TERMS.clausesTitle}</h2>
        <ul>
          {TERMS.clauses.map((clause) => (
            <li key={clause.id}>{clause.text}</li>
          ))}
        </ul>
      </section>
      <p>
        Vedi anche l&apos;<a href="/privacy">informativa sul trattamento dei dati personali</a> e l&apos;elenco dei{' '}
        <a href="/sub-responsabili">sub-responsabili del trattamento</a>.
      </p>
    </main>
  );
}

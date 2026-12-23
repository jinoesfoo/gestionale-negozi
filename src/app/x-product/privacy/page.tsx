// La pagina pubblica dell'informativa privacy sul sito del prodotto, /privacy (08 OPS-047; OPS-T11, note del piano):
// titolo, versione, titolare del trattamento e le sezioni di src/config/privacy.ts. Pagina statica.
import { PRIVACY } from '@/config/privacy';
import { DocumentSections, IssuerLine } from '@/lib/legal-documents';

export default function PrivacyPublicPage() {
  return (
    <main>
      <h1>{PRIVACY.title}</h1>
      <p>Versione {PRIVACY.version}</p>
      <IssuerLine />
      <DocumentSections sections={PRIVACY.sections} level={2} />
      <p>
        L&apos;elenco aggiornato dei fornitori che trattano i dati è nella pagina dei{' '}
        <a href="/sub-responsabili">sub-responsabili del trattamento</a>.
      </p>
    </main>
  );
}

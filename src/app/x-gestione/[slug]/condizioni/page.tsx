// La pagina delle condizioni del servizio del gestionale, /n/<slug>/condizioni (08 OPS-047 e OPS-048; 03
// §requireShopAccess, passo 4; OPS-T11, note del piano e piano rivisto). Il controllo d'accesso porta qui ogni ruolo
// finché nessun titolare attivo ha accettato la versione corrente di src/config/terms.ts; la pagina passa
// allowTermsPending, che salta solo quel controllo, e non mostra il banner di fatturazione.
// - Condizioni già accettate: lo dice e porta al gestionale.
// - Titolare: titolo, versione, fornitore, i collegamenti alle tre pagine pubbliche, le sezioni del testo e il modulo
//   con una casella per clausola (terms-form.tsx, azione acceptTerms); se il negozio ha un cliente Stripe, anche il
//   pulsante del portale dei pagamenti (portal-button.tsx), aperto senza accettazione (05 BIL-003).
// - Responsabile e contabile: lo stesso testo, con «Chiedi al titolare di accettare le nuove condizioni», senza modulo.
import Link from 'next/link';
import { TERMS } from '@/config/terms';
import { DocumentSections, IssuerLine, LegalLinksNav } from '@/lib/legal-documents';
import { currentLegalLinks } from '@/lib/legal-links';
import { requireShopAccess } from '@/server/auth/access';
import { can } from '@/server/auth/permissions';
import { termsPageState } from '@/server/terms/acceptance';
import { acceptTerms } from './actions';
import { PortalButton } from './portal-button';
import { TermsForm } from './terms-form';

export default async function ShopTermsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireShopAccess(slug, { allowTermsPending: true });
  const state = await termsPageState(ctx);
  const links = currentLegalLinks();
  const shopPath = `/n/${ctx.shop.subdomain}`;
  if (state.accepted) {
    return (
      <main>
        <h1>{TERMS.title}</h1>
        <p>
          Le condizioni del servizio in vigore sono già state accettate (versione {TERMS.version}).{' '}
          <Link href={shopPath}>Vai al gestionale di {ctx.shop.name}</Link>
        </p>
        <LegalLinksNav links={links} />
      </main>
    );
  }
  const isOwner = can(ctx.role, 'terms.accept');
  return (
    <main>
      <h1>{TERMS.title}</h1>
      <p>Versione {TERMS.version}</p>
      <IssuerLine />
      {isOwner ? (
        <p>
          Per continuare a usare il gestionale di {ctx.shop.name} un titolare deve accettare la versione in vigore delle
          condizioni del servizio: leggile e approva le clausole in fondo alla pagina.
        </p>
      ) : (
        <p role="status">
          Chiedi al titolare di accettare le nuove condizioni: fino ad allora il gestionale di {ctx.shop.name} resta
          bloccato.
        </p>
      )}
      <LegalLinksNav links={links} />
      <DocumentSections sections={TERMS.sections} level={2} />
      {isOwner ? (
        <TermsForm
          action={acceptTerms.bind(null, ctx.shop.subdomain)}
          clausesTitle={TERMS.clausesTitle}
          clauses={TERMS.clauses}
        />
      ) : null}
      {isOwner && state.hasCustomer ? (
        <section>
          <h2>Pagamenti</h2>
          <p>
            Se non vuoi accettare le condizioni nuove, dal portale dei pagamenti puoi disdire l&apos;abbonamento, che
            finisce alla fine del mese già pagato, cambiare la carta e scaricare le ricevute.
          </p>
          <PortalButton slug={ctx.shop.subdomain} />
        </section>
      ) : null}
    </main>
  );
}

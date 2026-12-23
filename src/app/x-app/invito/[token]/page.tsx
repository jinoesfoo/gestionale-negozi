// La pagina dell'invito su app, /invito/<token> (03 ACC-021, OPS-048; ACC-T06, punto (5)(a) del piano): solo il lookup,
// senza effetti (invitationPageState). Un invito usato, scaduto o inesistente mostra «Invito non più valido»; uno valido
// il negozio, il ruolo e l'email invitata, per il titolare anche le condizioni (titolo, versione, fornitore, sezioni
// di TERMS e i collegamenti alle tre pagine pubbliche del sito del prodotto: 08 OPS-047, OPS-T11), poi le azioni
// secondo la sessione (invitation-actions.tsx).
import { headers } from 'next/headers';
import { TERMS } from '@/config/terms';
import { DocumentSections, IssuerLine, LegalLinksNav } from '@/lib/legal-documents';
import { currentLegalLinks } from '@/lib/legal-links';
import { invitationPageState } from '@/server/auth/invitation-page';
import { InvitationActions } from './invitation-actions';

export default async function InvitoPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const state = await invitationPageState(await headers(), token);
  if (state.kind === 'invalid') {
    return (
      <main>
        <h1>Invito non più valido</h1>
        <p>
          Il link è già stato usato, è scaduto oppure non esiste: chiedi a chi ti ha invitato di mandarne uno nuovo.
        </p>
      </main>
    );
  }
  return (
    <main>
      <h1>Invito a {state.shopName}</h1>
      <p>
        Sei invitato nel negozio <strong>{state.shopName}</strong> con il ruolo <strong>{state.roleLabel}</strong>,
        all&apos;indirizzo <strong>{state.email}</strong>.
      </p>
      {state.needsTerms ? (
        <section aria-labelledby="condizioni">
          <h2 id="condizioni">{TERMS.title}</h2>
          <p>Versione delle condizioni: {TERMS.version}</p>
          <IssuerLine />
          <LegalLinksNav links={currentLegalLinks()} />
          <DocumentSections sections={TERMS.sections} level={3} />
        </section>
      ) : null}
      <InvitationActions
        token={token}
        needsTerms={state.needsTerms}
        session={state.session}
        accountExists={state.accountExists}
      />
    </main>
  );
}

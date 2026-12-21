// Il selettore dei negozi /n su app (03 §Selettore dei negozi; ACC-T05, nota (6) del piano): lo stato lo calcola
// shopSelectorState. Senza sessione valida rimanda al login e, per un titolare con una sessione né passkey né
// password_totp, all'attivazione, ciascuno con next = /n; con un solo negozio rimanda alla sua pagina iniziale (307);
// senza negozi mostra il contatto dell'assistenza; con più negozi l'elenco. L'albero non ha componenti server async né
// Suspense.
import Link from 'next/link';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { platform } from '@/config/platform';
import { ROLE_LABELS } from '@/server/auth/permissions';
import { shopSelectorState } from '@/server/auth/shop-selector';

const NEXT = encodeURIComponent('/n');

export default async function Page() {
  const state = await shopSelectorState(await headers());
  if (state.kind === 'not_found') notFound();
  if (state.kind === 'anonymous') redirect(`/accedi?next=${NEXT}`);
  if (state.kind === 'activation') redirect(`/attiva-accesso?next=${NEXT}`);
  if (state.kind === 'single') redirect(`/n/${state.subdomain}`);
  if (state.kind === 'none') {
    return (
      <main>
        <h1>Nessun negozio</h1>
        <p>Il tuo account non è collegato a nessun negozio attivo.</p>
        <p>
          Se pensi che sia un errore, scrivi all&apos;assistenza:{' '}
          <a href={`mailto:${platform.supportEmail}`}>{platform.supportEmail}</a>
        </p>
      </main>
    );
  }
  return (
    <main>
      <h1>I tuoi negozi</h1>
      <ul aria-label="I tuoi negozi">
        {state.shops.map((shop) => (
          <li key={shop.subdomain}>
            <Link href={`/n/${shop.subdomain}`}>{shop.name}</Link> <span>({shop.subdomain})</span> —{' '}
            <span>{ROLE_LABELS[shop.role]}</span>
          </li>
        ))}
      </ul>
    </main>
  );
}

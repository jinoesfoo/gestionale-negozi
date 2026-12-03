// Pagina del link di conferma del primo fattore (03 ACC-008, §Plugin `sessionPolicy`; ACC-T03): al caricamento mostra
// solo il pulsante «Conferma», senza consumare il token (anteprime e scanner dei link); senza sessione chiede il login e
// poi torna qui. Il pulsante chiama factor-enroll/confirm e riporta alla pagina di attivazione.
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { currentSession } from '@/server/auth/activation';
import { ConfirmButton } from './confirm-button';

export default async function ConfermaPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const session = await currentSession(await headers());
  if (session === null) redirect(`/accedi?next=${encodeURIComponent(`/sicurezza/conferma/${token}`)}`);
  return (
    <main>
      <h1>Conferma l&apos;attivazione</h1>
      <p>Conferma che vuoi attivare un metodo di accesso sicuro da questo browser.</p>
      <ConfirmButton token={token} />
    </main>
  );
}

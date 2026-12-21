// Pagina di attivazione del secondo fattore su app (03 ACC-003 e ACC-008; ACC-T03, note (5) e (6) del piano). Propone
// prima la passkey («entra con l'impronta o il volto») e, in alternativa, l'app di autenticazione. A chi ha già un
// fattore ed è entrato con la sola password dice di uscire e rientrare; a chi non può aggiungere il primo fattore da
// questa sessione propone il link di conferma per email. Senza sessione rimanda al login, che poi torna qui con lo
// stesso `next`.
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { safeNext } from '@/lib/next-path';
import { activationState } from '@/server/auth/activation';
import { ActivationPanel, RequestLinkButton, SignOutButton } from './activation-panel';

export default async function AttivaAccessoPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const requested = (await searchParams).next;
  const next = safeNext(requested);
  const state = await activationState(await headers());
  if (state === 'anonymous') {
    const back = requested === undefined ? '/attiva-accesso' : `/attiva-accesso?next=${encodeURIComponent(next)}`;
    redirect(`/accedi?next=${encodeURIComponent(back)}`);
  }
  return (
    <main>
      <h1>Proteggi il tuo accesso</h1>
      {state === 'protected' ? (
        <p>
          Il tuo accesso è già protetto. <a href={next}>Continua</a>
        </p>
      ) : null}
      {state === 'sign-out-needed' ? (
        <>
          <p>Hai già un metodo di accesso sicuro: esci e rientra con la passkey o con l&apos;app di autenticazione.</p>
          <SignOutButton />
        </>
      ) : null}
      {state === 'admin-enrollment' ? (
        <p>
          Il primo metodo di accesso di un amministratore della piattaforma si attiva con un link di registrazione della
          passkey: chiedine uno nuovo all&apos;assistenza.
        </p>
      ) : null}
      {state === 'confirm-email' ? (
        <>
          <p>
            Prima di attivare il primo metodo di accesso, conferma dalla tua email: ti mandiamo un link da aprire in
            questo browser.
          </p>
          <RequestLinkButton />
        </>
      ) : null}
      {state === 'enroll' ? <ActivationPanel next={next} /> : null}
    </main>
  );
}

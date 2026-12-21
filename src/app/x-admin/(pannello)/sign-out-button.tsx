'use client';
// «Esci» del pannello (07 §Area e accesso; 03 §Better Auth, /sign-out su admin; ADM-T01, nota (8) del piano): chiude la
// sessione con /sign-out (la riga si cancella e il cookie scade), poi va al login del pannello. Se /sign-out non
// riesce (errore del server, rete assente) la pagina resta dov'è, con il motivo in un role="alert": la sessione è
// ancora valida e non si finge l'uscita (dalla revisione di ADM-T01, come x-app/invito/[token]/invitation-actions.tsx).
import { useState } from 'react';
import { authClient, errorMessage } from '@/lib/auth-client';

const SIGN_OUT_FAILED = 'Uscita non riuscita: riprova.';

export function SignOutButton() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSignOut() {
    setBusy(true);
    setError(null);
    try {
      const { error: failure } = await authClient.signOut();
      if (failure) {
        setError(errorMessage(failure, SIGN_OUT_FAILED));
        return;
      }
      // Navigazione completa, non del router: nessuna pagina del pannello resta nella cache del client.
      window.location.assign(new URL('/accedi', window.location.origin).href);
    } catch {
      setError(SIGN_OUT_FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" onClick={() => void onSignOut()} disabled={busy}>
        Esci
      </button>
      {error === null ? null : <p role="alert">{error}</p>}
    </>
  );
}

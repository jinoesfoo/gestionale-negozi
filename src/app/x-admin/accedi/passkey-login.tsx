'use client';
// Il pulsante di login del pannello: la sola passkey, senza «Ricordami» (ADM-001, ACC-007; ADM-T01, nota (8) del
// piano). Senza `?rememberMe=1` l'hook di sessionPolicy scrive rememberMe falso. Un errore di rete, che il client lancia
// invece di restituirlo, finisce nello stesso role="alert" (dalla terza revisione di ADM-T01).
import { useState } from 'react';
import { authClient, errorMessage } from '@/lib/auth-client';

const NETWORK_FAILED = 'Collegamento non riuscito: controlla la connessione e riprova.';

export function PasskeyLogin() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onPasskey() {
    setBusy(true);
    setError(null);
    try {
      const { error: failure } = await authClient.signIn.passkey();
      if (failure) {
        setError(errorMessage(failure, 'Accesso con la passkey non riuscito.'));
        return;
      }
      window.location.assign(new URL('/', window.location.origin).href);
    } catch {
      // Rete assente o risposta non leggibile: il client lancia invece di restituire l'errore.
      setError(NETWORK_FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p>Il pannello si apre solo con la passkey registrata dal link di nomina.</p>
      <button type="button" onClick={() => void onPasskey()} disabled={busy}>
        Entra con la passkey
      </button>
      {error === null ? null : <p role="alert">{error}</p>}
    </>
  );
}

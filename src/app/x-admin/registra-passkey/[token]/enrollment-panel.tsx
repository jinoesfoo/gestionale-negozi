'use client';
// La conferma del link e la registrazione della passkey (ADM-011; ADM-T01, nota (8) del piano): prima
// admin-enrollment/start, che consuma il link e apre la sessione enrollment (30 minuti, solo per registrare la passkey),
// poi la cerimonia della passkey; a registrazione avvenuta la sessione si chiude e si entra da /accedi. Se la cerimonia
// non riesce (annullata, dispositivo senza verifica), il pulsante la ripete con la stessa sessione, senza il link. Un
// errore di rete, che il client lancia invece di restituirlo, finisce nello stesso role="alert" (dalla terza revisione
// di ADM-T01).
import Link from 'next/link';
import { useState } from 'react';
import { authClient, errorMessage } from '@/lib/auth-client';

/** Il nome della passkey registrata dal link, uguale per tutti gli amministratori. */
const PASSKEY_NAME = 'Passkey del pannello';

const NETWORK_FAILED = 'Collegamento non riuscito: controlla la connessione e riprova.';

type Step = 'confirm' | 'started' | 'done';

export function EnrollmentPanel({ token }: { token: string }) {
  const [step, setStep] = useState<Step>('confirm');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onConfirm() {
    setBusy(true);
    setError(null);
    try {
      if (step === 'confirm') {
        const { error: failure } = await authClient.$fetch('/admin-enrollment/start', {
          method: 'POST',
          body: { token },
        });
        if (failure) {
          setError(errorMessage(failure, 'Link non più valido: chiedi un link nuovo.'));
          return;
        }
        setStep('started');
      }
      const { error: failure } = await authClient.passkey.addPasskey({ name: PASSKEY_NAME });
      if (failure) {
        setError(errorMessage(failure, 'Registrazione della passkey non riuscita: riprova.'));
        return;
      }
      setStep('done');
    } catch {
      // Rete assente o risposta non leggibile: il client lancia invece di restituire l'errore.
      setError(NETWORK_FAILED);
    } finally {
      setBusy(false);
    }
  }

  if (step === 'done') {
    return (
      <p role="status">
        Passkey registrata: entra con la passkey. <Link href="/accedi">Vai all&apos;accesso del pannello</Link>
      </p>
    );
  }
  return (
    <>
      <button type="button" onClick={() => void onConfirm()} disabled={busy}>
        Conferma e registra la passkey
      </button>
      {error === null ? null : <p role="alert">{error}</p>}
    </>
  );
}

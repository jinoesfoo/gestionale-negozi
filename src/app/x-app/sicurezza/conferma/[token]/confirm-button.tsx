'use client';
// Il pulsante della conferma (03 ACC-008; ACC-T03): factor-enroll/confirm abilita la sessione di questo browser per 10
// minuti, poi si torna alla pagina di attivazione.
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { authClient, errorMessage } from '@/lib/auth-client';

export function ConfirmButton({ token }: { token: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function confirm() {
    setBusy(true);
    setError(null);
    const { error: failure } = await authClient.$fetch('/factor-enroll/confirm', { method: 'POST', body: { token } });
    if (failure) {
      setBusy(false);
      return setError(
        errorMessage(failure, 'Il link non è più valido: chiedine uno nuovo dalla pagina di attivazione.'),
      );
    }
    router.push('/attiva-accesso');
  }
  return (
    <>
      <button type="button" disabled={busy} onClick={() => void confirm()}>
        Conferma
      </button>
      {error === null ? null : <p role="alert">{error}</p>}
    </>
  );
}

'use client';
// Il modulo della nuova password (03 ACC-013 e ACC-002; ACC-T04, nota (8)(e) del piano e note (h) e (l) della fase
// test): /reset-password con il token del link. Le regole della password le controlla il server, lunghezza compresa:
// il campo non ha minLength, che fermerebbe l'invio con il solo avviso del browser, così una password sotto i 10
// caratteri riceve nella pagina il messaggio italiano di PASSWORD_TOO_SHORT. Better Auth controlla la password prima di
// consumare il token: dopo una password rifiutata (troppo corta, trapelata) lo stesso link vale ancora. Con 400
// INVALID_TOKEN (link già usato o scaduto) il modulo lascia il posto al messaggio e a un link, non un rimando
// automatico, per chiederne un altro; dopo il cambio, che chiude tutte le sessioni dell'utente, il link ad /accedi.
import { type FormEvent, useState } from 'react';
import { authClient, errorMessage } from '@/lib/auth-client';
import { useHydrated } from '@/lib/use-hydrated';

type Step = 'form' | 'done' | 'invalid';

export function ResetPasswordForm({ token }: { token: string }) {
  const [step, setStep] = useState<Step>('form');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Prima dell'idratazione i pulsanti delle azioni restano disattivati (ACC-015).
  const hydrated = useHydrated();

  async function reset(newPassword: string) {
    setBusy(true);
    setError(null);
    try {
      const { error: failure } = await authClient.resetPassword({ newPassword, token });
      if (failure) {
        setError(errorMessage(failure, 'Non è stato possibile impostare la password: chiedi un nuovo link.'));
        if (failure.code === 'INVALID_TOKEN') setStep('invalid');
        return;
      }
      setStep('done');
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void reset(String(new FormData(event.currentTarget).get('newPassword') ?? ''));
  }

  if (step === 'done') {
    return (
      <p role="status">
        La password è cambiata e tutte le sessioni aperte sono state chiuse.{' '}
        <a href="/accedi">Entra con la nuova password</a>
      </p>
    );
  }

  if (step === 'invalid') {
    return (
      <>
        <p role="alert">{error}</p>
        <p>
          <a href="/recupera-password">Chiedi un nuovo link</a>
        </p>
      </>
    );
  }

  return (
    <form method="post" onSubmit={onSubmit}>
      <label>
        Nuova password
        <input name="newPassword" type="password" autoComplete="new-password" required />
      </label>
      <button type="submit" disabled={busy || !hydrated}>
        Imposta la password
      </button>
      {error === null ? null : <p role="alert">{error}</p>}
    </form>
  );
}

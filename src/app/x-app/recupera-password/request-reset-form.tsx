'use client';
// Il modulo della richiesta del link di recupero (03 ACC-013; ACC-T04, nota (8)(e) del piano e nota (h) della fase
// test): /request-password-reset con la sola email, senza redirectTo, che Better Auth controllerebbe con l'elenco delle
// origini. Il link dell'email porta a /recupera-password/<token>; il callback GET /reset-password/:token non si usa.
// Dopo la risposta, uguale per ogni email, il messaggio dice di controllare anche lo spam e che un altro link si può
// chiedere dopo 2 minuti (platform.passwordReset.minIntervalSeconds, passati dalla pagina): una richiesta fatta prima
// non manda nulla.
import { type FormEvent, useState } from 'react';
import { authClient, errorMessage } from '@/lib/auth-client';
import { useHydrated } from '@/lib/use-hydrated';

/** «1 minuto», «2 minuti». */
const minutes = (count: number) => `${count} ${count === 1 ? 'minuto' : 'minuti'}`;

export function RequestResetForm({ linkMinutes, intervalMinutes }: { linkMinutes: number; intervalMinutes: number }) {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Prima dell'idratazione i pulsanti delle azioni restano disattivati (ACC-015).
  const hydrated = useHydrated();

  async function request(email: string) {
    setBusy(true);
    setSent(false);
    setError(null);
    try {
      const { error: failure } = await authClient.requestPasswordReset({ email });
      if (failure) {
        return setError(
          errorMessage(failure, "Non è stato possibile chiedere il link: controlla l'indirizzo email e riprova."),
        );
      }
      setSent(true);
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void request(String(new FormData(event.currentTarget).get('email') ?? ''));
  }

  return (
    <form method="post" onSubmit={onSubmit}>
      <label>
        Email
        <input name="email" type="email" autoComplete="username" required />
      </label>
      <button type="submit" disabled={busy || !hydrated}>
        Invia il link
      </button>
      {sent ? (
        <p role="status">
          Se l&apos;indirizzo corrisponde a un account, ti abbiamo mandato un link per scegliere una nuova password:
          vale {minutes(linkMinutes)}. Se non lo trovi, controlla anche nella posta indesiderata (spam). Un altro link
          si può chiedere dopo {minutes(intervalMinutes)}.
        </p>
      ) : null}
      {error === null ? null : <p role="alert">{error}</p>}
    </form>
  );
}

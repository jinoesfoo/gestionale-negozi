'use client';
// Il modulo di login (03 ACC-003, ACC-007; ACC-T03). «Ricordami» vale per ogni metodo: per la password lo legge Better
// Auth dal corpo di /sign-in/email; per la passkey la pagina lo manda come `?rememberMe=1` nella query di
// /passkey/verify-authentication, dove lo legge l'hook di sessionPolicy. Il dispositivo fidato del TOTP non si usa.
// «Password dimenticata?» porta a /recupera-password (ACC-013; ACC-T04, nota (8)(e) del piano e nota (l) della fase
// test).
import { type FormEvent, useState } from 'react';
import { authClient, errorMessage } from '@/lib/auth-client';
import { useHydrated } from '@/lib/use-hydrated';

type Step = 'credentials' | 'totp' | 'backup';

export function LoginForm({ next }: { next: string }) {
  const [step, setStep] = useState<Step>('credentials');
  const [rememberMe, setRememberMe] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Prima dell'idratazione i pulsanti delle azioni restano disattivati (ACC-015).
  const hydrated = useHydrated();

  const done = () => window.location.assign(next);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  }

  function onPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => {
      const { data, error: failure } = await authClient.signIn.email({
        email: String(form.get('email') ?? ''),
        password: String(form.get('password') ?? ''),
        rememberMe,
      });
      if (failure) return setError(errorMessage(failure, 'Email o password non corrette.'));
      if (data && 'twoFactorRedirect' in data && data.twoFactorRedirect) return setStep('totp');
      done();
    });
  }

  function onPasskey() {
    void run(async () => {
      const { error: failure } = await authClient.signIn.passkey({
        fetchOptions: rememberMe ? { query: { rememberMe: '1' } } : {},
      });
      if (failure) return setError(errorMessage(failure, 'Accesso con la passkey non riuscito.'));
      done();
    });
  }

  function onCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get('code') ?? '').trim();
    void run(async () => {
      const { error: failure } =
        step === 'totp'
          ? await authClient.twoFactor.verifyTotp({ code })
          : await authClient.twoFactor.verifyBackupCode({ code });
      if (failure) return setError(errorMessage(failure, 'Codice non valido.'));
      done();
    });
  }

  const alert = error === null ? null : <p role="alert">{error}</p>;

  if (step !== 'credentials') {
    return (
      <form method="post" onSubmit={onCode}>
        <label>
          {step === 'totp' ? "Codice dell'app di autenticazione" : 'Codice di recupero'}
          <input name="code" autoComplete="one-time-code" inputMode={step === 'totp' ? 'numeric' : 'text'} required />
        </label>
        <button type="submit" disabled={busy || !hydrated}>
          Verifica
        </button>
        {step === 'totp' ? (
          <button type="button" onClick={() => setStep('backup')}>
            Usa un codice di recupero
          </button>
        ) : null}
        {alert}
      </form>
    );
  }

  return (
    <form method="post" onSubmit={onPassword}>
      <label>
        Email
        <input name="email" type="email" autoComplete="username webauthn" required />
      </label>
      <label>
        Password
        <input name="password" type="password" autoComplete="current-password" required />
      </label>
      <p>
        <a href="/recupera-password">Password dimenticata?</a>
      </p>
      <label>
        <input type="checkbox" checked={rememberMe} onChange={(event) => setRememberMe(event.target.checked)} />
        Ricordami
      </label>
      <button type="submit" disabled={busy || !hydrated}>
        Entra
      </button>
      <button type="button" onClick={onPasskey} disabled={busy || !hydrated}>
        Entra con la passkey
      </button>
      {alert}
    </form>
  );
}

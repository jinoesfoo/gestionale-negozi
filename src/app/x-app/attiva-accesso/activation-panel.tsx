'use client';
// Le azioni della pagina di attivazione (03 ACC-003 e ACC-008; ACC-T03). La passkey si registra con il client di
// Better Auth; il TOTP si attiva con /two-factor/enable, che Better Auth protegge con la password dell'account, e si
// conferma con il codice dell'app (verify-totp): la sessione viene promossa sul posto e si prosegue senza nuovo login.
// Nessun QR (nota (6) del piano): la chiave a gruppi di 4 caratteri e il link otpauth://. Dopo la verifica la pagina
// mostra i codici di recupero restituiti da /two-factor/enable, una volta sola, e prosegue solo con «Li ho salvati»
// (03, riga di ACC-T03, nota del ritorno al piano dalla revisione): restano nella memoria della pagina, il progetto non
// li salva né li manda altrove.
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { authClient, errorMessage } from '@/lib/auth-client';

/** La chiave base32 del link otpauth://, a gruppi di 4 caratteri. */
function groupedSecret(totpURI: string): string {
  const secret = new URL(totpURI).searchParams.get('secret') ?? '';
  return secret.match(/.{1,4}/g)?.join(' ') ?? '';
}

export function ActivationPanel({ next }: { next: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [totp, setTotp] = useState<'closed' | 'password' | 'code' | 'backup-codes'>('closed');
  const [totpURI, setTotpURI] = useState<string | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[]>([]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  }

  /**
   * Mostra l'errore; se la finestra del primo fattore è scaduta a pagina aperta (403
   * FACTOR_ENROLL_CONFIRMATION_REQUIRED), ricarica la pagina, che passa a «conferma dalla tua email» con il pulsante del
   * link invece di un errore (ACC-003).
   */
  function fail(failure: { code?: string; message?: string; status?: number } | null | undefined, fallback: string) {
    if (failure?.code === 'FACTOR_ENROLL_CONFIRMATION_REQUIRED') return router.refresh();
    setError(errorMessage(failure, fallback));
  }

  function onPasskey() {
    void run(async () => {
      const result = await authClient.passkey.addPasskey({ name: 'Passkey' });
      const failure = result?.error;
      if (failure) return fail(failure, 'Registrazione della passkey non riuscita.');
      window.location.assign(next);
    });
  }

  function onPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get('password') ?? '');
    void run(async () => {
      const { data, error: failure } = await authClient.twoFactor.enable({ password });
      if (failure || !data || !('totpURI' in data) || typeof data.totpURI !== 'string') {
        return fail(failure, "Attivazione dell'app di autenticazione non riuscita.");
      }
      setTotpURI(data.totpURI);
      setBackupCodes('backupCodes' in data && Array.isArray(data.backupCodes) ? data.backupCodes.map(String) : []);
      setTotp('code');
    });
  }

  function onCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get('code') ?? '').trim();
    void run(async () => {
      const { error: failure } = await authClient.twoFactor.verifyTotp({ code });
      if (failure) return fail(failure, 'Codice non valido.');
      if (backupCodes.length === 0) return window.location.assign(next);
      setTotp('backup-codes');
    });
  }

  if (totp === 'backup-codes') {
    return (
      <section>
        <p>
          L&apos;app di autenticazione è attiva. Questi sono i tuoi codici di recupero: ognuno vale per un solo accesso,
          se non hai il telefono. Si vedono solo adesso: scrivili su carta o salvali fuori dal telefono.
        </p>
        <ul aria-label="Codici di recupero">
          {backupCodes.map((code) => (
            <li key={code}>
              <code>{code}</code>
            </li>
          ))}
        </ul>
        <button type="button" onClick={() => window.location.assign(next)}>
          Li ho salvati
        </button>
      </section>
    );
  }

  return (
    <section>
      <p>Entra con l&apos;impronta o il volto: la passkey resta sul tuo dispositivo e sostituisce i codici.</p>
      <button type="button" onClick={onPasskey} disabled={busy}>
        Attiva la passkey
      </button>
      {totp === 'closed' ? (
        <button type="button" onClick={() => setTotp('password')} disabled={busy}>
          Usa un&apos;app di autenticazione
        </button>
      ) : null}
      {totp === 'password' ? (
        <form onSubmit={onPassword}>
          <label>
            Password
            <input name="password" type="password" autoComplete="current-password" required />
          </label>
          <button type="submit" disabled={busy}>
            Mostra la chiave
          </button>
        </form>
      ) : null}
      {totp === 'code' && totpURI !== null ? (
        <form onSubmit={onCode}>
          <p>
            Aggiungi questa chiave all&apos;app di autenticazione:{' '}
            <code aria-label="Chiave segreta">{groupedSecret(totpURI)}</code>
          </p>
          <p>
            <a href={totpURI}>Apri nell&apos;app di autenticazione</a>
          </p>
          <label>
            Codice
            <input name="code" autoComplete="one-time-code" inputMode="numeric" required />
          </label>
          <button type="submit" disabled={busy}>
            Verifica
          </button>
        </form>
      ) : null}
      {error === null ? null : <p role="alert">{error}</p>}
    </section>
  );
}

export function SignOutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void authClient.signOut().finally(() => router.push('/accedi'));
      }}
    >
      Esci
    </button>
  );
}

/**
 * «Invia il link» di «conferma dalla tua email». L'errore segue la regola di errorMessage, come gli altri errori delle
 * pagine (03, riga di ACC-T03, nota (m) della quinta revisione): un guasto mostra il messaggio del servizio, un codice
 * noto il suo testo, altrimenti il testo di riserva.
 */
export function RequestLinkButton() {
  const [state, setState] = useState<'idle' | 'busy' | 'sent' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  async function request() {
    setState('busy');
    setError(null);
    const { error: failure } = await authClient.$fetch('/factor-enroll/request', { method: 'POST', body: {} });
    if (failure) {
      setError(errorMessage(failure, 'Non siamo riusciti a mandare il link: riprova fra un minuto.'));
      return setState('error');
    }
    setState('sent');
  }
  return (
    <>
      <button type="button" disabled={state === 'busy'} onClick={() => void request()}>
        Invia il link
      </button>
      {state === 'sent' ? (
        <p role="status">Ti abbiamo mandato il link: aprilo in questo browser entro 15 minuti.</p>
      ) : null}
      {state === 'error' && error !== null ? <p role="alert">{error}</p> : null}
    </>
  );
}

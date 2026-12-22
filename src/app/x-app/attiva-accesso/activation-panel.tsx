'use client';
// Le azioni della pagina di attivazione (03 ACC-003 e ACC-008; ACC-T03). I flussi di aggiunta sono quelli comuni con
// /sicurezza (_components/factor-flows.tsx; ACC-T04b, nota (6) del piano): la passkey, registrata senza nome (il nome
// lo dà il server, dal dispositivo), e il TOTP, con la password dell'account, la chiave, il codice dell'app e i codici
// di recupero fino a «Li ho salvati». La verifica promuove sul posto la sessione: alla fine si prosegue verso `next`,
// senza nuovo login. Tutti i pulsanti restano disattivati finché la pagina non è idratata, così un clic prima del
// JavaScript non va perso (03 ACC-015; ACC-T08, revisione e piano rivisto, punto 2).
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { authClient, errorMessage } from '@/lib/auth-client';
import { useHydrated } from '@/lib/use-hydrated';
import { type FlowFailure, registerPasskey, TotpSetupSteps, useTotpSetup } from '../_components/factor-flows';

export function ActivationPanel({ next }: { next: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hydrated = useHydrated();
  const blocked = busy || !hydrated;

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
  function fail(failure: FlowFailure, fallback: string) {
    if (failure?.code === 'FACTOR_ENROLL_CONFIRMATION_REQUIRED') return router.refresh();
    setError(errorMessage(failure, fallback));
  }

  const totp = useTotpSetup({
    run: (action) => void run(action),
    fail,
    onDone: () => window.location.assign(next),
  });

  function onPasskey() {
    void run(async () => {
      const failure = await registerPasskey();
      if (failure) return fail(failure, 'Registrazione della passkey non riuscita.');
      window.location.assign(next);
    });
  }

  if (totp.step === 'backup-codes') {
    return (
      <section>
        <TotpSetupSteps setup={totp} busy={busy} />
      </section>
    );
  }

  return (
    <section>
      <p>Entra con l&apos;impronta o il volto: la passkey resta sul tuo dispositivo e sostituisce i codici.</p>
      <button type="button" onClick={onPasskey} disabled={blocked}>
        Attiva la passkey
      </button>
      {totp.step === 'closed' ? (
        <button type="button" onClick={totp.start} disabled={blocked}>
          Usa un&apos;app di autenticazione
        </button>
      ) : null}
      <TotpSetupSteps setup={totp} busy={busy} />
      {error === null ? null : <p role="alert">{error}</p>}
    </section>
  );
}

export function SignOutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const hydrated = useHydrated();
  return (
    <button
      type="button"
      disabled={busy || !hydrated}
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
  const hydrated = useHydrated();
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
      <button type="button" disabled={state === 'busy' || !hydrated} onClick={() => void request()}>
        Invia il link
      </button>
      {state === 'sent' ? (
        <p role="status">Ti abbiamo mandato il link: aprilo in questo browser entro 15 minuti.</p>
      ) : null}
      {state === 'error' && error !== null ? <p role="alert">{error}</p> : null}
    </>
  );
}

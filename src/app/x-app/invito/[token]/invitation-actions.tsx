'use client';
// Le azioni della pagina dell'invito (03 ACC-021, OPS-048; ACC-T06, punto (5)(a) del piano e nota della fase codice):
// - con la sessione di un altro utente, al caricamento chiude la sessione (sign-out), poi mostra «Sei entrato come
//   <email>: per accettare l'invito la sessione è stata chiusa.» e prosegue come senza sessione, senza ricaricare la
//   pagina, così l'avviso resta da leggere;
// - con la sessione della stessa email, «Accetta l'invito»;
// - senza sessione, con l'account, il link ad /accedi che torna all'invito; senza account, «Nome», «Password» e «Crea
//   l'account e accetta».
// Per un invito da titolare il modulo ha una casella per clausola delle condizioni (TERMS), con il testo della clausola
// come etichetta: il server rifiuta l'accettazione senza tutte le caselle (TERMS_REQUIRED), con il suo messaggio. Dopo
// l'accettazione la pagina va su `redirect` (/n/<slug>) con una navigazione completa, che porta il cookie della
// sessione nuova.
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { TERMS } from '@/config/terms';
import { authClient, errorMessage } from '@/lib/auth-client';
import { useHydrated } from '@/lib/use-hydrated';

type SessionKind = { kind: 'same' } | { kind: 'other'; email: string } | { kind: 'none' };

interface InvitationActionsProps {
  token: string;
  needsTerms: boolean;
  session: SessionKind;
  accountExists: boolean;
}

export function InvitationActions({ token, needsTerms, session, accountExists }: InvitationActionsProps) {
  const signOut = useSignOutOther(session.kind === 'other');
  // Prima dell'idratazione i pulsanti delle azioni restano disattivati (ACC-015).
  const hydrated = useHydrated();
  if (session.kind === 'same') return <AcceptForm token={token} needsTerms={needsTerms} newAccount={false} />;
  if (session.kind === 'other') {
    if (signOut.state === 'pending') return <p>Chiusura della sessione in corso…</p>;
    if (signOut.state === 'failed') {
      return (
        <>
          <p role="alert">{signOut.error}</p>
          <button type="button" onClick={signOut.retry} disabled={!hydrated}>
            Riprova
          </button>
        </>
      );
    }
  }
  return (
    <>
      {session.kind === 'other' ? (
        <p role="status">Sei entrato come {session.email}: per accettare l&apos;invito la sessione è stata chiusa.</p>
      ) : null}
      {accountExists ? (
        <p>
          Hai già un account: entra per accettare.{' '}
          <a href={`/accedi?next=${encodeURIComponent(`/invito/${token}`)}`}>Entra</a>
        </p>
      ) : (
        <AcceptForm token={token} needsTerms={needsTerms} newAccount />
      )}
    </>
  );
}

type SignOutState = { state: 'idle' | 'pending' | 'done'; error: null } | { state: 'failed'; error: string };

/** La chiusura della sessione di un altro utente, una volta al caricamento (anche con il doppio effetto di StrictMode). */
function useSignOutOther(needed: boolean): SignOutState & { retry: () => void } {
  const [status, setStatus] = useState<SignOutState>(
    needed ? { state: 'pending', error: null } : { state: 'idle', error: null },
  );
  const started = useRef(false);

  const signOut = useCallback(async () => {
    const { error } = await authClient.signOut();
    setStatus(
      error
        ? { state: 'failed', error: errorMessage(error, 'Non è stato possibile chiudere la sessione: riprova.') }
        : { state: 'done', error: null },
    );
  }, []);

  useEffect(() => {
    if (!needed || started.current) return;
    started.current = true;
    void signOut();
  }, [needed, signOut]);

  function retry() {
    setStatus({ state: 'pending', error: null });
    void signOut();
  }

  return { ...status, retry };
}

interface AcceptFormProps {
  token: string;
  needsTerms: boolean;
  /** Senza account: il modulo chiede nome e password e crea l'account. */
  newAccount: boolean;
}

type AcceptResponse = { status: boolean; redirect: string };

function AcceptForm({ token, needsTerms, newAccount }: AcceptFormProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Prima dell'idratazione i pulsanti delle azioni restano disattivati (ACC-015).
  const hydrated = useHydrated();
  const nameId = useId();
  const passwordId = useId();

  async function accept(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    const { data, error: failure } = await authClient.$fetch<AcceptResponse>('/invites/accept', {
      method: 'POST',
      body,
    });
    if (failure || !data) {
      setError(errorMessage(failure, "Non è stato possibile accettare l'invito: riprova."));
      setBusy(false);
      return;
    }
    // Il pulsante resta disattivato fino alla pagina del negozio.
    window.location.assign(data.redirect);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body: Record<string, unknown> = { token };
    if (newAccount) {
      body.name = String(form.get('name') ?? '');
      body.password = String(form.get('password') ?? '');
    }
    if (needsTerms) {
      body.terms = { version: TERMS.version, clauses: form.getAll('clause').map(String) };
    }
    void accept(body);
  }

  return (
    <form method="post" onSubmit={onSubmit}>
      {newAccount ? (
        <>
          <label htmlFor={nameId}>Nome</label>
          <input id={nameId} name="name" type="text" autoComplete="name" required />
          <label htmlFor={passwordId}>Password</label>
          <input id={passwordId} name="password" type="password" autoComplete="new-password" required />
        </>
      ) : null}
      {needsTerms ? (
        <fieldset>
          <legend>Clausole da approvare una per una</legend>
          {TERMS.clauses.map((clause) => (
            <label key={clause.id}>
              <input type="checkbox" name="clause" value={clause.id} />
              {clause.text}
            </label>
          ))}
        </fieldset>
      ) : null}
      <button type="submit" disabled={busy || !hydrated}>
        {newAccount ? "Crea l'account e accetta" : "Accetta l'invito"}
      </button>
      {error === null ? null : <p role="alert">{error}</p>}
    </form>
  );
}

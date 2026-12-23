'use client';
// Il modulo di accettazione della pagina /n/<slug>/condizioni (08 OPS-048; OPS-T11), solo per il titolare: una casella
// per clausola da approvare una per una (artt. 1341-1342 c.c.), con il testo della clausola come etichetta, e il
// pulsante «Accetta le condizioni», che invia l'azione acceptTerms (useActionState). Un errore (clausole mancanti)
// mostra il messaggio in un elemento role="alert"; riuscita, l'azione riporta al gestionale.
import { useActionState } from 'react';
import type { TermsClause } from '@/config/terms';
import type { TermsFormState } from './actions';

interface TermsFormProps {
  action: (state: TermsFormState, formData: FormData) => Promise<TermsFormState>;
  clausesTitle: string;
  clauses: readonly TermsClause[];
}

export function TermsForm({ action, clausesTitle, clauses }: TermsFormProps) {
  const [state, formAction, pending] = useActionState(action, undefined);
  return (
    <form action={formAction} aria-label="Accettazione delle condizioni">
      <fieldset>
        <legend>{clausesTitle}</legend>
        {clauses.map((clause) => (
          <p key={clause.id}>
            <label>
              <input type="checkbox" name="clause" value={clause.id} />
              {clause.text}
            </label>
          </p>
        ))}
      </fieldset>
      <button type="submit" disabled={pending}>
        Accetta le condizioni
      </button>
      {state === undefined ? null : <p role="alert">{state.message}</p>}
    </form>
  );
}

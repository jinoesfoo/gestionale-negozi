'use client';
// Il modulo dei dati fiscali della pagina Impostazioni (05 BIL-017; BIL-T06): ragione sociale, partita IVA, codice
// fiscale, codice destinatario SDI, PEC e indirizzo (via, città, CAP, provincia), già compilati con i valori salvati.
// Con settings.manage invia l'azione saveFiscalData (useActionState): riuscita, «Dati fiscali salvati.» in un elemento
// role="status"; un campo sbagliato mostra il suo messaggio accanto al campo. Senza il permesso i campi sono in sola
// lettura e il pulsante non c'è. React azzera il modulo a ogni invio: dopo un errore i campi riprendono come valori
// predefiniti quelli appena inviati, così chi compila non perde ciò che ha scritto; dopo un salvataggio riuscito i
// valori salvati, che la pagina rende di nuovo (dalla revisione di BIL-T06, come in ADM-T01).
import { useActionState, useId } from 'react';
import type { FiscalField } from '@/server/billing/fiscal-data';
import type { FiscalFormState } from './actions';

export type FiscalValues = Readonly<Record<FiscalField, string>>;

interface FiscalFormProps {
  action: (state: FiscalFormState, formData: FormData) => Promise<FiscalFormState>;
  values: FiscalValues;
  canManage: boolean;
}

const FIELDS: readonly { name: FiscalField; label: string; autoComplete?: string }[] = [
  { name: 'legalName', label: 'Ragione sociale', autoComplete: 'organization' },
  { name: 'vatNumber', label: 'Partita IVA' },
  { name: 'taxCode', label: 'Codice fiscale' },
  { name: 'sdiCode', label: 'Codice destinatario SDI' },
  { name: 'pec', label: 'PEC', autoComplete: 'email' },
  { name: 'street', label: 'Via e numero civico', autoComplete: 'street-address' },
  { name: 'city', label: 'Città', autoComplete: 'address-level2' },
  { name: 'zip', label: 'CAP', autoComplete: 'postal-code' },
  { name: 'province', label: 'Provincia', autoComplete: 'address-level1' },
];

/** L'esito dell'azione e, dopo un errore, i valori appena inviati. */
interface LocalState {
  result: FiscalFormState;
  sent: FiscalValues | null;
}

const INITIAL: LocalState = { result: undefined, sent: null };

/** I valori dei campi inviati con il modulo. */
function sentValues(formData: FormData): FiscalValues {
  return Object.fromEntries(
    FIELDS.map((field) => [field.name, String(formData.get(field.name) ?? '')]),
  ) as FiscalValues;
}

export function FiscalForm({ action, values, canManage }: FiscalFormProps) {
  const [local, formAction, pending] = useActionState(async (previous: LocalState, formData: FormData) => {
    const result = await action(previous.result, formData);
    return { result, sent: result !== undefined && !result.ok ? sentValues(formData) : null };
  }, INITIAL);
  const state = local.result;
  const shown = local.sent ?? values;
  const baseId = useId();
  const errors = state !== undefined && !state.ok ? state.errors : {};

  return (
    <form action={formAction} aria-label="Dati fiscali">
      {FIELDS.map((field) => {
        const id = `${baseId}-${field.name}`;
        const error = errors[field.name];
        return (
          <p key={field.name}>
            <label htmlFor={id}>{field.label}</label>{' '}
            <input
              id={id}
              name={field.name}
              defaultValue={shown[field.name]}
              autoComplete={field.autoComplete}
              readOnly={!canManage}
              aria-invalid={error === undefined ? undefined : true}
              aria-describedby={error === undefined ? undefined : `${id}-errore`}
            />
            {error === undefined ? null : <span id={`${id}-errore`}> {error}</span>}
          </p>
        );
      })}
      {canManage ? (
        <button type="submit" disabled={pending}>
          Salva i dati fiscali
        </button>
      ) : null}
      {state?.ok === true ? <p role="status">Dati fiscali salvati.</p> : null}
      {state !== undefined && !state.ok ? (
        <p role="alert">Alcuni dati non sono validi: correggi i campi indicati.</p>
      ) : null}
    </form>
  );
}

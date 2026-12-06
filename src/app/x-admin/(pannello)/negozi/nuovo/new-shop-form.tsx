'use client';
// Il modulo «Nuovo negozio» (07 ADM-003, ADM-010; ADM-T01, nota (9) del piano): nome, sottodominio ed email del
// titolare obbligatori; dati fiscali e indirizzo facoltativi; «Negozio di prova». L'esito riuscito sta in un elemento
// role="status", il sottodominio già usato in un role="alert", gli errori dei campi accanto ai campi. React azzera il
// modulo a ogni invio: dopo un errore i campi riprendono come valori predefiniti quelli che l'azione rimanda (values),
// dopo la creazione restano vuoti per il negozio successivo (dalla revisione di ADM-T01).
import { useActionState } from 'react';
import type { CreateShopFormField, CreateShopState, CreateShopValues } from './state';

const INITIAL: CreateShopState = { status: 'idle' };

const NO_VALUES: CreateShopValues = {};

interface FieldProps {
  name: Exclude<CreateShopFormField, 'isTest'>;
  label: string;
  values: CreateShopValues;
  error?: string;
  type?: string;
  required?: boolean;
  autoComplete?: string;
}

function Field({ name, label, values, error, type = 'text', required = false, autoComplete = 'off' }: FieldProps) {
  const errorId = `${name}-errore`;
  return (
    <p>
      <label htmlFor={name}>{label}</label>{' '}
      <input
        id={name}
        name={name}
        type={type}
        defaultValue={values[name] ?? ''}
        required={required}
        autoComplete={autoComplete}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : errorId}
      />
      {error === undefined ? null : <span id={errorId}> {error}</span>}
    </p>
  );
}

export function NewShopForm({
  action,
  testShopsAllowed,
}: {
  action: (state: CreateShopState, formData: FormData) => Promise<CreateShopState>;
  testShopsAllowed: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL);
  const errors = state.status === 'invalid' ? state.errors : {};
  const values = state.status === 'invalid' || state.status === 'subdomain_taken' ? state.values : NO_VALUES;

  return (
    <>
      {state.status === 'created' ? (
        <p role="status">
          Negozio creato: {state.subdomain}.{' '}
          {state.emailQueued
            ? "L'invito è stato mandato al titolare."
            : "L'email d'invito non è partita: il negozio e l'invito restano, e l'invito si potrà rimandare dal dettaglio del negozio."}
        </p>
      ) : null}
      {state.status === 'subdomain_taken' ? <p role="alert">Sottodominio già usato: scegline un altro.</p> : null}
      {state.status === 'invalid' ? <p role="alert">Controlla i campi segnati.</p> : null}
      <form action={formAction}>
        <fieldset>
          <legend>Negozio</legend>
          <Field name="name" label="Nome" values={values} error={errors.name} required />
          <Field name="subdomain" label="Sottodominio" values={values} error={errors.subdomain} required />
          <Field
            name="ownerEmail"
            label="Email del titolare"
            type="email"
            values={values}
            error={errors.ownerEmail}
            required
            autoComplete="off"
          />
        </fieldset>
        <fieldset>
          <legend>Dati fiscali (facoltativi)</legend>
          <Field name="legalName" label="Ragione sociale" values={values} error={errors.legalName} />
          <Field name="vatNumber" label="Partita IVA" values={values} error={errors.vatNumber} />
          <Field name="taxCode" label="Codice fiscale" values={values} error={errors.taxCode} />
          <Field name="sdiCode" label="Codice SDI" values={values} error={errors.sdiCode} />
          <Field name="pec" label="PEC" type="email" values={values} error={errors.pec} />
        </fieldset>
        <fieldset>
          <legend>Indirizzo (facoltativo)</legend>
          <Field name="street" label="Via" values={values} />
          <Field name="city" label="Città" values={values} />
          <Field name="zip" label="CAP" values={values} />
          <Field name="province" label="Provincia" values={values} />
        </fieldset>
        <p>
          <label>
            <input name="isTest" type="checkbox" defaultChecked={values.isTest === 'on'} disabled={!testShopsAllowed} />{' '}
            Negozio di prova
          </label>
          {errors.isTest === undefined ? null : <span> {errors.isTest}</span>}
        </p>
        <button type="submit" disabled={pending}>
          Crea negozio
        </button>
      </form>
    </>
  );
}

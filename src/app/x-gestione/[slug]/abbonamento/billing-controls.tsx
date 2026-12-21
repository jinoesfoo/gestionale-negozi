'use client';
// I comandi della pagina Abbonamento (05 §Endpoint, BIL-002, BIL-003, BIL-004, BIL-017; BIL-T06), solo per chi ha
// billing.manage. Ogni comando manda un POST JSON a /n/<slug>/api/billing/<…> (il browser aggiunge l'Origin, NEG-011)
// e la route ricontrolla accesso e permesso:
// - senza abbonamento: la scelta del piano (radio) e dei moduli acquistabili (caselle) e «Abbonati» → checkout; con
//   { url } il browser va su Stripe; con FISCAL_DATA_REQUIRED va alle impostazioni (?da=abbonamento);
// - con un abbonamento: «Cambia piano» → plan, «Aggiungi <modulo>» e «Togli <modulo>» → modules, poi la pagina si
//   ricarica su ?modifica=inviata (navigazione completa: anche il menu dei moduli si aggiorna), che dice che piano e
//   moduli si aggiornano alla conferma di Stripe: li scrive billing.sync poco dopo (dalla revisione di BIL-T06);
//   «Metodo di pagamento e ricevute» → portal, poi il browser va sul portale di Stripe, da cui si annulla anche
//   l'abbonamento a fine periodo (05 BIL-003), come dice la frase accanto al pulsante.
// Un errore mostra il messaggio della risposta in un elemento role="alert".
import { useId, useState } from 'react';

export interface PriceOption {
  code: string;
  name: string;
  /** Il prezzo mensile già scritto, per esempio «49,00 €». */
  price: string;
}

interface BillingControlsProps {
  slug: string;
  hasSubscription: boolean;
  plans: PriceOption[];
  modules: PriceOption[];
  currentPlan: string | null;
  purchasedModules: string[];
}

type Reply = { status: number; body: { url?: unknown; code?: unknown; message?: unknown } };

async function post(slug: string, path: string, body: unknown): Promise<Reply> {
  const response = await fetch(`/n/${slug}/api/billing/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const parsed = (await response.json().catch(() => ({}))) as Reply['body'];
  return { status: response.status, body: parsed };
}

const FALLBACK = 'Operazione non riuscita: riprova tra qualche minuto.';

export function BillingControls({
  slug,
  hasSubscription,
  plans,
  modules,
  currentPlan,
  purchasedModules,
}: BillingControlsProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [chosenPlan, setChosenPlan] = useState(plans[0]?.code ?? '');
  const [chosenModules, setChosenModules] = useState<string[]>([]);
  const otherPlans = plans.filter((plan) => plan.code !== currentPlan);
  const [nextPlan, setNextPlan] = useState(otherPlans[0]?.code ?? '');
  const planSelectId = useId();

  async function run(path: string, body: unknown, onSuccess: (reply: Reply) => void) {
    setBusy(true);
    setError(null);
    try {
      const reply = await post(slug, path, body);
      if (reply.status === 200) {
        onSuccess(reply);
        return;
      }
      if (reply.body.code === 'FISCAL_DATA_REQUIRED') {
        window.location.assign(new URL(`/n/${slug}/impostazioni?da=abbonamento`, window.location.origin).href);
        return;
      }
      setError(typeof reply.body.message === 'string' ? reply.body.message : FALLBACK);
    } catch {
      setError(FALLBACK);
    }
    setBusy(false);
  }

  const goTo = (reply: Reply) => {
    if (typeof reply.body.url === 'string') window.location.assign(reply.body.url);
  };
  const reload = () =>
    window.location.assign(new URL(`/n/${slug}/abbonamento?modifica=inviata`, window.location.origin).href);

  const alert = error === null ? null : <p role="alert">{error}</p>;

  if (!hasSubscription) {
    return (
      <section aria-label="Scegli l'abbonamento">
        <h2>Scegli il piano</h2>
        <fieldset>
          <legend>Piano</legend>
          {plans.map((plan) => (
            <label key={plan.code}>
              <input
                type="radio"
                name="plan"
                value={plan.code}
                checked={chosenPlan === plan.code}
                onChange={() => setChosenPlan(plan.code)}
              />{' '}
              {plan.name} — {plan.price} al mese
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Moduli aggiuntivi</legend>
          {modules.map((entry) => (
            <label key={entry.code}>
              <input
                type="checkbox"
                name="modules"
                value={entry.code}
                checked={chosenModules.includes(entry.code)}
                onChange={(event) =>
                  setChosenModules((current) =>
                    event.target.checked ? [...current, entry.code] : current.filter((code) => code !== entry.code),
                  )
                }
              />{' '}
              {entry.name} — {entry.price} al mese
            </label>
          ))}
        </fieldset>
        <button
          type="button"
          disabled={busy || chosenPlan === ''}
          onClick={() => run('checkout', { plan: chosenPlan, modules: chosenModules }, goTo)}
        >
          Abbonati
        </button>
        {alert}
      </section>
    );
  }

  return (
    <section aria-label="Gestisci l'abbonamento">
      {otherPlans.length > 0 ? (
        <div>
          <label htmlFor={planSelectId}>Nuovo piano</label>{' '}
          <select id={planSelectId} value={nextPlan} onChange={(event) => setNextPlan(event.target.value)}>
            {otherPlans.map((plan) => (
              <option key={plan.code} value={plan.code}>
                {plan.name} — {plan.price} al mese
              </option>
            ))}
          </select>{' '}
          <button type="button" disabled={busy} onClick={() => run('plan', { plan: nextPlan }, reload)}>
            Cambia piano
          </button>
        </div>
      ) : null}
      <ul aria-label="Moduli aggiuntivi">
        {modules.map((entry) => {
          const active = purchasedModules.includes(entry.code);
          return (
            <li key={entry.code}>
              {entry.name} — {entry.price} al mese{' '}
              <button
                type="button"
                disabled={busy}
                onClick={() => run('modules', active ? { remove: entry.code } : { add: entry.code }, reload)}
              >
                {active ? `Togli ${entry.name}` : `Aggiungi ${entry.name}`}
              </button>
            </li>
          );
        })}
      </ul>
      <p>
        <button type="button" disabled={busy} onClick={() => run('portal', {}, goTo)}>
          Metodo di pagamento e ricevute
        </button>{' '}
        Dal portale di Stripe puoi anche annullare l’abbonamento a fine periodo.
      </p>
      {alert}
    </section>
  );
}

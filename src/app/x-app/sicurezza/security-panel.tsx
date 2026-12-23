'use client';
// La pagina /sicurezza nel browser (03 ACC-006, ACC-003 e ACC-008; r. 18, r. 34, r. 105 e r. 122; ACC-T04b, note (5)
// e (6) del piano e nota (c) della fase test). Riceve solo lo stato di securityPageState e lo mostra in tre sezioni,
// ciascuna una regione con il nome del suo titolo (<section aria-labelledby> con il suo <h2>):
// - «Sessioni attive»: prima la corrente («questa sessione», con «Esci»), poi le altre per ultima attività (l'ordine lo
//   dà il server); ogni sessione è una voce di elenco con dispositivo, luogo («app» o «pannello di amministrazione»),
//   inizio, ultima attività e indirizzo IP; «Chiudi» su ciascuna delle altre (POST /api/account/sessions/revoke, per
//   id) e «Chiudi tutte le altre sessioni» (/revoke-other-sessions).
// - «Metodi di accesso»: una voce per passkey (nome e data di creazione) e, con il TOTP attivo, la voce «App di
//   autenticazione», ciascuna con «Rimuovi»; «Aggiungi una passkey» e, con il TOTP spento, «Attiva l'app di
//   autenticazione», con i flussi di /attiva-accesso (_components/factor-flows.tsx): la passkey senza nome, il TOTP
//   fino a «Li ho salvati». Attivazione e rimozione del TOTP chiedono la password dell'account. A chi non ha ancora un
//   fattore la pagina propone /attiva-accesso.
// - «Numero di recupero»: il numero mascherato, oppure «nessun numero»; «Modifica» apre un solo campo, il telefono,
//   sempre vuoto, con «Salva»; «Rimuovi il numero» (POST /api/account/recovery-phone con phone null).
// I pulsanti seguono lo stato calcolato sul server (nota (5) del piano: per «Rimuovi» prima l'ultimo fattore, poi la
// regola della sessione); uno non permesso è disattivato e la sua sezione spiega perché con un testo visibile. La
// difesa resta sul server. Nessuna azione chiede conferma. Gli errori sono un testo visibile della sezione
// (errorMessage, anche per le risposte di /api/account/*, lette come { code, message, status }). Dopo un'azione
// riuscita la pagina ricarica il suo stato (router.refresh()), e così dopo un rifiuto che dice che lo stato mostrato
// non vale più (401, 403, 404, 409: sessione scaduta, regola di ACC-008, sessione o passkey sparita, account in
// reimpostazione), chiudendo i campi aperti della sezione. Date e ore nel fuso di Roma (00 §7) con timeZone esplicito:
// uguali nel server e nel browser, qualunque sia il loro fuso.
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { platform } from '@/config/platform';
import { authClient, errorMessage } from '@/lib/auth-client';
import { useHydrated } from '@/lib/use-hydrated';
import type { ButtonState, SecurityPageState, SecurityPasskey, SecuritySession } from '@/server/auth/account';
import {
  type FlowFailure,
  registerPasskey,
  type TotpSetupOptions,
  TotpSetupSteps,
  useTotpSetup,
} from '../_components/factor-flows';
import { SignOutButton } from '../attiva-accesso/activation-panel';

const DATE = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const TIME = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' });

/** La data gg/mm/aaaa nel fuso di Roma, da una data ISO. */
const romeDate = (iso: string) => DATE.format(new Date(iso));

/** «gg/mm/aaaa alle hh:mm» nel fuso di Roma, da una data ISO. */
const romeDateTime = (iso: string) => `${romeDate(iso)} alle ${TIME.format(new Date(iso))}`;

/** «di meno di 5 minuti»: l'accesso recente chiesto da ACC-008 e dal cambio del numero. */
const RECENT = `di meno di ${platform.factors.recentAuthMinutes} minuti`;

/** Gli stati di un rifiuto che dice che lo stato mostrato dalla pagina non vale più. */
const STALE_STATUSES: ReadonlySet<number> = new Set([401, 403, 404, 409]);

/**
 * I codici di un rifiuto che dipende da ciò che l'utente ha scritto, non dallo stato della pagina, anche se arrivano con
 * uno di quegli stati: un codice TOTP sbagliato è un 401 INVALID_CODE di /two-factor/verify-totp, e il passo del codice
 * resta aperto con la stessa chiave, come su /attiva-accesso (rilievo della revisione di ACC-T04b).
 */
const INPUT_CODES: ReadonlySet<string> = new Set(['INVALID_CODE']);

/** true se il rifiuto dice che lo stato mostrato dalla pagina non vale più. */
function isStaleFailure(failure: FlowFailure): boolean {
  if (failure?.status === undefined || !STALE_STATUSES.has(failure.status)) return false;
  return !INPUT_CODES.has(failure.code ?? '');
}

/** Il codice della spiegazione di un pulsante disattivato. */
type DenialCode = Extract<ButtonState, { allowed: false }>['code'];

/** Le spiegazioni dei metodi di accesso, nell'ordine in cui si mostrano. */
const HINT_ORDER: readonly DenialCode[] = [
  'LAST_FACTOR',
  'RECENT_STRONG_AUTH_REQUIRED',
  'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
];

const methodHintId = (code: DenialCode) => `metodi-spiegazione-${code.toLowerCase().replaceAll('_', '-')}`;
const PHONE_HINT_ID = 'numero-spiegazione';

/** L'id della spiegazione di un pulsante disattivato, per aria-describedby. */
const describedBy = (button: ButtonState) => (button.allowed ? undefined : methodHintId(button.code));

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/**
 * POST JSON a un endpoint dell'account (/api/account/*): null con una risposta 2xx, altrimenti l'errore { code,
 * message, status } letto dal corpo. Una chiamata che non arriva al server dà stato 500 senza codice, come il client di
 * Better Auth con catchAllError, e quindi il messaggio del servizio.
 */
async function postAccount(path: string, body: unknown): Promise<FlowFailure> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return { status: 500 };
  }
  if (response.ok) return null;
  const parsed: unknown = await response.json().catch(() => null);
  const fields = isRecord(parsed) ? parsed : {};
  return {
    status: response.status,
    code: typeof fields.code === 'string' ? fields.code : undefined,
    message: typeof fields.message === 'string' ? fields.message : undefined,
  };
}

/**
 * Le azioni di una sezione: occupata e ultimo errore. `run` toglie l'errore precedente ed esegue l'azione (un'eccezione
 * imprevista mostra il messaggio del servizio); `fail` mostra l'errore con errorMessage, o il testo dato, e se lo stato
 * mostrato non vale più chiude i campi aperti (onStale) e ricarica lo stato. La sezione è «occupata» anche finché la
 * pagina non è idratata (ACC-015): i pulsanti delle azioni restano disattivati.
 */
function useSectionActions(onStale?: () => void) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    void action()
      .catch(() => setError(errorMessage({ status: 500 }, '')))
      .finally(() => setBusy(false));
  }

  function fail(failure: FlowFailure, fallback: string, message: string = errorMessage(failure, fallback)) {
    setError(message);
    if (isStaleFailure(failure)) {
      onStale?.();
      router.refresh();
    }
  }

  return { busy: busy || !hydrated, error, run, fail, refresh: () => router.refresh() };
}

/** L'errore dell'ultima azione della sezione, se c'è. */
function ActionError({ error }: { error: string | null }) {
  return error === null ? null : <p role="alert">{error}</p>;
}

export function SecurityPanel({ state }: { state: SecurityPageState }) {
  return (
    <>
      <SessionsSection sessions={state.sessions} />
      <MethodsSection state={state} />
      <RecoverySection state={state} />
    </>
  );
}

// --- Sessioni attive ---

function SessionsSection({ sessions }: { sessions: SecuritySession[] }) {
  const { busy, error, run, fail, refresh } = useSectionActions();
  const hasOthers = sessions.some((session) => !session.current);

  function close(sessionId: string) {
    run(async () => {
      const failure = await postAccount('/api/account/sessions/revoke', { sessionId });
      if (failure) return fail(failure, 'La sessione non è stata chiusa: riprova.');
      refresh();
    });
  }

  function closeOthers() {
    run(async () => {
      const { error: failure } = await authClient.revokeOtherSessions();
      if (failure) return fail(failure, 'Le altre sessioni non sono state chiuse: riprova.');
      refresh();
    });
  }

  return (
    <section aria-labelledby="sessioni-attive">
      <h2 id="sessioni-attive">Sessioni attive</h2>
      <p>I browser e i dispositivi da cui è aperto il tuo account. Se non ne riconosci uno, chiudi la sua sessione.</p>
      <ul>
        {sessions.map((session) => (
          <li key={session.id}>
            <p>
              <strong>{session.device}</strong>
              {session.current ? ' (questa sessione)' : null}
            </p>
            <dl>
              <dt>Dove</dt>
              <dd>{session.place === 'admin' ? 'pannello di amministrazione' : 'app'}</dd>
              <dt>Inizio</dt>
              <dd>{romeDateTime(session.startedAt)}</dd>
              <dt>Ultima attività</dt>
              <dd>{romeDateTime(session.lastActivityAt)}</dd>
              <dt>Indirizzo IP</dt>
              <dd>{session.ip ?? 'non registrato'}</dd>
            </dl>
            {session.current ? (
              <SignOutButton />
            ) : (
              <button type="button" onClick={() => close(session.id)} disabled={busy}>
                Chiudi
              </button>
            )}
          </li>
        ))}
      </ul>
      {hasOthers ? (
        <button type="button" onClick={closeOthers} disabled={busy}>
          Chiudi tutte le altre sessioni
        </button>
      ) : (
        <p>Non ci sono altre sessioni aperte.</p>
      )}
      <ActionError error={error} />
    </section>
  );
}

// --- Metodi di accesso ---

/** Il testo della voce di una passkey: il nome che le ha dato il server e la data di creazione. */
function passkeyText(passkey: SecurityPasskey): string {
  const name = passkey.name === null ? 'Passkey senza nome' : `Passkey «${passkey.name}»`;
  const created =
    passkey.createdAt === null ? 'data di creazione non nota' : `creata il ${romeDate(passkey.createdAt)}`;
  return `${name}, ${created}`;
}

/** La spiegazione di un pulsante dei metodi di accesso disattivato. */
function methodHint(code: DenialCode, { isPlatformAdmin, needsFirstFactor }: SecurityPageState): string {
  if (code === 'LAST_FACTOR') return "Questo è l'ultimo metodo di accesso: aggiungine prima un altro.";
  if (code === 'FACTOR_ENROLL_CONFIRMATION_REQUIRED') {
    return (
      'Per attivare il primo metodo di accesso da questa sessione serve la conferma del link che ti mandiamo per ' +
      'email: chiedilo dalla pagina di attivazione.'
    );
  }
  if (isPlatformAdmin && needsFirstFactor) {
    return (
      'Il primo metodo di accesso di un amministratore della piattaforma si attiva con un link di registrazione ' +
      "della passkey: chiedine uno all'assistenza."
    );
  }
  return isPlatformAdmin
    ? 'Per aggiungere o togliere un metodo di accesso di un amministratore della piattaforma serve un accesso con la ' +
        `passkey ${RECENT}: esci e rientra con la passkey.`
    : "Per aggiungere o togliere un metodo di accesso serve un accesso con la passkey o con l'app di autenticazione " +
        `${RECENT}: esci e rientra.`;
}

/** Le spiegazioni dei pulsanti disattivati che la sezione mostra, una per codice. */
function methodHints(state: SecurityPageState): { code: DenialCode; text: string }[] {
  const { buttons, passkeys, totpEnabled } = state;
  const shown: [visible: boolean, button: ButtonState][] = [
    [passkeys.length > 0, buttons.removePasskey],
    [totpEnabled, buttons.removeTotp],
    [true, buttons.addPasskey],
    [!totpEnabled, buttons.addTotp],
  ];
  const codes = new Set<DenialCode>();
  for (const [visible, button] of shown) if (visible && !button.allowed) codes.add(button.code);
  return HINT_ORDER.filter((code) => codes.has(code)).map((code) => ({ code, text: methodHint(code, state) }));
}

/** L'attivazione del TOTP nella sezione, con i passi di /attiva-accesso; «Annulla» la chiude prima dei codici. */
function TotpActivation({
  busy,
  onCancel,
  ...options
}: Omit<TotpSetupOptions, 'initialStep'> & { busy: boolean; onCancel: () => void }) {
  const totp = useTotpSetup({ ...options, initialStep: 'password' });
  return (
    <div>
      <TotpSetupSteps setup={totp} busy={busy} />
      {totp.step === 'backup-codes' ? null : (
        <button type="button" onClick={onCancel} disabled={busy}>
          Annulla
        </button>
      )}
    </div>
  );
}

function MethodsSection({ state }: { state: SecurityPageState }) {
  const [activatingTotp, setActivatingTotp] = useState(false);
  const [removingTotp, setRemovingTotp] = useState(false);
  const { busy, error, run, fail, refresh } = useSectionActions(() => {
    setActivatingTotp(false);
    setRemovingTotp(false);
  });
  const { passkeys, totpEnabled, buttons } = state;

  function addPasskey() {
    run(async () => {
      const failure = await registerPasskey();
      if (failure) return fail(failure, 'Registrazione della passkey non riuscita.');
      refresh();
    });
  }

  function removePasskey(id: string) {
    run(async () => {
      const { error: failure } = await authClient.passkey.deletePasskey({ id });
      if (!failure) return refresh();
      // Già rimossa, per esempio da un'altra scheda: il testo di PASSKEY_NOT_FOUND è quello del login.
      if (failure.code === 'PASSKEY_NOT_FOUND') return fail(failure, '', 'Questa passkey era già stata rimossa.');
      fail(failure, 'La passkey non è stata rimossa: riprova.');
    });
  }

  function removeTotp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get('password') ?? '');
    run(async () => {
      const { error: failure } = await authClient.twoFactor.disable({ password });
      if (failure) return fail(failure, "L'app di autenticazione non è stata rimossa: riprova.");
      setRemovingTotp(false);
      refresh();
    });
  }

  return (
    <section aria-labelledby="metodi-di-accesso">
      <h2 id="metodi-di-accesso">Metodi di accesso</h2>
      {state.needsFirstFactor ? (
        <p>
          Non hai ancora un metodo di accesso sicuro: la passkey, con l&apos;impronta o il volto, oppure l&apos;app di
          autenticazione. <a href="/attiva-accesso?next=%2Fsicurezza">Attivane uno</a>
        </p>
      ) : null}
      {passkeys.length > 0 || totpEnabled ? (
        <ul>
          {passkeys.map((passkey) => (
            <li key={passkey.id}>
              {passkeyText(passkey)}{' '}
              <button
                type="button"
                onClick={() => removePasskey(passkey.id)}
                disabled={!buttons.removePasskey.allowed || busy}
                aria-describedby={describedBy(buttons.removePasskey)}
              >
                Rimuovi
              </button>
            </li>
          ))}
          {totpEnabled ? (
            <li>
              App di autenticazione, attiva{' '}
              <button
                type="button"
                onClick={() => setRemovingTotp(true)}
                disabled={!buttons.removeTotp.allowed || busy}
                aria-describedby={describedBy(buttons.removeTotp)}
              >
                Rimuovi
              </button>
              {removingTotp && buttons.removeTotp.allowed ? (
                <form method="post" onSubmit={removeTotp}>
                  <label>
                    Password
                    <input name="password" type="password" autoComplete="current-password" required />
                  </label>
                  <button type="submit" disabled={busy}>
                    Rimuovi l&apos;app di autenticazione
                  </button>{' '}
                  <button type="button" onClick={() => setRemovingTotp(false)} disabled={busy}>
                    Annulla
                  </button>
                </form>
              ) : null}
            </li>
          ) : null}
        </ul>
      ) : null}
      {totpEnabled || activatingTotp ? null : <p>L&apos;app di autenticazione non è attiva.</p>}
      <div>
        <button
          type="button"
          onClick={addPasskey}
          disabled={!buttons.addPasskey.allowed || busy}
          aria-describedby={describedBy(buttons.addPasskey)}
        >
          Aggiungi una passkey
        </button>{' '}
        {totpEnabled || activatingTotp ? null : (
          <button
            type="button"
            onClick={() => setActivatingTotp(true)}
            disabled={!buttons.addTotp.allowed || busy}
            aria-describedby={describedBy(buttons.addTotp)}
          >
            Attiva l&apos;app di autenticazione
          </button>
        )}
      </div>
      {activatingTotp ? (
        <TotpActivation
          busy={busy}
          run={run}
          fail={fail}
          onDone={() => {
            setActivatingTotp(false);
            refresh();
          }}
          onCancel={() => setActivatingTotp(false)}
        />
      ) : null}
      {methodHints(state).map((hint) => (
        <p key={hint.code} id={methodHintId(hint.code)}>
          {hint.text}
        </p>
      ))}
      <ActionError error={error} />
    </section>
  );
}

// --- Numero di recupero ---

/** La spiegazione di «Modifica» e «Rimuovi il numero» disattivati (r. 122): rientrare con la passkey o il TOTP. */
function phoneHint({ isPlatformAdmin, needsFirstFactor }: SecurityPageState): string {
  if (isPlatformAdmin) {
    return (
      'Per cambiare il numero di recupero di un amministratore della piattaforma serve un accesso con la passkey ' +
      `${RECENT}: esci e rientra con la passkey.`
    );
  }
  const rule =
    "Per cambiare il numero di recupero serve un accesso con la passkey o con l'app di autenticazione " + RECENT;
  return needsFirstFactor
    ? `${rule}: attiva prima uno dei due metodi, poi esci e rientra.`
    : `${rule}: esci e rientra.`;
}

function RecoverySection({ state }: { state: SecurityPageState }) {
  const [editing, setEditing] = useState(false);
  const { busy, error, run, fail, refresh } = useSectionActions(() => setEditing(false));
  const { phone } = state;
  const allowed = state.buttons.changePhone.allowed;
  const hint = allowed ? undefined : PHONE_HINT_ID;

  /** POST /api/account/recovery-phone: il numero scritto nel campo, oppure null per toglierlo. */
  function send(value: string | null, fallback: string) {
    run(async () => {
      const failure = await postAccount('/api/account/recovery-phone', { phone: value });
      if (failure) return fail(failure, fallback);
      setEditing(false);
      refresh();
    });
  }

  function onSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    send(String(new FormData(event.currentTarget).get('phone') ?? ''), 'Il numero non è stato salvato: riprova.');
  }

  return (
    <section aria-labelledby="numero-di-recupero">
      <h2 id="numero-di-recupero">Numero di recupero</h2>
      <p>
        Se perdi tutti i metodi di accesso, l&apos;assistenza ti richiama a questo numero per verificare che sei tu. Qui
        se ne vedono solo le ultime 4 cifre.
      </p>
      <p>{phone === null ? 'Nessun numero salvato.' : `Numero: ${phone}`}</p>
      <div>
        <button type="button" onClick={() => setEditing(true)} disabled={!allowed || busy} aria-describedby={hint}>
          Modifica
        </button>{' '}
        {phone === null ? null : (
          <button
            type="button"
            onClick={() => send(null, 'Il numero non è stato rimosso: riprova.')}
            disabled={!allowed || busy}
            aria-describedby={hint}
          >
            Rimuovi il numero
          </button>
        )}
      </div>
      {allowed ? null : <p id={PHONE_HINT_ID}>{phoneHint(state)}</p>}
      {editing && allowed ? (
        <form method="post" onSubmit={onSave}>
          <label>
            Nuovo numero, con il prefisso internazionale (+39 per l&apos;Italia)
            <input name="phone" type="tel" autoComplete="tel" inputMode="tel" required />
          </label>
          <button type="submit" disabled={busy}>
            Salva
          </button>{' '}
          <button type="button" onClick={() => setEditing(false)} disabled={busy}>
            Annulla
          </button>
        </form>
      ) : null}
      <ActionError error={error} />
    </section>
  );
}

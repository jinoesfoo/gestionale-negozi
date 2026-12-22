'use client';
// I flussi di aggiunta dei secondi fattori, comuni a /attiva-accesso e a /sicurezza (03 ACC-003, ACC-006 e ACC-008;
// ACC-T03, note (5) e (6) del piano; ACC-T04b, nota (6) del piano e nota (c) della fase test). Che cosa succede alla
// fine (andare a `next`, ricaricare lo stato della pagina) e come si mostrano gli errori lo decide la pagina.
// - La passkey si registra con il client di Better Auth senza un nome: lo dà il server alla registrazione, dal
//   dispositivo («Chrome su Windows», registration.afterVerification delle opzioni di passkey()), e l'autenticatore
//   mostra l'email dell'account.
// - Il TOTP si attiva con /two-factor/enable, che Better Auth protegge con la password dell'account, e si conferma con
//   il codice dell'app (verify-totp). Nessun QR (nota (6) del piano di ACC-T03): la chiave a gruppi di 4 caratteri e il
//   link otpauth://. Dopo la verifica i codici di recupero restituiti da /two-factor/enable si vedono una volta sola e
//   il flusso finisce solo con «Li ho salvati» (03, riga di ACC-T03, nota del ritorno al piano dalla revisione):
//   restano nella memoria della pagina, il progetto non li salva né li manda altrove.
import { type FormEvent, useState } from 'react';
import { authClient } from '@/lib/auth-client';
import { useHydrated } from '@/lib/use-hydrated';

/** L'errore di una chiamata, nella forma che legge errorMessage; null o undefined se non c'è. */
export type FlowFailure = { code?: string; message?: string; status?: number } | null | undefined;

/** Registra una passkey dal browser, senza nome; restituisce l'errore, oppure null se la registrazione è riuscita. */
export async function registerPasskey(): Promise<FlowFailure> {
  const result = await authClient.passkey.addPasskey();
  return result?.error ?? null;
}

/** I passi dell'attivazione del TOTP: chiuso, password dell'account, chiave e codice, codici di recupero. */
export type TotpStep = 'closed' | 'password' | 'code' | 'backup-codes';

export interface TotpSetupOptions {
  /** Esegue un'azione con lo stato «occupato» della pagina, dopo aver tolto l'errore precedente. */
  run: (action: () => Promise<void>) => void;
  /** Mostra (o gestisce) l'errore di un passo, con il testo di riserva della pagina. */
  fail: (failure: FlowFailure, fallback: string) => void;
  /** La fine del flusso: la verifica senza codici di recupero, oppure «Li ho salvati». */
  onDone: () => void;
  /** Il passo iniziale: chiuso finché la pagina non apre il flusso, oppure subito la password. */
  initialStep?: 'closed' | 'password';
}

export interface TotpSetup {
  step: TotpStep;
  /** Il link otpauth:// restituito da /two-factor/enable, dal passo del codice. */
  totpURI: string | null;
  backupCodes: string[];
  /** Apre il flusso: il passo della password. */
  start: () => void;
  /** «Li ho salvati»: la fine del flusso. */
  finish: () => void;
  onPassword: (event: FormEvent<HTMLFormElement>) => void;
  onCode: (event: FormEvent<HTMLFormElement>) => void;
}

/** Lo stato e le azioni dell'attivazione del TOTP; i passi si mostrano con TotpSetupSteps. */
export function useTotpSetup({ run, fail, onDone, initialStep = 'closed' }: TotpSetupOptions): TotpSetup {
  const [step, setStep] = useState<TotpStep>(initialStep);
  const [totpURI, setTotpURI] = useState<string | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[]>([]);

  function onPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get('password') ?? '');
    run(async () => {
      const { data, error: failure } = await authClient.twoFactor.enable({ password });
      if (failure || !data || !('totpURI' in data) || typeof data.totpURI !== 'string') {
        return fail(failure, "Attivazione dell'app di autenticazione non riuscita.");
      }
      setTotpURI(data.totpURI);
      setBackupCodes('backupCodes' in data && Array.isArray(data.backupCodes) ? data.backupCodes.map(String) : []);
      setStep('code');
    });
  }

  function onCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get('code') ?? '').trim();
    run(async () => {
      const { error: failure } = await authClient.twoFactor.verifyTotp({ code });
      if (failure) return fail(failure, 'Codice non valido.');
      if (backupCodes.length === 0) return onDone();
      setStep('backup-codes');
    });
  }

  return {
    step,
    totpURI,
    backupCodes,
    start: () => setStep('password'),
    finish: () => onDone(),
    onPassword,
    onCode,
  };
}

/** La chiave base32 del link otpauth://, a gruppi di 4 caratteri. */
function groupedSecret(totpURI: string): string {
  const secret = new URL(totpURI).searchParams.get('secret') ?? '';
  return secret.match(/.{1,4}/g)?.join(' ') ?? '';
}

/**
 * Il passo corrente dell'attivazione del TOTP: il campo «Password» con «Mostra la chiave»; la chiave («Chiave
 * segreta»), il link otpauth://, il campo «Codice» con «Verifica»; l'elenco «Codici di recupero» con «Li ho salvati».
 * Niente con il flusso chiuso.
 */
export function TotpSetupSteps({ setup, busy }: { setup: TotpSetup; busy: boolean }) {
  // Prima dell'idratazione i pulsanti restano disattivati (ACC-015).
  const hydrated = useHydrated();
  const blocked = busy || !hydrated;
  if (setup.step === 'password') {
    return (
      <form method="post" onSubmit={setup.onPassword}>
        <label>
          Password
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        <button type="submit" disabled={blocked}>
          Mostra la chiave
        </button>
      </form>
    );
  }
  if (setup.step === 'code' && setup.totpURI !== null) {
    return (
      <form method="post" onSubmit={setup.onCode}>
        <p>
          Aggiungi questa chiave all&apos;app di autenticazione:{' '}
          <code aria-label="Chiave segreta">{groupedSecret(setup.totpURI)}</code>
        </p>
        <p>
          <a href={setup.totpURI}>Apri nell&apos;app di autenticazione</a>
        </p>
        <label>
          Codice
          <input name="code" autoComplete="one-time-code" inputMode="numeric" required />
        </label>
        <button type="submit" disabled={blocked}>
          Verifica
        </button>
      </form>
    );
  }
  if (setup.step === 'backup-codes') {
    return (
      <>
        <p>
          L&apos;app di autenticazione è attiva. Questi sono i tuoi codici di recupero: ognuno vale per un solo accesso,
          se non hai il telefono. Si vedono solo adesso: scrivili su carta o salvali fuori dal telefono.
        </p>
        <ul aria-label="Codici di recupero">
          {setup.backupCodes.map((code) => (
            <li key={code}>
              <code>{code}</code>
            </li>
          ))}
        </ul>
        <button type="button" onClick={setup.finish}>
          Li ho salvati
        </button>
      </>
    );
  }
  return null;
}

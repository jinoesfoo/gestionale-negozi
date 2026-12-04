// Email del numero di telefono di recupero cambiato (03 ACC-006, r. 34 e r. 122; ACC-T04b, nota (7) del piano e nota
// (a) della fase test): la accoda POST /api/account/recovery-phone dopo la scrittura del numero e della riga
// recovery_phone_changed. Non ha segreti: `at` è l'ora del cambio (ISO), scritta nel fuso di Roma come nelle altre
// email; `before` e `after` sono il numero vecchio e il nuovo già mascherati (maskPhone di
// src/server/auth/recovery-phone.ts: il numero intero non arriva mai al lavoro email.send), scritti così come arrivano,
// oppure null per un numero assente, che l'email scrive «nessuno»; `securityUrl` è il link alla pagina Sicurezza, che
// richiede il login. Se non è stato l'utente, l'email dice di contattare l'assistenza.
import { platform } from '@/config/platform';
import { composeEmail, when } from './compose';

export interface RecoveryPhoneChangedInput {
  data: { at: string; before: string | null; after: string | null; securityUrl: string };
  secrets?: undefined;
}

/** Il numero mascherato così come arriva, oppure «nessuno» se manca. */
function shown(phone: string | null | undefined): string {
  return phone ?? 'nessuno';
}

export function recoveryPhoneChanged({ data }: RecoveryPhoneChangedInput) {
  return composeEmail(`Il numero di telefono di recupero del tuo account ${platform.productName} è cambiato`, [
    `Il numero di telefono di recupero del tuo account ${platform.productName} è stato cambiato ${when(data.at)}.`,
    `Numero precedente: ${shown(data.before)}. Numero nuovo: ${shown(data.after)}. Dei numeri si vedono solo le ` +
      'ultime 4 cifre.',
    "Il numero serve all'assistenza per richiamarti e verificare la tua identità, se chiederai di ripristinare i " +
      'metodi di accesso del tuo account. Se sei stato tu, non devi fare nulla.',
    {
      text:
        "Se non sei stato tu, contatta subito l'assistenza: qualcuno potrebbe essere entrato nel tuo account. Intanto " +
        'apri la pagina Sicurezza e chiudi le sessioni che non riconosci:',
      url: data.securityUrl,
    },
  ]);
}

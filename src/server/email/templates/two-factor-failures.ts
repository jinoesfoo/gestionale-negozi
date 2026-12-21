// Email dei tentativi falliti sul secondo fattore (03 ACC-004; ACC-T04, nota (6) del piano e note (b) e (k) della fase
// test): la accoda l'hook prima di sessionPolicy al decimo tentativo contato nella finestra di 24 ore (o a uno dei
// successivi, se l'accodamento è fallito), una sola volta per finestra. Ogni tentativo arriva da un login con la
// password giusta: l'email invita a cambiarla con il recupero (ACC-013), che chiude anche tutte le sessioni, e porta il
// link alla pagina Sicurezza. `at` è l'ora del tentativo che accoda l'avviso, `attempts` i tentativi contati. Il
// tentativo che accoda l'avviso è contato prima della verifica del codice, e può ancora riuscire (03 r. 25: tutti
// falliti tranne quello eventualmente in corso): il testo dice quindi che almeno `attempts − 1` non sono riusciti, così
// un titolare che entra con il codice giusto proprio a quel tentativo non legge che è fallito.
import { platform } from '@/config/platform';
import { composeEmail, when } from './compose';

export interface TwoFactorFailuresInput {
  data: { at: string; attempts: number; recoveryUrl: string; securityUrl: string };
  secrets?: undefined;
}

export function twoFactorFailures({ data }: TwoFactorFailuresInput) {
  return composeEmail(`Tentativi falliti di accesso al tuo account ${platform.productName}`, [
    `Ci sono stati ${data.attempts} tentativi di accedere al tuo account ${platform.productName} con il codice ` +
      `dell'app di autenticazione o con un codice di recupero, l'ultimo ${when(data.at)}: almeno ` +
      `${data.attempts - 1} non sono riusciti.`,
    {
      text:
        'Per arrivare al codice serve la password giusta: se non sei stato tu, qualcuno conosce la tua password. ' +
        'Cambiala subito con il recupero della password, che chiude anche tutte le sessioni aperte:',
      url: data.recoveryUrl,
    },
    {
      text: 'Nella pagina Sicurezza puoi controllare le sessioni aperte e i metodi di accesso del tuo account:',
      url: data.securityUrl,
    },
  ]);
}

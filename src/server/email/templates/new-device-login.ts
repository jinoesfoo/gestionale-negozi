// Email del login da un browser nuovo (03 ACC-005; ACC-T04, nota (9) del piano e note (b) e (k) della fase test): la
// accoda l'hook di ACC-005 quando la coppia (utente, browser) è nuova. Dice data e ora del login nel fuso di Roma, il
// dispositivo approssimativo («<browser> su <sistema>» da ua-parser-js, oppure «dispositivo sconosciuto»: mai lo
// user-agent grezzo) e, se non è stato l'utente, di chiudere le sessioni dalla pagina Sicurezza, con il link (la pagina
// richiede il login).
import { platform } from '@/config/platform';
import { composeEmail, when } from './compose';

export interface NewDeviceLoginInput {
  data: { at: string; device: string; securityUrl: string };
  secrets?: undefined;
}

export function newDeviceLogin({ data }: NewDeviceLoginInput) {
  return composeEmail(`Nuovo accesso al tuo account ${platform.productName}`, [
    `È stato fatto un accesso al tuo account ${platform.productName} ${when(data.at)} da un browser nuovo ` +
      `(${data.device}).`,
    'Se sei stato tu, non devi fare nulla: questo avviso arriva anche quando entri da un browser già usato di cui hai ' +
      'cancellato i cookie.',
    {
      text: 'Se non sei stato tu, apri la pagina Sicurezza e chiudi le sessioni che non riconosci:',
      url: data.securityUrl,
    },
  ]);
}

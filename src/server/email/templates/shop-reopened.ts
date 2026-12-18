// Email della riapertura del negozio dal pannello (07 ADM-012; ADM-T03, note (6) del piano e (d) della fase test): la
// accoda la riapertura dal pannello, dopo il commit, a ciascun titolare attivo. Dice che il negozio è di nuovo aperto,
// in prova, e ha il link alla pagina del negozio (/n/<sottodominio>). Nessun segreto: il link porta a una pagina che
// richiede il login.
import { platform } from '@/config/platform';
import { composeEmail } from './compose';

export interface ShopReopenedInput {
  data: { shopName: string; shopUrl: string };
  secrets?: undefined;
}

export function shopReopened({ data }: ShopReopenedInput) {
  return composeEmail(`Il negozio ${data.shopName} è di nuovo aperto`, [
    `Il negozio ${data.shopName} su ${platform.productName} è di nuovo aperto, in prova: puoi tornare a usarlo con i ` +
      'dati che aveva al momento della chiusura.',
    { text: 'Entra nel negozio da qui:', url: data.shopUrl },
  ]);
}

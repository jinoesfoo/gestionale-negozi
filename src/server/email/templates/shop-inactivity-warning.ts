// Avviso di inattività ai titolari (07 ADM-013; 05 §Lavori periodici, shops.closeInactiveTrials: «il negozio verrà
// chiuso tra 7 giorni se non lo usi»; ADM-T03, note (6) e (7) del piano e (d) della fase test): lo accoda il lavoro
// shops.closeInactiveTrials a ciascun titolare attivo di un negozio in prova che shops_close_inactive_trials ha appena
// avvisato. Dice che, se non viene usato, il negozio sarà chiuso dal gg/mm/aaaa (`closeOn`, il giorno di Roma
// dell'avviso più 7 giorni, scritto senza passare da Date) e che per tenerlo aperto basta entrare nel gestionale dal
// link (/n/<sottodominio>); poi che cosa succede ai dati dopo la chiusura (platform.closedRetentionDays, la fonte delle
// voci di platform_config). Nessun segreto: il link porta a una pagina che richiede il login.
import { platform } from '@/config/platform';
import { composeEmail } from './compose';
import { writtenDay } from './shop-closed';

export interface ShopInactivityWarningInput {
  data: { shopName: string; closeOn: string; shopUrl: string };
  secrets?: undefined;
}

export function shopInactivityWarning({ data }: ShopInactivityWarningInput) {
  const closeOn = writtenDay(data.closeOn);
  return composeEmail(`Il negozio ${data.shopName} sarà chiuso per inattività`, [
    `Il negozio ${data.shopName} su ${platform.productName} è in prova e non viene usato da molto tempo: se nessuno ` +
      `lo usa, sarà chiuso dal ${closeOn}.`,
    { text: 'Per tenerlo aperto basta entrare nel gestionale del negozio da qui:', url: data.shopUrl },
    `Dopo la chiusura i dati del negozio restano conservati per ${platform.closedRetentionDays} giorni, durante i ` +
      "quali puoi chiedere all'assistenza di riaprirlo; poi saranno cancellati.",
  ]);
}

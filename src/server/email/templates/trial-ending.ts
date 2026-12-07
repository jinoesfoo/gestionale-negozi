// Promemoria della prova che sta per finire (04 MOD-008, MOD-005; MOD-T02, nota (5) del piano): lo accoda il lavoro
// modules.trialReminders a ciascun titolare attivo del negozio, fra 2 e 3 giorni prima della fine della prova. Dice
// modulo, negozio, data e ora della fine nel fuso di Roma, il link alla pagina Abbonamento del negozio per attivare il
// modulo e che, se non lo si attiva, il modulo si disattiva ma i dati restano leggibili ed esportabili (MOD-005).
// Nessun segreto: il link porta a una pagina che richiede il login.
import { composeEmail, when } from './compose';

export interface TrialEndingInput {
  data: { shopName: string; moduleName: string; endsAt: string; billingUrl: string };
  secrets?: undefined;
}

export function trialEnding({ data }: TrialEndingInput) {
  return composeEmail(`La prova di ${data.moduleName} sta per finire`, [
    `La prova del modulo ${data.moduleName} nel negozio ${data.shopName} finisce ${when(data.endsAt)}.`,
    { text: 'Per continuare a usarlo, attivalo dalla pagina Abbonamento del negozio:', url: data.billingUrl },
    'Se non lo attivi, alla fine della prova il modulo si disattiva: i dati inseriti restano leggibili ed ' +
      'esportabili, ma non si possono più modificare.',
  ]);
}

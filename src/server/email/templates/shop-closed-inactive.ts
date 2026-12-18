// Email della chiusura per inattività (07 ADM-013; 05 §Lavori periodici, shops.closeInactiveTrials; ADM-T03, note (6)
// e (7) del piano e (d) della fase test): la accoda il lavoro shops.closeInactiveTrials a ciascun titolare attivo di un
// negozio in prova chiuso da shops_close_inactive_trials, una settimana dopo l'avviso (shop-inactivity-warning.ts).
// Dice che il negozio è stato chiuso per inattività, con la stessa parte di shop-closed.ts sui dati (fino al
// gg/mm/aaaa, poi cancellati), sull'assistenza per riaprirlo e sul link alla pagina del negozio; l'oggetto è diverso da
// quello della chiusura dal pannello. Nessun segreto: il link porta a una pagina che richiede il login.
import { platform } from '@/config/platform';
import { composeEmail } from './compose';
import { closedShopParagraphs, type ShopClosedInput } from './shop-closed';

export function shopClosedInactive({ data }: ShopClosedInput) {
  return composeEmail(`Il negozio ${data.shopName} è stato chiuso per inattività`, [
    `Il negozio ${data.shopName} su ${platform.productName} era in prova e non veniva usato da molto tempo: per ` +
      'questo è stato chiuso per inattività.',
    ...closedShopParagraphs(data),
  ]);
}

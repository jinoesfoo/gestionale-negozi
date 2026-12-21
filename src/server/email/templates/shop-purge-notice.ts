// Avviso della cancellazione del negozio ai titolari (05 BIL-013; BIL-T09, decisione 12 del piano, note della fase
// test e correzioni della revisione del 13/12/2026, punto 1): lo accoda il lavoro shops.purge a ciascun titolare attivo
// di un negozio closed, quando shops_to_purge prenota l'avviso, 3 giorni prima della cancellazione. Dice che il negozio
// è chiuso, da quando dati e file saranno cancellati, «a partire dalle 3:00 del gg/mm/aaaa» (con gli account delle
// persone del negozio senza altri negozi, BIL-013), il link alla pagina del negozio (/n/<sottodominio>, che porta alla
// pagina del negozio chiuso, con il contatto dell'assistenza) e che dopo la cancellazione i dati non si recuperano. Da
// OPS-T08 (08 §Esportazione e nota di BIL-T09; note del piano di OPS-T08, decisione 9) dice anche, in un paragrafo suo
// prima di quello con il link, che fino a prima della stessa ora dello stesso giorno si può scaricare l'esportazione
// completa dei dati dalla pagina del negozio (che per un negozio chiuso porta alla pagina di chiusura, con «Esporta i
// dati»): mai «fino al gg/mm/aaaa», che prometterebbe tutto il giorno. Nessun segreto: il link porta a una pagina che
// richiede il login. `purgeOn` è un giorno (AAAA-MM-GG, la colonna `purge_on date` di shops_to_purge), scritto
// gg/mm/aaaa senza passare da Date: nessun fuso del processo può spostarlo di un giorno. L'ora è quella fissa del giro
// del lavoro, scritta qui una volta sola anche per l'avviso all'amministratore (shop-purge-alert.ts).
import { platform } from '@/config/platform';
import { composeEmail } from './compose';

export interface ShopPurgeNoticeInput {
  data: { shopName: string; purgeOn: string; shopUrl: string };
  secrets?: undefined;
}

const DAY = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;

/**
 * L'ora del giro di shops.purge (SHOPS_PURGE_CRON, le 3:00 di Roma), da cui parte la cancellazione del giorno scritto
 * negli avvisi. È un'ora fissa, non un istante: non passa da Date né da `when()` di compose.ts. Si scrive senza fuso,
 * come negli altri avvisi («il 30/11/2026 alle 13:00»), ma senza zero iniziale («3:00»), mentre `when()` scrive l'ora
 * sempre a due cifre («alle 09:00»). Il modello non la legge dal lavoro, perché i modelli non dipendono dai lavori:
 * l'accordo con la pianificazione lo tiene il test dei modelli, che la legge da SHOPS_PURGE_CRON.
 */
const PURGE_HOUR = '3:00';

/**
 * Il giorno della cancellazione (AAAA-MM-GG) scritto gg/mm/aaaa, con le sole cifre del testo: «2027-01-05» diventa
 * «05/01/2027» qualunque sia il fuso del processo. Un valore in un'altra forma è un errore, senza il valore.
 */
function purgeDay(purgeOn: string): string {
  if (!DAY.test(purgeOn)) throw new RangeError('Giorno della cancellazione non valido: serve una data AAAA-MM-GG.');
  return `${purgeOn.slice(8, 10)}/${purgeOn.slice(5, 7)}/${purgeOn.slice(0, 4)}`;
}

/**
 * Da quando il negozio si cancella, come lo scrivono i due avvisi: «a partire dalle 3:00 del 05/01/2027». «A partire
 * dalle» e non «alle»: il giro può arrivare al negozio qualche minuto dopo, e un negozio non riuscito si riprova la
 * notte dopo; mai prima, nei giri pianificati.
 */
export function purgeStart(purgeOn: string): string {
  return `a partire dalle ${PURGE_HOUR} del ${purgeDay(purgeOn)}`;
}

export function shopPurgeNotice({ data }: ShopPurgeNoticeInput) {
  const start = purgeStart(data.purgeOn);
  return composeEmail(`I dati del negozio ${data.shopName} saranno cancellati ${start}`, [
    `Il negozio ${data.shopName} su ${platform.productName} è chiuso: ${start} i suoi dati e i suoi file saranno ` +
      'cancellati, insieme agli account delle persone del negozio che non fanno parte di altri negozi.',
    `Fino a prima delle ${PURGE_HOUR} del ${purgeDay(data.purgeOn)} puoi scaricare l'esportazione completa dei dati ` +
      'dalla pagina del negozio.',
    { text: "Nella pagina del negozio trovi il contatto dell'assistenza, per qualsiasi domanda:", url: data.shopUrl },
    'Dopo la cancellazione i dati non si potranno più recuperare.',
  ]);
}

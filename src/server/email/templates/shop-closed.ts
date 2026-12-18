// Email della chiusura del negozio dal pannello (07 ADM-012; ADM-T03, note (6) del piano e (d) della fase test): la
// accoda la chiusura dal pannello, dopo il commit, a ciascun titolare attivo. Dice che il negozio è chiuso, che i dati
// restano fino al gg/mm/aaaa (`keepUntil`, il giorno di Roma di closed_at + closedRetentionDays) e poi si cancellano,
// che per riaprirlo si scrive all'assistenza (platform.supportEmail), e ha il link alla pagina del negozio
// (/n/<sottodominio>, che per un negozio chiuso mostra il contatto dell'assistenza). Il motivo della chiusura non c'è:
// i dati non hanno il campo e resta nel registro (scelta dell'utente, 17/12/2026). Le parti sui dati e sull'assistenza
// le usa anche l'email della chiusura per inattività (shop-closed-inactive.ts), e il giorno scritto gg/mm/aaaa anche
// l'avviso di inattività (shop-inactivity-warning.ts). Nessun segreto: il link porta a una pagina che richiede il login.
import { platform } from '@/config/platform';
import { composeEmail, type Paragraph } from './compose';

export interface ShopClosedInput {
  data: { shopName: string; keepUntil: string; shopUrl: string };
  secrets?: undefined;
}

const DAY = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;

/**
 * Un giorno (AAAA-MM-GG) scritto gg/mm/aaaa con le sole cifre del testo, come nell'avviso della cancellazione
 * (shop-purge-notice.ts): «2027-01-16» diventa «16/01/2027» qualunque sia il fuso del processo. Un valore in un'altra
 * forma è un RangeError, senza il valore nel messaggio.
 */
export function writtenDay(day: string): string {
  if (!DAY.test(day)) throw new RangeError('Giorno non valido nei dati dell’email: serve una data AAAA-MM-GG.');
  return `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;
}

/**
 * I paragrafi comuni alle due email di chiusura, dopo il primo: fino a quando restano i dati, come riaprire il negozio
 * (l'unico paragrafo con l'indirizzo dell'assistenza) e il link alla pagina del negozio.
 */
export function closedShopParagraphs(data: ShopClosedInput['data']): Paragraph[] {
  const keepUntil = writtenDay(data.keepUntil);
  return [
    `I dati e i file del negozio restano conservati fino al ${keepUntil}: dopo quel giorno saranno cancellati e non ` +
      'si potranno più recuperare.',
    `Per riaprire il negozio prima del ${keepUntil} scrivi all'assistenza, all'indirizzo ${platform.supportEmail}.`,
    { text: 'La pagina del negozio:', url: data.shopUrl },
  ];
}

export function shopClosed({ data }: ShopClosedInput) {
  return composeEmail(`Il negozio ${data.shopName} è stato chiuso`, [
    `Il negozio ${data.shopName} su ${platform.productName} è stato chiuso dall'amministrazione della piattaforma ` +
      'e non si può più usare.',
    ...closedShopParagraphs(data),
  ]);
}

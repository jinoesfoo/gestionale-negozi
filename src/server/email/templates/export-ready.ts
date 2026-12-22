// Email dell'esportazione pronta (08 OPS-030 e §Esportazione; note del piano di OPS-T08, decisione 6 (i), e «Email e
// cancellazione» della nota della fase test): la accoda il lavoro exports.build, dopo che la riga è diventata ready, solo
// a chi ha chiesto l'esportazione, se è ancora un membro attivo del negozio con data.export. Dice che l'esportazione
// dei dati del negozio è pronta, fino a quando si può scaricare (`expiresAt`, la data ISO della scadenza, scritta
// «il gg/mm/aaaa alle HH:MM» di Roma con when()) e che poi il file si cancella, con il link alla pagina
// /n/<sottodominio>/esporta. Nessun segreto: la pagina richiede il login, e il file si scarica da lì con un link
// firmato di 15 minuti, mai dall'email.
// Per un negozio chiuso il lavoro passa anche `purgeAt` (piano rivisto dopo la prima revisione, R2): la data ISO delle
// 3:00 di Roma del giorno più vicino in cui il negozio, e con lui il file, può essere cancellato. Se viene prima della
// scadenza, l'email non promette la scadenza: dice che il negozio è chiuso e che il file si scarica fino a prima delle
// 3:00 di quel giorno («prima delle 3:00 del gg/mm/aaaa», come l'avviso della cancellazione), quando i dati del negozio
// e il file saranno cancellati. Altrimenti il testo è quello di sempre. Oggetto e link non cambiano.
import { platform } from '@/config/platform';
import { composeEmail, when } from './compose';

export interface ExportReadyInput {
  data: { shopName: string; exportsUrl: string; expiresAt: string; purgeAt?: string };
  secrets?: undefined;
}

/** Il giorno di Roma, gg/mm/aaaa, qualunque sia il fuso del processo. */
const DAY = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/** L'ora del giro di shops.purge (SHOPS_PURGE_CRON), scritta come nell'avviso della cancellazione. */
const PURGE_HOUR = '3:00';

/** Il momento della data ISO, o RangeError se non è una data. */
function instant(value: string, what: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new RangeError(`${what} non valida: serve una data ISO.`);
  return date;
}

export function exportReady({ data }: ExportReadyInput) {
  const expiresAt = instant(data.expiresAt, 'Scadenza dell’esportazione');
  const purgeAt = data.purgeAt === undefined ? null : instant(data.purgeAt, 'Data della cancellazione del negozio');
  const availability =
    purgeAt !== null && purgeAt.getTime() < expiresAt.getTime()
      ? `Il negozio è chiuso: puoi scaricare il file dalla pagina dell'esportazione fino a prima delle ${PURGE_HOUR} ` +
        `del ${DAY.format(purgeAt)}, quando i dati del negozio e il file saranno cancellati.`
      : `Il file scade ${when(data.expiresAt)}: fino ad allora puoi scaricarlo dalla pagina dell'esportazione, poi sarà ` +
        'cancellato.';
  return composeEmail(`L'esportazione dei dati di ${data.shopName} è pronta`, [
    `L'esportazione completa dei dati del negozio ${data.shopName} su ${platform.productName} è pronta.`,
    availability,
    { text: "La pagina dell'esportazione (serve l'accesso al gestionale):", url: data.exportsUrl },
  ]);
}

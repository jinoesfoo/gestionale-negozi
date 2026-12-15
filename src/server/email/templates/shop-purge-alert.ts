// Avvisi della cancellazione dei negozi ad ADMIN_ALERT_EMAIL (05 BIL-013 e §Lavori periodici; BIL-T09, decisioni 2,
// 4, 12 e 13 del piano): li accoda il lavoro shops.purge. Due tipi:
// - purge_notice: un'email per negozio, quando shops_to_purge prenota l'avviso (3 giorni prima della cancellazione),
//   dopo le email ai titolari: id del negozio, sottodominio e da quando il negozio si cancella;
// - purge_failed: una per giro, alla fine, se qualcosa non è riuscito: per ogni negozio una riga con id, passo in
//   italiano (avviso, abbonamento, file, database) e codice d'errore, poi che cosa controllare per ciascun passo.
// Mai nomi di persone né indirizzi (00 §4.2): id e sottodominio del negozio, passo e codice non lo sono. Il giorno è
// scritto come nell'avviso ai titolari, con l'ora del giro del lavoro, «a partire dalle 3:00 del gg/mm/aaaa»
// (correzioni della revisione del 13/12/2026, punto 1), senza passare da Date: il testo viene da shop-purge-notice.ts.
import { composeEmail, type Paragraph } from './compose';
import { purgeStart } from './shop-purge-notice';

/** I passi del lavoro che possono non riuscire, nell'ordine in cui il lavoro li esegue. */
export const SHOP_PURGE_STEPS = ['notice', 'subscription', 'files', 'database'] as const;

export type ShopPurgeStep = (typeof SHOP_PURGE_STEPS)[number];

// Tipi letterali, non interfacce: i dati dei modelli devono valere come Record<string, unknown> (enqueue.ts).
export type ShopPurgeFailure = { shopId: string; step: ShopPurgeStep; code: string };

export type ShopPurgeAlertData =
  | { kind: 'purge_notice'; shopId: string; subdomain: string; purgeOn: string }
  | { kind: 'purge_failed'; failures: readonly ShopPurgeFailure[] };

export interface ShopPurgeAlertInput {
  data: ShopPurgeAlertData;
  secrets?: undefined;
}

/** Il nome di ogni passo nell'avviso, e che cosa controllare quando non riesce. */
const STEPS: Record<ShopPurgeStep, { name: string; check: string }> = {
  notice: {
    name: 'avviso',
    check:
      'Passo avviso: non si sono potuti leggere i titolari del negozio, oppure un’email a un titolare o l’avviso ' +
      'all’amministratore non si è accodato. Il lavoro libera l’avviso, che si riprova la notte dopo, e la ' +
      'cancellazione slitta di conseguenza. Controlla il log del worker e che purge_notice_sent_at del negozio sia ' +
      'vuoto: se non lo è, la liberazione non è riuscita e il negozio sarà cancellato senza che i titolari siano ' +
      'stati avvisati; azzeralo con shops_purge_notice_release.',
  },
  subscription: {
    name: 'abbonamento',
    check:
      'Passo abbonamento: la riga di subscriptions del negozio ha ancora un abbonamento Stripe non terminato, e il ' +
      'codice è il suo stato, oppure la riga non si è potuta leggere; il negozio non è stato toccato. Controlla ' +
      'l’abbonamento nel Dashboard di Stripe e, se è ancora in corso, terminalo: quando la sincronizzazione lo segna ' +
      'come annullato, il negozio si cancella al giro successivo del lavoro.',
  },
  files: {
    name: 'file',
    check:
      'Passo file: la cancellazione dei file del negozio nell’archivio non è riuscita (il codice è quello ' +
      'dell’errore dell’archivio); il database del negozio non è stato toccato, mentre una parte dei file potrebbe ' +
      'essere già cancellata. Controlla l’archivio (variabili S3_* del worker, permessi della chiave, stato del ' +
      'fornitore) e il log del worker: il negozio si riprova la notte dopo.',
  },
  database: {
    name: 'database',
    check:
      'Passo database: i file del negozio sono stati cancellati, ma purge_shop non è riuscita e le righe del negozio ' +
      'sono ancora nel database (il codice è lo SQLSTATE: per esempio 55000, negozio non cancellabile, o P0002, ' +
      'negozio inesistente). Controlla il log del worker e quello del database: il negozio si riprova la notte dopo.',
  },
};

function purgeNotice(data: { shopId: string; subdomain: string; purgeOn: string }) {
  const start = purgeStart(data.purgeOn);
  return composeEmail(`Negozio ${data.subdomain}: cancellazione ${start}`, [
    `Il negozio chiuso ${data.subdomain} sarà cancellato ${start}: le sue righe nel database, tutte le versioni dei ` +
      'suoi file nell’archivio e gli utenti rimasti senza altri negozi.',
    `Id del negozio: ${data.shopId}. Sottodominio: ${data.subdomain}.`,
    'Non serve nessun intervento: la cancellazione la esegue il lavoro shops.purge, e se non riesce arriva un ' +
      'avviso a parte.',
  ]);
}

function purgeFailed(failures: readonly ShopPurgeFailure[]) {
  const count = failures.length;
  const parts: Paragraph[] = [
    count === 1
      ? 'Il lavoro shops.purge non è riuscito ad avvisare o a cancellare 1 negozio chiuso.'
      : `Il lavoro shops.purge non è riuscito ad avvisare o a cancellare ${count} negozi chiusi.`,
    // Una riga per negozio, con id, passo e codice: il solo punto dell'avviso in cui compare l'id.
    ...failures.map(
      (failure) => `Negozio ${failure.shopId}: passo ${STEPS[failure.step].name}, codice ${failure.code}.`,
    ),
    // Che cosa controllare, una volta per ciascun passo non riuscito, nell'ordine del lavoro.
    ...SHOP_PURGE_STEPS.filter((step) => failures.some((failure) => failure.step === step)).map(
      (step) => STEPS[step].check,
    ),
  ];
  return composeEmail(
    count === 1 ? 'Negozi chiusi: 1 cancellazione non riuscita' : `Negozi chiusi: ${count} cancellazioni non riuscite`,
    parts,
  );
}

export function shopPurgeAlert({ data }: ShopPurgeAlertInput) {
  switch (data.kind) {
    case 'purge_notice':
      return purgeNotice(data);
    case 'purge_failed':
      return purgeFailed(data.failures);
    default:
      // Dati arrivati dal lavoro email.send con un tipo che non esiste: un errore, senza il valore.
      throw new Error('Tipo di avviso della cancellazione dei negozi sconosciuto.');
  }
}

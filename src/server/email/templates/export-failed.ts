// Email dell'esportazione non riuscita (08 OPS-030 e §Esportazione; note del piano di OPS-T08, decisione 6 (h) e (i)):
// la accoda il lavoro exports.build all'ultimo tentativo, dopo aver portato la riga a failed, solo a chi ha chiesto
// l'esportazione, se è ancora un membro attivo del negozio con data.export. Dice che l'esportazione dei dati del
// negozio non è riuscita e che si può chiedere di nuovo dalla pagina /n/<sottodominio>/esporta (il link). Nessun
// segreto e nessun dettaglio dell'errore.
import { platform } from '@/config/platform';
import { composeEmail } from './compose';

export interface ExportFailedInput {
  data: { shopName: string; exportsUrl: string };
  secrets?: undefined;
}

export function exportFailed({ data }: ExportFailedInput) {
  return composeEmail(`L'esportazione dei dati di ${data.shopName} non è riuscita`, [
    `L'esportazione dei dati del negozio ${data.shopName} su ${platform.productName} non è riuscita.`,
    { text: "Puoi chiederla di nuovo dalla pagina dell'esportazione:", url: data.exportsUrl },
  ]);
}

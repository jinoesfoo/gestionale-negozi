// Email dell'esportazione pronta (08 OPS-030 e §Esportazione; note del piano di OPS-T08, decisione 6 (i), e «Email e
// cancellazione» della nota della fase test): la accoda il lavoro exports.build, dopo che la riga è diventata ready, solo
// a chi ha chiesto l'esportazione, se è ancora un membro attivo del negozio con data.export. Dice che l'esportazione
// dei dati del negozio è pronta, fino a quando si può scaricare (`expiresAt`, la data ISO della scadenza, scritta
// «il gg/mm/aaaa alle HH:MM» di Roma con when()) e che poi il file si cancella, con il link alla pagina
// /n/<sottodominio>/esporta. Nessun segreto: la pagina richiede il login, e il file si scarica da lì con un link
// firmato di 15 minuti, mai dall'email.
import { platform } from '@/config/platform';
import { composeEmail, when } from './compose';

export interface ExportReadyInput {
  data: { shopName: string; exportsUrl: string; expiresAt: string };
  secrets?: undefined;
}

export function exportReady({ data }: ExportReadyInput) {
  if (Number.isNaN(new Date(data.expiresAt).getTime())) {
    throw new RangeError('Scadenza dell’esportazione non valida: serve una data ISO.');
  }
  return composeEmail(`L'esportazione dei dati di ${data.shopName} è pronta`, [
    `L'esportazione completa dei dati del negozio ${data.shopName} su ${platform.productName} è pronta.`,
    `Il file scade ${when(data.expiresAt)}: fino ad allora puoi scaricarlo dalla pagina dell'esportazione, poi sarà ` +
      'cancellato.',
    { text: "La pagina dell'esportazione (serve l'accesso al gestionale):", url: data.exportsUrl },
  ]);
}

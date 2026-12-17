// L'archivio dei file del processo (app o worker), dalle cinque variabili S3_* che gli schemi di app e worker
// controllano all'avvio (01 §Variabili d'ambiente), creato una volta sola al primo uso: lo usano il salvataggio dei
// documenti della fattura elettronica in invoicing.pollStatus e la route di download della pagina /fatture (05, piano
// rivisto di BIL-T11, R4). storageConfigFromEnv nomina la variabile che manca, mai il valore.
import { createStorage, type Storage, storageConfigFromEnv } from './s3';

let storage: Storage | undefined;

/** L'archivio del processo. */
export function processStorage(): Storage {
  if (storage === undefined) {
    const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = process.env;
    storage = createStorage(
      storageConfigFromEnv({ S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY }),
    );
  }
  return storage;
}

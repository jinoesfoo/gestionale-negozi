// Il lavoro `exports.cleanup`, ogni giorno alle 4:10 di Roma (08 OPS-031 e §Esportazione; 05 §Lavori periodici; 02
// exports_to_expire; note del piano di OPS-T08, decisione 7). Tratta le righe di exports_to_expire() una alla volta,
// dalla più vecchia:
// - ricontrolla la chiave: quella dell'esportazione è sempre shops/<negozio>/exports/<id>.zip (il vincolo CHECK della
//   tabella), e una object_key diversa non si cancella (passo key);
// - cancella tutte le versioni e i delete marker di quella chiave esatta (deleteAllVersions con la chiave senza «/»
//   finale), anche quando object_key è NULL: un'esportazione non riuscita o bloccata può aver lasciato un oggetto, e la
//   chiave si ricostruisce da negozio e id;
// - solo dopo, in withShop come lavoro di sistema, porta la riga a expired se era ready o failed (conta in `expired`) o
//   a failed se era ancora queued o running, cioè bloccata da un lavoro perso (conta in `stale`). Se nel frattempo la
//   riga è cambiata non la tocca e non la conta.
// Un errore su una riga non ferma le altre: la riga resta com'era (con il suo file, se l'archivio non l'ha cancellato) e
// il giro della notte dopo la riprova. Alla fine, se qualcosa non è riuscito, il lavoro termina con un errore che dice
// solo quante righe; il log ha una riga con il passo e il codice di ogni errore, mai id, chiavi o messaggi (00 §4.2).
// I cambi di stato e le cancellazioni dei file sono esenti dal registro (OPS-020, src/config/audit-exempt.ts). Usa il
// pool del processo (nel worker app_worker) e, senza un archivio dato, quello del processo, creato al primo file da
// cancellare. La pianificazione ha i tentativi della coda: ripetere il giro è innocuo. Gestore e pianificazione li
// registra registry.ts.
import { closeExport, type ExportToExpire, exportsToExpire } from '@/server/db/exports-cleanup';
import { deleteAllVersions } from '@/server/storage/delete-all-versions';
import { processStorage } from '@/server/storage/process-storage';
import type { Storage } from '@/server/storage/s3';

/** La coda del lavoro (05 §Lavori periodici; la crea ensureQueues). */
export const EXPORTS_CLEANUP_QUEUE = 'exports.cleanup';
/** Ogni giorno alle 4:10, nel fuso delle pianificazioni (Europe/Rome). */
export const EXPORTS_CLEANUP_CRON = '10 4 * * *';

export interface ExportsCleanupDeps {
  /** L'archivio dei file; senza, quello del processo (variabili S3_*). */
  storage?: Storage;
}

/** L'esito del lavoro in pgboss.job: solo conteggi, nessun dato. */
export interface ExportsCleanupResult {
  /** Le esportazioni ready o failed portate a expired. */
  expired: number;
  /** Le esportazioni queued o running bloccate portate a failed. */
  stale: number;
  /** Le righe non riuscite: con almeno una il lavoro termina con errore, quindi nell'esito è sempre 0. */
  errors: number;
}

/** Il passo in cui una riga non è riuscita: controllo della chiave, cancellazione dei file o cambio di stato. */
type CleanupStep = 'key' | 'files' | 'database';

/** Un codice che si può scrivere nel log: lettere, cifre, «_», «.» e «-», da 1 a 64 caratteri. */
const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/** Il codice di un errore: la proprietà `code` se è sicura, altrimenti il nome se lo è, altrimenti unknown. */
function errorCode(error: unknown): string {
  const { code, name } = (typeof error === 'object' && error !== null ? error : {}) as {
    code?: unknown;
    name?: unknown;
  };
  for (const candidate of [code, name]) {
    if (typeof candidate === 'string' && SAFE_CODE.test(candidate)) return candidate;
  }
  return 'unknown';
}

/** Un errore di una riga, con il passo e il solo codice. */
class CleanupStepError extends Error {
  constructor(
    readonly step: CleanupStep,
    readonly code: string,
  ) {
    super(`passo ${step}, codice ${code}`);
  }
}

/** La chiave dell'oggetto di un'esportazione (08 §Esportazione). */
function exportObjectKey(shopId: string, exportId: string): string {
  return `shops/${shopId}/exports/${exportId}.zip`;
}

/** Lo stato in cui la pulizia porta la riga: expired per le esportazioni finite, failed per quelle bloccate. */
function closedStatus(row: ExportToExpire): 'expired' | 'failed' {
  return row.status === 'queued' || row.status === 'running' ? 'failed' : 'expired';
}

/** Un giro della pulizia: file e stato di ogni esportazione da chiudere; fallisce alla fine se una riga non è riuscita. */
export async function exportsCleanupJob(deps: ExportsCleanupDeps = {}): Promise<ExportsCleanupResult> {
  let storage = deps.storage;
  let rows: ExportToExpire[];
  try {
    rows = await exportsToExpire();
  } catch (error) {
    console.error(`Lavoro ${EXPORTS_CLEANUP_QUEUE}: esportazioni da chiudere non lette (codice ${errorCode(error)}).`);
    throw error;
  }

  /** Chiude una riga: chiave, file, stato; restituisce lo stato scritto, o null se la riga era già cambiata. */
  async function closeRow(row: ExportToExpire): Promise<'expired' | 'failed' | null> {
    const key = exportObjectKey(row.shopId, row.exportId);
    if (row.objectKey !== null && row.objectKey !== key) throw new CleanupStepError('key', 'UnexpectedKey');
    try {
      storage ??= processStorage();
      await deleteAllVersions(storage, key);
    } catch (error) {
      throw new CleanupStepError('files', errorCode(error));
    }
    const to = closedStatus(row);
    let changed: boolean;
    try {
      changed = await closeExport(row, row.status, to);
    } catch (error) {
      throw new CleanupStepError('database', errorCode(error));
    }
    return changed ? to : null;
  }

  let expired = 0;
  let stale = 0;
  let errors = 0;
  for (const row of rows) {
    try {
      const closed = await closeRow(row);
      if (closed === 'expired') expired += 1;
      else if (closed === 'failed') stale += 1;
    } catch (error) {
      errors += 1;
      const { step, code } = error instanceof CleanupStepError ? error : { step: 'unknown', code: errorCode(error) };
      console.error(`Lavoro ${EXPORTS_CLEANUP_QUEUE}: un'esportazione non riuscita (passo ${step}, codice ${code}).`);
    }
  }

  if (errors > 0) {
    const rowsText = errors === 1 ? '1 esportazione non riuscita' : `${errors} esportazioni non riuscite`;
    throw new Error(`Lavoro ${EXPORTS_CLEANUP_QUEUE}: ${rowsText}; il giro della notte dopo riprova.`);
  }
  return { expired, stale, errors };
}

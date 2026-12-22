// Lo ZIP dell'esportazione in streaming (08 §Esportazione; note del piano di OPS-T08, decisione 6 (f) e (h)): le voci
// entrano in ZipArchive di archiver una alla volta, e il contenuto di ciascuna si apre solo quando l'archivio ci arriva
// (la voce successiva si aggiunge dopo l'evento `entry` della precedente: archiver comincia a leggere uno stream appena
// lo riceve, quindi aggiungerle tutte insieme aprirebbe tutti i cursori subito). Niente file temporanei e niente
// archivio in memoria: chi legge `stream` (il caricamento di upload-stream.ts) regola il passo. Ogni voce ha il suo
// gestore d'errore: archiver non si accorge di uno stream che fallisce (lo collega con pipe, che non propaga gli
// errori) e resterebbe in attesa per sempre. Il primo errore (di una voce, dell'archivio, o la sua chiusura da parte di
// chi lo legge) o il segnale fermano tutto: `finished` rifiuta con quell'errore, la voce in corso si chiude e si
// aspetta che sia chiusa (con lei il cursore SQL o la lettura dall'archivio dei file), e l'archivio si distrugge con
// l'errore, senza una fine regolare, così il caricamento fallisce invece di salvare uno ZIP troncato.
import type { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { ZipArchive } from 'archiver';

/** Una voce dello ZIP: il percorso nell'archivio e il suo contenuto, aperto solo quando serve. */
export interface ZipEntry {
  name: string;
  open(): Readable;
}

/** Lo ZIP in scrittura: lo stream da caricare e la fine della scrittura delle voci. */
export interface ZipWriter {
  stream: Readable;
  /** Si risolve quando l'ultima voce è scritta e l'archivio è chiuso; rifiuta al primo errore. */
  finished: Promise<void>;
}

/** Il livello di compressione deflate (quello predefinito di zlib). */
const ZIP_LEVEL = 6;

/** L'archivio si è chiuso prima della fine, per esempio perché chi lo leggeva si è fermato. */
export class ZipClosedError extends Error {
  static {
    this.prototype.name = 'ZipClosedError';
  }

  constructor() {
    super('Lo ZIP dell’esportazione si è chiuso prima della fine.');
  }
}

/** Un errore come Error, senza leggerne il contenuto. */
function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error('Lo ZIP dell’esportazione si è fermato.');
}

/** Si risolve quando l'archivio ha scritto la voce aggiunta; rifiuta se il suo contenuto fallisce. */
function entryWritten(archive: ZipArchive, source: Readable): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      archive.off('entry', onEntry);
      source.off('error', onError);
    };
    const onEntry = () => {
      cleanup();
      resolve();
    };
    const onError = (error: unknown) => {
      cleanup();
      reject(asError(error));
    };
    archive.on('entry', onEntry);
    source.on('error', onError);
  });
}

/** Lo ZIP delle voci, nell'ordine dato, scritto una voce alla volta. */
export function zipEntries(entries: Iterable<ZipEntry>, options: { signal?: AbortSignal } = {}): ZipWriter {
  const { signal } = options;
  const archive = new ZipArchive({ zlib: { level: ZIP_LEVEL } });
  let stop: (error: Error) => void = () => undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    stop = reject;
  });
  stopped.catch(() => undefined);
  // L'ascoltatore resta per tutta la vita dell'archivio: un 'error' senza ascoltatori fermerebbe il processo.
  archive.on('error', (error: unknown) => stop(asError(error)));
  // Dopo una fine regolare la chiusura arriva quando `finished` si è già risolta, e non conta.
  archive.on('close', () => stop(new ZipClosedError()));
  const onAbort = () => archive.destroy(asError(signal?.reason));
  signal?.addEventListener('abort', onAbort, { once: true });

  async function write(): Promise<void> {
    for (const entry of entries) {
      signal?.throwIfAborted();
      const source = entry.open();
      // Dopo la sua voce, un errore tardivo del contenuto non deve fermare il processo: conta solo mentre si scrive.
      source.on('error', () => undefined);
      const written = entryWritten(archive, source);
      archive.append(source, { name: entry.name });
      try {
        await Promise.race([written, stopped]);
      } catch (error) {
        source.destroy();
        await finished(source).catch(() => undefined);
        throw error;
      }
    }
    await Promise.race([archive.finalize(), stopped]);
  }

  const done = write().finally(() => signal?.removeEventListener('abort', onAbort));
  done.catch((error: unknown) => {
    archive.destroy(asError(error));
  });
  return { stream: archive, finished: done };
}

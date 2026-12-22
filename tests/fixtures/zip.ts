// Un piccolo lettore di archivi ZIP per i test dell'esportazione dei negozi (08 OPS-030, OPS-032, §Esportazione; note
// del piano di OPS-T08, «Dipendenze nuove»: nei test lo ZIP si legge con un lettore della directory centrale, senza
// librerie nuove). Legge il record di fine della directory centrale (0x06054b50), poi le voci della directory centrale
// (0x02014b50), che hanno dimensioni e CRC anche quando l'archivio è scritto in streaming con i descrittori dei dati
// (bit 3: nelle intestazioni locali le dimensioni sono zero), e per ogni voce l'intestazione locale (0x04034b50), da cui
// si ricava l'inizio dei dati. Le voci compresse con deflate (metodo 8) si decomprimono con zlib.inflateRawSync, quelle
// memorizzate (metodo 0) si copiano; per ogni voce si controllano la dimensione e il CRC-32 dichiarati. Non gestisce
// ZIP64, la cifratura, gli archivi su più dischi né altri metodi di compressione: in quei casi, e per un archivio
// malformato o con due voci dallo stesso nome, si ferma con un errore chiaro. Solo moduli di Node.
import { crc32, inflateRawSync } from 'node:zlib';

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const ZIP64_END_LOCATOR = 0x07064b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;

/** La lunghezza fissa del record di fine, senza il commento (al più 65535 byte). */
const END_RECORD_LENGTH = 22;
const MAX_COMMENT_LENGTH = 0xffff;
const CENTRAL_ENTRY_LENGTH = 46;
const LOCAL_HEADER_LENGTH = 30;

/** I valori che in un archivio ZIP64 rimandano ai campi a 64 bit. */
const ZIP64_U16 = 0xffff;
const ZIP64_U32 = 0xffffffff;

const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;
const FLAG_ENCRYPTED = 0x0001;

function fail(message: string): never {
  throw new Error(`Archivio ZIP non leggibile dal lettore dei test: ${message}`);
}

/** Il record di fine della directory centrale, cercato dalla fine (dopo può esserci solo il commento). */
function findEndRecord(buffer: Buffer): number {
  const last = buffer.length - END_RECORD_LENGTH;
  if (last < 0) fail('troppo corto per un record di fine.');
  const first = Math.max(0, last - MAX_COMMENT_LENGTH);
  for (let offset = last; offset >= first; offset -= 1) {
    if (buffer.readUInt32LE(offset) !== END_OF_CENTRAL_DIRECTORY) continue;
    const commentLength = buffer.readUInt16LE(offset + 20);
    if (offset + END_RECORD_LENGTH + commentLength === buffer.length) return offset;
  }
  return fail('manca il record di fine della directory centrale (0x06054b50).');
}

/** I dati della voce decompressi, con dimensione e CRC-32 controllati. */
function entryData(name: string, method: number, compressed: Buffer, size: number, crc: number): Buffer {
  let data: Buffer;
  if (method === METHOD_STORED) data = Buffer.from(compressed);
  else if (method === METHOD_DEFLATED) data = inflateRawSync(compressed);
  else return fail(`la voce ${name} usa il metodo di compressione ${method}: si leggono solo 0 e 8.`);
  if (data.length !== size) {
    fail(`la voce ${name} è di ${data.length} byte, la directory centrale ne dichiara ${size}.`);
  }
  if (crc32(data) !== crc) fail(`il CRC-32 della voce ${name} non corrisponde a quello dichiarato.`);
  return data;
}

/**
 * Le voci dell'archivio, dal nome (codificato in UTF-8) al contenuto, nell'ordine della directory centrale. Le cartelle
 * esplicite (nomi che finiscono con «/») compaiono come le altre voci, con il loro contenuto (di solito vuoto).
 */
export function readZip(buffer: Buffer): Map<string, Buffer> {
  const end = findEndRecord(buffer);
  if (end >= 20 && buffer.readUInt32LE(end - 20) === ZIP64_END_LOCATOR) {
    fail('è un archivio ZIP64 (localizzatore 0x07064b50), che questo lettore non gestisce.');
  }
  const diskNumber = buffer.readUInt16LE(end + 4);
  const centralDisk = buffer.readUInt16LE(end + 6);
  const entriesOnDisk = buffer.readUInt16LE(end + 8);
  const totalEntries = buffer.readUInt16LE(end + 10);
  const centralSize = buffer.readUInt32LE(end + 12);
  const centralOffset = buffer.readUInt32LE(end + 16);
  if (totalEntries === ZIP64_U16 || centralSize === ZIP64_U32 || centralOffset === ZIP64_U32) {
    fail('il record di fine rimanda ai campi ZIP64, che questo lettore non gestisce.');
  }
  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== totalEntries) {
    fail('archivio su più dischi.');
  }
  if (centralOffset + centralSize > end) fail('la directory centrale esce dall’archivio.');

  const entries = new Map<string, Buffer>();
  let offset = centralOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (offset + CENTRAL_ENTRY_LENGTH > end || buffer.readUInt32LE(offset) !== CENTRAL_DIRECTORY_ENTRY) {
      fail(`manca la voce ${index + 1} della directory centrale (0x02014b50).`);
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const crc = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + CENTRAL_ENTRY_LENGTH, offset + CENTRAL_ENTRY_LENGTH + nameLength);
    if (compressedSize === ZIP64_U32 || size === ZIP64_U32 || localOffset === ZIP64_U32) {
      fail(`la voce ${name} rimanda ai campi ZIP64, che questo lettore non gestisce.`);
    }
    if ((flags & FLAG_ENCRYPTED) !== 0) fail(`la voce ${name} è cifrata.`);
    if (entries.has(name)) fail(`due voci con lo stesso nome (${name}).`);

    if (localOffset + LOCAL_HEADER_LENGTH > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_FILE_HEADER) {
      fail(`manca l’intestazione locale della voce ${name} (0x04034b50).`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + LOCAL_HEADER_LENGTH + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > centralOffset) fail(`i dati della voce ${name} escono dalla loro parte dell’archivio.`);
    entries.set(name, entryData(name, method, buffer.subarray(dataStart, dataEnd), size, crc));

    offset += CENTRAL_ENTRY_LENGTH + nameLength + extraLength + commentLength;
  }
  if (offset !== centralOffset + centralSize) {
    fail('la dimensione della directory centrale non corrisponde alle sue voci.');
  }
  return entries;
}

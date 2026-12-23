import type { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { csvStream, jsonStream } from '@/server/exports/format';

// I formati dell'esportazione dei dati di un negozio, src/server/exports/format.ts (08 OPS-032 e §Esportazione; note
// del piano di OPS-T08, decisione 6 (e)): funzioni pure, senza database, che trasformano le righe di una tabella, date
// una alla volta da un AsyncIterable (il cursore SQL di exports.build), in uno stream di testo UTF-8. Contratto della
// fase test:
// - csvStream(colonne, righe): prima riga le intestazioni, cioè i nomi delle colonne nell'ordine dato (senza BOM); poi
//   una riga per elemento, con i valori nell'ordine delle colonne (le chiavi della riga che non sono colonne non
//   escono; una colonna che manca nella riga è un campo vuoto); separatore «,», fine riga «\n»; un campo con «,», «"»,
//   «\n» o «\r» va fra virgolette, con le virgolette raddoppiate (RFC 4180); null e undefined sono un campo vuoto; una
//   Date è toISOString(); i booleani true e false; numeri e bigint come testo; oggetti e array (jsonb) come
//   JSON.stringify; un Buffer (bytea) in base64; il testo così com'è (accenti ed emoji compresi);
// - jsonStream(righe): un array JSON valido, «[]» senza righe, un oggetto per riga; Date come stringa ISO, Buffer in
//   base64, null resta null, gli oggetti jsonb restano oggetti;
// - le righe si leggono man mano che lo stream viene letto (lo ZIP entra nell'archivio in streaming, senza tenere una
//   tabella in memoria): con 1000 righe da 10 kB, dopo il primo pezzo letto il generatore non le ha date tutte;
// - un errore delle righe (il cursore che si interrompe) fa fallire lo stream: nessun file troncato che sembri
//   completo.
// Il CSV si rilegge con il piccolo lettore RFC 4180 qui sotto, che rifiuta le virgolette e i ritorni a capo fuori da un
// campo fra virgolette. In fase test il modulo non esiste: il file fallisce al caricamento.

type Row = Record<string, unknown>;

/** Le righe date una alla volta da un generatore async, come le dà il cursore. */
async function* rowsOf(rows: readonly Row[]): AsyncGenerator<Row> {
  for (const row of rows) yield row;
}

/** Un pezzo dello stream come byte: testo in UTF-8 o byte così come sono. */
function toBuffer(chunk: unknown): Buffer {
  return typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk as Uint8Array);
}

/** Tutto il testo dello stream (i pezzi uniti prima di decodificare, così un carattere spezzato non si rovina). */
async function collect(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(toBuffer(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Un lettore CSV RFC 4180: record separati da «\n» (l'ultimo «\n» chiude l'ultimo record), campi separati da «,», un
 * campo fra virgolette può contenere «,», «\n», «\r» e «""» (una virgoletta). Fuori dalle virgolette una virgoletta o
 * un «\r» sono un errore: vuol dire che il campo andava fra virgolette.
 */
function parseCsv(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  let fieldStarted = false;
  let i = 0;
  const endField = () => {
    record.push(field);
    field = '';
    quoted = false;
    fieldStarted = false;
  };
  while (i < text.length) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        const next = text[i + 1];
        if (next !== undefined && next !== ',' && next !== '\n') {
          throw new Error(`CSV: carattere dopo le virgolette di chiusura alla posizione ${i + 1}`);
        }
        quoted = false;
        // Il campo resta «iniziato» (fieldStarted), così un campo "" vuoto alla fine conta.
        i += 1;
        continue;
      }
      field += char;
      i += 1;
      continue;
    }
    if (char === ',') {
      endField();
      fieldStarted = true;
      i += 1;
      continue;
    }
    if (char === '\n') {
      endField();
      records.push(record);
      record = [];
      i += 1;
      continue;
    }
    if (char === '"') {
      if (field !== '') throw new Error(`CSV: virgolette in mezzo a un campo alla posizione ${i}`);
      quoted = true;
      fieldStarted = true;
      i += 1;
      continue;
    }
    if (char === '\r') throw new Error(`CSV: «\\r» fuori dalle virgolette alla posizione ${i}`);
    field += char;
    fieldStarted = true;
    i += 1;
  }
  if (quoted) throw new Error('CSV: virgolette non chiuse');
  if (fieldStarted || field !== '' || record.length > 0) {
    endField();
    records.push(record);
  }
  return records;
}

const TEXTS = [
  'semplice',
  'con, la virgola',
  'con "le" virgolette',
  '"tutto fra virgolette"',
  'a capo\nqui',
  'a capo Windows\r\nqui',
  'solo ritorno\rqui',
  '',
  ' spazi ai lati ',
  'àèéìòù ÀÈÉ ç ß',
  'emoji 🍕👍🏽 e 漢字',
  'tutto, insieme: "x"\r\ny\n',
];

describe('csvStream (src/server/exports/format.ts)', () => {
  it('OPS-032: la prima riga sono le intestazioni, i nomi delle colonne nell’ordine dato, poi una riga per elemento nello stesso ordine', async () => {
    const columns = ['id', 'name', 'created_at'];
    const text = await collect(
      csvStream(
        columns,
        rowsOf([
          { created_at: 'c1', id: 'i1', name: 'n1' },
          { name: 'n2', id: 'i2', created_at: 'c2' },
        ]),
      ),
    );
    expect(text.startsWith('id,name,created_at\n')).toBe(true);
    expect(parseCsv(text)).toEqual([columns, ['i1', 'n1', 'c1'], ['i2', 'n2', 'c2']]);
  });

  it('OPS-032: senza righe c’è solo la riga delle intestazioni', async () => {
    expect(parseCsv(await collect(csvStream(['id', 'shop_id'], rowsOf([]))))).toEqual([['id', 'shop_id']]);
  });

  it('OPS-032: il testo fa il viaggio di andata e ritorno: virgole, virgolette, a capo \\n e \\r\\n, testo vuoto, spazi, accenti ed emoji', async () => {
    const rows = TEXTS.map((value, index) => ({ n: String(index), value, after: 'fine' }));
    const parsed = parseCsv(await collect(csvStream(['n', 'value', 'after'], rowsOf(rows))));
    expect(parsed).toEqual([['n', 'value', 'after'], ...rows.map((row) => [row.n, row.value, 'fine'])]);
  });

  it('OPS-032: un campo con virgolette va fra virgolette, con le virgolette raddoppiate (RFC 4180); separatore «,» e fine riga «\\n»', async () => {
    const text = await collect(csvStream(['a', 'b'], rowsOf([{ a: 'di "lui"', b: 'x,y' }])));
    expect(text.replace(/\n$/, '')).toBe('a,b\n"di ""lui""","x,y"');
  });

  it('OPS-032: null, undefined e una colonna assente nella riga sono campi vuoti; le chiavi che non sono colonne non escono', async () => {
    const parsed = parseCsv(
      await collect(
        csvStream(['a', 'b', 'c', 'd'], rowsOf([{ a: null, b: undefined, d: 'ultimo', extra: 'non deve uscire' }])),
      ),
    );
    expect(parsed).toEqual([
      ['a', 'b', 'c', 'd'],
      ['', '', '', 'ultimo'],
    ]);
  });

  it('OPS-032: una colonna sola con un valore vuoto è una riga vuota, che resta una riga', async () => {
    const parsed = parseCsv(await collect(csvStream(['nota'], rowsOf([{ nota: null }, { nota: 'x' }]))));
    expect(parsed).toEqual([['nota'], [''], ['x']]);
  });

  it('OPS-032: Date come toISOString(), booleani true e false, numeri e bigint come testo', async () => {
    const date = new Date('2026-07-15T08:05:09.123Z');
    const parsed = parseCsv(
      await collect(
        csvStream(
          ['date', 'yes', 'no', 'int', 'decimal', 'negative', 'zero', 'big'],
          rowsOf([
            {
              date,
              yes: true,
              no: false,
              int: 42,
              decimal: 3.5,
              negative: -7,
              zero: 0,
              big: 9_007_199_254_740_993n,
            },
          ]),
        ),
      ),
    );
    expect(parsed[1]).toEqual([
      '2026-07-15T08:05:09.123Z',
      'true',
      'false',
      '42',
      '3.5',
      '-7',
      '0',
      '9007199254740993',
    ]);
  });

  it('OPS-032: oggetti e array (jsonb) come JSON, anche con virgole e virgolette; un Buffer (bytea) in base64', async () => {
    const object = { stato: 'attivo', note: 'a, "b"', annidato: { n: 1, lista: [1, 'due', null] } };
    const array = [1, 'due', { tre: true }];
    const bytes = Buffer.from([0, 1, 2, 250, 255]);
    const parsed = parseCsv(
      await collect(csvStream(['object', 'array', 'empty', 'bytes'], rowsOf([{ object, array, empty: {}, bytes }]))),
    );
    expect(parsed[1]).toEqual([JSON.stringify(object), JSON.stringify(array), '{}', bytes.toString('base64')]);
    expect(JSON.parse(parsed[1]![0]!)).toEqual(object);
  });

  it('OPS-032: le righe si leggono man mano: con 1000 righe da 10 kB, dopo il primo pezzo il generatore non le ha date tutte, e alla fine l’uscita è completa e giusta', async () => {
    const counter = { yielded: 0 };
    const big = 'x'.repeat(10_000);
    async function* rows(): AsyncGenerator<Row> {
      for (let index = 0; index < 1000; index += 1) {
        counter.yielded += 1;
        yield { n: index, testo: big };
      }
    }
    const stream = csvStream(['n', 'testo'], rows());
    const iterator = stream[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(counter.yielded).toBeLessThan(1000);
    const chunks: Buffer[] = [toBuffer(first.value)];
    for (let next = await iterator.next(); next.done !== true; next = await iterator.next()) {
      chunks.push(toBuffer(next.value));
    }
    const parsed = parseCsv(Buffer.concat(chunks).toString('utf8'));
    expect(parsed).toHaveLength(1001);
    expect(parsed[0]).toEqual(['n', 'testo']);
    parsed.slice(1).forEach((record, index) => expect(record).toEqual([String(index), big]));
    expect(counter.yielded).toBe(1000);
    // 30 secondi invece dei 5 predefiniti (08, OPS-T08b): la verifica qui sopra, con parseCsv sui 10 MB e mille
    // toEqual da 10 kB, dura circa 2 secondi da sola e supera i 5 con la macchina carica da pnpm test.
  }, 30_000);

  it('OPS-032: un errore delle righe fa fallire lo stream (nessun CSV troncato che sembri completo)', async () => {
    async function* rows(): AsyncGenerator<Row> {
      yield { a: '1' };
      throw new Error('lettura interrotta');
    }
    await expect(collect(csvStream(['a'], rows()))).rejects.toThrow();
  });
});

describe('jsonStream (src/server/exports/format.ts)', () => {
  it('OPS-032: un array JSON valido con un oggetto per riga: Date come stringa ISO, null resta null, jsonb resta oggetto, Buffer in base64', async () => {
    const rows: Row[] = [
      {
        id: 'riga-1',
        created_at: new Date('2026-12-20T23:30:00.000Z'),
        note: null,
        attivo: true,
        totale: 12.5,
        dati: { stato: 'attivo', lista: [1, 'due', null], annidato: { a: { b: 'c' } } },
        lista: ['uno', 2],
        file: Buffer.from('ciao', 'utf8'),
      },
      { id: 'riga-2', created_at: new Date('2026-07-15T08:05:09.123Z'), note: 'seconda', dati: {}, lista: [] },
    ];
    const parsed: unknown = JSON.parse(await collect(jsonStream(rowsOf(rows))));
    expect(parsed).toEqual([
      {
        id: 'riga-1',
        created_at: '2026-12-20T23:30:00.000Z',
        note: null,
        attivo: true,
        totale: 12.5,
        dati: { stato: 'attivo', lista: [1, 'due', null], annidato: { a: { b: 'c' } } },
        lista: ['uno', 2],
        file: Buffer.from('ciao', 'utf8').toString('base64'),
      },
      { id: 'riga-2', created_at: '2026-07-15T08:05:09.123Z', note: 'seconda', dati: {}, lista: [] },
    ]);
  });

  it('OPS-032: senza righe è l’array vuoto []', async () => {
    const text = await collect(jsonStream(rowsOf([])));
    expect(JSON.parse(text)).toEqual([]);
    expect(text.trim()).toMatch(/^\[\s*\]$/);
  });

  it('OPS-032: il testo fa il viaggio di andata e ritorno (virgolette, a capo, marcatori, accenti ed emoji)', async () => {
    const rows = TEXTS.concat(['</script><script>alert(1)</script>', 'separatori \u2028 \u2029']).map(
      (value, index) => ({ n: index, value }),
    );
    expect(JSON.parse(await collect(jsonStream(rowsOf(rows))))).toEqual(rows);
  });

  it('OPS-032: le righe si leggono man mano: con 1000 righe da 10 kB, dopo il primo pezzo il generatore non le ha date tutte, e alla fine l’uscita è completa e giusta', async () => {
    const counter = { yielded: 0 };
    const big = 'y'.repeat(10_000);
    async function* rows(): AsyncGenerator<Row> {
      for (let index = 0; index < 1000; index += 1) {
        counter.yielded += 1;
        yield { n: index, testo: big };
      }
    }
    const stream = jsonStream(rows());
    const iterator = stream[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(counter.yielded).toBeLessThan(1000);
    const chunks: Buffer[] = [toBuffer(first.value)];
    for (let next = await iterator.next(); next.done !== true; next = await iterator.next()) {
      chunks.push(toBuffer(next.value));
    }
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Row[];
    expect(parsed).toEqual(Array.from({ length: 1000 }, (_, n) => ({ n, testo: big })));
    expect(counter.yielded).toBe(1000);
  });

  it('OPS-032: un errore delle righe fa fallire lo stream (nessun JSON troncato che sembri completo)', async () => {
    async function* rows(): AsyncGenerator<Row> {
      yield { a: 1 };
      throw new Error('lettura interrotta');
    }
    await expect(collect(jsonStream(rows()))).rejects.toThrow();
  });
});

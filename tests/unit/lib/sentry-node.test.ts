import { defaultStackParser } from '@sentry/node';
import { describe, expect, it } from 'vitest';
import { frameLinesStackParser, nodeSentryOptions } from '@/lib/sentry-node';

// Il lettore dello stack di Sentry nel server dell'app e nel worker (08 OPS-012; seconda revisione di OPS-T04,
// 20/12/2026). Quello predefinito di @sentry/node 11.27.0 salta solo la prima riga di error.stack e prende per frame
// ogni riga che contiene «at » in un punto qualsiasi (FULL_MATCH di @sentry/core utils/node-stack-trace.js non è
// ancorata all'inizio della riga): le righe dopo la prima di un messaggio su più righe, come la riga «params: …» di un
// DrizzleQueryError, diventavano frame, con il testo dopo «at » nel filename, nel module e nella function, e arrivavano
// a Sentry senza filtro. frameLinesStackParser passa al lettore predefinito solo le righe dei frame di V8 («    at …»).
// I valori che non devono diventare frame contengono «SEGRETO».

const SECRET = 'SEGRETO';
const FRAMES = [
  '    at handler (/app/.next/server/app/page.js:10:5)',
  '    at async Promise.all (index 0)',
  '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)',
];
/** Lo stack di un DrizzleQueryError con un parametro che contiene «at », e una riga rientrata del messaggio. */
const STACK = [
  'Error: Failed query: select 1 where "name" = $1',
  'params: Murat SEGRETOcognome,+39 SEGRETOtelefono',
  '  riga rientrata del messaggio at SEGRETOrientrata',
  ...FRAMES,
].join('\n');

describe('frameLinesStackParser (src/lib/sentry-node.ts)', () => {
  it('OPS-012: il lettore predefinito di @sentry/node prende per frame le righe del messaggio che contengono «at »', () => {
    expect(JSON.stringify(defaultStackParser(STACK, 1))).toContain(SECRET);
  });

  it('OPS-012: prende solo le righe dei frame di V8, con lo stesso risultato del lettore predefinito su quelle righe', () => {
    const frames = frameLinesStackParser(STACK, 1);
    expect(JSON.stringify(frames)).not.toContain(SECRET);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames).toEqual(defaultStackParser(FRAMES.join('\n'), 0));
  });

  it('OPS-012: salta le prime righe e toglie i frame in cima come il lettore predefinito', () => {
    expect(frameLinesStackParser(STACK, 1, 1)).toEqual(defaultStackParser(FRAMES.join('\n'), 0, 1));
    expect(frameLinesStackParser(FRAMES.join('\n'), 1)).toEqual(defaultStackParser(FRAMES.join('\n'), 1));
    expect(frameLinesStackParser(FRAMES.join('\n'))).toEqual(defaultStackParser(FRAMES.join('\n')));
  });

  it('OPS-012: le opzioni di Node, comuni al server dell’app e al worker, usano questo lettore', () => {
    const options = nodeSentryOptions({
      dsn: 'https://chiavepubblica@o123.ingest.de.sentry.io/456',
      environment: 'test',
      release: 'v-prova-ops-t04',
    });
    expect(options.stackParser).toBeTypeOf('function');
    expect(options.stackParser).toBe(frameLinesStackParser);
  });
});

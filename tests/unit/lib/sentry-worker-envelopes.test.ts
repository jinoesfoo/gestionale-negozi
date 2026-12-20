import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PG_BOSS_ERROR_INTERVAL_MS, createPgBossErrorReporter, workerSentryOptions } from '@/lib/sentry-worker';

// Revisione di OPS-T04 (19/12/2026). Il limite degli errori di pg-boss (createPgBossErrorReporter) manda a Sentry lo
// stesso errore al più una volta ogni 10 minuti, con il numero di quelli saltati. L'integrazione Dedupe di @sentry/node
// scarta un evento uguale al precedente (stesso tipo, messaggio e stack) senza limite di tempo: avrebbe scartato proprio
// l'invio dopo 10 minuti, e con lui il conto dei saltati. Nel worker si toglie (workerSentryOptions).
// @sentry/node 11 parte con le opzioni del worker e un trasporto finto che conserva le buste invece di mandarle: nessuna
// rete. Il tempo del limite è finto (now), quindi i 10 minuti passano subito.

const CONFIG = {
  dsn: 'https://chiavepubblica@o123.ingest.de.sentry.io/456',
  environment: 'test',
  release: 'v-prova-ops-t04',
};
const QUEUE = 'email.send';
const WORKER_ID = '3f6c2b1e-8d4a-4c2b-9e1f-0a7b5c3d2e1f';
const REFUSED = 'connect ECONNREFUSED 172.18.0.2:5432';

/** L'errore del ciclo di un worker come lo emette pg-boss 12.38.2 (worker.js r. 84-89, manager.js r. 1267-1269). */
function workerLoopError() {
  const suffixed = `${REFUSED} (Queue: ${QUEUE}, Worker: ${WORKER_ID})`;
  return {
    message: suffixed,
    stack: `Error: ${suffixed}\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1637:16)`,
    queue: QUEUE,
    worker: WORKER_ID,
    code: 'ECONNREFUSED',
  };
}

const bodies: string[] = [];
const decoder = new TextDecoder();

beforeAll(() => {
  Sentry.init({
    ...workerSentryOptions(CONFIG),
    transport: (options) =>
      Sentry.createTransport(options, async (request) => {
        bodies.push(typeof request.body === 'string' ? request.body : decoder.decode(request.body));
        return { statusCode: 200 };
      }),
  });
});

afterAll(async () => {
  await Sentry.close(2000);
});

beforeEach(() => {
  bodies.length = 0;
});

/** Svuota le code dell'SDK e restituisce le buste con un errore di pg-boss (le altre sono quelle della sessione). */
async function sentPgBossEvents(): Promise<string[]> {
  await Sentry.flush(2000);
  return bodies.filter((body) => body.includes('PgBossError'));
}

describe('buste inviate da @sentry/node con le opzioni del worker', () => {
  it('OPS-012: lo stesso errore di pg-boss rimandato dopo 10 minuti arriva a Sentry con il numero di quelli saltati (niente Dedupe)', async () => {
    let now = Date.UTC(2026, 11, 19, 12, 0, 0);
    const report = createPgBossErrorReporter(() => now);
    report(workerLoopError());
    now += 1000;
    report(workerLoopError());
    now += PG_BOSS_ERROR_INTERVAL_MS;
    report(workerLoopError());

    const events = await sentPgBossEvents();
    expect(events).toHaveLength(2);
    expect(events[1]).toContain('"similarErrorsSkipped":1');
    expect(bodies.join('\n')).not.toContain('(Queue: ');
  });
});

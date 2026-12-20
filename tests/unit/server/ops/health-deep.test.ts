import { describe, expect, it, vi } from 'vitest';
import type { DeepHealthSnapshot } from '@/server/db/health-deep';
import {
  DEEP_CHECK_NAMES,
  type DeepHealthResult,
  type DeepHealthSources,
  createDeepHealthHandler,
  evaluateDeepHealth,
} from '@/server/ops/health-deep';

// GET /api/health/deep (08 OPS-010; OPS-T04, note del piano del 17/12/2026, «/api/health/deep»). Qui con le fonti
// finte: evaluateDeepHealth di src/server/ops/health-deep.ts legge le fonti in parallelo, ciascuna con un limite di
// tempo, e restituisce i nomi dei controlli falliti nell'ordine di DEEP_CHECK_NAMES, senza doppioni. Le età di backup,
// copia specchio, prova di ripristino e rilevazione del disco si misurano da `dbNow` dell'istantanea (now() del
// database, 00 §5); le scadenze dei certificati dall'ora del processo (`now`). createDeepHealthHandler controlla il
// token (header x-health-token o parametro k) prima di qualunque lettura. Le letture vere sono nel test di
// integrazione tests/integration/app/health-deep.test.ts.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const DB_NOW = new Date('2026-12-17T10:00:00Z');
const NOW = new Date('2026-12-17T10:00:20Z');
const DOMAIN = 'negozi-prova.test';
const TOKEN = 'Segreto-Di-Prova-Del-Controllo-0123';

/** Un istante `ms` millisecondi prima di dbNow. */
const beforeDbNow = (ms: number) => new Date(DB_NOW.getTime() - ms);
/** Un istante `ms` millisecondi dopo l'ora del processo. */
const afterNow = (ms: number) => new Date(NOW.getTime() + ms);

/** Un'istantanea in cui ogni controllo passa. */
function snapshot(overrides: Partial<DeepHealthSnapshot> = {}): DeepHealthSnapshot {
  return {
    dbNow: DB_NOW,
    lastBackupOkAt: beforeDbNow(2 * HOUR),
    lastMirrorOkAt: beforeDbNow(20 * HOUR),
    lastRestoreTestOkAt: beforeDbNow(10 * DAY),
    hostMetric: { recordedAt: beforeDbNow(3 * MINUTE), diskUsedPct: 42 },
    walArchive: { lastArchivedAt: beforeDbNow(MINUTE), lastFailedAt: null },
    ...overrides,
  };
}

/** Fonti finte in cui ogni controllo passa, in produzione. */
function sources(overrides: Partial<DeepHealthSources> = {}): DeepHealthSources {
  return {
    appEnv: () => 'prod',
    domain: () => DOMAIN,
    now: () => NOW,
    pingDatabase: async () => undefined,
    readSnapshot: async () => snapshot(),
    countFailedJobs: async () => 0,
    staleSdiRowIds: async () => [],
    certificateExpiry: async () => afterNow(60 * DAY),
    ...overrides,
  };
}

/** I controlli falliti con quelle fonti. */
async function failing(
  overrides: Partial<DeepHealthSources> = {},
  options?: { timeoutMs?: number },
): Promise<DeepHealthResult['failing']> {
  return (await evaluateDeepHealth(sources(overrides), options)).failing;
}

/** Le fonti con l'istantanea data. */
const withSnapshot = (overrides: Partial<DeepHealthSnapshot>, more: Partial<DeepHealthSources> = {}) => ({
  readSnapshot: async () => snapshot(overrides),
  ...more,
});

/** Una promessa che non si risolve mai: una fonte che non risponde. */
const never = <T>() => new Promise<T>(() => {});

/** Le scadenze dei due certificati, per SNI: radice = DOMAIN, jolly = app.DOMAIN. */
function certificates(root: Date | Error, wildcard: Date | Error) {
  return async (sni: string): Promise<Date> => {
    const value = sni === DOMAIN ? root : sni === `app.${DOMAIN}` ? wildcard : new Error(`SNI inatteso: ${sni}`);
    if (value instanceof Error) throw value;
    return value;
  };
}

describe('evaluateDeepHealth (src/server/ops/health-deep.ts)', () => {
  it('OPS-010: i nomi dei controlli sono quelli delle note del piano, in quest’ordine', () => {
    expect([...DEEP_CHECK_NAMES]).toEqual([
      'database',
      'backup',
      'wal_archive',
      'failed_jobs',
      'disk',
      'certificate_root',
      'certificate_wildcard',
      'mirror',
      'restore_test',
      'sdi',
    ]);
  });

  it.each(['prod', 'test', 'dev'] as const)(
    'OPS-010: con tutte le fonti in ordine (%s) il risultato è ok, senza controlli falliti',
    async (env) => {
      expect(await evaluateDeepHealth(sources({ appEnv: () => env }))).toEqual({ ok: true, failing: [] });
    },
  );

  it('OPS-010: il database che non risponde fa fallire `database`, anche con un errore lanciato subito', async () => {
    expect(
      await failing({
        pingDatabase: async () => {
          throw new Error('connessione rifiutata');
        },
      }),
    ).toEqual(['database']);
    expect(
      await failing({
        pingDatabase: () => {
          throw new Error('errore sincrono');
        },
      }),
    ).toEqual(['database']);
    const result = await evaluateDeepHealth(sources({ pingDatabase: () => Promise.reject(new Error('giù')) }));
    expect(result.ok).toBe(false);
  });

  it('OPS-010: `backup` fallisce senza nessun backup riuscito e con l’ultimo riuscito più vecchio di 26 ore (25h59m passa, 26h01m no)', async () => {
    expect(await failing(withSnapshot({ lastBackupOkAt: null }))).toEqual(['backup']);
    expect(await failing(withSnapshot({ lastBackupOkAt: beforeDbNow(25 * HOUR + 59 * MINUTE) }))).toEqual([]);
    expect(await failing(withSnapshot({ lastBackupOkAt: beforeDbNow(26 * HOUR + MINUTE) }))).toEqual(['backup']);
  });

  it.each([
    ['nessun archivio e nessun errore', null, null, []],
    ['archiviato, nessun errore', beforeDbNow(MINUTE), null, []],
    ['errore più vecchio dell’ultimo archiviato', beforeDbNow(MINUTE), beforeDbNow(HOUR), []],
    ['errore più recente dell’ultimo archiviato', beforeDbNow(HOUR), beforeDbNow(MINUTE), ['wal_archive']],
    ['errore senza nessun archiviato', null, beforeDbNow(HOUR), ['wal_archive']],
  ] as const)('OPS-010: archiviazione dei WAL, %s', async (_label, lastArchivedAt, lastFailedAt, expected) => {
    expect(await failing(withSnapshot({ walArchive: { lastArchivedAt, lastFailedAt } }))).toEqual(expected);
  });

  it('OPS-010: `failed_jobs` fallisce con più di 5 lavori falliti nell’ultima ora (5 passa, 6 no) e quando il conteggio non riesce', async () => {
    expect(await failing({ countFailedJobs: async () => 5 })).toEqual([]);
    expect(await failing({ countFailedJobs: async () => 6 })).toEqual(['failed_jobs']);
    expect(
      await failing({
        countFailedJobs: async () => {
          throw new Error('pgboss non risponde');
        },
      }),
    ).toEqual(['failed_jobs']);
  });

  it('OPS-010: `disk` fallisce oltre l’80% (80 passa, 81 no), senza rilevazione e con la rilevazione più vecchia di 60 minuti (59 passa, 61 no)', async () => {
    const metric = (diskUsedPct: number, ageMs: number) => ({
      hostMetric: { recordedAt: beforeDbNow(ageMs), diskUsedPct },
    });
    expect(await failing(withSnapshot(metric(80, 3 * MINUTE)))).toEqual([]);
    expect(await failing(withSnapshot(metric(81, 3 * MINUTE)))).toEqual(['disk']);
    expect(await failing(withSnapshot({ hostMetric: null }))).toEqual(['disk']);
    expect(await failing(withSnapshot(metric(42, 59 * MINUTE)))).toEqual([]);
    expect(await failing(withSnapshot(metric(42, 61 * MINUTE)))).toEqual(['disk']);
  });

  it('OPS-010: le età si misurano da now() del database (dbNow), non dall’ora del processo', async () => {
    // L'ora del processo è tre giorni avanti: backup, disco, copia specchio e prova di ripristino restano recenti
    // rispetto a dbNow, e passano. I certificati si misurano dall'ora del processo, quindi scadono fra 60 giorni da lì.
    const later = new Date(DB_NOW.getTime() + 3 * DAY);
    expect(
      await failing({
        now: () => later,
        certificateExpiry: async () => new Date(later.getTime() + 60 * DAY),
      }),
    ).toEqual([]);
  });

  it('OPS-010: i certificati si leggono con SNI {{DOMINIO}} (radice) e app.{{DOMINIO}} (jolly)', async () => {
    const asked: string[] = [];
    await evaluateDeepHealth(
      sources({
        certificateExpiry: async (sni: string) => {
          asked.push(sni);
          return afterNow(60 * DAY);
        },
      }),
    );
    expect(asked.sort()).toEqual([DOMAIN, `app.${DOMAIN}`].sort());
  });

  it.each([
    ['tutti e due fra 15 giorni', afterNow(15 * DAY), afterNow(15 * DAY), []],
    ['solo la radice fra 13 giorni', afterNow(13 * DAY), afterNow(60 * DAY), ['certificate_root']],
    ['solo il jolly fra 13 giorni', afterNow(60 * DAY), afterNow(13 * DAY), ['certificate_wildcard']],
    ['tutti e due vicini, la radice prima', afterNow(5 * DAY), afterNow(10 * DAY), ['certificate_root']],
    ['tutti e due vicini, il jolly prima', afterNow(10 * DAY), afterNow(5 * DAY), ['certificate_wildcard']],
    ['la radice già scaduta', afterNow(-DAY), afterNow(60 * DAY), ['certificate_root']],
  ] as const)(
    'OPS-010: certificati, %s: fallisce solo il più vicino entro 14 giorni, con il suo nome',
    async (_label, root, wildcard, expected) => {
      expect(await failing({ certificateExpiry: certificates(root, wildcard) })).toEqual(expected);
    },
  );

  it.each([
    ['la radice non risponde', new Error('ECONNREFUSED'), afterNow(60 * DAY), ['certificate_root']],
    ['il jolly non risponde', afterNow(60 * DAY), new Error('ETIMEDOUT'), ['certificate_wildcard']],
    [
      'nessuno dei due risponde',
      new Error('ECONNREFUSED'),
      new Error('ECONNREFUSED'),
      ['certificate_root', 'certificate_wildcard'],
    ],
    [
      'la radice non risponde e il jolly scade fra 13 giorni',
      new Error('ECONNREFUSED'),
      afterNow(13 * DAY),
      ['certificate_root', 'certificate_wildcard'],
    ],
  ] as const)(
    'OPS-010: certificati, %s: un errore di connessione fa fallire quel certificato',
    async (_label, root, wildcard, expected) => {
      expect(await failing({ certificateExpiry: certificates(root, wildcard) })).toEqual(expected);
    },
  );

  it('OPS-010: in produzione `mirror` fallisce senza copia riuscita e oltre 2 giorni (47 ore passa, 49 no)', async () => {
    expect(await failing(withSnapshot({ lastMirrorOkAt: null }))).toEqual(['mirror']);
    expect(await failing(withSnapshot({ lastMirrorOkAt: beforeDbNow(47 * HOUR) }))).toEqual([]);
    expect(await failing(withSnapshot({ lastMirrorOkAt: beforeDbNow(49 * HOUR) }))).toEqual(['mirror']);
  });

  it('OPS-010: in produzione `restore_test` fallisce senza prova riuscita e oltre 40 giorni (39 passa, 41 no)', async () => {
    expect(await failing(withSnapshot({ lastRestoreTestOkAt: null }))).toEqual(['restore_test']);
    expect(await failing(withSnapshot({ lastRestoreTestOkAt: beforeDbNow(39 * DAY) }))).toEqual([]);
    expect(await failing(withSnapshot({ lastRestoreTestOkAt: beforeDbNow(41 * DAY) }))).toEqual(['restore_test']);
  });

  it.each(['test', 'dev'] as const)(
    'OPS-010: con APP_ENV=%s copia specchio e prova di ripristino non si controllano, nemmeno se mancano o sono vecchie',
    async (env) => {
      const appEnv = () => env;
      expect(await failing(withSnapshot({ lastMirrorOkAt: null, lastRestoreTestOkAt: null }, { appEnv }))).toEqual([]);
      expect(
        await failing(
          withSnapshot(
            { lastMirrorOkAt: beforeDbNow(30 * DAY), lastRestoreTestOkAt: beforeDbNow(400 * DAY) },
            { appEnv },
          ),
        ),
      ).toEqual([]);
    },
  );

  it('OPS-010: `sdi` fallisce con almeno una riga restituita da sdi_invoices_stale(3) e quando la lettura non riesce', async () => {
    expect(await failing({ staleSdiRowIds: async () => ['0193a1b2-0000-7000-8000-0000000000aa'] })).toEqual(['sdi']);
    expect(
      await failing({
        staleSdiRowIds: async () => {
          throw new Error('funzione negata');
        },
      }),
    ).toEqual(['sdi']);
  });

  it('OPS-010: l’istantanea che non si legge fa fallire backup, WAL e disco, più copia specchio e prova di ripristino in produzione', async () => {
    const readSnapshot = async (): Promise<DeepHealthSnapshot> => {
      throw new Error('lettura non riuscita');
    };
    expect(await failing({ readSnapshot })).toEqual(['backup', 'wal_archive', 'disk', 'mirror', 'restore_test']);
    expect(await failing({ readSnapshot, appEnv: () => 'test' })).toEqual(['backup', 'wal_archive', 'disk']);
  });

  it('OPS-010: una fonte che non risponde fa fallire i suoi controlli allo scadere del limite di tempo', async () => {
    const started = Date.now();
    expect(
      await failing(
        {
          pingDatabase: never,
          readSnapshot: never,
          countFailedJobs: never,
          staleSdiRowIds: never,
          certificateExpiry: never,
        },
        { timeoutMs: 50 },
      ),
    ).toEqual([...DEEP_CHECK_NAMES]);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('OPS-010: con tutto guasto i nomi sono tutti, nell’ordine di DEEP_CHECK_NAMES e senza doppioni', async () => {
    const boom = async (): Promise<never> => {
      throw new Error('guasto');
    };
    const result = await evaluateDeepHealth(
      sources({
        pingDatabase: boom,
        readSnapshot: boom,
        countFailedJobs: boom,
        staleSdiRowIds: boom,
        certificateExpiry: boom,
      }),
    );
    expect(result).toEqual({ ok: false, failing: [...DEEP_CHECK_NAMES] });
  });

  it('OPS-010: le fonti si leggono in parallelo, non una dopo l’altra', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Set<string>();
    const waiting =
      <T>(name: string, value: T) =>
      async (): Promise<T> => {
        started.add(name);
        await gate;
        return value;
      };
    const evaluation = evaluateDeepHealth(
      sources({
        pingDatabase: waiting('ping', undefined),
        readSnapshot: waiting('snapshot', snapshot()),
        countFailedJobs: waiting('jobs', 0),
        staleSdiRowIds: waiting('sdi', [] as readonly string[]),
        certificateExpiry: async (sni: string) => {
          started.add(`cert:${sni}`);
          await gate;
          return afterNow(60 * DAY);
        },
      }),
      { timeoutMs: 2_000 },
    );
    await vi.waitFor(() => expect(started.size).toBe(6), { timeout: 1_000 });
    release();
    expect(await evaluation).toEqual({ ok: true, failing: [] });
  });
});

// --- Il gestore della route ------------------------------------------------------------------------------------

const OK: DeepHealthResult = { ok: true, failing: [] };
const FAIL: DeepHealthResult = { ok: false, failing: ['backup', 'certificate_wildcard'] };

function deepHandler(options: { token?: string | undefined; result?: DeepHealthResult; testError?: Error } = {}) {
  const evaluate = vi.fn(async () => options.result ?? OK);
  const testError = options.testError ?? new Error('errore di prova di Sentry');
  const handler = createDeepHealthHandler({
    token: () => ('token' in options ? options.token : TOKEN),
    evaluate,
    testError: () => testError,
  });
  return { handler, evaluate, testError };
}

/** Una richiesta a /api/health/deep con la query e gli header dati. */
function request(query = '', headers: Record<string, string> = {}): Request {
  return new Request(`https://app.${DOMAIN}/api/health/deep${query}`, { headers });
}

async function read(response: Response) {
  const text = await response.text();
  return {
    status: response.status,
    text,
    body: JSON.parse(text) as Record<string, unknown>,
    headers: response.headers,
  };
}

describe('createDeepHealthHandler (src/server/ops/health-deep.ts)', () => {
  it.each([
    ['senza token', request()],
    ['con un token sbagliato nell’header', request('', { 'x-health-token': 'sbagliato' })],
    ['con un token sbagliato in k', request('?k=sbagliato')],
    ['con il token in minuscolo', request('', { 'x-health-token': TOKEN.toLowerCase() })],
    ['con il token più lungo', request('', { 'x-health-token': `${TOKEN}4` })],
    ['con il token più corto', request(`?k=${encodeURIComponent(TOKEN.slice(0, -1))}`)],
    ['con un header vuoto', request('', { 'x-health-token': '' })],
    ['con k vuoto', request('?k=')],
  ])('OPS-010: %s risponde 401 senza leggere nulla', async (_label, req) => {
    const { handler, evaluate } = deepHandler();
    const { status, body, text, headers } = await read(await handler(req));
    expect(status).toBe(401);
    expect(body).toEqual({ status: 'unauthorized' });
    expect(headers.get('cache-control')).toBe('no-store');
    expect(text).not.toContain(TOKEN);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it.each([
    ['assente', undefined],
    ['vuoto', ''],
  ])(
    'OPS-010: con il token configurato %s ogni richiesta riceve 401, anche con un token vuoto',
    async (_label, configured) => {
      const { handler, evaluate } = deepHandler({ token: configured });
      for (const req of [request(), request('?k='), request('', { 'x-health-token': '' }), request('?k=qualcosa')]) {
        expect((await handler(req)).status).toBe(401);
      }
      expect(evaluate).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['nell’header x-health-token', () => request('', { 'x-health-token': TOKEN })],
    ['nel parametro k', () => request(`?k=${encodeURIComponent(TOKEN)}`)],
  ])('OPS-010: con il token giusto %s risponde 200 {"status":"ok"} quando tutto passa', async (_label, req) => {
    const { handler, evaluate } = deepHandler();
    const { status, body, text, headers } = await read(await handler(req()));
    expect(status).toBe(200);
    expect(body).toEqual({ status: 'ok' });
    expect(headers.get('cache-control')).toBe('no-store');
    expect(headers.get('content-type')).toMatch(/^application\/json/);
    expect(text).not.toContain(TOKEN);
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  // Seconda revisione di OPS-T04 (20/12/2026): OPS-010 accetta il token nell'header oppure in k. Un header vuoto vale
  // come assente, quindi conta k; un header con un valore resta quello che conta, anche con k giusto.
  it.each([
    ['con il token giusto in k', 200, `?k=${encodeURIComponent(TOKEN)}`],
    ['con un token sbagliato in k', 401, '?k=sbagliato'],
    ['senza k', 401, ''],
  ])(
    'OPS-010: con l’header x-health-token vuoto conta il parametro k: %s risponde %i',
    async (_label, expected, query) => {
      const { handler, evaluate } = deepHandler();
      const response = await handler(request(query, { 'x-health-token': '' }));
      expect(response.status).toBe(expected);
      expect(evaluate).toHaveBeenCalledTimes(expected === 200 ? 1 : 0);
    },
  );

  it('OPS-010: con un token sbagliato nell’header conta l’header, anche con il token giusto in k', async () => {
    const { handler, evaluate } = deepHandler();
    const response = await handler(request(`?k=${encodeURIComponent(TOKEN)}`, { 'x-health-token': 'sbagliato' }));
    expect(response.status).toBe(401);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it.each([
    ['nell’header x-health-token', () => request('', { 'x-health-token': TOKEN })],
    ['nel parametro k', () => request(`?k=${encodeURIComponent(TOKEN)}`)],
  ])('OPS-010: con il token giusto %s risponde 503 con i nomi dei controlli falliti', async (_label, req) => {
    const { handler } = deepHandler({ result: FAIL });
    const { status, body, text, headers } = await read(await handler(req()));
    expect(status).toBe(503);
    expect(body).toEqual({ status: 'fail', failing: ['backup', 'certificate_wildcard'] });
    expect(headers.get('cache-control')).toBe('no-store');
    expect(headers.get('content-type')).toMatch(/^application\/json/);
    expect(text).not.toContain(TOKEN);
  });

  it('OPS-010 OPS-012: con il token giusto e sentry=prova lancia l’errore di prova, senza leggere nulla', async () => {
    const { handler, evaluate, testError } = deepHandler();
    await expect(handler(request('?sentry=prova', { 'x-health-token': TOKEN }))).rejects.toBe(testError);
    await expect(handler(request(`?k=${encodeURIComponent(TOKEN)}&sentry=prova`))).rejects.toBe(testError);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('OPS-010 OPS-012: sentry=prova senza token o con un token sbagliato risponde 401 e non lancia', async () => {
    const { handler, evaluate } = deepHandler();
    expect((await handler(request('?sentry=prova'))).status).toBe(401);
    expect((await handler(request('?sentry=prova&k=sbagliato'))).status).toBe(401);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('OPS-010: un altro valore di sentry non lancia: è un controllo normale', async () => {
    const { handler, evaluate } = deepHandler();
    const response = await handler(request('?sentry=altro', { 'x-health-token': TOKEN }));
    expect(response.status).toBe(200);
    expect(evaluate).toHaveBeenCalledTimes(1);
  });
});

// Rilettura anticipata di OPS-T04 (19/12/2026, B1): con una data non valida (NaN) ogni confronto di età era falso, e il
// controllo passava. Una data non valida conta come troppo vecchia, anche in dbNow, da cui si misurano tutte le età.
describe('evaluateDeepHealth con date non valide nell’istantanea', () => {
  const invalid = new Date(Number.NaN);

  it.each([
    ['lastBackupOkAt', { lastBackupOkAt: invalid }, ['backup']],
    ['hostMetric.recordedAt', { hostMetric: { recordedAt: invalid, diskUsedPct: 42 } }, ['disk']],
    ['lastMirrorOkAt', { lastMirrorOkAt: invalid }, ['mirror']],
    ['lastRestoreTestOkAt', { lastRestoreTestOkAt: invalid }, ['restore_test']],
    ['dbNow', { dbNow: invalid }, ['backup', 'disk', 'mirror', 'restore_test']],
    // Revisione di OPS-T04 (19/12/2026): anche le due date di pg_stat_archiver.
    ['walArchive.lastFailedAt', { walArchive: { lastArchivedAt: NOW, lastFailedAt: invalid } }, ['wal_archive']],
    ['walArchive.lastArchivedAt', { walArchive: { lastArchivedAt: invalid, lastFailedAt: NOW } }, ['wal_archive']],
  ] as const)(
    'OPS-010: una data non valida in %s fa fallire il controllo, non passa come «ok»',
    async (_name, overrides, expected) => {
      expect(await failing(withSnapshot(overrides))).toEqual([...expected]);
    },
  );
});

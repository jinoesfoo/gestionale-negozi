import { afterEach, describe, expect, it, vi } from 'vitest';
import * as route from '@/app/api/health/echo-headers/route';
import { createEchoHeadersHandler, ECHOED_HEADERS } from '@/server/ops/echo-headers';

// GET /api/health/echo-headers (01 FON-T07b, note del piano, «/api/health/echo-headers»): l'endpoint della prova
// delegata da DOM-T02. Esiste solo con APP_ENV esattamente `test` (02 §Instradamento, punto 1, fra i percorsi senza
// riconoscimento dell'host): con ogni altro valore, o senza la variabile, risponde 404 senza corpo, anche in sviluppo e
// in produzione. Con APP_ENV=test risponde 200 in JSON, con `cache-control: no-store`, e rispecchia quattro header
// della richiesta, in quest'ordine, ciascuno con il valore ricevuto o null se manca:
// - x-middleware-subrequest, x-shop-id e x-nonce, gli header interni che Caddy toglie alle richieste (06 §Caddy) e che
//   da NEG-T04 toglie anche src/proxy.ts (02 §Instradamento, punto 0);
// - x-forwarded-for, che il reverse_proxy di Caddy scrive con l'indirizzo vero di chi è collegato, ignorando quello
//   mandato dal client (06 §DNS).
// Nessun altro header della richiesta arriva nella risposta, e l'endpoint non scrive nulla nel log (00 §4.2:
// l'indirizzo del client è un dato personale). La logica sta in src/server/ops/echo-headers.ts
// (createEchoHeadersHandler, con APP_ENV come dipendenza letta a ogni richiesta); la route
// src/app/api/health/echo-headers/route.ts la collega a process.env.APP_ENV, con dynamic = 'force-dynamic' e
// runtime = 'nodejs'. Mai 'force-static': con quello Next passa alla route header vuoti e fissa la risposta durante la
// build, e la prova esterna passerebbe per errore. Qui APP_ENV della route si imposta con vi.stubEnv. La prova esterna,
// cioè la richiesta vera a https://foondaco.it/api/health/echo-headers fatta dalla produzione, con valori riconoscibili
// negli header interni e un x-forwarded-for falso, in IPv4 e in IPv6, sta nella lista di controllo
// docs/verifiche/fon-t07b.md.

const ECHO_URL = 'https://foondaco.it/api/health/echo-headers';

/** I quattro header rispecchiati, nell'ordine delle chiavi del corpo. */
const EXPECTED_HEADERS = ['x-middleware-subrequest', 'x-shop-id', 'x-nonce', 'x-forwarded-for'];

/** Il segno comune a tutti i valori riconoscibili che manda il client, negli header interni e negli altri. */
const PROBE_MARKER = 'VALORE-PROVA';

/** I tre header interni con valori riconoscibili, come li manda il client nella prova esterna. */
const INTERNAL: Readonly<Record<string, string>> = {
  'x-middleware-subrequest': 'VALORE-PROVA-SUBREQUEST',
  'x-shop-id': 'VALORE-PROVA-SHOP-ID',
  'x-nonce': 'VALORE-PROVA-NONCE',
};

/** Gli indirizzi dell'x-forwarded-for mandato insieme agli altri header, come li scrive una catena di proxy. */
const FORWARDED_FOR_ADDRESSES: readonly string[] = ['203.0.113.7', '10.0.0.1'];

/** Un x-forwarded-for con più indirizzi: torna così com'è. */
const FORWARDED_FOR = FORWARDED_FOR_ADDRESSES.join(', ');

/** Il segno che hanno tutti i valori degli altri header: non deve mai comparire nella risposta (00 §4.2). */
const OTHER_MARKER = `${PROBE_MARKER}-ALTRO`;

/**
 * Gli altri header da cui un gestore sbagliato ricaverebbe l'indirizzo di chi è collegato quando manca
 * x-forwarded-for (per esempio `x-forwarded-for ?? x-real-ip`), con il segno al posto dell'indirizzo.
 */
const ADDRESS_HEADERS: Readonly<Record<string, string>> = {
  'x-real-ip': `${OTHER_MARKER}-X-REAL-IP`,
  forwarded: `for=${OTHER_MARKER}-FORWARDED`,
  'cf-connecting-ip': `${OTHER_MARKER}-CF-CONNECTING-IP`,
};

/** Un indirizzo che il client manda solo in quegli altri header: non torna mai, né nel corpo né negli header. */
const OTHER_ADDRESS = '198.51.100.23';

/**
 * Gli stessi header con un indirizzo vero e proprio, che un controllo sul formato dell'indirizzo lascerebbe passare.
 */
const ADDRESS_HEADERS_WITH_ADDRESS: Readonly<Record<string, string>> = {
  'x-real-ip': OTHER_ADDRESS,
  forwarded: `for=${OTHER_ADDRESS}`,
  'cf-connecting-ip': OTHER_ADDRESS,
};

/** Altri header, che l'endpoint non rispecchia mai: sessione, indirizzi, nomi simili a quelli interni. */
const OTHER: Readonly<Record<string, string>> = {
  cookie: `sessione=${OTHER_MARKER}-COOKIE`,
  authorization: `Bearer ${OTHER_MARKER}-AUTHORIZATION`,
  host: `${OTHER_MARKER}-HOST.example`,
  ...ADDRESS_HEADERS,
  'x-shop-id-extra': `${OTHER_MARKER}-X-SHOP-ID-EXTRA`,
  'x-middleware-subrequest-id': `${OTHER_MARKER}-X-MIDDLEWARE-SUBREQUEST-ID`,
  'x-forwarded-host': `${OTHER_MARKER}-X-FORWARDED-HOST`,
  'x-forwarded-proto': `${OTHER_MARKER}-X-FORWARDED-PROTO`,
  'user-agent': `${OTHER_MARKER}-USER-AGENT`,
  referer: `https://${OTHER_MARKER}-REFERER.example/`,
};

/** Tutti gli header insieme: i tre interni, x-forwarded-for e gli altri. */
const ALL_HEADERS: Readonly<Record<string, string>> = { ...INTERNAL, 'x-forwarded-for': FORWARDED_FOR, ...OTHER };

/**
 * Ciò che non deve mai comparire negli header della risposta: il segno di tutti i valori riconoscibili e gli indirizzi
 * mandati, in x-forwarded-for e negli altri header.
 */
const SENT_MARKS: readonly string[] = [PROBE_MARKER, ...FORWARDED_FOR_ADDRESSES, OTHER_ADDRESS];

/** Valori di APP_ENV con cui l'endpoint non esiste: tutti tranne `test` esatto. */
const NOT_TEST: ReadonlyArray<string | undefined> = ['prod', 'dev', undefined, '', 'TEST', 'Test', ' test', 'test '];

/** I metodi HTTP che Next 16.4.6 cerca fra le esportazioni di una route (next/dist/server/web/http.js). */
const NEXT_HTTP_METHODS: readonly string[] = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'DELETE', 'PATCH'];

/** I metodi di console che scrivono nel log e che logsDuring sorveglia di sicuro, insieme a tutti gli altri. */
const CONSOLE_WRITERS: readonly string[] = ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'dirxml', 'table'];

interface Reply {
  status: number;
  headers: Headers;
  text: string;
}

/** Un caso della prova dei dati personali: cosa si manda, gli header, e il corpo atteso con APP_ENV=test. */
type PrivacyCase = readonly [
  what: string,
  headers: Readonly<Record<string, string>>,
  body: Record<string, string | null>,
];

function echoRequest(headers?: HeadersInit): Request {
  return new Request(ECHO_URL, { headers });
}

async function read(response: Response | Promise<Response>): Promise<Reply> {
  const resolved = await response;
  return { status: resolved.status, headers: resolved.headers, text: await resolved.text() };
}

/** La risposta del gestore creato con APP_ENV = appEnv, a una richiesta con gli header dati. */
async function call(appEnv: string | undefined, headers?: HeadersInit): Promise<Reply> {
  return read(createEchoHeadersHandler({ appEnv: () => appEnv })(echoRequest(headers)));
}

/** La risposta della route con APP_ENV = appEnv nell'ambiente del processo. */
async function callRoute(appEnv: string | undefined, headers?: HeadersInit): Promise<Reply> {
  vi.stubEnv('APP_ENV', appEnv);
  return read(route.GET(echoRequest(headers)));
}

function json(reply: Reply): Record<string, unknown> {
  return JSON.parse(reply.text) as Record<string, unknown>;
}

/** Il corpo atteso: i quattro header, con null per quelli non dati. */
function echoed(values: Readonly<Record<string, string>>): Record<string, string | null> {
  return Object.fromEntries(EXPECTED_HEADERS.map((name) => [name, values[name] ?? null]));
}

/** APP_ENV come testo leggibile nei messaggi: `APP_ENV assente`, `APP_ENV=" test"`. */
function label(appEnv: string | undefined): string {
  return appEnv === undefined ? 'APP_ENV assente' : `APP_ENV=${JSON.stringify(appEnv)}`;
}

/** Controlla che nessun header della risposta riporti un valore mandato dal client (SENT_MARKS). */
function expectNoSentValueInHeaders(reply: Reply, where: string): void {
  for (const [name, value] of reply.headers) {
    for (const mark of SENT_MARKS) {
      expect(value, `${where}: header ${name}`).not.toContain(mark);
    }
  }
}

/**
 * Le proprietà di console che sono funzioni (log, info, warn, error, debug, trace, dir, dirxml, table, assert, count,
 * time, group, …), tranne il costruttore Console: nessun modo di scrivere con console resta fuori dalla sorveglianza.
 */
function consoleMethodNames(): string[] {
  const properties = console as unknown as Readonly<Record<string, unknown>>;
  return Object.getOwnPropertyNames(console).filter(
    (name) => name !== 'Console' && typeof properties[name] === 'function',
  );
}

/**
 * Esegue `action` e restituisce ogni scrittura nel log: le chiamate a ogni metodo di console e le scritture dirette su
 * stdout e stderr. Alla fine rimette tutti i metodi com'erano.
 */
async function logsDuring(action: () => Promise<void>): Promise<string[]> {
  const methods = consoleMethodNames();
  expect(methods, 'i metodi di console sorvegliati').toEqual(expect.arrayContaining([...CONSOLE_WRITERS]));
  const output: string[] = [];
  const spied = console as unknown as Record<string, (...args: unknown[]) => unknown>;
  const consoleSpies = methods.map((method) =>
    vi.spyOn(spied, method).mockImplementation((...args: unknown[]) => {
      output.push(`console.${method}: ${args.map(String).join(' ')}`);
    }),
  );
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    output.push(`stdout: ${String(chunk)}`);
    return true;
  });
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    output.push(`stderr: ${String(chunk)}`);
    return true;
  });
  try {
    await action();
  } finally {
    for (const spy of consoleSpies) spy.mockRestore();
    stdout.mockRestore();
    stderr.mockRestore();
  }
  return output;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GET /api/health/echo-headers (createEchoHeadersHandler)', () => {
  it('06§Caddy: ECHOED_HEADERS sono, in quest’ordine, i tre header interni che Caddy toglie (x-middleware-subrequest, x-shop-id, x-nonce) e x-forwarded-for (06§DNS), e nient’altro', () => {
    expect(ECHOED_HEADERS).toEqual(EXPECTED_HEADERS);
  });

  it('06§Caddy: con APP_ENV=test risponde 200 in JSON, con cache-control no-store, e rispecchia i valori ricevuti di x-middleware-subrequest, x-shop-id e x-nonce', async () => {
    const reply = await call('test', INTERNAL);
    expect(reply.status).toBe(200);
    expect(reply.headers.get('content-type')).toMatch(/^application\/json\s*(;|$)/);
    expect(reply.headers.get('cache-control')).toBe('no-store');
    const body = json(reply);
    expect(Object.keys(body), 'le chiavi del corpo, in quest’ordine').toEqual(EXPECTED_HEADERS);
    expect(body).toEqual(echoed(INTERNAL));
  });

  it('06§Caddy: con APP_ENV=test un header che manca vale null e uno arrivato vuoto torna vuoto: la prova esterna distingue un header tolto da uno svuotato', async () => {
    const none = await call('test');
    expect(none.status).toBe(200);
    expect(json(none)).toEqual(echoed({}));
    const some = { 'x-middleware-subrequest': '', 'x-nonce': 'VALORE-PROVA-NONCE' };
    expect(json(await call('test', some))).toEqual(echoed(some));
  });

  it('06§Caddy: con APP_ENV=test i valori tornano identici anche con due punti, virgolette, barre e graffe', async () => {
    const values = {
      // La forma del valore usata contro le versioni precedenti di Next.js, quelle con il middleware.
      'x-middleware-subrequest': 'middleware:middleware:middleware:middleware:middleware',
      'x-shop-id': 'VALORE-PROVA-"virgolette"\\barra/{graffe},virgola',
      'x-nonce': 'VALORE-PROVA+base64/==',
    };
    // I nomi in maiuscolo, come li può scrivere curl nella prova esterna. Che il nome non distingua maiuscole e
    // minuscole lo garantisce Headers, prima del gestore: su questo il caso non prova il gestore.
    const reply = await call('test', {
      'X-Middleware-Subrequest': values['x-middleware-subrequest'],
      'X-SHOP-ID': values['x-shop-id'],
      'X-Nonce': values['x-nonce'],
    });
    expect(reply.status).toBe(200);
    expect(json(reply)).toEqual(echoed(values));
  });

  // Il client manda un x-forwarded-for falso: con Caddy davanti, all'app deve arrivare solo l'indirizzo vero (06 §DNS).
  // L'endpoint restituisce il valore intero, così come è arrivato: non il primo o l'ultimo indirizzo, così la prova
  // esterna vede anche un indirizzo falso aggiunto davanti a quello vero, e senza normalizzarlo né scartarlo quando non
  // è un indirizzo. Headers toglie solo gli spazi all'inizio e alla fine del valore intero: gli spazi in mezzo, le
  // maiuscole e gli zeri di un IPv6 arrivano al gestore, che li restituisce uguali.
  it('06§DNS: con APP_ENV=test x-forwarded-for torna esattamente come è arrivato, con IPv4, IPv6, più indirizzi e valori che non sono indirizzi, senza toccare spazi, maiuscole o zeri: la prova esterna vede se all’app arriva l’indirizzo vero o quello falso del client', async () => {
    for (const value of [
      '203.0.113.7',
      FORWARDED_FOR,
      '2001:db8::7',
      '2001:db8::7, 198.51.100.9',
      '192.0.2.1, 2001:db8::7',
      // Valori che un gestore che normalizza o filtra cambierebbe: tornano uguali.
      '203.0.113.7,10.0.0.1',
      '203.0.113.7 ,  10.0.0.1',
      '2001:DB8::7',
      '2001:0db8:0:0:0:0:0:7',
      'VALORE-PROVA-XFF-FALSO, 203.0.113.7',
      'unknown',
    ]) {
      const reply = await call('test', { 'x-forwarded-for': value });
      expect(reply.status, JSON.stringify(value)).toBe(200);
      expect(json(reply), JSON.stringify(value)).toEqual(echoed({ 'x-forwarded-for': value }));
    }
    // Due righe dello stesso header le unisce Headers in un valore solo, con `, `, prima del gestore (sul server lo fa
    // Node, per x-forwarded-for): lo garantisce Headers, e su questo il caso non prova il gestore. Le righe ripetute
    // mandate dal client sono materia della prova esterna, perché che cosa arriva all'app lo decide Caddy, non il
    // gestore: nella lista di controllo docs/verifiche/fon-t07b.md la terza richiesta di F9, con -4, manda due righe
    // x-forwarded-for (203.0.113.7 e 198.51.100.9), e F11 controlla che nella risposta torni solo l'indirizzo vero
    // della produzione, nessuno degli indirizzi falsi mandati.
    const repeated = new Headers();
    repeated.append('x-forwarded-for', '203.0.113.7');
    repeated.append('x-forwarded-for', '198.51.100.9');
    expect(json(await call('test', repeated))).toEqual(echoed({ 'x-forwarded-for': '203.0.113.7, 198.51.100.9' }));
  });

  it('02§Instradamento: con APP_ENV diverso da test esatto (prod, dev, assente, vuoto, in maiuscolo, con spazi) risponde 404 senza corpo, e nessun header della risposta riporta i valori o gli indirizzi mandati', async () => {
    // Il controllo degli header vale solo se ogni valore mandato, tranne gli indirizzi, porta il segno.
    expect(Object.values({ ...INTERNAL, ...OTHER }).every((value) => value.includes(PROBE_MARKER))).toBe(true);
    for (const appEnv of NOT_TEST) {
      const reply = await call(appEnv, ALL_HEADERS);
      expect(reply.status, label(appEnv)).toBe(404);
      expect(reply.text, label(appEnv)).toBe('');
      expectNoSentValueInHeaders(reply, label(appEnv));
    }
  });

  it('02§Instradamento: APP_ENV si legge a ogni richiesta, non quando si crea il gestore', async () => {
    let appEnv: string | undefined = 'prod';
    const builtOnProd = createEchoHeadersHandler({ appEnv: () => appEnv });
    expect((await read(builtOnProd(echoRequest(INTERNAL)))).status, 'creato con prod').toBe(404);
    appEnv = 'test';
    expect((await read(builtOnProd(echoRequest(INTERNAL)))).status, 'poi test').toBe(200);
    const builtOnTest = createEchoHeadersHandler({ appEnv: () => appEnv });
    expect((await read(builtOnTest(echoRequest(INTERNAL)))).status, 'creato con test').toBe(200);
    appEnv = 'prod';
    expect((await read(builtOnTest(echoRequest(INTERNAL)))).status, 'poi prod').toBe(404);
    expect((await read(builtOnProd(echoRequest(INTERNAL)))).status, 'di nuovo prod').toBe(404);
  });
});

describe('route GET /api/health/echo-headers (src/app/api/health/echo-headers/route.ts)', () => {
  it('02§Instradamento: la route è sempre dinamica (dynamic = force-dynamic, mai force-static) e gira in Node (runtime = nodejs)', () => {
    expect(route.dynamic).toBe('force-dynamic');
    expect(route.runtime).toBe('nodejs');
  });

  // Ai metodi che la route non esporta Next 16.4.6 risponde 405, tranne HEAD, che ricava da GET (stessi header, senza
  // corpo), e OPTIONS, a cui risponde 204 con l'header Allow
  // (next/dist/server/route-modules/app-route/helpers/auto-implement-methods.js).
  it('02§Instradamento: fra i metodi HTTP la route esporta solo GET, così Next risponde 405 a POST, PUT, PATCH e DELETE', () => {
    expect(Object.keys(route).filter((name) => NEXT_HTTP_METHODS.includes(name))).toEqual(['GET']);
    expect(route.GET).toBeTypeOf('function');
  });

  it('02§Instradamento: GET legge APP_ENV a ogni richiesta: 200 con test, 404 senza corpo con ogni altro valore (prod, dev, assente, vuoto, in maiuscolo, con spazi), e nessun header della risposta riporta i valori o gli indirizzi mandati', async () => {
    expect((await callRoute('test', ALL_HEADERS)).status, label('test')).toBe(200);
    for (const appEnv of NOT_TEST) {
      const reply = await callRoute(appEnv, ALL_HEADERS);
      expect(reply.status, label(appEnv)).toBe(404);
      expect(reply.text, label(appEnv)).toBe('');
      expectNoSentValueInHeaders(reply, label(appEnv));
    }
    expect((await callRoute('test', ALL_HEADERS)).status, `${label('test')}, di nuovo`).toBe(200);
  });

  it('06§Caddy: con APP_ENV=test GET rispecchia x-middleware-subrequest, x-shop-id, x-nonce e x-forwarded-for ricevuti, in JSON con cache-control no-store', async () => {
    const reply = await callRoute('test', ALL_HEADERS);
    expect(reply.status).toBe(200);
    expect(reply.headers.get('content-type')).toMatch(/^application\/json\s*(;|$)/);
    expect(reply.headers.get('cache-control')).toBe('no-store');
    const body = json(reply);
    expect(Object.keys(body), 'le chiavi del corpo, in quest’ordine').toEqual(EXPECTED_HEADERS);
    expect(body).toEqual(echoed({ ...INTERNAL, 'x-forwarded-for': FORWARDED_FOR }));
  });
});

describe('dati personali (00 §4.2)', () => {
  // Un gestore sbagliato potrebbe ricavare l'indirizzo da un altro header quando x-forwarded-for manca
  // (`x-forwarded-for ?? x-real-ip`). Con i soli altri header, oppure con x-real-ip, forwarded o cf-connecting-ip da
  // soli, uno alla volta, con il segno o con un indirizzo vero e proprio, i quattro valori restano null.
  it('00§4.2: nessun altro header della richiesta arriva nella risposta, né nel corpo né negli header (cookie, authorization, host, x-real-ip, forwarded, cf-connecting-ip, x-forwarded-host, …), con APP_ENV=test e senza; senza x-forwarded-for i quattro valori restano null, anche con x-real-ip, forwarded o cf-connecting-ip', async () => {
    expect(Object.values(OTHER).every((value) => value.includes(OTHER_MARKER))).toBe(true);
    const alone = [...Object.entries(ADDRESS_HEADERS), ...Object.entries(ADDRESS_HEADERS_WITH_ADDRESS)];
    const cases: PrivacyCase[] = [
      ['tutti gli header', ALL_HEADERS, echoed({ ...INTERNAL, 'x-forwarded-for': FORWARDED_FOR })],
      ['solo gli altri header', OTHER, echoed({})],
      ...alone.map(([name, value]): PrivacyCase => [`solo ${name}: ${value}`, { [name]: value }, echoed({})]),
    ];
    for (const appEnv of ['test', 'prod', undefined]) {
      for (const [what, headers, expected] of cases) {
        const replies: Array<[string, Reply]> = [
          [`gestore, ${label(appEnv)}, ${what}`, await call(appEnv, headers)],
          [`route, ${label(appEnv)}, ${what}`, await callRoute(appEnv, headers)],
        ];
        for (const [where, reply] of replies) {
          expect(reply.status, where).toBe(appEnv === 'test' ? 200 : 404);
          expect(reply.text, `${where}: corpo`).not.toContain(OTHER_MARKER);
          expect(reply.text, `${where}: corpo`).not.toContain(OTHER_ADDRESS);
          expectNoSentValueInHeaders(reply, where);
          if (appEnv === 'test') {
            expect(Object.keys(json(reply)), `${where}: chiavi`).toEqual(EXPECTED_HEADERS);
            expect(json(reply), where).toEqual(expected);
          }
        }
      }
    }
  });

  // Un gestore sbagliato potrebbe scrivere nel log solo quando x-forwarded-for manca: un avviso, oppure l'indirizzo
  // preso da un altro header. Per questo, con APP_ENV=test, il log si sorveglia anche con i soli altri header, con
  // una richiesta senza header e con x-real-ip, forwarded o cf-connecting-ip da soli, uno alla volta, con il segno o
  // con un indirizzo vero e proprio.
  it('00§4.2: il gestore e la route non scrivono nulla nel log (ogni metodo di console, stdout, stderr), con APP_ENV=test anche quando x-forwarded-for manca, e con gli altri valori', async () => {
    const alone = [...Object.entries(ADDRESS_HEADERS), ...Object.entries(ADDRESS_HEADERS_WITH_ADDRESS)];
    const sentOnTest: ReadonlyArray<Readonly<Record<string, string>>> = [
      ALL_HEADERS,
      OTHER,
      {},
      ...alone.map(([name, value]) => ({ [name]: value })),
    ];
    const onTest: number[] = [];
    const onOthers: number[] = [];
    const output = await logsDuring(async () => {
      for (const headers of sentOnTest) {
        onTest.push((await call('test', headers)).status);
        onTest.push((await callRoute('test', headers)).status);
      }
      for (const appEnv of NOT_TEST) {
        onOthers.push((await call(appEnv, ALL_HEADERS)).status);
        onOthers.push((await callRoute(appEnv, ALL_HEADERS)).status);
      }
    });
    expect(output).toEqual([]);
    expect(new Set(onTest), 'con APP_ENV=test').toEqual(new Set([200]));
    expect(new Set(onOthers), 'con gli altri valori').toEqual(new Set([404]));
  });
});

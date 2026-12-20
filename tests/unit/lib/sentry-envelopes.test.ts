import * as Sentry from '@sentry/node';
import { DrizzleQueryError } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { nodeSentryOptions, registerDscScrubber } from '@/lib/sentry-node';
import { SENTRY_TEST_VALUES, sentryTestError } from '@/lib/sentry-test-error';

// Quello che Sentry invierebbe davvero (08 OPS-012 e §Sentry, «Prova di OPS-T04»; OPS-T04, note del piano del
// 17/12/2026). @sentry/node 11 parte con le opzioni di src/lib/sentry-node.ts e un trasporto finto che conserva le buste
// invece di mandarle: nessuna rete. Sui server le tracce sono spente; qui si accendono (tracesSampleRate: 1) per provare
// che, se un giorno si accendessero, anche le transazioni e gli span arriverebbero puliti, compreso il nome della
// transazione nell'header trace della busta (registerDscScrubber, evento createDsc del client).
// I valori da non inviare contengono «SEGRETO», oppure sono l'email, il numero e il token dell'errore di prova.

const SECRET = 'SEGRETO';
const EMAIL = 'mario.rossi@example.com';
const CONFIG = {
  dsn: 'https://chiavepubblica@o123.ingest.de.sentry.io/456',
  environment: 'test',
  release: 'v-prova-ops-t04',
};

const bodies: string[] = [];
const decoder = new TextDecoder();

beforeAll(() => {
  Sentry.init({
    ...nodeSentryOptions(CONFIG),
    tracesSampleRate: 1,
    transport: (options) =>
      Sentry.createTransport(options, async (request) => {
        bodies.push(typeof request.body === 'string' ? request.body : decoder.decode(request.body));
        return { statusCode: 200 };
      }),
  });
  registerDscScrubber(Sentry.getClient());
});

afterAll(async () => {
  await Sentry.close(2000);
});

beforeEach(() => {
  bodies.length = 0;
});

/** Svuota le code dell'SDK e restituisce il testo di tutte le buste inviate dall'ultimo beforeEach. */
async function sent(): Promise<string> {
  await Sentry.flush(2000);
  return bodies.join('\n');
}

describe('buste inviate da @sentry/node con le opzioni del progetto', () => {
  it('OPS-012 (nota di NEG-T02): un DrizzleQueryError lanciato direttamente arriva come [filtrato], senza query né parametri', async () => {
    Sentry.captureException(
      new DrizzleQueryError('select * from "users" where "email" = $1', [EMAIL, 'SEGRETOparam'], new Error('chiusa')),
    );
    const all = await sent();
    expect(bodies.length).toBeGreaterThan(0);
    expect(all).toContain('[filtrato]');
    expect(all).not.toContain('Failed query');
    expect(all).not.toContain(EMAIL);
    expect(all).not.toContain(SECRET);
  });

  it('OPS-012 (nota di NEG-T02): un DrizzleQueryError nella cause di un altro errore arriva come [filtrato]', async () => {
    const inner = new DrizzleQueryError('select 1 where "token" = $1', ['SEGRETOtoken']);
    Sentry.captureException(new Error('lettura del negozio non riuscita', { cause: inner }));
    const all = await sent();
    expect(all).toContain('lettura del negozio non riuscita');
    expect(all).not.toContain('Failed query');
    expect(all).not.toContain(SECRET);
  });

  it('OPS-012: un errore durante una richiesta con token, cookie, corpo, utente e IP arriva senza nessuno di questi, con versione e ambiente', async () => {
    Sentry.withIsolationScope((scope) => {
      scope.setSDKProcessingMetadata({
        normalizedRequest: {
          method: 'POST',
          url: 'https://app.foondaco.it/invito/SEGRETOinvito?k=SEGRETOk&next=%2Fsicurezza%2Fconferma%2FSEGRETOconferma',
          query_string: 'k=SEGRETOk&next=%2Fsicurezza%2Fconferma%2FSEGRETOconferma',
          headers: {
            'user-agent': 'Mozilla/5.0 (prova)',
            referer: 'https://app.foondaco.it/recupera-password/SEGRETOrecupero',
            cookie: 'sessione=SEGRETOcookie',
            authorization: 'Bearer SEGRETOauth',
            'x-health-token': 'SEGRETOhealth',
            'next-router-state-tree': '%5B%22SEGRETOalbero%22%5D',
          },
          cookies: { sessione: 'SEGRETOcookie' },
          data: '{"password":"SEGRETOpassword"}',
        },
        ipAddress: '203.0.113.7',
      });
      scope.setTransactionName('POST /invito/SEGRETOinvito');
      scope.setUser({ id: 'utente-1', email: EMAIL, ip_address: '203.0.113.7' });
      Sentry.addBreadcrumb({
        category: 'navigation',
        data: { from: '/registra-passkey/SEGRETOpasskey', to: '/accedi?next=%2Finvito%2FSEGRETOinvito' },
      });
      Sentry.addBreadcrumb({ category: 'console', message: `console con ${EMAIL} e SEGRETOconsole` });
      Sentry.captureException(new Error(`errore della pagina per ${EMAIL}, codice 123456`));
    });
    const all = await sent();
    expect(bodies.length).toBeGreaterThan(0);
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain(EMAIL);
    expect(all).not.toContain('123456');
    expect(all).not.toContain('203.0.113.7');
    expect(all).toContain('"release":"v-prova-ops-t04"');
    expect(all).toContain('"environment":"test"');
  });

  it('OPS-012: una transazione su ciascun URL con un token, con span figli, arriva senza il token in nessun campo, compresi i dati degli span e l’header trace', async () => {
    const urls = [
      '/invito/SEGRETOinvito',
      '/recupera-password/SEGRETOrecupero',
      '/registra-passkey/SEGRETOpasskey',
      '/sicurezza/conferma/SEGRETOconferma',
      '/api/health/deep?k=SEGRETOk',
      '/accedi?next=%2Fsicurezza%2Fconferma%2FSEGRETOconferma',
    ];
    for (const url of urls) {
      Sentry.startSpan(
        {
          name: `GET ${url}`,
          op: 'http.server',
          attributes: {
            'http.target': url,
            'url.full': `https://app.foondaco.it${url}`,
            'url.query': 'next=%2Fsicurezza%2Fconferma%2FSEGRETOconferma',
          },
        },
        () => {
          Sentry.startSpan(
            {
              name: `figlio ${url}`,
              attributes: {
                'url.query': 'k=SEGRETOk',
                'url.path': url,
                'drizzle.query.params': '["SEGRETOparam"]',
              },
            },
            () => undefined,
          );
        },
      );
    }
    const all = await sent();
    expect(all).toContain('"type":"transaction"');
    expect(all).not.toContain(SECRET);
  });

  it('OPS-012: l’errore di prova (quello di /api/health/deep?sentry=prova e di SIGUSR2 al worker) arriva con [filtrato] al posto di email, numero e token', async () => {
    Sentry.captureException(sentryTestError('worker'));
    const all = await sent();
    expect(all).toContain('[filtrato]');
    expect(all).not.toContain(SENTRY_TEST_VALUES.email);
    expect(all).not.toContain(SENTRY_TEST_VALUES.number);
    expect(all).not.toContain(SENTRY_TEST_VALUES.token);
  });
});

/** I frame degli eventi d'errore nelle buste inviate (una riga JSON per parte della busta). */
function sentFrames(all: string): unknown[] {
  const frames: unknown[] = [];
  for (const line of all.split('\n')) {
    let item: unknown;
    try {
      item = JSON.parse(line);
    } catch {
      continue;
    }
    const values =
      (item as { exception?: { values?: { stacktrace?: { frames?: unknown[] } }[] } } | null)?.exception?.values ?? [];
    for (const value of values) frames.push(...(value.stacktrace?.frames ?? []));
  }
  return frames;
}

// Seconda revisione di OPS-T04 (20/12/2026). Il lettore dello stack predefinito di @sentry/node prendeva per frame ogni
// riga di error.stack dopo la prima che contiene «at » (anche dentro una parola, come in «Murat» o «what»): con un
// messaggio su più righe il testo arrivava a Sentry nel filename, nel module e nella function dei frame. Per un
// DrizzleQueryError la seconda riga è «params: …», con i parametri della query, anche nella cause di un altro errore.
describe('le righe di un messaggio su più righe nella busta', () => {
  it('OPS-012 (nota di NEG-T02): un DrizzleQueryError con parametri che contengono «at » arriva senza parametri, diretto e nella cause', async () => {
    const params = ['Murat SEGRETOcognome', '+39 SEGRETOtelefono', 'great SEGRETOtesto'];
    Sentry.captureException(new DrizzleQueryError('select 1 where "name" = $1', params));
    Sentry.captureException(
      new Error('lettura del negozio non riuscita', {
        cause: new DrizzleQueryError('select 2 where "name" = $1', params),
      }),
    );
    const all = await sent();
    expect(all).toContain('lettura del negozio non riuscita');
    expect(sentFrames(all).length).toBeGreaterThan(0);
    expect(all).not.toContain(SECRET);
  });

  it('OPS-012: un errore con un messaggio su più righe arriva con i soli frame dello stack, senza righe del messaggio', async () => {
    Sentry.captureException(new Error('prima riga\nseconda riga: what SEGRETOseconda\n  terza riga at SEGRETOterza'));
    const frames = sentFrames(await sent());
    expect(frames.length).toBeGreaterThan(0);
    expect(JSON.stringify(frames)).not.toContain(SECRET);
  });
});

// Revisione di OPS-T04 (19/12/2026). L'accettazione di OPS-012 chiede il Referer /accedi?next=%2Fsicurezza%2Fconferma%2F…
// anche su un evento catturato con il trasporto finto. Gli header di una richiesta in arrivo l'SDK non li aggiunge
// (dataCollection.httpHeaders: false), quindi l'header si mette nell'evento: arriva a beforeSend, e nella busta resta
// il Referer con [filtrato] (codificato, dentro next) al posto del token.
describe('il Referer di OPS-012 nella busta', () => {
  it('OPS-012: un evento con /accedi?next=%2Fsicurezza%2Fconferma%2F<token> nel Referer arriva con [filtrato] al posto del token', async () => {
    Sentry.captureEvent({
      message: 'errore di prova con il Referer',
      request: {
        url: 'https://app.foondaco.it/accedi',
        headers: {
          'User-Agent': 'Mozilla/5.0 (prova)',
          Referer: 'https://app.foondaco.it/accedi?next=%2Fsicurezza%2Fconferma%2FSEGRETOconferma',
        },
      },
    });
    const all = await sent();
    expect(all).toContain('errore di prova con il Referer');
    expect(all).toContain('https://app.foondaco.it/accedi?next=%2Fsicurezza%2Fconferma%2F%5Bfiltrato%5D');
    expect(all).not.toContain(SECRET);
  });
});

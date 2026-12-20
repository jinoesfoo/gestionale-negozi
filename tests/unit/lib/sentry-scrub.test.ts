import { describe, expect, it } from 'vitest';
import {
  FILTERED,
  replaceEmails,
  scrubBreadcrumb,
  scrubDsc,
  scrubEvent,
  scrubMessage,
  scrubSpan,
  scrubUrl,
  stripFragments,
} from '@/lib/sentry-scrub';

// I filtri di Sentry (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry»), funzioni pure
// di src/lib/sentry-scrub.ts usate da server, worker e browser:
// - scrubUrl toglie il frammento e mette [filtrato] al posto del segmento dopo /invito/, /recupera-password/,
//   /registra-passkey/ e /sicurezza/conferma/ e del valore di k; il valore di next (un percorso dell'app codificato) lo
//   decodifica, lo pulisce con le stesse regole e lo ricodifica. Vale per URL interi, percorsi, nomi di transazione
//   («GET /invito/…») e query senza «?» davanti;
// - scrubMessage: un messaggio che inizia con «Failed query:» (il DrizzleQueryError di drizzle-orm, con query e
//   parametri) diventa [filtrato]; altrimenti email e sequenze di 4–6 cifre diventano [filtrato], più le regole di
//   scrubUrl;
// - scrubEvent (beforeSend e beforeSendTransaction): degli header tiene solo user-agent e referer (pulito), toglie
//   corpo, cookie e utente, pulisce URL, query, transazione, messaggi, eccezioni (cause comprese), briciole, contesti e
//   ogni stringa che contiene uno dei segni; negli span toglie drizzle.query.params, gli header, il corpo e l'IP;
// - scrubBreadcrumb (beforeBreadcrumb): scarta le briciole console, pulisce URL e messaggi;
// - scrubSpan (beforeSendSpan) e scrubDsc (createDsc: il nome della transazione nell'header trace della busta).
// I token di prova contengono tutti «SEGRETO»: nessun risultato deve contenerlo.

const SECRET = 'SEGRETO';
const EMAIL = 'mario.rossi@example.com';

/** Il testo intero dell'oggetto, per cercare i valori che non devono restare in nessun campo. */
const text = (value: unknown) => JSON.stringify(value);

type ErrorEventArg = Parameters<typeof scrubEvent>[0];
type BreadcrumbArg = Parameters<typeof scrubBreadcrumb>[0];
type SpanArg = Parameters<typeof scrubSpan>[0];
type DscArg = Parameters<typeof scrubDsc>[0];

describe('scrubUrl', () => {
  it.each([
    ['/invito/SEGRETOinvito', '/invito/[filtrato]'],
    ['/recupera-password/SEGRETOrecupero', '/recupera-password/[filtrato]'],
    ['/registra-passkey/SEGRETOpasskey/altro', '/registra-passkey/[filtrato]/altro'],
    ['/sicurezza/conferma/SEGRETOconferma', '/sicurezza/conferma/[filtrato]'],
    [
      'https://app.foondaco.it/recupera-password/SEGRETOrecupero?pagina=2',
      'https://app.foondaco.it/recupera-password/[filtrato]?pagina=2',
    ],
    ['GET /invito/SEGRETOinvito', 'GET /invito/[filtrato]'],
    ['/api/health/deep?k=SEGRETOk&x=1', '/api/health/deep?k=[filtrato]&x=1'],
    [
      'https://app.foondaco.it/api/health/deep?x=1&k=SEGRETOk',
      'https://app.foondaco.it/api/health/deep?x=1&k=[filtrato]',
    ],
    ['k=SEGRETOk&x=1', 'k=[filtrato]&x=1'],
    ['?k=SEGRETOk', '?k=[filtrato]'],
    ['/accedi#SEGRETOframmento', '/accedi'],
    ['https://app.foondaco.it/invito/SEGRETOinvito#SEGRETOframmento', 'https://app.foondaco.it/invito/[filtrato]'],
  ])('OPS-012: %s diventa %s', (input, expected) => {
    expect(scrubUrl(input)).toBe(expected);
  });

  it('OPS-012: lascia com’è un URL senza segni (anche un parametro che finisce per k, come blink)', () => {
    for (const url of [
      'https://app.foondaco.it/n/negozio-a/prodotti?pagina=2',
      '/pagina?blink=3',
      'GET /n/[slug]/prodotti',
      '/api/health',
    ]) {
      expect(scrubUrl(url)).toBe(url);
    }
  });

  it('OPS-012: il valore di next si decodifica, si pulisce con le stesse regole e si ricodifica', () => {
    const scrubbed = scrubUrl('/accedi?next=%2Fsicurezza%2Fconferma%2FSEGRETOconferma');
    expect(scrubbed).not.toContain(SECRET);
    const next = new URL(scrubbed, 'https://app.foondaco.it').searchParams.get('next');
    expect(next).toBe(`/sicurezza/conferma/${FILTERED}`);
  });

  it('OPS-012: next pulito anche quando porta a sua volta il parametro k, e anche in una query senza «?»', () => {
    const withK = scrubUrl('https://app.foondaco.it/accedi?next=%2Fapi%2Fhealth%2Fdeep%3Fk%3DSEGRETOk');
    expect(withK).not.toContain(SECRET);
    expect(new URL(withK).searchParams.get('next')).toBe(`/api/health/deep?k=${FILTERED}`);

    const bare = scrubUrl('next=%2Fsicurezza%2Fconferma%2FSEGRETOconferma');
    expect(bare).not.toContain(SECRET);
    expect(decodeURIComponent(bare)).toBe(`next=/sicurezza/conferma/${FILTERED}`);
  });
});

describe('scrubMessage', () => {
  it('OPS-012 (nota di NEG-T02): un messaggio che inizia con «Failed query:» diventa [filtrato] per intero', () => {
    const message = `Failed query: select * from "users" where "email" = $1\nparams: ${EMAIL},SEGRETOparam`;
    expect(scrubMessage(message)).toBe(FILTERED);
  });

  it('OPS-012: email e sequenze di 4–6 cifre diventano [filtrato]; numeri di 1–3 cifre restano', () => {
    expect(scrubMessage(`Utente ${EMAIL} non trovato`)).toBe(`Utente ${FILTERED} non trovato`);
    expect(scrubMessage('Codice 123456 errato (tentativo 2 di 1234)')).toBe(
      `Codice ${FILTERED} errato (tentativo 2 di ${FILTERED})`,
    );
    expect(scrubMessage('Errore 500 dal fornitore')).toBe('Errore 500 dal fornitore');
  });

  it('OPS-012: nei messaggi valgono anche le regole degli URL', () => {
    const scrubbed = scrubMessage('Invito /invito/SEGRETOinvito scaduto; ritorno a /accedi?k=SEGRETOk');
    expect(scrubbed).not.toContain(SECRET);
    expect(scrubbed).toContain(`/invito/${FILTERED}`);
  });
});

describe('scrubBreadcrumb', () => {
  it('OPS-012: le briciole console si scartano', () => {
    expect(scrubBreadcrumb({ category: 'console', level: 'error', message: `errore per ${EMAIL}` })).toBeNull();
  });

  it('OPS-012: navigazione, fetch e xhr senza token; messaggi senza email né cifre', () => {
    const crumbs: BreadcrumbArg[] = [
      {
        category: 'navigation',
        data: { from: '/invito/SEGRETOinvito', to: '/accedi?next=%2Fsicurezza%2Fconferma%2FSEGRETOconferma' },
      },
      { category: 'fetch', data: { method: 'GET', url: 'https://app.foondaco.it/api/health/deep?k=SEGRETOk' } },
      { category: 'xhr', data: { method: 'POST', url: '/registra-passkey/SEGRETOpasskey' } },
      { category: 'http', data: { url: 'https://api.example.com/v1/clienti', 'url.query': 'k=SEGRETOk' } },
      // Le briciole ui.* si scartano (revisione di OPS-T04): il messaggio di una briciola resta, in un'altra categoria.
      { category: 'sentry.event', message: `invia codice 123456 a ${EMAIL}` },
    ];
    for (const crumb of crumbs) {
      const scrubbed = scrubBreadcrumb(structuredClone(crumb));
      expect(scrubbed).not.toBeNull();
      expect(text(scrubbed)).not.toContain(SECRET);
      expect(text(scrubbed)).not.toContain(EMAIL);
      expect(text(scrubbed)).not.toContain('123456');
    }
  });
});

describe('scrubEvent', () => {
  /** Un evento d'errore con un valore da togliere in ogni campo che Sentry può riempire. */
  function errorEvent(): ErrorEventArg {
    return {
      message: `Errore per ${EMAIL}`,
      logentry: { message: 'codice 123456', params: [EMAIL] },
      transaction: 'GET /invito/SEGRETOinvito',
      user: { id: 'utente-1', email: EMAIL, ip_address: '203.0.113.7' },
      request: {
        method: 'GET',
        url: 'https://app.foondaco.it/invito/SEGRETOinvito?k=SEGRETOk#SEGRETOframmento',
        query_string: 'k=SEGRETOk&next=%2Fsicurezza%2Fconferma%2FSEGRETOconferma',
        data: '{"password":"SEGRETOpassword"}',
        cookies: { sessione: 'SEGRETOcookie' },
        headers: {
          'User-Agent': 'Mozilla/5.0 (prova)',
          Referer: 'https://app.foondaco.it/recupera-password/SEGRETOrecupero',
          Cookie: 'sessione=SEGRETOcookie',
          Authorization: 'Bearer SEGRETOauth',
          'x-health-token': 'SEGRETOhealth',
          'next-router-state-tree': '%5B%22%22%2C%7B%22children%22%3A%5B%22SEGRETOalbero%22%5D%7D%5D',
          'next-url': '/registra-passkey/SEGRETOpasskey',
          'x-forwarded-for': '203.0.113.7',
        },
      },
      exception: {
        values: [
          { type: 'Error', value: 'Failed query: select 1 where token = $1\nparams: SEGRETOparam' },
          { type: 'Error', value: `Errore esterno per ${EMAIL}, codice 654321` },
        ],
      },
      breadcrumbs: [
        { category: 'navigation', data: { from: '/invito/SEGRETOinvito', to: '/accedi' } },
        { category: 'fetch', data: { url: 'https://app.foondaco.it/api/health/deep?k=SEGRETOk' } },
        { category: 'console', message: `log con ${EMAIL}` },
      ],
      contexts: { nextjs: { request_path: '/invito/SEGRETOinvito', router_kind: 'App Router' } },
      tags: { pagina: '/sicurezza/conferma/SEGRETOconferma' },
      extra: { indirizzo: 'https://app.foondaco.it/registra-passkey/SEGRETOpasskey' },
    } as ErrorEventArg;
  }

  it('OPS-012: nessun token, email, codice, cookie, corpo né IP resta in nessun campo dell’evento d’errore', () => {
    const scrubbed = scrubEvent(errorEvent());
    const all = text(scrubbed);
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain(EMAIL);
    expect(all).not.toContain('123456');
    expect(all).not.toContain('654321');
    expect(all).not.toContain('203.0.113.7');
  });

  it('OPS-012: degli header della richiesta restano solo user-agent e referer, con il referer pulito', () => {
    const scrubbed = scrubEvent(errorEvent());
    const headers = scrubbed?.request?.headers ?? {};
    expect(
      Object.keys(headers)
        .map((name) => name.toLowerCase())
        .sort(),
    ).toEqual(['referer', 'user-agent']);
    const referer = Object.entries(headers).find(([name]) => name.toLowerCase() === 'referer')?.[1];
    expect(referer).toBe(`https://app.foondaco.it/recupera-password/${FILTERED}`);
  });

  it('OPS-012: corpo, cookie e utente si tolgono; URL, query e transazione si puliscono', () => {
    const scrubbed = scrubEvent(errorEvent());
    expect(scrubbed?.request?.data).toBeUndefined();
    expect(scrubbed?.request?.cookies).toBeUndefined();
    expect(scrubbed?.user).toBeUndefined();
    expect(scrubbed?.request?.url).toBe(`https://app.foondaco.it/invito/${FILTERED}?k=${FILTERED}`);
    expect(scrubbed?.transaction).toBe(`GET /invito/${FILTERED}`);
    const query = scrubbed?.request?.query_string;
    expect(typeof query).toBe('string');
    expect(query as string).not.toContain(SECRET);
    expect((query as string).startsWith('?')).toBe(false);
    expect(query as string).toContain(`k=${FILTERED}`);
  });

  it('OPS-012 (nota di NEG-T02): il DrizzleQueryError diventa [filtrato], anche fra le cause collegate', () => {
    const scrubbed = scrubEvent(errorEvent());
    const values = scrubbed?.exception?.values ?? [];
    expect(values).toHaveLength(2);
    expect(values[0]?.value).toBe(FILTERED);
    expect(values[1]?.value).toBe(`Errore esterno per ${FILTERED}, codice ${FILTERED}`);
  });

  it('OPS-012: le briciole console dell’evento si scartano, le altre si puliscono', () => {
    const scrubbed = scrubEvent(errorEvent());
    expect(scrubbed?.breadcrumbs?.map((crumb) => crumb.category)).toEqual(['navigation', 'fetch']);
  });

  it('OPS-012: in un evento di transazione si puliscono gli attributi degli span e si tolgono parametri, header, corpo e IP', () => {
    const transaction = {
      type: 'transaction',
      transaction: 'GET /invito/SEGRETOinvito',
      contexts: {
        trace: {
          trace_id: '0123456789abcdef0123456789abcdef',
          span_id: '0123456789abcdef',
          data: {
            'http.target': '/invito/SEGRETOinvito?k=SEGRETOk',
            'url.query': 'next=%2Fsicurezza%2Fconferma%2FSEGRETOconferma',
            'http.request.header.next_router_state_tree': ['%5B%22SEGRETOalbero%22%5D'],
            'http.request.header.cookie': 'sessione=SEGRETOcookie',
            'http.request.body.data': '{"password":"SEGRETOpassword"}',
            'user.ip_address': '203.0.113.7',
            'next.route': '/invito/[token]',
          },
        },
      },
      spans: [
        {
          span_id: 'abcdef0123456789',
          trace_id: '0123456789abcdef0123456789abcdef',
          start_timestamp: 1,
          description: 'GET /registra-passkey/SEGRETOpasskey',
          data: {
            'url.full': 'https://app.foondaco.it/registra-passkey/SEGRETOpasskey',
            'url.path': '/recupera-password/SEGRETOrecupero',
            'url.query': 'k=SEGRETOk',
            'http.url': 'https://app.foondaco.it/accedi?next=%2Finvito%2FSEGRETOinvito',
            'drizzle.query.params': '["SEGRETOparam"]',
            'sentry.segment.name': 'GET /invito/SEGRETOinvito',
          },
        },
      ],
      request: { url: 'https://app.foondaco.it/invito/SEGRETOinvito', headers: { Cookie: 'sessione=SEGRETOcookie' } },
    } as unknown as ErrorEventArg;

    const scrubbed = scrubEvent(transaction) as unknown as typeof transaction & {
      contexts: { trace: { data: Record<string, unknown> } };
      spans: Array<{ data: Record<string, unknown> }>;
    };
    expect(text(scrubbed)).not.toContain(SECRET);
    expect(text(scrubbed)).not.toContain('203.0.113.7');
    const traceData = scrubbed.contexts.trace.data;
    expect(traceData['http.request.header.next_router_state_tree']).toBeUndefined();
    expect(traceData['http.request.header.cookie']).toBeUndefined();
    expect(traceData['http.request.body.data']).toBeUndefined();
    expect(traceData['user.ip_address']).toBeUndefined();
    expect(traceData['next.route']).toBe('/invito/[token]');
    const spanData = scrubbed.spans[0]?.data ?? {};
    expect(spanData['drizzle.query.params']).toBeUndefined();
    // La query senza «?» torna nella forma ricevuta.
    expect(spanData['url.query']).toBe(`k=${FILTERED}`);
  });
});

describe('scrubSpan', () => {
  it('OPS-012: uno span statico (description, data) e uno in streaming (name, attributes) escono senza token', () => {
    const staticSpan = {
      span_id: 'abcdef0123456789',
      trace_id: '0123456789abcdef0123456789abcdef',
      start_timestamp: 1,
      description: 'GET /invito/SEGRETOinvito',
      data: {
        'http.target': '/sicurezza/conferma/SEGRETOconferma?k=SEGRETOk',
        'url.query': 'next=%2Fsicurezza%2Fconferma%2FSEGRETOconferma',
        'drizzle.query.params': '["SEGRETOparam"]',
        'http.request.header.next_url': '/registra-passkey/SEGRETOpasskey',
      },
    } as unknown as SpanArg;
    const streamedSpan = {
      name: 'GET /recupera-password/SEGRETOrecupero',
      is_segment: true,
      attributes: {
        'url.query': 'k=SEGRETOk',
        'url.full': 'https://app.foondaco.it/invito/SEGRETOinvito',
        'http.request.body.data': 'SEGRETOcorpo',
      },
    } as unknown as SpanArg;

    for (const span of [staticSpan, streamedSpan]) {
      const scrubbed = scrubSpan(structuredClone(span));
      expect(text(scrubbed)).not.toContain(SECRET);
    }
  });
});

describe('scrubDsc', () => {
  it('OPS-012: il nome della transazione nel contesto della traccia (header trace della busta) si pulisce', () => {
    const dsc = {
      trace_id: '0123456789abcdef0123456789abcdef',
      public_key: 'chiave',
      transaction: 'GET /invito/SEGRETOinvito',
    } as DscArg;
    scrubDsc(dsc);
    expect(dsc.transaction).toBe(`GET /invito/${FILTERED}`);
  });
});

// Rilettura anticipata di OPS-T04 (19/12/2026). I moduli che partono prima del JavaScript mettono i loro campi
// nell'indirizzo: oltre a email e password ci sono newPassword (recupero della password), phone (sicurezza) e name
// (invito). Si filtrano k e name per nome esatto, e ogni nome che contiene pass, token, secret, code, otp, email o
// phone. Un valore con una codifica sbagliata non si può decodificare per pulirlo: si filtra intero (B2).
describe('scrubUrl, parametri dei moduli e codifiche sbagliate', () => {
  it.each([
    [`/accedi?email=${EMAIL}&password=SEGRETOpassword`, `/accedi?email=${FILTERED}&password=${FILTERED}`],
    ['/recupera-password?newPassword=SEGRETOnuova', `/recupera-password?newPassword=${FILTERED}`],
    ['/sicurezza?phone=SEGRETO3331234567', `/sicurezza?phone=${FILTERED}`],
    [
      '/invito?name=SEGRETOnome&password=SEGRETOpassword&clause=on',
      `/invito?name=${FILTERED}&password=${FILTERED}&clause=on`,
    ],
    [
      '/sicurezza?totpCode=SEGRETOtotp&confirmPassword=SEGRETOconferma&otp=SEGRETOotp',
      `/sicurezza?totpCode=${FILTERED}&confirmPassword=${FILTERED}&otp=${FILTERED}`,
    ],
    ['/gestione?role=owner&pagina=2', '/gestione?role=owner&pagina=2'],
  ])('OPS-012: %s diventa %s', (input, expected) => {
    expect(scrubUrl(input)).toBe(expected);
  });

  it('OPS-012: un valore codificato male, che non si decodifica, si filtra intero', () => {
    const scrubbed = scrubUrl('/accedi?next=%2Finvito%2FSEGRETOinvito%ZZ&pagina=2');
    expect(scrubbed).not.toContain(SECRET);
    expect(scrubbed).toBe(`/accedi?next=${FILTERED}&pagina=2`);
  });
});

describe('scrubEvent, il Referer di OPS-012', () => {
  it('OPS-012: un evento con /accedi?next=%2Fsicurezza%2Fconferma%2F<token> nell’header Referer arriva senza il token', () => {
    const scrubbed = scrubEvent({
      type: undefined,
      message: 'errore di prova',
      request: {
        url: 'https://app.foondaco.it/accedi',
        headers: {
          'User-Agent': 'Mozilla/5.0 (prova)',
          Referer: 'https://app.foondaco.it/accedi?next=%2Fsicurezza%2Fconferma%2FSEGRETOconferma',
        },
      },
    } as ErrorEventArg);
    expect(text(scrubbed)).not.toContain(SECRET);
    const referer = Object.entries(scrubbed?.request?.headers ?? {}).find(
      ([name]) => name.toLowerCase() === 'referer',
    )?.[1];
    expect(typeof referer).toBe('string');
    expect(new URL(referer as string).searchParams.get('next')).toBe(`/sicurezza/conferma/${FILTERED}`);
  });
});

// Revisione di OPS-T04 (19/12/2026). Nel browser l'integrazione Breadcrumbs registra ogni clic e ogni tasto (ui.click,
// ui.input) con il messaggio di htmlTreeAsString: tag, id e classi, e sempre i valori di aria-label, type, name, title
// e alt dell'elemento e dei suoi antenati, fino a 80 caratteri (l'elemento cliccato c'è sempre, anche se è più lungo).
// Un'etichetta con un nome o un numero arriverebbe a Sentry: le briciole ui.* si scartano, come le console. Per lo
// stesso motivo si toglie extra.arguments, dove l'SDK scrive gli elementi DOM degli ascoltatori avvolti
// ([HTMLElement: …]).
describe('scrubBreadcrumb e scrubEvent, le briciole dei clic e gli argomenti degli ascoltatori', () => {
  // Il messaggio vero del clic su <button class="azione" aria-label="Rimuovi Mario Rossi" title="Telefono 3331234567">:
  // 76 caratteri, quindi gli antenati (li, ul…) non ci stanno più.
  const CLICKED = 'button.azione[aria-label="Rimuovi Mario Rossi"][title="Telefono 3331234567"]';

  it.each(['ui.click', 'ui.input'])('OPS-012: le briciole %s si scartano', (category) => {
    expect(scrubBreadcrumb({ category, message: CLICKED })).toBeNull();
  });

  it('OPS-012: nell’evento le briciole ui.* si scartano e extra.arguments si toglie; il resto di extra resta', () => {
    const scrubbed = scrubEvent({
      type: undefined,
      message: 'errore dopo un clic',
      breadcrumbs: [
        { category: 'navigation', data: { from: '/gestione', to: '/gestione/membri' } },
        { category: 'ui.click', message: CLICKED },
        { category: 'ui.input', message: CLICKED },
      ],
      extra: { arguments: [`[HTMLElement: ${CLICKED}]`], pagina: '/gestione/membri' },
    } as ErrorEventArg);
    expect(text(scrubbed)).not.toContain('Mario Rossi');
    expect(text(scrubbed)).not.toContain('3331234567');
    expect(scrubbed?.breadcrumbs?.map((crumb) => crumb.category)).toEqual(['navigation']);
    expect(scrubbed?.extra).toEqual({ pagina: '/gestione/membri' });
  });
});

// Revisione di OPS-T04 (19/12/2026). Un'email codificata (%40 al posto di @) fuori dal valore di un parametro: in un
// percorso (l'API dei contatti di Brevo indirizza per email), in un parametro con le parentesi quadre (user[email]=), in
// un messaggio. Il percorso di un pacchetto con la versione resta, anche codificato.
describe('email codificate con %40', () => {
  const ENCODED = 'mario.rossi%40example.com';

  it.each([
    `Invio non riuscito: https://api.brevo.com/v3/contacts/${ENCODED}`,
    `Contatto ${ENCODED.toUpperCase()} non trovato`,
  ])('OPS-012: «%s» esce senza l’email', (message) => {
    const scrubbed = scrubMessage(message);
    expect(scrubbed.toLowerCase()).not.toContain('mario.rossi');
    expect(scrubbed).toContain(FILTERED);
  });

  it('OPS-012: nella richiesta e nelle briciole dell’evento l’email codificata diventa [filtrato]', () => {
    const scrubbed = scrubEvent({
      type: undefined,
      message: 'errore di prova',
      request: { url: `https://app.foondaco.it/gestione?user[email]=${ENCODED}` },
      breadcrumbs: [{ category: 'http', data: { url: `https://api.brevo.com/v3/contacts/${ENCODED}` } }],
    } as ErrorEventArg);
    expect(text(scrubbed)).not.toContain('mario.rossi');
    expect(text(scrubbed)).toContain(FILTERED);
  });

  it('OPS-012: il percorso di un pacchetto con la versione resta, anche con %40', () => {
    expect(scrubMessage('caricato da node_modules/vitest%405.1.0/dist')).toBe(
      'caricato da node_modules/vitest%405.1.0/dist',
    );
  });
});

// Revisione di OPS-T04 (19/12/2026). Un nome di parametro con le parentesi quadre (user[password]=, come lo scrivono
// molti moduli e librerie), anche codificate (user%5Bphone%5D=): il parametro non veniva riconosciuto e il valore
// restava. Conta anche il nome fra le ultime parentesi, quindi user[name] si filtra come name; gli altri restano.
describe('scrubUrl, parametri con le parentesi quadre nel nome', () => {
  it.each([
    [
      '/accedi?user[password]=SEGRETOpassword&user[name]=SEGRETOnome&user[role]=owner',
      `/accedi?user[password]=${FILTERED}&user[name]=${FILTERED}&user[role]=owner`,
    ],
    [
      '/accedi?user%5Bphone%5D=SEGRETO3331234567&user%5Bname%5D=SEGRETOnome&user%5Brole%5D=owner',
      `/accedi?user%5Bphone%5D=${FILTERED}&user%5Bname%5D=${FILTERED}&user%5Brole%5D=owner`,
    ],
    ['/gestione?filtro[pagina]=2&ordine[campo]=nome', '/gestione?filtro[pagina]=2&ordine[campo]=nome'],
  ])('OPS-012: %s diventa %s', (input, expected) => {
    expect(scrubUrl(input)).toBe(expected);
  });
});

// Seconda revisione di OPS-T04 (20/12/2026). Altri nomi di parametri il cui valore si filtra sempre:
// - le firme e le credenziali dei link firmati (S3, Google Cloud Storage, Azure, CloudFront): OPS-T08 userà link di
//   scaricamento firmati, validi 15 minuti (OPS-031), e il filtro è un file di yoo;
// - chiavi, autenticazione e sessioni (key, apikey, auth, authorization, sid, session…);
// - i nomi scritti in altri modi: first_name, last-name, displayName, user.name, name[], user[name][0], anche codificati;
// - le ricerche (q, search, query), che possono contenere nomi di persone.
// Un nome si guarda a pezzi (separati da parentesi quadre, punti, trattini, trattini bassi e maiuscole): qty, role,
// pagina e X-Amz-SignedHeaders restano.
describe('scrubUrl, nomi dei parametri della seconda revisione', () => {
  it.each([
    [
      '/file.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=SEGRETOchiave%2F20261220%2Feu-central-1%2Fs3%2Faws4_request&X-Amz-Date=20261220T120000Z&X-Amz-Expires=900&X-Amz-Security-Token=SEGRETOsessione&X-Amz-SignedHeaders=host&X-Amz-Signature=SEGRETOfirma',
      `/file.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=${FILTERED}&X-Amz-Date=20261220T120000Z&X-Amz-Expires=900&X-Amz-Security-Token=${FILTERED}&X-Amz-SignedHeaders=host&X-Amz-Signature=${FILTERED}`,
    ],
    [
      '/f?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Credential=SEGRETOconto&X-Goog-Signature=SEGRETOfirma',
      `/f?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Credential=${FILTERED}&X-Goog-Signature=${FILTERED}`,
    ],
    ['/f?sv=2022-11-02&sp=r&se=2026-12-21&sig=SEGRETOfirma', `/f?sv=2022-11-02&sp=r&se=2026-12-21&sig=${FILTERED}`],
    [
      '/f?Expires=1766236800&Signature=SEGRETOfirma&Key-Pair-Id=SEGRETOchiave',
      `/f?Expires=1766236800&Signature=${FILTERED}&Key-Pair-Id=${FILTERED}`,
    ],
    [
      '/api?key=SEGRETOa&apikey=SEGRETOb&api_key=SEGRETOc&apiKey=SEGRETOd&x-api-key=SEGRETOe',
      `/api?key=${FILTERED}&apikey=${FILTERED}&api_key=${FILTERED}&apiKey=${FILTERED}&x-api-key=${FILTERED}`,
    ],
    [
      '/api?auth=SEGRETOa&authorization=SEGRETOb&sid=SEGRETOc&session_id=SEGRETOd&sessionId=SEGRETOe',
      `/api?auth=${FILTERED}&authorization=${FILTERED}&sid=${FILTERED}&session_id=${FILTERED}&sessionId=${FILTERED}`,
    ],
    [
      '/registra?first_name=SEGRETOa&last-name=SEGRETOb&displayName=SEGRETOc&user.name=SEGRETOd&username=SEGRETOe',
      `/registra?first_name=${FILTERED}&last-name=${FILTERED}&displayName=${FILTERED}&user.name=${FILTERED}&username=${FILTERED}`,
    ],
    [
      '/registra?name[]=SEGRETOa&name[]=SEGRETOb&user[name][0]=SEGRETOc',
      `/registra?name[]=${FILTERED}&name[]=${FILTERED}&user[name][0]=${FILTERED}`,
    ],
    ['/registra?user%5Bname%5D%5B0%5D=SEGRETOa', `/registra?user%5Bname%5D%5B0%5D=${FILTERED}`],
    [
      '/negozi?q=SEGRETOa&search=SEGRETOb&query=SEGRETOc&searchTerm=SEGRETOd',
      `/negozi?q=${FILTERED}&search=${FILTERED}&query=${FILTERED}&searchTerm=${FILTERED}`,
    ],
    [
      '/gestione?role=owner&pagina=2&plan=base&qty=3&sort=data&w=64',
      '/gestione?role=owner&pagina=2&plan=base&qty=3&sort=data&w=64',
    ],
  ])('OPS-012: %s diventa %s', (input, expected) => {
    expect(scrubUrl(input)).toBe(expected);
  });
});

// Seconda revisione di OPS-T04 (20/12/2026). Le espressioni delle email e dei frammenti, applicate con replace a tutto
// il testo, riprovavano da ogni carattere di una sequenza lunga che non arrivava a un'email o a un «#»: un tempo che
// cresce con il quadrato della lunghezza (su 30.000 caratteri da 0,3 a 1 secondo, con il processo dell'app fermo).
// replaceEmails e stripFragments danno lo stesso risultato delle espressioni di prima (provato su 20.000 testi
// composti a caso, con un seme fisso), in un tempo che cresce con la lunghezza.
const EMAIL_BEFORE = /[\w.%+-]+(?:@|%40)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;
const FRAGMENT_BEFORE = /((?:https?:\/\/|(?<![\w.~%-])\/)[^\s#"'<>]*)#[^\s"'<>]*/g;

/** Un generatore pseudocasuale con un seme (mulberry32): gli stessi testi a ogni esecuzione. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `count` testi composti a caso con i pezzi dati, fino a 20 pezzi ciascuno. */
function samples(pieces: readonly string[], count: number, seed: number): string[] {
  const next = seeded(seed);
  return Array.from({ length: count }, () => {
    let sample = '';
    const length = Math.floor(next() * 21);
    for (let i = 0; i < length; i += 1) sample += pieces[Math.floor(next() * pieces.length)] ?? '';
    return sample;
  });
}

const EMAIL_PIECES = [
  'a',
  'Z',
  '9',
  '_',
  '.',
  '-',
  '+',
  '%',
  '%40',
  '%4',
  '0',
  '@',
  'it',
  'com',
  'x.y',
  'é',
  ' ',
  '/',
  '#',
  ':',
  '\n',
];
const FRAGMENT_PIECES = [
  'a',
  '0',
  '_',
  '.',
  '~',
  '%',
  '-',
  '/',
  '//',
  '#',
  'http',
  's',
  '://',
  ':',
  ' ',
  '"',
  "'",
  '<',
  '>',
  '\n',
  '\t',
  '?',
  '=',
  '&',
  'é',
];

describe('replaceEmails e stripFragments, stessi risultati in tempo lineare', () => {
  it.each([
    ['a@b.it+c@d.it', `${FILTERED}${FILTERED}`],
    ['mario@example.com.luigi@example.org', `${FILTERED}@example.org`],
    ['scrivi a mario.rossi%40example.com o a luigi@example.it.', `scrivi a ${FILTERED} o a ${FILTERED}.`],
    ['vitest@5.1.0 e vitest%405.1.0', 'vitest@5.1.0 e vitest%405.1.0'],
    ['a%40b%40c.it', FILTERED],
  ])('OPS-012: replaceEmails(%j) dà %j', (input, expected) => {
    expect(replaceEmails(input)).toBe(expected);
  });

  it.each([
    ['x#/y#z', 'x#/y'],
    ['https://a.it/b#c d', 'https://a.it/b d'],
    ['vai a /accedi#sezione e a /prodotti?x=1#y', 'vai a /accedi e a /prodotti?x=1'],
    ['a=/x#1&b=/y#2', 'a=/x'],
    ['pagina.html#sezione', 'pagina.html#sezione'],
    ['"/a#b"<c>', '"/a"<c>'],
  ])('OPS-012: stripFragments(%j) dà %j', (input, expected) => {
    expect(stripFragments(input)).toBe(expected);
  });

  it('OPS-012: replaceEmails dà lo stesso risultato dell’espressione di prima su 20.000 testi composti a caso', () => {
    const different = samples(EMAIL_PIECES, 20_000, 1).filter(
      (sample) => replaceEmails(sample) !== sample.replace(EMAIL_BEFORE, FILTERED),
    );
    expect(different).toEqual([]);
  });

  it('OPS-012: stripFragments dà lo stesso risultato dell’espressione di prima su 20.000 testi composti a caso', () => {
    const different = samples(FRAGMENT_PIECES, 20_000, 2).filter(
      (sample) => stripFragments(sample) !== sample.replace(FRAGMENT_BEFORE, '$1'),
    );
    expect(different).toEqual([]);
  });

  const LONG = 50_000;
  it.each([
    ['una sequenza senza «@»', 'a'.repeat(LONG)],
    ['una sequenza con una «@» in fondo', `${'a'.repeat(LONG)}@`],
    ['un testo codificato con %40 senza dominio', 'a%40'.repeat(LONG / 4)],
    ['molte barre e un «#» dopo uno spazio', `${'/'.repeat(LONG)} x#y`],
    ['molti inizi di percorso e un «#» dopo uno spazio', `${'=/'.repeat(LONG / 2)} #`],
  ])('OPS-012: scrubMessage pulisce %s (50.000 caratteri) in meno di un quarto di secondo', (_label, input) => {
    const start = performance.now();
    scrubMessage(input);
    expect(performance.now() - start).toBeLessThan(250);
  });
});

// Seconda revisione di OPS-T04 (20/12/2026). Un valore codificato si decodifica e si pulisce, e se contiene a sua volta
// un parametro codificato si ripete: oltre cinque livelli il valore si filtra intero, così il lavoro resta limitato.
describe('scrubUrl, valori annidati e valori che non si ricodificano', () => {
  const DEPTH = 5;

  /** Il parametro a annidato `levels` volte: /p?a=<codificato di /p?a=<… /invito/SEGRETOinvito>>. */
  function nested(levels: number): string {
    let value = '/invito/SEGRETOinvito';
    for (let i = 0; i < levels; i += 1) value = encodeURIComponent(`/p?a=${value}`);
    return value;
  }

  /** Il risultato atteso: [filtrato] al posto del token, oppure al posto del valore oltre i cinque livelli. */
  function nestedScrubbed(levels: number): string {
    let value = levels > DEPTH ? FILTERED : `/invito/${FILTERED}`;
    for (let i = 0; i < Math.min(levels, DEPTH); i += 1) value = encodeURIComponent(`/p?a=${value}`);
    return value;
  }

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'OPS-012: un valore annidato %i volte esce senza il token, e oltre cinque livelli il valore interno si filtra intero',
    (levels) => {
      const scrubbed = scrubUrl(`/x?a=${nested(levels)}`);
      expect(scrubbed).not.toContain(SECRET);
      expect(scrubbed).toBe(`/x?a=${nestedScrubbed(levels)}`);
    },
  );

  // Mezza coppia di surrogati (per esempio un'emoji tagliata a metà): encodeURIComponent lancia URIError, e il filtro
  // fallirebbe, con l'evento perso. Il valore si filtra intero.
  it('OPS-012: un valore che dopo la pulizia non si può ricodificare (mezza emoji) si filtra intero, senza errori', () => {
    const input = '/accedi?next=%2Finvito%2FSEGRETOinvito%3Fx\uD800&pagina=2';
    expect(() => scrubUrl(input)).not.toThrow();
    expect(scrubUrl(input)).toBe(`/accedi?next=${FILTERED}&pagina=2`);
    expect(() =>
      scrubEvent({ type: undefined, message: 'errore', request: { url: input } } as ErrorEventArg),
    ).not.toThrow();
  });
});

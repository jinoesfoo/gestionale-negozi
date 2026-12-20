// I filtri di Sentry (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry»). Funzioni
// pure, senza import dell'SDK: le usano il server dell'app, il worker e il browser (beforeSend, beforeSendTransaction,
// beforeBreadcrumb, beforeSendSpan e l'evento createDsc del client). Nessun dato personale e nessun token deve
// arrivare a Sentry:
// - URL, percorsi e nomi di transazione: il segmento dopo /invito/, /recupera-password/, /registra-passkey/ e
//   /sicurezza/conferma/ diventa [filtrato], e così il valore dei parametri con un nome da filtrare (k, i campi dei
//   moduli, firme e credenziali dei link firmati, chiavi, sessioni, nomi, ricerche: FILTERED_PARAMS e
//   FILTERED_PARAM_PART), anche fra parentesi quadre (user[password]=, user%5Bname%5D=); il frammento (#…) si toglie;
//   un valore codificato (come next=%2Finvito%2F…) si decodifica, si pulisce con le stesse regole e si ricodifica, fino
//   a cinque livelli di annidamento: oltre, o se non si può ricodificare, si filtra intero;
// - messaggi ed eccezioni: in più, email (anche codificate, con %40) e sequenze di 4–6 cifre (codici di verifica)
//   diventano [filtrato], e un messaggio con «Failed query:» (il DrizzleQueryError di drizzle-orm, con query e
//   parametri) diventa [filtrato] da lì in poi; le email e i frammenti si cercano in un tempo che cresce con la
//   lunghezza del testo (replaceEmails e stripFragments, seconda revisione di OPS-T04, 20/12/2026);
// - richiesta: degli header restano user-agent e referer (pulito); corpo, cookie, ambiente e utente si tolgono;
// - attributi degli span: si tolgono header, corpi, parametri delle query del database, frammenti, utente e IP;
// - righe di codice attorno ai frame dello stack (pre_context, context_line, post_context) e variabili: si tolgono,
//   perché possono contenere valori;
// - briciole: si scartano quelle console e quelle dei clic e dei tasti nel browser (ui.*), il cui messaggio riporta
//   etichette e titoli degli elementi; si toglie extra.arguments, dove il browser scrive gli elementi DOM degli
//   ascoltatori (revisione di OPS-T04, 19/12/2026);
// - tutto il resto dell'evento (tag, extra, contesti, nomi degli span…) passa dalle regole degli URL e delle email.
import type { Breadcrumb, Event } from '@sentry/node';

export const FILTERED = '[filtrato]';

/** Il segmento dopo i percorsi con un token; un segmento dinamico di Next.js ([token]) resta com'è. */
const TOKEN_SEGMENT = /(\/(?:invito|recupera-password|registra-passkey|sicurezza\/conferma)\/)(?!\[)[^/?#&\s"'<>]+/g;
/**
 * Un parametro di query, dopo «?», «&», uno spazio o all'inizio (una query senza «?»). Il nome può avere le parentesi
 * quadre, anche codificate (user[email]=, user%5Bemail%5D=).
 */
const QUERY_PARAM = /(^|[?&\s])([\w.%[\]-]+)=([^&#\s"'<>]*)/g;
/**
 * Un'email, anche codificata (%40 al posto di @): il dominio finisce con lettere, così i percorsi dei pacchetti, come
 * vitest@5.1.0 e vitest%405.1.0, restano. Si cerca con replaceEmails.
 */
const EMAIL = /[\w.%+-]+(?:@|%40)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;
/** EMAIL solo nel punto indicato da lastIndex. */
const EMAIL_HERE = new RegExp(EMAIL.source, 'y');
/** Il prossimo carattere che può iniziare un'email, e la sequenza di quei caratteri che parte da lastIndex. */
const LOCAL_CHAR = /[\w.%+-]/g;
const LOCAL_RUN = /[\w.%+-]+/y;
/** Un pezzo di testo senza spazi, virgolette e parentesi angolari: un frammento non va oltre. */
const FRAGMENT_TOKEN = /[^\s"'<>]+/g;
/** L'inizio di un URL intero o di un percorso: «/» dopo un carattere che non fa parte di un nome. */
const URL_START = /https?:\/\/|(?<![\w.~%-])\//;
const CODE = /\b\d{4,6}\b/g;
const FAILED_QUERY = 'Failed query:';

/**
 * I parametri il cui valore si filtra sempre, quando uno dei pezzi del nome è fra questi:
 * - k (HEALTH_TOKEN), le chiavi (key, apikey; Key-Pair-Id di CloudFront), sig (le firme di Azure), auth,
 *   authorization e sid: seconda revisione di OPS-T04 (20/12/2026);
 * - le ricerche (q, search, query), che possono contenere nomi di persone: seconda revisione.
 * Oltre ai pezzi esatti, ogni nome che contiene una delle parti di FILTERED_PARAM_PART: i campi dei moduli, che finiscono
 * nell'indirizzo se il modulo parte prima che la pagina abbia il suo JavaScript (?email=…&password=…; newPassword,
 * phone, totpCode, first_name…: rilettura anticipata e revisioni di OPS-T04), le firme e le credenziali dei link
 * firmati (X-Amz-Signature, X-Amz-Credential, X-Amz-Security-Token, X-Goog-Signature…) e le sessioni.
 */
const FILTERED_PARAMS = new Set(['k', 'key', 'apikey', 'sig', 'auth', 'authorization', 'sid', 'q', 'search', 'query']);
const FILTERED_PARAM_PART = /pass|token|secret|code|otp|email|phone|name|signature|credential|session/i;
/**
 * I separatori fra i pezzi di un nome: parentesi quadre, punti, trattini, trattini bassi e il passaggio da una minuscola
 * o una cifra a una maiuscola (user[name][0], x-api-key, session_id, apiKey). Così qty, role e X-Amz-SignedHeaders
 * restano.
 */
const NAME_SEPARATOR = /[[\]._-]+|(?<=[a-z0-9])(?=[A-Z])/;

/** Oltre questo livello di annidamento un valore codificato si filtra intero, così il lavoro resta limitato. */
const MAX_NESTING = 5;

/** Vero se il valore del parametro `rawName` (com'è nella query, forse codificato) si filtra sempre. */
function isFilteredParam(rawName: string): boolean {
  let name = rawName;
  if (rawName.includes('%')) {
    try {
      name = decodeURIComponent(rawName);
    } catch {
      // Un nome codificato male si guarda com'è.
    }
  }
  if (FILTERED_PARAM_PART.test(name)) return true;
  return name.split(NAME_SEPARATOR).some((part) => FILTERED_PARAMS.has(part.toLowerCase()));
}

/**
 * Il valore di un parametro al livello di annidamento `depth`: quelli da filtrare si filtrano; uno codificato si pulisce
 * decodificato e si ricodifica.
 */
function scrubParamValue(name: string, value: string, depth: number): string {
  if (isFilteredParam(name)) return FILTERED;
  if (!value.includes('%')) return value;
  // Oltre cinque livelli il valore non si decodifica più: si filtra intero (seconda revisione di OPS-T04).
  if (depth >= MAX_NESTING) return FILTERED;
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    // Una codifica sbagliata non si può pulire (next=%2Finvito%2F<token>%ZZ): il valore intero si filtra (B2).
    return FILTERED;
  }
  const scrubbed = replaceEmails(scrubUrlAt(decoded, depth + 1));
  if (scrubbed === decoded) return value;
  try {
    return encodeURIComponent(scrubbed);
  } catch {
    // Mezza coppia di surrogati (un'emoji tagliata a metà) non si ricodifica: il valore intero si filtra, invece di
    // far fallire il filtro e perdere l'evento (seconda revisione di OPS-T04).
    return FILTERED;
  }
}

/** scrubUrl al livello di annidamento `depth` (0 per il testo dell'evento). */
function scrubUrlAt(value: string, depth: number): string {
  return stripFragments(value)
    .replace(
      QUERY_PARAM,
      (_match, before: string, name: string, paramValue: string) =>
        `${before}${name}=${scrubParamValue(name, paramValue, depth)}`,
    )
    .replace(TOKEN_SEGMENT, `$1${FILTERED}`);
}

/** Pulisce un URL, un percorso, un nome di transazione o una query (anche senza «?»). */
export function scrubUrl(value: string): string {
  return scrubUrlAt(value, 0);
}

/**
 * Sostituisce le email (EMAIL) con [filtrato]: lo stesso risultato di text.replace(EMAIL, FILTERED), in un tempo che
 * cresce con la lunghezza del testo. Se un'email non inizia al primo carattere di una sequenza di caratteri ammessi
 * prima della «@», non inizia in nessun punto della sequenza: chi inizia più avanti ha una parte prima della «@» che
 * si allunga fino all'inizio della sequenza. Quindi la ricerca prova solo il primo carattere di ogni sequenza (e il
 * punto dopo un'email trovata), e salta il resto.
 */
export function replaceEmails(text: string): string {
  if (!text.includes('@') && !text.includes('%40')) return text;
  let result = '';
  let copied = 0;
  let at = 0;
  while (at < text.length) {
    LOCAL_CHAR.lastIndex = at;
    const start = LOCAL_CHAR.exec(text);
    if (start === null) break;
    at = start.index;
    EMAIL_HERE.lastIndex = at;
    const email = EMAIL_HERE.exec(text);
    if (email === null) {
      LOCAL_RUN.lastIndex = at;
      LOCAL_RUN.exec(text);
      at = LOCAL_RUN.lastIndex;
    } else {
      result += `${text.slice(copied, at)}${FILTERED}`;
      at += email[0].length;
      copied = at;
    }
  }
  return result + text.slice(copied);
}

/**
 * Toglie il frammento (#…) di un URL intero (http:// o https://) o di un percorso che inizia con «/» dopo un carattere
 * che non fa parte di un nome: lo stesso risultato dell'espressione usata fino alla seconda revisione di OPS-T04
 * (FRAGMENT_BEFORE in tests/unit/lib/sentry-scrub.test.ts), in un tempo che cresce con la lunghezza del testo. Un
 * frammento sta dentro un pezzo senza spazi, virgolette e parentesi angolari, e arriva alla fine del pezzo; il primo
 * inizio di URL del pezzo è l'unico da provare: se dopo di esso non c'è un «#», non c'è nemmeno dopo quelli che
 * seguono. Il frammento comincia dal primo «#» dopo l'inizio dell'URL.
 */
export function stripFragments(text: string): string {
  if (!text.includes('#')) return text;
  return text.replace(FRAGMENT_TOKEN, (token) => {
    if (!token.includes('#')) return token;
    const start = URL_START.exec(token);
    if (start === null) return token;
    const hash = token.indexOf('#', start.index + start[0].length);
    return hash < 0 ? token : token.slice(0, hash);
  });
}

/** Le regole che valgono per ogni testo dell'evento: query del database, URL ed email. */
function scrubText(value: string): string {
  const at = value.indexOf(FAILED_QUERY);
  if (at >= 0) return `${scrubText(value.slice(0, at))}${FILTERED}`;
  return replaceEmails(scrubUrl(value));
}

/** Pulisce un messaggio: le regole di ogni testo, più le sequenze di 4–6 cifre. */
export function scrubMessage(value: string): string {
  return scrubText(value).replace(CODE, FILTERED);
}

/**
 * Applica `scrub` a ogni stringa di un valore qualsiasi: oggetti e liste si copiano, non si modificano. Un oggetto
 * già visto (riferimenti ripetuti o circolari) dà la stessa copia, così la visita resta lineare.
 */
function scrubDeep(value: unknown, scrub: (text: string) => string, seen = new Map<object, unknown>()): unknown {
  if (typeof value === 'string') return scrub(value);
  if (value === null || typeof value !== 'object') return value;
  const known = seen.get(value);
  if (known !== undefined) return known;
  if (Array.isArray(value)) {
    const list: unknown[] = [];
    seen.set(value, list);
    for (const item of value) list.push(scrubDeep(item, scrub, seen));
    return list;
  }
  const copy: Record<string, unknown> = {};
  seen.set(value, copy);
  for (const [key, item] of Object.entries(value)) copy[key] = scrubDeep(item, scrub, seen);
  return copy;
}

/** Attributi da togliere da span e briciole: header, corpi, parametri del database, frammenti, utente e IP. */
const DROPPED_ATTRIBUTE =
  /^(?:http\.(?:request|response)\.(?:header|body)\.|user\.|db\.query\.parameter\.)|\.params$|^(?:http\.fragment|url\.fragment|client\.address|http\.client_ip|net\.peer\.ip|net\.sock\.peer\.addr|network\.peer\.address)$/;
const KEPT_HEADER_ATTRIBUTES = new Set([
  'http.request.header.user_agent',
  'http.request.header.user-agent',
  'http.request.header.referer',
]);

function scrubAttributes<T>(attributes: T): T {
  if (attributes === null || typeof attributes !== 'object') return attributes;
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (DROPPED_ATTRIBUTE.test(key) && !KEPT_HEADER_ATTRIBUTES.has(key)) continue;
    copy[key] = scrubDeep(value, scrubText);
  }
  return copy as T;
}

/** Gli header che restano: user-agent e referer (pulito), con il nome com'era. */
const KEPT_HEADERS = new Set(['user-agent', 'referer']);

type EventRequest = NonNullable<Event['request']>;

function scrubRequest(request: EventRequest): EventRequest {
  const copy: EventRequest = { ...request };
  delete copy.data;
  delete copy.cookies;
  delete copy.env;
  if (typeof copy.url === 'string') copy.url = scrubUrl(copy.url);
  if (copy.query_string !== undefined) {
    const query =
      typeof copy.query_string === 'string' ? copy.query_string : new URLSearchParams(copy.query_string).toString();
    copy.query_string = scrubUrl(query);
  }
  if (copy.headers) {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(copy.headers)) {
      if (!KEPT_HEADERS.has(name.toLowerCase())) continue;
      headers[name] = name.toLowerCase() === 'referer' ? scrubUrl(value) : value;
    }
    copy.headers = headers;
  }
  return copy;
}

type Stacktrace = NonNullable<NonNullable<NonNullable<Event['exception']>['values']>[number]['stacktrace']>;

/** Toglie dai frame le righe di codice attorno e le variabili. */
function scrubStacktrace(stacktrace: Stacktrace | undefined): Stacktrace | undefined {
  if (!stacktrace?.frames) return stacktrace;
  return {
    ...stacktrace,
    frames: stacktrace.frames.map((frame) => {
      const copy = { ...frame };
      delete copy.pre_context;
      delete copy.context_line;
      delete copy.post_context;
      delete copy.vars;
      return copy;
    }),
  };
}

/**
 * beforeBreadcrumb: scarta le briciole console (possono riportare qualsiasi valore) e quelle dei clic e dei tasti
 * (ui.click, ui.input…: il messaggio riporta aria-label, title, name e alt degli elementi); pulisce messaggio e dati.
 */
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  const category = breadcrumb.category ?? '';
  if (category === 'console' || category.startsWith('ui.')) return null;
  const copy: Breadcrumb = { ...breadcrumb };
  if (typeof copy.message === 'string') copy.message = scrubMessage(copy.message);
  if (copy.data) copy.data = scrubAttributes(copy.data);
  return copy;
}

/** beforeSend e beforeSendTransaction: l'evento senza dati personali né token. */
export function scrubEvent<T extends Event>(event: T): T {
  const copy: Event = { ...event };
  delete copy.user;
  // Gli argomenti di un ascoltatore avvolto dall'SDK del browser (elementi DOM con le loro etichette).
  if (copy.extra && 'arguments' in copy.extra) {
    const extra = { ...copy.extra };
    delete extra.arguments;
    copy.extra = extra;
  }
  if (copy.request) copy.request = scrubRequest(copy.request);
  if (typeof copy.transaction === 'string') copy.transaction = scrubUrl(copy.transaction);
  if (typeof copy.message === 'string') copy.message = scrubMessage(copy.message);
  if (copy.logentry) copy.logentry = scrubDeep(copy.logentry, scrubMessage) as Event['logentry'];
  if (copy.exception?.values) {
    copy.exception = {
      ...copy.exception,
      values: copy.exception.values.map((exception) => ({
        ...exception,
        ...(typeof exception.value === 'string' ? { value: scrubMessage(exception.value) } : {}),
        stacktrace: scrubStacktrace(exception.stacktrace),
      })),
    };
  }
  if (copy.threads?.values) {
    copy.threads = {
      ...copy.threads,
      values: copy.threads.values.map((thread) => ({ ...thread, stacktrace: scrubStacktrace(thread.stacktrace) })),
    };
  }
  if (copy.breadcrumbs) {
    copy.breadcrumbs = copy.breadcrumbs
      .map(scrubBreadcrumb)
      .filter((breadcrumb): breadcrumb is Breadcrumb => breadcrumb !== null);
  }
  const trace = copy.contexts?.trace;
  if (trace?.data) copy.contexts = { ...copy.contexts, trace: { ...trace, data: scrubAttributes(trace.data) } };
  if (copy.spans) copy.spans = copy.spans.map((span) => ({ ...span, data: scrubAttributes(span.data) }));
  // I dati interni dell'SDK (scope, richiesta originale) non vanno nella busta: l'SDK li toglie dopo questo filtro, e
  // restano com'erano (contengono oggetti vivi, come gli scope, da non copiare).
  const internal = copy.sdkProcessingMetadata;
  delete copy.sdkProcessingMetadata;
  const scrubbed = scrubDeep(copy, scrubText) as T;
  if (internal !== undefined) scrubbed.sdkProcessingMetadata = internal;
  return scrubbed;
}

interface SpanLike {
  data?: unknown;
  attributes?: unknown;
}

/** beforeSendSpan: uno span statico (description, data) o in streaming (name, attributes) senza token. */
export function scrubSpan<T extends SpanLike>(span: T): T {
  const copy: SpanLike = { ...span };
  if (copy.data !== undefined) copy.data = scrubAttributes(copy.data);
  if (copy.attributes !== undefined) copy.attributes = scrubAttributes(copy.attributes);
  return scrubDeep(copy, scrubText) as T;
}

/** createDsc: pulisce il nome della transazione nel contesto della traccia (header trace della busta). */
export function scrubDsc(dsc: { transaction?: string }): void {
  if (typeof dsc.transaction === 'string') dsc.transaction = scrubUrl(dsc.transaction);
}

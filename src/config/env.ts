// Schemi delle variabili d'ambiente, uno per processo (specs/01-fondamenta.md, §Variabili d'ambiente).
// Ogni processo valida il proprio ambiente all'avvio: app in src/instrumentation.ts, worker, migrate
// e CLI come prima istruzione. Gli errori riportano solo i nomi delle variabili, mai i valori.
import { isIP } from 'node:net';
import { z } from 'zod';

/** Errore di validazione dell'ambiente: elenca le variabili mancanti o non valide, senza valori. */
export class EnvError extends Error {
  constructor(
    readonly variables: string[],
    readonly details: Record<string, 'mancante' | 'non valida' | 'vietata'>,
  ) {
    const list = variables.map((name) => `${name} (${details[name]})`).join(', ');
    super(`Variabili d'ambiente mancanti o non valide: ${list}`);
    this.name = 'EnvError';
  }
}

/**
 * Segnaposto dell'avvio iniziale (`placeholder…`, es. `placeholder-stripe`): lo schema lo accetta in ogni ambiente,
 * ma solo nelle variabili di PLACEHOLDER_VARIABLES, dove prende il posto del formato e non della lunghezza minima.
 * Dove e fino a quando lo si usa davvero (sui server solo in alcune di quelle variabili, fino ai compiti che danno il
 * valore vero) sono regole di procedura, che lo schema non controlla (01 §Variabili d'ambiente, «Segnaposto
 * dell'avvio iniziale»). Deve iniziare con `placeholder`: non basta contenerlo.
 */
export function isPlaceholder(value: string | undefined): boolean {
  return typeof value === 'string' && value.startsWith('placeholder');
}

/** Le sole variabili in cui un segnaposto è valido: in ogni altra, comprese quelle aggiunte dopo, non lo è. */
const PLACEHOLDER_VARIABLES: ReadonlySet<string> = new Set([
  'STRIPE_SECRET_KEY',
  'STRIPE_LIVE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PORTAL_CONFIGURATION_ID',
  'SENTRY_DSN',
  'EMAIL_API_KEY',
  'EMAIL_FROM',
  'EMAIL_WEBHOOK_TOKEN',
  'SDI_PROVIDER',
  'SDI_API_KEY',
  'SDI_API_URL',
]);

/**
 * Vero se una delle variabili di PLACEHOLDER_VARIABLES ha ancora un segnaposto dell'avvio iniziale: il campo
 * `placeholders` di /api/health (FON-009), che non dice quale variabile.
 */
export function hasPlaceholders(env: Record<string, string | undefined>): boolean {
  for (const name of PLACEHOLDER_VARIABLES) {
    if (isPlaceholder(env[name])) return true;
  }
  return false;
}

/**
 * Segno dei valori da sostituire negli esempi dei server (`infra/env.example/`): un valore che lo contiene ancora, in
 * maiuscolo, non è valido (01 §Variabili d'ambiente, «Valori da sostituire»).
 */
const TO_REPLACE = 'CAMBIA';

type Env = Record<string, string | undefined>;

// --- Tipi di valore ---------------------------------------------------------------------------

const text = z.string().min(1);

/**
 * Indirizzo che inizia con `http://` o `https://`, più le regole `check` della variabile (01 §Variabili d'ambiente,
 * «Formato degli indirizzi e del dominio»). Il protocollo si controlla sul testo: `new URL` accetta anche
 * `localhost:9000`, che legge come un indirizzo con il protocollo `localhost:`, e `http:localhost:9000`.
 */
const httpUrl = (check: (parsed: URL) => boolean = () => true) =>
  z.string().refine((value) => {
    if (!/^https?:\/\//.test(value)) return false;
    try {
      return check(new URL(value));
    } catch {
      return false;
    }
  });

/** Endpoint S3: solo protocollo, host e porta. Il bucket sta in S3_BUCKET, le chiavi nelle loro variabili. */
const s3Endpoint = httpUrl((parsed) => parsed.href === `${parsed.origin}/`);

/**
 * Nome di dominio: `localhost`, ammesso con ogni APP_ENV perché i test lo usano con `test` come il server di test,
 * oppure almeno due parti di lettere, cifre e trattini, l'ultima che inizia con una lettera (niente indirizzi IP).
 * Esce in minuscolo, come gli host delle richieste.
 */
const domainName = z
  .string()
  .regex(/^(?:localhost|(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?)$/i)
  .transform((value) => value.toLowerCase());

const postgresUrl = z.string().refine((value) => {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:') && parsed.hostname !== '';
  } catch {
    return false;
  }
});

const email = z.email();

/** Chiave di 32 byte in base64 (AES-256-GCM). */
const key32 = z
  .string()
  .regex(/^[A-Za-z0-9+/]{43}=$/)
  .refine((value) => Buffer.from(value, 'base64').length === 32);

const secret32 = z.string().min(32);

const stripeSecretKey = z
  .string()
  .refine((value) => value.startsWith('sk_test_') || value.startsWith('sk_live_') || isPlaceholder(value));

const stripeWebhookSecret = z.string().refine((value) => value.startsWith('whsec_') || isPlaceholder(value));

/** Un segnaposto, oppure un valore valido per `schema`: per le variabili di PLACEHOLDER_VARIABLES. */
const orPlaceholder = (schema: z.ZodType<string>) =>
  z.string().refine((value) => isPlaceholder(value) || schema.safeParse(value).success);

/**
 * DSN di Sentry: `https://<chiave pubblica>@<host>/<id numerico del progetto>`, con un percorso facoltativo prima
 * dell'id. Con un DSN senza chiave o senza id l'SDK non invia gli errori e non lo segnala (OPS-012).
 */
const sentryDsn = orPlaceholder(httpUrl((parsed) => parsed.username !== '' && /\/\d+$/.test(parsed.pathname)));

const flag = z.enum(['true', 'false']).transform((value) => value === 'true');

/**
 * Un indirizzo IP, v4 o v6, scritto per intero: niente nomi, porte, prefissi CIDR né elenchi. Vale anche la forma
 * normalizzata di un /64 IPv6 restituita da normalizeIP di Better Auth (03 ACC-004, riga di ACC-T04, nota (3)).
 */
const ipAddress = z.string().refine((value) => isIP(value) !== 0);

// --- Gruppi di variabili ----------------------------------------------------------------------

const common = {
  NODE_ENV: z.enum(['development', 'test', 'production']),
  APP_ENV: z.enum(['dev', 'test', 'prod']),
  PUBLIC_BASE_DOMAIN: domainName,
  APP_VERSION: text.optional(),
};

const s3 = {
  S3_ENDPOINT: s3Endpoint,
  S3_REGION: text,
  S3_BUCKET: text,
  S3_ACCESS_KEY_ID: text,
  S3_SECRET_ACCESS_KEY: text,
};

const appShape = {
  ...common,
  ...s3,
  DATABASE_URL: postgresUrl,
  DATABASE_JOBS_URL: postgresUrl,
  BETTER_AUTH_SECRET: secret32,
  JOB_PAYLOAD_KEY: key32,
  SHOP_SECRETS_KEY: key32,
  STRIPE_SECRET_KEY: stripeSecretKey,
  STRIPE_WEBHOOK_SECRET: stripeWebhookSecret,
  STRIPE_PORTAL_CONFIGURATION_ID: text.optional(),
  EMAIL_WEBHOOK_TOKEN: secret32,
  SENTRY_DSN: sentryDsn,
  HEALTH_TOKEN: text,
  ADMIN_ALERT_EMAIL: email,
  // Il fornitore SDI della route di download delle fatture (05 §Endpoint; BIL-T11, decisione 16), come nel worker.
  SDI_PROVIDER: text,
  SDI_API_KEY: text.optional(),
  SDI_API_URL: orPlaceholder(httpUrl()).optional(),
  // L'IP che il limitatore di Better Auth non conta, per i test e per il collaudo (03 ACC-004): in prod solo con
  // STRIPE_SECRET_KEY di prova o segnaposto (testAllowIpOnlyWhileTesting).
  AUTH_RATE_LIMIT_TEST_ALLOW_IP: ipAddress.optional(),
};

const workerShape = {
  ...common,
  ...s3,
  DATABASE_URL: postgresUrl,
  DATABASE_JOBS_URL: postgresUrl,
  JOB_PAYLOAD_KEY: key32,
  SHOP_SECRETS_KEY: key32,
  STRIPE_SECRET_KEY: stripeSecretKey,
  SDI_PROVIDER: text,
  SDI_API_KEY: text.optional(),
  SDI_API_URL: orPlaceholder(httpUrl()).optional(),
  EMAIL_API_KEY: text,
  EMAIL_FROM: orPlaceholder(email),
  // L'implementazione di EmailSender usata da `email.send` (FON-T10): `fake` non invia nulla, solo fuori da prod.
  EMAIL_PROVIDER: z.enum(['brevo', 'fake']),
  SENTRY_DSN: sentryDsn,
  ADMIN_ALERT_EMAIL: email,
};

const cliShape = {
  ...common,
  ...s3,
  DATABASE_OWNER_URL: postgresUrl,
  ADMIN_ALERT_EMAIL: email,
  DATABASE_JOBS_URL: postgresUrl.optional(),
  ISOLATION_APP_DATABASE_URL: postgresUrl.optional(),
  // Le chiavi Stripe le controllano solo i comandi Stripe (sk_test_, oppure sk_live_ con --live), che le
  // ricevono intatte e le rifiutano anche quando contengono ancora CAMBIA: un valore sbagliato non ferma
  // migrate né gli altri comandi (01 §Variabili d'ambiente). Per questo stanno in cliUnchecked.
  STRIPE_SECRET_KEY: text.optional(),
  STRIPE_LIVE_SECRET_KEY: text.optional(),
  STRIPE_TEST_CLOCK_SETUP: flag.optional(),
};

/** Le variabili del CLI che passano intatte, senza le regole comuni di parseShape: le chiavi Stripe. */
const cliUnchecked: ReadonlySet<string> = new Set(['STRIPE_SECRET_KEY', 'STRIPE_LIVE_SECRET_KEY']);

type Shape = Record<string, z.ZodType>;
type Parsed<S extends Shape> = { [K in keyof S]: z.output<S[K]> };
type WithVersion<T> = Omit<T, 'APP_VERSION'> & { APP_VERSION: string };

// --- Validazione ------------------------------------------------------------------------------

class Problems {
  readonly details: Record<string, 'mancante' | 'non valida' | 'vietata'> = {};
  add(name: string, kind: 'mancante' | 'non valida' | 'vietata') {
    this.details[name] ??= kind;
  }
  has(name: string) {
    return name in this.details;
  }
  throwIfAny() {
    const names = Object.keys(this.details);
    if (names.length > 0) throw new EnvError(names, this.details);
  }
}

/** Una variabile presente ma vuota vale come mancante. */
const read = (env: Env, name: string) => {
  const value = env[name];
  return value === undefined || value === '' ? undefined : value;
};

/**
 * Le regole comuni, che valgono per ogni variabile dello schema prima del suo formato: un valore che contiene ancora
 * `CAMBIA` non è valido, e un segnaposto vale solo nelle variabili di PLACEHOLDER_VARIABLES (01 §Variabili d'ambiente).
 */
const passesCommonRules = (name: string, value: string) =>
  !value.includes(TO_REPLACE) && (!isPlaceholder(value) || PLACEHOLDER_VARIABLES.has(name));

/**
 * Valida ogni variabile da sola, così l'errore elenca tutte le variabili sbagliate e non solo la
 * prima; i controlli fra variabili li fanno poi parseAppEnv, parseWorkerEnv e parseCliEnv. Le variabili
 * non elencate nello schema si ignorano, e quelle di `unchecked` passano senza le regole comuni.
 */
function parseShape<S extends Shape>(
  env: Env,
  shape: S,
  problems: Problems,
  unchecked: ReadonlySet<string> = new Set(),
): Parsed<S> {
  const out: Record<string, unknown> = {};
  for (const [name, schema] of Object.entries(shape)) {
    const value = read(env, name);
    if (value !== undefined && !unchecked.has(name) && !passesCommonRules(name, value)) {
      problems.add(name, 'non valida');
      continue;
    }
    const result = schema.safeParse(value);
    if (result.success) {
      if (result.data !== undefined) out[name] = result.data;
    } else {
      problems.add(name, value === undefined ? 'mancante' : 'non valida');
    }
  }
  return out as Parsed<S>;
}

/**
 * La versione dell'app, per /api/health (FON-009): APP_VERSION, oppure `dev` se manca. Non valida: in prod la
 * variabile è obbligatoria, e l'avvio (resolveVersion negli schemi) rifiuta un ambiente che non la ha.
 */
export function appVersion(env: Env): string {
  return read(env, 'APP_VERSION') ?? 'dev';
}

/** APP_VERSION: obbligatoria in prod, predefinita `dev` negli altri ambienti. */
function resolveVersion(env: Env, problems: Problems): string {
  if (read(env, 'APP_VERSION') === undefined && read(env, 'APP_ENV') === 'prod') {
    problems.add('APP_VERSION', 'mancante');
  }
  return appVersion(env);
}

/** App e worker rifiutano DATABASE_OWNER_URL anche vuota: la ricevono comunque (FON-002). */
function forbidOwner(env: Env, problems: Problems) {
  if (env.DATABASE_OWNER_URL !== undefined) problems.add('DATABASE_OWNER_URL', 'vietata');
}

/**
 * JOB_PAYLOAD_KEY e SHOP_SECRETS_KEY devono essere chiavi diverse, cioè byte diversi: il confronto del testo non
 * basta, perché la decodifica ignora gli ultimi 2 bit del 43° carattere e due testi diversi possono dare la stessa chiave.
 */
function distinctKeys(env: Env, problems: Problems) {
  if (problems.has('JOB_PAYLOAD_KEY') || problems.has('SHOP_SECRETS_KEY')) return;
  const jobKey = read(env, 'JOB_PAYLOAD_KEY');
  const shopKey = read(env, 'SHOP_SECRETS_KEY');
  if (jobKey === undefined || shopKey === undefined) return;
  if (Buffer.from(jobKey, 'base64').equals(Buffer.from(shopKey, 'base64'))) {
    problems.add('SHOP_SECRETS_KEY', 'non valida');
  }
}

/** I fornitori SDI che app e worker conoscono (src/server/invoicing/provider-env.ts). */
const SDI_PROVIDERS: ReadonlySet<string> = new Set(['fake', 'openapi']);

/** L'indirizzo del sandbox di Openapi «Invoice» (piano rivisto di BIL-T11, R1). */
const SDI_SANDBOX_URL = 'https://test.invoice.openapi.com';

/**
 * Con un fornitore SDI vero (non `fake`) servono chiave e indirizzo, nell'app come nel worker (05 §Fattura elettronica);
 * il fornitore finto, che segnerebbe le fatture come consegnate senza emettere nulla, non è ammesso in prod (01, riga di
 * SDI_PROVIDER; piano rivisto di BIL-T11, R12), come EMAIL_PROVIDER=fake; e il sandbox di Openapi non è ammesso con una
 * STRIPE_SECRET_KEY reale (sk_live_), perché le fatture vere risulterebbero consegnate senza arrivare allo SDI (R17).
 */
function sdiCredentials(env: Env, problems: Problems) {
  const provider = read(env, 'SDI_PROVIDER');
  // Un elenco chiuso, come EMAIL_PROVIDER: un errore di battitura ferma l'avvio (01, riga di SDI_PROVIDER; sesta
  // revisione di BIL-T11).
  if (provider !== undefined && !SDI_PROVIDERS.has(provider) && !isPlaceholder(provider)) {
    problems.add('SDI_PROVIDER', 'non valida');
  }
  if (provider === 'fake' && read(env, 'APP_ENV') === 'prod') problems.add('SDI_PROVIDER', 'non valida');
  if (provider === undefined || provider === 'fake') return;
  if (read(env, 'SDI_API_KEY') === undefined) problems.add('SDI_API_KEY', 'mancante');
  const url = read(env, 'SDI_API_URL');
  if (url === undefined) problems.add('SDI_API_URL', 'mancante');
  const stripeKey = read(env, 'STRIPE_SECRET_KEY');
  if (url !== undefined && url.replace(/\/+$/, '') === SDI_SANDBOX_URL && stripeKey?.startsWith('sk_live_') === true) {
    problems.add('SDI_API_URL', 'non valida');
  }
}

/**
 * AUTH_RATE_LIMIT_TEST_ALLOW_IP in prod vale solo finché STRIPE_SECRET_KEY inizia con `sk_test_` o è un segnaposto, cioè
 * durante il collaudo: con le chiavi reali `sk_live_` l'app non parte (03 ACC-004; 01 §Variabili d'ambiente).
 */
function testAllowIpOnlyWhileTesting(env: Env, problems: Problems) {
  if (read(env, 'APP_ENV') !== 'prod' || read(env, 'AUTH_RATE_LIMIT_TEST_ALLOW_IP') === undefined) return;
  const stripeKey = read(env, 'STRIPE_SECRET_KEY');
  if (stripeKey !== undefined && (stripeKey.startsWith('sk_test_') || isPlaceholder(stripeKey))) return;
  problems.add('AUTH_RATE_LIMIT_TEST_ALLOW_IP', 'vietata');
}

export type AppEnv = WithVersion<Parsed<typeof appShape>>;
export type WorkerEnv = WithVersion<Parsed<typeof workerShape>>;
export type CliEnv = WithVersion<Parsed<typeof cliShape>>;
export type MigrateEnv = CliEnv;

/** Ambiente dell'app (Next.js). Rifiuta DATABASE_OWNER_URL; con un fornitore SDI vero servono chiave e indirizzo. */
export function parseAppEnv(env: Env): AppEnv {
  const problems = new Problems();
  forbidOwner(env, problems);
  const parsed = parseShape(env, appShape, problems);
  const APP_VERSION = resolveVersion(env, problems);
  distinctKeys(env, problems);
  sdiCredentials(env, problems);
  testAllowIpOnlyWhileTesting(env, problems);
  problems.throwIfAny();
  return { ...parsed, APP_VERSION };
}

/**
 * Ambiente del worker. Rifiuta DATABASE_OWNER_URL; con un fornitore SDI vero servono chiave e indirizzo; il fornitore
 * email finto (`EMAIL_PROVIDER=fake`, che non invia nulla) non è ammesso in prod (FON-T10).
 */
export function parseWorkerEnv(env: Env): WorkerEnv {
  const problems = new Problems();
  forbidOwner(env, problems);
  const parsed = parseShape(env, workerShape, problems);
  const APP_VERSION = resolveVersion(env, problems);
  distinctKeys(env, problems);
  sdiCredentials(env, problems);
  if (read(env, 'EMAIL_PROVIDER') === 'fake' && read(env, 'APP_ENV') === 'prod') {
    problems.add('EMAIL_PROVIDER', 'non valida');
  }
  problems.throwIfAny();
  return { ...parsed, APP_VERSION };
}

/** Ambiente del CLI (`dist/cli.js`) e degli script con le credenziali del proprietario. */
export function parseCliEnv(env: Env): CliEnv {
  const problems = new Problems();
  const parsed = parseShape(env, cliShape, problems, cliUnchecked);
  const APP_VERSION = resolveVersion(env, problems);
  problems.throwIfAny();
  return { ...parsed, APP_VERSION };
}

/** Ambiente di migrate: stesse variabili del CLI (colonna migrate/cli di 01). */
export function parseMigrateEnv(env: Env): MigrateEnv {
  return parseCliEnv(env);
}

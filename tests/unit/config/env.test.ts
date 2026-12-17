import { describe, expect, it } from 'vitest';
import { EnvError, isPlaceholder, parseAppEnv, parseCliEnv, parseMigrateEnv, parseWorkerEnv } from '@/config/env';

// Valori di prova riconoscibili: nessuno è un segreto vero. Servono a controllare
// che i messaggi d'errore riportino i nomi delle variabili e mai i valori.
const key = (byte: number) => Buffer.alloc(32, byte).toString('base64');

type Env = Record<string, string | undefined>;

const common: Env = {
  NODE_ENV: 'development',
  APP_ENV: 'dev',
  PUBLIC_BASE_DOMAIN: 'localhost',
};

const s3: Env = {
  S3_ENDPOINT: 'http://localhost:9000',
  S3_REGION: 'eu-central-1',
  S3_BUCKET: 'bucket-di-prova',
  S3_ACCESS_KEY_ID: 'VALORE-PROVA-S3-ACCESS',
  S3_SECRET_ACCESS_KEY: 'VALORE-PROVA-S3-SECRET-123456',
};

const appEnv = (): Env => ({
  ...common,
  ...s3,
  DATABASE_URL: 'postgres://app_user:VALORE-PROVA-PW-USER@localhost:5432/app',
  DATABASE_JOBS_URL: 'postgres://app_jobs:VALORE-PROVA-PW-JOBS@localhost:5432/app',
  BETTER_AUTH_SECRET: 'VALORE-PROVA-BETTER-AUTH-0123456789abcdef',
  JOB_PAYLOAD_KEY: key(1),
  SHOP_SECRETS_KEY: key(2),
  STRIPE_SECRET_KEY: 'placeholder-stripe-secret',
  STRIPE_WEBHOOK_SECRET: 'placeholder-stripe-webhook',
  EMAIL_WEBHOOK_TOKEN: 'VALORE-PROVA-EMAIL-WEBHOOK-0123456789',
  SENTRY_DSN: 'placeholder-sentry-dsn',
  HEALTH_TOKEN: 'VALORE-PROVA-HEALTH-TOKEN',
  ADMIN_ALERT_EMAIL: 'avvisi@example.com',
  SDI_PROVIDER: 'fake',
});

const workerEnv = (): Env => ({
  ...common,
  ...s3,
  DATABASE_URL: 'postgres://app_worker:VALORE-PROVA-PW-WORKER@localhost:5432/app',
  DATABASE_JOBS_URL: 'postgres://app_jobs:VALORE-PROVA-PW-JOBS@localhost:5432/app',
  JOB_PAYLOAD_KEY: key(1),
  SHOP_SECRETS_KEY: key(2),
  STRIPE_SECRET_KEY: 'placeholder-stripe-secret',
  SDI_PROVIDER: 'fake',
  EMAIL_API_KEY: 'VALORE-PROVA-EMAIL-API-KEY',
  EMAIL_FROM: 'noreply@example.com',
  EMAIL_PROVIDER: 'fake',
  SENTRY_DSN: 'placeholder-sentry-dsn',
  ADMIN_ALERT_EMAIL: 'avvisi@example.com',
});

const cliEnv = (): Env => ({
  ...common,
  ...s3,
  DATABASE_OWNER_URL: 'postgres://app_owner:VALORE-PROVA-PW-OWNER@localhost:5432/app',
  ADMIN_ALERT_EMAIL: 'avvisi@example.com',
});

/** Il worker con un fornitore SDI vero: SDI_API_KEY e SDI_API_URL diventano obbligatorie e il loro formato conta. */
const workerWithSdi = (): Env => ({
  ...workerEnv(),
  SDI_PROVIDER: 'openapi',
  SDI_API_KEY: 'VALORE-PROVA-SDI-KEY',
  SDI_API_URL: 'https://sdi.example.com',
});

/**
 * Un fornitore SDI vero, per gli ambienti di prod: dal piano rivisto di BIL-T11 (R12; 01, riga di SDI_PROVIDER) app e
 * worker rifiutano SDI_PROVIDER=fake con APP_ENV=prod, come EMAIL_PROVIDER=fake.
 */
const realSdi = {
  SDI_PROVIDER: 'openapi',
  SDI_API_KEY: 'VALORE-PROVA-SDI-KEY',
  SDI_API_URL: 'https://test.invoice.openapi.com',
};

/** Esegue il parser e restituisce l'errore, che deve essere un EnvError. */
function envError(parse: (env: Env) => unknown, env: Env): EnvError {
  try {
    parse(env);
  } catch (error) {
    expect(error).toBeInstanceOf(EnvError);
    return error as EnvError;
  }
  throw new Error('il parser doveva rifiutare questo ambiente');
}

/** Nessun valore dell'ambiente (abbastanza lungo da essere riconoscibile) compare nel messaggio. */
function expectNoValues(message: string, env: Env) {
  for (const value of Object.values(env)) {
    if (value && value.length >= 8) expect(message).not.toContain(value);
  }
}

/** Chiave di 32 byte in base64 il cui testo inizia con `prefix` (solo lettere: restano caratteri base64). */
const keyStartingWith = (prefix: string) => prefix + 'A'.repeat(43 - prefix.length) + '=';

/**
 * La stessa chiave scritta in un altro modo. Con 32 byte il testo base64 ha 43 caratteri più `=`, e la decodifica
 * ignora gli ultimi 2 bit del 43° carattere: cambiando il più basso dei due, il testo cambia e i byte restano gli stessi.
 */
function sameKeyWrittenDifferently(value: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const last = alphabet.indexOf(value.charAt(42));
  return value.slice(0, 42) + alphabet.charAt(last ^ 1) + value.slice(43);
}

/**
 * Le variabili di `values` che il parser accetta: messo il loro valore al posto di quello di `base`, uno alla volta,
 * l'ambiente passa, oppure l'errore non le segnala come non valide.
 */
function acceptedValues(parse: (env: Env) => unknown, base: Env, values: Env): string[] {
  return Object.keys(values).filter((name) => {
    try {
      parse({ ...base, [name]: values[name] });
      return true;
    } catch (error) {
      if (!(error instanceof EnvError)) throw error;
      return error.details[name] !== 'non valida';
    }
  });
}

describe("schema dell'app", () => {
  it('FON-002: un ambiente completo è accettato e APP_VERSION vale dev in sviluppo', () => {
    const env = parseAppEnv(appEnv());
    expect(env.DATABASE_URL).toBe(appEnv().DATABASE_URL);
    expect(env.APP_VERSION).toBe('dev');
  });

  it("FON-002: senza DATABASE_URL rifiuta l'avvio con il nome della variabile e senza valori", () => {
    const env = appEnv();
    delete env.DATABASE_URL;
    const error = envError(parseAppEnv, env);
    expect(error.variables).toContain('DATABASE_URL');
    expect(error.message).toContain('DATABASE_URL');
    expectNoValues(error.message, env);
  });

  it('FON-002: DATABASE_URL presente ma vuota vale come mancante', () => {
    const error = envError(parseAppEnv, { ...appEnv(), DATABASE_URL: '' });
    expect(error.variables).toContain('DATABASE_URL');
    expect(error.details.DATABASE_URL).toBe('mancante');
  });

  it('FON-002: DATABASE_URL malformata è rifiutata senza stampare il valore', () => {
    const env = { ...appEnv(), DATABASE_URL: 'non-un-indirizzo-VALORE-PROVA-MALFORMATO' };
    const error = envError(parseAppEnv, env);
    expect(error.variables).toEqual(['DATABASE_URL']);
    expectNoValues(error.message, env);
  });

  it("FON-002: con DATABASE_OWNER_URL presente l'app rifiuta l'avvio", () => {
    const env = {
      ...appEnv(),
      DATABASE_OWNER_URL: 'postgres://app_owner:VALORE-PROVA-PW-OWNER@localhost:5432/app',
    };
    const error = envError(parseAppEnv, env);
    expect(error.variables).toContain('DATABASE_OWNER_URL');
    expect(error.message).toContain('DATABASE_OWNER_URL');
    expectNoValues(error.message, env);
  });

  it("FON-002: con DATABASE_OWNER_URL presente ma vuota l'app rifiuta l'avvio", () => {
    const error = envError(parseAppEnv, { ...appEnv(), DATABASE_OWNER_URL: '' });
    expect(error.variables).toContain('DATABASE_OWNER_URL');
    expect(error.details.DATABASE_OWNER_URL).toBe('vietata');
  });

  it('FON-002: elenca tutte le variabili mancanti, non solo la prima', () => {
    const env = appEnv();
    delete env.DATABASE_URL;
    delete env.HEALTH_TOKEN;
    const error = envError(parseAppEnv, env);
    expect(error.variables).toEqual(expect.arrayContaining(['DATABASE_URL', 'HEALTH_TOKEN']));
  });

  it('FON-002: APP_VERSION è obbligatoria in prod e facoltativa in test', () => {
    const prod = { ...appEnv(), ...realSdi, NODE_ENV: 'production', APP_ENV: 'prod' };
    expect(envError(parseAppEnv, prod).variables).toContain('APP_VERSION');
    expect(parseAppEnv({ ...prod, APP_VERSION: 'a'.repeat(40) }).APP_VERSION).toBe('a'.repeat(40));
    expect(parseAppEnv({ ...appEnv(), NODE_ENV: 'test', APP_ENV: 'test' }).APP_VERSION).toBe('dev');
  });

  it('FON-002: APP_ENV accetta solo dev, test e prod', () => {
    expect(envError(parseAppEnv, { ...appEnv(), APP_ENV: 'staging' }).variables).toContain('APP_ENV');
  });

  it('FON-002: JOB_PAYLOAD_KEY e SHOP_SECRETS_KEY devono essere 32 byte in base64 e diverse', () => {
    const short = Buffer.alloc(16, 1).toString('base64');
    expect(envError(parseAppEnv, { ...appEnv(), JOB_PAYLOAD_KEY: short }).variables).toContain('JOB_PAYLOAD_KEY');
    expect(envError(parseAppEnv, { ...appEnv(), SHOP_SECRETS_KEY: '%%%non-base64%%%' }).variables).toContain(
      'SHOP_SECRETS_KEY',
    );
    const same = envError(parseAppEnv, { ...appEnv(), SHOP_SECRETS_KEY: key(1) });
    expect(same.variables).toContain('SHOP_SECRETS_KEY');
    expectNoValues(same.message, appEnv());
  });

  it('FON-002: JOB_PAYLOAD_KEY e SHOP_SECRETS_KEY si confrontano per i byte: la stessa chiave scritta in un altro modo è rifiutata', () => {
    const twin = sameKeyWrittenDifferently(key(1));
    expect(twin).not.toBe(key(1));
    expect(Buffer.from(twin, 'base64').equals(Buffer.from(key(1), 'base64'))).toBe(true);
    const env = { ...appEnv(), JOB_PAYLOAD_KEY: key(1), SHOP_SECRETS_KEY: twin };
    const error = envError(parseAppEnv, env);
    expect(error.details.SHOP_SECRETS_KEY).toBe('non valida');
    expectNoValues(error.message, env);
  });

  it('FON-002: BETTER_AUTH_SECRET ed EMAIL_WEBHOOK_TOKEN richiedono almeno 32 caratteri', () => {
    expect(envError(parseAppEnv, { ...appEnv(), BETTER_AUTH_SECRET: 'x'.repeat(31) }).variables).toContain(
      'BETTER_AUTH_SECRET',
    );
    expect(envError(parseAppEnv, { ...appEnv(), EMAIL_WEBHOOK_TOKEN: 'x'.repeat(31) }).variables).toContain(
      'EMAIL_WEBHOOK_TOKEN',
    );
    expect(() => parseAppEnv({ ...appEnv(), BETTER_AUTH_SECRET: 'x'.repeat(32) })).not.toThrow();
  });

  it('FON-002: STRIPE_SECRET_KEY accetta sk_test_, sk_live_ o un segnaposto', () => {
    for (const ok of ['sk_test_abc', 'sk_live_abc', 'placeholder-stripe']) {
      expect(() => parseAppEnv({ ...appEnv(), STRIPE_SECRET_KEY: ok })).not.toThrow();
    }
    expect(envError(parseAppEnv, { ...appEnv(), STRIPE_SECRET_KEY: 'pk_test_abc' }).variables).toContain(
      'STRIPE_SECRET_KEY',
    );
  });

  it('FON-002: ADMIN_ALERT_EMAIL deve essere un indirizzo email', () => {
    expect(envError(parseAppEnv, { ...appEnv(), ADMIN_ALERT_EMAIL: 'non-una-email' }).variables).toContain(
      'ADMIN_ALERT_EMAIL',
    );
  });

  // BIL-T11 (05 §Fattura elettronica e note del piano, decisione 16; 01 §Variabili d'ambiente): l'app riceve le
  // variabili SDI del worker, perché la route di download chiede il documento al fornitore, con la stessa regola.
  it('FON-002 BIL-016: senza SDI_PROVIDER l’app rifiuta l’avvio con il nome della variabile, senza valori', () => {
    const env = appEnv();
    delete env.SDI_PROVIDER;
    const error = envError(parseAppEnv, env);
    expect(error.variables).toEqual(['SDI_PROVIDER']);
    expect(error.details.SDI_PROVIDER).toBe('mancante');
    expectNoValues(error.message, env);
  });

  it('FON-002 BIL-016: con SDI_PROVIDER=fake l’app non chiede SDI_API_KEY né SDI_API_URL', () => {
    const env = parseAppEnv(appEnv());
    expect(env.SDI_PROVIDER).toBe('fake');
    expect(env.SDI_API_KEY).toBeUndefined();
    expect(env.SDI_API_URL).toBeUndefined();
  });

  it('FON-002 BIL-016: con il fornitore openapi e SDI_API_KEY mancante l’app rifiuta l’avvio nominando SDI_API_KEY, senza valori; con le due variabili parte', () => {
    const env = { ...appEnv(), SDI_PROVIDER: 'openapi', SDI_API_URL: 'https://test.invoice.openapi.com' };
    const error = envError(parseAppEnv, env);
    expect(error.variables).toEqual(['SDI_API_KEY']);
    expect(error.details.SDI_API_KEY).toBe('mancante');
    expectNoValues(error.message, env);
    expect(parseAppEnv({ ...env, SDI_API_KEY: 'VALORE-PROVA-SDI-KEY' }).SDI_API_URL).toBe(
      'https://test.invoice.openapi.com',
    );
  });

  it('FON-002: STRIPE_PORTAL_CONFIGURATION_ID è facoltativa', () => {
    expect(parseAppEnv(appEnv()).STRIPE_PORTAL_CONFIGURATION_ID).toBeUndefined();
    expect(parseAppEnv({ ...appEnv(), STRIPE_PORTAL_CONFIGURATION_ID: 'bpc_123' }).STRIPE_PORTAL_CONFIGURATION_ID).toBe(
      'bpc_123',
    );
  });
});

describe('schema del worker', () => {
  it('FON-002: un ambiente completo è accettato', () => {
    expect(parseWorkerEnv(workerEnv()).SDI_PROVIDER).toBe('fake');
  });

  it("FON-002: senza DATABASE_URL il worker rifiuta l'avvio con il nome della variabile", () => {
    const env = workerEnv();
    delete env.DATABASE_URL;
    const error = envError(parseWorkerEnv, env);
    expect(error.variables).toContain('DATABASE_URL');
    expectNoValues(error.message, env);
  });

  it("FON-002: con DATABASE_OWNER_URL presente il worker rifiuta l'avvio", () => {
    const env = { ...workerEnv(), DATABASE_OWNER_URL: 'postgres://app_owner:VALORE-PROVA-PW-OWNER@localhost/app' };
    const error = envError(parseWorkerEnv, env);
    expect(error.variables).toContain('DATABASE_OWNER_URL');
    expectNoValues(error.message, env);
  });

  it("FON-002: con DATABASE_OWNER_URL presente ma vuota il worker rifiuta l'avvio", () => {
    const error = envError(parseWorkerEnv, { ...workerEnv(), DATABASE_OWNER_URL: '' });
    expect(error.variables).toContain('DATABASE_OWNER_URL');
    expect(error.details.DATABASE_OWNER_URL).toBe('vietata');
  });

  it('FON-002 BIL-016: SDI_PROVIDER accetta solo fake, openapi o un segnaposto dell’avvio iniziale; un altro valore è rifiutato dall’app e dal worker con «non valida», senza valori (sesta revisione di BIL-T11)', () => {
    for (const value of ['openAPI', 'Openapi', 'fornitore-vero', 'CAMBIA', ' openapi']) {
      const app = { ...appEnv(), SDI_PROVIDER: value };
      const appError = envError(parseAppEnv, app);
      expect(appError.variables, value).toContain('SDI_PROVIDER');
      expect(appError.details.SDI_PROVIDER, value).toBe('non valida');
      expectNoValues(appError.message, app);
      const worker = { ...workerEnv(), SDI_PROVIDER: value };
      const workerError = envError(parseWorkerEnv, worker);
      expect(workerError.variables, value).toContain('SDI_PROVIDER');
      expect(workerError.details.SDI_PROVIDER, value).toBe('non valida');
    }
    const credentials = { SDI_API_KEY: 'VALORE-PROVA-SDI-KEY', SDI_API_URL: 'https://test.invoice.openapi.com' };
    for (const value of ['fake', 'openapi', 'placeholder-sdi']) {
      const placeholders = value.startsWith('placeholder')
        ? { SDI_API_KEY: 'placeholder-sdi-key', SDI_API_URL: 'placeholder-sdi-url' }
        : credentials;
      expect(parseAppEnv({ ...appEnv(), ...placeholders, SDI_PROVIDER: value }).SDI_PROVIDER, `app ${value}`).toBe(
        value,
      );
      expect(
        parseWorkerEnv({ ...workerEnv(), ...placeholders, SDI_PROVIDER: value }).SDI_PROVIDER,
        `worker ${value}`,
      ).toBe(value);
    }
  });

  it('FON-002: con un fornitore SDI diverso da fake servono SDI_API_KEY e SDI_API_URL', () => {
    const error = envError(parseWorkerEnv, { ...workerEnv(), SDI_PROVIDER: 'openapi' });
    expect(error.variables).toEqual(expect.arrayContaining(['SDI_API_KEY', 'SDI_API_URL']));
    expect(() =>
      parseWorkerEnv({
        ...workerEnv(),
        SDI_PROVIDER: 'openapi',
        SDI_API_KEY: 'VALORE-PROVA-SDI-KEY',
        SDI_API_URL: 'https://sdi.example.com',
      }),
    ).not.toThrow();
  });

  it('FON-002 BIL-016: con il fornitore openapi e SDI_API_KEY mancante il worker rifiuta l’avvio nominando SDI_API_KEY, senza valori', () => {
    const env = { ...workerEnv(), SDI_PROVIDER: 'openapi', SDI_API_URL: 'https://test.invoice.openapi.com' };
    const error = envError(parseWorkerEnv, env);
    expect(error.variables).toEqual(['SDI_API_KEY']);
    expectNoValues(error.message, env);
  });

  // EMAIL_PROVIDER (FON-T10, 01 §Variabili d'ambiente): sceglie l'implementazione di EmailSender di `email.send`;
  // `fake` non invia nulla ed è ammesso solo fuori da prod.
  it('FON-002: senza EMAIL_PROVIDER il worker rifiuta l’avvio con il nome della variabile', () => {
    const env = workerEnv();
    delete env.EMAIL_PROVIDER;
    const error = envError(parseWorkerEnv, env);
    expect(error.variables).toEqual(['EMAIL_PROVIDER']);
    expect(error.details.EMAIL_PROVIDER).toBe('mancante');
  });

  it('FON-002: EMAIL_PROVIDER=fake è accettata con APP_ENV=test e dev', () => {
    for (const APP_ENV of ['test', 'dev']) {
      expect(parseWorkerEnv({ ...workerEnv(), APP_ENV, EMAIL_PROVIDER: 'fake' }).EMAIL_PROVIDER).toBe('fake');
    }
  });

  it('FON-002 BIL-016: SDI_PROVIDER=fake è rifiutata con APP_ENV=prod dall’app e dal worker, con il nome della variabile e senza valori (R12)', () => {
    const version = { APP_VERSION: 'a'.repeat(40) };
    const app = { ...appEnv(), ...version, NODE_ENV: 'production', APP_ENV: 'prod', SDI_PROVIDER: 'fake' };
    const appError = envError(parseAppEnv, app);
    expect(appError.variables).toEqual(['SDI_PROVIDER']);
    expect(appError.details.SDI_PROVIDER).toBe('non valida');
    expectNoValues(appError.message, app);
    const worker = { ...workerEnv(), ...version, APP_ENV: 'prod', EMAIL_PROVIDER: 'brevo', SDI_PROVIDER: 'fake' };
    const workerError = envError(parseWorkerEnv, worker);
    expect(workerError.variables).toEqual(['SDI_PROVIDER']);
    expect(workerError.details.SDI_PROVIDER).toBe('non valida');
    expectNoValues(workerError.message, worker);
  });

  it('FON-002 BIL-016: SDI_PROVIDER=fake è accettata con APP_ENV=dev e test; openapi, con chiave e indirizzo, anche con APP_ENV=prod (R12)', () => {
    for (const APP_ENV of ['dev', 'test']) {
      expect(parseAppEnv({ ...appEnv(), APP_ENV, SDI_PROVIDER: 'fake' }).SDI_PROVIDER, `app ${APP_ENV}`).toBe('fake');
      expect(parseWorkerEnv({ ...workerEnv(), APP_ENV, SDI_PROVIDER: 'fake' }).SDI_PROVIDER, `worker ${APP_ENV}`).toBe(
        'fake',
      );
    }
    const version = { APP_VERSION: 'a'.repeat(40) };
    expect(
      parseAppEnv({ ...appEnv(), ...realSdi, ...version, NODE_ENV: 'production', APP_ENV: 'prod' }).SDI_PROVIDER,
    ).toBe('openapi');
    expect(
      parseWorkerEnv({ ...workerEnv(), ...realSdi, ...version, APP_ENV: 'prod', EMAIL_PROVIDER: 'brevo' }).SDI_PROVIDER,
    ).toBe('openapi');
  });

  it('FON-002 BIL-016: l’indirizzo del sandbox di Openapi con una STRIPE_SECRET_KEY reale (sk_live_) è rifiutato dall’app e dal worker, con il nome SDI_API_URL e senza valori (R17)', () => {
    const live = { APP_VERSION: 'a'.repeat(40), STRIPE_SECRET_KEY: 'sk_live_VALORE-PROVA' };
    for (const url of ['https://test.invoice.openapi.com', 'https://test.invoice.openapi.com/']) {
      const app = { ...appEnv(), ...realSdi, ...live, NODE_ENV: 'production', APP_ENV: 'prod', SDI_API_URL: url };
      const appError = envError(parseAppEnv, app);
      expect(appError.variables, url).toEqual(['SDI_API_URL']);
      expect(appError.details.SDI_API_URL).toBe('non valida');
      expectNoValues(appError.message, app);
      const worker = {
        ...workerEnv(),
        ...realSdi,
        ...live,
        APP_ENV: 'prod',
        EMAIL_PROVIDER: 'brevo',
        SDI_API_URL: url,
      };
      const workerError = envError(parseWorkerEnv, worker);
      expect(workerError.variables, url).toEqual(['SDI_API_URL']);
      expect(workerError.details.SDI_API_URL).toBe('non valida');
      expectNoValues(workerError.message, worker);
    }
  });

  it('FON-002 BIL-016: il sandbox di Openapi resta ammesso con una chiave sk_test_, e l’indirizzo di produzione con sk_live_ (R17)', () => {
    const version = { APP_VERSION: 'a'.repeat(40) };
    const test = { ...realSdi, ...version, STRIPE_SECRET_KEY: 'sk_test_VALORE-PROVA' };
    expect(parseAppEnv({ ...appEnv(), ...test, NODE_ENV: 'production', APP_ENV: 'prod' }).SDI_API_URL).toBe(
      'https://test.invoice.openapi.com',
    );
    const live = {
      ...realSdi,
      ...version,
      STRIPE_SECRET_KEY: 'sk_live_VALORE-PROVA',
      SDI_API_URL: 'https://invoice.openapi.com',
    };
    expect(parseAppEnv({ ...appEnv(), ...live, NODE_ENV: 'production', APP_ENV: 'prod' }).SDI_API_URL).toBe(
      'https://invoice.openapi.com',
    );
    expect(parseWorkerEnv({ ...workerEnv(), ...live, APP_ENV: 'prod', EMAIL_PROVIDER: 'brevo' }).SDI_API_URL).toBe(
      'https://invoice.openapi.com',
    );
  });

  it('FON-002: EMAIL_PROVIDER=fake è rifiutata con APP_ENV=prod, con il nome della variabile e senza valori', () => {
    const env = { ...workerEnv(), ...realSdi, APP_ENV: 'prod', APP_VERSION: 'a'.repeat(40), EMAIL_PROVIDER: 'fake' };
    const error = envError(parseWorkerEnv, env);
    expect(error.variables).toEqual(['EMAIL_PROVIDER']);
    expect(error.details.EMAIL_PROVIDER).toBe('non valida');
    expect(error.message).toContain('EMAIL_PROVIDER');
    expectNoValues(error.message, env);
  });

  it('FON-002: EMAIL_PROVIDER=brevo è accettata in ogni ambiente, prod compreso', () => {
    for (const APP_ENV of ['dev', 'test', 'prod']) {
      const env = { ...workerEnv(), ...realSdi, APP_ENV, APP_VERSION: 'a'.repeat(40), EMAIL_PROVIDER: 'brevo' };
      expect(parseWorkerEnv(env).EMAIL_PROVIDER).toBe('brevo');
    }
  });

  it('FON-002: un EMAIL_PROVIDER diverso da brevo e fake è rifiutato', () => {
    for (const value of ['smtp', 'Brevo', 'FAKE', 'placeholder-email-provider']) {
      const error = envError(parseWorkerEnv, { ...workerEnv(), EMAIL_PROVIDER: value });
      expect(error.variables, value).toEqual(['EMAIL_PROVIDER']);
      expect(error.details.EMAIL_PROVIDER, value).toBe('non valida');
    }
  });

  it('FON-002: EMAIL_FROM deve essere un indirizzo email', () => {
    expect(envError(parseWorkerEnv, { ...workerEnv(), EMAIL_FROM: 'mittente' }).variables).toContain('EMAIL_FROM');
  });

  it('FON-002: JOB_PAYLOAD_KEY e SHOP_SECRETS_KEY devono essere diverse, confrontate per i byte', () => {
    for (const shopKey of [key(1), sameKeyWrittenDifferently(key(1))]) {
      const env = { ...workerEnv(), JOB_PAYLOAD_KEY: key(1), SHOP_SECRETS_KEY: shopKey };
      const error = envError(parseWorkerEnv, env);
      expect(error.details.SHOP_SECRETS_KEY).toBe('non valida');
      expectNoValues(error.message, env);
    }
  });
});

describe('schema del CLI e di migrate', () => {
  it('FON-002: un ambiente con le sole variabili obbligatorie è accettato', () => {
    const env = parseCliEnv(cliEnv());
    expect(env.STRIPE_SECRET_KEY).toBeUndefined();
    expect(env.STRIPE_LIVE_SECRET_KEY).toBeUndefined();
    expect(env.DATABASE_JOBS_URL).toBeUndefined();
    expect(env.ISOLATION_APP_DATABASE_URL).toBeUndefined();
  });

  it("FON-002: senza DATABASE_OWNER_URL il CLI e migrate rifiutano l'avvio con il nome della variabile", () => {
    const env = cliEnv();
    delete env.DATABASE_OWNER_URL;
    for (const parse of [parseCliEnv, parseMigrateEnv]) {
      const error = envError(parse, env);
      expect(error.variables).toContain('DATABASE_OWNER_URL');
      expect(error.message).toContain('DATABASE_OWNER_URL');
      expectNoValues(error.message, env);
    }
  });

  it('FON-002: le variabili facoltative del CLI sono accettate quando ci sono', () => {
    const env = parseCliEnv({
      ...cliEnv(),
      DATABASE_JOBS_URL: 'postgres://app_jobs:VALORE-PROVA-PW-JOBS@localhost:5432/app',
      ISOLATION_APP_DATABASE_URL: 'postgres://app_user:VALORE-PROVA-PW-USER@localhost:5432/app',
      STRIPE_SECRET_KEY: 'sk_test_abc',
      STRIPE_LIVE_SECRET_KEY: 'sk_live_abc',
      STRIPE_TEST_CLOCK_SETUP: 'true',
    });
    expect(env.STRIPE_LIVE_SECRET_KEY).toBe('sk_live_abc');
  });

  it('FON-002: ISOLATION_APP_DATABASE_URL malformata è rifiutata dal CLI', () => {
    expect(envError(parseCliEnv, { ...cliEnv(), ISOLATION_APP_DATABASE_URL: 'non-un-indirizzo' }).variables).toContain(
      'ISOLATION_APP_DATABASE_URL',
    );
  });

  // Sui server una variabile facoltativa ancora senza valore si scrive NOME="" # facoltativa, e Compose la
  // passa vuota (01, FON-T01): vuota vale come assente. Solo app e worker rifiutano DATABASE_OWNER_URL vuota.
  it('FON-002: una variabile facoltativa presente ma vuota vale come assente', () => {
    expect(
      parseAppEnv({ ...appEnv(), STRIPE_PORTAL_CONFIGURATION_ID: '' }).STRIPE_PORTAL_CONFIGURATION_ID,
    ).toBeUndefined();
    for (const parse of [parseCliEnv, parseMigrateEnv]) {
      expect(parse({ ...cliEnv(), STRIPE_TEST_CLOCK_SETUP: '' }).STRIPE_TEST_CLOCK_SETUP, parse.name).toBeUndefined();
    }
  });

  it('FON-002: nel CLI e in migrate DATABASE_OWNER_URL vuota vale come mancante', () => {
    for (const parse of [parseCliEnv, parseMigrateEnv]) {
      const error = envError(parse, { ...cliEnv(), DATABASE_OWNER_URL: '' });
      expect(error.details.DATABASE_OWNER_URL, parse.name).toBe('mancante');
    }
  });

  // Le chiavi Stripe le controllano solo i comandi Stripe, che le ricevono intatte (01 §Variabili d'ambiente):
  // nessun valore deve fermare migrate né gli altri comandi, nemmeno un segnaposto o un valore con CAMBIA.
  it('FON-002: STRIPE_SECRET_KEY nel CLI e in migrate è facoltativa e senza controlli, nemmeno su segnaposto e CAMBIA', () => {
    for (const value of [
      'pk_test_VALORE-PROVA',
      'sk_live_VALORE-PROVA',
      'placeholder-stripe',
      'sk_test_CAMBIA',
      'qualsiasi-valore',
    ]) {
      for (const parse of [parseCliEnv, parseMigrateEnv]) {
        const env = { ...cliEnv(), STRIPE_SECRET_KEY: value };
        expect(() => parse(env), `${parse.name}: ${value}`).not.toThrow();
        expect(parse(env).STRIPE_SECRET_KEY).toBe(value);
      }
    }
  });

  it('FON-002: STRIPE_LIVE_SECRET_KEY nel CLI e in migrate è facoltativa e senza controlli, nemmeno su segnaposto e CAMBIA', () => {
    for (const value of ['sk_test_VALORE-PROVA', 'placeholder-stripe-live', 'sk_live_CAMBIA', 'qualsiasi-valore']) {
      for (const parse of [parseCliEnv, parseMigrateEnv]) {
        const env = { ...cliEnv(), STRIPE_LIVE_SECRET_KEY: value };
        expect(() => parse(env), `${parse.name}: ${value}`).not.toThrow();
        expect(parse(env).STRIPE_LIVE_SECRET_KEY).toBe(value);
      }
    }
  });
});

// 01 §Variabili d'ambiente, «Formato degli indirizzi e del dominio» (nota della revisione di FON-T01): new URL accetta
// anche localhost:9000, che legge come un indirizzo con il protocollo localhost:, quindi gli schemi controllano il
// testo. I valori sbagliati qui sotto sono errori realistici che new URL non ferma; quelli giusti provano che le regole
// non rifiutano i valori veri, compresi l'emulatore S3 in http e localhost.
describe('indirizzi e dominio', () => {
  type Case = [string, (env: Env) => unknown, () => Env];
  const s3Cases: Case[] = [
    ["l'app", parseAppEnv, appEnv],
    ['il worker', parseWorkerEnv, workerEnv],
    ['il CLI', parseCliEnv, cliEnv],
    ['migrate', parseMigrateEnv, cliEnv],
  ];
  // Il worker con un fornitore SDI vero, così SDI_API_URL è richiesta e il suo formato conta.
  const urlCases: [...Case, string[]][] = [
    ["l'app (S3_ENDPOINT e SENTRY_DSN)", parseAppEnv, appEnv, ['S3_ENDPOINT', 'SENTRY_DSN']],
    [
      'il worker (S3_ENDPOINT, SENTRY_DSN e SDI_API_URL)',
      parseWorkerEnv,
      workerWithSdi,
      ['S3_ENDPOINT', 'SENTRY_DSN', 'SDI_API_URL'],
    ],
    ['il CLI (S3_ENDPOINT)', parseCliEnv, cliEnv, ['S3_ENDPOINT']],
    ['migrate (S3_ENDPOINT)', parseMigrateEnv, cliEnv, ['S3_ENDPOINT']],
  ];
  const validUrls: Record<string, string[]> = {
    S3_ENDPOINT: [
      'http://127.0.0.1:9000',
      'http://localhost:9000',
      'https://s3.example.com',
      'https://s3.example.com/',
    ],
    SENTRY_DSN: ['https://chiavepubblica@o123.ingest.de.sentry.io/456', 'http://chiave@sentry.local:9000/1'],
    SDI_API_URL: ['https://sdi.example.com', 'https://api.example.com/v1/', 'http://127.0.0.1:8080'],
  };

  it.each(urlCases)('FON-002: per %s gli indirizzi iniziano con http:// o https://', (_, parse, base, names) => {
    // Senza protocollo (come l'host di PGBACKREST_REPO1_S3_ENDPOINT con la porta), con un altro protocollo, o senza
    // le due barre: new URL li accetta, il client S3, l'SDK di Sentry e il fornitore SDI no.
    const wrong = [
      'localhost:9000',
      'minio:9000',
      's3.example.com:443',
      's3://bucket-di-prova',
      'ftp://chiave@files.example.com/1',
      'http:localhost:9000',
    ];
    for (const name of names) {
      for (const value of wrong) {
        expect(acceptedValues(parse, base(), { [name]: value }), `${name}=${value}`).toEqual([]);
      }
      for (const value of validUrls[name] ?? []) {
        expect(acceptedValues(parse, base(), { [name]: value }), `${name}=${value}`).toEqual([name]);
      }
    }
  });

  it.each(s3Cases)(
    'FON-002: per %s S3_ENDPOINT ha solo protocollo, host e porta, senza percorso, parametri o credenziali',
    (_, parse, base) => {
      // Il bucket sta in S3_BUCKET e le chiavi in S3_ACCESS_KEY_ID e S3_SECRET_ACCESS_KEY.
      const withKeys = 'https://VALORE-PROVA-ACCESS:VALORE-PROVA-SECRET@s3.example.com';
      for (const value of [
        'https://s3.example.com/bucket-di-prova',
        'https://s3.example.com?region=eu-central-1',
        withKeys,
      ]) {
        expect(acceptedValues(parse, base(), { S3_ENDPOINT: value }), value).toEqual([]);
      }
      const env = { ...base(), S3_ENDPOINT: withKeys };
      expectNoValues(envError(parse, env).message, env);
      for (const value of ['https://s3.example.com:443', 'http://[::1]:9000']) {
        expect(acceptedValues(parse, base(), { S3_ENDPOINT: value }), value).toEqual(['S3_ENDPOINT']);
      }
    },
  );

  const dsnCases: Case[] = [
    ["l'app", parseAppEnv, appEnv],
    ['il worker', parseWorkerEnv, workerEnv],
  ];
  it.each(dsnCases)(
    "FON-002: per %s SENTRY_DSN, quando non è un segnaposto, ha la chiave pubblica e l'id numerico del progetto",
    (_, parse, base) => {
      // Con un DSN che l'SDK di Sentry non sa leggere gli errori non partono, e non lo dice nessuno (OPS-012).
      for (const value of [
        'https://o123.ingest.de.sentry.io/456', // senza chiave, come l'indirizzo di una pagina del progetto
        'https://chiavepubblica@o123.ingest.de.sentry.io', // senza id del progetto
        'https://chiavepubblica@o123.ingest.de.sentry.io/progetto-app', // il nome del progetto al posto dell'id
      ]) {
        expect(acceptedValues(parse, base(), { SENTRY_DSN: value }), value).toEqual([]);
      }
      for (const value of [
        'https://chiavepubblica@o123.ingest.de.sentry.io/456',
        'https://chiave@sentry.example.com/sentry/7', // Sentry installato in proprio, sotto un percorso
      ]) {
        expect(acceptedValues(parse, base(), { SENTRY_DSN: value }), value).toEqual(['SENTRY_DSN']);
      }
    },
  );

  const domainCases: [string, (env: Env) => { PUBLIC_BASE_DOMAIN: string }, () => Env][] = [
    ["l'app", parseAppEnv, appEnv],
    ['il worker', parseWorkerEnv, workerEnv],
    ['il CLI', parseCliEnv, cliEnv],
    ['migrate', parseMigrateEnv, cliEnv],
  ];
  it.each(domainCases)(
    'FON-002: per %s PUBLIC_BASE_DOMAIN è un nome di dominio, senza protocollo, porta, percorso o punto finale',
    (_, parse, base) => {
      for (const value of [
        'https://negozi.example',
        'negozi.example:443',
        'localhost:3000', // la porta sta negli host di sviluppo (localhost:3000), non nel dominio
        'negozi.example/',
        'negozi.example/gestione',
        '.negozi.example', // come l'attributo Domain di un cookie
        '*.negozi.example', // come nel certificato jolly o nel DNS
        'negozi.example.', // con il punto finale del DNS
        'negozi .example',
        '127.0.0.1', // un indirizzo IP non ha sottodomini: app.127.0.0.1 non esiste
        'negozi', // un nome di una parte sola, tranne localhost
      ]) {
        expect(acceptedValues(parse, base(), { PUBLIC_BASE_DOMAIN: value }), value).toEqual([]);
      }
      for (const value of [
        'localhost',
        'negozi.example',
        'negozi-prova.example.it',
        'xn--perch-fsa.example',
        'Negozi.EXAMPLE',
      ]) {
        expect(acceptedValues(parse, base(), { PUBLIC_BASE_DOMAIN: value }), value).toEqual(['PUBLIC_BASE_DOMAIN']);
      }
    },
  );

  // Gli host delle richieste arrivano in minuscolo (Next.js li legge con new URL): chi confronta un host con
  // PUBLIC_BASE_DOMAIN, come il proxy, non deve convertirlo.
  it.each(domainCases)('FON-002: per %s PUBLIC_BASE_DOMAIN si legge in minuscolo', (_, parse, base) => {
    expect(parse({ ...base(), PUBLIC_BASE_DOMAIN: 'Negozi.EXAMPLE' }).PUBLIC_BASE_DOMAIN).toBe('negozi.example');
  });
});

describe('segnaposto', () => {
  it('FON-002: isPlaceholder riconosce i valori segnaposto', () => {
    expect(isPlaceholder('placeholder-stripe')).toBe(true);
    expect(isPlaceholder('sk_test_abc')).toBe(false);
    expect(isPlaceholder('')).toBe(false);
    expect(isPlaceholder(undefined)).toBe(false);
    // Il segnaposto inizia con placeholder (specs/README.md): non basta contenerlo.
    expect(isPlaceholder('sk_test_placeholder')).toBe(false);
  });

  // specs/README.md e 01 §Variabili d'ambiente: le variabili di Stripe, Sentry, email e fornitore SDI elencate in 01
  // possono avere valori che iniziano con `placeholder`, e lo schema li accetta. EMAIL_WEBHOOK_TOKEN ha un segnaposto
  // di almeno 32 caratteri, la lunghezza che 01 chiede per questa variabile.
  it("FON-002: l'app accetta i segnaposto nelle variabili di Stripe, Sentry ed email", () => {
    expect(() =>
      parseAppEnv({
        ...appEnv(),
        STRIPE_SECRET_KEY: 'placeholder-stripe',
        STRIPE_WEBHOOK_SECRET: 'placeholder-stripe-webhook',
        STRIPE_PORTAL_CONFIGURATION_ID: 'placeholder-stripe-portal',
        EMAIL_WEBHOOK_TOKEN: 'placeholder-email-webhook-0123456789',
        SENTRY_DSN: 'placeholder-sentry',
      }),
    ).not.toThrow();
  });

  it('FON-002: il worker accetta i segnaposto nelle variabili di Stripe, Sentry, email e fornitore SDI', () => {
    expect(() =>
      parseWorkerEnv({
        ...workerEnv(),
        STRIPE_SECRET_KEY: 'placeholder-stripe',
        SDI_PROVIDER: 'placeholder-sdi',
        SDI_API_KEY: 'placeholder-sdi-key',
        SDI_API_URL: 'placeholder-sdi-url',
        EMAIL_API_KEY: 'placeholder-email',
        EMAIL_FROM: 'placeholder-email-from',
        SENTRY_DSN: 'placeholder-sentry',
      }),
    ).not.toThrow();
  });

  // Sui server (NODE_ENV production, APP_ENV test o prod) i segnaposto restano fino ai compiti che li
  // sostituiscono: STRIPE_WEBHOOK_SECRET fino a BIL-T02, le variabili SDI fino a BIL-T11, SENTRY_DSN fino a
  // OPS-T04 (specs/README.md). STRIPE_SECRET_KEY e le email invece sono vere dal primo avvio completo (FON-T07b).
  it("FON-002: negli ambienti dei server app e worker accettano i segnaposto dell'avvio iniziale", () => {
    for (const APP_ENV of ['test', 'prod']) {
      const server = {
        NODE_ENV: 'production',
        APP_ENV,
        APP_VERSION: 'a'.repeat(40),
        STRIPE_SECRET_KEY: 'sk_test_VALORE-PROVA',
      };
      const app = {
        ...appEnv(),
        ...server,
        STRIPE_WEBHOOK_SECRET: 'placeholder-stripe-webhook',
        // Da BIL-T11 anche l'app ha le variabili SDI (fake non vale in prod, R12).
        SDI_PROVIDER: 'placeholder-sdi',
        SDI_API_KEY: 'placeholder-sdi-key',
        SDI_API_URL: 'placeholder-sdi-url',
        SENTRY_DSN: 'placeholder-sentry',
      };
      expect(() => parseAppEnv(app), `app, APP_ENV=${APP_ENV}`).not.toThrow();
      const worker = {
        ...workerEnv(),
        ...server,
        // Arriva con FON-T10 (fake rifiutato in prod); sui server vale brevo. Lo schema di FON-T01 la ignora.
        EMAIL_PROVIDER: 'brevo',
        SDI_PROVIDER: 'placeholder-sdi',
        SDI_API_KEY: 'placeholder-sdi-key',
        SDI_API_URL: 'placeholder-sdi-url',
        SENTRY_DSN: 'placeholder-sentry',
      };
      expect(() => parseWorkerEnv(worker), `worker, APP_ENV=${APP_ENV}`).not.toThrow();
    }
  });

  // Anche un valore che contiene la parola placeholder senza iniziare con lei non è un segnaposto.
  it('FON-002: un valore che non inizia con placeholder resta soggetto al controllo del formato', () => {
    const sdi = { ...workerEnv(), SDI_PROVIDER: 'openapi', SDI_API_KEY: 'VALORE-PROVA-SDI-KEY' };
    for (const bad of ['non-un-indirizzo', 'sdi-placeholder']) {
      expect(envError(parseWorkerEnv, { ...sdi, SDI_API_URL: bad }).variables, bad).toContain('SDI_API_URL');
    }
    for (const bad of ['non-una-email', 'mittente-placeholder']) {
      expect(envError(parseWorkerEnv, { ...workerEnv(), EMAIL_FROM: bad }).variables, bad).toContain('EMAIL_FROM');
    }
    for (const bad of ['non-un-dsn', 'dsn-placeholder']) {
      expect(envError(parseWorkerEnv, { ...workerEnv(), SENTRY_DSN: bad }).variables, bad).toContain('SENTRY_DSN');
      expect(envError(parseAppEnv, { ...appEnv(), SENTRY_DSN: bad }).variables, bad).toContain('SENTRY_DSN');
    }
  });

  // 01 §Variabili d'ambiente: un segnaposto vale solo nelle variabili di Stripe, Sentry, email e fornitore SDI elencate
  // lì, e prende il posto del formato, non della lunghezza minima: EMAIL_WEBHOOK_TOKEN resta di almeno 32 caratteri
  // anche da segnaposto, e STRIPE_TEST_CLOCK_SETUP vale solo true o false. ADMIN_ALERT_EMAIL, il destinatario degli
  // avvisi, non è fra quelle variabili.
  it('FON-002: un segnaposto vale solo nelle variabili elencate in 01: non in ADMIN_ALERT_EMAIL né nelle altre, né in un token corto o in un interruttore', () => {
    // Valori con il formato giusto per la loro variabile: li può rifiutare solo la regola sui segnaposto, come prova il
    // controllo con valoreprova (stessa lunghezza, solo lettere) al posto di placeholder.
    const common: Env = {
      APP_VERSION: 'placeholder-versione',
      PUBLIC_BASE_DOMAIN: 'placeholder.example',
      S3_REGION: 'placeholder-region',
      S3_BUCKET: 'placeholder-bucket',
      S3_ACCESS_KEY_ID: 'placeholder-s3-access',
      S3_SECRET_ACCESS_KEY: 'placeholder-s3-secret',
      ADMIN_ALERT_EMAIL: 'placeholder@example.com',
    };
    const keys: Env = {
      JOB_PAYLOAD_KEY: keyStartingWith('placeholder'),
      SHOP_SECRETS_KEY: keyStartingWith('placeholder'),
    };
    // Valori che rifiuta già il formato: gli indirizzi PostgreSQL, l'indirizzo S3 (inizia con http:// o https://, quindi
    // non può iniziare con placeholder), un token corto anche fra le variabili elencate e un interruttore.
    const placeholder = 'placeholder-VALORE-PROVA';
    const cases: [(env: Env) => unknown, Env, Env, Env][] = [
      [
        parseAppEnv,
        appEnv(),
        {
          ...common,
          ...keys,
          BETTER_AUTH_SECRET: 'placeholder-better-auth-0123456789abcdef',
          HEALTH_TOKEN: 'placeholder-health-token',
        },
        {
          S3_ENDPOINT: placeholder,
          DATABASE_URL: placeholder,
          DATABASE_JOBS_URL: placeholder,
          EMAIL_WEBHOOK_TOKEN: placeholder,
        },
      ],
      [
        parseWorkerEnv,
        workerEnv(),
        { ...common, ...keys },
        { S3_ENDPOINT: placeholder, DATABASE_URL: placeholder, DATABASE_JOBS_URL: placeholder },
      ],
      [
        parseCliEnv,
        cliEnv(),
        common,
        {
          S3_ENDPOINT: placeholder,
          DATABASE_OWNER_URL: placeholder,
          DATABASE_JOBS_URL: placeholder,
          ISOLATION_APP_DATABASE_URL: placeholder,
          STRIPE_TEST_CLOCK_SETUP: placeholder,
        },
      ],
    ];
    const withoutPlaceholder = (values: Env): Env =>
      Object.fromEntries(
        Object.entries(values).map(([name, value]) => [name, value?.replace(/^placeholder/, 'valoreprova')]),
      );
    for (const [parse, base, valid, invalid] of cases) {
      expect(
        acceptedValues(parse, base, withoutPlaceholder(valid)),
        `${parse.name}: controllo con valoreprova`,
      ).toEqual(Object.keys(valid));
      expect(acceptedValues(parse, base, { ...valid, ...invalid }), parse.name).toEqual([]);
    }
  });
});

// 01 §Variabili d'ambiente: negli esempi dei server i valori da sostituire contengono CAMBIA, e un valore che contiene
// ancora CAMBIA non è valido, anche quando il formato della variabile lo ammetterebbe. Ogni valore qui sotto ha il
// formato giusto per la sua variabile (lo prova il controllo con VALORE al posto di CAMBIA), così lo può rifiutare
// solo la regola su CAMBIA. Le chiavi Stripe del CLI non hanno controlli: le prova lo schema del CLI e di migrate.
describe('valori da sostituire (CAMBIA)', () => {
  const common: Env = {
    APP_VERSION: 'CAMBIA',
    PUBLIC_BASE_DOMAIN: 'CAMBIA.example',
    S3_ENDPOINT: 'https://s3.CAMBIA.example',
    S3_REGION: 'CAMBIA',
    S3_BUCKET: 'CAMBIA',
    S3_ACCESS_KEY_ID: 'CAMBIA',
    S3_SECRET_ACCESS_KEY: 'CAMBIA',
    ADMIN_ALERT_EMAIL: 'avvisi@CAMBIA.example',
  };
  const app: Env = {
    ...common,
    DATABASE_URL: 'postgres://app_user:CAMBIA-password-app-user@localhost:5432/app',
    DATABASE_JOBS_URL: 'postgres://app_jobs:CAMBIA-password-app-jobs@localhost:5432/app',
    BETTER_AUTH_SECRET: 'CAMBIA-almeno-32-caratteri-casuali',
    JOB_PAYLOAD_KEY: keyStartingWith('CAMBIA'),
    SHOP_SECRETS_KEY: keyStartingWith('CAMBIA'),
    STRIPE_SECRET_KEY: 'sk_test_CAMBIA',
    STRIPE_WEBHOOK_SECRET: 'whsec_CAMBIA',
    STRIPE_PORTAL_CONFIGURATION_ID: 'CAMBIA',
    EMAIL_WEBHOOK_TOKEN: 'CAMBIA-almeno-32-caratteri-casuali',
    SENTRY_DSN: 'https://CAMBIA@sentry.example/1',
    HEALTH_TOKEN: 'CAMBIA',
  };
  const worker: Env = {
    ...common,
    DATABASE_URL: 'postgres://app_worker:CAMBIA-password-app-worker@localhost:5432/app',
    DATABASE_JOBS_URL: 'postgres://app_jobs:CAMBIA-password-app-jobs@localhost:5432/app',
    JOB_PAYLOAD_KEY: keyStartingWith('CAMBIA'),
    SHOP_SECRETS_KEY: keyStartingWith('CAMBIA'),
    STRIPE_SECRET_KEY: 'sk_test_CAMBIA',
    // SDI_PROVIDER no: è un elenco chiuso (fake, openapi o un segnaposto; revisione di BIL-T11), e VALORE al posto di
    // CAMBIA non sarebbe un fornitore; CAMBIA lo prova la prova dell'elenco chiuso e quella degli esempi dei server.
    SDI_API_KEY: 'CAMBIA',
    SDI_API_URL: 'https://sdi.CAMBIA.example',
    EMAIL_API_KEY: 'CAMBIA',
    EMAIL_FROM: 'noreply@CAMBIA.example',
    SENTRY_DSN: 'https://CAMBIA@sentry.example/1',
  };
  const cli: Env = {
    ...common,
    DATABASE_OWNER_URL: 'postgres://app_owner:CAMBIA-password-app-owner@localhost:5432/app',
    DATABASE_JOBS_URL: 'postgres://app_jobs:CAMBIA-password-app-jobs@localhost:5432/app',
    ISOLATION_APP_DATABASE_URL: 'postgres://app_user:CAMBIA-password-app-user@localhost:5432/app',
  };
  const withoutCambia = (values: Env): Env =>
    Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value?.replaceAll('CAMBIA', 'VALORE')]));

  const cases: [string, (env: Env) => unknown, () => Env, Env][] = [
    ["l'app", parseAppEnv, appEnv, app],
    ['il worker', parseWorkerEnv, workerWithSdi, worker],
    ['il CLI', parseCliEnv, cliEnv, cli],
    ['migrate', parseMigrateEnv, cliEnv, cli],
  ];
  it.each(cases)(
    'FON-002: %s rifiuta un valore che contiene ancora CAMBIA, anche con il formato giusto',
    (_, parse, base, values) => {
      const names = Object.keys(values);
      expect(acceptedValues(parse, base(), withoutCambia(values)), 'controllo: con VALORE al posto di CAMBIA').toEqual(
        names,
      );
      expect(acceptedValues(parse, base(), values)).toEqual([]);
    },
  );

  it('FON-002: cambia in minuscolo resta valido, perché può stare in un dominio o in un indirizzo veri', () => {
    const domain = 'cambiavalute.example';
    const email = 'avvisi@cambiamenti.example';
    expect(() => parseAppEnv({ ...appEnv(), PUBLIC_BASE_DOMAIN: domain, ADMIN_ALERT_EMAIL: email })).not.toThrow();
    expect(() => parseWorkerEnv({ ...workerEnv(), EMAIL_FROM: email })).not.toThrow();
    expect(() => parseCliEnv({ ...cliEnv(), PUBLIC_BASE_DOMAIN: domain })).not.toThrow();
  });
});

// AUTH_RATE_LIMIT_TEST_ALLOW_IP (03 ACC-004 e riga di ACC-T04, nota (3) del piano; 01 §Variabili d'ambiente): l'IP che
// il limitatore di Better Auth non conta, per i test e per il collaudo (isTestAllowedIp la legge da process.env e la
// confronta dopo normalizeIP). Nello schema dell'app è facoltativa, e vuota vale come assente; se c'è, è un indirizzo IP
// (isIP di node:net, che accetta anche la forma normalizzata di un /64 IPv6 restituita da normalizeIP), e in prod vale
// solo finché STRIPE_SECRET_KEY inizia con sk_test_ o è un segnaposto, cioè durante il collaudo: con le chiavi reali
// sk_live_ l'app non parte. Gli errori nominano la variabile, mai i valori.
describe('AUTH_RATE_LIMIT_TEST_ALLOW_IP', () => {
  const NAME = 'AUTH_RATE_LIMIT_TEST_ALLOW_IP';
  /** normalizeIP('::1') di Better Auth (prefisso /64): l'alternativa per un runner IPv6, in .env.test.example. */
  const LOOPBACK_V6_NORMALIZED = '0000:0000:0000:0000:0000:0000:0000:0000';
  const LIVE_KEY = 'sk_live_VALORE-PROVA';

  /** La variabile come la restituisce lo schema dell'app (che rifiuta l'ambiente con un EnvError). */
  const allowIpOf = (env: Env): unknown => {
    const parsed: Record<string, unknown> = parseAppEnv(env);
    return parsed[NAME];
  };

  /** L'ambiente dell'app in prod, come sul server, con la chiave Stripe data. */
  const prodEnv = (stripeSecretKey: string): Env => ({
    ...appEnv(),
    ...realSdi,
    // Con le chiavi reali l'indirizzo di produzione di Openapi: il sandbox lì è rifiutato (R17 del piano rivisto).
    ...(stripeSecretKey.startsWith('sk_live_') ? { SDI_API_URL: 'https://invoice.openapi.com' } : {}),
    NODE_ENV: 'production',
    APP_ENV: 'prod',
    APP_VERSION: 'a'.repeat(40),
    STRIPE_SECRET_KEY: stripeSecretKey,
  });

  it('ACC-004: è facoltativa (assente o vuota l’app parte senza la variabile) e in dev e in test accetta 127.0.0.1, ::1 e la forma normalizzata di ::1, e lo schema la restituisce', () => {
    expect(allowIpOf(appEnv()), 'assente').toBeUndefined();
    expect(allowIpOf({ ...appEnv(), [NAME]: '' }), 'vuota').toBeUndefined();
    const environments: [string, string][] = [
      ['development', 'dev'],
      ['test', 'test'],
    ];
    for (const [NODE_ENV, APP_ENV] of environments) {
      for (const value of ['127.0.0.1', '::1', LOOPBACK_V6_NORMALIZED]) {
        expect(allowIpOf({ ...appEnv(), NODE_ENV, APP_ENV, [NAME]: value }), `${APP_ENV}: ${value}`).toBe(value);
      }
    }
  });

  it('ACC-004: un valore che non è un indirizzo IP è rifiutato con il nome della variabile, senza stampare il valore', () => {
    for (const value of [
      'localhost',
      '127.0.0.1/32',
      '127.0.0.1:3000',
      '127.0.0.1,::1',
      '999.0.0.1',
      'non-un-ip-di-prova',
    ]) {
      const env = { ...appEnv(), [NAME]: value };
      const error = envError(parseAppEnv, env);
      expect(error.variables, value).toEqual([NAME]);
      expect(error.details[NAME], value).toBe('non valida');
      expect(error.message, value).toContain(NAME);
      expectNoValues(error.message, env);
    }
  });

  it('ACC-004: in prod è accettata, e restituita, finché STRIPE_SECRET_KEY inizia con sk_test_ o è un segnaposto (il collaudo)', () => {
    for (const stripeSecretKey of ['sk_test_VALORE-PROVA', 'placeholder-stripe-secret']) {
      expect(allowIpOf({ ...prodEnv(stripeSecretKey), [NAME]: '203.0.113.7' }), stripeSecretKey).toBe('203.0.113.7');
    }
  });

  it('ACC-004: in prod con STRIPE_SECRET_KEY sk_live_ è rifiutata, con il nome della variabile e senza valori; assente o vuota, l’app parte', () => {
    const env = { ...prodEnv(LIVE_KEY), [NAME]: '203.0.113.7' };
    const error = envError(parseAppEnv, env);
    expect(error.variables).toEqual([NAME]);
    expect(['non valida', 'vietata']).toContain(error.details[NAME]);
    expect(error.message).toContain(NAME);
    expectNoValues(error.message, env);
    // Controllo: lo stesso ambiente senza la variabile, o con la variabile vuota (NOME="" nei file dei server), parte.
    expect(allowIpOf(prodEnv(LIVE_KEY)), 'assente').toBeUndefined();
    expect(allowIpOf({ ...prodEnv(LIVE_KEY), [NAME]: '' }), 'vuota').toBeUndefined();
  });
});

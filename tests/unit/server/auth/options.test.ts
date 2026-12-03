import type { BetterAuthOptions } from 'better-auth';
import { createCookieGetter, getCookies } from 'better-auth/cookies';
import { describe, expect, it } from 'vitest';
import { platform } from '@/config/platform';
import { authOptions } from '@/server/auth/options';
import { DbError } from '@/server/db/errors';
import { captureConsole } from '../../../fixtures/console';

// Configurazione di Better Auth (03 §Better Auth; ACC-T01). authOptions({ publicBaseDomain }) è una funzione pura che
// prepara le opzioni senza segreto e senza adattatore (li aggiunge src/server/auth/auth.ts), così si prova senza
// database. Con un dominio vero: baseURL dinamico con i due host di login in https; con localhost (sviluppo, test locali
// e CI, qualunque sia APP_ENV) le varianti http con la porta 3000. Registrazione libera chiusa, password di almeno 10
// caratteri, sessioni di 30 giorni senza controllo di sessione recente, controllo dell'origine sempre attivo (Better
// Auth lo spegnerebbe da sé con NODE_ENV=test), nessuna fiducia negli header X-Forwarded-*, e tutti i cookie con il
// prefisso __Host-: Secure, Path=/ e senza Domain, in ogni ambiente.

const THIRTY_DAYS_IN_SECONDS = 30 * 24 * 60 * 60;
const PRODUCTION = authOptions({ publicBaseDomain: 'esempio.it' });
const LOCAL = authOptions({ publicBaseDomain: 'localhost' });

describe('baseURL e origini', () => {
  it('NEG-011: con un dominio vero il baseURL è dinamico sui soli host app e admin in https, e trustedOrigins sono le loro origini https', () => {
    expect(PRODUCTION.baseURL).toEqual({ allowedHosts: ['app.esempio.it', 'admin.esempio.it'], protocol: 'https' });
    expect(PRODUCTION.trustedOrigins).toEqual(['https://app.esempio.it', 'https://admin.esempio.it']);
  });

  it('NEG-011: con PUBLIC_BASE_DOMAIN=localhost valgono le varianti http con la porta 3000', () => {
    expect(LOCAL.baseURL).toEqual({ allowedHosts: ['app.localhost:3000', 'admin.localhost:3000'], protocol: 'http' });
    expect(LOCAL.trustedOrigins).toEqual(['http://app.localhost:3000', 'http://admin.localhost:3000']);
  });

  it("NEG-011: il controllo dell'origine è acceso in modo esplicito e gli header X-Forwarded-* non contano", () => {
    for (const options of [PRODUCTION, LOCAL]) {
      expect(options.advanced?.disableOriginCheck).toBe(false);
      expect(options.advanced?.disableCSRFCheck).not.toBe(true);
      expect(options.advanced?.trustedProxyHeaders).not.toBe(true);
    }
  });
});

describe('password e sessioni', () => {
  it('ACC-001: la registrazione con email e password è chiusa (disableSignUp)', () => {
    expect(PRODUCTION.emailAndPassword).toMatchObject({ enabled: true, disableSignUp: true });
  });

  it('ACC-002: la password nuova ha almeno 10 caratteri (minPasswordLength)', () => {
    expect(PRODUCTION.emailAndPassword?.minPasswordLength).toBe(10);
  });

  it('ACC-007: la sessione di Better Auth dura al massimo 30 giorni e non c’è controllo di sessione recente (freshAge 0)', () => {
    expect(PRODUCTION.session?.expiresIn).toBe(THIRTY_DAYS_IN_SECONDS);
    expect(PRODUCTION.session?.freshAge).toBe(0);
  });
});

describe('cookie __Host-', () => {
  it('ACC-T01: con la configurazione di produzione session_token, session_data e dont_remember si chiamano __Host-ba.<nome>, con secure, path / e senza domain', () => {
    const cookies = getCookies(PRODUCTION);
    expect(cookies.sessionToken.name).toBe('__Host-ba.session_token');
    expect(cookies.sessionData.name).toBe('__Host-ba.session_data');
    expect(cookies.dontRememberToken.name).toBe('__Host-ba.dont_remember');
    for (const cookie of [cookies.sessionToken, cookies.sessionData, cookies.dontRememberToken]) {
      expect(cookie.attributes, cookie.name).toMatchObject({ secure: true, path: '/' });
      expect(cookie.attributes.domain, cookie.name).toBeUndefined();
    }
  });

  it('ACC-T01: ogni cookie restituito da getCookies ha il prefisso __Host-, secure, path / e nessun domain, con un dominio vero e con localhost', () => {
    for (const options of [PRODUCTION, LOCAL]) {
      for (const [key, cookie] of Object.entries(getCookies(options))) {
        expect(cookie.name, key).toMatch(/^__Host-ba\./);
        expect(cookie.attributes, cookie.name).toMatchObject({ secure: true, path: '/' });
        expect(cookie.attributes.domain, cookie.name).toBeUndefined();
      }
    }
  });

  it('ACC-T01: i cookie sicuri di Better Auth sono spenti, perché il prefisso __Secure- si sommerebbe a __Host-', () => {
    expect(PRODUCTION.advanced?.useSecureCookies).toBe(false);
    expect(LOCAL.advanced?.useSecureCookies).toBe(false);
  });
});

// ACC-T03: i plugin twoFactor e passkey e il plugin del progetto pwnedCheck (03 §Better Auth, «Plugin»; note del piano
// di ACC-T03). L'ordine conta: sessionPolicy dopo twoFactor e passkey, perché i suoi hook dopo gli endpoint devono
// vedere ctx.context.newSession già sistemata dagli hook di twoFactor. twoFactor senza il blocco dell'account
// (ACC-004), senza OTP per email e senza attivazione senza verifica (verifiche anticipate di ACC-T03, n. 11); passkey
// con rpID e origini fisse dei due host e verifica dell'utente obbligatoria (ACC-008); i cookie dei plugin (two_factor,
// trust_device e quello della sfida WebAuthn) con il prefisso __Host- come quelli di Better Auth.

interface PluginLike {
  id: string;
  options?: Record<string, unknown>;
}

const pluginsOf = (options: typeof PRODUCTION) => options.plugins as unknown as PluginLike[];
const pluginById = (options: typeof PRODUCTION, id: string) => pluginsOf(options).find((plugin) => plugin.id === id);

describe('plugin', () => {
  // sessionPolicy dopo twoFactor e passkey (i suoi hook dopo gli endpoint vedono newSession già sistemata da
  // twoFactor); pwnedCheck per ultimo, così il suo hook prima di /reset-password gira dopo i controlli dell'host e
  // dell'elenco consentito di sessionPolicy (03, riga di ACC-T03, nota (t) della sesta revisione).
  it('ACC-002 ACC-005 ACC-008: i plugin sono twoFactor, passkey, sessionPolicy e pwnedCheck, in questo ordine', () => {
    for (const options of [PRODUCTION, LOCAL]) {
      expect(pluginsOf(options).map((plugin) => plugin.id)).toEqual([
        'two-factor',
        'passkey',
        'session-policy',
        'pwned-check',
      ]);
    }
  });

  it('ACC-004: twoFactor ha il blocco dell’account spento, e niente OTP per email né attivazione senza verifica', () => {
    const options = pluginById(PRODUCTION, 'two-factor')?.options ?? {};
    expect(options.accountLockout).toEqual({ enabled: false });
    expect(options.otpOptions).toBeUndefined();
    expect(options.skipVerificationOnEnable).not.toBe(true);
    expect(options.allowPasswordless).not.toBe(true);
  });

  it('ACC-008: la passkey ha rpID del dominio, il nome del prodotto, le origini fisse di app e admin in https e la verifica dell’utente obbligatoria', () => {
    const options = pluginById(PRODUCTION, 'passkey')?.options ?? {};
    expect(options).toMatchObject({
      rpID: 'esempio.it',
      rpName: platform.productName,
      origin: ['https://app.esempio.it', 'https://admin.esempio.it'],
      authenticatorSelection: { userVerification: 'required' },
    });
  });

  // Chromium rifiuta rpID 'localhost' su app.localhost (non è un dominio registrabile) e accetta app.localhost: con
  // localhost vale l'host di app senza porta (03, riga di ACC-T03, esito dal vivo dell'rpID in sviluppo).
  it('ACC-008: con PUBLIC_BASE_DOMAIN=localhost la passkey ha rpID app.localhost e le origini http dei due host con la porta 3000', () => {
    const options = pluginById(LOCAL, 'passkey')?.options ?? {};
    expect(options).toMatchObject({
      rpID: 'app.localhost',
      origin: ['http://app.localhost:3000', 'http://admin.localhost:3000'],
      authenticatorSelection: { userVerification: 'required' },
    });
  });
});

describe('cookie __Host- dei plugin', () => {
  /** Il nome del cookie della sfida WebAuthn: la chiave di advanced.cookies è advanced.webAuthnChallengeCookie. */
  const challengeCookieKey = (options: typeof PRODUCTION) => {
    const passkeyOptions = pluginById(options, 'passkey')?.options as
      { advanced?: { webAuthnChallengeCookie?: string } } | undefined;
    return passkeyOptions?.advanced?.webAuthnChallengeCookie ?? 'better-auth-passkey';
  };

  it('ACC-T03: two_factor, trust_device e il cookie della sfida della passkey si chiamano __Host-ba.<nome>, con secure, path / e senza domain', () => {
    for (const options of [PRODUCTION, LOCAL]) {
      const cookie = createCookieGetter(options);
      for (const key of ['two_factor', 'trust_device', challengeCookieKey(options)]) {
        const { name, attributes } = cookie(key);
        expect(name, key).toMatch(/^__Host-ba\./);
        expect(attributes, key).toMatchObject({ secure: true, path: '/' });
        expect(attributes.domain, key).toBeUndefined();
      }
    }
  });
});

// Note della quinta revisione di ACC-T03, (l): nessun dato nei log di Better Auth (00 §4.2). Le tracce OpenTelemetry di
// Better Auth sono spente, perché registrano l'errore grezzo dell'adattatore, con i parametri della query, prima
// dell'involucro di auth-adapter.ts. Il logger.log scrive di ogni log, a ogni livello, il messaggio così com'è (può
// essere un Error, come in /list-sessions) e, degli argomenti, solo gli Error: il join di ripiego della factory degli
// adattatori scrive con il messaggio il `where` della query, cioè l'id di un utente. Le righe si leggono come le scrive
// Node, con util.format (tests/fixtures/console.ts). Le prove valgono con un dominio vero e con localhost.

const BOTH = [PRODUCTION, LOCAL] as BetterAuthOptions[];
const USER_ID = 'prova-id-utente-segreto';
const EMAIL = 'persona-segreta@prove.invalid';

/** Un DbError di permesso negato: il messaggio di PostgreSQL per 42501 cita solo il nome della tabella, non il codice. */
const permissionDenied = () =>
  new DbError(Object.assign(new Error('permission denied for table session'), { code: '42501', severity: 'ERROR' }));

/** Il logger.log che authOptions dà a Better Auth. */
function betterAuthLog(options: BetterAuthOptions) {
  const log = options.logger?.log;
  expect(log, 'authOptions dà a Better Auth un logger.log').toBeTypeOf('function');
  return log!;
}

describe('tracce e log di Better Auth', () => {
  it('00§4.2: le tracce OpenTelemetry di Better Auth sono spente (experimental.instrumentation.enabled false), con un dominio vero e con localhost', () => {
    for (const options of BOTH) {
      expect(options.experimental?.instrumentation?.enabled).toBe(false);
    }
  });

  it('00§4.2: logger.log chiamato con il messaggio del join di ripiego, l’oggetto con l’id dell’utente, una stringa e un Error scrive con console.error una riga con il messaggio e l’errore, senza l’oggetto né la stringa', async () => {
    // La factory degli adattatori 1.7.29 passa al log solo { where, limit } e rilancia l'errore: la stringa e l'Error in
    // più provano la regola degli argomenti, e un Error fra gli argomenti lo passa getSession
    // (logger.error('INTERNAL_SERVER_ERROR', error)).
    const where = [{ field: 'id', value: USER_ID, operator: 'eq', connector: 'AND' }];
    for (const options of BOTH) {
      const log = betterAuthLog(options);
      const { logged } = await captureConsole(() =>
        log(
          'error',
          'Failed to query fallback join for model user:',
          { where, limit: undefined },
          EMAIL,
          new Error('connessione al database caduta'),
        ),
      );
      expect(logged.errors).toHaveLength(1);
      expect(logged.errors[0]).toContain('Failed to query fallback join for model user:');
      expect(logged.errors[0]).toContain('connessione al database caduta');
      for (const value of [USER_ID, EMAIL]) expect(logged.all.join('\n')).not.toContain(value);
    }
  });

  it('00§4.2: logger.log usa console.warn per warn e console.log per info e debug, e anche lì degli argomenti scrive solo gli Error', async () => {
    for (const options of BOTH) {
      const log = betterAuthLog(options);
      const { logged } = await captureConsole(() => {
        log('warn', 'avviso di prova', { email: EMAIL }, new Error('errore di avviso'));
        log('info', 'informazione di prova', EMAIL, new Error('errore informativo'));
        log('debug', 'dettaglio di prova', { userId: USER_ID });
      });
      expect(logged.byMethod.warn).toEqual([expect.stringContaining('avviso di prova')]);
      expect(logged.byMethod.warn[0]).toContain('errore di avviso');
      expect(logged.byMethod.log).toEqual([
        expect.stringContaining('informazione di prova'),
        expect.stringContaining('dettaglio di prova'),
      ]);
      expect(logged.byMethod.log[0]).toContain('errore informativo');
      expect([...logged.byMethod.error, ...logged.byMethod.info, ...logged.byMethod.debug]).toEqual([]);
      for (const value of [USER_ID, EMAIL]) expect(logged.all.join('\n')).not.toContain(value);
    }
  });

  it('00§4.2: un Error passato come messaggio, come fa /list-sessions, arriva a console.error come errore, con il suo messaggio e il codice SQLSTATE', async () => {
    const error = permissionDenied();
    for (const options of BOTH) {
      const log = betterAuthLog(options);
      const { logged } = await captureConsole(() => log('error', error as unknown as string));
      expect(logged.errors).toHaveLength(1);
      expect(logged.errors[0]).toContain('permission denied for table session');
      expect(logged.errors[0]).toContain('42501');
    }
  });

  it('00§4.2: un Error fra gli argomenti, come quello di getSession o l’errore del router con il DbError in cause, arriva a console.error come oggetto, con il codice SQLSTATE', async () => {
    // getSession scrive logger.error('INTERNAL_SERVER_ERROR', error); il router scrive l'APIError del 500, che porta
    // l'errore del database in cause (non enumerabile, come in better-call): il codice si legge solo dall'oggetto.
    const error = permissionDenied();
    const routerError = new Error('Non è stato possibile leggere la sessione: riprova tra poco.', { cause: error });
    for (const options of BOTH) {
      const log = betterAuthLog(options);
      const { logged } = await captureConsole(() => {
        log('error', 'INTERNAL_SERVER_ERROR', error);
        log('error', 'INTERNAL_SERVER_ERROR', routerError);
      });
      expect(logged.errors).toHaveLength(2);
      for (const line of logged.errors) expect(line).toContain('42501');
    }
  });
});

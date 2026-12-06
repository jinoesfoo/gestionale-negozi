import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { BetterAuthOptions } from 'better-auth';
import { createCookieGetter, getCookies } from 'better-auth/cookies';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  // twoFactor); pwnedCheck dopo sessionPolicy, così il suo hook prima di /reset-password gira dopo i controlli
  // dell'host e dell'elenco consentito di sessionPolicy (03, riga di ACC-T03, nota (t) della sesta revisione). Da
  // ACC-T06 invites dopo pwnedCheck (piano, punto (4)): non ha hook, e i suoi endpoint non dipendono dall'ordine. Da
  // ADM-T01 admin-enrollment dopo invites (07, nota (5) del piano): l'endpoint /admin-enrollment/start, senza hook.
  it('ACC-002 ACC-005 ACC-008 ACC-020 ADM-011: i plugin sono twoFactor, passkey, sessionPolicy, pwnedCheck, invites e admin-enrollment, in questo ordine', () => {
    for (const options of [PRODUCTION, LOCAL]) {
      expect(pluginsOf(options).map((plugin) => plugin.id)).toEqual([
        'two-factor',
        'passkey',
        'session-policy',
        'pwned-check',
        'invites',
        'admin-enrollment',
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

// ACC-T04: limitatore per IP, recupero della password e scrittura delle righe di verification (03 ACC-004 e ACC-013,
// §Better Auth, righe `emailAndPassword`, `verification` e `rateLimit`; note (3) e (8) del piano di ACC-T04 e (a) della
// fase test). Le regole del limitatore si provano da sole in rate-limit.test.ts e la forma salvata dei link in
// password-reset.test.ts; qui si prova che authOptions le passa a Better Auth, con un dominio vero e con localhost,
// leggendo le opzioni con il tipo di Better Auth. Le rotte di auth.api non sono registrate (le registra auth.ts, che qui
// non si importa): le regole trattano ogni percorso come una rotta, e i percorsi provati sono rotte vere.

const RATE_LIMIT_KEYS = [
  '/sign-in/email',
  '/two-factor/*',
  '/request-password-reset',
  '/reset-password/*',
  '/__rl-window',
  '/**',
];
/** L'IP esente in queste prove: un indirizzo di documentazione, diverso dal 127.0.0.1 di ripiego di Better Auth. */
const EXEMPT_IP = '198.51.100.23';
const CLIENT_IP = '203.0.113.9';
/** La regola che Better Auth passa come secondo argomento: valori di prova, diversi da ogni regola vera. */
const BETTER_AUTH_RULE = { window: 37, max: 41 };

interface RateRule {
  window: number;
  max: number;
}

/** La regola personalizzata `key` di authOptions per una richiesta da `ip` (un solo indirizzo in x-forwarded-for). */
async function ruleFor(options: BetterAuthOptions, key: string, ip: string, path: string): Promise<RateRule | false> {
  const rule = options.rateLimit?.customRules?.[key];
  if (typeof rule !== 'function') throw new Error(`La regola ${key} non è una funzione.`);
  const request = new Request(`http://app.localhost:3000/api/auth${path}`, { headers: { 'x-forwarded-for': ip } });
  return rule(request, BETTER_AUTH_RULE);
}

describe('limitatore per IP', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('ACC-004: il limitatore di Better Auth è acceso in ogni ambiente, su database, con le regole personalizzate nell’ordine /sign-in/email, /two-factor/*, /request-password-reset, /reset-password/*, /__rl-window, /**', () => {
    for (const options of BOTH) {
      expect(options.rateLimit).toMatchObject({ enabled: true, storage: 'database' });
      const rules = options.rateLimit?.customRules ?? {};
      expect(Object.keys(rules)).toEqual(RATE_LIMIT_KEYS);
      expect(rules['/reset-password/*']).toBe(false);
      expect(rules['/__rl-window']).toEqual({ window: 900, max: 1 });
    }
  });

  it('ACC-004: l’IP del client si legge dal solo header x-forwarded-for, che Caddy sovrascrive, e il tracciamento dell’IP resta acceso', () => {
    for (const options of BOTH) {
      expect(options.advanced?.ipAddress?.ipAddressHeaders).toEqual(['x-forwarded-for']);
      expect(options.advanced?.ipAddress?.disableIpTracking).not.toBe(true);
    }
  });

  it('ACC-004: le regole di authOptions esentano l’IP di AUTH_RATE_LIMIT_TEST_ALLOW_IP letto da x-forwarded-for; per gli altri IP valgono 10 richieste ogni 900 secondi su /sign-in/email e /two-factor/*, 5 su /request-password-reset e la regola di Better Auth sugli altri percorsi', async () => {
    vi.stubEnv('AUTH_RATE_LIMIT_TEST_ALLOW_IP', EXEMPT_IP);
    const cases: [key: string, path: string, rule: RateRule][] = [
      ['/sign-in/email', '/sign-in/email', { window: 900, max: 10 }],
      ['/two-factor/*', '/two-factor/verify-totp', { window: 900, max: 10 }],
      ['/request-password-reset', '/request-password-reset', { window: 900, max: 5 }],
      ['/**', '/get-session', BETTER_AUTH_RULE],
    ];
    for (const options of BOTH) {
      for (const [key, path, rule] of cases) {
        expect(await ruleFor(options, key, EXEMPT_IP, path), `${key} dall’IP esente`).toBe(false);
        expect(await ruleFor(options, key, CLIENT_IP, path), `${key} da un altro IP`).toEqual(rule);
      }
    }
  });
});

type VerificationCreateBefore = NonNullable<
  NonNullable<NonNullable<NonNullable<BetterAuthOptions['databaseHooks']>['verification']>['create']>['before']
>;

/** Una riga di verification come la passa Better Auth all'hook, con l'identificatore già nella forma salvata. */
const verificationRow = (identifier: string) => ({
  id: randomUUID(),
  identifier,
  value: 'prova-id-utente',
  expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  createdAt: new Date(),
  updatedAt: new Date(),
});

/** Il contesto dell'endpoint che scrive la riga, ridotto al percorso (null: scrittura dal server, fuori da un endpoint). */
const endpointContext = (path: string | null) =>
  (path === null ? null : { path }) as unknown as Parameters<VerificationCreateBefore>[1];

describe('recupero della password', () => {
  it('ACC-013: il link di recupero vale 30 minuti (resetPasswordTokenExpiresIn 1800), il reset revoca tutte le sessioni dell’utente (revokeSessionsOnPasswordReset) e sendResetPassword e onPasswordReset sono funzioni del progetto', () => {
    for (const options of BOTH) {
      const settings = options.emailAndPassword;
      expect(settings).toMatchObject({
        enabled: true,
        disableSignUp: true,
        minPasswordLength: 10,
        resetPasswordTokenExpiresIn: 1800,
        revokeSessionsOnPasswordReset: true,
      });
      expect(settings?.sendResetPassword).toBeTypeOf('function');
      expect(settings?.onPasswordReset).toBeTypeOf('function');
    }
  });

  it('ACC-013 00§4.3: verification.storeIdentifier salva come hash i soli identificatori reset-password: (predefinito plain), con una funzione hash che dà reset-password-sha256: seguito dallo SHA-256 in base64url dell’identificatore intero', async () => {
    for (const options of BOTH) {
      const store = options.verification?.storeIdentifier;
      expect(store).toEqual({ default: 'plain', overrides: { 'reset-password:': { hash: expect.any(Function) } } });
      const overrides = (store as { overrides: Record<string, { hash: (identifier: string) => Promise<string> }> })
        .overrides;
      const identifier = `reset-password:${randomBytes(18).toString('base64url')}`;
      expect(await overrides['reset-password:']!.hash(identifier)).toBe(
        `reset-password-sha256:${createHash('sha256').update(identifier).digest('base64url')}`,
      );
    }
  });

  it('ACC-013: advanced.database.defaultFindManyLimit è 1000, così la revoca delle sessioni dopo un reset passa dagli hook anche oltre le 100 sessioni del limite predefinito', () => {
    for (const options of BOTH) expect(options.advanced?.database?.defaultFindManyLimit).toBe(1000);
  });

  // Nota (8)(b) del piano di ACC-T04: l'hook decide solo sulle righe con il prefisso salvato reset-password-sha256:
  // scritte dentro /request-password-reset; le altre (sessioni provvisorie del TOTP, link factor-enroll:, e i link
  // scritti dal server con createVerificationValue, fuori da un endpoint) passano senza controlli né letture. L'hook
  // restituisce solo false o niente, e non cambia mai identifier né value.
  it('ACC-013: chi riceve un link lo decide databaseHooks.verification.create.before, che sulle righe che non sono link di recupero scritti da /request-password-reset non restituisce niente', async () => {
    for (const options of BOTH) {
      const before = options.databaseHooks?.verification?.create?.before;
      expect(before).toBeTypeOf('function');
      const untouched: [identifier: string, path: string | null][] = [
        [`2fa-${randomUUID()}`, '/sign-in/email'],
        [`2fa-attempts-${randomUUID()}`, '/two-factor/verify-totp'],
        [`factor-enroll:${createHash('sha256').update(randomUUID()).digest('hex')}`, '/factor-enroll/request'],
        [`reset-password-sha256:${createHash('sha256').update(randomUUID()).digest('base64url')}`, null],
      ];
      for (const [identifier, path] of untouched) {
        expect(await before!(verificationRow(identifier), endpointContext(path)), `${identifier} da ${path}`).toBe(
          undefined,
        );
      }
    }
  });
});

// ACC-T04b (03 ACC-006 e ACC-014; §Better Auth, r. 105, e r. 113 e r. 183; note (2), (6) e (8) del piano). Il campo
// aggiuntivo recoveryPhone di user, che solo POST /api/account/recovery-phone scrive (con internalAdapter.updateUser) e
// che nessuna risposta di Better Auth restituisce: esattamente { type: 'string', required: false, input: false,
// returned: false }, cioè `input: false` (il client non lo imposta), `returned: false` (get-session, i login,
// ctx.context.session.user e auth.api.getSession non lo portano), `required: false` scritto (il predefinito è true) e
// nessun defaultValue. E, in un solo punto, registration.afterVerification delle opzioni di passkey(): dà alla passkey il
// nome del dispositivo dallo user-agent della richiesta («<browser> su <sistema>» di describeDevice, «dispositivo
// sconosciuto» senza), che Better Auth usa solo se il client non ne manda uno, e subito prima della scrittura della
// passkey rilegge il blocco di admin:reset-2fa: la riga account-reset-lock:<id dell'utente> di verification, letta con
// findVerificationValue, che restituisce anche le righe scadute (valida solo con value uguale all'id e expiresAt nel
// futuro). Con il blocco valido 409 ACCOUNT_RESET_IN_PROGRESS; con una lettura non riuscita, o senza l'adattatore
// interno, un rifiuto diverso dal 409 e nessun nome (il controllo fallisce chiuso). La funzione si chiama come la chiama
// /passkey/verify-registration, con il contesto dell'endpoint ridotto alle parti che legge.

describe('campo recoveryPhone di user', () => {
  it('ACC-006 ACC-014: user.additionalFields.recoveryPhone è esattamente { type: string, required: false, input: false, returned: false }, senza defaultValue, con un dominio vero e con localhost', () => {
    for (const options of BOTH) {
      expect(options.user?.additionalFields?.recoveryPhone).toStrictEqual({
        type: 'string',
        required: false,
        input: false,
        returned: false,
      });
    }
  });
});

const PASSKEY_USER = { id: 'utente-della-passkey', name: 'persona-segreta@prove.invalid', displayName: 'Persona' };
const LOCK_IDENTIFIER = 'account-reset-lock:utente-della-passkey';
const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface LockRow {
  id: string;
  identifier: string;
  value: string;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** La riga del blocco di admin:reset-2fa dell'utente della passkey: valida per 2 minuti, salvo i campi dati. */
function lockRow(fields: Partial<LockRow> = {}): LockRow {
  const now = Date.now();
  return {
    id: randomUUID(),
    identifier: LOCK_IDENTIFIER,
    value: PASSKEY_USER.id,
    expiresAt: new Date(now + 2 * 60 * 1000),
    createdAt: new Date(now - 10 * 1000),
    updatedAt: new Date(now - 10 * 1000),
    ...fields,
  };
}

/** findVerificationValue finto: la riga data per il suo identificatore, null per ogni altro. */
const lookupOf = (row: LockRow | null) =>
  vi.fn(async (identifier: string) => (row !== null && identifier === row.identifier ? row : null));

type AfterVerification = (args: {
  ctx: unknown;
  verification: unknown;
  user: { id: string; name: string; displayName?: string };
  clientData: unknown;
  context?: string | null;
}) => Promise<unknown>;

/** registration.afterVerification delle opzioni di passkey(). */
function afterVerificationOf(options: BetterAuthOptions): AfterVerification {
  const passkeyOptions = pluginById(options as typeof PRODUCTION, 'passkey')?.options;
  const registration = passkeyOptions?.registration as { afterVerification?: unknown } | undefined;
  expect(registration?.afterVerification, 'passkey() riceve registration.afterVerification').toBeTypeOf('function');
  return registration!.afterVerification as AfterVerification;
}

/**
 * Esegue afterVerification come /passkey/verify-registration: il contesto dell'endpoint con lo user-agent dato (null:
 * nessuno) e, se c'è, l'adattatore interno; la verifica WebAuthn e la risposta del client non servono al progetto.
 */
function runAfterVerification(
  options: BetterAuthOptions,
  userAgent: string | null,
  internalAdapter: unknown,
): Promise<unknown> {
  const headers = new Headers({ host: 'app.localhost:3000' });
  if (userAgent !== null) headers.set('user-agent', userAgent);
  const ctx = {
    path: '/passkey/verify-registration',
    headers,
    context: internalAdapter === undefined ? {} : { internalAdapter },
  };
  return afterVerificationOf(options)({ ctx, verification: {}, user: PASSKEY_USER, clientData: {}, context: null });
}

/** L'errore del rifiuto; il test fallisce se la funzione dà un risultato. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  const outcome = await promise.then(
    (result) => ({ rejected: false as const, result }),
    (error: unknown) => ({ rejected: true as const, error }),
  );
  expect(outcome, 'la registrazione si ferma').toMatchObject({ rejected: true });
  return outcome.rejected ? outcome.error : undefined;
}

const RESET_IN_PROGRESS = { statusCode: 409, body: { code: 'ACCOUNT_RESET_IN_PROGRESS' } };

describe('nome e blocco della passkey alla registrazione (registration.afterVerification)', () => {
  it('ACC-006: senza un blocco, la passkey prende il nome del dispositivo dallo user-agent della richiesta («Chrome su Windows»), dopo la lettura di account-reset-lock:<id>', async () => {
    for (const options of BOTH) {
      const lookup = lookupOf(null);
      expect(await runAfterVerification(options, CHROME_WINDOWS, { findVerificationValue: lookup })).toEqual({
        name: 'Chrome su Windows',
      });
      expect(lookup).toHaveBeenCalledWith(LOCK_IDENTIFIER);
    }
  });

  it('ACC-006: senza user-agent la passkey si chiama «dispositivo sconosciuto»', async () => {
    for (const options of BOTH) {
      const lookup = lookupOf(null);
      expect(await runAfterVerification(options, null, { findVerificationValue: lookup })).toEqual({
        name: 'dispositivo sconosciuto',
      });
    }
  });

  it('ACC-014: con la riga account-reset-lock: valida dell’utente la registrazione si ferma con 409 ACCOUNT_RESET_IN_PROGRESS, prima che la passkey si scriva', async () => {
    for (const options of BOTH) {
      const lookup = lookupOf(lockRow());
      const error = await rejectionOf(runAfterVerification(options, CHROME_WINDOWS, { findVerificationValue: lookup }));
      expect(error).toMatchObject(RESET_IN_PROGRESS);
      expect(lookup).toHaveBeenCalledWith(LOCK_IDENTIFIER);
    }
  });

  it.each([
    ['scaduta da 1 secondo', { expiresAt: new Date(Date.now() - 1000) }],
    ['con il value di un altro utente', { value: 'un-altro-utente' }],
  ])(
    'ACC-014: una riga account-reset-lock: %s non ferma la registrazione: la passkey prende il nome del dispositivo',
    async (_label, fields) => {
      for (const options of BOTH) {
        const lookup = lookupOf(lockRow(fields));
        expect(await runAfterVerification(options, CHROME_WINDOWS, { findVerificationValue: lookup })).toEqual({
          name: 'Chrome su Windows',
        });
      }
    },
  );

  it('ACC-014: se la lettura del blocco non riesce, o manca l’adattatore interno, la registrazione si ferma senza il 409 e senza un nome (il controllo fallisce chiuso)', async () => {
    for (const options of BOTH) {
      const failing = vi.fn(async () => {
        throw new Error('verification non raggiungibile');
      });
      const failed = await rejectionOf(
        runAfterVerification(options, CHROME_WINDOWS, { findVerificationValue: failing }),
      );
      expect(failed).not.toMatchObject({ statusCode: 409 });
      expect(failed).not.toMatchObject({ body: { code: 'ACCOUNT_RESET_IN_PROGRESS' } });
      expect(failing).toHaveBeenCalledWith(LOCK_IDENTIFIER);

      const missing = await rejectionOf(runAfterVerification(options, CHROME_WINDOWS, undefined));
      expect(missing).not.toMatchObject({ statusCode: 409 });
      expect(missing).not.toMatchObject({ body: { code: 'ACCOUNT_RESET_IN_PROGRESS' } });
    }
  });
});

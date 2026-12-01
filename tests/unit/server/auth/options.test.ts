import { createCookieGetter, getCookies } from 'better-auth/cookies';
import { describe, expect, it } from 'vitest';
import { platform } from '@/config/platform';
import { authOptions } from '@/server/auth/options';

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
  it('ACC-005 ACC-008: i plugin sono twoFactor, passkey, pwnedCheck e sessionPolicy, in questo ordine', () => {
    for (const options of [PRODUCTION, LOCAL]) {
      expect(pluginsOf(options).map((plugin) => plugin.id)).toEqual([
        'two-factor',
        'passkey',
        'pwned-check',
        'session-policy',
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

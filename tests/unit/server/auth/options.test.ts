import { getCookies } from 'better-auth/cookies';
import { describe, expect, it } from 'vitest';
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

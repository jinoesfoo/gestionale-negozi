import { describe, expect, it } from 'vitest';
import { authHostKind, type EndpointAccessInput, isEndpointAllowed } from '@/server/auth/host-endpoints';

// Elenco consentito degli endpoint di Better Auth per host (03 §Better Auth, «Elenco consentito per host»; ACC-T03,
// nota (8) del piano: funzione pura in src/server/auth/host-endpoints.ts, usata dall'hook prima degli endpoint di
// sessionPolicy). Un endpoint non consentito su quell'host risponde 404 come una route inesistente. Su app rispondono
// login, passkey (i sei endpoint di login, registrazione, elenco e rimozione), cambio e recupero password, sessioni,
// inviti, factor-enroll e cinque endpoint di /two-factor/*; su admin il login (password, passkey, TOTP e codici di
// recupero senza sessione), get-session e sign-out, e le registrazioni e modifiche dei fattori solo per sessioni
// enrollment o di amministratori della piattaforma. Su entrambi ogni altro endpoint (per esempio /update-user,
// /sign-up/*, /two-factor/get-totp-uri, /passkey/update-passkey) risponde 404, e /two-factor/verify-backup-code
// risponde solo senza sessione (note (p) e (r) della sesta revisione di ACC-T03).
// authHostKind riconosce i due host di login del dominio (con localhost le varianti con la porta 3000) e nessun altro.

const ANONYMOUS = { sessionKind: null, isPlatformAdmin: false } as const;

interface AccessCase {
  label: string;
  input: EndpointAccessInput;
  allowed: boolean;
}

const onApp = (path: string, extra: Partial<EndpointAccessInput> = {}): EndpointAccessInput => ({
  host: 'app',
  path,
  ...ANONYMOUS,
  ...extra,
});
const onAdmin = (path: string, extra: Partial<EndpointAccessInput> = {}): EndpointAccessInput => ({
  host: 'admin',
  path,
  ...ANONYMOUS,
  ...extra,
});

const APP_ALLOWED = [
  '/sign-in/email',
  '/passkey/generate-register-options',
  '/passkey/verify-registration',
  '/passkey/generate-authenticate-options',
  '/passkey/verify-authentication',
  '/passkey/list-user-passkeys',
  '/passkey/delete-passkey',
  '/change-password',
  '/request-password-reset',
  '/reset-password',
  '/get-session',
  '/sign-out',
  '/list-sessions',
  '/revoke-session',
  '/revoke-sessions',
  '/revoke-other-sessions',
  '/invites/accept',
  '/invites/create',
  '/factor-enroll/request',
  '/factor-enroll/confirm',
  '/two-factor/enable',
  '/two-factor/verify-totp',
  '/two-factor/disable',
  '/two-factor/generate-backup-codes',
];

const APP_NOT_FOUND = [
  '/passkey/update-passkey',
  '/passkey/inesistente',
  '/two-factor/get-totp-uri',
  '/two-factor/send-otp',
  '/two-factor/verify-otp',
  '/two-factor/view-backup-codes',
  '/update-user',
  '/update-session',
  '/sign-up/email',
  '/delete-user',
  '/change-email',
  '/list-accounts',
  '/admin-enrollment/start',
  '/ok',
  '/error',
];

const ADMIN_ALWAYS = [
  '/get-session',
  '/sign-out',
  '/sign-in/email',
  '/passkey/generate-authenticate-options',
  '/passkey/verify-authentication',
  '/admin-enrollment/start',
];

const ADMIN_NOT_FOUND = [
  '/passkey/list-user-passkeys',
  '/passkey/update-passkey',
  '/list-sessions',
  '/revoke-session',
  '/revoke-sessions',
  '/revoke-other-sessions',
  '/change-password',
  '/request-password-reset',
  '/reset-password',
  '/invites/accept',
  '/invites/create',
  '/factor-enroll/request',
  '/factor-enroll/confirm',
  '/two-factor/get-totp-uri',
  '/two-factor/send-otp',
  '/two-factor/verify-otp',
  '/update-user',
  '/sign-up/email',
];

/** Gli endpoint di admin riservati a sessioni enrollment o ad amministratori (registrazione della passkey). */
const ADMIN_REGISTRATION = ['/passkey/generate-register-options', '/passkey/verify-registration'];

/** Gli endpoint di admin riservati agli amministratori della piattaforma, con una sessione. */
const ADMIN_ONLY = [
  '/passkey/delete-passkey',
  '/two-factor/enable',
  '/two-factor/disable',
  '/two-factor/generate-backup-codes',
];

const CASES: AccessCase[] = [
  ...APP_ALLOWED.map((path) => ({ label: `app ${path} senza sessione`, input: onApp(path), allowed: true })),
  ...APP_ALLOWED.map((path) => ({
    label: `app ${path} con una sessione password`,
    input: onApp(path, { sessionKind: 'password' }),
    allowed: true,
  })),
  ...APP_NOT_FOUND.map((path) => ({ label: `app ${path} senza sessione`, input: onApp(path), allowed: false })),
  ...APP_NOT_FOUND.map((path) => ({
    label: `app ${path} con una sessione passkey di un amministratore`,
    input: onApp(path, { sessionKind: 'passkey', isPlatformAdmin: true }),
    allowed: false,
  })),
  ...ADMIN_ALWAYS.map((path) => ({ label: `admin ${path} senza sessione`, input: onAdmin(path), allowed: true })),
  ...ADMIN_NOT_FOUND.map((path) => ({
    label: `admin ${path} con una sessione passkey di un amministratore`,
    input: onAdmin(path, { sessionKind: 'passkey', isPlatformAdmin: true }),
    allowed: false,
  })),
  ...ADMIN_NOT_FOUND.map((path) => ({
    label: `admin ${path} senza sessione`,
    input: onAdmin(path),
    allowed: false,
  })),
  ...ADMIN_REGISTRATION.flatMap((path) => [
    { label: `admin ${path} senza sessione`, input: onAdmin(path), allowed: false },
    {
      label: `admin ${path} con una sessione password di un non amministratore`,
      input: onAdmin(path, { sessionKind: 'password' }),
      allowed: false,
    },
    {
      label: `admin ${path} con una sessione enrollment`,
      input: onAdmin(path, { sessionKind: 'enrollment' }),
      allowed: true,
    },
    {
      label: `admin ${path} con una sessione passkey di un amministratore`,
      input: onAdmin(path, { sessionKind: 'passkey', isPlatformAdmin: true }),
      allowed: true,
    },
  ]),
  ...ADMIN_ONLY.flatMap((path) => [
    { label: `admin ${path} senza sessione`, input: onAdmin(path), allowed: false },
    {
      label: `admin ${path} con una sessione passkey di un non amministratore`,
      input: onAdmin(path, { sessionKind: 'passkey' }),
      allowed: false,
    },
    {
      label: `admin ${path} con una sessione di un amministratore`,
      input: onAdmin(path, { sessionKind: 'passkey', isPlatformAdmin: true }),
      allowed: true,
    },
  ]),
  // verify-totp e verify-backup-code: senza sessione sono il login, per chiunque; con una sessione verify-totp è
  // l'aggiunta del TOTP, su admin solo per gli amministratori.
  { label: 'admin /two-factor/verify-totp senza sessione', input: onAdmin('/two-factor/verify-totp'), allowed: true },
  {
    label: 'admin /two-factor/verify-backup-code senza sessione',
    input: onAdmin('/two-factor/verify-backup-code'),
    allowed: true,
  },
  {
    label: 'admin /two-factor/verify-totp con una sessione password di un non amministratore',
    input: onAdmin('/two-factor/verify-totp', { sessionKind: 'password' }),
    allowed: false,
  },
  {
    label: 'admin /two-factor/verify-backup-code con una sessione password di un non amministratore',
    input: onAdmin('/two-factor/verify-backup-code', { sessionKind: 'password' }),
    allowed: false,
  },
  {
    label: 'admin /two-factor/verify-totp con una sessione di un amministratore',
    input: onAdmin('/two-factor/verify-totp', { sessionKind: 'passkey', isPlatformAdmin: true }),
    allowed: true,
  },
];

describe('isEndpointAllowed', () => {
  it.each(CASES)('ACC-008 NEG-010: $label → consentito: $allowed', ({ input, allowed }) => {
    expect(isEndpointAllowed(input)).toBe(allowed);
  });

  it('ACC-008: /two-factor/get-totp-uri risponde 404 su entrambi gli host, con qualunque sessione', () => {
    for (const host of ['app', 'admin'] as const) {
      for (const sessionKind of [null, 'password', 'password_totp', 'passkey', 'enrollment']) {
        for (const isPlatformAdmin of [false, true]) {
          const input = { host, path: '/two-factor/get-totp-uri', sessionKind, isPlatformAdmin };
          expect(isEndpointAllowed(input), JSON.stringify(input)).toBe(false);
        }
      }
    }
  });

  it('ACC-003 NEG-010: /two-factor/verify-backup-code risponde senza sessione su entrambi gli host e 404 con qualunque sessione, anche di un amministratore', () => {
    for (const host of ['app', 'admin'] as const) {
      const login = { host, path: '/two-factor/verify-backup-code', sessionKind: null, isPlatformAdmin: false };
      expect(isEndpointAllowed(login), JSON.stringify(login)).toBe(true);
      for (const sessionKind of ['password', 'password_totp', 'passkey', 'enrollment']) {
        for (const isPlatformAdmin of [false, true]) {
          const input = { host, path: '/two-factor/verify-backup-code', sessionKind, isPlatformAdmin };
          expect(isEndpointAllowed(input), JSON.stringify(input)).toBe(false);
        }
      }
    }
  });

  it('NEG-010: un percorso che inizia come uno consentito ma continua non è consentito (confronto per percorso intero)', () => {
    for (const path of ['/get-session/extra', '/sign-out-all', '/two-factor/enable/x', '/change-password2']) {
      expect(isEndpointAllowed(onApp(path, { sessionKind: 'passkey' })), path).toBe(false);
    }
  });
});

describe('authHostKind', () => {
  it('NEG-010: con un dominio vero riconosce app e admin, senza distinzione di maiuscole, e nessun altro host', () => {
    expect(authHostKind('app.esempio.it', 'esempio.it')).toBe('app');
    expect(authHostKind('ADMIN.Esempio.IT', 'esempio.it')).toBe('admin');
    for (const host of ['negozio-a.esempio.it', 'esempio.it', 'app.esempio.it.evil.it', 'app.localhost:3000', '']) {
      expect(authHostKind(host, 'esempio.it'), host).toBeNull();
    }
  });

  it('NEG-010: con PUBLIC_BASE_DOMAIN=localhost riconosce le varianti con la porta 3000', () => {
    expect(authHostKind('app.localhost:3000', 'localhost')).toBe('app');
    expect(authHostKind('admin.localhost:3000', 'localhost')).toBe('admin');
    for (const host of ['app.localhost', 'negozio-a.localhost:3000', 'localhost:3000', 'app.localhost:3001']) {
      expect(authHostKind(host, 'localhost'), host).toBeNull();
    }
  });
});

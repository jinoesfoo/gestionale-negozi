// Elenco consentito degli endpoint di Better Auth per host (03 §Better Auth, «Elenco consentito per host»; ACC-T03).
// Funzione pura, usata dall'hook di sessionPolicy prima di ogni endpoint, dopo il controllo di originHost: un endpoint
// non consentito su quell'host risponde 404, come una route inesistente. Il confronto è per percorso intero; i percorsi
// con `*` della specifica (`/sign-in/*`, `invites/*`, `factor-enroll/*`) valgono per un solo segmento; dei `/passkey/*`
// su app rispondono solo i sei nominati (login, registrazione, elenco e rimozione: non `/passkey/update-passkey`, 03,
// riga di ACC-T03, nota (p) della sesta revisione). `/two-factor/verify-backup-code` risponde solo senza sessione, su
// entrambi gli host: con una sessione, anche scaduta (l'elenco viene prima del controllo della durata), Better Auth
// consumerebbe il codice fuori dal login (nota (r) della sesta revisione). Su admin alcuni endpoint dipendono dalla
// sessione: la registrazione della passkey per sessioni enrollment o di amministratori della piattaforma; le modifiche
// dei fattori e verify-totp con una sessione solo per amministratori; verify-totp senza sessione (login) per chiunque.

export type AuthHostKind = 'app' | 'admin';

/** La porta del server di sviluppo e di quello degli e2e (PUBLIC_BASE_DOMAIN=localhost). */
export const LOCAL_PORT = 3000;

export interface LoginHosts {
  app: string;
  admin: string;
  protocol: 'http' | 'https';
}

/** I due host di login del dominio: con localhost le varianti http con la porta 3000, altrimenti https. */
export function loginHosts(publicBaseDomain: string): LoginHosts {
  const domain = publicBaseDomain.toLowerCase();
  if (domain === 'localhost') {
    return { app: `app.localhost:${LOCAL_PORT}`, admin: `admin.localhost:${LOCAL_PORT}`, protocol: 'http' };
  }
  return { app: `app.${domain}`, admin: `admin.${domain}`, protocol: 'https' };
}

/** 'app' o 'admin' per gli host di login del dominio, altrimenti null. */
export function authHostKind(host: string, publicBaseDomain: string): AuthHostKind | null {
  const value = host.toLowerCase();
  const hosts = loginHosts(publicBaseDomain);
  if (value === hosts.app) return 'app';
  if (value === hosts.admin) return 'admin';
  return null;
}

export interface EndpointAccessInput {
  host: AuthHostKind;
  /** Il percorso dell'endpoint, senza /api/auth. */
  path: string;
  /** Il `kind` della sessione presente, o null senza sessione. */
  sessionKind: string | null;
  isPlatformAdmin: boolean;
}

/** Un solo segmento dopo il prefisso dato. */
const oneSegment = (prefix: string) => new RegExp(`^/${prefix}/[^/]+$`);

const SIGN_IN = oneSegment('sign-in');

/** Il login con un codice di recupero: su entrambi gli host, solo senza sessione. */
const BACKUP_CODE_LOGIN = '/two-factor/verify-backup-code';

const APP_EXACT = new Set([
  '/get-session',
  '/sign-out',
  '/list-sessions',
  '/revoke-session',
  '/revoke-sessions',
  '/revoke-other-sessions',
  '/change-password',
  '/request-password-reset',
  '/reset-password',
  '/passkey/generate-authenticate-options',
  '/passkey/verify-authentication',
  '/passkey/generate-register-options',
  '/passkey/verify-registration',
  '/passkey/list-user-passkeys',
  '/passkey/delete-passkey',
  '/two-factor/enable',
  '/two-factor/verify-totp',
  '/two-factor/disable',
  '/two-factor/generate-backup-codes',
]);

const APP_PATTERNS = [SIGN_IN, oneSegment('invites'), oneSegment('factor-enroll')];

const ADMIN_ALWAYS = new Set([
  '/get-session',
  '/sign-out',
  '/passkey/generate-authenticate-options',
  '/passkey/verify-authentication',
  '/admin-enrollment/start',
]);

/** Su admin, il login con il TOTP senza sessione; con una sessione (aggiunta del TOTP), solo per gli amministratori. */
const ADMIN_TOTP = '/two-factor/verify-totp';

/** Su admin, la registrazione della passkey: sessione enrollment o di un amministratore. */
const ADMIN_REGISTRATION = new Set(['/passkey/generate-register-options', '/passkey/verify-registration']);

/** Su admin, le modifiche dei fattori: solo amministratori con una sessione. */
const ADMIN_ONLY = new Set([
  '/passkey/delete-passkey',
  '/two-factor/enable',
  '/two-factor/disable',
  '/two-factor/generate-backup-codes',
]);

/** Vero se l'endpoint risponde su quell'host, per quella sessione. */
export function isEndpointAllowed({ host, path, sessionKind, isPlatformAdmin }: EndpointAccessInput): boolean {
  const hasSession = sessionKind !== null;
  if (path === BACKUP_CODE_LOGIN) return !hasSession;
  if (host === 'app') return APP_EXACT.has(path) || APP_PATTERNS.some((pattern) => pattern.test(path));
  const admin = hasSession && isPlatformAdmin;
  if (ADMIN_ALWAYS.has(path) || SIGN_IN.test(path)) return true;
  if (path === ADMIN_TOTP) return !hasSession || admin;
  if (ADMIN_REGISTRATION.has(path)) return sessionKind === 'enrollment' || admin;
  if (ADMIN_ONLY.has(path)) return admin;
  return false;
}

// requireAdmin e resolveAdminAccess sul database vero (07 §Area e accesso, ADM-001, ADM-002, ADM-011; 03 ACC-003,
// ACC-007, §requireShopAccess per l'ordine dei passi; ADM-T01, nota (7) del piano), sul modello di shop-access.test.ts.
// Le prove passano da tre porte:
// - resolveAdminAccess(headers), con Headers espliciti: { ok: true, ctx } (ctx.userId) oppure { ok: false, denial } con
//   denial fra not_found, expired e passkey_required;
// - una route di prova, funzione async scritta qui e mai sotto src/app/, nella forma che il test di architettura impone
//   alle route di x-admin (`const access = await requireAdmin(request); if (access instanceof Response) return
//   access;`): not_found ed expired 404 NOT_FOUND, passkey_required 403 PASSKEY_REQUIRED, altrimenti 200 con l'utente;
// - una pagina di prova, funzione async che chiama requireAdmin() con gli header di next/headers, sostituito con
//   vi.mock (AsyncLocalStorage del test); next/navigation è quello vero, con __NEXT_EXPERIMENTAL_AUTH_INTERRUPTS
//   impostata: notFound() → 404, redirect('/accedi') → 307, forbidden() → 403.
// Passi: (1) host admin, altrimenti 404; (2) sessione presente e nata su admin (una sessione di app copiata qui vale
// come assente, e non si revoca né si aggiorna), altrimenti 404; (3) ACC-007: sessione scaduta → login (la riga si
// cancella); sessione enrollment → 403; (4) platform_admin_since nulla (non amministratore o nomina revocata) → 404;
// kind diverso da passkey, passkeyId nullo, passkey di un altro utente o mancante, creata non dopo la nomina → 403.
// Le sessioni si aprono con il login con password su admin e si rendono passkey dal proprietario, con passkeyId di una
// passkey scritta dal proprietario (la cerimonia vera è in admin-enrollment.test.ts); il tempo si sposta retrodatando
// le righe (00 §5). In fase test il modulo src/server/auth/admin-access.ts non esiste: il file fallisce al caricamento.

import {
  getAccessFallbackHTTPStatus,
  isHTTPAccessFallbackError,
} from 'next/dist/client/components/http-access-fallback/http-access-fallback';
import { getRedirectStatusCodeFromError, getURLFromRedirectError } from 'next/dist/client/components/redirect';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { requireAdmin, resolveAdminAccess } from '@/server/auth/admin-access';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { changePlatformAdmin, nominateAdmin, setPasskeyCreatedAt } from '../../fixtures/admin';
import { ADMIN_HOST, APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  activateTotp,
  bodyOf,
  call,
  changeSession,
  deleteQueuedEmails,
  insertPasskey,
  sessionOf,
  signIn,
  signInWithTotp,
} from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';

const requestStore = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  return new AsyncLocalStorage<Headers>();
});

vi.mock('next/headers', () => ({
  headers: async () => {
    const current = requestStore.getStore();
    if (current === undefined) throw new Error('headers() fuori dalla richiesta di prova');
    return current;
  },
}));

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];

const HOUR_SECONDS = 3600;
/** ACC-007: senza «ricordami» la sessione vale 12 ore dal login. */
const EXPIRED_SECONDS = 12 * HOUR_SECONDS + 60;

beforeAll(() => {
  vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

interface AdminSession {
  user: TestUser;
  cookie: string;
  passkeyId: string;
}

/**
 * Un amministratore nominato un'ora fa con una sessione su admin senza «ricordami», resa passkey dal proprietario con
 * una passkey creata adesso, cioè dopo la nomina.
 */
async function adminWithPasskeySession(label: string): Promise<AdminSession> {
  const user = await newUser(label);
  await nominateAdmin(owner(), user.id, { createdSecondsAgo: HOUR_SECONDS });
  const passkey = await insertPasskey(owner(), user.id, 'Passkey del pannello');
  const { cookie } = await signIn(user, { host: ADMIN_HOST, rememberMe: false });
  await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 0, passkeyId: passkey.id });
  return { user, cookie, passkeyId: passkey.id };
}

function requestHeaders(cookie?: string, host: string = ADMIN_HOST): Headers {
  const headers = new Headers({ host });
  if (cookie !== undefined) headers.set('cookie', cookie);
  return headers;
}

const resolve = (cookie?: string, host?: string) => resolveAdminAccess(requestHeaders(cookie, host));

/** La route di prova, nella forma delle route di x-admin. */
async function testRoute(request: Request): Promise<Response> {
  const access = await requireAdmin(request);
  if (access instanceof Response) return access;
  return Response.json({ ok: true, userId: access.userId });
}

async function routeOutcome(cookie?: string, host: string = ADMIN_HOST) {
  const request = new Request(`http://${host}/api/prova`, { headers: requestHeaders(cookie, host) });
  const response = await testRoute(request);
  return { status: response.status, body: await bodyOf(response) };
}

/** La pagina di prova: restituisce l'utente di requireAdmin(). */
async function testPage(): Promise<string> {
  const access = await requireAdmin();
  return access.userId;
}

type PageOutcome =
  { kind: 'ok'; userId: string } | { kind: 'redirect'; url: string; status: number } | { kind: 'http'; status: number };

async function pageOutcome(cookie?: string, host: string = ADMIN_HOST): Promise<PageOutcome> {
  try {
    const userId = await requestStore.run(requestHeaders(cookie, host), () => testPage());
    return { kind: 'ok', userId };
  } catch (error) {
    if (isRedirectError(error)) {
      return { kind: 'redirect', url: getURLFromRedirectError(error), status: getRedirectStatusCodeFromError(error) };
    }
    if (isHTTPAccessFallbackError(error)) return { kind: 'http', status: getAccessFallbackHTTPStatus(error) };
    throw error;
  }
}

const PAGE_NOT_FOUND: PageOutcome = { kind: 'http', status: 404 };
const PAGE_FORBIDDEN: PageOutcome = { kind: 'http', status: 403 };
const refused = (status: number, code: string) => ({ status, body: { code, message: expect.stringMatching(/\S/) } });
const ROUTE_NOT_FOUND = refused(404, 'NOT_FOUND');
const ROUTE_PASSKEY_REQUIRED = refused(403, 'PASSKEY_REQUIRED');
const denied = (denial: string) => ({ ok: false, denial });

/** Le tre porte con lo stesso esito: not_found, passkey_required o expired. */
async function expectDenied(cookie: string | undefined, denial: 'not_found' | 'passkey_required', host?: string) {
  expect(await resolve(cookie, host)).toEqual(denied(denial));
  expect(await pageOutcome(cookie, host)).toEqual(denial === 'not_found' ? PAGE_NOT_FOUND : PAGE_FORBIDDEN);
  expect(await routeOutcome(cookie, host)).toEqual(denial === 'not_found' ? ROUTE_NOT_FOUND : ROUTE_PASSKEY_REQUIRED);
}

describe('ADM-001: amministratore con la passkey', () => {
  it('ADM-001 ADM-011: una sessione passkey su admin, con una passkey creata dopo la nomina, entra: resolveAdminAccess, pagina e route', async () => {
    const { user, cookie } = await adminWithPasskeySession('entra');
    expect(await resolve(cookie)).toMatchObject({ ok: true, ctx: { userId: user.id } });
    expect(await pageOutcome(cookie)).toEqual({ kind: 'ok', userId: user.id });
    expect(await routeOutcome(cookie)).toEqual({ status: 200, body: { ok: true, userId: user.id } });
  });

  it('ADM-001: un amministratore entrato su admin con password e TOTP riceve 403 PASSKEY_REQUIRED', async () => {
    const user = await newUser('password-totp');
    const { secret } = await activateTotp(owner(), user);
    await nominateAdmin(owner(), user.id, { createdSecondsAgo: HOUR_SECONDS });
    const { cookie } = await signInWithTotp(user, secret, { host: ADMIN_HOST, rememberMe: false });
    expect((await sessionOf(owner(), cookie))?.kind).toBe('password_totp');
    await expectDenied(cookie, 'passkey_required');
  });

  it('ADM-001: un amministratore entrato su admin con la sola password riceve 403 PASSKEY_REQUIRED', async () => {
    const user = await newUser('solo-password');
    await nominateAdmin(owner(), user.id, { createdSecondsAgo: HOUR_SECONDS });
    const { cookie } = await signIn(user, { host: ADMIN_HOST, rememberMe: false });
    await expectDenied(cookie, 'passkey_required');
  });

  it('ADM-011: una sessione passkey la cui passkey è stata creata prima della nomina riceve 403 PASSKEY_REQUIRED', async () => {
    const { cookie, passkeyId } = await adminWithPasskeySession('passkey-vecchia');
    await setPasskeyCreatedAt(owner(), passkeyId, 2 * HOUR_SECONDS);
    await expectDenied(cookie, 'passkey_required');
  });

  it('ADM-011: una sessione passkey con passkeyId nullo, scritta dal test, riceve 403 PASSKEY_REQUIRED', async () => {
    const { cookie } = await adminWithPasskeySession('passkey-nulla');
    await changeSession(owner(), cookie, { passkeyId: null });
    await expectDenied(cookie, 'passkey_required');
  });

  it('ADM-011: una sessione passkey con passkeyId di una passkey di un altro utente, creata dopo la nomina, riceve 403 PASSKEY_REQUIRED', async () => {
    const { cookie } = await adminWithPasskeySession('passkey-altrui');
    const other = await newUser('altro-utente');
    const foreign = await insertPasskey(owner(), other.id, 'Passkey di un altro');
    await changeSession(owner(), cookie, { passkeyId: foreign.id });
    await expectDenied(cookie, 'passkey_required');
  });

  it('ADM-011: una sessione passkey la cui passkey è stata cancellata riceve 403 PASSKEY_REQUIRED', async () => {
    const { cookie, passkeyId } = await adminWithPasskeySession('passkey-cancellata');
    await owner().query('DELETE FROM public."passkey" WHERE "id" = $1', [passkeyId]);
    await expectDenied(cookie, 'passkey_required');
  });

  it('ADM-011: una sessione enrollment riceve 403 PASSKEY_REQUIRED', async () => {
    const { cookie } = await adminWithPasskeySession('enrollment');
    await changeSession(owner(), cookie, { kind: 'enrollment', passkeyId: null });
    await expectDenied(cookie, 'passkey_required');
  });
});

describe('ADM-002: chi non è amministratore non vede il pannello', () => {
  it('ADM-002: un utente non amministratore con una sessione passkey su admin riceve 404', async () => {
    const user = await newUser('non-admin');
    const passkey = await insertPasskey(owner(), user.id);
    const { cookie } = await signIn(user, { host: ADMIN_HOST, rememberMe: false });
    await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 0, passkeyId: passkey.id });
    await expectDenied(cookie, 'not_found');
  });

  it('ADM-002: senza sessione e con un cookie che non corrisponde a nessuna sessione la risposta è 404', async () => {
    await expectDenied(undefined, 'not_found');
    await expectDenied('__Host-ba.session_token=inesistente.firma', 'not_found');
  });

  it('ADM-001 ADM-002: con la nomina revocata (active = false) la sessione passkey riceve 404', async () => {
    const { user, cookie } = await adminWithPasskeySession('revocato');
    await changePlatformAdmin(owner(), user.id, { active: false });
    await expectDenied(cookie, 'not_found');
  });

  it('ADM-002: la sessione passkey di un amministratore presentata con l’host di app riceve 404 e la sua riga non cambia', async () => {
    const { cookie } = await adminWithPasskeySession('host-app');
    const before = await sessionOf(owner(), cookie);
    await expectDenied(cookie, 'not_found', APP_HOST);
    expect(await sessionOf(owner(), cookie)).toEqual(before);
  });

  it('ADM-002 ADM-011: una sessione passkey nata su app (amministratore che è anche titolare), con il cookie copiato su admin, riceve 404 e la sua riga non cambia', async () => {
    const user = await newUser('copiata');
    await nominateAdmin(owner(), user.id, { createdSecondsAgo: HOUR_SECONDS });
    const passkey = await insertPasskey(owner(), user.id);
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 0, passkeyId: passkey.id });
    const before = await sessionOf(owner(), cookie);
    expect(before?.originHost).toBe(APP_HOST);
    await expectDenied(cookie, 'not_found');
    expect(await sessionOf(owner(), cookie)).toEqual(before);
  });
});

describe('ACC-007 sull’host del pannello', () => {
  it('ACC-007: una sessione passkey senza «ricordami» con il login di 12 ore e 1 minuto fa manda la pagina a /accedi e la riga si cancella', async () => {
    const { cookie } = await adminWithPasskeySession('scaduta-pagina');
    await changeSession(owner(), cookie, { authenticatedSecondsAgo: EXPIRED_SECONDS });
    expect(await pageOutcome(cookie)).toEqual({ kind: 'redirect', url: '/accedi', status: 307 });
    expect(await sessionOf(owner(), cookie)).toBeUndefined();
  });

  it('ACC-007: la stessa sessione scaduta in resolveAdminAccess è expired, e la route risponde 404', async () => {
    const first = await adminWithPasskeySession('scaduta-resolve');
    await changeSession(owner(), first.cookie, { authenticatedSecondsAgo: EXPIRED_SECONDS });
    expect(await resolve(first.cookie)).toEqual(denied('expired'));
    expect(await sessionOf(owner(), first.cookie)).toBeUndefined();

    const second = await adminWithPasskeySession('scaduta-route');
    await changeSession(owner(), second.cookie, { authenticatedSecondsAgo: EXPIRED_SECONDS });
    expect(await routeOutcome(second.cookie)).toEqual(ROUTE_NOT_FOUND);
    expect(await sessionOf(owner(), second.cookie)).toBeUndefined();
  });

  it('ACC-007: una sessione passkey senza «ricordami» con il login di 11 ore fa entra ancora', async () => {
    const { user, cookie } = await adminWithPasskeySession('quasi-scaduta');
    await changeSession(owner(), cookie, { authenticatedSecondsAgo: 11 * HOUR_SECONDS });
    expect(await pageOutcome(cookie)).toEqual({ kind: 'ok', userId: user.id });
  });

  it('ADM-002 ACC-007: una sessione di app scaduta presentata su admin vale come assente (404): non si revoca né si aggiorna', async () => {
    const user = await newUser('app-scaduta');
    await nominateAdmin(owner(), user.id, { createdSecondsAgo: HOUR_SECONDS });
    const { cookie } = await signIn(user, { rememberMe: false });
    await changeSession(owner(), cookie, {
      authenticatedSecondsAgo: EXPIRED_SECONDS,
      lastActivitySecondsAgo: EXPIRED_SECONDS,
    });
    const before = await sessionOf(owner(), cookie);
    await expectDenied(cookie, 'not_found');
    expect(await sessionOf(owner(), cookie), 'la riga resta com’era').toEqual(before);
  });
});

describe('«Esci» sull’host del pannello', () => {
  it('ADM-001: /sign-out su admin cancella la riga della sessione; poi la pagina risponde 404 e il cookie di prima non entra più', async () => {
    const { cookie } = await adminWithPasskeySession('esci');
    const response = await call('/sign-out', { host: ADMIN_HOST, cookie, body: {} });
    expect(response.status).toBe(200);
    expect(await sessionOf(owner(), cookie)).toBeUndefined();
    expect(await pageOutcome(cookie)).toEqual(PAGE_NOT_FOUND);
    expect(await routeOutcome(cookie)).toEqual(ROUTE_NOT_FOUND);
    const again = await call('/get-session', { host: ADMIN_HOST, cookie, method: 'GET' });
    expect(again.status).toBe(200);
    expect(await bodyOf(again)).toBeNull();
  });
});

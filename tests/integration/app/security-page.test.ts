import { afterAll, describe, expect, it } from 'vitest';
import { securityPageState } from '@/server/auth/account';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { ADMIN_HOST, APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import {
  activateTotp,
  changeSession,
  deleteLoginFailures,
  deleteQueuedEmails,
  deleteRateLimitRows,
  insertPasskey,
  makePlatformAdmin,
  passkeysOf,
  sessionsOf,
  sessionTokenOf,
  setRecoveryPhone,
  signIn,
  testIp,
} from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';

// Lo stato della pagina /sicurezza (03 ACC-006, r. 34-35, e ACC-008; ACC-T04b, note (3), (5), (6) e (12) del piano),
// calcolato da securityPageState sugli header della richiesta, come fa la pagina (componente server), con Headers
// espliciti come in activation.test.ts. Senza una sessione valida (nessun cookie, sessione nata su admin, sessione
// scaduta per ACC-007) lo stato è null e la pagina rimanda al login. Lo stato è costruito campo per campo e arriva così
// com'è al componente client: sessioni { id, current, device, place, startedAt, lastActivityAt, ip }, prima la corrente
// e poi le altre per ultima attività decrescente (nel test un ordine diverso da quello di nascita delle righe), con il
// dispositivo «<browser> su <sistema>» dallo user-agent della sessione, il luogo 'admin' per le sessioni nate su
// admin, inizio (authenticatedAt, che in una sessione precede di due ore la nascita della riga) e ultima attività in
// ISO e l'IP della sessione, senza le sessioni scadute per ACC-007 (l'elenco è quello filtrato di list-sessions);
// passkey { id, name, createdAt }; totpEnabled; phone, mascherato ('+', sette '•' e le ultime 4 cifre) o null;
// isPlatformAdmin; needsFirstFactor (nessuna passkey e TOTP spento: la pagina propone /attiva-accesso); lo stato dei
// pulsanti: per «Rimuovi» prima l'ultimo fattore (LAST_FACTOR se passkey + TOTP attivo ≤ 1, qualunque sia la
// sessione), poi la regola della sessione di checkFactorChange; le aggiunte con checkFactorChange; il cambio del numero
// con checkRecoveryPhoneChange (sessione passkey o password_totp di meno di 5 minuti; per gli amministratori della
// piattaforma solo passkey). Nello stato niente token, niente numero intero, niente publicKey né credentialID. Il tempo
// si sposta retrodatando le righe con il proprietario (00 §5). Il file importa src/server/auth/account.ts, che nasce in
// fase codice: finché manca, fallisce al caricamento.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const usedIps: string[] = [];

const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FIREFOX_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
/** L'IP del browser che apre la pagina (x-forwarded-for): non è l'IP delle sessioni elencate. */
const PAGE_IP = '198.51.100.7';
const PHONE = '+393331234567';
/** Il numero mascherato: '+', sette '•' (U+2022) e le ultime 4 cifre. */
const MASKED_PHONE = `+${'•'.repeat(7)}4567`;
const MINUTE_SECONDS = 60;
const HOUR_SECONDS = 60 * MINUTE_SECONDS;

const ALLOWED = { allowed: true };
const LAST_FACTOR = { allowed: false, code: 'LAST_FACTOR' };
const RECENT_AUTH = { allowed: false, code: 'RECENT_STRONG_AUTH_REQUIRED' };
const CONFIRMATION = { allowed: false, code: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED' };

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  return user;
}

afterAll(async () => {
  const emails = createdUsers.map((user) => user.email);
  await deleteQueuedEmails(emails);
  await deleteLoginFailures(emails);
  for (const ip of usedIps) await deleteRateLimitRows(ip);
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

/** Un IP non esente nuovo, con le sue righe di rateLimit cancellate prima dell'uso e alla fine. */
async function freshIp(): Promise<string> {
  const ip = testIp();
  usedIps.push(ip);
  await deleteRateLimitRows(ip);
  return ip;
}

/** Gli header della richiesta della pagina su app: Host, user-agent, x-forwarded-for e, se c'è, il cookie. */
function pageHeaders(cookie?: string): Headers {
  const headers = new Headers({ host: APP_HOST, 'user-agent': CHROME_WINDOWS, 'x-forwarded-for': PAGE_IP });
  if (cookie !== undefined) headers.set('cookie', cookie);
  return headers;
}

/** Lo stato della pagina per il cookie dato. */
const stateFor = (cookie?: string) => securityPageState(pageHeaders(cookie));

interface PageSessionRow {
  id: string;
  ipAddress: string | null;
  authenticatedAt: Date;
  lastActivityAt: Date;
}

/** I campi della riga di session del cookie che la pagina mostra, letti con il proprietario. */
async function pageRowOf(cookie: string): Promise<PageSessionRow> {
  const result = await owner().query<PageSessionRow>(
    `SELECT "id", "ipAddress", "authenticatedAt", "lastActivityAt" FROM public."session" WHERE "token" = $1`,
    [sessionTokenOf(cookie)],
  );
  expect(result.rows, 'riga della sessione').toHaveLength(1);
  return result.rows[0]!;
}

/** La sessione come la deve mostrare lo stato della pagina. */
function shown(row: PageSessionRow, view: { current: boolean; device: string; place: 'app' | 'admin' }) {
  return {
    id: row.id,
    current: view.current,
    device: view.device,
    place: view.place,
    startedAt: row.authenticatedAt.toISOString(),
    lastActivityAt: row.lastActivityAt.toISOString(),
    ip: row.ipAddress === null || row.ipAddress === '' ? null : row.ipAddress,
  };
}

/** Un utente con le passkey date e una sessione del metodo dato, con l'accesso di tanti secondi prima. */
async function userWithSession(
  label: string,
  setup: { passkeys: number; kind: 'password' | 'passkey' | 'password_totp'; authenticatedSecondsAgo: number },
): Promise<{ user: TestUser; cookie: string }> {
  const user = await newUser(label);
  for (let index = 0; index < setup.passkeys; index += 1) {
    await insertPasskey(owner(), user.id, `Passkey ${index + 1}`);
  }
  const { cookie } = await signIn(user);
  await changeSession(owner(), cookie, {
    kind: setup.kind,
    authenticatedSecondsAgo: setup.authenticatedSecondsAgo,
  });
  return { user, cookie };
}

describe('stato della pagina /sicurezza', () => {
  it('ACC-006: senza sessione, con il cookie di una sessione nata su admin o con una sessione scaduta per ACC-007 lo stato è null', async () => {
    expect(await stateFor(), 'senza cookie').toBeNull();
    const user = await newUser('pagina-senza-sessione');
    const panel = await signIn(user, { host: ADMIN_HOST });
    expect(await stateFor(panel.cookie), 'sessione nata su admin').toBeNull();
    const expired = await signIn(user, { rememberMe: false });
    await changeSession(owner(), expired.cookie, { rememberMe: false, authenticatedSecondsAgo: 13 * HOUR_SECONDS });
    expect(await stateFor(expired.cookie), 'sessione scaduta per ACC-007').toBeNull();
  });

  it('ACC-006: la sessione corrente è la prima anche quando un’altra ha l’ultima attività più recente; le altre seguono per ultima attività decrescente, diversa dall’ordine di nascita delle righe, ciascuna con dispositivo, luogo, inizio (authenticatedAt, non la nascita della riga), ultima attività e IP della sessione; una sessione scaduta per ACC-007 non c’è', async () => {
    const user = await newUser('pagina-sessioni');
    const ip = await freshIp();
    const current = await signIn(user, { userAgent: CHROME_WINDOWS });
    const older = await signIn(user);
    const panel = await signIn(user, { host: ADMIN_HOST, userAgent: CHROME_WINDOWS });
    const recent = await signIn(user, { userAgent: FIREFOX_LINUX, ip });
    const stale = await signIn(user, { rememberMe: false, userAgent: CHROME_WINDOWS });
    // L'hook prima di ogni endpoint aggiorna lastActivityAt della sessione corrente quando ha più di un minuto
    // (ACC-007): con 20 secondi resta com'è, più vecchia dell'ultima attività dell'altra sessione, adesso.
    // Le altre nascono nell'ordine older, panel, recent; l'ultima attività le mette nell'ordine recent, older, panel,
    // che non coincide né con quello di nascita (createdAt, expiresAt), né con il suo inverso, né con quello degli
    // UPDATE qui sotto. L'accesso di older risale a due ore prima della nascita della riga, come in una sessione
    // ruotata da /change-password (con «ricordami», il predefinito di signIn, resta valida per ACC-007): l'inizio,
    // authenticatedAt, si distingue da createdAt senza dipendere dai millisecondi.
    await changeSession(owner(), current.cookie, { lastActivitySecondsAgo: 20 });
    await changeSession(owner(), recent.cookie, { lastActivitySecondsAgo: 0 });
    await changeSession(owner(), panel.cookie, { lastActivitySecondsAgo: 10 * MINUTE_SECONDS });
    await changeSession(owner(), older.cookie, {
      lastActivitySecondsAgo: 2 * MINUTE_SECONDS,
      authenticatedSecondsAgo: 2 * HOUR_SECONDS,
    });
    await changeSession(owner(), stale.cookie, { rememberMe: false, authenticatedSecondsAgo: 13 * HOUR_SECONDS });

    const state = await stateFor(current.cookie);
    expect(state, 'lo stato della pagina').not.toBeNull();
    // Le righe si leggono dopo: se l'hook avesse aggiornato l'ultima attività della corrente, lo stato la mostra così.
    const currentRow = await pageRowOf(current.cookie);
    const recentRow = await pageRowOf(recent.cookie);
    expect(recentRow.ipAddress, 'preparativi: l’altra sessione ha l’IP del suo login').not.toBe(currentRow.ipAddress);
    expect(state!.sessions).toEqual([
      shown(currentRow, { current: true, device: 'Chrome su Windows', place: 'app' }),
      shown(recentRow, { current: false, device: 'Firefox su Linux', place: 'app' }),
      shown(await pageRowOf(older.cookie), { current: false, device: 'dispositivo sconosciuto', place: 'app' }),
      shown(await pageRowOf(panel.cookie), { current: false, device: 'Chrome su Windows', place: 'admin' }),
    ]);
  });

  it('ACC-006: le passkey dell’utente sono elencate con id, nome e data di creazione, e nient’altro', async () => {
    const user = await newUser('pagina-passkey');
    await insertPasskey(owner(), user.id, 'Chrome su Windows');
    await insertPasskey(owner(), user.id, 'Safari su Mac OS');
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 30 });

    const state = await stateFor(cookie);
    expect(state, 'lo stato della pagina').not.toBeNull();
    const expected = (await passkeysOf(owner(), user.id)).map((row) => ({
      id: row.id,
      name: row.name,
      createdAt: row.createdAt.toISOString(),
    }));
    expect(state!.passkeys, 'le due passkey').toHaveLength(2);
    expect(state!.passkeys).toEqual(expect.arrayContaining(expected));
    expect(state).toMatchObject({ totpEnabled: false, phone: null, isPlatformAdmin: false, needsFirstFactor: false });
  });
});

describe('pulsanti dei metodi di accesso e del numero di recupero', () => {
  it('ACC-006 ACC-008: con una sola passkey il «Rimuovi» spiega l’ultimo fattore (LAST_FACTOR) prima della regola della sessione, sia da una sessione passkey di 10 minuti sia da una sessione password; gli altri pulsanti chiedono un accesso recente', async () => {
    const user = await newUser('pagina-ultimo-fattore');
    await insertPasskey(owner(), user.id);
    const passkeySession = await signIn(user);
    await changeSession(owner(), passkeySession.cookie, {
      kind: 'passkey',
      authenticatedSecondsAgo: 10 * MINUTE_SECONDS,
    });
    const passwordSession = await signIn(user);

    for (const [label, cookie] of [
      ['sessione passkey di 10 minuti', passkeySession.cookie],
      ['sessione password', passwordSession.cookie],
    ] as const) {
      const state = await stateFor(cookie);
      expect(state, label).not.toBeNull();
      expect(state!.buttons, label).toEqual({
        addPasskey: RECENT_AUTH,
        addTotp: RECENT_AUTH,
        removePasskey: LAST_FACTOR,
        removeTotp: LAST_FACTOR,
        changePhone: RECENT_AUTH,
      });
      expect(state!.needsFirstFactor, label).toBe(false);
    }
  });

  it('ACC-006 ACC-008: con due passkey, da una sessione passkey di 10 minuti ogni pulsante chiede un accesso recente (RECENT_STRONG_AUTH_REQUIRED); da una sessione passkey recente sono tutti permessi, compreso il cambio del numero', async () => {
    const old = await userWithSession('pagina-due-passkey-vecchia', {
      passkeys: 2,
      kind: 'passkey',
      authenticatedSecondsAgo: 10 * MINUTE_SECONDS,
    });
    const oldState = await stateFor(old.cookie);
    expect(oldState, 'sessione passkey di 10 minuti').not.toBeNull();
    expect(oldState!.buttons, 'sessione passkey di 10 minuti').toEqual({
      addPasskey: RECENT_AUTH,
      addTotp: RECENT_AUTH,
      removePasskey: RECENT_AUTH,
      removeTotp: RECENT_AUTH,
      changePhone: RECENT_AUTH,
    });

    const fresh = await userWithSession('pagina-due-passkey-recente', {
      passkeys: 2,
      kind: 'passkey',
      authenticatedSecondsAgo: 30,
    });
    const freshState = await stateFor(fresh.cookie);
    expect(freshState, 'sessione passkey recente').not.toBeNull();
    expect(freshState!.buttons, 'sessione passkey recente').toEqual({
      addPasskey: ALLOWED,
      addTotp: ALLOWED,
      removePasskey: ALLOWED,
      removeTotp: ALLOWED,
      changePhone: ALLOWED,
    });
  });

  it('ACC-006 ACC-003 ACC-008: una sessione password di un utente senza fattori: needsFirstFactor vero (la pagina propone /attiva-accesso), nessuna passkey, TOTP spento, e i pulsanti non permessi dicono perché', async () => {
    const user = await newUser('pagina-senza-fattori');
    const { cookie } = await signIn(user);

    const state = await stateFor(cookie);
    expect(state, 'lo stato della pagina').not.toBeNull();
    expect(state).toMatchObject({
      passkeys: [],
      totpEnabled: false,
      phone: null,
      isPlatformAdmin: false,
      needsFirstFactor: true,
    });
    expect(state!.buttons).toEqual({
      addPasskey: CONFIRMATION,
      addTotp: CONFIRMATION,
      removePasskey: LAST_FACTOR,
      removeTotp: LAST_FACTOR,
      changePhone: RECENT_AUTH,
    });
  });

  it('ACC-006 ACC-008: un utente con il solo TOTP, da una sessione password_totp recente: totpEnabled vero, needsFirstFactor falso, i due «Rimuovi» spiegano l’ultimo fattore, e le aggiunte e il cambio del numero sono permessi', async () => {
    const user = await newUser('pagina-solo-totp');
    const { cookie } = await activateTotp(owner(), user);

    const state = await stateFor(cookie);
    expect(state, 'lo stato della pagina').not.toBeNull();
    expect(state).toMatchObject({ passkeys: [], totpEnabled: true, needsFirstFactor: false });
    expect(state!.buttons).toEqual({
      addPasskey: ALLOWED,
      addTotp: ALLOWED,
      removePasskey: LAST_FACTOR,
      removeTotp: LAST_FACTOR,
      changePhone: ALLOWED,
    });
  });

  it('ACC-006 ACC-008: per un amministratore della piattaforma isPlatformAdmin è vero; da una sessione password_totp recente il cambio del numero e la rimozione chiedono una passkey (RECENT_STRONG_AUTH_REQUIRED), da una sessione passkey recente sono permessi', async () => {
    const user = await newUser('pagina-amministratore');
    await insertPasskey(owner(), user.id, 'Prima');
    await insertPasskey(owner(), user.id, 'Seconda');
    const totpSession = await signIn(user);
    await changeSession(owner(), totpSession.cookie, { kind: 'password_totp', authenticatedSecondsAgo: 0 });
    const passkeySession = await signIn(user);
    await changeSession(owner(), passkeySession.cookie, { kind: 'passkey', authenticatedSecondsAgo: 30 });
    await makePlatformAdmin(owner(), user.id);

    const viaTotp = await stateFor(totpSession.cookie);
    expect(viaTotp, 'sessione password_totp recente').not.toBeNull();
    expect(viaTotp).toMatchObject({ isPlatformAdmin: true, needsFirstFactor: false });
    expect(viaTotp!.buttons.changePhone, 'cambio del numero da password_totp').toEqual(RECENT_AUTH);
    expect(viaTotp!.buttons.removePasskey, 'rimozione da password_totp').toEqual(RECENT_AUTH);

    const viaPasskey = await stateFor(passkeySession.cookie);
    expect(viaPasskey, 'sessione passkey recente').not.toBeNull();
    expect(viaPasskey).toMatchObject({ isPlatformAdmin: true });
    expect(viaPasskey!.buttons.changePhone, 'cambio del numero da passkey').toEqual(ALLOWED);
    expect(viaPasskey!.buttons.removePasskey, 'rimozione da passkey').toEqual(ALLOWED);
  });
});

describe('dati che lo stato non porta', () => {
  it('ACC-006: con un numero di recupero salvato lo stato lo mostra mascherato (+•••••••4567); lo stato ha solo i campi della pagina, e il suo JSON non contiene le cifre del numero, il campo token né il token di una sessione dell’utente, publicKey né credentialID', async () => {
    const user = await newUser('pagina-numero');
    await insertPasskey(owner(), user.id, 'Prima');
    await insertPasskey(owner(), user.id, 'Seconda');
    await signIn(user, { host: ADMIN_HOST });
    await signIn(user);
    const { cookie } = await signIn(user);
    await changeSession(owner(), cookie, { kind: 'passkey', authenticatedSecondsAgo: 30 });
    await setRecoveryPhone(user.id, PHONE);

    const state = await stateFor(cookie);
    expect(state, 'lo stato della pagina').not.toBeNull();
    expect(state!.phone).toBe(MASKED_PHONE);
    expect(Object.keys(state!).sort(), 'solo i campi della pagina').toEqual(
      ['buttons', 'isPlatformAdmin', 'needsFirstFactor', 'passkeys', 'phone', 'sessions', 'totpEnabled'].sort(),
    );
    expect(state!.sessions, 'le tre sessioni').toHaveLength(3);

    const json = JSON.stringify(state);
    expect(json, 'nessuna cifra intera del numero').not.toContain(PHONE.slice(3));
    // Senza distinguere le maiuscole: nemmeno un campo come sessionToken.
    expect(json.toLowerCase(), 'nessun campo token').not.toContain('token');
    const sessions = await sessionsOf(owner(), user.id);
    expect(sessions, 'preparativi: tre sessioni').toHaveLength(3);
    for (const row of sessions) expect(json, `token della sessione ${row.id}`).not.toContain(row.token);
    expect(json, 'il token della sessione corrente').not.toContain(sessionTokenOf(cookie));
    expect(json.toLowerCase(), 'nessun campo publicKey').not.toContain('publickey');
    expect(json.toLowerCase(), 'nessun campo credentialID').not.toContain('credentialid');
    const keys = await owner().query<{ publicKey: string; credentialID: string }>(
      'SELECT "publicKey", "credentialID" FROM public."passkey" WHERE "userId" = $1',
      [user.id],
    );
    expect(keys.rows, 'preparativi: due passkey').toHaveLength(2);
    for (const row of keys.rows) {
      expect(json, 'la chiave pubblica').not.toContain(row.publicKey);
      expect(json, 'il credentialID').not.toContain(row.credentialID);
    }
  });
});

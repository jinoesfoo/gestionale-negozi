import { randomUUID } from 'node:crypto';
import {
  type APIRequest,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  type Response,
  test,
} from '@playwright/test';
import { createTestUser, deleteTestUsers, type TestUser } from '../fixtures/auth';
import { totpCode } from '../fixtures/totp';
import { closeFixtureShops, fixtureShopId } from './support/fixture-shops';
import { closeJobsPool, deleteQueuedEmails } from './support/jobs-pool';
import { closeOwnerPool, ownerPool } from './support/owner-pool';
import { addVirtualAuthenticator } from './support/webauthn';

// La pagina /sicurezza di app nel browser (03 ACC-003, ACC-006 e ACC-008; r. 18, r. 34, r. 105 e r. 122; ACC-T04b,
// note (5), (6) e (12) del piano). La struttura su cui contano i passi è scritta nella specifica (03, riga di
// ACC-T04b, nota (c) della fase test): dentro <main> tre sezioni, ciascuna una regione con il nome del suo titolo
// («Sessioni attive», «Metodi di accesso», «Numero di recupero»: <section aria-labelledby> con il suo <h2>); ogni
// sessione, ogni passkey e l'app di autenticazione attiva sono voci di elenco (listitem); i pulsanti hanno come nome
// esattamente il loro testo; nessuna azione chiede conferma (Playwright chiuderebbe la finestra annullando l'azione);
// un pulsante disattivato ha la spiegazione in un testo visibile della sua sezione; gli errori delle azioni sono un
// testo visibile della pagina. I testi si cercano dentro la sezione e dentro la voce (solo il messaggio d'errore del
// server in tutto <main>), mai in tutta la pagina: «Chrome su Windows» è sia il nome della passkey registrata da questo
// browser sia il dispositivo della sessione corrente (lo user-agent di devices['Desktop Chrome'] del progetto chromium,
// che describeDevice legge così, come in login-limits-passkey.spec.ts). Le date sono gg/mm/aaaa nel fuso di Roma
// (00 §7): i describe che le controllano aprono il browser in UTC (timezoneId), perché il fuso di sistema di una
// postazione può dare le stesse date di Roma (joo è in Europe/Vienna), e il proprietario scrive istanti fissi (00 §5)
// la cui data a Roma non è quella UTC (2026-01-15T23:30:00Z: il 16/01/2026 a Roma, il 15/01/2026 in UTC). Così si vede
// una data scritta nel fuso del browser; una scritta dal server nel suo fuso di sistema si vede solo con il server di
// next dev in un fuso diverso da quello di Roma.
// - Metodi di accesso: una voce per passkey, con il nome, la data di creazione e «Rimuovi», più «Aggiungi una passkey»,
//   che non manda un nome (la richiesta delle opzioni di registrazione si interrompe nel browser, così sul server non
//   resta una sfida). Il nome lo dà il server alla registrazione, dal dispositivo, perché le pagine non lo mandano
//   (nota (6)). Sull'ultimo fattore «Rimuovi» è disattivato e la sezione mostra il messaggio di LAST_FACTOR
//   («…aggiungine prima un altro»), che non c'è quando la rimozione è permessa; con una passkey la pagina non propone
//   /attiva-accesso. La seconda passkey la scrive il proprietario: l'autenticatore virtuale non ne registra una seconda
//   per lo stesso utente (excludeCredentials). L'app di autenticazione si attiva nella sezione con i passi di
//   /attiva-accesso (password dell'account, «Mostra la chiave», codice, codici di recupero fino a «Li ho salvati»; poi
//   la pagina resta su /sicurezza e ricarica il suo stato) e si rimuove con la password dell'account. Come su
//   /attiva-accesso, un codice sbagliato (401 INVALID_CODE) lascia aperto il passo del codice con la stessa chiave e il
//   messaggio del codice non valido, e il codice giusto attiva il TOTP senza una seconda /two-factor/enable (rilievo
//   della revisione di ACC-T04b).
// - Sessioni attive: senza sessione la pagina rimanda ad /accedi?next=/sicurezza e il login torna lì, anche per un
//   titolare (ACC-003 gli limita il gestionale, non /sicurezza: r. 18). Prima la sessione corrente, con «questa
//   sessione» ed «Esci», poi le altre per ultima attività; ciascuna con il dispositivo, il luogo («app» o «pannello di
//   amministrazione», da originHost), l'inizio (authenticatedAt) nel fuso di Roma e l'IP, e le altre con «Chiudi» (POST
//   /api/account/sessions/revoke, senza conferme); poi «Chiudi tutte le altre sessioni» (/revoke-other-sessions). Le
//   altre sessioni nascono da login con email e password in contesti di richieste a sé (playwright.request.newContext,
//   con un altro user-agent e Origin, NEG-011), mai con page.request, che userebbe i cookie della pagina e ne
//   sostituirebbe la sessione; il proprietario ne sposta una sul pannello (originHost di admin) e l'inizio di un'altra
//   all'istante fisso. La pagina si apre con la sessione password, che chiude le altre (compromesso di r. 34) ma non
//   aggiunge fattori («Aggiungi una passkey» disattivato: serve la conferma del link) né cambia il numero («Modifica»
//   disattivato, con la richiesta di rientrare con la passkey o il TOTP), e a chi non ha fattori propone
//   /attiva-accesso con un link.
// - Numero di recupero: «nessun numero», poi «Modifica» (un solo campo di testo, il telefono, sempre vuoto
//   all'apertura) e «Salva» (POST /api/account/recovery-phone da una sessione passkey di meno di 5 minuti); la pagina
//   mostra solo il numero mascherato, + e sette • con le ultime 4 cifre, con «Rimuovi il numero». «Esci» chiude la
//   sessione e porta ad /accedi; il login con la passkey che segue ha la risposta di /passkey/verify-authentication
//   (intercettata come in auth-factors.spec.ts) e quella di get-session senza recoveryPhone e senza le cifre del numero
//   (returned: false). Poi «Rimuovi il numero»: con la riserva del cambio (recovery-phone-changed:<id>) portata dal
//   proprietario a 30 secondi da adesso la risposta è 429 e la pagina mostra il messaggio del server; con la riserva
//   scaduta il numero si toglie.
// - Nell'HTML, carico RSC del primo caricamento compreso, non ci sono il numero intero, i token delle sessioni, la
//   chiave pubblica né i credentialID delle passkey (nota (6)): il controllo conta sul canale di debug di React di Next
//   16.4.6, che in sviluppo manda i dati di debug fuori dall'HTML (nota (h) della fase test).
// Il proprietario scrive gli utenti, la membership del titolare, la seconda passkey, l'origine e l'inizio di due
// sessioni e la scadenza della riserva del cambio del numero, rende ammessa al primo fattore la sessione di login (come
// in auth-factors.spec.ts) e legge sessioni, passkey, numero, TOTP e registro (support/owner-pool.ts). Il browser e i
// contesti di richieste entrano dall'IP esente dal limitatore (ACC-004), con la password giusta.

const APP = 'http://app.localhost:3000';
const SECURITY_URL = `${APP}/sicurezza`;
const SESSION_COOKIE = '__Host-ba.session_token';

/** L'host del pannello negli e2e, come lo scrive originHost (loginHosts con PUBLIC_BASE_DOMAIN=localhost). */
const ADMIN_HOST = 'admin.localhost:3000';

/** I titoli delle sezioni della pagina, che danno il nome alle loro regioni. */
const SECTION = {
  sessions: 'Sessioni attive',
  methods: 'Metodi di accesso',
  recovery: 'Numero di recupero',
} as const;

/** Il dispositivo del browser del progetto chromium (devices['Desktop Chrome']), come lo scrive describeDevice. */
const CHROME_WINDOWS = 'Chrome su Windows';

interface OtherBrowser {
  userAgent: string;
  /** Il dispositivo che la pagina ricava dallo user-agent della sessione. */
  device: string;
}

const FIREFOX_LINUX: OtherBrowser = {
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
  device: 'Firefox su Linux',
};

const CHROME_LINUX: OtherBrowser = {
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  device: 'Chrome su Linux',
};

/** Il numero di recupero in E.164, le sue cifre senza prefisso (che non escono mai dal server) e la forma mascherata. */
const PHONE = '+393331234567';
const PHONE_DIGITS = '3331234567';
const MASKED_PHONE = '+•••••••4567';

/** La spiegazione del «Rimuovi» disattivato sull'ultimo fattore, il messaggio di LAST_FACTOR (r. 34). */
const LAST_FACTOR_HINT = /aggiung[^.:]*un altro/i;

/** La spiegazione di «Modifica» del numero disattivato: rientrare con la passkey o il TOTP (r. 122). */
const STRONG_LOGIN_HINT = /passkey[^.]*(TOTP|app di autenticazione)/i;

/** Il nome della seconda passkey, scritta dal proprietario. */
const SPARE_PASSKEY = 'Chiave di riserva';

/**
 * Un istante fisso, scritto dal proprietario (00 §5), la cui data a Roma (il 16/01/2026, alle 00:30) non è quella UTC
 * (il 15/01/2026): una pagina che scrive le date nel fuso del browser in UTC, o del server in UTC, mostra la seconda.
 */
const FIXED_INSTANT = '2026-01-15T23:30:00Z';
const FIXED_DATE_ROME = '16/01/2026';
const FIXED_DATE_UTC = '15/01/2026';

/** Il testo della voce dell'app di autenticazione in «Metodi di accesso». */
const TOTP_ITEM = 'App di autenticazione';

/** I pulsanti dell'app di autenticazione (nota (c) della fase test), con l'apostrofo dritto o tipografico. */
const ADD_TOTP = /^Attiva l['’]app di autenticazione$/;
const REMOVE_TOTP = /^Rimuovi l['’]app di autenticazione$/;

const createdUsers: TestUser[] = [];

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(ownerPool(), `e2e-${label}`);
  createdUsers.push(user);
  return user;
}

test.afterAll(async () => {
  // Le email accodate (browser nuovo, passkey aggiunta e rimossa, app di autenticazione attivata e rimossa, numero
  // cambiato e tolto); con gli utenti, deleteTestUsers cancella membership, sessioni, righe del registro e righe di
  // verification con il loro id nel valore (anche la riserva del cambio del numero, recovery-phone-changed:), mentre
  // passkey, twoFactor e known_logins seguono con ON DELETE CASCADE. Nessuna password sbagliata: login_failures non ha
  // righe di questi utenti. Nessuna sfida di registrazione resta: le cerimonie completate la consumano, e la richiesta
  // di «Aggiungi una passkey» si interrompe nel browser.
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await deleteTestUsers(
    ownerPool(),
    createdUsers.map((user) => user.id),
  );
  await closeJobsPool();
  await closeOwnerPool();
  await closeFixtureShops();
});

// --- Righe del database, lette e scritte dal proprietario ---

/** Il token della sessione del contesto: la parte del cookie firmato prima del punto. */
async function sessionToken(context: BrowserContext): Promise<string | undefined> {
  const cookie = (await context.cookies(APP)).find((entry) => entry.name === SESSION_COOKIE);
  return cookie === undefined ? undefined : decodeURIComponent(cookie.value).split('.')[0];
}

interface SessionRow {
  id: string;
  kind: string;
  userId: string;
}

/** La riga di session del cookie di sessione del contesto. */
async function currentSession(context: BrowserContext): Promise<SessionRow | undefined> {
  const token = await sessionToken(context);
  if (token === undefined) return undefined;
  const result = await ownerPool().query<SessionRow>(
    'SELECT "id", "kind", "userId" FROM public."session" WHERE "token" = $1',
    [token],
  );
  return result.rows[0];
}

/** Gli id delle sessioni dell'utente, dalla più vecchia. */
async function sessionIdsOf(userId: string): Promise<string[]> {
  const result = await ownerPool().query<{ id: string }>(
    'SELECT "id" FROM public."session" WHERE "userId" = $1 ORDER BY "createdAt", "id"',
    [userId],
  );
  return result.rows.map((row) => row.id);
}

/** I token delle sessioni dell'utente, che non arrivano mai alla pagina. */
async function sessionTokensOf(userId: string): Promise<string[]> {
  const result = await ownerPool().query<{ token: string }>(
    'SELECT "token" FROM public."session" WHERE "userId" = $1',
    [userId],
  );
  return result.rows.map((row) => row.token);
}

/** L'indirizzo IP della sessione (ipAddress), o null. */
async function sessionIp(sessionId: string): Promise<string | null> {
  const result = await ownerPool().query<{ ip: string | null }>(
    'SELECT "ipAddress" AS ip FROM public."session" WHERE "id" = $1',
    [sessionId],
  );
  expect(result.rows, 'la sessione dell’indirizzo IP').toHaveLength(1);
  return result.rows[0]!.ip;
}

/** La sessione come nata sul pannello di amministrazione: originHost di admin, scritto dal proprietario. */
async function markAdminSession(sessionId: string): Promise<void> {
  const result = await ownerPool().query('UPDATE public."session" SET "originHost" = $2 WHERE "id" = $1', [
    sessionId,
    ADMIN_HOST,
  ]);
  expect(result.rowCount, 'la sessione spostata sul pannello').toBe(1);
}

/** L'inizio della sessione (authenticatedAt) all'istante dato, scritto dal proprietario (00 §5). */
async function setSessionStart(sessionId: string, instant: string): Promise<void> {
  const result = await ownerPool().query(
    'UPDATE public."session" SET "authenticatedAt" = $2::timestamptz WHERE "id" = $1',
    [sessionId, instant],
  );
  expect(result.rowCount, 'l’inizio della sessione spostato').toBe(1);
}

/** La sessione corrente resa ammessa al primo fattore, come quella di invites/accept (fromInvite, login di adesso). */
async function admitFirstFactor(context: BrowserContext): Promise<void> {
  const token = await sessionToken(context);
  expect(token, 'cookie di sessione').toBeDefined();
  const result = await ownerPool().query(
    `UPDATE public."session" SET "fromInvite" = true, "authenticatedAt" = now() WHERE "token" = $1`,
    [token],
  );
  expect(result.rowCount).toBe(1);
}

interface PasskeyRow {
  id: string;
  name: string | null;
  createdAt: Date | null;
}

/** Le passkey dell'utente, dalla più vecchia. */
async function passkeysOf(userId: string): Promise<PasskeyRow[]> {
  const result = await ownerPool().query<PasskeyRow>(
    'SELECT "id", "name", "createdAt" FROM public."passkey" WHERE "userId" = $1 ORDER BY "createdAt", "id"',
    [userId],
  );
  return result.rows;
}

interface PasskeyKeys {
  id: string;
  publicKey: string;
  credentialID: string;
}

/** La chiave pubblica e il credentialID delle passkey dell'utente, che non arrivano mai alla pagina. */
async function passkeyKeysOf(userId: string): Promise<PasskeyKeys[]> {
  const result = await ownerPool().query<PasskeyKeys>(
    'SELECT "id", "publicKey", "credentialID" FROM public."passkey" WHERE "userId" = $1',
    [userId],
  );
  return result.rows;
}

/**
 * Una passkey dell'utente scritta dal proprietario, senza cerimonia WebAuthn, creata adesso o all'istante dato
 * (00 §5); restituisce il suo id.
 */
async function insertPasskey(userId: string, name: string, createdAt?: string): Promise<string> {
  const id = randomUUID();
  await ownerPool().query(
    `INSERT INTO public."passkey" ("id", "name", "publicKey", "userId", "credentialID", "counter", "deviceType",
                                   "backedUp", "transports", "createdAt")
     VALUES ($1, $2, 'chiave', $3, $4, 0, 'singleDevice', false, 'internal', coalesce($5::timestamptz, now()))`,
    [id, name, userId, `credenziale-${randomUUID()}`, createdAt ?? null],
  );
  return id;
}

/** Le righe del registro di piattaforma dell'utente con le azioni date, nell'ordine in cui sono state scritte. */
async function platformActions(
  userId: string,
  actions: readonly string[],
): Promise<{ action: string; object_id: string | null }[]> {
  const result = await ownerPool().query<{ action: string; object_id: string | null }>(
    `SELECT action, object_id FROM public.audit_log
      WHERE shop_id IS NULL AND actor_user_id = $1 AND action = ANY($2::text[]) ORDER BY created_at, id`,
    [userId, actions],
  );
  return result.rows;
}

/** Il numero di recupero salvato dell'utente (colonna recoveryPhone di user, r. 105). */
async function recoveryPhoneOf(userId: string): Promise<string | null> {
  const result = await ownerPool().query<{ phone: string | null }>(
    'SELECT "recoveryPhone" AS phone FROM public."user" WHERE "id" = $1',
    [userId],
  );
  expect(result.rows, 'utente del numero di recupero').toHaveLength(1);
  return result.rows[0]!.phone;
}

/**
 * La riserva del cambio del numero dell'utente (riga recovery-phone-changed:<id> di verification, r. 122), che il
 * proprietario fa scadere adesso più l'intervallo dato (00 §5): ancora valida con un intervallo positivo, già scaduta
 * con uno negativo.
 */
async function setPhoneChangeReservation(userId: string, interval: string): Promise<void> {
  const result = await ownerPool().query(
    `UPDATE public."verification" SET "expiresAt" = now() + $3::interval WHERE "identifier" = $1 AND "value" = $2`,
    [`recovery-phone-changed:${userId}`, userId, interval],
  );
  expect(result.rowCount, 'la riserva del cambio del numero').toBe(1);
}

/** user.twoFactorEnabled dell'utente. */
async function totpEnabled(userId: string): Promise<boolean | null> {
  const result = await ownerPool().query<{ enabled: boolean | null }>(
    'SELECT "twoFactorEnabled" AS enabled FROM public."user" WHERE "id" = $1',
    [userId],
  );
  return result.rows[0]?.enabled ?? null;
}

// --- Browser, altri browser e pagina ---

/** Email, password, «Ricordami» ed «Entra» nella pagina /accedi già aperta. */
async function fillLoginForm(page: Page, user: TestUser): Promise<void> {
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByLabel('Ricordami').setChecked(true);
  await page.getByRole('button', { name: 'Entra', exact: true }).click();
}

/** Login con email e password dalla pagina /accedi, con `next` facoltativo. */
async function signInWithPassword(page: Page, user: TestUser, options: { next?: string } = {}): Promise<void> {
  await page.goto(`${APP}/accedi${options.next === undefined ? '' : `?next=${encodeURIComponent(options.next)}`}`);
  await fillLoginForm(page, user);
}

/**
 * Un utente con la passkey registrata nell'autenticatore della pagina: login con password, sessione ammessa al primo
 * fattore, «Attiva la passkey» su /attiva-accesso. La pagina resta con la sessione passkey appena aperta (ACC-003: la
 * registrazione la promuove sul posto). Restituisce l'utente e l'id della passkey.
 */
async function userWithPasskey(page: Page, label: string): Promise<{ user: TestUser; passkeyId: string }> {
  const user = await newUser(label);
  await signInWithPassword(page, user, { next: '/attiva-accesso' });
  await page.waitForURL(`${APP}/attiva-accesso`);
  await admitFirstFactor(page.context());
  await page.reload();
  await page.getByRole('button', { name: 'Attiva la passkey' }).click();
  await page.waitForURL(`${APP}/n`);
  const passkeys = await passkeysOf(user.id);
  expect(passkeys, 'una passkey registrata').toHaveLength(1);
  return { user, passkeyId: passkeys[0]!.id };
}

/**
 * Un login con email e password da un altro browser: un contesto di richieste a sé, con il suo user-agent e senza i
 * cookie della pagina. Restituisce l'id della sessione creata, cercata con lo user-agent.
 */
async function signInElsewhere(request: APIRequest, user: TestUser, other: OtherBrowser): Promise<string> {
  const context = await request.newContext({ userAgent: other.userAgent });
  try {
    const response = await context.post(`${APP}/api/auth/sign-in/email`, {
      headers: { origin: APP },
      data: { email: user.email, password: user.password, rememberMe: true },
    });
    expect(response.status(), `login da ${other.device}`).toBe(200);
  } finally {
    await context.dispose();
  }
  const result = await ownerPool().query<{ id: string }>(
    'SELECT "id" FROM public."session" WHERE "userId" = $1 AND "userAgent" = $2',
    [user.id, other.userAgent],
  );
  expect(result.rows, `la sessione di ${other.device}`).toHaveLength(1);
  return result.rows[0]!.id;
}

/**
 * Un codice di 6 cifre sicuramente sbagliato: diverso dai codici del segreto nelle finestre di 30 secondi vicine ad
 * adesso, comprese quelle che Better Auth accetta per lo scarto dell'orologio.
 */
function wrongTotpCode(secret: string): string {
  const now = Date.now();
  const valid = new Set([-2, -1, 0, 1, 2].map((step) => totpCode(secret, now + step * 30_000)));
  for (let n = 0; ; n += 1) {
    const code = String(n).padStart(6, '0');
    if (!valid.has(code)) return code;
  }
}

/** La prossima risposta a una POST con il percorso dato. */
function nextPost(page: Page, path: string): Promise<Response> {
  return page.waitForResponse(
    (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === path,
  );
}

/** La sezione della pagina con il titolo dato. */
function section(page: Page, title: string): Locator {
  return page.getByRole('region', { name: title });
}

/** Le voci dell'elenco di una sezione che contengono il testo dato. */
function itemWith(region: Locator, text: string | RegExp): Locator {
  return region.getByRole('listitem').filter({ hasText: text });
}

/** Un pulsante della voce o della sezione, per il suo nome esatto (o per un'espressione con ^ e $). */
function button(scope: Locator, name: string | RegExp): Locator {
  return scope.getByRole('button', { name, exact: true });
}

/**
 * Aspetta l'idratazione della pagina «Sicurezza»: «Esci» della sessione corrente, che c'è sempre, si attiva solo
 * quando la pagina ha il suo JavaScript (03 ACC-015). Prima, tutti i pulsanti del pannello sono disattivati, e un
 * controllo «disattivato perché l'azione non è permessa» passerebbe anche per il motivo sbagliato (ACC-T08, seconda
 * revisione, punto 2).
 */
async function afterHydration(page: Page): Promise<void> {
  const current = itemWith(section(page, SECTION.sessions), /questa sessione/i);
  await expect(button(current, 'Esci'), 'la pagina «Sicurezza» idratata').toBeEnabled();
}

/** La data gg/mm/aaaa nel fuso di Roma (00 §7). */
function romeDate(date: Date): string {
  return new Intl.DateTimeFormat('it-IT', {
    timeZone: 'Europe/Rome',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

/** Un corpo con l'utente (verify-authentication, get-session). */
type UserBody = { user?: Record<string, unknown> } | null;

/** Il corpo JSON, oppure null se non è JSON: un corpo sbagliato fa fallire i controlli, non la lettura. */
function parseBody(text: string): UserBody {
  try {
    return JSON.parse(text) as UserBody;
  } catch {
    return null;
  }
}

interface CapturedVerification {
  status: number;
  /** Il corpo della risposta com'è arrivato al browser. */
  text: string;
  body: UserBody;
}

/**
 * Intercetta la prossima richiesta a /passkey/verify-authentication e ne legge la risposta prima di consegnarla alla
 * pagina: dopo la navigazione su /n Chromium non conserva più il corpo della risposta (come in auth-factors.spec.ts).
 */
async function interceptVerification(page: Page): Promise<{ captured: Promise<CapturedVerification> }> {
  let settle: (value: CapturedVerification) => void = () => undefined;
  let fail: (reason: unknown) => void = () => undefined;
  const captured = new Promise<CapturedVerification>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  await page.route(
    '**/api/auth/passkey/verify-authentication**',
    async (route) => {
      try {
        const response = await route.fetch();
        const text = await response.text();
        await route.fulfill({ response });
        settle({ status: response.status(), text, body: parseBody(text) });
      } catch (error) {
        fail(error);
      }
    },
    { times: 1 },
  );
  return { captured };
}

/**
 * Interrompe nel browser la prossima richiesta a /passkey/generate-register-options e ne restituisce l'URL, dove il
 * client della passkey mette il nome quando la pagina ne passa uno (@better-auth/passkey 1.7.29, dist/client.mjs). La
 * richiesta non arriva al server, quindi non nasce una sfida (una riga di verification con un valore JSON, che
 * deleteTestUsers non cancellerebbe); la pagina riceve un errore di rete.
 */
async function interceptRegisterOptions(page: Page): Promise<{ url: Promise<string> }> {
  let settle: (value: string) => void = () => undefined;
  const url = new Promise<string>((resolve) => {
    settle = resolve;
  });
  await page.route(
    '**/api/auth/passkey/generate-register-options**',
    async (route) => {
      settle(route.request().url());
      await route.abort();
    },
    { times: 1 },
  );
  return { url };
}

test.describe('metodi di accesso', () => {
  // Il browser in UTC: una data scritta nel fuso del browser si vede anche su una postazione in Europe/Vienna, che per
  // le date coincide con Roma.
  test.use({ timezoneId: 'UTC' });

  test('ACC-006 ACC-008: la passkey registrata da questo browser compare in «Metodi di accesso» con il nome che le dà il server dal dispositivo, «Chrome su Windows», e la data di creazione gg/mm/aaaa nel fuso di Roma, senza la proposta di /attiva-accesso; il suo «Rimuovi» è disattivato e la sezione spiega con un testo visibile che serve prima aggiungere un altro metodo; «Aggiungi una passkey» non manda un nome; con una seconda passkey scritta dal proprietario, creata il 16/01/2026 a Roma, l’HTML non ha token, chiave pubblica né credentialID, e con la sessione passkey ancora recente «Rimuovi» la cancella, scrive passkey_removed e l’ultima torna non rimovibile', async ({
    page,
  }) => {
    await addVirtualAuthenticator(page);
    const { user, passkeyId } = await userWithPasskey(page, 'sicurezza-metodi');
    expect(await currentSession(page.context()), 'la sessione passkey appena aperta').toMatchObject({
      kind: 'passkey',
      userId: user.id,
    });
    const [registered] = await passkeysOf(user.id);
    expect(registered!.createdAt, 'data di creazione della passkey').toBeInstanceOf(Date);

    await page.goto(SECURITY_URL);
    const methods = section(page, SECTION.methods);
    const own = itemWith(methods, CHROME_WINDOWS);
    await expect(own, 'la passkey di questo browser, con il nome del dispositivo').toHaveCount(1);
    await expect(
      page.getByRole('main').locator('a[href*="/attiva-accesso"]'),
      'con una passkey nessuna proposta di /attiva-accesso',
    ).toHaveCount(0);
    await expect(own, 'con la data di creazione, gg/mm/aaaa nel fuso di Roma').toContainText(
      romeDate(registered!.createdAt!),
    );
    await afterHydration(page);
    await expect(button(own, 'Rimuovi'), '«Rimuovi» dell’ultimo fattore').toBeDisabled();
    await expect(
      methods.getByText(LAST_FACTOR_HINT).first(),
      'la spiegazione dell’ultimo fattore, visibile',
    ).toBeVisible();
    await expect(
      button(methods, 'Aggiungi una passkey'),
      'aggiunta permessa alla sessione passkey recente',
    ).toBeEnabled();
    expect(registered!.name, 'il nome dato dal server alla registrazione, dal dispositivo').toBe(CHROME_WINDOWS);

    // «Aggiungi una passkey» non manda un nome (nota (6)): il client lo metterebbe nella query delle opzioni. Una
    // seconda registrazione nello stesso autenticatore fallirebbe comunque per excludeCredentials.
    const registerOptions = await interceptRegisterOptions(page);
    await button(methods, 'Aggiungi una passkey').click();
    const optionsUrl = new URL(await registerOptions.url);
    expect(optionsUrl.searchParams.has('name'), 'nessun nome nella richiesta delle opzioni di registrazione').toBe(
      false,
    );

    const spare = await insertPasskey(user.id, SPARE_PASSKEY, FIXED_INSTANT);
    await page.reload();
    const spareItem = itemWith(methods, SPARE_PASSKEY);
    await expect(spareItem, 'la seconda passkey').toHaveCount(1);
    await expect(spareItem, 'creata il 16/01/2026 nel fuso di Roma').toContainText(FIXED_DATE_ROME);
    await expect(spareItem, 'non con la data UTC').not.toContainText(FIXED_DATE_UTC);
    await expect(button(own, 'Rimuovi'), 'con due passkey e la sessione recente').toBeEnabled();
    await expect(button(spareItem, 'Rimuovi'), 'con due passkey e la sessione recente').toBeEnabled();
    await expect(methods, 'nessuna spiegazione dell’ultimo fattore con due passkey').not.toContainText(
      LAST_FACTOR_HINT,
    );

    // Al componente client arriva solo lo stato costruito campo per campo (nota (6)): nell'HTML e nel carico RSC del
    // primo caricamento non ci sono il token della sessione corrente, la chiave pubblica della passkey registrata né i
    // credentialID. La chiave pubblica della seconda, «chiave», è una parola comune e non si cerca.
    const token = await sessionToken(page.context());
    expect(token, 'il token della sessione corrente').toBeDefined();
    const keys = await passkeyKeysOf(user.id);
    expect(keys, 'le due passkey').toHaveLength(2);
    const registeredKeys = keys.find((key) => key.id === passkeyId);
    expect(registeredKeys, 'la passkey registrata').toBeDefined();
    const html = await page.content();
    expect(html.includes(token!), 'nessun token della sessione corrente nell’HTML').toBe(false);
    expect(html.includes(registeredKeys!.publicKey), 'nessuna chiave pubblica nell’HTML').toBe(false);
    for (const key of keys) {
      expect(html.includes(key.credentialID), 'nessun credentialID nell’HTML').toBe(false);
    }

    const removed = nextPost(page, '/api/auth/passkey/delete-passkey');
    await button(spareItem, 'Rimuovi').click();
    expect((await removed).status(), '/passkey/delete-passkey').toBe(200);
    await expect(spareItem, 'la passkey rimossa sparisce dall’elenco').toHaveCount(0);
    expect(
      (await passkeysOf(user.id)).map((row) => row.id),
      'resta la passkey di questo browser',
    ).toEqual([passkeyId]);
    expect(await platformActions(user.id, ['passkey_removed'])).toEqual([
      { action: 'passkey_removed', object_id: spare },
    ]);
    await expect(button(own, 'Rimuovi'), 'di nuovo l’ultimo fattore').toBeDisabled();
    await expect(
      methods.getByText(LAST_FACTOR_HINT).first(),
      'di nuovo la spiegazione dell’ultimo fattore, visibile',
    ).toBeVisible();
  });
});

test.describe('sessioni attive', () => {
  // Il browser in UTC, come in «metodi di accesso».
  test.use({ timezoneId: 'UTC' });

  test('ACC-006 ACC-003: senza sessione /sicurezza rimanda ad /accedi?next=/sicurezza e il login torna lì, anche per un titolare con una sessione password (r. 18); la pagina elenca le sessioni dell’utente, prima la corrente («questa sessione», con «Esci») e poi le altre per ultima attività, ciascuna con il dispositivo, il luogo («app» o «pannello di amministrazione»), l’inizio nel fuso di Roma e l’IP, e le altre con «Chiudi»; nessun token nell’HTML; «Chiudi» chiude quella sessione con una sola riga session_revoked e «Chiudi tutte le altre sessioni» chiude le rimanenti lasciando la corrente; senza fattori la pagina propone /attiva-accesso, «Aggiungi una passkey» è disattivato e il numero non si modifica, con la spiegazione', async ({
    page,
    playwright,
  }) => {
    const user = await newUser('sicurezza-sessioni');
    // Un titolare: ACC-003 gli limita il gestionale (/n/...), non /sicurezza (r. 18).
    await ownerPool().query(
      `INSERT INTO public.memberships (shop_id, user_id, role, active) VALUES ($1::uuid, $2, 'owner', true)`,
      [await fixtureShopId('negozio-a'), user.id],
    );
    // Senza sessione la pagina rimanda al login, che poi torna qui.
    await page.goto(SECURITY_URL);
    await page.waitForURL((url) => url.pathname === '/accedi' && url.searchParams.get('next') === '/sicurezza');
    await fillLoginForm(page, user);
    await page.waitForURL(SECURITY_URL);
    const current = await currentSession(page.context());
    expect(current, 'la sessione password del browser').toMatchObject({ kind: 'password', userId: user.id });
    const firefox = await signInElsewhere(playwright.request, user, FIREFOX_LINUX);
    const chromeLinux = await signInElsewhere(playwright.request, user, CHROME_LINUX);
    // Il proprietario (00 §5) sposta la sessione di Chrome su Linux sul pannello di amministrazione e l'inizio di
    // quella di Firefox all'istante fisso: con «ricordami» ACC-007 guarda solo l'ultima attività, quindi resta valida.
    await markAdminSession(chromeLinux);
    await setSessionStart(firefox, FIXED_INSTANT);
    await page.reload();

    for (const title of Object.values(SECTION)) {
      await expect(section(page, title).getByRole('heading', { name: title }), `la sezione «${title}»`).toBeVisible();
    }
    const sessions = section(page, SECTION.sessions);
    const items = sessions.getByRole('listitem');
    await expect(items, 'le tre sessioni dell’utente').toHaveCount(3);
    const first = items.first();
    await expect(first, 'prima la sessione corrente').toContainText(/questa sessione/i);
    await expect(first, 'il dispositivo della sessione corrente').toContainText(CHROME_WINDOWS);
    await expect(button(first, 'Esci'), 'la sessione corrente si chiude con «Esci»').toBeVisible();
    await expect(button(first, 'Chiudi'), 'niente «Chiudi» sulla sessione corrente').toHaveCount(0);
    await expect(items.nth(1), 'poi per ultima attività: il login più recente').toContainText(CHROME_LINUX.device);
    await expect(items.nth(2), 'e il login di prima').toContainText(FIREFOX_LINUX.device);
    for (const other of [FIREFOX_LINUX, CHROME_LINUX]) {
      const item = itemWith(sessions, other.device);
      await expect(item, other.device).toHaveCount(1);
      await expect(item, `${other.device}: non è la sessione corrente`).not.toContainText(/questa sessione/i);
      await expect(button(item, 'Chiudi'), `${other.device}: «Chiudi» con la sessione password`).toBeEnabled();
      await expect(button(item, 'Esci'), `${other.device}: niente «Esci»`).toHaveCount(0);
    }

    // Dove, quando e da quale indirizzo (nota (6)(a)). La parola «app» si cerca nel testo come si vede (innerText):
    // textContent unisce senza spazi gli elementi vicini («Dove» e «app» in <dt> e <dd> diventano «Doveapp») e il
    // confine di parola mancherebbe anche in una pagina giusta.
    const firefoxItem = itemWith(sessions, FIREFOX_LINUX.device);
    await expect(itemWith(sessions, CHROME_LINUX.device), 'la sessione nata sul pannello').toContainText(
      /pannello di amministrazione/i,
    );
    for (const { item, label } of [
      { item: first, label: 'la sessione corrente' },
      { item: firefoxItem, label: FIREFOX_LINUX.device },
    ]) {
      await expect(item, `${label}: nata su app`).toContainText(/\bapp\b/i, { useInnerText: true });
      await expect(item, `${label}: non sul pannello`).not.toContainText(/pannello di amministrazione/i);
    }
    await expect(firefoxItem, 'l’inizio nel fuso di Roma').toContainText(FIXED_DATE_ROME);
    await expect(firefoxItem, 'non nel fuso UTC').not.toContainText(FIXED_DATE_UTC);
    const ip = await sessionIp(current!.id);
    if (ip !== null && ip !== '') {
      await expect(first, 'l’indirizzo IP della sessione corrente').toContainText(ip);
    }

    await expect(
      page.getByRole('main').locator('a[href*="/attiva-accesso"]').first(),
      'senza fattori la pagina propone /attiva-accesso',
    ).toBeVisible();
    await afterHydration(page);
    await expect(
      button(section(page, SECTION.methods), 'Aggiungi una passkey'),
      'aggiunta non permessa: serve la conferma del link',
    ).toBeDisabled();
    const recovery = section(page, SECTION.recovery);
    await expect(button(recovery, 'Modifica'), 'il numero non si cambia da una sessione password').toBeDisabled();
    await expect(
      recovery.getByText(STRONG_LOGIN_HINT).first(),
      'la spiegazione di «Modifica»: rientrare con la passkey o il TOTP (r. 122)',
    ).toBeVisible();

    // Il filtro di list-sessions e lo stato costruito campo per campo (nota (6)): nessun token di sessione, nemmeno
    // quello corrente, nell'HTML e nel carico RSC del primo caricamento.
    const tokens = await sessionTokensOf(user.id);
    expect(tokens.length, 'le tre sessioni nel database (senza stampare i token)').toBe(3);
    const html = await page.content();
    for (const token of tokens) {
      expect(html.includes(token), 'nessun token di sessione nell’HTML').toBe(false);
    }

    const revoked = nextPost(page, '/api/account/sessions/revoke');
    await button(firefoxItem, 'Chiudi').click();
    const response = await revoked;
    expect(response.status(), 'POST /api/account/sessions/revoke').toBe(200);
    expect(await response.json()).toEqual({ status: true });
    await expect(firefoxItem, 'la sessione chiusa sparisce').toHaveCount(0);
    await expect(items).toHaveCount(2);
    expect((await sessionIdsOf(user.id)).sort(), 'chiusa solo la sessione scelta').toEqual(
      [current!.id, chromeLinux].sort(),
    );
    expect(await platformActions(user.id, ['session_revoked']), 'una sola riga session_revoked').toEqual([
      { action: 'session_revoked', object_id: firefox },
    ]);

    const others = nextPost(page, '/api/auth/revoke-other-sessions');
    await button(sessions, 'Chiudi tutte le altre sessioni').click();
    expect((await others).status(), '/revoke-other-sessions').toBe(200);
    await expect(items, 'resta la sessione corrente').toHaveCount(1);
    await expect(items.first()).toContainText(/questa sessione/i);
    expect(await sessionIdsOf(user.id), 'nel database resta la sessione corrente').toEqual([current!.id]);
    expect(await platformActions(user.id, ['session_revoked'])).toEqual([
      { action: 'session_revoked', object_id: firefox },
      { action: 'session_revoked', object_id: chromeLinux },
    ]);
  });
});

test.describe('numero di recupero', () => {
  test('ACC-006: dalla sessione passkey recente «Modifica» apre il campo del telefono vuoto e «Salva» imposta il numero di recupero, che la pagina mostra solo mascherato (+•••••••4567), mai intero, nemmeno nell’HTML; dopo «Esci» e il login con la passkey, user della risposta di /passkey/verify-authentication non ha recoveryPhone, e né quella risposta né get-session contengono le cifre del numero; poi «Rimuovi il numero», con la riserva del cambio ancora valida, riceve 429 e la pagina mostra il messaggio del server, e con la riserva scaduta toglie il numero («nessun numero»)', async ({
    page,
  }) => {
    await addVirtualAuthenticator(page);
    const { user } = await userWithPasskey(page, 'sicurezza-numero');
    const before = await currentSession(page.context());
    expect(before, 'la sessione passkey appena aperta').toMatchObject({ kind: 'passkey', userId: user.id });

    await page.goto(SECURITY_URL);
    const recovery = section(page, SECTION.recovery);
    await expect(recovery, 'ancora nessun numero').toContainText(/nessun numero/i);
    await button(recovery, 'Modifica').click();
    const field = recovery.getByRole('textbox');
    await expect(field, 'il campo del telefono si apre vuoto').toHaveValue('');
    await field.fill(PHONE);
    const saved = nextPost(page, '/api/account/recovery-phone');
    await button(recovery, 'Salva').click();
    const response = await saved;
    expect(response.status(), 'POST /api/account/recovery-phone').toBe(200);
    expect(await response.json(), 'la risposta porta solo il numero mascherato').toEqual({
      recoveryPhone: MASKED_PHONE,
    });
    await expect(recovery, 'il numero mascherato').toContainText(MASKED_PHONE);
    expect(await recoveryPhoneOf(user.id), 'il numero salvato').toBe(PHONE);

    await page.reload();
    await expect(recovery, 'il numero mascherato dopo il ricaricamento').toContainText(MASKED_PHONE);
    await expect(button(recovery, 'Rimuovi il numero')).toBeVisible();
    expect(await page.content(), 'il numero intero non è nell’HTML né nel carico RSC').not.toContain(PHONE_DIGITS);
    await button(recovery, 'Modifica').click();
    await expect(recovery.getByRole('textbox'), 'il campo non riporta il numero salvato').toHaveValue('');

    const sessions = section(page, SECTION.sessions);
    await button(itemWith(sessions, /questa sessione/i), 'Esci').click();
    await page.waitForURL((url) => url.pathname === '/accedi');
    await expect
      .poll(async () => (await sessionIdsOf(user.id)).includes(before!.id), { message: '«Esci» chiude la sessione' })
      .toBe(false);

    await page.goto(`${APP}/accedi`);
    const verification = await interceptVerification(page);
    await page.getByRole('button', { name: 'Entra con la passkey' }).click();
    const { status, text, body } = await verification.captured;
    expect(status, '/passkey/verify-authentication').toBe(200);
    await page.waitForURL(`${APP}/n`);
    expect(body?.user, 'l’utente nella risposta').toBeDefined();
    expect(Object.keys(body!.user!), 'recoveryPhone non è fra le chiavi di user').not.toContain('recoveryPhone');
    expect(text, 'nessuna cifra del numero nella risposta').not.toContain(PHONE_DIGITS);

    const sessionResponse = await page.request.get(`${APP}/api/auth/get-session`);
    expect(sessionResponse.status(), 'get-session').toBe(200);
    const sessionText = await sessionResponse.text();
    const sessionBody = parseBody(sessionText);
    expect(sessionBody?.user, 'l’utente della sessione').toBeDefined();
    expect(Object.keys(sessionBody!.user!), 'recoveryPhone non è fra le chiavi di user').not.toContain('recoveryPhone');
    expect(sessionText, 'nessuna cifra del numero in get-session').not.toContain(PHONE_DIGITS);

    // «Rimuovi il numero» dalla sessione passkey appena aperta. La riserva del cambio, nata con «Salva», la porta il
    // proprietario a 30 secondi da adesso: la risposta è 429 RECOVERY_PHONE_TOO_SOON, senza scritture, e la pagina
    // mostra il messaggio del server (errorMessage); con la riserva scaduta il numero si toglie.
    await page.goto(SECURITY_URL);
    await expect(recovery, 'il numero mascherato').toContainText(MASKED_PHONE);
    const removeButton = button(recovery, 'Rimuovi il numero');
    await expect(removeButton, 'rimozione permessa alla sessione passkey recente').toBeEnabled();
    await setPhoneChangeReservation(user.id, '30 seconds');
    const refused = nextPost(page, '/api/account/recovery-phone');
    await removeButton.click();
    const refusal = await refused;
    expect(refusal.status(), 'un cambio al minuto').toBe(429);
    const refusalBody = (await refusal.json()) as { code?: unknown; message?: unknown };
    expect(refusalBody.code, 'il codice del 429').toBe('RECOVERY_PHONE_TOO_SOON');
    const message = typeof refusalBody.message === 'string' ? refusalBody.message.trim() : '';
    expect(message, 'il messaggio del server').not.toBe('');
    await expect(
      page.getByRole('main').getByText(message).first(),
      'la pagina mostra il messaggio del server',
    ).toBeVisible();
    expect(await recoveryPhoneOf(user.id), 'il numero resta').toBe(PHONE);

    await setPhoneChangeReservation(user.id, '-1 second');
    const cleared = nextPost(page, '/api/account/recovery-phone');
    await removeButton.click();
    const clearedResponse = await cleared;
    expect(clearedResponse.status(), 'POST /api/account/recovery-phone, rimozione').toBe(200);
    expect(await clearedResponse.json(), 'nessun numero nella risposta').toEqual({ recoveryPhone: null });
    await expect(recovery, 'di nuovo nessun numero').toContainText(/nessun numero/i);
    expect(await recoveryPhoneOf(user.id), 'il numero tolto').toBeNull();
  });
});

test.describe('app di autenticazione', () => {
  test('ACC-006 ACC-008: dalla sessione passkey recente «Attiva l’app di autenticazione» chiede nella sezione la password dell’account e mostra la chiave; un codice sbagliato (401 INVALID_CODE) lascia aperto il passo del codice con la stessa chiave e il messaggio del codice non valido, e con il codice giusto, senza una seconda /two-factor/enable, arrivano i codici di recupero fino a «Li ho salvati»; poi la pagina resta su /sicurezza ed elenca «App di autenticazione» con «Rimuovi», e la passkey non è più l’ultimo fattore; «Rimuovi», con la password dell’account e «Rimuovi l’app di autenticazione», chiama /two-factor/disable, spegne il TOTP e scrive two_factor_disabled', async ({
    page,
  }) => {
    await addVirtualAuthenticator(page);
    const { user } = await userWithPasskey(page, 'sicurezza-totp');
    expect(await currentSession(page.context()), 'la sessione passkey appena aperta').toMatchObject({
      kind: 'passkey',
      userId: user.id,
    });

    await page.goto(SECURITY_URL);
    const methods = section(page, SECTION.methods);
    const own = itemWith(methods, CHROME_WINDOWS);
    const removeTotp = button(itemWith(methods, TOTP_ITEM), 'Rimuovi');
    await expect(own, 'la passkey di questo browser').toHaveCount(1);
    await expect(removeTotp, 'il TOTP non è attivo: nessun «Rimuovi»').toHaveCount(0);

    // Attivazione con i passi di /attiva-accesso, nella sezione: la password dell'account (nota (1)(h)), la chiave, il
    // codice dell'app e i codici di recupero, che restano finché non si preme «Li ho salvati».
    const addTotp = button(methods, ADD_TOTP);
    await expect(addTotp, 'attivazione permessa alla sessione passkey recente').toBeEnabled();
    const enableCalls: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/auth/two-factor/enable') {
        enableCalls.push(request.url());
      }
    });
    await addTotp.click();
    await methods.getByLabel('Password').fill(user.password);
    const enabled = nextPost(page, '/api/auth/two-factor/enable');
    await button(methods, 'Mostra la chiave').click();
    expect((await enabled).status(), '/two-factor/enable').toBe(200);
    const secret = (await methods.getByLabel('Chiave segreta').innerText()).replace(/\s/g, '');
    expect(secret, 'la chiave, in base32').toMatch(/^[A-Z2-7]+$/);

    // Un codice sbagliato: 401 INVALID_CODE, che dipende da ciò che l'utente ha scritto e non dallo stato della pagina.
    // Il passo del codice resta aperto con la stessa chiave, già aggiunta all'app di autenticazione, e il messaggio del
    // codice non valido; ricominciare da «Attiva l'app di autenticazione» darebbe una chiave nuova.
    await methods.getByLabel('Codice').fill(wrongTotpCode(secret));
    const refused = nextPost(page, '/api/auth/two-factor/verify-totp');
    await button(methods, 'Verifica').click();
    const refusedResponse = await refused;
    expect(refusedResponse.status(), 'codice sbagliato: 401').toBe(401);
    expect(await refusedResponse.json(), 'codice sbagliato: INVALID_CODE').toMatchObject({ code: 'INVALID_CODE' });
    await expect(methods.getByText(/codice non valido/i).first(), 'il messaggio del codice non valido').toBeVisible();
    await expect(methods.getByLabel('Codice'), 'il passo del codice resta aperto').toBeVisible();
    await expect(methods.getByLabel('Chiave segreta'), 'la stessa chiave').toHaveText(
      new RegExp(`^\\s*${secret.split('').join('\\s*')}\\s*$`),
    );
    await methods.getByLabel('Codice').fill(totpCode(secret));
    const verified = nextPost(page, '/api/auth/two-factor/verify-totp');
    await button(methods, 'Verifica').click();
    expect((await verified).status(), '/two-factor/verify-totp').toBe(200);
    const codes = methods.getByRole('list', { name: 'Codici di recupero' }).getByRole('listitem');
    await expect(codes, 'i codici di recupero').toHaveCount(10);
    expect(await totpEnabled(user.id), 'TOTP attivo').toBe(true);
    await button(methods, 'Li ho salvati').click();
    await expect(codes, 'i codici spariscono dopo «Li ho salvati»').toHaveCount(0);
    await expect(removeTotp, 'la voce «App di autenticazione», con «Rimuovi»').toBeEnabled();
    expect(new URL(page.url()).pathname, 'la pagina resta su /sicurezza').toBe('/sicurezza');
    expect(
      enableCalls,
      'una sola /two-factor/enable: la chiave resta quella mostrata prima del codice sbagliato',
    ).toHaveLength(1);
    await expect(button(own, 'Rimuovi'), 'con il TOTP la passkey non è più l’ultimo fattore').toBeEnabled();

    // Rimozione, con la password dell'account.
    await removeTotp.click();
    await methods.getByLabel('Password').fill(user.password);
    const disabled = nextPost(page, '/api/auth/two-factor/disable');
    await button(methods, REMOVE_TOTP).click();
    expect((await disabled).status(), '/two-factor/disable').toBe(200);
    await expect(removeTotp, 'nessun «Rimuovi» del TOTP dopo la rimozione').toHaveCount(0);
    expect(await totpEnabled(user.id), 'TOTP spento').toBe(false);
    expect(await platformActions(user.id, ['two_factor_enabled', 'two_factor_disabled'])).toEqual([
      { action: 'two_factor_enabled', object_id: user.id },
      { action: 'two_factor_disabled', object_id: user.id },
    ]);
    await expect(button(own, 'Rimuovi'), 'di nuovo l’ultimo fattore').toBeDisabled();
  });
});

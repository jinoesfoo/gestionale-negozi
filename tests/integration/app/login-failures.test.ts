import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDb, getPool } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import {
  ADMIN_HOST,
  cookiePair,
  createTestUser,
  deleteTestUsers,
  FOREIGN_HOST,
  type TestUser,
} from '../../fixtures/auth';
import {
  activateTotp,
  bodyOf,
  call,
  COOKIE,
  deleteLoginFailures,
  deleteQueuedEmails,
  deviceHashOf,
  emailHashOf,
  insertLoginFailures,
  knownLoginsOf,
  loginFailuresOf,
  newDeviceId,
  sessionsOf,
  signIn,
  startTotpSignIn,
  statusAndCode,
} from '../../fixtures/auth-flows';
import { captureConsole, type Logged, withConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { FAILURE_CODE, pgFailure, withQueryFailure } from '../../fixtures/db-failure';

// Ritardo per email dei login con password (03 ACC-004, «per email», e §Better Auth, «Il ritardo per email di
// ACC-004»; ACC-T04, note (5) e (13) del piano). Un hook prima di sessionPolicy su /sign-in/email conta le righe di
// login_failures dell'email degli ultimi 15 minuti (n) e, con n ≥ 5, attende min(2^(n−4), 30) secondi prima di lasciar
// proseguire la richiesta, qualunque sia la password: il sesto tentativo attende 2 secondi. Un hook dopo scrive una riga
// solo quando l'endpoint risponde 401 INVALID_EMAIL_OR_PASSWORD (utente inesistente, senza password o password
// sbagliata, con la stessa risposta): gli altri errori non sono password sbagliate e non contano. Lo stesso hook cancella
// le righe dell'email a ogni login con password riuscito, anche quando la risposta è { twoFactorRedirect } di un utente
// con il TOTP. email_hash è l'HMAC-SHA-256 dell'email in minuscolo con una chiave derivata dal segreto di Better Auth
// (emailHashOf di tests/fixtures/auth-flows.ts, oracolo della formula). Le scritture dell'hook dopo non cambiano la
// risposta (se falliscono, il log ne scrive la causa senza l'indirizzo); il conteggio dell'hook prima, se fallisce,
// ferma la richiesta con 500. Il tempo si sposta scrivendo righe retrodatate con il proprietario (00 §5): in
// integrazione si provano i primi due ritardi (2 e 4 secondi, ciascuno con un limite superiore, così un'attesa fissa o
// un n sbagliato di uno non passano) e che durante l'attesa la richiesta non tiene connessioni del pool dell'app (nota
// (5): un timer JavaScript, mai pg_sleep né una transazione aperta); la formula intera sta nel test unitario
// (tests/unit/server/auth/login-failures.test.ts) e il login con passkey, che non tocca le righe, negli e2e. Le richieste
// vengono tutte dall'IP esente dal limitatore (nessun x-forwarded-for); ogni email è del file, che alla fine cancella le
// sue righe di login_failures.

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
/** Le email (e le stringhe mandate come email) usate dal file: le loro righe di login_failures si cancellano alla fine. */
const usedEmails = new Set<string>();

const WRONG_PASSWORD = 'password-sbagliata-di-prova';
const WRONG = { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' };
/** Il primo ritardo, quello del sesto tentativo (n = 5). */
const FIRST_DELAY_MS = 2_000;
/** Quattro fallimenti dentro la finestra di 15 minuti, da 14 minuti e mezzo a 2 minuti fa (secondi fa). */
const INSIDE_WINDOW = [14 * 60 + 30, 10 * 60, 5 * 60, 2 * 60];
/** Cinque fallimenti appena fuori dalla finestra, fra 15 minuti e 20 secondi e 16 minuti fa (secondi fa). */
const OUTSIDE_WINDOW = [15 * 60 + 20, 15 * 60 + 30, 15 * 60 + 40, 15 * 60 + 50, 16 * 60];
/** Cinque fallimenti recenti (secondi fa). */
const RECENT = [300, 240, 180, 120, 60];

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  usedEmails.add(user.email);
  return user;
}

/** Un'email che non è di nessun utente, diversa a ogni chiamata. */
function unknownEmail(label: string): string {
  const email = `prova-${label}-${randomUUID()}@prove.invalid`;
  usedEmails.add(email);
  return email;
}

beforeAll(async () => {
  // Il primo uso di Better Auth crea l'istanza, il contesto e le connessioni del pool: resta fuori dai tempi misurati.
  expect((await call('/get-session', { method: 'GET' })).status, 'get-session di riscaldamento').toBe(200);
});

afterEach(() => {
  // Anche dopo un test interrotto: nessun guasto del database e nessuno spy della console resta al test successivo.
  vi.restoreAllMocks();
});

afterAll(async () => {
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await deleteLoginFailures([...usedEmails]);
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

/** Un login con una password sbagliata per l'email data (stringa così com'è), dall'IP esente. */
function wrongSignIn(email: string, host?: string): Promise<Response> {
  usedEmails.add(email);
  return call('/sign-in/email', { host, body: { email, password: WRONG_PASSWORD } });
}

/** La risposta della richiesta e i millisecondi che ha impiegato. */
async function timed<T>(request: () => Promise<T>): Promise<{ result: T; ms: number }> {
  const started = performance.now();
  const result = await request();
  return { result, ms: performance.now() - started };
}

/** Le righe di login_failures dell'email scritte nell'ultimo minuto. */
async function recentFailuresOf(email: string): Promise<Date[]> {
  return (await loginFailuresOf(email)).filter((failedAt) => Date.now() - failedAt.getTime() < 60_000);
}

/** Nessuna riga della console contiene l'indirizzo, in qualunque maiuscolo, né il suo hash. */
function expectNoAddress(logged: Logged, email: string): void {
  const text = logged.all.join('\n');
  expect(text.toLowerCase(), 'nessuna riga con l’indirizzo').not.toContain(email.toLowerCase());
  expect(text, 'nessuna riga con l’hash dell’indirizzo').not.toContain(emailHashOf(email));
}

// --- Guasti delle istruzioni su login_failures ---

/** Le istruzioni degli hook su login_failures: il conteggio dell'hook prima, l'inserimento e la cancellazione dopo. */
type LoginFailuresStatement = 'conteggio' | 'inserimento' | 'cancellazione';

/** Il testo SQL e i parametri di una chiamata a pool.query: (testo, valori) oppure un oggetto con text e values. */
function queryParts(args: readonly unknown[]): { text: string; params: readonly unknown[] } {
  const [first, second] = args;
  const config = typeof first === 'object' && first !== null ? (first as { text?: unknown; values?: unknown }) : {};
  const text = typeof first === 'string' ? first : typeof config.text === 'string' ? config.text : '';
  const params = Array.isArray(second) ? second : Array.isArray(config.values) ? config.values : [];
  return { text, params };
}

/** Il tipo dell'istruzione su login_failures: inserimento, cancellazione, altrimenti la lettura del conteggio. */
function loginFailuresStatement(text: string): LoginFailuresStatement | undefined {
  if (!/login_failures/i.test(text)) return undefined;
  if (/\binsert\b/i.test(text)) return 'inserimento';
  if (/\bdelete\b/i.test(text)) return 'cancellazione';
  return 'conteggio';
}

/**
 * Esegue `run` con il pool dell'app che rifiuta, con l'errore di PostgreSQL di tests/fixtures/db-failure.ts, le sole
 * istruzioni del tipo dato su login_failures che hanno fra i parametri l'hash dell'email; le altre vanno avanti.
 * withQueryFailure guarda solo i parametri, e il conteggio dell'hook prima e le scritture dell'hook dopo portano lo
 * stesso hash: qui le distingue il testo SQL. Restituisce anche quante istruzioni ha rifiutato. Lo spy si ripristina
 * alla fine, solo se è ancora al suo posto, e comunque in afterEach.
 */
async function withLoginFailuresFailure<T>(
  statement: LoginFailuresStatement,
  emailHash: string,
  run: () => Promise<T>,
): Promise<{ result: T; rejected: number }> {
  const pool = getPool();
  const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
  let rejected = 0;
  const spy = vi.spyOn(pool, 'query').mockImplementation(((...args: unknown[]) => {
    const { text, params } = queryParts(args);
    if (loginFailuresStatement(text) === statement && params.includes(emailHash)) {
      rejected += 1;
      return Promise.reject(pgFailure());
    }
    return query(...args);
  }) as never);
  try {
    const result = await run();
    return { result, rejected };
  } finally {
    if (Object.is(pool.query, spy)) spy.mockRestore();
  }
}

describe('ritardo per email', () => {
  it('ACC-004: dopo 5 password sbagliate in 15 minuti il sesto tentativo per la stessa email attende 2 secondi e il settimo 4, senza tenere connessioni del database durante l’attesa; il quinto, con l’email in maiuscolo, non attende e scrive la riga con l’hash dell’email in minuscolo; anche i tentativi ritardati contano', async () => {
    const user = await newUser('ritardo');
    await insertLoginFailures(user.email, INSIDE_WINDOW);

    const fifth = await timed(() => wrongSignIn(user.email.toUpperCase()));
    expect(await statusAndCode(fifth.result), 'quinto tentativo').toEqual(WRONG);
    expect(fifth.ms, 'il quinto tentativo non attende').toBeLessThan(FIRST_DELAY_MS);
    expect(await loginFailuresOf(user.email), 'la riga del quinto tentativo, con l’hash dell’email').toHaveLength(5);
    expect(await recentFailuresOf(user.email), 'la riga nuova ha la data della richiesta').toHaveLength(1);

    // Il sesto: a metà dell'attesa il pool dell'app non ha connessioni in uso né richieste in coda (nota (5)).
    const sixthRequest = timed(() => wrongSignIn(user.email));
    await new Promise((resolve) => setTimeout(resolve, FIRST_DELAY_MS / 2));
    const pool = getPool();
    expect(
      { inUse: pool.totalCount - pool.idleCount, waiting: pool.waitingCount },
      'durante l’attesa nessuna connessione del pool dell’app è occupata',
    ).toEqual({ inUse: 0, waiting: 0 });
    const sixth = await sixthRequest;
    expect(await statusAndCode(sixth.result), 'sesto tentativo').toEqual(WRONG);
    expect(sixth.ms, 'il sesto tentativo attende almeno 2 secondi').toBeGreaterThanOrEqual(FIRST_DELAY_MS);
    expect(sixth.ms, 'il sesto tentativo attende 2 secondi, non di più').toBeLessThan(2 * FIRST_DELAY_MS);
    expect(await loginFailuresOf(user.email), 'anche il tentativo ritardato scrive la sua riga').toHaveLength(6);

    const seventh = await timed(() => wrongSignIn(user.email));
    expect(await statusAndCode(seventh.result), 'settimo tentativo').toEqual(WRONG);
    expect(seventh.ms, 'il settimo tentativo attende almeno 4 secondi').toBeGreaterThanOrEqual(2 * FIRST_DELAY_MS);
    expect(seventh.ms, 'il settimo tentativo attende 4 secondi, non di più').toBeLessThan(3 * FIRST_DELAY_MS);
    expect(await loginFailuresOf(user.email), 'la riga del settimo tentativo').toHaveLength(7);
  });

  it('ACC-004: dopo 5 fallimenti anche la password giusta attende almeno 2 secondi, ma entra e cancella le righe dell’email: chi sbaglia apposta rallenta l’account senza bloccarlo', async () => {
    const user = await newUser('ritardo-password-giusta');
    await insertLoginFailures(user.email, RECENT);
    const login = await timed(() => signIn(user));
    expect(login.ms, 'il login attende almeno 2 secondi').toBeGreaterThanOrEqual(FIRST_DELAY_MS);
    expect(login.result.response.status).toBe(200);
    expect(await loginFailuresOf(user.email), 'il login riuscito cancella le righe').toEqual([]);
  });

  it('ACC-004: le righe di più di 15 minuti fa non contano: con 5 fallimenti fra 15 e 16 minuti fa il tentativo non attende e scrive la sua riga', async () => {
    const user = await newUser('ritardo-finestra');
    await insertLoginFailures(user.email, OUTSIDE_WINDOW);
    const attempt = await timed(() => wrongSignIn(user.email));
    expect(await statusAndCode(attempt.result)).toEqual(WRONG);
    expect(attempt.ms, 'il tentativo non attende').toBeLessThan(FIRST_DELAY_MS);
    expect(await loginFailuresOf(user.email), 'le cinque righe vecchie e quella nuova').toHaveLength(6);
    expect(await recentFailuresOf(user.email), 'la riga nuova').toHaveLength(1);
  });

  it('ACC-004: i fallimenti contano per email: con 5 fallimenti recenti di un’altra email il tentativo non attende, e la sua riga è solo della sua email', async () => {
    const user = await newUser('ritardo-altra-email');
    const other = unknownEmail('altra-email');
    await insertLoginFailures(other, RECENT);
    const attempt = await timed(() => wrongSignIn(user.email));
    expect(await statusAndCode(attempt.result)).toEqual(WRONG);
    expect(attempt.ms, 'il tentativo non attende').toBeLessThan(FIRST_DELAY_MS);
    expect(await loginFailuresOf(user.email), 'la riga del tentativo').toHaveLength(1);
    expect(await loginFailuresOf(other), 'le righe dell’altra email restano cinque').toHaveLength(5);
  });
});

describe('righe di login_failures', () => {
  it('ACC-004: solo il 401 INVALID_EMAIL_OR_PASSWORD scrive una riga: un’email sconosciuta sì, anche su admin; un’email malformata (400 INVALID_EMAIL), un corpo senza password (400 VALIDATION_ERROR), una password troppo lunga (400 PASSWORD_TOO_LONG), un’origine estranea (403) e un’email che non è una stringa (400 VALIDATION_ERROR) no', async () => {
    const unknown = unknownEmail('sconosciuta');
    expect(await statusAndCode(await wrongSignIn(unknown)), 'email sconosciuta').toEqual(WRONG);
    expect(await loginFailuresOf(unknown), 'riga dell’email sconosciuta').toHaveLength(1);
    expect(await statusAndCode(await wrongSignIn(unknown, ADMIN_HOST)), 'su admin').toEqual(WRONG);
    expect(await loginFailuresOf(unknown), 'anche su admin').toHaveLength(2);

    const malformed = `non-una-email-${randomUUID()}`;
    expect(await statusAndCode(await wrongSignIn(malformed)), 'email malformata').toEqual({
      status: 400,
      code: 'INVALID_EMAIL',
    });
    expect(await loginFailuresOf(malformed), 'email malformata').toEqual([]);

    const withoutPassword = unknownEmail('senza-password');
    const noPassword = await call('/sign-in/email', { body: { email: withoutPassword } });
    expect(await statusAndCode(noPassword), 'corpo senza password').toEqual({ status: 400, code: 'VALIDATION_ERROR' });

    const longPassword = unknownEmail('password-lunga');
    const tooLong = await call('/sign-in/email', { body: { email: longPassword, password: 'x'.repeat(200) } });
    expect(await statusAndCode(tooLong), 'password troppo lunga').toEqual({ status: 400, code: 'PASSWORD_TOO_LONG' });

    const foreignOrigin = unknownEmail('origine-estranea');
    const foreign = await call('/sign-in/email', {
      origin: `http://${FOREIGN_HOST}`,
      body: { email: foreignOrigin, password: WRONG_PASSWORD },
    });
    expect(foreign.status, 'origine di un sito di negozio').toBe(403);

    // L'hook prima legge l'email solo se è una stringa: la richiesta arriva alla validazione dell'endpoint.
    const notString = await call('/sign-in/email', { body: { email: 12345, password: WRONG_PASSWORD } });
    expect(await statusAndCode(notString), 'email che non è una stringa').toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
    });

    // Controllo: per le stesse email un 401 scrive una riga sola, quindi le richieste di prima non ne hanno scritte.
    for (const email of [withoutPassword, longPassword, foreignOrigin]) {
      expect(await loginFailuresOf(email), `${email} prima del controllo`).toEqual([]);
      expect(await statusAndCode(await wrongSignIn(email)), email).toEqual(WRONG);
      expect(await loginFailuresOf(email), email).toHaveLength(1);
    }
  });

  it('ACC-004: un login con password riuscito cancella tutte le righe della sua email, anche quelle fuori dalla finestra, e non tocca quelle di un’altra email', async () => {
    const user = await newUser('login-azzera');
    const other = unknownEmail('login-azzera-altra');
    await insertLoginFailures(user.email, [20 * 60, 300, 120]);
    await insertLoginFailures(other, [300, 120]);
    const { response } = await signIn(user);
    expect(response.status).toBe(200);
    expect(await loginFailuresOf(user.email), 'righe dell’email del login').toEqual([]);
    expect(await loginFailuresOf(other), 'righe dell’altra email').toHaveLength(2);
  });

  it('ACC-004: anche il login con la password giusta di un utente con il TOTP, che risponde { twoFactorRedirect } e chiede ancora il codice, cancella le righe della sua email', async () => {
    const user = await newUser('login-azzera-totp');
    await activateTotp(owner(), user);
    await insertLoginFailures(user.email, [300, 240, 180]);
    const { response } = await startTotpSignIn(user);
    expect(await bodyOf(response), 'serve ancora il secondo fattore').toMatchObject({ twoFactorRedirect: true });
    expect(await loginFailuresOf(user.email)).toEqual([]);
  });
});

describe('guasti del database', () => {
  it('ACC-004 00§4.2: se la riga del fallimento non si scrive la risposta resta 401 INVALID_EMAIL_OR_PASSWORD e il log ha la causa senza l’indirizzo; senza il guasto il tentativo seguente scrive la riga', async () => {
    const user = await newUser('riga-non-scritta');
    const {
      result: { response, logged },
      rejected,
    } = await withLoginFailuresFailure('inserimento', emailHashOf(user.email), () =>
      withConsole(() => wrongSignIn(user.email)),
    );
    expect(rejected, 'l’inserimento della riga è stato tentato e rifiutato').toBe(1);
    expect(await statusAndCode(response)).toEqual(WRONG);
    expect(await loginFailuresOf(user.email), 'nessuna riga').toEqual([]);
    expect(
      logged.errors.some((line) => line.includes(FAILURE_CODE)),
      `una riga di console.error con la causa (codice ${FAILURE_CODE})`,
    ).toBe(true);
    expectNoAddress(logged, user.email);

    expect(await statusAndCode(await wrongSignIn(user.email)), 'senza il guasto').toEqual(WRONG);
    expect(await loginFailuresOf(user.email), 'senza il guasto').toHaveLength(1);
  });

  it('ACC-004 00§4.2: se la cancellazione delle righe non riesce il login con password riesce lo stesso, con la sessione, le righe restano e il log ha la causa senza l’indirizzo', async () => {
    const user = await newUser('righe-non-cancellate');
    await insertLoginFailures(user.email, [120]);
    const {
      result: { result: login, logged },
      rejected,
    } = await withLoginFailuresFailure('cancellazione', emailHashOf(user.email), () =>
      captureConsole(() => signIn(user)),
    );
    expect(rejected, 'la cancellazione delle righe è stata tentata e rifiutata').toBe(1);
    expect(login.response.status).toBe(200);
    expect(cookiePair(login.response, COOKIE.session), 'cookie della sessione').toBeDefined();
    expect(await loginFailuresOf(user.email), 'la riga resta').toHaveLength(1);
    expect(
      logged.errors.some((line) => line.includes(FAILURE_CODE)),
      `una riga di console.error con la causa (codice ${FAILURE_CODE})`,
    ).toBe(true);
    expectNoAddress(logged, user.email);
  });

  it('ACC-004 00§4.2: se il conteggio dei fallimenti non riesce la richiesta si ferma con 500: anche con la password giusta non nasce nessuna sessione, e il log non ha l’indirizzo', async () => {
    const user = await newUser('conteggio-non-riuscito');
    const {
      result: { response, logged },
      rejected,
    } = await withLoginFailuresFailure('conteggio', emailHashOf(user.email), () =>
      withConsole(() => call('/sign-in/email', { body: { email: user.email, password: user.password } })),
    );
    expect(rejected, 'il conteggio è stato tentato e rifiutato').toBe(1);
    expect(response.status).toBe(500);
    expect(cookiePair(response, COOKIE.session), 'nessun cookie di sessione').toBeUndefined();
    expect(await sessionsOf(owner(), user.id), 'nessuna sessione').toEqual([]);
    expectNoAddress(logged, user.email);
  });
});

// L'ordine degli hook dopo /sign-in/email (03, note (5) e (9) del piano di ACC-T04): la pulizia di login_failures
// viene prima dell'hook di ACC-005, l'ultimo, così un errore di quest'ultimo (500 a sessione già creata) non lascia le
// righe dell'email, che ritarderebbero per errore il login con password seguente.
describe('ordine degli hook dopo il login con password', () => {
  it('ACC-004 ACC-005: se l’istruzione del browser nuovo fallisce in un login con password riuscito la risposta è 500, ma le righe di login_failures dell’email sono già cancellate e la coppia del browser non c’è', async () => {
    const user = await newUser('ordine-hook');
    await insertLoginFailures(user.email, [300, 120]);
    // Un __Host-known ben formato che non è in known_logins: ACC-005 riusa l'identificativo, e il guasto colpisce solo
    // l'istruzione con il suo hash fra i parametri (mai una condizione sull'id dell'utente).
    const id = newDeviceId();
    const { result: response, logged } = await captureConsole(() =>
      withQueryFailure(
        (params) => params.includes(deviceHashOf(id)),
        () =>
          call('/sign-in/email', {
            cookie: `${COOKIE.known}=${id}`,
            body: { email: user.email, password: user.password, rememberMe: true },
          }),
      ),
    );
    expect(response.status, 'l’istruzione del browser nuovo fallisce').toBe(500);
    expect(await loginFailuresOf(user.email), 'le righe dell’email sono già cancellate').toEqual([]);
    expect(await knownLoginsOf(user.id), 'nessuna coppia del browser').not.toContain(deviceHashOf(id));
    expectNoAddress(logged, user.email);
    expect(logged.all.join('\n'), 'nessuna riga con l’identificativo del browser').not.toContain(id);
  });
});

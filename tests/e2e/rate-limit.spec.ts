import { randomBytes, randomUUID } from 'node:crypto';
import { normalizeIP } from '@better-auth/core/utils/ip';
import { expect, test } from '@playwright/test';
import { deleteLoginFailures } from './support/login-failures';
import { closeOwnerPool, ownerPool } from './support/owner-pool';
import { type RawReply, rawRequest } from './support/raw-request';

// L'IP che vede il server degli e2e (03 ACC-004, r. 28; ACC-T04, note (4) e (13) del piano): la prova dal vivo, che
// gira nella suite intera. Il server di Playwright ascolta su localhost (`next dev -H localhost`): dove localhost si
// risolve solo in 127.0.0.1 (yoo, joo) ogni connessione arriva da 127.0.0.1, che Next.js scrive in x-forwarded-for
// solo se il client non manda l'header. È l'IP della chiave del limitatore di Better Auth (`<ip>|<percorso>` della
// tabella rateLimit), e AUTH_RATE_LIMIT_TEST_ALLOW_IP di .env.test lo esenta da ogni regola: se le richieste senza
// header ricevono 429, il server vede un altro indirizzo (per esempio ::1), e la variabile va scritta nella forma di
// quell'indirizzo (03 r. 28). Con un x-forwarded-for di un solo indirizzo il server vede quello: un /64 nuovo del
// prefisso di documentazione 2001:db8::/32 (Better Auth conta gli IPv6 per /64), mai esente, con le sue righe di
// rateLimit cancellate prima e dopo (restano fino a 15 minuti). Un header con due indirizzi ricadrebbe su 127.0.0.1,
// esente, e qui non si usa. Le richieste sono login con email sconosciute tutte diverse (401
// INVALID_EMAIL_OR_PASSWORD), così il ritardo per email non scatta; alla fine se ne cancellano le righe di
// login_failures, con email_hash calcolato con la formula della specifica (support/login-failures.ts).

const APP_HOST = 'app.localhost:3000';
const APP_ORIGIN = 'http://app.localhost:3000';
/** La finestra della regola di /sign-in/email (10 richieste ogni 15 minuti), in secondi. */
const WINDOW_SECONDS = 900;
const INVALID_LOGIN = { status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' };

const usedEmails: string[] = [];
const usedIps: string[] = [];

/** Un IP che il limitatore non esenta: un /64 casuale del prefisso di documentazione 2001:db8::/32. */
function testIp(): string {
  const group = () => randomBytes(2).toString('hex');
  return `2001:db8:${group()}:${group()}::1`;
}

/** La chiave di rateLimit dell'IP per il percorso: l'IP normalizzato come fa Better Auth (/64 per gli IPv6). */
const rateLimitKey = (ip: string, path: string) => `${normalizeIP(ip)}|${path}`;

async function deleteRateLimitRows(ip: string): Promise<void> {
  await ownerPool().query('DELETE FROM public."rateLimit" WHERE "key" LIKE $1', [rateLimitKey(ip, '%')]);
}

/** Il contatore della riga di rateLimit dell'IP per il percorso, o undefined se la riga non c'è. */
async function rateLimitCount(ip: string, path: string): Promise<number | undefined> {
  const result = await ownerPool().query<{ count: number }>('SELECT "count" FROM public."rateLimit" WHERE "key" = $1', [
    rateLimitKey(ip, path),
  ]);
  return result.rows[0]?.count;
}

/** Un IP non esente nuovo, con le sue righe di rateLimit cancellate prima dell'uso. */
async function freshIp(): Promise<string> {
  const ip = testIp();
  usedIps.push(ip);
  await deleteRateLimitRows(ip);
  return ip;
}

/** Un'email che non è di nessun utente, diversa a ogni chiamata. */
function unknownEmail(): string {
  const email = `prova-e2e-limite-${randomUUID()}@prove.invalid`;
  usedEmails.push(email);
  return email;
}

/** Un login con un'email sconosciuta, con l'x-forwarded-for dato (un solo indirizzo) o senza. */
function wrongSignIn(ip?: string): Promise<RawReply> {
  return rawRequest({
    host: APP_HOST,
    path: '/api/auth/sign-in/email',
    method: 'POST',
    headers: {
      origin: APP_ORIGIN,
      'content-type': 'application/json',
      ...(ip === undefined ? {} : { 'x-forwarded-for': ip }),
    },
    body: JSON.stringify({ email: unknownEmail(), password: 'password-sbagliata-di-prova' }),
  });
}

/** Lo stato e il codice d'errore della risposta. */
function outcomeOf(reply: RawReply): { status: number; code: unknown } {
  let body: { code?: unknown } | null = null;
  try {
    body = JSON.parse(reply.body) as { code?: unknown } | null;
  } catch {
    body = null;
  }
  return { status: reply.status, code: body?.code };
}

function headerOf(reply: RawReply, name: string): string | undefined {
  const value = reply.headers[name];
  return Array.isArray(value) ? value.join(', ') : value;
}

test.afterAll(async () => {
  await deleteLoginFailures(usedEmails);
  for (const ip of usedIps) await deleteRateLimitRows(ip);
  await closeOwnerPool();
});

test('ACC-004: l’IP visto dal server: 11 POST /api/auth/sign-in/email senza x-forwarded-for, dall’IP esente, arrivano tutte all’endpoint (401, mai 429); con un x-forwarded-for di un solo indirizzo di documentazione le prime 10 arrivano all’endpoint e l’undicesima riceve il 429 del limitatore, senza codice e con X-Retry-After, e la riga di rateLimit del /64 di quell’indirizzo conta 10 richieste', async () => {
  for (let attempt = 1; attempt <= 11; attempt += 1) {
    expect(
      outcomeOf(await wrongSignIn()),
      `senza x-forwarded-for, richiesta ${attempt} di 11: con 429 il server non vede l’IP di AUTH_RATE_LIMIT_TEST_ALLOW_IP`,
    ).toEqual(INVALID_LOGIN);
  }

  const ip = await freshIp();
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    expect(outcomeOf(await wrongSignIn(ip)), `x-forwarded-for di un solo indirizzo, richiesta ${attempt}`).toEqual(
      INVALID_LOGIN,
    );
  }
  const limited = await wrongSignIn(ip);
  expect(outcomeOf(limited), 'l’undicesima richiesta in 15 minuti: il 429 del limitatore, senza codice').toEqual({
    status: 429,
    code: undefined,
  });
  const retryAfter = headerOf(limited, 'x-retry-after');
  expect(retryAfter, 'X-Retry-After in secondi').toMatch(/^[1-9][0-9]*$/);
  expect(Number(retryAfter), 'non oltre la finestra di 15 minuti').toBeLessThanOrEqual(WINDOW_SECONDS);
  expect(
    await rateLimitCount(ip, '/sign-in/email'),
    'la chiave del limitatore è il /64 dell’indirizzo dell’header: 10 richieste contate',
  ).toBe(10);
});

import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { deleteLoginFailures } from './support/login-failures';
import { closeOwnerPool } from './support/owner-pool';
import { type RawReply, rawRequest } from './support/raw-request';

// Le intestazioni di sicurezza con l'app vera (08 OPS-040 e §Intestazioni di sicurezza; OPS-T09, note del piano). Il
// server è `next dev` di Playwright (NODE_ENV=development, quindi con 'unsafe-eval' in script-src), con negozio-a del
// progetto `fixture-shops`. Le pagine HTML delle quattro aree, la pagina 404 e /favicon.ico aperto come pagina (che
// prima di OPS-T09 il matcher del proxy saltava) devono avere:
// - nella risposta, la CSP con il nonce e le altre tre intestazioni (X-Content-Type-Options, Referrer-Policy,
//   Permissions-Policy);
// - nell'HTML, lo stesso nonce su ogni tag <script> (Next.js lo prende dalla CSP della richiesta che gli passa il proxy);
// - nel browser, nessuna violazione della CSP e gli script di Next.js eseguiti (window.next.appDir, impostato da
//   app-bootstrap), e sulla pagina di login di app un modulo che risponde: la password sbagliata mostra il messaggio
//   del progetto, che arriva solo con JavaScript e fetch verso lo stesso host.
// La forma di produzione (senza 'unsafe-eval', con gli host di Sentry e dell'archivio) la provano i test unitari e la
// lista di controllo docs/verifiche/ops-t09.md sul server di test.

interface HtmlPage {
  label: string;
  host: string;
  path: string;
}

const PAGES: readonly HtmlPage[] = [
  { label: 'app, /accedi', host: 'app.localhost:3000', path: '/accedi' },
  { label: 'pannello, /accedi', host: 'admin.localhost:3000', path: '/accedi' },
  { label: 'prodotto, / (area ancora vuota: la pagina 404)', host: 'localhost:3000', path: '/' },
  { label: 'sito di negozio-a, /', host: 'negozio-a.localhost:3000', path: '/' },
  { label: 'app, una pagina che non esiste (404)', host: 'app.localhost:3000', path: '/pagina-che-non-esiste-ops-t09' },
  { label: 'app, /favicon.ico aperto come pagina', host: 'app.localhost:3000', path: '/favicon.ico' },
];

/** Gli header di una navigazione del browser verso una pagina. */
const DOCUMENT_HEADERS = {
  accept: 'text/html,application/xhtml+xml',
  'sec-fetch-dest': 'document',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-site': 'none',
} as const;

const OTHER_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
} as const;

const STRIPE_ORIGINS = ['https://checkout.stripe.com', 'https://billing.stripe.com', 'https://invoice.stripe.com'];

/** Le direttive della CSP, ciascuna con le sue sorgenti. */
function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .filter((words) => words[0] !== '')
      .map(([name = '', ...sources]) => [name, sources]),
  );
}

/** Il nonce di script-src, dopo aver controllato la forma della CSP di sviluppo. */
function expectDevelopmentPolicy(policy: string | undefined, label: string): string {
  expect(policy, `${label}: Content-Security-Policy`).toBeTruthy();
  const parsed = directives(policy ?? '');
  const scriptSrc = parsed.get('script-src') ?? [];
  const nonces = scriptSrc.filter((source) => /^'nonce-[A-Za-z0-9+/]{22}=='$/.test(source));
  expect(nonces, `${label}: un nonce di 16 byte in script-src`).toHaveLength(1);
  expect(scriptSrc, `${label}: script-src`).toEqual(["'self'", nonces[0], "'strict-dynamic'", "'unsafe-eval'"]);
  expect(parsed.get('default-src'), `${label}: default-src`).toEqual(["'self'"]);
  expect(parsed.get('style-src'), `${label}: style-src`).toEqual(["'self'", "'unsafe-inline'"]);
  expect(parsed.get('img-src')?.slice(0, 3), `${label}: img-src`).toEqual(["'self'", 'data:', 'blob:']);
  expect(parsed.get('connect-src'), `${label}: connect-src (DSN segnaposto)`).toEqual(["'self'"]);
  expect(parsed.get('frame-ancestors'), `${label}: frame-ancestors`).toEqual(["'none'"]);
  expect(parsed.get('base-uri'), `${label}: base-uri`).toEqual(["'self'"]);
  expect(parsed.get('form-action'), `${label}: form-action`).toEqual(["'self'", ...STRIPE_ORIGINS]);
  return (nonces[0] ?? '').slice("'nonce-".length, -1);
}

function header(reply: RawReply, name: string): string | undefined {
  const value = reply.headers[name];
  return Array.isArray(value) ? value.join(', ') : value;
}

/** Registra le violazioni della CSP della pagina (evento securitypolicyviolation e messaggi «Refused to …»). */
async function watchViolations(page: Page): Promise<() => Promise<string[]>> {
  const consoleMessages: string[] = [];
  page.on('console', (message) => {
    if (/content security policy|refused to/i.test(message.text())) consoleMessages.push(message.text());
  });
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __cspViolations?: string[] }).__cspViolations = seen;
    document.addEventListener('securitypolicyviolation', (event) => {
      seen.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  return async () => [
    ...consoleMessages,
    ...(await page.evaluate(() => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [])),
  ];
}

const createdEmails: string[] = [];

test.afterAll(async () => {
  await deleteLoginFailures(createdEmails);
  await closeOwnerPool();
});

test.describe('risposte HTML', () => {
  for (const page of PAGES) {
    test(`OPS-040: ${page.label}: la risposta ha la CSP con il nonce e le altre intestazioni, e ogni <script> dell’HTML ha lo stesso nonce`, async () => {
      const reply = await rawRequest({ host: page.host, path: page.path, headers: DOCUMENT_HEADERS });
      expect(header(reply, 'content-type'), `${page.label}: una pagina HTML`).toMatch(/^text\/html\b/);
      const nonce = expectDevelopmentPolicy(header(reply, 'content-security-policy'), page.label);
      for (const [name, value] of Object.entries(OTHER_HEADERS)) {
        expect(header(reply, name), `${page.label}: ${name}`).toBe(value);
      }
      const scripts = reply.body.match(/<script\b[^>]*>/g) ?? [];
      expect(scripts.length, `${page.label}: script di Next.js nell'HTML`).toBeGreaterThan(0);
      for (const tag of scripts) expect(tag, `${page.label}: nonce dello script`).toContain(` nonce="${nonce}"`);
    });
  }

  test('OPS-040: il nonce cambia a ogni richiesta della stessa pagina', async () => {
    const nonces = new Set<string>();
    for (let index = 0; index < 3; index += 1) {
      const reply = await rawRequest({ host: 'app.localhost:3000', path: '/accedi', headers: DOCUMENT_HEADERS });
      nonces.add(expectDevelopmentPolicy(header(reply, 'content-security-policy'), `app, /accedi (${index + 1})`));
    }
    expect(nonces.size).toBe(3);
  });

  test('OPS-040: una CSP mandata dal client non cambia il nonce delle pagine', async () => {
    const reply = await rawRequest({
      host: 'app.localhost:3000',
      path: '/accedi',
      headers: { ...DOCUMENT_HEADERS, 'content-security-policy': "script-src 'nonce-SCELTO-DAL-CLIENT'" },
    });
    const nonce = expectDevelopmentPolicy(header(reply, 'content-security-policy'), 'app, /accedi');
    expect(nonce).not.toBe('SCELTO-DAL-CLIENT');
    expect(reply.body).not.toContain('SCELTO-DAL-CLIENT');
  });
});

test.describe('nel browser', () => {
  for (const entry of PAGES) {
    test(`OPS-040: ${entry.label}: nel browser nessuna violazione della CSP e gli script di Next.js partono`, async ({
      page,
    }) => {
      const violations = await watchViolations(page);
      const response = await page.goto(`http://${entry.host}${entry.path}`);
      expectDevelopmentPolicy((await response?.headerValue('content-security-policy')) ?? undefined, entry.label);
      await page.waitForFunction(() => (window as unknown as { next?: { appDir?: boolean } }).next?.appDir === true);
      await page.waitForLoadState('load');
      expect(await violations(), `${entry.label}: violazioni della CSP`).toEqual([]);
    });
  }

  test('OPS-040: con la CSP il modulo di login di app risponde: una password sbagliata mostra il messaggio del progetto', async ({
    page,
  }) => {
    const email = `prova-csp-${randomUUID().slice(0, 8)}@prove.invalid`;
    createdEmails.push(email);
    const violations = await watchViolations(page);
    await page.goto('http://app.localhost:3000/accedi');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('password-sbagliata-ops-t09');
    await page.getByRole('button', { name: 'Entra', exact: true }).click();
    await expect(page.getByText('Email o password non corrette.')).toBeVisible();
    expect(await violations()).toEqual([]);
  });
});

// Collaudo della fase 0, prove C16, C18 e C22 (09; COL-T01, note del piano): l'esportazione completa del titolare di A,
// le intestazioni di sicurezza di produzione e il rifiuto di una POST da un altro sottodominio.
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { readZip } from '../../fixtures/zip';
import { app, heading, shopPage, signIn } from './support/accesso';
import { collaudoOrigins } from './support/configurazione';
import { exportRows, requestExport, waitForReadyExport } from './support/esportazione';
import { markMailboxes, waitForEmail } from './support/posta';
import { readState, shopOf } from './support/stato';

test.describe.configure({ mode: 'serial' });

test('C16 OPS-030 OPS-031 OPS-032: il titolare di A esporta tutti i dati, riceve l’email e scarica lo ZIP, con CSV e JSON e senza ciphertext', async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const shop = shopOf(readState(), 'a');
  const context = await browser.newContext({ acceptDownloads: true });
  try {
    const page = await context.newPage();
    await signIn(page, shop.owner, `/n/${shop.slug}`);
    await page.waitForURL(shopPage(shop.slug));
    const mark = await markMailboxes();
    const before = await requestExport(page, shop.slug);
    await waitForReadyExport(page, shop.slug, before);
    await waitForEmail({
      to: shop.owner.email,
      subject: `L'esportazione dei dati di ${shop.name} è pronta`,
      after: mark,
    });

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      exportRows(page, 'Pronta').first().getByRole('link', { name: 'Scarica', exact: true }).click(),
    ]);
    const path = await download.path();
    const entries = readZip(await readFile(path));
    const names = [...entries.keys()];
    expect(
      names.some((name) => name.endsWith('.csv')),
      'almeno un CSV',
    ).toBe(true);
    expect(
      names.some((name) => name.endsWith('.json')),
      'almeno un JSON',
    ).toBe(true);
    for (const [name, content] of entries) {
      expect(name.toLowerCase(), 'nessun nome con ciphertext').not.toContain('ciphertext');
      expect(content.toString('utf8').toLowerCase().includes('ciphertext'), `${name} senza ciphertext`).toBe(false);
    }
  } finally {
    await context.close();
  }
});

test('C18 OPS-040 DOM-009: gestionale, pannello, sito del negozio e sito del prodotto rispondono con le intestazioni di sicurezza di produzione', async ({
  request,
}) => {
  const origins = collaudoOrigins();
  const shop = shopOf(readState(), 'a');
  const pages = [
    `${origins.app}/accedi`,
    `${origins.admin}/accedi`,
    `${origins.shop(shop.slug)}/`,
    // In fase 0 il sito del prodotto ha solo le pagine di OPS-T11: la pagina iniziale non esiste ancora (404).
    `${origins.product}/condizioni`,
  ];
  for (const url of pages) {
    const response = await request.get(url);
    expect(response.status(), url).toBe(200);
    const headers = response.headers();
    const csp = headers['content-security-policy'] ?? '';
    const directives = new Map(
      csp
        .split(';')
        .map((part) => part.trim().split(/\s+/))
        .filter((words) => words[0] !== undefined && words[0] !== '')
        .map((words) => [words[0]!, words.slice(1)] as const),
    );
    expect(directives.get('default-src'), `${url}: default-src`).toEqual(["'self'"]);
    const scripts = directives.get('script-src') ?? [];
    expect(scripts, `${url}: script-src con il nonce`).toEqual(
      expect.arrayContaining(["'self'", "'strict-dynamic'", expect.stringMatching(/^'nonce-[A-Za-z0-9+/=]+'$/)]),
    );
    expect(scripts, `${url}: niente 'unsafe-eval' in produzione`).not.toContain("'unsafe-eval'");
    expect(directives.get('frame-ancestors'), `${url}: frame-ancestors`).toEqual(["'none'"]);
    expect(
      (directives.get('connect-src') ?? []).some((source) =>
        /^https:\/\/[a-z0-9.-]*ingest[a-z0-9.-]*\.sentry\.io$/.test(source),
      ),
      `${url}: Sentry in connect-src`,
    ).toBe(true);
    expect(headers['x-content-type-options'], `${url}: nosniff`).toBe('nosniff');
    expect(headers['referrer-policy'], `${url}: referrer-policy`).toBe('strict-origin-when-cross-origin');
    expect(headers['permissions-policy'], `${url}: permissions-policy`).toBe(
      'camera=(), microphone=(), geolocation=()',
    );
    expect(headers['strict-transport-security'], `${url}: HSTS di Caddy`).toBe('max-age=31536000; includeSubDomains');
  }
});

test('C22 NEG-011: una POST verso il gestionale da una pagina di un altro sottodominio, con i cookie validi del titolare di A, riceve 403 e la sessione resta', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const origins = collaudoOrigins();
  const shop = shopOf(readState(), 'a');
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await signIn(page, shop.owner, `/n/${shop.slug}`);
    await page.waitForURL(shopPage(shop.slug));

    // Una pagina servita sotto il sottodominio del negozio (contenuto scritto qui, senza la CSP del sito, che non
    // ammetterebbe il modulo): il browser manda la POST con l'Origin del sottodominio e i cookie del gestionale, che
    // per lo stesso sito partono anche con SameSite.
    const attacker = `${origins.shop(shop.slug)}/collaudo-c22`;
    const signOutUrl = `${app()}/api/auth/sign-out`;
    await page.route(attacker, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><title>C22</title><form method="post" action="${signOutUrl}"><button>Invia</button></form>`,
      }),
    );
    await page.goto(attacker);
    const [answer] = await Promise.all([
      page.waitForResponse((response) => response.url() === signOutUrl && response.request().method() === 'POST'),
      page.getByRole('button', { name: 'Invia' }).click(),
    ]);
    expect((await answer.request().allHeaders()).origin, 'l’Origin del sottodominio').toBe(origins.shop(shop.slug));
    expect(answer.status(), 'la POST da un altro sottodominio').toBe(403);
    await page.unroute(attacker);

    await page.goto(shopPage(shop.slug));
    await expect(heading(page, shop.name), 'la sessione del titolare resta').toBeVisible();
    expect(new URL(page.url()).pathname).toBe(`/n/${shop.slug}`);
  } finally {
    await context.close();
  }
});

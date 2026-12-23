import { expect, type Page, type Request, test } from '@playwright/test';

// ACC-015 (03; ACC-T08, note del piano, punti 3 e 4): un modulo delle credenziali inviato prima che la pagina abbia il
// suo JavaScript non mette i campi nell'indirizzo. Con le richieste a /_next/static/ bloccate la pagina resta l'HTML del
// server, senza idratazione: i pulsanti delle azioni sono disattivati, e Invio da un campo non invia nulla (l'HTML non
// fa l'invio implicito se il pulsante predefinito è disattivato; con method="post" i campi andrebbero comunque nel
// corpo). Dopo l'idratazione, senza il blocco, i pulsanti si attivano (gli altri e2e dell'accesso e del recupero ci
// cliccano sopra).

const APP = 'http://app.localhost:3000';
const EMAIL = 'nessuno@prove.invalid';
const PASSWORD = 'password-che-non-deve-uscire';

/**
 * Blocca il JavaScript (e il resto di /_next/static/) della pagina: resta l'HTML del server. Conta le richieste
 * bloccate, per controllare che il blocco abbia davvero valso (quarta revisione di ACC-T08).
 */
async function withoutJavaScript(page: Page): Promise<{ blocked: number }> {
  const counter = { blocked: 0 };
  await page.route('**/_next/static/**', (route) => {
    counter.blocked += 1;
    return route.abort();
  });
  return counter;
}

/**
 * Le richieste che la pagina fa da qui in poi, tranne quelle bloccate di /_next/static/. Dopo Invio deve restare vuoto:
 * senza JavaScript non parte nulla, mentre una pagina idratata farebbe partire l'accesso o il link con una richiesta
 * all'API (un pulsante disattivato dopo l'attesa non basta a distinguerle: con il JavaScript resta disattivato
 * finché la richiesta è in corso; quarta revisione di ACC-T08).
 */
function requestsFrom(page: Page): string[] {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (!new URL(request.url()).pathname.startsWith('/_next/static/')) {
      requests.push(`${request.method()} ${request.url()}`);
    }
  });
  return requests;
}

/** Le richieste della pagina che portano email o password nella query dell'indirizzo. */
function leakingRequests(page: Page): Request[] {
  const leaks: Request[] = [];
  page.on('request', (request) => {
    const query = new URL(request.url()).searchParams;
    if (query.has('email') || query.has('password') || request.url().includes(encodeURIComponent(EMAIL))) {
      leaks.push(request);
    }
  });
  return leaks;
}

/** Il tempo in cui un invio, se partisse, sarebbe già partito: qui si controlla che non succeda nulla. */
const NOTHING_HAPPENS_MS = 1_000;

test.describe('moduli delle credenziali prima dell’idratazione (ACC-015)', () => {
  test('ACC-015: su /accedi senza JavaScript «Entra» ed «Entra con la passkey» sono disattivati, e Invio nel campo della password non cambia l’indirizzo né manda email o password nella query', async ({
    page,
  }) => {
    const javaScript = await withoutJavaScript(page);
    const leaks = leakingRequests(page);
    await page.goto(`${APP}/accedi`);
    await expect(page.getByRole('button', { name: 'Entra', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Entra con la passkey' })).toBeDisabled();
    await page.getByLabel('Email', { exact: true }).fill(EMAIL);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    const afterEnter = requestsFrom(page);
    await page.getByLabel('Password', { exact: true }).press('Enter');
    await page.waitForTimeout(NOTHING_HAPPENS_MS);
    expect(javaScript.blocked).toBeGreaterThan(0);
    expect(afterEnter).toEqual([]);
    expect(page.url()).toBe(`${APP}/accedi`);
    expect(leaks.map((request) => request.url())).toEqual([]);
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue(PASSWORD);
  });

  test('ACC-015: su /recupera-password senza JavaScript «Invia il link» è disattivato, e Invio nel campo dell’email non cambia l’indirizzo né manda l’email nella query', async ({
    page,
  }) => {
    const javaScript = await withoutJavaScript(page);
    const leaks = leakingRequests(page);
    await page.goto(`${APP}/recupera-password`);
    await expect(page.getByRole('button', { name: 'Invia il link' })).toBeDisabled();
    await page.getByLabel('Email', { exact: true }).fill(EMAIL);
    const afterEnter = requestsFrom(page);
    await page.getByLabel('Email', { exact: true }).press('Enter');
    await page.waitForTimeout(NOTHING_HAPPENS_MS);
    expect(javaScript.blocked).toBeGreaterThan(0);
    expect(afterEnter).toEqual([]);
    expect(page.url()).toBe(`${APP}/recupera-password`);
    expect(leaks.map((request) => request.url())).toEqual([]);
  });

  test('ACC-015: con il JavaScript, dopo l’idratazione, i pulsanti di /accedi e /recupera-password si attivano', async ({
    page,
  }) => {
    await page.goto(`${APP}/accedi`);
    await expect(page.getByRole('button', { name: 'Entra', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Entra con la passkey' })).toBeEnabled();
    await page.goto(`${APP}/recupera-password`);
    await expect(page.getByRole('button', { name: 'Invia il link' })).toBeEnabled();
  });
});

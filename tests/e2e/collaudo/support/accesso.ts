// Accesso degli account di prova nel collaudo (03): login con password e codice TOTP, uscita dalla pagina Sicurezza,
// attivazione del TOTP sulla pagina di attivazione, accettazione di un invito con un account nuovo. Sempre dal browser:
// nessuna richiesta diretta con i cookie di una sessione di produzione (09, introduzione).
import { type Page, expect } from '@playwright/test';
import { totpCode } from '../../../fixtures/totp';
import { collaudoOrigins } from './configurazione';
import type { Account } from './stato';

const STEP_MS = 30_000;
const NAVIGATION_MS = 60_000;

/** Il passo TOTP dell'ultimo codice usato per ogni segreto: un codice non si riusa nello stesso passo di 30 secondi. */
const lastStep = new Map<string, number>();

/** Un codice TOTP mai usato in questo processo: se quello corrente è già stato usato, aspetta il passo successivo. */
export async function freshTotpCode(secret: string): Promise<string> {
  let step = Math.floor(Date.now() / STEP_MS);
  if (lastStep.get(secret) === step) {
    await new Promise((resolve) => setTimeout(resolve, (step + 1) * STEP_MS - Date.now() + 500));
    step = Math.floor(Date.now() / STEP_MS);
  }
  lastStep.set(secret, step);
  return totpCode(secret);
}

export function app(): string {
  return collaudoOrigins().app;
}

/** L'URL di una pagina del gestionale del negozio. */
export function shopPage(slug: string, path = ''): string {
  return `${app()}/n/${slug}${path}`;
}

/**
 * Login da /accedi con email e password, senza «Ricordami»; con il segreto TOTP completa anche il secondo passo.
 * Torna quando la pagina ha lasciato /accedi.
 */
export async function signIn(page: Page, account: Account, next?: string): Promise<void> {
  await page.goto(`${app()}/accedi${next === undefined ? '' : `?next=${encodeURIComponent(next)}`}`);
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password').fill(account.password);
  await page.getByLabel('Ricordami').setChecked(false);
  await page.getByRole('button', { name: 'Entra', exact: true }).click();
  if (account.totpSecret !== undefined) {
    const code = page.getByLabel(/codice dell.app di autenticazione/i);
    await expect(code, 'il campo del codice TOTP').toBeVisible({ timeout: NAVIGATION_MS });
    await code.fill(await freshTotpCode(account.totpSecret));
    await page.getByRole('button', { name: 'Verifica', exact: true }).click();
  }
  await page.waitForURL((url) => url.pathname !== '/accedi', { timeout: NAVIGATION_MS });
}

/** «Esci» della sessione corrente, dalla pagina Sicurezza. */
export async function signOut(page: Page): Promise<void> {
  await page.goto(`${app()}/sicurezza`);
  await page
    .getByRole('region', { name: 'Sessioni attive' })
    .getByRole('listitem')
    .filter({ hasText: /questa sessione/i })
    .getByRole('button', { name: 'Esci', exact: true })
    .click();
  await page.waitForURL((url) => url.pathname === '/accedi', { timeout: NAVIGATION_MS });
}

/**
 * Sulla pagina di attivazione, già aperta e pronta per la registrazione: attiva il TOTP con la password dell'account,
 * conferma il primo codice e chiude i codici di recupero con «Li ho salvati». Restituisce il segreto in base32.
 */
export async function enrollTotp(page: Page, password: string): Promise<string> {
  await page.getByRole('button', { name: /usa un.app di autenticazione/i }).click();
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Mostra la chiave' }).click();
  const key = (await page.getByLabel('Chiave segreta').innerText()).trim();
  expect(key, 'la chiave a gruppi di 4 caratteri').toMatch(/^[A-Z2-7]{4}( [A-Z2-7]{1,4})+$/);
  const secret = key.replaceAll(' ', '');
  await page.getByLabel('Codice').fill(await freshTotpCode(secret));
  await page.getByRole('button', { name: 'Verifica' }).click();
  await expect(page.getByRole('list', { name: 'Codici di recupero' }).getByRole('listitem')).toHaveCount(10);
  await page.getByRole('button', { name: 'Li ho salvati' }).click();
  return secret;
}

/**
 * Accetta un invito con un account nuovo: nome e password, le caselle delle condizioni se la pagina le mostra (solo
 * all'invito di un titolare), poi «Crea l'account e accetta». Restituisce il numero di caselle spuntate.
 */
export async function acceptInviteAsNewAccount(page: Page, link: string, account: Account): Promise<number> {
  await page.goto(link);
  const main = page.getByRole('main');
  await expect(main.getByLabel('Nome', { exact: true }), 'il modulo dell’invito').toBeVisible({
    timeout: NAVIGATION_MS,
  });
  const boxes = main.getByRole('checkbox');
  const count = await boxes.count();
  for (let index = 0; index < count; index += 1) await boxes.nth(index).check();
  await main.getByLabel('Nome', { exact: true }).fill(account.name);
  await main.getByLabel('Password', { exact: true }).fill(account.password);
  await main.getByRole('button', { name: /^Crea l['’]account e accetta$/ }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/invito/'), { timeout: NAVIGATION_MS });
  return count;
}

/** Il titolo h1 della pagina, con il testo esatto. */
export function heading(page: Page, name: string) {
  return page.getByRole('heading', { level: 1, name, exact: true });
}

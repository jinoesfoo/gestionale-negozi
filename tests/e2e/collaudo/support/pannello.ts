// Il pannello dell'amministratore nel collaudo (07; 09, introduzione): la sessione salvata dall'utente in
// playwright/.auth/admin.json, usata solo dal browser (`page`), mai con richieste dirette, che in caso di errore
// stamperebbero le intestazioni con i cookie.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { collaudoOrigins } from './configurazione';
import { ADMIN_STATE_FILE } from './stato';

export function adminOrigin(): string {
  return collaudoOrigins().admin;
}

/** Un contesto del browser con la sessione salvata dell'amministratore. */
export async function adminContext(browser: Browser): Promise<BrowserContext> {
  const path = join(process.cwd(), ADMIN_STATE_FILE);
  if (!existsSync(path)) {
    throw new Error(
      `Manca ${ADMIN_STATE_FILE}: l'utente salva la sessione del pannello (docs/verifiche/col-t01.md, P5).`,
    );
  }
  return browser.newContext({ storageState: path });
}

/** Apre il dettaglio del negozio nel pannello. */
export async function openShopInPanel(page: Page, shopId: string): Promise<void> {
  await page.goto(`${adminOrigin()}/negozi/${shopId}`);
}

// L'esportazione dei dati dal gestionale nel collaudo (08 OPS-030–OPS-032; C03, C16): la richiesta dalla pagina
// «Esportazione dei dati» e l'attesa della riga «Pronta», ricaricando la pagina.
import { type Page, expect } from '@playwright/test';
import { shopPage } from './accesso';

const REQUEST_BUTTON = "Richiedi l'esportazione";
const REQUESTED_NOTICE = "Esportazione richiesta: riceverai un'email quando è pronta.";

/** Le righe dell'elenco con il testo dato («In coda», «Pronta»). */
export function exportRows(page: Page, text: string) {
  return page.getByRole('row').filter({ hasText: text });
}

/** Apre la pagina, conta le esportazioni pronte, chiede un'esportazione e restituisce il conteggio di prima. */
export async function requestExport(page: Page, slug: string): Promise<number> {
  await page.goto(shopPage(slug, '/esporta'));
  await expect(page.getByRole('heading', { level: 1, name: 'Esportazione dei dati' })).toBeVisible();
  const before = await exportRows(page, 'Pronta').count();
  await page.getByRole('button', { name: REQUEST_BUTTON, exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: REQUESTED_NOTICE })).toBeVisible();
  return before;
}

/** Ricarica la pagina finché le esportazioni pronte sono più di `before` (il lavoro in background, di norma pochi minuti). */
export async function waitForReadyExport(page: Page, slug: string, before: number, timeoutMs = 600_000): Promise<void> {
  await expect
    .poll(
      async () => {
        await page.goto(shopPage(slug, '/esporta'));
        return exportRows(page, 'Pronta').count();
      },
      { message: 'una riga «Pronta» in più', timeout: timeoutMs, intervals: [10_000, 15_000] },
    )
    .toBeGreaterThan(before);
}

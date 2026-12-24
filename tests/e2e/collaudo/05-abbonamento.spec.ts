// Collaudo della fase 0, prove C06 e C07 (09; COL-T01, note del piano), sul negozio A: il pagamento con la carta di
// prova di Stripe e l'aggiunta di un modulo. La fattura elettronica di C06 si verifica dopo la partita IVA della
// piattaforma (decisione dell'utente nel piano di COL-T01): in produzione l'emissione nel sandbox fallisce, ed è atteso.
import { expect, test } from '@playwright/test';
import { plans, purchasableModules } from '../../../src/config/plans';
import { MODULES } from '../../../src/modules/registry';
import { shopPage, signIn } from './support/accesso';
import { TEST_CARDS, activeModules, subscribeToBottega, waitForStatus } from './support/abbonamento';
import { readState, shopOf } from './support/stato';

test.describe.configure({ mode: 'serial' });

const moduleName = (code: string) => MODULES.find((manifest) => manifest.code === code)?.name ?? code;

test('C06 BIL-017 BIL-002 BIL-009 MOD-002: il titolare di A compila i dati fiscali, paga Bottega con la carta 4242 e il negozio diventa attivo con i moduli del piano', async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const shop = shopOf(readState(), 'a');
  const bottega = plans.find((plan) => plan.code === 'bottega');
  if (bottega === undefined) throw new Error('Il piano Bottega non è in src/config/plans.ts.');
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await signIn(page, shop.owner, `/n/${shop.slug}/abbonamento`);
    await page.waitForURL(shopPage(shop.slug, '/abbonamento'));
    await subscribeToBottega(page, shop.slug, TEST_CARDS.ok);
    await waitForStatus(page, shop.slug, 'attivo');
    await expect(page.getByText('Piano attuale: Bottega')).toBeVisible();
    const modules = await activeModules(page);
    for (const code of bottega.modules) expect(modules, `il modulo ${code} del piano`).toContain(moduleName(code));
    await expect(page.getByRole('button', { name: 'Abbonati' })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('C07 BIL-004 MOD-004: il titolare di A aggiunge WhatsApp, che compare fra i «Moduli attivi» della pagina Abbonamento', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const shop = shopOf(readState(), 'a');
  const whatsapp = purchasableModules.find((entry) => entry.code === 'whatsapp');
  if (whatsapp === undefined) throw new Error('WhatsApp non è fra i moduli acquistabili di src/config/plans.ts.');
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await signIn(page, shop.owner, `/n/${shop.slug}/abbonamento`);
    await page.waitForURL(shopPage(shop.slug, '/abbonamento'));
    expect(await activeModules(page), 'prima dell’aggiunta').not.toContain(whatsapp.name);
    await page.getByRole('button', { name: `Aggiungi ${whatsapp.name}`, exact: true }).click();
    await page.waitForURL(`${shopPage(shop.slug, '/abbonamento')}?modifica=inviata`);
    await expect
      .poll(
        async () => {
          await page.goto(shopPage(shop.slug, '/abbonamento'));
          return activeModules(page);
        },
        { message: 'WhatsApp fra i «Moduli attivi»', timeout: 300_000, intervals: [5_000, 10_000] },
      )
      .toContain(whatsapp.name);
  } finally {
    await context.close();
  }
});

// L'abbonamento dal gestionale nel collaudo (05 BIL-017, BIL-002; C06, C08, C28): dati fiscali, Checkout di Stripe con
// una carta di prova scelta e attesa dello stato del negozio sulla pagina Abbonamento. Sul modello di
// tests/e2e/support/stripe-checkout.ts (joo, BIL-T06), con il numero della carta come parametro.
import { type Frame, type Page, expect } from '@playwright/test';
import { shopPage } from './accesso';

/** Le carte di prova di Stripe usate dal collaudo (docs.stripe.com/testing, letta nella fase test di COL-T01). */
export const TEST_CARDS = {
  /** Il pagamento riesce. */
  ok: '4242 4242 4242 4242',
  /** Il pagamento riesce e Stripe apre subito una contestazione per frode («Contestazione per frode (sincrona)»). */
  dispute: '4000 0000 0000 0259',
} as const;

const STRIPE_TIMEOUT_MS = 45_000;
const SUBMIT = 'Paga e abbonati';

/** I dati fiscali di prova (una partita IVA con la cifra di controllo giusta, come in tests/e2e/billing-checkout.spec.ts). */
const FISCAL = {
  'Ragione sociale': 'Collaudo Prova S.r.l.',
  'Partita IVA': '01234567890',
  'Codice destinatario SDI': 'ABC1234',
  'Via e numero civico': 'Via Roma 1',
  Città: 'Torino',
  CAP: '10121',
  Provincia: 'TO',
} as const;

/** Lo stato del negozio come lo scrive la pagina Abbonamento. */
export type StatusLabel = 'in prova' | 'attivo' | 'pagamento non riuscito' | 'sospeso';

async function paymentFrame(page: Page): Promise<Frame> {
  const deadline = Date.now() + STRIPE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (
        (await frame
          .getByRole('button', { name: SUBMIT })
          .count()
          .catch(() => 0)) > 0
      )
        return frame;
    }
    await page.waitForTimeout(500);
  }
  throw new Error(`Nella pagina di Checkout di Stripe non è comparso il pulsante «${SUBMIT}».`);
}

/** Paga la sessione di Checkout aperta nella pagina con la carta di prova data. */
export async function payOnCheckout(page: Page, card: string, cardholder: string): Promise<void> {
  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: STRIPE_TIMEOUT_MS });
  const form = await paymentFrame(page);
  const cardNumber = form.getByRole('textbox', { name: 'Numero carta' });
  if (!(await cardNumber.isVisible())) await form.getByRole('button', { name: 'Carta', exact: true }).click();
  await cardNumber.fill(card);
  await form.getByRole('textbox', { name: 'Scadenza (MM/AA)' }).fill('12 / 34');
  await form.getByRole('textbox', { name: 'Codice di sicurezza' }).fill('123');
  await form.getByRole('textbox', { name: 'Nome sulla carta' }).fill(cardholder);
  await form.getByRole('combobox', { name: 'Paese' }).selectOption({ label: 'Italia' });
  await form.getByRole('button', { name: SUBMIT }).click();
}

/**
 * Con il titolare già entrato (sessione forte recente): sceglie Bottega e «Abbonati»; la prima volta la pagina porta ai
 * dati fiscali, che si compilano e si salvano, poi di nuovo «Abbonati» e il Checkout con la carta data, fino al ritorno
 * con «Pagamento inviato».
 */
export async function subscribeToBottega(page: Page, slug: string, card: string): Promise<void> {
  const subscription = shopPage(slug, '/abbonamento');
  await page.goto(subscription);
  await expect(page.getByRole('heading', { level: 1, name: 'Abbonamento' })).toBeVisible();
  await page.getByRole('radio', { name: /Bottega/ }).check();
  await page.getByRole('button', { name: 'Abbonati' }).click();
  await page.waitForURL((url) => url.pathname.endsWith('/impostazioni') || url.hostname === 'checkout.stripe.com', {
    timeout: STRIPE_TIMEOUT_MS,
  });
  if (new URL(page.url()).pathname.endsWith('/impostazioni')) {
    await expect(page.getByText('Completa i dati fiscali')).toBeVisible();
    for (const [label, value] of Object.entries(FISCAL)) await page.getByLabel(label).fill(value);
    await page.getByRole('button', { name: 'Salva i dati fiscali' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Dati fiscali salvati.' })).toBeVisible();
    await page.goto(subscription);
    await page.getByRole('radio', { name: /Bottega/ }).check();
    await page.getByRole('button', { name: 'Abbonati' }).click();
  }
  await payOnCheckout(page, card, 'Collaudo Prova');
  await page.waitForURL(`${subscription}?checkout=completato`, { timeout: 120_000 });
  await expect(page.getByRole('status').filter({ hasText: 'Pagamento inviato' })).toBeVisible();
}

/** Ricarica la pagina Abbonamento finché lo stato è quello atteso (gli eventi di Stripe arrivano in pochi secondi). */
export async function waitForStatus(page: Page, slug: string, label: StatusLabel, timeoutMs = 300_000): Promise<void> {
  await expect
    .poll(
      async () => {
        await page.goto(shopPage(slug, '/abbonamento'));
        return (
          await page
            .getByText(/^Stato: /)
            .first()
            .innerText()
        ).trim();
      },
      { message: `lo stato «${label}» sulla pagina Abbonamento`, timeout: timeoutMs, intervals: [5_000, 10_000] },
    )
    .toBe(`Stato: ${label}`);
}

/** Il testo della riga «Moduli attivi: …» della pagina Abbonamento, già aperta. */
export async function activeModules(page: Page): Promise<string> {
  return (
    await page
      .getByText(/^Moduli attivi: /)
      .first()
      .innerText()
  ).trim();
}

/** L'avviso sul pagamento delle pagine del negozio (src/app/x-gestione/[slug]/billing-notice.tsx). */
export function billingNotice(page: Page) {
  return page.getByRole('region', { name: 'Avviso sul pagamento' });
}

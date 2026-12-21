// Il pagamento sulla pagina di Checkout ospitata da Stripe, in modalità test (05 BIL-T06, decisione 1 del piano: l'e2e
// del Checkout fa la catena completa). Compila la carta di prova 4242 4242 4242 4242 (riuscita senza 3D Secure,
// documentazione Stripe dei dati di prova) e conferma.
// La pagina, controllata nella fase test di BIL-T06 (10/12/2026, sessione con locale 'it' e versione endive), mette il
// modulo di pagamento in un iframe di Stripe Elements: email del cliente già scritta e bloccata; i metodi accesi nel
// Dashboard come pulsanti a fisarmonica («Carta», «Addebito SEPA»); aperta la carta, i campi «Numero carta»,
// «Scadenza (MM/AA)», «Codice di sicurezza», «Nome sulla carta» e la scelta «Paese» (già su Italia); il pulsante
// «Paga e abbonati». Per questo l'aiuto cerca il frame che contiene quel pulsante e usa i nomi accessibili, non gli id.
import type { Frame, Page } from '@playwright/test';

/** Il tempo massimo di comparsa della pagina di Stripe, che si carica da internet. */
const STRIPE_TIMEOUT_MS = 45_000;
const SUBMIT = 'Paga e abbonati';

/** Il frame del modulo di pagamento: quello con il pulsante «Paga e abbonati». */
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

/** Paga la sessione di Checkout aperta nella pagina con la carta di prova e il nome dato. */
export async function payOnStripeCheckout(page: Page, options: { cardholder: string }): Promise<void> {
  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: STRIPE_TIMEOUT_MS });
  const form = await paymentFrame(page);
  const cardNumber = form.getByRole('textbox', { name: 'Numero carta' });
  if (!(await cardNumber.isVisible())) await form.getByRole('button', { name: 'Carta', exact: true }).click();
  await cardNumber.fill('4242 4242 4242 4242');
  await form.getByRole('textbox', { name: 'Scadenza (MM/AA)' }).fill('12 / 34');
  await form.getByRole('textbox', { name: 'Codice di sicurezza' }).fill('123');
  await form.getByRole('textbox', { name: 'Nome sulla carta' }).fill(options.cardholder);
  await form.getByRole('combobox', { name: 'Paese' }).selectOption({ label: 'Italia' });
  await form.getByRole('button', { name: SUBMIT }).click();
}

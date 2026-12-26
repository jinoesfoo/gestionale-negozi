// Collaudo della fase 0, le parti dal browser e dalla posta delle prove semi-automatiche (09; COL-T01, note del piano):
// C08, C09, C25, C26, C27 e C28. Ogni prova porta «@passo» nel titolo: il giro intero le esclude (grepInvert della
// configurazione) e si lanciano una alla volta, dopo il passo dell'utente o di Claude scritto in
// docs/verifiche/col-t01.md, con `bash .claude/hooks/gabbia.sh test:e2e -c playwright.config.collaudo.ts -g "<prova>"`.
// Le prove che precedono un passo salvano un segno della casella nello stato del giro, così la prova successiva vede
// anche un'email arrivata mentre l'utente lavorava.
import { type Browser, type Page, expect, test } from '@playwright/test';
import { platform } from '../../../src/config/platform';
import { enrollTotp, heading, shopPage, signIn, app } from './support/accesso';
import { TEST_CARDS, billingNotice, subscribeToBottega, waitForStatus } from './support/abbonamento';
import { newPassword, type ShopKey, unreachableGmail } from './support/indirizzi';
import { adminContext, openShopInPanel } from './support/pannello';
import { linkIn, markMailboxes, waitForEmail } from './support/posta';
import { markOf, readState, shopIdOf, shopOf, updateState } from './support/stato';

const PAYMENT_FAILED = 'Il pagamento dell’abbonamento non è riuscito';
const SUSPENDED = 'Il negozio è sospeso per un pagamento non riuscito';

/** Salva nello stato un segno della casella con il nome dato. */
async function saveMark(name: string): Promise<void> {
  const mark = await markMailboxes();
  updateState((state) => {
    state.marks[name] = mark;
  });
}

/** Il titolare del negozio entra (TOTP) e apre il gestionale del negozio; il lavoro avviene nella pagina data. */
async function asOwner(browser: Browser, key: ShopKey, work: (page: Page) => Promise<void>): Promise<void> {
  const shop = shopOf(readState(), key);
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await signIn(page, shop.owner, `/n/${shop.slug}`);
    await page.waitForURL(shopPage(shop.slug));
    await work(page);
  } finally {
    await context.close();
  }
}

test('C08 @passo 1 BIL-014: il titolare di B, con il cliente Stripe del test clock già creato, si abbona con la carta 4242 e il negozio è attivo', async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const shop = shopOf(readState(), 'b');
  await asOwner(browser, 'b', async (page) => {
    await subscribeToBottega(page, shop.slug, TEST_CARDS.ok);
    await waitForStatus(page, shop.slug, 'attivo');
  });
  await saveMark('c08-attivo');
});

test('C08 @passo 2 BIL-010 BIL-011: dopo il rinnovo fallito nel test clock, il titolare di B ha l’email «Pagamento non riuscito», il banner e lo stato «pagamento non riuscito»', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const state = readState();
  const shop = shopOf(state, 'b');
  await waitForEmail({
    to: shop.owner.email,
    subject: `Pagamento non riuscito per ${shop.name}`,
    after: markOf(state, 'c08-attivo'),
  });
  await asOwner(browser, 'b', async (page) => {
    await expect(billingNotice(page)).toContainText(PAYMENT_FAILED);
    await waitForStatus(page, shop.slug, 'pagamento non riuscito');
  });
  await saveMark('c08-fallito');
});

test('C08 @passo 3 BIL-011: con l’abbonamento unpaid il negozio di B è sospeso: email «… è sospeso», banner della sospensione, stato «sospeso»', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const state = readState();
  const shop = shopOf(state, 'b');
  await waitForEmail({ to: shop.owner.email, subject: `${shop.name} è sospeso`, after: markOf(state, 'c08-fallito') });
  await asOwner(browser, 'b', async (page) => {
    await expect(billingNotice(page)).toContainText(SUSPENDED);
    await waitForStatus(page, shop.slug, 'sospeso');
  });
  await saveMark('c08-sospeso');
});

test('C08 @passo 4 BIL-014: pagata l’ultima fattura con la carta 4242, il negozio di B torna attivo: email «Pagamento ricevuto», nessun banner', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const state = readState();
  const shop = shopOf(state, 'b');
  await waitForEmail({
    to: shop.owner.email,
    subject: `Pagamento ricevuto: ${shop.name} è attivo`,
    after: markOf(state, 'c08-sospeso'),
  });
  await asOwner(browser, 'b', async (page) => {
    await waitForStatus(page, shop.slug, 'attivo');
    await page.goto(shopPage(shop.slug));
    await expect(heading(page, shop.name)).toBeVisible();
    await expect(billingNotice(page)).toHaveCount(0);
  });
});

test('C09 @passo BIL-007 BIL-008: dopo l’addebito SEPA fallito al rinnovo, il negozio di B è in «pagamento non riuscito» con il banner', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const shop = shopOf(readState(), 'b');
  await asOwner(browser, 'b', async (page) => {
    await waitForStatus(page, shop.slug, 'pagamento non riuscito');
    await page.goto(shopPage(shop.slug));
    await expect(billingNotice(page)).toContainText(PAYMENT_FAILED);
  });
});

test('C25 @passo ACC-014 ACC-013 ACC-008 ACC-003: dopo admin:reset-2fa la vecchia password del titolare di A non funziona; il titolare reimposta la password, rientra, conferma il link ricevuto per email e riattiva il TOTP', async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const shop = shopOf(readState(), 'a');
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    // La vecchia password non entra più (il TOTP non serve: il primo passo si ferma prima).
    await page.goto(`${app()}/accedi`);
    await page.getByLabel('Email').fill(shop.owner.email);
    await page.getByLabel('Password').fill(shop.owner.password);
    await page.getByLabel('Ricordami').setChecked(false);
    await page.getByRole('button', { name: 'Entra', exact: true }).click();
    // Dentro `main`: anche l'annunciatore dei cambi di pagina di Next.js ha role="alert".
    await expect(page.getByRole('main').getByRole('alert')).toContainText('Email o password non corrette.');

    // Il recupero della password.
    const reset = await markMailboxes();
    await page.goto(`${app()}/recupera-password`);
    await page.getByLabel('Email').fill(shop.owner.email);
    await page.getByRole('button', { name: 'Invia il link' }).click();
    const resetEmail = await waitForEmail({
      to: shop.owner.email,
      subject: `Reimposta la password del tuo account ${platform.productName}`,
      after: reset,
    });
    const password = newPassword();
    await page.goto(linkIn(resetEmail.text, `${app()}/recupera-password/`));
    await page.getByLabel('Nuova password', { exact: true }).fill(password);
    const answered = page.waitForResponse(
      (response) =>
        response.url().startsWith(`${app()}/api/auth/reset-password`) && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Imposta la password' }).click();
    expect((await answered).status(), '/reset-password').toBe(200);
    updateState((state) => {
      const owner = shopOf(state, 'a').owner;
      owner.password = password;
      delete owner.totpSecret;
    });

    // Il rientro: solo la pagina di attivazione, con la conferma dall'email.
    await signIn(page, { ...shop.owner, password, totpSecret: undefined });
    await page.waitForURL((url) => url.pathname === '/attiva-accesso');
    await expect(page.getByText(/conferma dalla tua email/i)).toBeVisible();
    const confirm = await markMailboxes();
    await page.getByRole('button', { name: 'Invia il link' }).click();
    const confirmEmail = await waitForEmail({
      to: shop.owner.email,
      subject: `Conferma l'attivazione dell'accesso sicuro su ${platform.productName}`,
      after: confirm,
    });
    await page.goto(linkIn(confirmEmail.text, `${app()}/sicurezza/conferma/`));
    await page.getByRole('button', { name: 'Conferma' }).click();
    await page.waitForURL((url) => url.pathname === '/attiva-accesso');

    // Il nuovo TOTP, poi il negozio.
    const secret = await enrollTotp(page, password);
    updateState((state) => {
      shopOf(state, 'a').owner.totpSecret = secret;
    });
    await page.goto(shopPage(shop.slug));
    await expect(heading(page, shop.name)).toBeVisible();
  } finally {
    await context.close();
  }
});

test('C26 @passo 1 ADM-012: dal pannello chiudo il negozio D con un motivo e lo riapro; il titolare riceve le due email', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const state = readState();
  const shop = shopOf(state, 'd');
  const mark = await markMailboxes();
  const context = await adminContext(browser);
  try {
    const page = await context.newPage();
    await openShopInPanel(page, shopIdOf(shop));
    await page
      .getByLabel('Motivo della chiusura', { exact: true })
      .fill('Collaudo della fase 0: prova C26 di chiusura');
    await page.getByRole('button', { name: 'Chiudi il negozio', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Riapri il negozio', exact: true })).toBeVisible();
    await waitForEmail({ to: shop.owner.email, subject: `Il negozio ${shop.name} è stato chiuso`, after: mark });
    await page.getByRole('button', { name: 'Riapri il negozio', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Chiudi il negozio', exact: true })).toBeVisible();
    await waitForEmail({ to: shop.owner.email, subject: `Il negozio ${shop.name} è di nuovo aperto`, after: mark });
  } finally {
    await context.close();
  }
  await saveMark('c26-riaperto');
});

test('C26 @passo 2 ADM-013: dopo la prima retrodatazione e il lavoro shops.closeInactiveTrials, il titolare di D riceve l’avviso di chiusura per inattività (il link non si apre)', async () => {
  test.setTimeout(300_000);
  const state = readState();
  const shop = shopOf(state, 'd');
  const warning = await waitForEmail({
    to: shop.owner.email,
    subject: `Il negozio ${shop.name} sarà chiuso per inattività`,
    after: markOf(state, 'c26-riaperto'),
  });
  // Il link porta al gestionale del negozio: aprirlo rinnoverebbe l'attività (ADM-013), quindi si controlla soltanto.
  expect(linkIn(warning.text, shopPage(shop.slug)), 'il link al gestionale del negozio').toContain(`/n/${shop.slug}`);
  await saveMark('c26-avvisato');
});

test('C26 @passo 3 ADM-013: dopo la seconda retrodatazione e il lavoro, il negozio D è chiuso per inattività: email al titolare e «Riapri il negozio» nel pannello', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const state = readState();
  const shop = shopOf(state, 'd');
  await waitForEmail({
    to: shop.owner.email,
    subject: `Il negozio ${shop.name} è stato chiuso per inattività`,
    after: markOf(state, 'c26-avvisato'),
  });
  const context = await adminContext(browser);
  try {
    const page = await context.newPage();
    await openShopInPanel(page, shopIdOf(shop));
    await expect(page.getByRole('button', { name: 'Riapri il negozio', exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('C27 @passo FON-011: il titolare di A invita come responsabile un indirizzo Gmail che non può esistere; il rifiuto lo controllano Claude (email_suppressions) e l’utente (avviso)', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const email = unreachableGmail();
  updateState((state) => {
    state.unreachableEmail = email;
  });
  await asOwner(browser, 'a', async (page) => {
    const shop = shopOf(readState(), 'a');
    await page.goto(shopPage(shop.slug, '/membri'));
    const form = page.locator('form').filter({ has: page.getByRole('button', { name: /^Invia l['’]invito$/ }) });
    await form.getByLabel('Email', { exact: true }).fill(email);
    await form.getByLabel('Ruolo', { exact: true }).selectOption({ label: 'Responsabile' });
    await form.getByRole('button', { name: /^Invia l['’]invito$/ }).click();
    await expect(page.getByRole('status').filter({ hasText: `Invito inviato a ${email}.` })).toBeVisible();
  });
  // Un indirizzo casuale che non esiste: non è un dato personale, e serve a Claude per la query su email_suppressions.
  console.log(`Indirizzo inesistente di C27: ${email}`);
});

test('C28 @passo BIL-018: il titolare di E paga con la carta di prova che apre una contestazione; il negozio passa a «pagamento non riuscito» con il banner', async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const shop = shopOf(readState(), 'e');
  await asOwner(browser, 'e', async (page) => {
    await subscribeToBottega(page, shop.slug, TEST_CARDS.dispute);
    await waitForStatus(page, shop.slug, 'pagamento non riuscito', 600_000);
    await page.goto(shopPage(shop.slug));
    await expect(billingNotice(page)).toContainText(PAYMENT_FAILED);
  });
});

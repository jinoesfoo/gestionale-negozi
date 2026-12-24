// Collaudo della fase 0, prove C01 e C10 (09; COL-T01, note del piano): il pannello crea i negozi di prova del giro
// (A per le prove automatiche, B per il test clock, D per l'inattività, E per la contestazione) con la sessione salvata
// dell'amministratore, e ogni titolare riceve l'invito nella casella di prova. Lo stato del giro va in
// playwright/.auth/collaudo.json; l'uscita mostra solo l'identificativo del giro, gli slug e gli id dei negozi.
import { expect, test } from '@playwright/test';
import { platform } from '../../../src/config/platform';
import { collaudoOrigins } from './support/configurazione';
import { SHOP_KEYS, newGiro, newPassword, plusAddress, shopName, shopSlug } from './support/indirizzi';
import { adminContext, adminOrigin } from './support/pannello';
import { linkIn, mailboxAddress, markMailboxes, waitForEmail } from './support/posta';
import { type RunState, readState, shopOf, writeState } from './support/stato';

test.describe.configure({ mode: 'serial' });

test('C01 ADM-003 ACC-020: dal pannello, con la sessione salvata dell’amministratore, creo i negozi di prova A, B, D ed E del giro; ogni titolare riceve l’invito nella casella di prova', async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const giro = newGiro();
  const mailbox = mailboxAddress();
  const state: RunState = { giro, startedAt: new Date().toISOString(), shops: {}, members: {}, marks: {} };
  for (const key of SHOP_KEYS) {
    state.shops[key] = {
      key,
      slug: shopSlug(giro, key),
      name: shopName(giro, key),
      owner: {
        email: plusAddress(mailbox, `col${giro}-titolare-${key}`),
        password: newPassword(),
        name: `Titolare ${key.toUpperCase()} ${giro}`,
      },
    };
  }
  writeState(state);
  console.log(`Giro del collaudo: ${giro}`);

  const mark = await markMailboxes();
  const context = await adminContext(browser);
  try {
    const page = await context.newPage();
    for (const key of SHOP_KEYS) {
      const shop = shopOf(state, key);
      await page.goto(`${adminOrigin()}/negozi/nuovo`);
      expect(new URL(page.url()).pathname, 'la sessione salvata del pannello vale ancora (altrimenti P5)').toBe(
        '/negozi/nuovo',
      );
      await page.getByLabel('Nome', { exact: true }).fill(shop.name);
      await page.getByLabel('Sottodominio', { exact: true }).fill(shop.slug);
      await page.getByLabel('Email del titolare', { exact: true }).fill(shop.owner.email);
      await page.getByLabel('Negozio di prova').check();
      await page.getByRole('button', { name: 'Crea negozio', exact: true }).click();
      const created = page.getByRole('status');
      await expect(created).toContainText(`Negozio creato: ${shop.slug}.`);
      await expect(created).toContainText("L'invito è stato mandato al titolare.");

      // L'id dal dettaglio del negozio, che si apre dalla ricerca dell'elenco.
      await page.goto(`${adminOrigin()}/negozi?q=${encodeURIComponent(shop.slug)}`);
      await page.getByRole('link', { name: shop.name, exact: true }).click();
      await page.waitForURL((url) => /^\/negozi\/[0-9a-f-]{36}$/.test(url.pathname));
      shop.id = new URL(page.url()).pathname.split('/')[2]!;
      writeState(state);
      console.log(`Negozio ${key.toUpperCase()}: ${shop.slug} ${shop.id}`);
    }
  } finally {
    await context.close();
  }

  const invitePrefix = `${collaudoOrigins().app}/invito/`;
  for (const key of SHOP_KEYS) {
    const shop = shopOf(state, key);
    const email = await waitForEmail({
      to: shop.owner.email,
      subject: `Invito a ${shop.name} su ${platform.productName}`,
      after: mark,
    });
    expect(email.text, 'l’invito dice il ruolo').toContain('con il ruolo di');
    shop.inviteLink = linkIn(email.text, invitePrefix);
    writeState(state);
  }
});

test('C10 DOM-001 NEG-010: il sottodominio del negozio A risponde in HTTPS subito dopo la creazione e /gestione porta al gestionale del negozio', async ({
  request,
}) => {
  const origins = collaudoOrigins();
  const shop = shopOf(readState(), 'a');
  const site = await request.get(`${origins.shop(shop.slug)}/`);
  expect(site.status(), 'il sito del negozio in HTTPS').toBe(200);
  const redirect = await request.get(`${origins.shop(shop.slug)}/gestione`, { maxRedirects: 0 });
  expect([301, 302, 303, 307, 308], '/gestione reindirizza').toContain(redirect.status());
  expect(redirect.headers().location, 'verso il gestionale del negozio').toBe(`${origins.app}/n/${shop.slug}`);
});

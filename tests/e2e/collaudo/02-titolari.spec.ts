// Collaudo della fase 0, prove C02 e C29 (09; COL-T01, note del piano): i titolari dei negozi del giro accettano
// l'invito con le condizioni, attivano il TOTP (C02 ammette passkey o TOTP: il segreto si salva e serve ai login
// successivi) ed entrano nel gestionale; poi l'avviso dei browser nuovi (ACC-005).
import { type Browser, expect, test } from '@playwright/test';
import { platform } from '../../../src/config/platform';
import { TERMS } from '../../../src/config/terms';
import { acceptInviteAsNewAccount, app, enrollTotp, heading, shopPage, signIn, signOut } from './support/accesso';
import type { ShopKey } from './support/indirizzi';
import { emailsSince, markMailboxes, waitForEmail } from './support/posta';
import { readState, shopOf, updateState } from './support/stato';

test.describe.configure({ mode: 'serial' });

/** Il titolare del negozio accetta l'invito con un account nuovo, attiva il TOTP ed entra nel negozio, senza /accedi. */
async function activateOwner(browser: Browser, key: ShopKey): Promise<void> {
  const shop = shopOf(readState(), key);
  const link = shop.inviteLink;
  if (link === undefined) throw new Error(`Il link d'invito del titolare di ${shop.slug} non c'è: lo legge C01.`);
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const visited: string[] = [];
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) visited.push(new URL(frame.url()).pathname);
    });

    const boxes = await acceptInviteAsNewAccount(page, link, shop.owner);
    expect(boxes, 'una casella per ogni clausola delle condizioni').toBe(TERMS.clauses.length);
    await page.waitForURL(`${app()}/attiva-accesso?next=${encodeURIComponent(`/n/${shop.slug}`)}`);
    const secret = await enrollTotp(page, shop.owner.password);
    updateState((state) => {
      const saved = shopOf(state, key);
      saved.owner.totpSecret = secret;
      delete saved.inviteLink;
    });
    await page.waitForURL(shopPage(shop.slug));
    await expect(heading(page, shop.name)).toBeVisible();
    expect(visited, 'nessun passaggio da /accedi').not.toContain('/accedi');
  } finally {
    await context.close();
  }
}

test('C02 ACC-021 ACC-003 OPS-048: il titolare di A apre l’invito (negozio, ruolo, titolo, versione e testo delle condizioni), accetta le condizioni clausola per clausola, crea l’account, attiva il TOTP ed entra in /n/<slug> senza rifare il login', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const shop = shopOf(readState(), 'a');
  const link = shop.inviteLink;
  if (link === undefined) throw new Error('Il link d’invito del titolare di A non c’è: lo legge C01.');
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(link);
    const main = page.getByRole('main');
    await expect(main, 'il nome del negozio').toContainText(shop.name);
    await expect(main, 'il ruolo').toContainText('Titolare');
    await expect(main, 'il titolo delle condizioni').toContainText(TERMS.title);
    await expect(main, 'la versione delle condizioni').toContainText(TERMS.version);
    const firstParagraph = TERMS.sections[0]?.paragraphs[0] ?? '';
    await expect(main, 'il testo delle condizioni').toContainText(firstParagraph.replace(/\s+/g, ' ').trim(), {
      useInnerText: true,
    });
    for (const clause of TERMS.clauses) {
      await expect(
        main.getByRole('checkbox', { name: clause.text.replace(/\s+/g, ' ').trim(), exact: true }),
      ).toBeVisible();
    }
  } finally {
    await context.close();
  }
  await activateOwner(browser, 'a');
});

test('C02 ACC-021 ACC-003: i titolari dei negozi B, D ed E accettano l’invito, attivano il TOTP ed entrano nel loro negozio (servono a C08, C09, C26 e C28)', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  for (const key of ['b', 'd', 'e'] as const) await activateOwner(browser, key);
});

test('C29 ACC-005: il titolare di A entra da un browser nuovo e riceve l’avviso «Nuovo accesso»; dallo stesso browser, al secondo login, nessun avviso', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const shop = shopOf(readState(), 'a');
  const subject = `Nuovo accesso al tuo account ${platform.productName}`;
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const first = await markMailboxes();
    await signIn(page, shop.owner);
    await waitForEmail({ to: shop.owner.email, subject, after: first });
    // Un minuto di quiete: le email dei login precedenti di questo titolare sono arrivate prima del secondo segno.
    await page.waitForTimeout(60_000);
    await signOut(page);

    const second = await markMailboxes();
    await signIn(page, shop.owner);
    await page.waitForURL((url) => url.pathname.startsWith('/n'));
    await page.waitForTimeout(120_000);
    expect(
      await emailsSince({ to: shop.owner.email, subject, after: second }),
      'nessun avviso al secondo login',
    ).toHaveLength(0);
  } finally {
    await context.close();
  }
});

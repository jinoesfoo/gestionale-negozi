// Collaudo della fase 0, prove C03, C20 e C24 (09; COL-T01, note del piano), sul negozio A: gli inviti del titolare,
// i permessi di responsabile e contabile, il secondo titolare con la sola password e il recupero della password.
import { type Browser, type Page, expect, test } from '@playwright/test';
import { platform } from '../../../src/config/platform';
import { TERMS } from '../../../src/config/terms';
import { acceptInviteAsNewAccount, app, heading, shopPage, signIn } from './support/accesso';
import { requestExport, waitForReadyExport } from './support/esportazione';
import { newPassword, plusAddress } from './support/indirizzi';
import { linkIn, mailboxAddress, markMailboxes, type MailboxMark, waitForEmail } from './support/posta';
import {
  type Account,
  type MemberKey,
  memberOf,
  readState,
  type ShopRecord,
  shopOf,
  updateState,
} from './support/stato';

test.describe.configure({ mode: 'serial' });

type RoleLabel = 'Titolare' | 'Responsabile' | 'Contabile';

const SEND_INVITE = /^Invia l['’]invito$/;

/** Dalla pagina dei membri, già aperta con la sessione forte del titolare: invia l'invito e aspetta la conferma. */
async function sendInvite(page: Page, email: string, role: RoleLabel): Promise<void> {
  const form = page.locator('form').filter({ has: page.getByRole('button', { name: SEND_INVITE }) });
  await expect(form, 'il modulo «Invita un membro»').toBeVisible();
  await form.getByLabel('Email', { exact: true }).fill(email);
  await form.getByLabel('Ruolo', { exact: true }).selectOption({ label: role });
  await form.getByRole('button', { name: SEND_INVITE }).click();
  await expect(page.getByRole('status').filter({ hasText: `Invito inviato a ${email}.` })).toBeVisible();
}

/** Il titolare di A entra (TOTP, sessione forte appena nata) e invita gli indirizzi dati dalla pagina dei membri. */
async function ownerInvites(browser: Browser, shop: ShopRecord, invites: [string, RoleLabel][]): Promise<void> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await signIn(page, shop.owner, `/n/${shop.slug}/membri`);
    await page.waitForURL(shopPage(shop.slug, '/membri'));
    for (const [email, role] of invites) await sendInvite(page, email, role);
  } finally {
    await context.close();
  }
}

/** Il link dell'invito al negozio arrivato a `email` dopo il segno. */
async function inviteLink(shop: ShopRecord, email: string, after: MailboxMark): Promise<string> {
  const message = await waitForEmail({ to: email, subject: `Invito a ${shop.name} su ${platform.productName}`, after });
  return linkIn(message.text, `${app()}/invito/`);
}

/** Un membro nuovo del giro, salvato nello stato prima dell'invito. */
function newMember(giro: string, key: MemberKey, name: string): Account {
  const member: Account = { email: plusAddress(mailboxAddress(), `col${giro}-${key}`), password: newPassword(), name };
  updateState((state) => {
    state.members[key] = member;
  });
  return member;
}

/** La pagina del negozio risponde 403 con «Accesso non consentito». */
async function expectForbidden(page: Page, url: string): Promise<void> {
  const response = await page.goto(url);
  expect(response?.status(), url).toBe(403);
  await expect(heading(page, 'Accesso non consentito')).toBeVisible();
}

test('C03 ACC-020 ACC-010: il titolare di A invita un responsabile e un contabile; il responsabile non vede né l’abbonamento né le fatture (403), il contabile vede le fatture ma non l’abbonamento (403) ed esporta i dati', async ({
  browser,
}) => {
  test.setTimeout(1_200_000);
  const state = readState();
  const shop = shopOf(state, 'a');
  const manager = newMember(state.giro, 'responsabile', 'Responsabile Collaudo');
  const accountant = newMember(state.giro, 'contabile', 'Contabile Collaudo');
  const mark = await markMailboxes();
  await ownerInvites(browser, shop, [
    [manager.email, 'Responsabile'],
    [accountant.email, 'Contabile'],
  ]);

  for (const member of [manager, accountant]) {
    const link = await inviteLink(shop, member.email, mark);
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const boxes = await acceptInviteAsNewAccount(page, link, member);
      expect(boxes, 'nessuna casella delle condizioni per chi non è titolare').toBe(0);
      await page.waitForURL(shopPage(shop.slug));
      await expect(heading(page, shop.name)).toBeVisible();
      if (member === manager) {
        await expectForbidden(page, shopPage(shop.slug, '/abbonamento'));
        await expectForbidden(page, shopPage(shop.slug, '/fatture'));
      } else {
        const invoices = await page.goto(shopPage(shop.slug, '/fatture'));
        expect(invoices?.status(), 'le fatture per il contabile').toBe(200);
        await expect(heading(page, 'Fatture')).toBeVisible();
        await expectForbidden(page, shopPage(shop.slug, '/abbonamento'));
        const before = await requestExport(page, shop.slug);
        await waitForReadyExport(page, shop.slug, before);
      }
    } finally {
      await context.close();
    }
  }
});

test('C20 ACC-003: un secondo titolare di A, invitato, resta con la sola password: il gestionale lo porta sempre alla pagina di attivazione, anche dopo un nuovo login', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const state = readState();
  const shop = shopOf(state, 'a');
  const owner2 = newMember(state.giro, 'titolare2', 'Secondo Titolare Collaudo');
  const mark = await markMailboxes();
  await ownerInvites(browser, shop, [[owner2.email, 'Titolare']]);
  const link = await inviteLink(shop, owner2.email, mark);

  // Con la sessione dell'invito: la pagina di attivazione, anche aprendo il negozio.
  const invited = await browser.newContext();
  try {
    const page = await invited.newPage();
    const boxes = await acceptInviteAsNewAccount(page, link, owner2);
    expect(boxes, 'le condizioni, una casella per clausola').toBe(TERMS.clauses.length);
    await page.waitForURL((url) => url.pathname === '/attiva-accesso');
    await page.goto(shopPage(shop.slug));
    await page.waitForURL((url) => url.pathname === '/attiva-accesso');
  } finally {
    await invited.close();
  }

  // Con un nuovo login, in un altro browser: di nuovo la pagina di attivazione, con «conferma dalla tua email».
  const again = await browser.newContext();
  try {
    const page = await again.newPage();
    await signIn(page, owner2);
    await page.waitForURL((url) => url.pathname === '/attiva-accesso');
    await expect(page.getByText(/conferma dalla tua email/i)).toBeVisible();
    await page.goto(shopPage(shop.slug));
    await page.waitForURL((url) => url.pathname === '/attiva-accesso');
  } finally {
    await again.close();
  }
});

test('C24 ACC-013: il contabile di A chiede il recupero della password; il link arriva, funziona una volta sola e chiude la sessione aperta in un altro browser', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const state = readState();
  const shop = shopOf(state, 'a');
  const accountant = memberOf(state, 'contabile');
  const open = await browser.newContext();
  const other = await browser.newContext();
  try {
    const openPage = await open.newPage();
    await signIn(openPage, accountant, `/n/${shop.slug}`);
    await openPage.waitForURL(shopPage(shop.slug));

    const page = await other.newPage();
    const mark = await markMailboxes();
    await page.goto(`${app()}/recupera-password`);
    await page.getByLabel('Email').fill(accountant.email);
    await page.getByRole('button', { name: 'Invia il link' }).click();
    await expect(page.getByRole('main')).toContainText(/spam|posta indesiderata/i);
    const email = await waitForEmail({
      to: accountant.email,
      subject: `Reimposta la password del tuo account ${platform.productName}`,
      after: mark,
    });
    const link = linkIn(email.text, `${app()}/recupera-password/`);

    const password = newPassword();
    await page.goto(link);
    await page.getByLabel('Nuova password', { exact: true }).fill(password);
    const answered = page.waitForResponse(
      (response) =>
        response.url().startsWith(`${app()}/api/auth/reset-password`) && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Imposta la password' }).click();
    expect((await answered).status(), '/reset-password').toBe(200);
    updateState((saved) => {
      memberOf(saved, 'contabile').password = password;
    });
    await expect(page.getByRole('main')).toContainText(/sessioni/i);

    // Il secondo uso: la pagina mostra di nuovo il modulo e il link lo rifiuta solo all'invio (ACC-013, «fallisce la
    // seconda»; come tests/e2e/password-reset.spec.ts): 400, il messaggio, e la password resta quella del primo uso.
    await page.goto(link);
    await page.getByLabel('Nuova password', { exact: true }).fill(newPassword());
    const reused = page.waitForResponse(
      (response) =>
        response.url().startsWith(`${app()}/api/auth/reset-password`) && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Imposta la password' }).click();
    expect((await reused).status(), 'il link vale una volta sola: secondo uso').toBe(400);
    await expect(page.getByRole('main'), 'il link vale una volta sola').toContainText(/non (è )?più valido/i);

    await openPage.goto(shopPage(shop.slug));
    await openPage.waitForURL((url) => url.pathname === '/accedi');

    await signIn(page, { ...accountant, password }, `/n/${shop.slug}`);
    await page.waitForURL(shopPage(shop.slug));
  } finally {
    await open.close();
    await other.close();
  }
});

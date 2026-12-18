// La chiusura di un negozio dal pannello (07 ADM-012 e ADM-010, §Letture e scritture «Chiusura», con la correzione
// dell'ordine della nota (5) del piano di ADM-T03; 02 admin_close_shop; ADM-T03, note (5), (6) del piano e (b), (d), (l)
// della fase test, 17/12/2026; scelta dell'utente del 17/12/2026: il motivo sta solo nel registro, mai nell'email).
// - checkCloseReason(valore), funzione pura: il motivo del modulo senza spazi ai lati, da 10 a 500 caratteri.
// - closeShopFromPanel(adminId, shopId, motivo), nell'ordine: il motivo (INVALID_REASON); il negozio e la sua riga di
//   subscriptions letti dal database in withShop dell'amministratore (SHOP_NOT_FOUND, ALREADY_CLOSED); su Stripe, solo se
//   c'è qualcosa da fermare, prima la sessione di Checkout salvata (rilettura ed expire solo se `open`), poi
//   l'annullamento dell'abbonamento con uno stato non finale (cancelSubscription di sync.ts: «già annullato» e
//   resource_missing contano come riuscita); senza chiave BILLING_NOT_CONFIGURED, ogni altro errore di Stripe
//   STRIPE_UNAVAILABLE, e il negozio resta com'era; poi admin_close_shop in withShop (riga shop_closed_by_admin scritta
//   dalla funzione); dopo il commit billing.sync { customerId, force: true } se il negozio ha un cliente Stripe, e
//   l'email shop-closed a ogni titolare attivo con { shopName, keepUntil, shopUrl }. Un accodamento non riuscito va nel
//   log, senza indirizzi né id, e non annulla la chiusura (emailsQueued false).
// Le funzioni dopo il commit (sincronizzazione forzata, email ai titolari, indirizzo del negozio) le usa anche la
// riapertura, src/server/admin/reopen-shop.ts.
import { errorMessage, withoutAddress } from '@/lib/errors';
import { loginHosts } from '@/server/auth/host-endpoints';
import { appStripe, BillingNotConfiguredError, type ShopBillingStripe } from '@/server/billing/app-stripe';
import { expireIfOpen, FINAL_SUBSCRIPTION_STATUSES } from '@/server/billing/checkout';
import { logStripeError, stripeErrorType } from '@/server/billing/http';
import { cancelSubscription } from '@/server/billing/sync';
import { enqueueBillingSync } from '@/server/billing/sync-queue';
import { adminCloseShopTx, adminShopRowTx, closedShopRetentionTx, isLowercaseUuid } from '@/server/db/admin-writes';
import { shopSubscriptionRow, type ShopSubscriptionRow } from '@/server/db/billing-checkout';
import { withShop } from '@/server/db/context';
import { dbErrorCode } from '@/server/db/errors';
import { type ShopOwnerContacts, shopOwnerContacts } from '@/server/db/shop-owners';
import { enqueueEmail, type JobSender } from '@/server/email/enqueue';
import { getAppBoss } from '@/server/jobs/app-boss';

export type CloseReasonCheck = { ok: true; reason: string } | { ok: false };

export type CloseShopCode =
  'SHOP_NOT_FOUND' | 'ALREADY_CLOSED' | 'INVALID_REASON' | 'BILLING_NOT_CONFIGURED' | 'STRIPE_UNAVAILABLE';

export type CloseShopResult = { ok: true; emailsQueued: boolean } | { ok: false; code: CloseShopCode };

const REASON_MIN = 10;
const REASON_MAX = 500;
/** Un indirizzo email in un messaggio d'errore: nel log diventa <indirizzo> (00 §4.2). */
const ADDRESS = /[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]+/g;

/** Il giorno di Roma di un istante, AAAA-MM-GG. */
const ROME_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Rome',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Il motivo della chiusura come arriva dal FormData: testo senza spazi ai lati (anche a capo e tabulazioni), da 10 a 500
 * caratteri; gli a capo in mezzo restano.
 */
export function checkCloseReason(raw: unknown): CloseReasonCheck {
  if (typeof raw !== 'string') return { ok: false };
  const reason = raw.trim();
  const length = [...reason].length;
  return length >= REASON_MIN && length <= REASON_MAX ? { ok: true, reason } : { ok: false };
}

/** L'indirizzo del negozio su app, <app>/n/<sottodominio> (da PUBLIC_BASE_DOMAIN, come il link dell'invito). */
export function shopUrlOf(subdomain: string): string {
  const hosts = loginHosts(process.env.PUBLIC_BASE_DOMAIN ?? 'localhost');
  return `${hosts.protocol}://${hosts.app}/n/${subdomain}`;
}

/** Il messaggio d'errore per il log senza gli indirizzi dei titolari né altri indirizzi email. */
function logMessage(error: unknown, emails: readonly string[]): string {
  let message = errorMessage(error);
  for (const email of emails) message = withoutAddress(message, email);
  return message.replace(ADDRESS, '<indirizzo>');
}

/** Il nome dell'errore per il log, senza il messaggio (che può contenere l'id del cliente). */
const errorName = (error: unknown) => (error instanceof Error ? error.name : 'errore');

/**
 * Dopo il commit: billing.sync { customerId, force: true } per il cliente Stripe del negozio. Un accodamento non
 * riuscito va nel log senza l'id del cliente; l'azione resta fatta e la sincronizzazione arriva con il prossimo evento
 * di Stripe o con billing.events.retry.
 */
export async function enqueueShopSync(customerId: string, what: string): Promise<void> {
  try {
    await enqueueBillingSync(await getAppBoss(), customerId, { force: true });
  } catch (error) {
    console.error(`${what}, ma billing.sync non è stato accodato (${errorName(error)}).`);
  }
}

/**
 * Dopo il commit: un'email a ogni titolare attivo del negozio (shopOwnerContacts), costruita da `send`. Vero se tutte si
 * sono accodate (anche senza titolari); il log non ha indirizzi.
 */
export async function emailActiveOwners(
  shopId: string,
  what: string,
  send: (boss: JobSender, to: string, contacts: ShopOwnerContacts) => Promise<unknown>,
): Promise<boolean> {
  let contacts: ShopOwnerContacts;
  try {
    contacts = await shopOwnerContacts(shopId);
  } catch (error) {
    console.error(`${what}, ma i titolari da avvisare non sono stati letti (${logMessage(error, [])}).`);
    return false;
  }
  let failed = 0;
  for (const to of contacts.ownerEmails) {
    try {
      await send(await getAppBoss(), to, contacts);
    } catch (error) {
      failed += 1;
      console.error(
        `${what}, ma l'email a un titolare non è stata accodata (${logMessage(error, contacts.ownerEmails)}).`,
      );
    }
  }
  return failed === 0;
}

/**
 * Ferma su Stripe quello che il negozio ha in corso, prima della chiusura: la sessione di Checkout salvata, se è ancora
 * aperta, poi l'abbonamento con uno stato non finale. Null se tutto è fermo (o non c'era niente da fermare), altrimenti
 * il codice del rifiuto: il negozio non si chiude.
 */
async function stopStripeBilling(
  billing: ShopSubscriptionRow | null,
): Promise<'BILLING_NOT_CONFIGURED' | 'STRIPE_UNAVAILABLE' | null> {
  const sessionId = billing?.openCheckoutSessionId ?? null;
  const subscriptionId =
    billing !== null &&
    billing.stripeSubscriptionId !== null &&
    !FINAL_SUBSCRIPTION_STATUSES.has(billing.stripeStatus ?? '')
      ? billing.stripeSubscriptionId
      : null;
  if (sessionId === null && subscriptionId === null) return null;
  let stripe: ShopBillingStripe;
  try {
    stripe = appStripe();
  } catch (error) {
    if (error instanceof BillingNotConfiguredError) return 'BILLING_NOT_CONFIGURED';
    throw error;
  }
  try {
    if (sessionId !== null) await expireIfOpen(stripe, sessionId);
    if (subscriptionId !== null) await cancelSubscription(stripe, subscriptionId);
    return null;
  } catch (error) {
    if (stripeErrorType(error) === null) throw error;
    logStripeError('Chiusura del negozio dal pannello', error);
    return 'STRIPE_UNAVAILABLE';
  }
}

/**
 * Il giorno di Roma fino a cui restano i dati (AAAA-MM-GG): il giorno di Roma di closed_at più i giorni di conservazione,
 * contati come giorni di calendario, come la cancellazione (shops_to_purge: giorno di closed_at + conservazione + 1, alle
 * 3:00). Non a multipli di 24 ore: con il cambio dell'ora in mezzo, un negozio chiuso a tarda sera cadrebbe sul giorno
 * della cancellazione (correzione della revisione di ADM-T03, punto 2).
 */
export function keepUntilOf(closedAt: Date, retentionDays: number): string {
  const [year, month, day] = ROME_DAY.format(closedAt).split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + retentionDays)).toISOString().slice(0, 10);
}

/** Chiude il negozio dal pannello (ADM-012). */
export async function closeShopFromPanel(adminId: string, shopId: string, reason: unknown): Promise<CloseShopResult> {
  const checked = checkCloseReason(reason);
  if (!checked.ok) return { ok: false, code: 'INVALID_REASON' };
  if (!isLowercaseUuid(shopId)) return { ok: false, code: 'SHOP_NOT_FOUND' };
  const ctx = { shopId, userId: adminId, actor: 'admin' as const };

  const before = await withShop({ ...ctx, readOnly: true }, async (tx) => {
    const shop = await adminShopRowTx(tx, shopId);
    return shop === null ? null : { shop, billing: await shopSubscriptionRow(tx, shopId) };
  });
  if (before === null) return { ok: false, code: 'SHOP_NOT_FOUND' };
  if (before.shop.status === 'closed') return { ok: false, code: 'ALREADY_CLOSED' };

  const refused = await stopStripeBilling(before.billing);
  if (refused !== null) return { ok: false, code: refused };

  // La chiusura si salva da sola: dopo l'annullamento su Stripe nessun'altra lettura deve poterla annullare (correzione
  // della seconda revisione, punto 2). closed_at e la conservazione si leggono dopo, solo per l'email.
  try {
    await withShop(ctx, (tx) => adminCloseShopTx(tx, shopId, checked.reason));
  } catch (error) {
    const code = dbErrorCode(error);
    if (code === 'P0002') return { ok: false, code: 'SHOP_NOT_FOUND' };
    if (code === '55000') return { ok: false, code: 'ALREADY_CLOSED' };
    if (code === '22023') return { ok: false, code: 'INVALID_REASON' };
    throw error;
  }

  const what = 'Negozio chiuso dal pannello';
  const customerId = before.billing?.stripeCustomerId ?? null;
  if (customerId !== null) await enqueueShopSync(customerId, what);

  let keepUntil: string;
  try {
    const closed = await withShop({ ...ctx, readOnly: true }, (tx) => closedShopRetentionTx(tx, shopId));
    keepUntil = keepUntilOf(closed.closedAt, closed.retentionDays);
  } catch (error) {
    // Il negozio è chiuso: un errore qui toglie solo l'email, e la pagina dice che non è partita.
    console.error(
      `${what}, ma la data di conservazione non si legge (${error instanceof Error ? error.name : 'errore'}): ` +
        'email ai titolari non accodata.',
    );
    return { ok: true, emailsQueued: false };
  }
  const emailsQueued = await emailActiveOwners(shopId, what, (boss, to, contacts) =>
    enqueueEmail(boss, {
      to,
      template: 'shop-closed',
      data: { shopName: contacts.name, keepUntil, shopUrl: shopUrlOf(contacts.subdomain) },
    }),
  );
  return { ok: true, emailsQueued };
}

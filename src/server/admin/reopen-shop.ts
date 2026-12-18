// La riapertura di un negozio chiuso dal pannello (07 ADM-012, §Letture e scritture «Riapertura»; 02 admin_reopen_shop;
// ADM-T03, note (5), (6) del piano e (b), (d) della fase test, 17/12/2026). In withShop({ shopId, userId: adminId,
// actor: 'admin' }) prima il negozio (SHOP_NOT_FOUND; un negozio non closed è NOT_REOPENABLE), poi admin_reopen_shop,
// che lo riporta a trial e scrive shop_reopened (oltre i giorni di conservazione o con purge_requested_at: 55000,
// NOT_REOPENABLE). Dopo il commit, senza chiamate a Stripe: billing.sync forzato se il negozio ha un cliente Stripe (un
// abbonamento rimasto vivo si riallinea subito; uno terminato prima della riapertura lascia il negozio trial) e l'email
// shop-reopened { shopName, shopUrl } a ogni titolare attivo. Un accodamento non riuscito va nel log senza indirizzi e
// non annulla la riapertura (emailsQueued false).
import { adminReopenShopTx, adminShopRowTx, isLowercaseUuid } from '@/server/db/admin-writes';
import { shopSubscriptionRow } from '@/server/db/billing-checkout';
import { withShop } from '@/server/db/context';
import { dbErrorCode } from '@/server/db/errors';
import { enqueueEmail } from '@/server/email/enqueue';
import { emailActiveOwners, enqueueShopSync, shopUrlOf } from './close-shop';

export type ReopenShopCode = 'SHOP_NOT_FOUND' | 'NOT_REOPENABLE';

export type ReopenShopResult = { ok: true; emailsQueued: boolean } | { ok: false; code: ReopenShopCode };

type Reopened = { ok: true; customerId: string | null } | { ok: false; code: ReopenShopCode };

/** Riapre il negozio chiuso, in prova (ADM-012). */
export async function reopenShopFromPanel(adminId: string, shopId: string): Promise<ReopenShopResult> {
  if (!isLowercaseUuid(shopId)) return { ok: false, code: 'SHOP_NOT_FOUND' };
  let reopened: Reopened;
  try {
    reopened = await withShop({ shopId, userId: adminId, actor: 'admin' }, async (tx): Promise<Reopened> => {
      const shop = await adminShopRowTx(tx, shopId);
      if (shop === null) return { ok: false, code: 'SHOP_NOT_FOUND' };
      if (shop.status !== 'closed') return { ok: false, code: 'NOT_REOPENABLE' };
      await adminReopenShopTx(tx, shopId);
      return { ok: true, customerId: (await shopSubscriptionRow(tx, shopId))?.stripeCustomerId ?? null };
    });
  } catch (error) {
    const code = dbErrorCode(error);
    if (code === 'P0002') return { ok: false, code: 'SHOP_NOT_FOUND' };
    if (code === '55000') return { ok: false, code: 'NOT_REOPENABLE' };
    throw error;
  }
  if (!reopened.ok) return reopened;

  const what = 'Negozio riaperto dal pannello';
  if (reopened.customerId !== null) await enqueueShopSync(reopened.customerId, what);
  const emailsQueued = await emailActiveOwners(shopId, what, (boss, to, contacts) =>
    enqueueEmail(boss, {
      to,
      template: 'shop-reopened',
      data: { shopName: contacts.name, shopUrl: shopUrlOf(contacts.subdomain) },
    }),
  );
  return { ok: true, emailsQueued };
}

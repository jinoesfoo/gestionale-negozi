// I dati delle pagine Abbonamento e Impostazioni del gestionale (05 §Endpoint e BIL-017; 03 ACC-010; 08 OPS-020; note
// del piano di BIL-T06, decisione 3). Le pagine hanno già chiamato requireShopAccess (billing.view, settings.view);
// l'azione di salvataggio settings.manage.
// - subscriptionPageState: stato del negozio, piano e periodo dalla riga di subscriptions (scritta dalla
//   sincronizzazione) e moduli dell'abbonamento aperti, letti in sola lettura; un abbonamento conta se ha un id Stripe
//   e uno stato non finale.
// - saveShopFiscalData: salva i dati fiscali controllati con la riga shop_fiscal_data_updated (before/after dei soli
//   campi fiscali) nella stessa transazione; se nulla cambia non scrive nulla.
import { isDeepStrictEqual } from 'node:util';
import { sql } from 'drizzle-orm';
import { plans } from '@/config/plans';
import { audit } from '@/server/audit';
import type { AccessAuditMeta, ShopAccessCtx } from '@/server/auth/access';
import {
  openPaidModuleCodes,
  shopFiscalRow,
  type ShopFiscalRow,
  shopSubscriptionRow,
  updateShopFiscalRow,
} from '@/server/db/billing-checkout';
import { withShop } from '@/server/db/context';
import { FINAL_SUBSCRIPTION_STATUSES } from './checkout';
import type { FiscalData } from './fiscal-data';
import { type BillingNotice, billingNotice } from './notice';

export interface SubscriptionPageState {
  /** Lo stato del negozio (shops.status). */
  status: string;
  /** Vero con un abbonamento Stripe non finale. */
  hasSubscription: boolean;
  /** Il codice del piano attuale, se l'abbonamento c'è e il piano è nel listino. */
  planCode: string | null;
  currentPeriodEnd: Date | null;
  cancelScheduled: boolean;
  /** I codici dei moduli acquistati aperti (origine purchase). */
  purchasedModules: string[];
  /** I codici dei moduli aperti del piano (origine plan). */
  planModules: string[];
}

export async function subscriptionPageState(ctx: ShopAccessCtx): Promise<SubscriptionPageState> {
  return withShop({ ...ctx, readOnly: true }, async (tx) => {
    const row = await shopSubscriptionRow(tx, ctx.shopId);
    const modules = await openPaidModuleCodes(tx, ctx.shopId);
    const hasSubscription =
      row !== null &&
      row.stripeSubscriptionId !== null &&
      row.stripeStatus !== null &&
      !FINAL_SUBSCRIPTION_STATUSES.has(row.stripeStatus);
    const planCode =
      hasSubscription && plans.some((entry) => entry.code === row.planCode) ? (row.planCode as string) : null;
    return {
      status: ctx.shop.status,
      hasSubscription,
      planCode,
      currentPeriodEnd: hasSubscription ? row.currentPeriodEnd : null,
      cancelScheduled: hasSubscription && row.cancelAtPeriodEnd,
      purchasedModules: modules.filter((entry) => entry.source === 'purchase').map((entry) => entry.code),
      planModules: modules.filter((entry) => entry.source === 'plan').map((entry) => entry.code),
    };
  });
}

/** I dati fiscali salvati del negozio, per il modulo delle impostazioni. */
export async function shopFiscalData(ctx: ShopAccessCtx): Promise<ShopFiscalRow> {
  return withShop({ ...ctx, readOnly: true }, (tx) => shopFiscalRow(tx, ctx.shopId));
}

/** I campi fiscali da confrontare e da scrivere nel registro, con l'indirizzo come sta in shops. */
function comparable(data: ShopFiscalRow | FiscalData): ShopFiscalRow {
  return {
    legalName: data.legalName,
    vatNumber: data.vatNumber,
    taxCode: data.taxCode,
    sdiCode: data.sdiCode,
    pec: data.pec,
    address: data.address === null ? null : { ...data.address },
  };
}

/** Salva i dati fiscali del negozio con la riga di registro; nessuna scrittura se nulla cambia. */
export async function saveShopFiscalData(ctx: ShopAccessCtx, data: FiscalData, meta: AccessAuditMeta): Promise<void> {
  await withShop(ctx, async (tx) => {
    const before = comparable(await shopFiscalRow(tx, ctx.shopId));
    const after = comparable(data);
    if (isDeepStrictEqual(before, after)) return;
    await updateShopFiscalRow(tx, ctx.shopId, after);
    await audit(tx, {
      actorType: 'user',
      action: 'shop_fiscal_data_updated',
      objectType: 'shop',
      objectId: ctx.shopId,
      before,
      after,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  });
}

/**
 * Il contenuto del banner di fatturazione per il negozio del contesto (05 BIL-010, BIL-011; decisione 2 del piano di
 * BIL-T07: lo mostrano le pagine, che hanno già fatto il controllo d'accesso). Negli stati senza banner non legge nulla;
 * in payment_failed e suspended legge grace_started_at e graceDays (platform_config_get, U) in sola lettura.
 */
export async function billingNoticeFor(ctx: ShopAccessCtx, now: Date = new Date()): Promise<BillingNotice | null> {
  const status = ctx.shop.status;
  if (status !== 'payment_failed' && status !== 'suspended') return null;
  const saved = await withShop({ ...ctx, readOnly: true }, async (tx) => {
    const shop = await tx.execute<{ grace_started_at: Date | string | null }>(
      sql`SELECT grace_started_at FROM public.shops WHERE id = ${ctx.shopId}::uuid`,
    );
    const config = await tx.execute<{ value: unknown }>(
      sql`SELECT value FROM public.platform_config_get() WHERE key = 'graceDays'`,
    );
    const value = shop.rows[0]?.grace_started_at ?? null;
    return {
      graceStartedAt: value === null ? null : value instanceof Date ? value : new Date(value),
      graceDays: Number(config.rows[0]?.value),
    };
  });
  const { graceStartedAt, graceDays } = saved;
  return billingNotice({ status, graceStartedAt, graceDays: Number.isFinite(graceDays) ? graceDays : 7, now });
}

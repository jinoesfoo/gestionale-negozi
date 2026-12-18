// Il Checkout dal gestionale, POST /n/<slug>/api/billing/checkout (05 §Endpoint, BIL-002 e BIL-017; 08 OPS-048; note
// del piano di BIL-T06). La route ha già chiamato requireShopAccess con billing.manage; qui, nell'ordine:
// 1. il corpo { plan, modules }: piano del listino, moduli acquistabili senza ripetizioni (400 INVALID_REQUEST);
// 2. in una sola withShop del negozio: dati fiscali completi (409 FISCAL_DATA_REQUIRED) e condizioni accettate nella
//    versione corrente da un titolare di oggi (403 TERMS_REQUIRED), poi i prezzi correnti per lookup_key (503 se il
//    listino non c'è), poi billing_customer_for_shop, che blocca la riga del negozio; il cliente Stripe, se manca, si
//    crea con la chiave di idempotenza `customer-<shop_id>` e solo metadata.shop_id (parametri sempre uguali, così un
//    nuovo tentativo con la stessa chiave non dà idempotency_error), e a ogni avvio si intesta con l'email del titolare
//    che paga, la ragione sociale e l'indirizzo; il controllo su Stripe che il cliente non abbia abbonamenti non finali
//    (409 SUBSCRIPTION_EXISTS); la sessione salvata, fatta scadere solo se è ancora `open` (una sessione `expired` o
//    `complete`, o sparita, si ignora); la sessione nuova in modalità abbonamento, senza payment_method_types (i metodi
//    li decide il Dashboard); billing_attach_checkout e la riga checkout_started, nella stessa transazione.
// La risposta è { url } della sessione: la pagina porta il browser su Stripe.
import { plans, purchasableModules } from '@/config/plans';
import { TERMS } from '@/config/terms';
import { audit } from '@/server/audit';
import { accessAuditMeta, type ShopAccessCtx } from '@/server/auth/access';
import {
  billingAttachCheckout,
  billingCustomerForShop,
  ownerAcceptedTerms,
  shopFiscalRow,
  type ShopFiscalRow,
  shopSubscriptionRow,
  userEmail,
} from '@/server/db/billing-checkout';
import { withShop } from '@/server/db/context';
import { appStripe, type ShopBillingStripe } from './app-stripe';
import { isResourceMissing } from './billing-stripe';
import { isFiscalDataComplete } from './fiscal-data';
import { BillingFailure, handleBilling, readJsonBody, shopAppUrl } from './http';
import { currentPriceId } from './prices';

/** Gli stati finali di un abbonamento Stripe: tutti gli altri contano come abbonamento esistente (BIL-002). */
export const FINAL_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set(['canceled', 'incomplete_expired']);

interface CheckoutBody {
  plan: string;
  modules: string[];
}

/** Il corpo { plan, modules } controllato, oppure null. */
function parseCheckoutBody(value: unknown): CheckoutBody | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { plan, modules = [] } = value as { plan?: unknown; modules?: unknown };
  if (typeof plan !== 'string' || !plans.some((entry) => entry.code === plan)) return null;
  if (!Array.isArray(modules)) return null;
  const codes: string[] = [];
  for (const code of modules) {
    if (typeof code !== 'string' || !purchasableModules.some((entry) => entry.code === code)) return null;
    if (codes.includes(code)) return null;
    codes.push(code);
  }
  return { plan, modules: codes };
}

/** I dati con cui si intesta il cliente Stripe: email di chi paga, ragione sociale e indirizzo di fatturazione. */
function customerDetails(fiscal: ShopFiscalRow, email: string | null) {
  const address = fiscal.address ?? {};
  return {
    ...(email === null ? {} : { email }),
    name: fiscal.legalName ?? '',
    address: {
      line1: address.street ?? '',
      city: address.city ?? '',
      postal_code: address.zip ?? '',
      state: address.province ?? '',
      country: address.country ?? 'IT',
    },
  };
}

/**
 * Fa scadere la sessione di Checkout salvata solo se è ancora aperta; una sessione sparita si ignora. La usa anche la
 * chiusura di un negozio dal pannello (07 ADM-012; ADM-T03, nota (5) del piano).
 */
export async function expireIfOpen(stripe: Pick<ShopBillingStripe, 'checkout'>, sessionId: string): Promise<void> {
  let status: string | null;
  try {
    status = (await stripe.checkout.sessions.retrieve(sessionId)).status;
  } catch (error) {
    if (isResourceMissing(error)) return;
    throw error;
  }
  if (status === 'open') await stripe.checkout.sessions.expire(sessionId);
}

/** La risposta della route del Checkout per il negozio del contesto. */
export async function checkoutResponse(ctx: ShopAccessCtx, request: Request): Promise<Response> {
  return handleBilling(async () => {
    const body = parseCheckoutBody(await readJsonBody(request));
    if (body === null) throw new BillingFailure('INVALID_REQUEST');
    const meta = accessAuditMeta(request.headers);
    const slug = ctx.shop.subdomain;

    const url = await withShop(ctx, async (tx) => {
      const fiscal = await shopFiscalRow(tx, ctx.shopId);
      if (!isFiscalDataComplete(fiscal)) throw new BillingFailure('FISCAL_DATA_REQUIRED');
      if (!(await ownerAcceptedTerms(tx, ctx.shopId, TERMS.version))) throw new BillingFailure('TERMS_REQUIRED');

      const stripe = appStripe();
      const prices = [await currentPriceId(stripe, 'plan', body.plan)];
      for (const code of body.modules) prices.push(await currentPriceId(stripe, 'module', code));

      const email = ctx.userId === null ? null : await userEmail(tx, ctx.userId);
      let customer = await billingCustomerForShop(tx, ctx.shopId);
      if (customer === null) {
        const created = await stripe.customers.create(
          { metadata: { shop_id: ctx.shopId } },
          { idempotencyKey: `customer-${ctx.shopId}` },
        );
        customer = created.id;
      }
      await stripe.customers.update(customer, customerDetails(fiscal, email));

      for await (const subscription of stripe.subscriptions.list({ customer, status: 'all', limit: 100 })) {
        if (!FINAL_SUBSCRIPTION_STATUSES.has(subscription.status)) throw new BillingFailure('SUBSCRIPTION_EXISTS');
      }

      const saved = (await shopSubscriptionRow(tx, ctx.shopId))?.openCheckoutSessionId ?? null;
      if (saved !== null) await expireIfOpen(stripe, saved);

      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer,
        client_reference_id: ctx.shopId,
        line_items: prices.map((price) => ({ price, quantity: 1 })),
        success_url: shopAppUrl(slug, '/abbonamento?checkout=completato'),
        cancel_url: shopAppUrl(slug, '/abbonamento?checkout=annullato'),
        locale: 'it',
      });
      if (session.url === null) throw new Error('Stripe ha creato la sessione di Checkout senza indirizzo.');

      await billingAttachCheckout(tx, ctx.shopId, customer, session.id);
      await audit(tx, {
        actorType: 'user',
        action: 'checkout_started',
        objectType: 'checkout_session',
        objectId: session.id,
        after: { plan: body.plan, modules: body.modules },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return session.url;
    });
    return Response.json({ url });
  });
}

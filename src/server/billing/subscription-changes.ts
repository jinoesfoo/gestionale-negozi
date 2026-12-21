// Il cambio di piano e i moduli dal gestionale: POST /n/<slug>/api/billing/plan { plan } e
// POST /n/<slug>/api/billing/modules { add } oppure { remove } (05 §Endpoint, BIL-003 e BIL-004; 08 OPS-048; note del
// piano di BIL-T06, decisioni 2 e 3). La route ha già chiamato requireShopAccess con billing.manage (l'Origin, NEG-011,
// lo controlla il proxy). Poi, nell'ordine:
// 1. il corpo (400 INVALID_REQUEST): un piano del listino; un solo modulo acquistabile, da aggiungere o da togliere;
// 2. in una sola withShop del negozio: condizioni accettate (403 TERMS_REQUIRED, per i moduli decisione 2), poi
//    billing_customer_for_shop, che blocca la riga del negozio: due modifiche contemporanee vanno una dopo l'altra;
//    l'abbonamento più recente non finale del cliente, riletto da Stripe (409 NO_SUBSCRIPTION se non c'è), con tutte le
//    sue voci; le voci si riconoscono dal prodotto del prezzo (prod_<codice>, BIL-001), con metadata.code come
//    controllo secondario, mai dalla lookup_key (una voce su un prezzo vecchio non ce l'ha più); il prezzo nuovo è
//    sempre il corrente, cercato per lookup_key; ogni modifica usa proration_behavior 'create_prorations' e lascia
//    intatte le altre voci; poi la riga di registro (plan_changed, module_added, module_removed);
// 3. dopo il commit, billing.sync { customerId, force: true } (la stessa chiamata del pannello, ADM-005), che allinea
//    shop_modules e plan_code. Se l'accodamento non riesce la modifica su Stripe resta fatta: lo dice il log, e la
//    sincronizzazione arriva comunque con l'evento customer.subscription.updated che Stripe manda.
// La risposta è { ok: true }. Da ADM-T03 (07 ADM-005; nota (9) del piano, 17/12/2026) il cambio di piano è il nucleo
// comune changePlanInShop, con chi agisce, IP e user agent e il controllo delle condizioni come parametri: la route del
// titolare lo chiama con actor 'user' e il controllo delle condizioni, il pannello (src/server/admin/change-plan.ts)
// con actor 'admin' e senza, perché le condizioni le accetta il titolare e non l'amministratore.
import type Stripe from 'stripe';
import { plans, purchasableModules, stripeProductId } from '@/config/plans';
import { TERMS } from '@/config/terms';
import { audit } from '@/server/audit';
import { accessAuditMeta, type ShopAccessCtx } from '@/server/auth/access';
import { billingCustomerForShop, ownerAcceptedTerms } from '@/server/db/billing-checkout';
import { type Tx, withShop } from '@/server/db/context';
import { getAppBoss } from '@/server/jobs/app-boss';
import { appStripe, type ShopBillingStripe } from './app-stripe';
import { FINAL_SUBSCRIPTION_STATUSES } from './checkout';
import { BillingFailure, handleBilling, readJsonBody } from './http';
import { currentPriceId } from './prices';
import { enqueueBillingSync } from './sync-queue';

/** Un piano o un modulo acquistabile del listino riconosciuto da una voce dell'abbonamento. */
type ItemCode = { kind: 'plan' | 'module'; code: string };

/** Il codice della voce dal prodotto del suo prezzo; null per una voce sconosciuta (BIL-001). */
function itemCode(item: Stripe.SubscriptionItem): ItemCode | null {
  const product = typeof item.price.product === 'string' ? item.price.product : item.price.product.id;
  const metadataCode = item.price.metadata?.code;
  const matches = (code: string) =>
    stripeProductId(code) === product && (metadataCode === undefined || metadataCode === code);
  const plan = plans.find((entry) => matches(entry.code));
  if (plan !== undefined) return { kind: 'plan', code: plan.code };
  const purchasable = purchasableModules.find((entry) => matches(entry.code));
  return purchasable === undefined ? null : { kind: 'module', code: purchasable.code };
}

/** L'abbonamento più recente del cliente con uno stato non finale, oppure null. */
async function currentSubscription(stripe: ShopBillingStripe, customer: string): Promise<Stripe.Subscription | null> {
  for await (const subscription of stripe.subscriptions.list({ customer, status: 'all', limit: 100 })) {
    if (!FINAL_SUBSCRIPTION_STATUSES.has(subscription.status)) return subscription;
  }
  return null;
}

/** Tutte le voci dell'abbonamento: oltre la prima pagina si scorrono con subscriptionItems.list. */
async function subscriptionItems(
  stripe: ShopBillingStripe,
  subscription: Stripe.Subscription,
): Promise<Stripe.SubscriptionItem[]> {
  if (!subscription.items.has_more) return subscription.items.data;
  const items: Stripe.SubscriptionItem[] = [];
  for await (const item of stripe.subscriptionItems.list({ subscription: subscription.id, limit: 100 })) {
    items.push(item);
  }
  return items;
}

interface LockedSubscription {
  stripe: ShopBillingStripe;
  customer: string;
  subscription: Stripe.Subscription;
  items: { item: Stripe.SubscriptionItem; code: ItemCode | null }[];
}

/**
 * Nella transazione del negozio: le condizioni accettate (solo se `checkTerms`), il blocco della riga con il cliente
 * Stripe e l'abbonamento non finale con le sue voci riconosciute.
 */
async function lockSubscription(tx: Tx, shopId: string, checkTerms: boolean): Promise<LockedSubscription> {
  if (checkTerms && !(await ownerAcceptedTerms(tx, shopId, TERMS.version))) throw new BillingFailure('TERMS_REQUIRED');
  const customer = await billingCustomerForShop(tx, shopId);
  if (customer === null) throw new BillingFailure('NO_SUBSCRIPTION');
  const stripe = appStripe();
  const subscription = await currentSubscription(stripe, customer);
  if (subscription === null) throw new BillingFailure('NO_SUBSCRIPTION');
  const items = (await subscriptionItems(stripe, subscription)).map((item) => ({ item, code: itemCode(item) }));
  return { stripe, customer, subscription, items };
}

/** Accoda la sincronizzazione forzata del cliente; un errore va nel log, senza l'id del cliente. */
async function enqueueForcedSync(customer: string): Promise<void> {
  try {
    await enqueueBillingSync(await getAppBoss(), customer, { force: true });
  } catch (error) {
    console.error(
      `Abbonamento cambiato su Stripe, ma billing.sync non è stato accodato (${error instanceof Error ? error.name : 'errore'}): ` +
        'lo riallinea il prossimo evento di Stripe.',
    );
  }
}

/** IP e user agent della richiesta, per le righe di registro. */
export interface PlanChangeMeta {
  ip: string | null;
  userAgent: string | null;
}

/** Le colonne comuni delle righe di registro di questa pagina. */
const auditBase = (actorType: 'user' | 'admin', meta: PlanChangeMeta, subscription: Stripe.Subscription) => ({
  actorType,
  objectType: 'subscription',
  objectId: subscription.id,
  ip: meta.ip,
  userAgent: meta.userAgent,
});

/** Il corpo { plan } controllato, oppure null. */
function parsePlanBody(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { plan } = value as { plan?: unknown };
  return isPlanCode(plan) ? plan : null;
}

/** Chi cambia il piano: il titolare dal gestionale o l'amministratore dal pannello. */
export interface PlanChangeActor {
  shopId: string;
  /** L'utente del contesto: il titolare, o l'amministratore. */
  userId: string;
  actor: 'user' | 'admin';
  meta: PlanChangeMeta;
  /** Vero per la route del titolare: le condizioni del servizio accettate da un titolare (OPS-048). */
  checkTerms: boolean;
}

/**
 * Il nucleo comune del cambio di piano (BIL-003, ADM-005): in una withShop del negozio, con l'autore dato, la voce di
 * piano passa al prezzo corrente del piano nuovo e si scrive plan_changed; dopo il commit billing.sync forzato. Gli
 * esiti attesi sono eccezioni (BillingFailure, listino o chiave non configurati, errori di Stripe): le traduce chi
 * chiama. `plan` è già un piano del listino.
 */
export async function changePlanInShop(who: PlanChangeActor, plan: string): Promise<void> {
  const ctx = { shopId: who.shopId, userId: who.userId, actor: who.actor, readOnly: false };
  const customer = await withShop(ctx, async (tx) => {
    const locked = await lockSubscription(tx, who.shopId, who.checkTerms);
    const planItem = locked.items.find((entry) => entry.code?.kind === 'plan');
    if (planItem === undefined) throw new BillingFailure('NO_SUBSCRIPTION');
    const current = planItem.code!.code;
    if (current === plan) throw new BillingFailure('SAME_PLAN');
    const price = await currentPriceId(locked.stripe, 'plan', plan);
    await locked.stripe.subscriptionItems.update(planItem.item.id, {
      price,
      proration_behavior: 'create_prorations',
    });
    await audit(tx, {
      ...auditBase(who.actor, who.meta, locked.subscription),
      action: 'plan_changed',
      before: { plan: current },
      after: { plan },
    });
    return locked.customer;
  });
  await enqueueForcedSync(customer);
}

/** Vero se il valore è il codice di un piano del listino. */
export function isPlanCode(value: unknown): value is string {
  return typeof value === 'string' && plans.some((entry) => entry.code === value);
}

/** La risposta della route del cambio di piano (BIL-003). */
export async function planChangeResponse(ctx: ShopAccessCtx, request: Request): Promise<Response> {
  return handleBilling(async () => {
    const plan = parsePlanBody(await readJsonBody(request));
    if (plan === null) throw new BillingFailure('INVALID_REQUEST');
    const meta = accessAuditMeta(request.headers);
    await changePlanInShop({ shopId: ctx.shopId, userId: ctx.userId, actor: 'user', meta, checkTerms: true }, plan);
    return Response.json({ ok: true });
  });
}

type ModuleChange = { kind: 'add' | 'remove'; code: string };

/** Il corpo { add } oppure { remove } con un modulo acquistabile, oppure null. */
function parseModulesBody(value: unknown): ModuleChange | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { add, remove } = value as { add?: unknown; remove?: unknown };
  if ((add === undefined) === (remove === undefined)) return null;
  const code = add ?? remove;
  if (typeof code !== 'string' || !purchasableModules.some((entry) => entry.code === code)) return null;
  return { kind: add === undefined ? 'remove' : 'add', code };
}

/** La risposta della route dei moduli (BIL-004). */
export async function modulesChangeResponse(ctx: ShopAccessCtx, request: Request): Promise<Response> {
  return handleBilling(async () => {
    const change = parseModulesBody(await readJsonBody(request));
    if (change === null) throw new BillingFailure('INVALID_REQUEST');
    const meta = accessAuditMeta(request.headers);
    const customer = await withShop(ctx, async (tx) => {
      const locked = await lockSubscription(tx, ctx.shopId, true);
      const present = locked.items.find((entry) => entry.code?.kind === 'module' && entry.code.code === change.code);
      if (change.kind === 'add') {
        if (present !== undefined) throw new BillingFailure('MODULE_ALREADY_ACTIVE');
        const price = await currentPriceId(locked.stripe, 'module', change.code);
        await locked.stripe.subscriptionItems.create({
          subscription: locked.subscription.id,
          price,
          quantity: 1,
          proration_behavior: 'create_prorations',
        });
        await audit(tx, {
          ...auditBase('user', meta, locked.subscription),
          action: 'module_added',
          after: { module: change.code },
        });
      } else {
        if (present === undefined) throw new BillingFailure('MODULE_NOT_IN_SUBSCRIPTION');
        await locked.stripe.subscriptionItems.del(present.item.id, { proration_behavior: 'create_prorations' });
        await audit(tx, {
          ...auditBase('user', meta, locked.subscription),
          action: 'module_removed',
          before: { module: change.code },
        });
      }
      return locked.customer;
    });
    await enqueueForcedSync(customer);
    return Response.json({ ok: true });
  });
}

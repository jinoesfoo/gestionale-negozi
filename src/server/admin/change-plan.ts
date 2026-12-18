// Il cambio di piano dal dettaglio di un negozio nel pannello (07 ADM-005 e ADM-010, §Letture e scritture «Cambio
// piano»; 05 BIL-003; ADM-T03, note (9) del piano e (b), (c) della fase test, 17/12/2026). È il nucleo comune con la route
// del titolare (changePlanInShop di src/server/billing/subscription-changes.ts) con l'amministratore come autore:
// plan_changed con actor_type 'admin', IP e user agent della richiesta, senza il controllo delle condizioni del titolare
// (le accetta lui, non l'amministratore), e billing.sync forzato dopo il commit. Gli esiti attesi diventano codici, che
// la pagina mostra in italiano; un rifiuto non scrive su Stripe, nel registro né nella coda.
import { BillingNotConfiguredError } from '@/server/billing/app-stripe';
import { BillingFailure, logStripeError, stripeErrorType } from '@/server/billing/http';
import { PriceNotConfiguredError } from '@/server/billing/prices';
import { changePlanInShop, isPlanCode } from '@/server/billing/subscription-changes';
import { isLowercaseUuid } from '@/server/db/admin-writes';

export type ChangePlanCode =
  | 'INVALID_REQUEST'
  | 'NO_SUBSCRIPTION'
  | 'SAME_PLAN'
  | 'PRICE_NOT_CONFIGURED'
  | 'BILLING_NOT_CONFIGURED'
  | 'STRIPE_UNAVAILABLE';

export type ChangePlanResult = { ok: true } | { ok: false; code: ChangePlanCode };

/** I codici di BillingFailure che il cambio di piano può dare (gli altri non nascono senza il controllo delle condizioni). */
const FAILURE_CODES: ReadonlySet<string> = new Set<ChangePlanCode>([
  'INVALID_REQUEST',
  'NO_SUBSCRIPTION',
  'SAME_PLAN',
  'PRICE_NOT_CONFIGURED',
  'BILLING_NOT_CONFIGURED',
  'STRIPE_UNAVAILABLE',
]);

/** Il piano del negozio passa a `plan` su Stripe, con l'amministratore come autore. */
export async function changePlanFromPanel(
  adminId: string,
  shopId: string,
  plan: unknown,
  meta: { ip: string | null; userAgent: string | null },
): Promise<ChangePlanResult> {
  if (!isPlanCode(plan) || !isLowercaseUuid(shopId)) return { ok: false, code: 'INVALID_REQUEST' };
  try {
    await changePlanInShop({ shopId, userId: adminId, actor: 'admin', meta, checkTerms: false }, plan);
    return { ok: true };
  } catch (error) {
    if (error instanceof BillingFailure && FAILURE_CODES.has(error.code)) {
      return { ok: false, code: error.code as ChangePlanCode };
    }
    if (error instanceof PriceNotConfiguredError) {
      console.error(error.message);
      return { ok: false, code: 'PRICE_NOT_CONFIGURED' };
    }
    if (error instanceof BillingNotConfiguredError) return { ok: false, code: 'BILLING_NOT_CONFIGURED' };
    if (stripeErrorType(error) !== null) {
      logStripeError('Cambio di piano dal pannello', error);
      return { ok: false, code: 'STRIPE_UNAVAILABLE' };
    }
    throw error;
  }
}

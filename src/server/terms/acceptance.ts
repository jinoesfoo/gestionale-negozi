// L'accettazione delle condizioni del servizio dalla pagina /n/<slug>/condizioni (08 OPS-048; OPS-T11, note del piano).
// La pagina e la sua azione hanno già chiamato requireShopAccess con l'opzione delle condizioni da accettare (03
// §requireShopAccess; l'azione anche con terms.accept).
// - termsPageState legge, in una withShop di sola lettura, se un titolare attivo ha accettato la versione corrente
//   (ownerAcceptedTerms, la stessa regola del controllo d'accesso) e se il negozio ha un cliente Stripe (allora il
//   titolare vede anche il pulsante del portale, 05 BIL-003, che resta aperto senza accettazione).
// - recordTermsAcceptance scrive, in una withShop, la riga di terms_acceptances (versione corrente, clausole nell'ordine
//   di TERMS, IP) e la riga terms_accepted del registro, come l'invito (src/server/auth/invites.ts).
import { sql } from 'drizzle-orm';
import { TERMS } from '@/config/terms';
import { audit } from '@/server/audit';
import type { AccessAuditMeta, ShopAccessCtx } from '@/server/auth/access';
import { ownerAcceptedTerms, shopSubscriptionRow } from '@/server/db/billing-checkout';
import { withShop } from '@/server/db/context';

export interface TermsPageState {
  /** Un titolare attivo ha accettato la versione corrente. */
  accepted: boolean;
  /** Il negozio ha un cliente Stripe: il portale dei pagamenti si può aprire. */
  hasCustomer: boolean;
}

export async function termsPageState(ctx: ShopAccessCtx): Promise<TermsPageState> {
  return withShop({ ...ctx, readOnly: true }, async (tx) => {
    const accepted = await ownerAcceptedTerms(tx, ctx.shopId, TERMS.version);
    const subscription = await shopSubscriptionRow(tx, ctx.shopId);
    return { accepted, hasCustomer: subscription?.stripeCustomerId != null };
  });
}

/** Salva l'accettazione della versione corrente da parte dell'utente del contesto, con la riga di registro. */
export async function recordTermsAcceptance(
  ctx: ShopAccessCtx,
  clauses: readonly string[],
  meta: AccessAuditMeta,
): Promise<void> {
  await withShop(ctx, async (tx) => {
    await tx.execute(
      sql`INSERT INTO public.terms_acceptances (shop_id, user_id, version, clauses, ip)
          VALUES (${ctx.shopId}::uuid, ${ctx.userId}, ${TERMS.version}, ${JSON.stringify(clauses)}::jsonb,
                  ${meta.ip}::inet)`,
    );
    await audit(tx, {
      actorType: 'user',
      action: 'terms_accepted',
      objectType: 'terms',
      objectId: TERMS.version,
      after: { version: TERMS.version, clauses: [...clauses] },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  });
}

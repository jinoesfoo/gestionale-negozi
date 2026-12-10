// Il portale cliente di Stripe dal gestionale, POST /n/<slug>/api/billing/portal (05 §Endpoint e BIL-003; note del
// piano di BIL-T06, «Scelte del piano»; anticipi di BIL-T01, righe 422-428). La route ha già chiamato
// requireShopAccess con billing.manage. Il portale non chiede le condizioni accettate: serve a cambiare il metodo di
// pagamento, scaricare le ricevute e annullare a fine periodo. La sessione si crea al clic (scade dopo 5 minuti se non
// usata) sempre con la configurazione di STRIPE_PORTAL_CONFIGURATION_ID, creata da stripe:seed (senza, varrebbe la
// predefinita del Dashboard, che permette di cambiare i dati di fatturazione), con il ritorno su /n/<slug>/abbonamento,
// in italiano e senza after_expiration (il recupero via email aprirebbe il portale senza passare dal gestionale).
// Variabile vuota o segnaposto, o configurazione rifiutata da Stripe (disattivata, di un'altra sandbox): 503
// PORTAL_NOT_CONFIGURED. Nessun cliente Stripe: 409 NO_CUSTOMER. La risposta è { url } della sessione.
import { isPlaceholder } from '@/config/env';
import type { ShopAccessCtx } from '@/server/auth/access';
import { shopSubscriptionRow } from '@/server/db/billing-checkout';
import { withShop } from '@/server/db/context';
import { appStripe } from './app-stripe';
import { BillingFailure, handleBilling, logStripeError, shopAppUrl, stripeErrorType } from './http';

/** La risposta della route del portale per il negozio del contesto. */
export async function portalResponse(ctx: ShopAccessCtx): Promise<Response> {
  return handleBilling(async () => {
    const row = await withShop({ ...ctx, readOnly: true }, (tx) => shopSubscriptionRow(tx, ctx.shopId));
    if (row === null || row.stripeCustomerId === null) throw new BillingFailure('NO_CUSTOMER');
    const configuration = process.env.STRIPE_PORTAL_CONFIGURATION_ID;
    if (configuration === undefined || configuration === '' || isPlaceholder(configuration)) {
      throw new BillingFailure('PORTAL_NOT_CONFIGURED');
    }
    const stripe = appStripe();
    let url: string;
    try {
      const session = await stripe.billingPortal.sessions.create({
        customer: row.stripeCustomerId,
        configuration,
        return_url: shopAppUrl(ctx.shop.subdomain, '/abbonamento'),
        locale: 'it',
      });
      url = session.url;
    } catch (error) {
      if (stripeErrorType(error) !== 'StripeInvalidRequestError') throw error;
      logStripeError('Portale del cliente (configurazione rifiutata)', error);
      throw new BillingFailure('PORTAL_NOT_CONFIGURED');
    }
    return Response.json({ url });
  });
}

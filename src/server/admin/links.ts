// I collegamenti esterni del dettaglio di un negozio nel pannello (07 ADM-006; ADM-T03, note (12) del piano e (b) della
// fase test, 17/12/2026). Funzione pura: la chiave Stripe la passa la pagina (STRIPE_SECRET_KEY) e serve solo a
// scegliere fra i dati di prova e quelli reali del Dashboard; non compare mai nel link.

const DASHBOARD = 'https://dashboard.stripe.com';

/**
 * Il cliente nel Dashboard di Stripe: /test/customers/<id> con una chiave di prova, un segnaposto o nessuna chiave,
 * /customers/<id> solo con una chiave reale (sk_live_).
 */
export function stripeCustomerUrl(customerId: string, stripeSecretKey: string | undefined): string {
  const live = typeof stripeSecretKey === 'string' && stripeSecretKey.startsWith('sk_live_');
  return `${DASHBOARD}/${live ? '' : 'test/'}customers/${encodeURIComponent(customerId)}`;
}

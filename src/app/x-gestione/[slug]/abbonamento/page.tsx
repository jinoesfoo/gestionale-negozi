// La pagina Abbonamento del negozio, /n/<slug>/abbonamento (05 §Endpoint, BIL-002, BIL-003, BIL-004, BIL-017; 03
// ACC-010; BIL-T06). La vede solo chi ha billing.view (il titolare: responsabile e contabile ricevono 403 con la riga
// access_denied); i comandi compaiono solo con billing.manage (oggi lo stesso ruolo: le due azioni restano distinte
// perché la matrice possa cambiare senza toccare la pagina).
// Mostra lo stato del negozio, il piano attuale e la fine del periodo (dalla riga di subscriptions, scritta dalla
// sincronizzazione), il listino dei piani e dei moduli acquistabili con il prezzo mensile in euro e la dicitura
// «IVA esclusa, se dovuta» (priceNote, BIL-017). Al ritorno da Stripe (?checkout=completato) dice che l'abbonamento si
// attiva appena Stripe conferma il pagamento: la sincronizzazione è asincrona; con ?checkout=annullato lo dice.
import { plans, priceNote, purchasableModules } from '@/config/plans';
import { MODULES } from '@/modules/registry';
import { requireShopAccess } from '@/server/auth/access';
import { can } from '@/server/auth/permissions';
import { billingNoticeFor, subscriptionPageState } from '@/server/billing/shop-pages';
import { BillingNoticeBanner } from '../billing-notice';
import { BillingControls, type PriceOption } from './billing-controls';

const STATUS_LABELS: Readonly<Record<string, string>> = {
  trial: 'in prova',
  active: 'attivo',
  payment_processing: 'pagamento in elaborazione',
  payment_failed: 'pagamento non riuscito',
  suspended: 'sospeso',
  closed: 'chiuso',
};

const EURO = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const DATE = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

const euro = (cents: number) => EURO.format(cents / 100);

/** Il nome del modulo dal registro (il codice stesso, se il registro non lo conosce). */
const moduleName = (code: string) => MODULES.find((manifest) => manifest.code === code)?.name ?? code;

export default async function SubscriptionPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const ctx = await requireShopAccess(slug, { action: 'billing.view' });
  const query = await searchParams;
  const state = await subscriptionPageState(ctx);
  const notice = await billingNoticeFor(ctx);
  const canManage = can(ctx.role, 'billing.manage');
  const planOptions: PriceOption[] = plans.map((plan) => ({
    code: plan.code,
    name: plan.name,
    price: euro(plan.monthlyCents),
  }));
  const moduleOptions: PriceOption[] = purchasableModules.map((entry) => ({
    code: entry.code,
    name: entry.name,
    price: euro(entry.monthlyCents),
  }));
  const currentPlan = plans.find((plan) => plan.code === state.planCode);

  return (
    <main>
      <BillingNoticeBanner notice={notice} slug={ctx.shop.subdomain} canViewBilling={can(ctx.role, 'billing.view')} />
      <h1>Abbonamento</h1>
      {query.checkout === 'completato' ? (
        <p role="status">Pagamento inviato: l’abbonamento si attiva appena Stripe conferma il pagamento.</p>
      ) : null}
      {query.checkout === 'annullato' ? <p role="status">Pagamento annullato: puoi riprovare quando vuoi.</p> : null}
      {query.modifica === 'inviata' ? (
        <p role="status">Modifica inviata a Stripe: piano e moduli si aggiornano qui appena arriva la conferma.</p>
      ) : null}
      <p>Stato: {STATUS_LABELS[state.status] ?? state.status}</p>
      {currentPlan !== undefined ? <p>Piano attuale: {currentPlan.name}</p> : null}
      {state.currentPeriodEnd !== null ? (
        <p>
          {state.cancelScheduled ? 'Annullamento programmato: termina il ' : 'Prossimo rinnovo: '}
          {DATE.format(state.currentPeriodEnd)}
        </p>
      ) : null}
      {state.planModules.length + state.purchasedModules.length > 0 ? (
        <p>
          Moduli attivi: {[...state.planModules, ...state.purchasedModules].map((code) => moduleName(code)).join(', ')}
        </p>
      ) : null}

      <section aria-label="Listino">
        <h2>Listino</h2>
        <ul>
          {plans.map((plan) => (
            <li key={plan.code}>
              {plan.name}: {euro(plan.monthlyCents)} al mese, con {plan.modules.map(moduleName).join(', ')}
            </li>
          ))}
          {purchasableModules.map((entry) => (
            <li key={entry.code}>
              {entry.name} (modulo aggiuntivo): {euro(entry.monthlyCents)} al mese
            </li>
          ))}
        </ul>
        <p>Prezzi {priceNote}.</p>
      </section>

      {canManage ? (
        <BillingControls
          slug={ctx.shop.subdomain}
          hasSubscription={state.hasSubscription}
          plans={planOptions}
          modules={moduleOptions}
          currentPlan={state.planCode}
          purchasedModules={state.purchasedModules}
        />
      ) : null}
    </main>
  );
}

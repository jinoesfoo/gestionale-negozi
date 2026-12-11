// Le email ai titolari sullo stato dei pagamenti del negozio (05 BIL-010, BIL-011, BIL-014; note del piano di BIL-T07):
// le accoda billing.sync dopo il commit, una per ciascun titolare attivo, con il collegamento alla pagina Abbonamento
// del negozio (una pagina che richiede il login: nessun segreto). Data e ora della sospensione nel fuso di Roma.
// - payment-failed: il pagamento non è riuscito, il negozio funziona normalmente fino alla sospensione;
// - payment-failed-reminder: il secondo avviso, 2 giorni o meno prima della sospensione;
// - shop-suspended: il negozio è sospeso, resta usabile solo la cassa (04 MOD-006);
// - payment-restored: il pagamento è tornato a posto e il negozio è di nuovo attivo.
import { composeEmail, when } from './compose';

export interface PaymentFailedInput {
  data: { shopName: string; suspendsAt: string; billingUrl: string };
  secrets?: undefined;
}

export interface ShopBillingInput {
  data: { shopName: string; billingUrl: string };
  secrets?: undefined;
}

export function paymentFailed({ data }: PaymentFailedInput) {
  return composeEmail(`Pagamento non riuscito per ${data.shopName}`, [
    `Il pagamento dell'abbonamento del negozio ${data.shopName} non è riuscito.`,
    `Il negozio funziona normalmente, ma se il pagamento non va a buon fine sarà sospeso ${when(data.suspendsAt)}.`,
    { text: 'Controlla il metodo di pagamento dalla pagina Abbonamento del negozio:', url: data.billingUrl },
  ]);
}

export function paymentFailedReminder({ data }: PaymentFailedInput) {
  return composeEmail(`${data.shopName} sta per essere sospeso`, [
    `Il pagamento dell'abbonamento del negozio ${data.shopName} non è ancora andato a buon fine.`,
    `Se non si risolve, il negozio sarà sospeso ${when(data.suspendsAt)}: resterà usabile solo la cassa.`,
    { text: 'Aggiorna il metodo di pagamento dalla pagina Abbonamento del negozio:', url: data.billingUrl },
  ]);
}

export function shopSuspended({ data }: ShopBillingInput) {
  return composeEmail(`${data.shopName} è sospeso`, [
    `Il negozio ${data.shopName} è sospeso perché il pagamento dell'abbonamento non è andato a buon fine.`,
    'Resta usabile solo la cassa; gli altri moduli sono in sola lettura e i dati restano consultabili.',
    { text: 'Per riattivarlo regola il pagamento dalla pagina Abbonamento del negozio:', url: data.billingUrl },
  ]);
}

export function paymentRestored({ data }: ShopBillingInput) {
  return composeEmail(`Pagamento ricevuto: ${data.shopName} è attivo`, [
    `Il pagamento dell'abbonamento del negozio ${data.shopName} è andato a buon fine: il negozio è di nuovo attivo.`,
    { text: "Trovi l'abbonamento nella pagina Abbonamento del negozio:", url: data.billingUrl },
  ]);
}

// Le email ai titolari sullo stato dei pagamenti (05 BIL-010, BIL-011, BIL-014 e §Lavoro `billing.sync`, passo 6; note
// del piano di BIL-T07): le accoda billing.sync dopo il commit della transazione che cambia lo stato, una per ciascun
// titolare attivo (shopOwnerContacts, come i promemoria delle prove di MOD-T02), con il collegamento alla pagina
// Abbonamento del negozio su app (loginHosts dal PUBLIC_BASE_DOMAIN del processo). Lo stato è già salvato: un'email che
// non si accoda va nel log, senza l'indirizzo (withoutAddress, 00 §4.2), e non fa fallire la sincronizzazione.
import { withoutAddress } from '@/lib/errors';
import { loginHosts } from '@/server/auth/host-endpoints';
import { shopOwnerContacts } from '@/server/db/shop-owners';
import { enqueueEmail, type JobSender } from '@/server/email/enqueue';

/** L'email da mandare ai titolari dopo una sincronizzazione. */
export type OwnerBillingEmail =
  | { template: 'payment-failed' | 'payment-failed-reminder'; suspendsAt: Date }
  | { template: 'shop-suspended' | 'payment-restored' };

/** Accoda l'email a ogni titolare attivo del negozio; restituisce quante email sono state accodate. */
export async function sendOwnerBillingEmail(
  boss: JobSender,
  shopId: string,
  email: OwnerBillingEmail,
  publicBaseDomain: string = process.env.PUBLIC_BASE_DOMAIN ?? 'localhost',
): Promise<number> {
  let contacts;
  try {
    contacts = await shopOwnerContacts(shopId);
  } catch (error) {
    console.error(`Email ai titolari (${email.template}) non accodate: ${withoutAddress(error, '')}`);
    return 0;
  }
  const hosts = loginHosts(publicBaseDomain);
  const billingUrl = `${hosts.protocol}://${hosts.app}/n/${contacts.subdomain}/abbonamento`;
  let sent = 0;
  for (const to of contacts.ownerEmails) {
    try {
      if (email.template === 'payment-failed' || email.template === 'payment-failed-reminder') {
        await enqueueEmail(boss, {
          to,
          template: email.template,
          data: { shopName: contacts.name, suspendsAt: email.suspendsAt.toISOString(), billingUrl },
        });
      } else {
        await enqueueEmail(boss, { to, template: email.template, data: { shopName: contacts.name, billingUrl } });
      }
      sent += 1;
    } catch (error) {
      console.error(`Email ai titolari (${email.template}) non accodata: ${withoutAddress(error, to)}`);
    }
  }
  return sent;
}

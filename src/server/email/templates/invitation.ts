// Email d'invito di un membro nel negozio (03 ACC-020, §Plugin `invites`; ACC-T06, punto (4)(a) del piano e nota (b)
// della fase test): la accoda invites/create dopo il commit dell'invito. I dati sono il nome del negozio e il ruolo già
// in italiano (Titolare, Responsabile, Contabile); il link (`/invito/<token>`) contiene il token ed è un segreto del
// lavoro (00 §4.3): arriva in `secrets`, già aperto dal lavoro email.send. La validità è platform.invitationDays.
import { platform } from '@/config/platform';
import { composeEmail } from './compose';

export interface InvitationInput {
  data: { shopName: string; roleLabel: string };
  secrets: { link: string };
}

export function invitation({ data, secrets }: InvitationInput) {
  const days = platform.invitationDays;
  return composeEmail(`Invito a ${data.shopName} su ${platform.productName}`, [
    `Sei stato invitato a entrare nel negozio «${data.shopName}» su ${platform.productName} con il ruolo di ` +
      `${data.roleLabel}.`,
    `Per accettare apri il link qui sotto: vale ${days} giorni e si usa una volta sola.`,
    { url: secrets.link },
    'Se non ti aspettavi questo invito, ignora questa email: senza il link nessuno entra a tuo nome.',
  ]);
}

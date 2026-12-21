// La pagina «Nuovo negozio» del pannello (07 ADM-003, ADM-010; ADM-T01, nota (9) del piano). Prima istruzione
// requireAdmin(); la casella «Negozio di prova» è attiva solo finché la piattaforma usa le chiavi Stripe di prova.
import { testShopsAllowed } from '@/server/admin/create-shop';
import { requireAdmin } from '@/server/auth/admin-access';
import { createShop } from './actions';
import { NewShopForm } from './new-shop-form';

export default async function NewShopPage() {
  await requireAdmin();
  return (
    <main>
      <h1>Nuovo negozio</h1>
      <NewShopForm action={createShop} testShopsAllowed={testShopsAllowed(process.env.STRIPE_SECRET_KEY)} />
    </main>
  );
}

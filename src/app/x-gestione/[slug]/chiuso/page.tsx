// La pagina di chiusura di un negozio, /n/<slug>/chiuso (02 §Instradamento, punto 7; ACC-T05, nota (7)(c) del piano):
// il controllo d'accesso ammette il negozio closed; su un negozio aperto rimanda alla pagina iniziale. Il collegamento
// all'esportazione dei dati lo aggiunge OPS-T08.
import { redirect } from 'next/navigation';
import { platform } from '@/config/platform';
import { requireShopAccess } from '@/server/auth/access';

export default async function ClosedShopPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireShopAccess(slug, { allowClosed: true });
  if (ctx.shop.status !== 'closed') redirect(`/n/${ctx.shop.subdomain}`);
  return (
    <main>
      <h1>Negozio chiuso</h1>
      <p>
        Il negozio {ctx.shop.name} è chiuso: il gestionale non è più disponibile. Per qualsiasi domanda scrivi
        all&apos;assistenza: <a href={`mailto:${platform.supportEmail}`}>{platform.supportEmail}</a>
      </p>
    </main>
  );
}

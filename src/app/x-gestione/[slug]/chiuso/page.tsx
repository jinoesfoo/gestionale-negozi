// La pagina di chiusura di un negozio, /n/<slug>/chiuso (02 §Instradamento, punto 7; ACC-T05, nota (7)(c) del piano):
// il controllo d'accesso ammette il negozio closed; su un negozio aperto rimanda alla pagina iniziale. Da OPS-T08 (05
// BIL-013; 08 OPS-030; note del piano di OPS-T08, decisione 10) porta all'esportazione dei dati, l'unica parte del
// negozio chiuso ancora aperta, chi ha data.export (titolare e contabile); il contatto dell'assistenza resta per tutti.
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { platform } from '@/config/platform';
import { requireShopAccess } from '@/server/auth/access';
import { can } from '@/server/auth/permissions';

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
      {can(ctx.role, 'data.export') ? (
        <p>
          Puoi ancora scaricare tutti i dati del negozio:{' '}
          <Link href={`/n/${ctx.shop.subdomain}/esporta`}>Esporta i dati</Link>
        </p>
      ) : null}
    </main>
  );
}

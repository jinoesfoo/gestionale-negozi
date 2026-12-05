// La pagina iniziale del gestionale di un negozio, /n/<slug> (03 §Selettore e ACC-003; 07 ADM-013; ACC-T05, nota
// (7)(b) del piano): il nome del negozio, il ruolo di chi entra e, solo con members.view, il collegamento ai membri.
// Il controllo d'accesso tocca anche l'ultima attività del negozio.
import Link from 'next/link';
import { requireShopAccess } from '@/server/auth/access';
import { can, ROLE_LABELS } from '@/server/auth/permissions';

export default async function ShopHomePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireShopAccess(slug);
  return (
    <main>
      <h1>{ctx.shop.name}</h1>
      <p>Il tuo ruolo: {ROLE_LABELS[ctx.role]}</p>
      {can(ctx.role, 'members.view') ? (
        <ul>
          <li>
            <Link href={`/n/${ctx.shop.subdomain}/membri`}>Membri</Link>
          </li>
        </ul>
      ) : null}
    </main>
  );
}

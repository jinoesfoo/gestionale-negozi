// Il layout del gestionale di un negozio (03 r. 162; ACC-T05, nota (7)(a) del piano; MOD-T03, nota (7) del piano).
// Contiene il collegamento al selettore /n e, dopo, il menu dei moduli del negozio per il ruolo (04 MOD-003; solo i
// moduli: nota (12) del piano di MOD-T03), letto con loadShopMenu, che usa resolveShopAccess senza opzioni e
// restituisce le voci solo con l'accesso riuscito. Il layout non controlla l'accesso, non lancia rimandi (su un negozio closed rimanderebbe anche la
// pagina di chiusura, in un ciclo) e non mostra dati del negozio senza quel controllo, perché la sua uscita arriva al
// browser anche nelle risposte 404, 403 e 307 delle pagine. Ogni pagina, route e azione server chiama da sé il
// controllo d'accesso.
import { headers } from 'next/headers';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { loadShopMenu } from '@/modules/menu';

export default async function ShopLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const menu = await loadShopMenu(await headers(), slug);
  return (
    <>
      <nav>
        <Link href="/n">I tuoi negozi</Link>
        {menu.map((item) => (
          <Link key={item.href} href={item.href}>
            {item.label}
          </Link>
        ))}
      </nav>
      {children}
    </>
  );
}

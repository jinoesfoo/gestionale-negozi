// Il layout delle pagine del pannello (07 §Area e accesso; ADM-T01, nota (8) del piano), nel gruppo (pannello), che
// non cambia gli indirizzi. Contiene solo il nome del pannello, il menu («Negozi», «Fatture» e «Fatture archiviate» di
// ADM-T03, «Nuovo negozio», «Sistema» di ADM-T07, «Registro» di OPS-T08, il registro di piattaforma) e il pulsante
// «Esci»: non controlla l'accesso (in Next.js il layout non è un confine di sicurezza) e non mostra dati. Ogni pagina e
// azione server chiama requireAdmin da sé.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { SignOutButton } from './sign-out-button';

export default function AdminPanelLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <nav aria-label="Pannello">
        <Link href="/">Pannello amministratore</Link> <Link href="/negozi">Negozi</Link>{' '}
        <Link href="/fatture">Fatture</Link> <Link href="/fatture-archiviate">Fatture archiviate</Link>{' '}
        <Link href="/negozi/nuovo">Nuovo negozio</Link> <Link href="/sistema">Sistema</Link>{' '}
        <Link href="/registro">Registro</Link> <SignOutButton />
      </nav>
      {children}
    </>
  );
}

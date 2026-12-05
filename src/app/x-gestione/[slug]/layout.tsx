// Il layout del gestionale di un negozio (03 r. 162; ACC-T05, nota (7)(a) del piano). Contiene solo il collegamento al
// selettore /n: non controlla l'accesso e non lancia rimandi (su un negozio closed rimanderebbe anche la pagina di
// chiusura, in un ciclo), e non mostra dati del negozio, perché la sua uscita arriva al browser anche nelle risposte
// 404, 403 e 307 delle pagine. Ogni pagina, route e azione server chiama da sé il controllo d'accesso.
import Link from 'next/link';
import type { ReactNode } from 'react';

export default function ShopLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <nav>
        <Link href="/n">I tuoi negozi</Link>
      </nav>
      {children}
    </>
  );
}

// La pagina segnaposto del sito pubblico di un negozio (02 §Instradamento, punto 6; NEG-T04, nota (4) del piano):
// risponde solo alla radice del sito e mostra il nome del negozio deciso dal proxy, ricontrollato da placeholderShop;
// altrimenti 404. Non apre mai withShop.
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { placeholderShop } from './placeholder-shop';

// Ogni richiesta ha il suo negozio: next build non esegue la pagina.
export const dynamic = 'force-dynamic';

export default async function Page() {
  const name = await placeholderShop(await headers());
  if (name === null) notFound();
  return (
    <main>
      <h1>{name}</h1>
      <p>Il sito del negozio è in preparazione.</p>
    </main>
  );
}

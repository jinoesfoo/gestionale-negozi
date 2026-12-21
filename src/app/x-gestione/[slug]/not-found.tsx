// La risposta 404 delle pagine del gestionale (notFound(), 02 NEG-007; ACC-T05, nota (7)(d) del piano): la stessa per
// un negozio che non esiste e per uno di cui non si è membri.
import Link from 'next/link';

export default function ShopNotFound() {
  return (
    <main>
      <h1>Pagina non trovata</h1>
      <p>Il negozio o la pagina che cerchi non esiste, oppure non fai parte di questo negozio.</p>
      <p>
        <Link href="/n">Torna ai tuoi negozi</Link>
      </p>
    </main>
  );
}

// La risposta 403 delle pagine e delle azioni del gestionale (forbidden(), 03 ACC-010; ACC-T05, nota (7)(d) del piano).
import Link from 'next/link';

export default function ShopForbidden() {
  return (
    <main>
      <h1>Accesso non consentito</h1>
      <p>Il tuo ruolo in questo negozio non permette di aprire questa pagina.</p>
      <p>
        <Link href="/n">Torna ai tuoi negozi</Link>
      </p>
    </main>
  );
}

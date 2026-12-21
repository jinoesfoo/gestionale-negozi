// La risposta 403 delle pagine e delle azioni del pannello (forbidden() di requireAdmin; 07 §Area e accesso, ADM-001,
// ADM-011; ADM-T01, nota (7) del piano): una sessione che non è passkey, o con una passkey registrata prima della nomina.
import Link from 'next/link';

export default function AdminForbidden() {
  return (
    <main>
      <h1>Serve la passkey</h1>
      <p>
        Il pannello si apre solo con la passkey registrata dal link di nomina: un accesso con password, con l&apos;app
        di autenticazione o con una passkey registrata prima della nomina non basta.
      </p>
      <p>
        <Link href="/accedi">Vai all&apos;accesso del pannello</Link>
      </p>
    </main>
  );
}

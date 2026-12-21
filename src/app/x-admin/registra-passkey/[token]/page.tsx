// La pagina del link di registrazione della passkey del pannello, stampato da admin:grant (07 §Area e accesso, ADM-011;
// ADM-T01, nota (8) del piano), esente da requireAdmin. Al caricamento (GET) mostra solo il testo e il pulsante di
// conferma, senza consumare il link (anteprime e scanner lo aprono in anticipo) e senza aprire sessioni: la conferma è
// il POST di /api/auth/admin-enrollment/start, fatto dal pulsante.
import { EnrollmentPanel } from './enrollment-panel';

export default async function RegisterPasskeyPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <main>
      <h1>Registra la passkey</h1>
      <p>
        Con questo link registri la passkey con cui entrerai nel pannello di amministrazione. Il link vale 30 minuti e
        si usa una volta sola.
      </p>
      <EnrollmentPanel token={token} />
    </main>
  );
}

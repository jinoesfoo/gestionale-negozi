// Pagina di login del pannello (07 §Area e accesso, ADM-001; 03 ACC-007; ADM-T01, nota (8) del piano), esente da
// requireAdmin: si entra solo con la passkey, senza «Ricordami» (la sessione vale al massimo 12 ore dal login). Dopo il
// login si va alla pagina iniziale del pannello, che fa i controlli di requireAdmin.
import { PasskeyLogin } from './passkey-login';

export default function AdminLoginPage() {
  return (
    <main>
      <h1>Accedi al pannello</h1>
      <PasskeyLogin />
    </main>
  );
}

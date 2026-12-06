// La pagina iniziale del pannello (07 §Area e accesso, ADM-001; ADM-T01, nota (8) del piano). Prima istruzione
// requireAdmin(): il layout non è un confine di sicurezza.
import Link from 'next/link';
import { requireAdmin } from '@/server/auth/admin-access';

export default async function AdminHomePage() {
  await requireAdmin();
  return (
    <main>
      <h1>Pannello amministratore</h1>
      <p>
        Da qui crei i negozi e mandi l&apos;invito al titolare: <Link href="/negozi/nuovo">crea un negozio</Link>.
      </p>
    </main>
  );
}

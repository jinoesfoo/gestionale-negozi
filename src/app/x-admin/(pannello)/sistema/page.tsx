// La pagina Sistema del pannello (07 ADM-009; ADM-T07, nota (5) del piano). Prima istruzione requireAdmin(): il
// layout non è un confine di sicurezza. Poi lo stato del sistema, che non fallisce mai (una fonte guasta resta «non
// disponibile» nella sua sezione).
import { loadSystemStatus } from '@/server/admin/system-status';
import { requireAdmin } from '@/server/auth/admin-access';
import { SystemView } from './system-view';

export default async function SystemPage() {
  await requireAdmin();
  const status = await loadSystemStatus();
  return <SystemView status={status} />;
}

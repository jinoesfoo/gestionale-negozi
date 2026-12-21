// La pagina «modulo non attivo» (04 MOD-004; MOD-T03, nota (6) del piano): modulePage la disegna in alto quando il
// modulo non è attivo, e sotto la pagina del modulo mostra i dati in sola lettura. Al titolare (billing.manage)
// il collegamento alla pagina Abbonamento, dove si attiva il modulo (BIL-T06); agli altri ruoli l'invito a
// rivolgersi al titolare. Componente sincrono, senza dati propri: tutto arriva da modulePage.
import Link from 'next/link';
import { can, type ShopRole } from '@/server/auth/permissions';
import type { ModuleManifest } from './types';

export interface ModuleInactiveProps {
  manifest: Pick<ModuleManifest, 'code' | 'name' | 'description'>;
  /** Lo slug del negozio, per il collegamento alla pagina Abbonamento. */
  slug: string;
  role: ShopRole;
  /** Il modulo è stato attivo in passato: i suoi dati restano consultabili (MOD-005). */
  hadModule: boolean;
}

export function ModuleInactive({ manifest, slug, role, hadModule }: ModuleInactiveProps) {
  const titleId = `modulo-non-attivo-${manifest.code}`;
  return (
    <section aria-labelledby={titleId}>
      <h2 id={titleId}>{manifest.name}</h2>
      <p>{manifest.description}</p>
      <p>Il modulo non è attivo in questo negozio.</p>
      {can(role, 'billing.manage') ? (
        <p>
          <Link href={`/n/${slug}/abbonamento`}>Attiva il modulo</Link>
        </p>
      ) : (
        <p>Per attivarlo rivolgiti al titolare del negozio.</p>
      )}
      {hadModule ? <p>I dati restano consultabili qui sotto in sola lettura.</p> : null}
    </section>
  );
}

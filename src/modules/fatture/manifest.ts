// Manifest del modulo `fatture` (04 §Manifest; MOD-T01, nota (2) del piano). Fase 0: solo il manifest, nessuna pagina.
// Senza menu, mai: la voce «Fatture» e la pagina /n/<slug>/fatture sono della piattaforma, e le righe del modulo si
// aggiungeranno al suo elenco unico. Anche il contabile, che legge ed esporta (03 ACC-010).
import type { ModuleManifest } from '../types';

export const manifest = {
  code: 'fatture',
  name: 'Fatture',
  description: 'Fatture di acquisto e di vendita del negozio',
  roles: ['owner', 'manager', 'accountant'],
  sellable: true,
} as const satisfies ModuleManifest;

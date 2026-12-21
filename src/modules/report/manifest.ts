// Manifest del modulo `report` (04 §Manifest; MOD-T01, nota (2) del piano). Fase 0: solo il manifest, nessuna pagina.
// Anche il contabile, che legge ed esporta (03 ACC-010).
import type { ModuleManifest } from '../types';

export const manifest = {
  code: 'report',
  name: 'Report',
  description: 'Andamento delle vendite e degli incassi',
  roles: ['owner', 'manager', 'accountant'],
  sellable: true,
} as const satisfies ModuleManifest;

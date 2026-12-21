// Manifest del modulo `cassa` (04 §Manifest; MOD-T01, nota (2) del piano). Fase 0: solo il manifest, nessuna pagina.
import type { ModuleManifest } from '../types';

export const manifest = {
  code: 'cassa',
  name: 'Cassa',
  description: 'Vendite al banco e incassi del negozio',
  roles: ['owner', 'manager'],
  sellable: true,
} as const satisfies ModuleManifest;

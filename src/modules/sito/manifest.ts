// Manifest del modulo `sito` (04 §Manifest; MOD-T01, nota (2) del piano). Fase 0: solo il manifest, nessuna pagina.
import type { ModuleManifest } from '../types';

export const manifest = {
  code: 'sito',
  name: 'Sito',
  description: 'Sito pubblico del negozio',
  roles: ['owner', 'manager'],
  sellable: true,
} as const satisfies ModuleManifest;

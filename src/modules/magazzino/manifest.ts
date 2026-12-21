// Manifest del modulo `magazzino` (04 §Manifest; MOD-T01, nota (2) del piano). Fase 0: solo il manifest, nessuna
// pagina.
import type { ModuleManifest } from '../types';

export const manifest = {
  code: 'magazzino',
  name: 'Magazzino AI',
  description: 'Carico della merce dalle fatture dei fornitori',
  roles: ['owner', 'manager'],
  sellable: true,
} as const satisfies ModuleManifest;

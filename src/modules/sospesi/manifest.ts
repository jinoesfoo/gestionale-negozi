// Manifest del modulo `sospesi` (04 §Manifest; MOD-T01, nota (2) del piano). Fase 0: solo il manifest, nessuna pagina.
import type { ModuleManifest } from '../types';

export const manifest = {
  code: 'sospesi',
  name: 'Sospesi',
  description: 'Conti in sospeso dei clienti, da saldare in seguito',
  roles: ['owner', 'manager'],
  sellable: true,
} as const satisfies ModuleManifest;

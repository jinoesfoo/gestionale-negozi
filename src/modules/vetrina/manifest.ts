// Manifest del modulo `vetrina` (04 §Manifest; MOD-T01, nota (2) del piano). Fase 0: solo il manifest, nessuna pagina.
import type { ModuleManifest } from '../types';

export const manifest = {
  code: 'vetrina',
  name: 'Vetrina',
  description: 'Prodotti del negozio in vetrina sul sito',
  roles: ['owner', 'manager'],
  sellable: true,
} as const satisfies ModuleManifest;

// Manifest del modulo `fiscale` (04 §Manifest; MOD-T01, nota (2) del piano): il documento commerciale tramite un
// fornitore certificato, modulo facoltativo che il negozio sceglie, non vendibile in fase 0 (10-rinviato.md §6).
import type { ModuleManifest } from '../types';

export const manifest = {
  code: 'fiscale',
  name: 'Documento commerciale',
  description: 'Emissione del documento commerciale tramite fornitore certificato',
  roles: ['owner', 'manager'],
  sellable: false,
} as const satisfies ModuleManifest;

// Manifest del modulo `operatori_extra` (04 §Manifest; MOD-T01, nota (2) del piano). Fase 0: solo il manifest,
// nessuna pagina. Solo il titolare, che gestisce gli utenti del negozio (03 ACC-010).
import type { ModuleManifest } from '../types';

export const manifest = {
  code: 'operatori_extra',
  name: 'Operatori aggiuntivi',
  description: 'Più operatori al banco oltre a quelli compresi nel piano',
  roles: ['owner'],
  sellable: true,
} as const satisfies ModuleManifest;

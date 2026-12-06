// Manifest del modulo `whatsapp` (04 §Manifest; MOD-T01, nota (2) del piano). Fase 0: solo il manifest, nessuna
// pagina.
import type { ModuleManifest } from '../types';

export const manifest = {
  code: 'whatsapp',
  name: 'WhatsApp',
  description: 'Messaggi ai clienti su WhatsApp',
  roles: ['owner', 'manager'],
  sellable: true,
} as const satisfies ModuleManifest;

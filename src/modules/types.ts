// Il manifest di un modulo (04 §Manifest; MOD-T01, note (1) e (2) del piano): la descrizione nel codice di una
// funzione vendibile attivabile per negozio. Ogni modulo ha il suo in src/modules/<code>/manifest.ts e
// src/modules/registry.ts li raccoglie; src/migrate.ts li copia nella tabella `modules` (MOD-001). Prezzi e
// collegamenti a Stripe stanno in src/config/plans.ts (area 05), non qui.
import type { ShopRole } from '@/server/auth/permissions';

/** La voce del menu del gestionale, relativa a /n/<slug>/. In fase 0 nessun modulo ne ha: nessuno ha ancora pagine. */
export interface ModuleMenu {
  readonly label: string;
  readonly href: string;
  readonly icon: string;
}

export interface ModuleManifest {
  /** [a-z_]+, stabile per sempre: è la chiave in `modules` e `shop_modules` e il prodotto Stripe `prod_<code>`. */
  readonly code: string;
  readonly name: string;
  /** Il testo che la pagina «modulo non attivo» mostra in alto (MOD-004). */
  readonly description: string;
  readonly menu?: ModuleMenu;
  /** Chi vede il modulo nel menu e ne usa pagine e API (MOD-003). */
  readonly roles: readonly ShopRole[];
  readonly sellable: boolean;
}

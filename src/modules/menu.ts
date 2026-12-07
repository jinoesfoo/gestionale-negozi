// Il menu del gestionale di un negozio (04 MOD-003; MOD-T03, nota (7) del piano, decisione dell'utente (1)(b) del
// 7/12/2026 e ritorno al piano, nota (12)). shopMenu è pura: solo i moduli che hanno `menu`, con il ruolo in `roles` e
// attivi o attivi in passato (hadModule: un modulo scaduto resta raggiungibile in sola lettura, MOD-005), nell'ordine
// del registro. Un modulo senza stato vale come mai attivato. Nessuna voce della piattaforma: «Membri» sta sulla pagina
// iniziale del negozio (ACC-T05), e un secondo collegamento nel layout lo duplicherebbe. loadShopMenu legge ruolo e
// stati con resolveShopAccess, senza opzioni, e restituisce le voci solo con l'accesso riuscito: il layout del
// gestionale non reindirizza e non lancia, e la sua uscita arriva al browser anche nelle risposte 404 e 403 delle
// pagine. Finché nessun modulo del registro ha `menu` (fase 0) non legge niente.
import { resolveShopAccess } from '@/server/auth/access';
import type { ShopRole } from '@/server/auth/permissions';
import { moduleState } from './access';
import { MODULES } from './registry';
import type { ModuleState } from './state';
import type { ModuleManifest } from './types';

/** Una voce del menu: il testo e l'indirizzo pubblico. */
export interface MenuItem {
  label: string;
  href: string;
}

export interface ShopMenuInput {
  slug: string;
  role: ShopRole;
  /** Lo stato di ciascun modulo, per codice. */
  states: Readonly<Record<string, ModuleState | undefined>>;
  /** I manifest da considerare: il registro, se mancano. */
  manifests?: readonly ModuleManifest[];
}

/** I manifest con una voce di menu e con il ruolo in `roles`. */
function menuManifests(manifests: readonly ModuleManifest[], role?: ShopRole): ModuleManifest[] {
  return manifests.filter(
    (manifest) => manifest.menu !== undefined && (role === undefined || manifest.roles.includes(role)),
  );
}

/** Le voci del menu per il ruolo e gli stati dei moduli dati. */
export function shopMenu({ slug, role, states, manifests = MODULES }: ShopMenuInput): MenuItem[] {
  const items: MenuItem[] = [];
  for (const manifest of menuManifests(manifests, role)) {
    if (manifest.menu === undefined || states[manifest.code]?.hadModule !== true) continue;
    items.push({ label: manifest.menu.label, href: `/n/${slug}/${manifest.menu.href}` });
  }
  return items;
}

/**
 * Le voci del menu per la richiesta: nessuna, senza leggere niente, se nessun modulo del registro ha `menu`; nessuna se
 * resolveShopAccess rifiuta. Si leggono gli stati dei soli moduli con `menu` e con il ruolo in `roles`, tutti dalla
 * stessa lettura delle righe del negozio.
 */
export async function loadShopMenu(headers: Headers, slug: string): Promise<MenuItem[]> {
  if (menuManifests(MODULES).length === 0) return [];
  const access = await resolveShopAccess(headers, slug);
  if (!access.ok) return [];
  const { ctx } = access;
  const states: Record<string, ModuleState> = {};
  for (const manifest of menuManifests(MODULES, ctx.role)) {
    states[manifest.code] = await moduleState(ctx, manifest.code);
  }
  return shopMenu({ slug: ctx.shop.subdomain, role: ctx.role, states });
}

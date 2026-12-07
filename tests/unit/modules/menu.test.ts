import { describe, expect, it } from 'vitest';
import { shopMenu } from '@/modules/menu';
import { MODULES } from '@/modules/registry';
import type { ModuleState } from '@/modules/state';
import type { ModuleManifest } from '@/modules/types';

// Il menu del gestionale, funzione pura (04 MOD-003: hasModule e i ruoli del manifest decidono anche il menu; piano di
// MOD-T03, nota (7), decisione dell'utente (1)(b) del 7/12/2026 e ritorno al piano, nota (12)). Solo i moduli che hanno
// `menu`, con il ruolo in `roles` e attivi o attivi in passato (hadModule), nell'ordine dei manifest, con href
// /n/<slug>/<menu.href>; nessuna voce della piattaforma («Membri» resta sulla pagina iniziale del negozio). Un modulo
// senza stato è un modulo mai attivato. I manifest sono finti (il registro di fase 0 non ha voci di menu), passati alla
// funzione: il registro non cambia.

const SLUG = 'bottega-prova';

function manifest(code: string, roles: ModuleManifest['roles'], withMenu = true): ModuleManifest {
  const label = code.charAt(0).toUpperCase() + code.slice(1);
  return {
    code,
    name: `Modulo ${label}`,
    description: `Descrizione di ${code}`,
    ...(withMenu ? { menu: { label, href: code, icon: 'box' } } : {}),
    roles,
    sellable: true,
  };
}

const MANIFESTS: readonly ModuleManifest[] = [
  manifest('alfa', ['owner', 'manager']),
  manifest('beta', ['owner', 'manager', 'accountant']),
  manifest('gamma', ['owner', 'manager', 'accountant'], false),
  manifest('delta', ['owner']),
];

const ACTIVE: ModuleState = { active: true, writable: true, hadModule: true };
const READ_ONLY: ModuleState = { active: true, writable: false, hadModule: true };
const EXPIRED: ModuleState = { active: false, writable: false, hadModule: true };
const NEVER: ModuleState = { active: false, writable: false, hadModule: false };

const item = (label: string, code: string) => ({ label, href: `/n/${SLUG}/${code}` });

describe('shopMenu (src/modules/menu.ts)', () => {
  const states = { alfa: ACTIVE, beta: EXPIRED, gamma: ACTIVE, delta: NEVER };

  it('MOD-003: il titolare vede i moduli con menu attivi o attivi in passato, non quelli mai attivati né quelli senza menu', () => {
    expect(shopMenu({ slug: SLUG, role: 'owner', states, manifests: MANIFESTS })).toEqual([
      item('Alfa', 'alfa'),
      item('Beta', 'beta'),
    ]);
  });

  it('MOD-003: il responsabile vede i moduli che elencano manager', () => {
    expect(shopMenu({ slug: SLUG, role: 'manager', states, manifests: MANIFESTS })).toEqual([
      item('Alfa', 'alfa'),
      item('Beta', 'beta'),
    ]);
  });

  it('MOD-003: il contabile vede solo i moduli che elencano accountant', () => {
    expect(shopMenu({ slug: SLUG, role: 'accountant', states, manifests: MANIFESTS })).toEqual([item('Beta', 'beta')]);
  });

  it('MOD-003: nessuna voce della piattaforma (ritorno al piano, nota (12)): senza moduli da mostrare il menu è vuoto per ogni ruolo', () => {
    const none = { alfa: NEVER, beta: NEVER, gamma: ACTIVE, delta: NEVER };
    for (const role of ['owner', 'manager', 'accountant'] as const) {
      expect(shopMenu({ slug: SLUG, role, states: none, manifests: MANIFESTS }), role).toEqual([]);
    }
  });

  it('MOD-003: un modulo che elenca solo il titolare compare al titolare e non al responsabile', () => {
    const withDelta = { ...states, delta: ACTIVE };
    expect(shopMenu({ slug: SLUG, role: 'owner', states: withDelta, manifests: MANIFESTS })).toEqual([
      item('Alfa', 'alfa'),
      item('Beta', 'beta'),
      item('Delta', 'delta'),
    ]);
    expect(shopMenu({ slug: SLUG, role: 'manager', states: withDelta, manifests: MANIFESTS })).toEqual([
      item('Alfa', 'alfa'),
      item('Beta', 'beta'),
    ]);
  });

  it('MOD-005 MOD-006: un modulo in sola lettura (negozio sospeso) o scaduto resta nel menu', () => {
    const readOnly = { alfa: READ_ONLY, beta: EXPIRED };
    expect(shopMenu({ slug: SLUG, role: 'manager', states: readOnly, manifests: MANIFESTS })).toEqual([
      item('Alfa', 'alfa'),
      item('Beta', 'beta'),
    ]);
  });

  it('MOD-003: un modulo senza stato vale come mai attivato; l’ordine è quello dei manifest, non degli stati', () => {
    const reversed = { delta: ACTIVE, beta: ACTIVE };
    expect(shopMenu({ slug: SLUG, role: 'owner', states: reversed, manifests: MANIFESTS })).toEqual([
      item('Beta', 'beta'),
      item('Delta', 'delta'),
    ]);
  });

  it('MOD-003: con il registro di fase 0 (nessun modulo con menu) il menu è vuoto per ogni ruolo, anche con tutti i moduli attivi', () => {
    const allActive = Object.fromEntries(MODULES.map((entry) => [entry.code, ACTIVE]));
    for (const role of ['owner', 'manager', 'accountant'] as const) {
      expect(shopMenu({ slug: SLUG, role, states: allActive }), role).toEqual([]);
    }
  });
});

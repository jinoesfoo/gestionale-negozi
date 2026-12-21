import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { futureOptionalModules, plans, purchasableModules } from '@/config/plans';
import { MODULES } from '@/modules/registry';
import type { ModuleManifest } from '@/modules/types';

// Il catalogo dei moduli nel codice (04 MOD-001 e §Manifest; MOD-T01, note (1) e (2) del piano): un manifest per
// modulo in src/modules/<code>/manifest.ts (export `manifest`), tutti raccolti da src/modules/registry.ts in MODULES,
// nell'ordine di §Manifest. Valori di fase 0 decisi nel piano: nomi, `sellable` (tutti tranne `fiscale`), `roles` e
// nessuna voce di menu (nessun modulo ha ancora pagine; `fatture` non l'avrà mai). Le descrizioni sono segnaposto:
// qui si controlla solo che ci siano, tranne quella di `magazzino`, che viene dalla specifica.

const root = join(import.meta.dirname, '..', '..', '..');
const MODULES_DIR = join(root, 'src', 'modules');

/** I moduli di fase 0, nell'ordine di 04 §Manifest, con i valori del piano. */
const EXPECTED: ReadonlyArray<Pick<ModuleManifest, 'code' | 'name' | 'sellable' | 'roles'>> = [
  { code: 'cassa', name: 'Cassa', sellable: true, roles: ['owner', 'manager'] },
  { code: 'sospesi', name: 'Sospesi', sellable: true, roles: ['owner', 'manager'] },
  { code: 'magazzino', name: 'Magazzino AI', sellable: true, roles: ['owner', 'manager'] },
  { code: 'whatsapp', name: 'WhatsApp', sellable: true, roles: ['owner', 'manager'] },
  { code: 'report', name: 'Report', sellable: true, roles: ['owner', 'manager', 'accountant'] },
  { code: 'sito', name: 'Sito', sellable: true, roles: ['owner', 'manager'] },
  { code: 'vetrina', name: 'Vetrina', sellable: true, roles: ['owner', 'manager'] },
  { code: 'fatture', name: 'Fatture', sellable: true, roles: ['owner', 'manager', 'accountant'] },
  { code: 'operatori_extra', name: 'Operatori aggiuntivi', sellable: true, roles: ['owner'] },
  { code: 'fiscale', name: 'Documento commerciale', sellable: false, roles: ['owner', 'manager'] },
];

/** Le cartelle di src/modules/ che contengono un manifest.ts. */
function manifestFolders(): string[] {
  return readdirSync(MODULES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(MODULES_DIR, entry.name, 'manifest.ts')))
    .map((entry) => entry.name)
    .sort();
}

describe('registro dei moduli (src/modules/registry.ts)', () => {
  it('MOD-001: il registro contiene i dieci moduli di fase 0 (compreso fiscale), nell’ordine di 04 §Manifest, con codici unici di sole lettere minuscole e trattino basso', () => {
    const codes = MODULES.map((entry) => entry.code);
    expect(codes).toEqual(EXPECTED.map((entry) => entry.code));
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(code, code).toMatch(/^[a-z_]+$/);
  });

  it('MOD-001: ogni cartella di src/modules/ con un manifest.ts è nel registro, con il codice uguale al nome della cartella, e il registro usa proprio quel manifest', async () => {
    expect(manifestFolders()).toEqual(MODULES.map((entry) => entry.code).sort());
    for (const entry of MODULES) {
      const file = join(MODULES_DIR, entry.code, 'manifest.ts');
      const loaded = (await import(pathToFileURL(file).href)) as { manifest?: ModuleManifest };
      expect(loaded.manifest, file).toEqual(entry);
      expect(loaded.manifest?.code, file).toBe(entry.code);
    }
  });

  it('MOD-001: nomi, sellable e ruoli sono quelli del piano: fiscale non è vendibile, gli altri sì; i ruoli sono ruoli del negozio', () => {
    expect(MODULES.map(({ code, name, sellable, roles }) => ({ code, name, sellable, roles: [...roles] }))).toEqual(
      EXPECTED.map(({ code, name, sellable, roles }) => ({ code, name, sellable, roles: [...roles] })),
    );
    for (const entry of MODULES) {
      expect(entry.roles.length, entry.code).toBeGreaterThan(0);
      expect(new Set(entry.roles).size, entry.code).toBe(entry.roles.length);
    }
  });

  it('MOD-001: ogni modulo ha una descrizione; quella di magazzino è quella di 04 §Manifest', () => {
    for (const entry of MODULES) expect(entry.description.trim(), entry.code).not.toBe('');
    expect(MODULES.find((entry) => entry.code === 'magazzino')?.description).toBe(
      'Carico della merce dalle fatture dei fornitori',
    );
  });

  it('MOD-001: fatture non ha voce di menu (la voce «Fatture» è della piattaforma, 04 §Manifest); in fase 0 nessun modulo ne ha, perché nessuno ha pagine', () => {
    expect(MODULES.find((entry) => entry.code === 'fatture')).toBeDefined();
    for (const entry of MODULES) expect(entry.menu, entry.code).toBeUndefined();
  });

  it('MOD-001: i moduli del listino di src/config/plans.ts sono nel registro: quelli dei piani e quelli acquistabili sono vendibili, quelli futuri no', () => {
    const byCode = new Map(MODULES.map((entry) => [entry.code, entry]));
    const sold = [...plans.flatMap((plan) => plan.modules), ...purchasableModules.map((entry) => entry.code)];
    for (const code of sold) {
      expect(byCode.get(code), code).toBeDefined();
      expect(byCode.get(code)?.sellable, code).toBe(true);
    }
    for (const { code } of futureOptionalModules) {
      expect(byCode.get(code), code).toBeDefined();
      expect(byCode.get(code)?.sellable, code).toBe(false);
    }
  });
});

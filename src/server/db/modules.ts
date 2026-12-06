// La copia del catalogo dei moduli nel database (04 MOD-001; MOD-T01, nota (4) del piano): src/migrate.ts, dopo le
// migrazioni e con le credenziali del proprietario, allinea la tabella `modules` al registro di src/modules/. In una
// transazione: inserisce i codici nuovi, aggiorna nome, descrizione e `sellable` di quelli esistenti e toglie `retired`
// a un codice tornato nel registro; marca `retired` i codici che non sono più nel registro, senza mai cancellarli
// (shop_modules vi fa riferimento). updated_at cambia solo quando cambia qualcosa: una seconda esecuzione non tocca
// nulla. Come platform_config, sono scritture del rilascio, fuori da withShop e dalle funzioni di piattaforma: non sono
// azioni da registrare (08 OPS-020). Il client del proprietario lo riceve chi chiama: questo file non lo importa.
import { and, eq, notInArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { MODULES } from '@/modules/registry';
import type { ModuleManifest } from '@/modules/types';
import { modules } from './schema';

/** Il formato di un codice di modulo (04 §Manifest), lo stesso del CHECK di `modules`. */
const MODULE_CODE = /^[a-z_]+$/;

/** Controlla l'elenco prima di scrivere: codici validi e senza ripetizioni. */
function checkCatalog(manifests: readonly ModuleManifest[]): void {
  const seen = new Set<string>();
  for (const { code } of manifests) {
    if (!MODULE_CODE.test(code)) {
      throw new Error(`Codice di modulo non valido: «${code}» (solo lettere minuscole e trattino basso).`);
    }
    if (seen.has(code)) throw new Error(`Codice di modulo ripetuto nel registro: «${code}».`);
    seen.add(code);
  }
}

/** Allinea la tabella `modules` ai manifest dati (predefinito: il registro di src/modules/registry.ts). */
export async function syncModules(db: NodePgDatabase, manifests: readonly ModuleManifest[] = MODULES): Promise<void> {
  checkCatalog(manifests);
  const codes = manifests.map((manifest) => manifest.code);
  await db.transaction(async (tx) => {
    if (manifests.length > 0) {
      await tx
        .insert(modules)
        .values(
          manifests.map(({ code, name, description, sellable }) => ({
            code,
            name,
            description,
            sellable,
            retired: false,
          })),
        )
        .onConflictDoUpdate({
          target: modules.code,
          set: {
            name: sql`excluded.name`,
            description: sql`excluded.description`,
            sellable: sql`excluded.sellable`,
            retired: false,
            updatedAt: sql`now()`,
          },
          setWhere: sql`(modules.name, modules.description, modules.sellable, modules.retired)
            IS DISTINCT FROM (excluded.name, excluded.description, excluded.sellable, false)`,
        });
    }
    await tx
      .update(modules)
      .set({ retired: true, updatedAt: sql`now()` })
      .where(
        codes.length > 0
          ? and(eq(modules.retired, false), notInArray(modules.code, codes))
          : eq(modules.retired, false),
      );
  });
}

// Migrazioni del database (01 §Contenuto dell'immagine, FON-004): il migratore di drizzle-orm applica i file di
// drizzle/ non ancora registrati in drizzle.__drizzle_migrations, con le credenziali del proprietario
// (DATABASE_OWNER_URL, app_owner). In sviluppo `pnpm db:migrate`; sui server `dist/migrate.js` (FON-T06), con la
// cartella drizzle/ accanto a dist/. Dopo le migrazioni scrive in platform_config i valori di src/config/platform.ts
// (02 NEG-T01) e copia nella tabella modules il registro dei moduli di src/modules/ (04 MOD-001, MOD-T01), così il
// database si aggiorna a ogni rilascio. Valida l'ambiente e migra solo quando è il programma lanciato: importato (il
// test di FON-004 chiama runMigrations) non fa nulla.
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { EnvError, parseMigrateEnv } from '@/config/env';
import { isEntryPoint } from '@/lib/entry-point';
import { syncModules } from '@/server/db/modules';
import { createOwnerConnection } from '@/server/db/owner-client';
import { syncPlatformConfig } from '@/server/db/platform-config';

/** drizzle/ nella radice del progetto: da src/migrate.ts e da dist/migrate.js è la cartella sopra. */
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../drizzle', import.meta.url));

/**
 * Limite di attesa dei blocchi delle migrazioni (01 §Contenuto dell'immagine; 08, piano rivisto di OPS-T08, R1): una
 * migrazione che aspetta un blocco tenuto da una transazione lunga (la fotografia di un'esportazione) si annulla con
 * 55P03 dopo 15 secondi, invece di far aspettare dietro di sé le query dell'app; il rilascio torna alla versione
 * precedente e si rilancia dopo.
 */
export const MIGRATION_LOCK_TIMEOUT_MS = 15_000;

export interface RunMigrationsOptions {
  /** Il limite di attesa dei blocchi; senza, MIGRATION_LOCK_TIMEOUT_MS (le prove ne usano uno più breve). */
  lockTimeoutMs?: number;
}

/**
 * Applica le migrazioni mancanti come il ruolo dell'indirizzo dato, poi riscrive platform_config dai valori del file e
 * allinea modules al registro dei moduli; su un database aggiornato lo schema non cambia.
 */
export async function runMigrations(url: string, options: RunMigrationsOptions = {}): Promise<void> {
  const owner = createOwnerConnection(url, {
    lockTimeoutMs: options.lockTimeoutMs ?? MIGRATION_LOCK_TIMEOUT_MS,
  });
  try {
    await migrate(owner.db, {
      migrationsFolder: MIGRATIONS_FOLDER,
      migrationsSchema: 'drizzle',
      migrationsTable: '__drizzle_migrations',
    });
    await syncPlatformConfig(owner.db);
    await syncModules(owner.db);
  } finally {
    await owner.close();
  }
}

async function main(): Promise<void> {
  let ownerUrl: string;
  try {
    ownerUrl = parseMigrateEnv(process.env).DATABASE_OWNER_URL;
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    // Solo i nomi delle variabili, mai i valori.
    console.error(`Migrazioni rifiutate. ${error.message}`);
    process.exit(1);
  }
  await runMigrations(ownerUrl);
  console.log('Migrazioni applicate.');
}

if (isEntryPoint(import.meta.url, 'migrate')) {
  main().catch((error: unknown) => {
    console.error('Migrazioni non riuscite.', error);
    process.exit(1);
  });
}

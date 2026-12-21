import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { describe, expect, it } from 'vitest';
import { MODULES } from '@/modules/registry';
import type { ModuleManifest } from '@/modules/types';
import { syncModules } from '@/server/db/modules';

// La sincronizzazione del catalogo, syncModules(db, manifests) di src/server/db/modules.ts (04 MOD-001; MOD-T01, nota
// (4) del piano): prima di scrivere rifiuta un elenco con codici ripetuti o fuori da ^[a-z_]+$, senza toccare il
// database. Qui il database è finto e segna ogni uso; le scritture vere si provano in
// tests/integration/app/modules.test.ts.

function manifest(code: string): ModuleManifest {
  return { code, name: `Prova ${code}`, description: 'Modulo di prova', roles: ['owner'], sellable: true };
}

/** Un database finto: qualunque uso lo segna e fallisce. */
function untouchedDb(): { db: NodePgDatabase; used: () => boolean } {
  let touched = false;
  const db = new Proxy(
    {},
    {
      get() {
        touched = true;
        throw new Error('database usato (prova)');
      },
    },
  ) as NodePgDatabase;
  return { db, used: () => touched };
}

describe('syncModules (src/server/db/modules.ts)', () => {
  it('MOD-001: rifiuta un elenco con un codice ripetuto, nominandolo, senza toccare il database', async () => {
    const { db, used } = untouchedDb();
    const reading = syncModules(db, [...MODULES, manifest('cassa')]);
    await expect(reading).rejects.toThrow(/cassa/);
    await expect(reading).rejects.not.toThrow('database usato (prova)');
    expect(used()).toBe(false);
  });

  it('MOD-001: rifiuta un codice fuori da ^[a-z_]+$ (maiuscole, cifre, trattino, spazi, vuoto), nominandolo, senza toccare il database', async () => {
    for (const code of ['Cassa', 'cassa2', 'cassa-bis', 'cassa bis', '']) {
      const { db, used } = untouchedDb();
      const reading = syncModules(db, [manifest(code)]);
      await expect(reading, JSON.stringify(code)).rejects.toThrow(Error);
      await expect(reading, JSON.stringify(code)).rejects.not.toThrow('database usato (prova)');
      if (code !== '') await expect(reading, code).rejects.toThrow(code);
      expect(used(), JSON.stringify(code)).toBe(false);
    }
  });
});

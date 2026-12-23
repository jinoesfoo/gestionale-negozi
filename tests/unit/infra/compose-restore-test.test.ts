// Il file compose della prova di ricostruzione sulla VPS usa e getta (08 OPS-046; OPS-T11, note del piano, esiti dei
// [VERIFICA] e piano rivisto): infra/compose.prova-ripristino.yml si aggiunge a infra/compose.yml (`-f infra/compose.yml
// -f infra/compose.prova-ripristino.yml`) e cambia solo quattro servizi:
// - worker: spento con `profiles` (Compose unisce le sequenze di profiles: il servizio parte solo con quel profilo);
// - pgbackrest-init: `command: ['true']`, esce subito (con le credenziali di sola lettura il suo check fallirebbe);
// - postgres: lo stesso command di infra/compose.dev.yml, con archive_mode=off (nessuna scrittura nella stanza);
// - caddy: monta infra/ripristino/ in sola lettura su /etc/caddy/prova/, dove il Caddyfile, nelle opzioni globali,
//   importa `/etc/caddy/prova/*.caddy` (in produzione la cartella non c'è, e un glob vuoto non è un errore);
//   infra/ripristino/acme-staging.caddy contiene solo `acme_ca` con l'ambiente di prova di Let's Encrypt.
// Nessuna immagine, porta o file di ambiente nuovi; app e migrate non cambiano. Il Caddyfile cambia: CADDY_TAG passa
// alla revisione successiva, 2.11.9-3. Letti come testo (nel progetto non c'è un parser YAML); la configurazione
// risolta da Docker si controlla nella lista docs/verifiche/ops-t11.md. In fase test i file mancano: i test falliscono
// alla lettura.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const RESTORE = 'infra/compose.prova-ripristino.yml';

/** Le righe significative (senza commenti e righe vuote) di un file YAML o Caddyfile. */
const meaningful = (text: string) =>
  text
    .split('\n')
    .map((line) => line.replace(/\s+#.*$/, '').trimEnd())
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));

/** I servizi del file di prova: nome → righe del blocco (indentate di quattro spazi o più), in ordine. */
function services(): Map<string, string[]> {
  const lines = meaningful(read(RESTORE));
  expect(lines[0], 'il file comincia con services:').toBe('services:');
  expect(
    lines.filter((line) => /^\S/.test(line)),
    'un solo blocco di primo livello',
  ).toEqual(['services:']);
  const result = new Map<string, string[]>();
  let current: string | undefined;
  for (const line of lines.slice(1)) {
    const service = /^ {2}([a-z-]+):$/.exec(line);
    if (service !== null) {
      current = service[1]!;
      result.set(current, []);
    } else if (current !== undefined && line.startsWith('    ')) {
      result.get(current)!.push(line.trim());
    } else {
      throw new Error(`riga fuori da un servizio: ${line}`);
    }
  }
  return result;
}

describe('infra/compose.prova-ripristino.yml (OPS-046)', () => {
  it('OPS-046: cambia solo worker, pgbackrest-init, postgres e caddy', () => {
    expect([...services().keys()].sort()).toEqual(['caddy', 'pgbackrest-init', 'postgres', 'worker']);
  });

  it('OPS-046: il worker non parte: è in un profilo, e non ha altre chiavi', () => {
    const worker = services().get('worker')!;
    expect(worker).toHaveLength(1);
    expect(worker[0]).toMatch(/^profiles: \[['"]?[a-z-]+['"]?\]$/);
  });

  it("OPS-046: pgbackrest-init esce subito, con command: ['true'] e nient'altro", () => {
    expect(services().get('pgbackrest-init')).toEqual(["command: ['true']"]);
  });

  it('OPS-046: PostgreSQL parte con l’archiviazione dei WAL spenta, con lo stesso command di compose.dev.yml', () => {
    const dev = meaningful(read('infra/compose.dev.yml'))
      .map((line) => line.trim())
      .find((line) => line.startsWith('command:') && line.includes('archive_mode=off'));
    expect(dev).toBeDefined();
    expect(services().get('postgres')).toEqual([dev]);
  });

  it('OPS-046: Caddy monta infra/ripristino/ in sola lettura su /etc/caddy/prova/, senza altre chiavi', () => {
    expect(services().get('caddy')).toEqual(['volumes:', '- ./infra/ripristino:/etc/caddy/prova:ro']);
  });

  it('OPS-046: nessuna immagine, porta, file di ambiente o rete nuova nel file di prova', () => {
    const text = meaningful(read(RESTORE)).join('\n');
    expect(text).not.toMatch(/\b(image|ports|env_file|networks|environment):/);
  });
});

describe('Caddy della prova (OPS-046)', () => {
  it('OPS-046: infra/ripristino/acme-staging.caddy contiene solo acme_ca con l’ambiente di prova di Let’s Encrypt', () => {
    expect(meaningful(read('infra/ripristino/acme-staging.caddy')).map((line) => line.trim())).toEqual([
      'acme_ca https://acme-staging-v02.api.letsencrypt.org/directory',
    ]);
  });

  it('OPS-046: il Caddyfile importa /etc/caddy/prova/*.caddy nelle opzioni globali, prima della chiusura del blocco globale', () => {
    const lines = meaningful(read('infra/caddy/Caddyfile'));
    const open = lines.indexOf('{');
    const close = lines.indexOf('}');
    const importLine = lines.findIndex((line) => line.trim() === 'import /etc/caddy/prova/*.caddy');
    expect(open, 'il blocco globale').toBe(0);
    expect(importLine, 'la riga import').toBeGreaterThan(open);
    expect(importLine, 'dentro il blocco globale').toBeLessThan(close);
    expect(lines[importLine]).toBe('\timport /etc/caddy/prova/*.caddy');
  });

  it('01§Servizi OPS-046: il Caddyfile è cambiato, quindi CADDY_TAG passa alla revisione 2.11.9-3', () => {
    expect(
      read('infra/versions.env')
        .split('\n')
        .filter((line) => line.startsWith('CADDY_TAG=')),
    ).toEqual(['CADDY_TAG=2.11.9-3']);
  });
});

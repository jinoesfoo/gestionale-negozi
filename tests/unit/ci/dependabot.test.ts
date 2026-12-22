import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { asMap, asSeq, asText, field, keysOf, parseYaml, type Plain, toPlain, type YamlMap } from './yaml-subset';

// Gli aggiornamenti automatici delle dipendenze (08 OPS-042; OPS-T09, note del piano; docs/due-postazioni.md,
// «Pull request automatiche delle dipendenze»): .github/dependabot.yml, letto con il lettore YAML dei test della CI
// (tests/unit/ci/yaml-subset.ts), che rifiuta le forme che non conosce.
// - Due ecosistemi, npm (package.json e pnpm-lock.yaml) e GitHub Actions (.github/workflows/), dalla radice; niente
//   Docker né altri ecosistemi (le immagini si aggiornano con i compiti).
// - Ogni lunedì, con il fuso Europe/Rome, e al massimo una pull request aperta per ecosistema
//   (open-pull-requests-limit: 1, che vale per gli aggiornamenti di versione; quelli di sicurezza hanno un limite loro).
// - Due gruppi per ecosistema: gli aggiornamenti di versione tutti in una pull request, quelli di sicurezza in un'altra
//   (applies-to: security-updates).
// - Le versioni maggiori restano fuori dal giro settimanale (di solito chiedono modifiche al codice: diventano compiti),
//   e alcuni pacchetti restano fuori anche dalle minori (nota «Dependabot (OPS-042)» di OPS-T09, corretta dopo la
//   revisione, 22/12/2026): `stripe`, perché ogni minore cambia la versione dell'API fissata (05 §Stripe); Better Auth,
//   fissato a 1.7.x dalla costituzione; Drizzle, ancora 0.x, dove una minore può rompere il codice; Next.js, le cui
//   minori la costituzione vuole controllate. I nomi sono scritti per intero, senza `*`.
// La parte automatica (la scansione riuscita dopo l'unione) si prova con la lista di controllo docs/verifiche/ops-t09.md.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const FILE = '.github/dependabot.yml';

const SCHEDULE = { interval: 'weekly', day: 'monday', time: '06:00', timezone: 'Europe/Rome' };
const MAJOR = 'version-update:semver-major';
const MINOR = 'version-update:semver-minor';
/** I pacchetti npm che restano fuori anche dalle versioni minori, con il motivo (nota del piano di OPS-T09). */
const MINOR_EXCLUDED: Record<string, string> = {
  stripe: 'ogni minore cambia la versione dell’API fissata (05 §Stripe)',
  'better-auth': 'Better Auth 1.7.x (costituzione)',
  '@better-auth/core': 'Better Auth 1.7.x, aggiornato insieme a better-auth (costituzione)',
  '@better-auth/passkey': 'Better Auth 1.7.x (costituzione)',
  auth: 'il CLI di Better Auth, stessa versione',
  'drizzle-orm': 'versione 0.x: una minore può rompere il codice',
  'drizzle-kit': 'versione 0.x: una minore può rompere le migrazioni',
  next: 'minori di Next.js controllate (costituzione)',
  'eslint-config-next': 'va insieme a next',
};
/** Le famiglie di pacchetti di cui ogni membro in package.json deve stare in MINOR_EXCLUDED. */
const MINOR_EXCLUDED_FAMILIES =
  /^(better-auth|@better-auth\/.+|drizzle-orm|drizzle-kit|next|eslint-config-next|@next\/.+)$/;
/** Le chiavi ammesse in ogni voce di updates: nient'altro (registri, vendor, codice esterno, rami diversi da main). */
const ALLOWED_UPDATE_KEYS = [
  'package-ecosystem',
  'directory',
  'schedule',
  'open-pull-requests-limit',
  'groups',
  'ignore',
];

function readConfig(): YamlMap {
  const path = join(ROOT, FILE);
  if (!existsSync(path)) throw new Error(`manca ${FILE}`);
  return asMap(parseYaml(readFileSync(path, 'utf8'), FILE), FILE);
}

function updates(): YamlMap[] {
  return asSeq(field(readConfig(), 'updates'), `${FILE}: updates`).items.map((item, index) =>
    asMap(item, `${FILE}: updates[${index}]`),
  );
}

/** La voce di updates dell'ecosistema dato: una sola. */
function updateFor(ecosystem: string): YamlMap {
  const found = updates().filter(
    (entry) => asText(field(entry, 'package-ecosystem'), 'package-ecosystem') === ecosystem,
  );
  expect(found, `una sola voce per ${ecosystem}`).toHaveLength(1);
  return found[0] as YamlMap;
}

/** I gruppi della voce, come valori semplici. */
function groupsOf(entry: YamlMap): Record<string, Plain> {
  const groups = toPlain(field(entry, 'groups'));
  expect(groups, 'groups').toBeTypeOf('object');
  return (groups ?? {}) as Record<string, Plain>;
}

const ECOSYSTEMS = ['npm', 'github-actions'] as const;

describe('.github/dependabot.yml: aggiornamenti automatici (OPS-042)', () => {
  it('OPS-042: il file c’è, nella forma che il lettore conosce, con version 2 e solo updates', () => {
    const config = readConfig();
    expect(keysOf(config).sort()).toEqual(['updates', 'version']);
    expect(asText(field(config, 'version'), 'version')).toBe('2');
  });

  it('OPS-042: gli ecosistemi sono npm e github-actions, una voce ciascuno, dalla radice del repository', () => {
    const entries = updates();
    expect(entries.map((entry) => asText(field(entry, 'package-ecosystem'), 'package-ecosystem')).sort()).toEqual(
      [...ECOSYSTEMS].sort(),
    );
    for (const entry of entries) expect(asText(field(entry, 'directory'), 'directory')).toBe('/');
  });

  it.each(ECOSYSTEMS)(
    'OPS-042: %s ogni lunedì alle 6 con il fuso Europe/Rome, al massimo una pull request aperta, senza chiavi in più',
    (ecosystem) => {
      const entry = updateFor(ecosystem);
      for (const key of keysOf(entry)) expect(ALLOWED_UPDATE_KEYS, `${ecosystem}: chiave ${key}`).toContain(key);
      expect(toPlain(field(entry, 'schedule'))).toStrictEqual(SCHEDULE);
      expect(asText(field(entry, 'open-pull-requests-limit'), 'open-pull-requests-limit')).toBe('1');
    },
  );

  it.each(ECOSYSTEMS)(
    'OPS-042: %s ha due gruppi, gli aggiornamenti di versione tutti insieme e quelli di sicurezza a parte',
    (ecosystem) => {
      const groups = Object.values(groupsOf(updateFor(ecosystem)));
      expect(groups).toHaveLength(2);
      expect(groups).toEqual(
        expect.arrayContaining([
          { 'applies-to': 'version-updates', patterns: ['*'] },
          { 'applies-to': 'security-updates', patterns: ['*'] },
        ]),
      );
    },
  );

  it.each(ECOSYSTEMS)(
    'OPS-042: %s lascia fuori dal giro settimanale le versioni maggiori di ogni dipendenza',
    (ecosystem) => {
      expect(toPlain(field(updateFor(ecosystem), 'ignore'))).toEqual(
        expect.arrayContaining([{ 'dependency-name': '*', 'update-types': [MAJOR] }]),
      );
    },
  );

  it('OPS-042: npm lascia fuori anche le versioni minori di stripe, Better Auth, Drizzle e Next.js, con i nomi per intero, e nessun’altra dipendenza per nome', () => {
    const ignore = toPlain(field(updateFor('npm'), 'ignore')) as Plain[];
    const named = ignore.filter((rule) => (rule as Record<string, Plain>)['dependency-name'] !== '*') as Record<
      string,
      Plain
    >[];
    expect(ignore.length, 'la regola delle maggiori più una per pacchetto').toBe(
      1 + Object.keys(MINOR_EXCLUDED).length,
    );
    expect(named.map((rule) => rule['dependency-name']).sort()).toEqual(Object.keys(MINOR_EXCLUDED).sort());
    for (const rule of named) {
      const name = String(rule['dependency-name']);
      expect(Object.keys(rule).sort(), `${name}: solo il nome e i tipi di aggiornamento`).toEqual([
        'dependency-name',
        'update-types',
      ]);
      expect(name, `${name}: il nome per intero, senza *`).not.toContain('*');
      expect(rule['update-types'], `${name}: ${MINOR_EXCLUDED[name]}`).toEqual(expect.arrayContaining([MINOR]));
    }
  });

  it('OPS-042: i pacchetti esclusi dalle minori esistono in package.json, e nessun pacchetto delle loro famiglie resta fuori dall’elenco', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const declared = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    for (const name of Object.keys(MINOR_EXCLUDED)) {
      expect(declared, `${name} in package.json`).toContain(name);
    }
    const family = declared.filter((name) => MINOR_EXCLUDED_FAMILIES.test(name));
    expect(family.filter((name) => !(name in MINOR_EXCLUDED))).toEqual([]);
  });

  it('OPS-042: github-actions non ignora nessuna azione per nome (solo le versioni maggiori di tutte)', () => {
    expect(toPlain(field(updateFor('github-actions'), 'ignore'))).toStrictEqual([
      { 'dependency-name': '*', 'update-types': [MAJOR] },
    ]);
  });
});

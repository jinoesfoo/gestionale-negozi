// Aiuti puri della configurazione del collaudo (09, introduzione; COL-T01, note del piano): gli indirizzi di
// produzione dal dominio di src/config/platform.ts, la lettura di .env.collaudo e la scelta di una prova con -g.
// Nessun segreto: i valori di .env.collaudo passano da process.env e non si stampano mai.
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { platform } from '../../../../src/config/platform';

/** Le variabili del solo runner Playwright che arrivano da .env.collaudo (09, introduzione). */
export const COLLAUDO_VARIABLES = ['COLLAUDO_IMAP_HOST', 'COLLAUDO_IMAP_USER', 'COLLAUDO_IMAP_PASSWORD'] as const;

export type CollaudoVariable = (typeof COLLAUDO_VARIABLES)[number];

/** Le origini del collaudo: gestionale, pannello, sito del prodotto e sito di un negozio. */
export interface CollaudoOrigins {
  readonly domain: string;
  readonly app: string;
  readonly admin: string;
  readonly product: string;
  shop(slug: string): string;
}

/**
 * Le origini dal dominio di produzione, `https://app.<dominio>`; `BASE_URL`, se c'è, sostituisce quella del gestionale
 * e da lì si ricavano le altre (deve essere `https://app.<dominio>`, senza percorso).
 */
export function collaudoOrigins(baseUrl: string | undefined = process.env.BASE_URL): CollaudoOrigins {
  const value = baseUrl === undefined || baseUrl.trim() === '' ? `https://app.${platform.domain}` : baseUrl.trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('BASE_URL non è un indirizzo: serve https://app.<dominio>.');
  }
  if (url.protocol !== 'https:' || !url.hostname.startsWith('app.') || url.port !== '' || url.pathname !== '/') {
    throw new Error('BASE_URL deve essere https://app.<dominio>, senza porta né percorso.');
  }
  const domain = url.hostname.slice('app.'.length);
  return {
    domain,
    app: `https://app.${domain}`,
    admin: `https://admin.${domain}`,
    product: `https://${domain}`,
    shop: (slug: string) => `https://${slug}.${domain}`,
  };
}

/**
 * Copia in `target` le variabili `names` del file di ambiente, se il file esiste, senza sostituire quelle già presenti.
 * Il messaggio d'errore nomina il file, mai i valori.
 */
export function loadEnvFile(
  path: string,
  names: readonly string[],
  target: Record<string, string | undefined> = process.env,
): void {
  if (!existsSync(path)) return;
  let values: Record<string, string | undefined>;
  try {
    values = parseEnv(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`${path} non si legge: controlla i permessi del file (docs/verifiche/col-t01.md, P2).`);
  }
  for (const name of names) {
    const value = values[name];
    if (value !== undefined && target[name] === undefined) target[name] = value;
  }
}

/** `-g` o `--grep` nella riga di comando di Playwright: la prova scelta a mano, anche una `@passo`. */
export function hasGrepArgument(argv: readonly string[]): boolean {
  return argv.some(
    (arg) => arg === '-g' || arg === '--grep' || arg.startsWith('--grep=') || (arg.startsWith('-g') && arg.length > 2),
  );
}

/** Il valore di una variabile di .env.collaudo, o un errore che dice dove scriverla. */
export function requireCollaudoVariable(name: CollaudoVariable, env: Record<string, string | undefined> = process.env) {
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(
      `Manca ${name}: crea .env.collaudo copiando .env.collaudo.example e scrivi i tre valori della casella di prova ` +
        '(docs/verifiche/col-t01.md, P2).',
    );
  }
  return value.trim();
}

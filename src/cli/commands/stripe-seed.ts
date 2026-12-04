// stripe:seed [--live] (BIL-001, BIL-T01; 01 riga 114 e 05, note del piano di BIL-T01): crea e riallinea su Stripe il
// listino di src/config/plans.ts e la configurazione del portale clienti, poi stampa la riga
// STRIPE_PORTAL_CONFIGURATION_ID=<id> da copiare in app.env. Senza --live usa STRIPE_SECRET_KEY, solo una chiave
// sk_test_; con --live solo STRIPE_LIVE_SECRET_KEY, una chiave sk_live_, passata per la sola esecuzione. Una chiave
// che contiene ancora CAMBIA si rifiuta. Non stampa mai le chiavi, il client, le risposte né il testo libero degli
// errori di Stripe: solo id, codici e conteggi.
import { plans, purchasableModules } from '@/config/plans';
import {
  seedStripe,
  StripeSeedError,
  type SeedListino,
  type SeedStripeClient,
  type SeedSummary,
} from '@/server/billing/seed';
import { createStripeClient } from '@/server/billing/stripe-client';
import type { CliCommand, CliCommandContext } from '../run';

/** Le dipendenze del comando: nei test un client e un seed finti, senza rete. */
export interface StripeSeedDeps {
  createClient: (key: string) => SeedStripeClient;
  seed: (client: SeedStripeClient, listino: SeedListino) => Promise<SeedSummary>;
}

const defaultDeps: StripeSeedDeps = { createClient: createStripeClient, seed: seedStripe };

const FAILURE = 1;
const TO_REPLACE = 'CAMBIA';
const LIVE_FLAG = '--live';

interface Mode {
  live: boolean;
  variable: 'STRIPE_SECRET_KEY' | 'STRIPE_LIVE_SECRET_KEY';
  prefix: 'sk_test_' | 'sk_live_';
}

const TEST_MODE: Mode = { live: false, variable: 'STRIPE_SECRET_KEY', prefix: 'sk_test_' };
const LIVE_MODE: Mode = { live: true, variable: 'STRIPE_LIVE_SECRET_KEY', prefix: 'sk_live_' };

function modeOf(args: readonly string[]): Mode | null {
  if (args.length === 0) return TEST_MODE;
  if (args.length === 1 && args[0] === LIVE_FLAG) return LIVE_MODE;
  return null;
}

function validKey(value: string | undefined, mode: Mode): value is string {
  return value !== undefined && value.startsWith(mode.prefix) && !value.includes(TO_REPLACE);
}

function keyProblem(context: CliCommandContext, mode: Mode): string[] {
  const lines = [
    `${context.name}: ${mode.variable} manca, è vuota, non comincia con ${mode.prefix} oppure contiene ancora ${TO_REPLACE}.`,
  ];
  if (mode.live) {
    lines.push(
      'La chiave reale non sta in nessun file di ambiente: si passa per questa sola esecuzione, in una shell di deploy ' +
        `(sudo -iu deploy), con read -rs ${mode.variable} && export ${mode.variable}, poi ` +
        `/srv/app/dc run --rm -e ${mode.variable} migrate node dist/cli.js ${context.name} ${LIVE_FLAG}, ` +
        `e alla fine unset ${mode.variable} (infra/README.md, «Dashboard Stripe», BIL-T01).`,
    );
  } else {
    lines.push(`Metti in ${mode.variable} la chiave segreta della sandbox Stripe (sk_test_…) di questo ambiente.`);
  }
  return lines;
}

function fieldOf(error: object, name: string): string | undefined {
  const value: unknown = (error as Record<string, unknown>)[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** La descrizione di un errore senza il testo libero di Stripe: tipo, codice, parametro, id della richiesta. */
function describeFailure(error: unknown): string {
  if (error instanceof StripeSeedError) return error.message;
  if (typeof error !== 'object' || error === null) return 'errore sconosciuto';
  const parts = [
    fieldOf(error, 'type') ?? fieldOf(error, 'name') ?? 'Error',
    ...(['code', 'param', 'requestId'] as const).flatMap((name) => {
      const value = fieldOf(error, name);
      return value === undefined ? [] : [`${name}=${value}`];
    }),
  ];
  return parts.join(' ');
}

function printList(context: CliCommandContext, label: string, ids: readonly string[]): void {
  context.io.out(`  ${label}: ${String(ids.length)}${ids.length > 0 ? ` (${ids.join(', ')})` : ''}`);
}

function printSummary(context: CliCommandContext, summary: SeedSummary): void {
  context.io.out('Prodotti:');
  printList(context, 'creati', summary.products.created);
  printList(context, 'aggiornati', summary.products.updated);
  printList(context, 'invariati', summary.products.unchanged);
  context.io.out('Prezzi:');
  printList(context, 'creati', summary.prices.created);
  printList(context, 'aggiornati', summary.prices.updated);
  printList(context, 'archiviati', summary.prices.archived);
  printList(context, 'invariati', summary.prices.unchanged);
  context.io.out(
    `Configurazione del portale ${summary.portal.action === 'created' ? 'creata' : 'aggiornata'}: ${summary.portal.id}`,
  );
  context.io.out(`STRIPE_PORTAL_CONFIGURATION_ID=${summary.portal.id}`);
}

/** Esegue stripe:seed con le dipendenze date; restituisce il codice di uscita. */
export async function runStripeSeed(context: CliCommandContext, deps: StripeSeedDeps): Promise<number> {
  const mode = modeOf(context.args);
  if (mode === null) {
    context.io.err(`${context.name}: l'unico argomento ammesso è ${LIVE_FLAG}.`);
    return FAILURE;
  }
  const key = context.env[mode.variable];
  if (!validKey(key, mode)) {
    for (const line of keyProblem(context, mode)) context.io.err(line);
    return FAILURE;
  }

  context.io.out(
    `${context.name}: modalità ${mode.live ? 'reale (live)' : 'test'}, ${String(plans.length)} piani e ` +
      `${String(purchasableModules.length)} moduli acquistabili.`,
  );
  let summary: SeedSummary;
  try {
    summary = await deps.seed(deps.createClient(key), { plans, purchasableModules });
  } catch (error) {
    context.io.err(`${context.name} non riuscito: ${describeFailure(error)}`);
    return FAILURE;
  }
  printSummary(context, summary);
  return 0;
}

export const command: CliCommand = {
  description: `[${LIVE_FLAG}] — crea e riallinea in Stripe listino e configurazione del portale clienti (BIL-T01).`,
  run: (context) => runStripeSeed(context, defaultDeps),
};

// Controllo di separazione fra negozi su un database vero, anche di produzione (collaudo C12, 09; 05 BIL-T09 e note del
// piano, decisioni 7, 8, 9 e 10; 02 NEG-T05 e NEG-012; 01, righe di STRIPE_SECRET_KEY e ISOLATION_APP_DATABASE_URL):
// la versione eseguibile del test di separazione e del test dei permessi, con lo stesso codice
// (src/server/db/isolation/checks.ts), lo stesso elenco consentito e le stesse fixture inerti dei test di
// integrazione. Sui server gira nel servizio migrate (`node dist/isolation-check.js`), con le credenziali del
// proprietario e di app_user del suo ambiente.
// - Prima di creare qualcosa controlla l'ambiente, senza collegarsi: lo schema del CLI, ISOLATION_APP_DATABASE_URL
//   (app_user, per i controlli con e senza contesto) e una STRIPE_SECRET_KEY che inizia con sk_test_ e non contiene
//   CAMBIA, perché pulisce i suoi negozi con lo stesso codice di admin:purge-test-shops (01). Se qualcosa non va
//   nomina la variabile, mai il valore, ed esce con 1.
// - Crea due negozi di prova, A e B (is_test e purge_requested_at, sottodomini e utenti casuali, così due esecuzioni non
//   si scontrano e nessun negozio vero si chiama così), con una riga in ogni tabella di negozio, e ne scrive gli id.
// - Esegue NEG-002 (RLS forzata e policy, viste), NEG-004 (fixture per ogni tabella; con il contesto di A nessuna riga
//   di B letta, scritta, cancellata o copiata; TRUNCATE e spostamenti rifiutati), NEG-003 (senza contesto nessuna riga
//   e inserimento rifiutato dalla policy, sulla stessa connessione) e NEG-012 (permessi, proprietari e appartenenze dei
//   ruoli di runtime). Il catalogo lo legge la connessione del proprietario; i controlli con e senza contesto usano un
//   pool di app_user di una sola connessione (createIsolationAppConnection), come chiede NEG-003. Ogni violazione è una
//   riga con soli nomi e codici.
// - Alla fine, anche dopo un errore e solo se ha creato negozi, li cancella con purgeTestShops e l'elenco dei loro id,
//   mai con la scelta «tutti» (decisione 7): abbonamento Stripe (le fixture non ne hanno), tutte le versioni dei file
//   sotto shops/<id>/ e purge_shop. Se la pulizia non riesce scrive il comando da rilanciare.
// Esce con 0 solo senza violazioni e con la pulizia riuscita. Non scrive mai i valori dell'ambiente né i messaggi
// degli errori imprevisti, solo il loro codice.
import { randomBytes } from 'node:crypto';
import { purgeTestShops } from '@/cli/commands/admin-purge-test-shops';
import type { CliIo } from '@/cli/run';
import { EnvError, parseCliEnv, type CliEnv } from '@/config/env';
import { isEntryPoint } from '@/lib/entry-point';
import { createStripeClient } from '@/server/billing/stripe-client';
import { createDbContext } from '@/server/db/context';
import {
  contextViolations,
  fixtureViolations,
  inShopRolledBack,
  noContextViolations,
  nonTableViolations,
  privilegeViolations,
  rlsViolations,
  shopTables,
  truncateAndMoveViolations,
} from '@/server/db/isolation/checks';
import { createFixtureShop, SHOP_DATA_FIXTURES } from '@/server/db/isolation/fixtures';
import {
  createIsolationAppConnection,
  createOwnerConnection,
  type IsolationAppConnection,
  type OwnerConnection,
} from '@/server/db/owner-client';
import { deleteAllVersions, shopFilesPrefix } from '@/server/storage/delete-all-versions';
import { createStorage, storageConfigFromEnv } from '@/server/storage/s3';

const NAME = 'isolation-check';
const FAILURE_EXIT_CODE = 1;
/** Un codice d'errore che si può scrivere: lettere, cifre, «_», «.» e «-», mai testo libero. */
const PRINTABLE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/** L'ambiente controllato: lo schema del CLI, l'indirizzo di app_user e la chiave Stripe della sandbox. */
interface CheckedEnv {
  cliEnv: CliEnv;
  appUrl: string;
  stripeKey: string;
}

/** Il codice di un errore imprevisto (SQLSTATE, codice di Node o di S3, oppure il nome), mai il messaggio. */
function errorCode(error: unknown): string {
  const { code, name } = (typeof error === 'object' && error !== null ? error : {}) as {
    code?: unknown;
    name?: unknown;
  };
  for (const candidate of [code, name]) {
    if (typeof candidate === 'string' && PRINTABLE_CODE.test(candidate)) return candidate;
  }
  return 'senza codice';
}

/** I controlli dell'ambiente, prima di qualunque collegamento; null se qualcosa non va, dopo averlo scritto. */
function checkEnv(env: Readonly<Record<string, string | undefined>>, io: CliIo): CheckedEnv | null {
  let cliEnv: CliEnv;
  try {
    cliEnv = parseCliEnv(env);
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    // Solo i nomi delle variabili, mai i valori.
    io.err(`${NAME}: ambiente non valido. ${error.message}`);
    return null;
  }
  const appUrl = cliEnv.ISOLATION_APP_DATABASE_URL;
  if (appUrl === undefined || appUrl === '') {
    io.err(
      `${NAME}: manca ISOLATION_APP_DATABASE_URL, l'indirizzo del database come app_user per i controlli con e senza ` +
        'contesto. Non ho creato nulla.',
    );
    return null;
  }
  const stripeKey = cliEnv.STRIPE_SECRET_KEY;
  if (stripeKey === undefined || !stripeKey.startsWith('sk_test_') || stripeKey.includes('CAMBIA')) {
    io.err(
      `${NAME}: STRIPE_SECRET_KEY manca, non comincia con sk_test_ oppure contiene ancora CAMBIA: serve la chiave della ` +
        'sandbox, con cui la pulizia annulla gli abbonamenti dei negozi di prova (01). Non ho creato nulla.',
    );
    return null;
  }
  return { cliEnv, appUrl, stripeKey };
}

/** Sottodominio, nome e utente casuali di un negozio di prova (sottodominio valido per NEG-001: al più 40 caratteri). */
function randomShop(label: 'A' | 'B') {
  const suffix = randomBytes(6).toString('hex');
  const id = `isolation-check-${label.toLowerCase()}-${suffix}`;
  return { subdomain: id, name: `Negozio ${label} di isolation-check`, userId: id, isTest: true, purgeRequested: true };
}

/**
 * Crea i due negozi di prova (ne aggiunge gli id a `created` appena esistono, per la pulizia) con le loro righe ed
 * esegue i controlli; restituisce le violazioni.
 */
async function runChecks(
  owner: OwnerConnection['pool'],
  appPool: IsolationAppConnection['pool'],
  created: string[],
  io: CliIo,
): Promise<string[]> {
  const shopA = await createFixtureShop(owner, randomShop('A'));
  created.push(shopA.id);
  const shopB = await createFixtureShop(owner, randomShop('B'));
  created.push(shopB.id);
  io.out(`${NAME}: negozi di prova creati: ${shopA.id}, ${shopB.id}.`);
  for (const fixture of Object.values(SHOP_DATA_FIXTURES)) {
    await fixture(owner, shopA);
    await fixture(owner, shopB);
  }

  const context = createDbContext(appPool);
  const shops = { shopA, shopB };
  const violations: string[] = [];
  violations.push(...(await rlsViolations(owner)));
  violations.push(...(await nonTableViolations(owner)));
  violations.push(...(await fixtureViolations(owner)));
  violations.push(...(await contextViolations(owner, context, shops)));
  violations.push(
    ...(await truncateAndMoveViolations(owner, await shopTables(owner), shops, (statement) =>
      inShopRolledBack(context, shopA, statement),
    )),
  );
  violations.push(...(await noContextViolations(owner, context, appPool, shopA)));
  violations.push(...(await privilegeViolations(owner)));
  return violations;
}

/**
 * Cancella i negozi di prova creati, con il codice di admin:purge-test-shops; true se li ha cancellati tutti. Se no,
 * scrive il comando da rilanciare.
 */
async function cleanUp(
  owner: OwnerConnection,
  checked: CheckedEnv,
  ids: readonly string[],
  io: CliIo,
): Promise<boolean> {
  let storage: ReturnType<typeof createStorage> | undefined;
  try {
    const code = await purgeTestShops(
      {
        owner,
        stripe: () => createStripeClient(checked.stripeKey),
        deleteFiles: async (shopId) => {
          storage ??= createStorage(storageConfigFromEnv(checked.cliEnv));
          await deleteAllVersions(storage, shopFilesPrefix(shopId));
        },
        io,
      },
      ids,
    );
    if (code === 0) {
      io.out(`${NAME}: negozi di prova cancellati.`);
      return true;
    }
  } catch (error) {
    io.err(`${NAME}: pulizia interrotta da un errore (${errorCode(error)}).`);
  } finally {
    storage?.client.destroy();
  }
  io.err(
    `${NAME}: i negozi di prova creati non sono stati cancellati tutti: quando il problema è risolto, lancia ` +
      `node dist/cli.js admin:purge-test-shops --ids ${ids.join(',')}`,
  );
  return false;
}

/** Il controllo completo; restituisce il codice d'uscita: 0 senza violazioni e con la pulizia riuscita, 1 altrimenti. */
export async function runIsolationCheck(env: Readonly<Record<string, string | undefined>>, io: CliIo): Promise<number> {
  const checked = checkEnv(env, io);
  if (checked === null) return FAILURE_EXIT_CODE;

  const owner = createOwnerConnection(checked.cliEnv.DATABASE_OWNER_URL);
  const app = createIsolationAppConnection(checked.appUrl);
  const created: string[] = [];
  let failed = false;
  try {
    try {
      const violations = await runChecks(owner.pool, app.pool, created, io);
      for (const violation of violations) io.err(`${NAME}: ${violation}`);
      if (violations.length > 0) {
        io.err(`${NAME}: ${violations.length} violazioni.`);
        failed = true;
      } else {
        io.out(`${NAME}: nessuna violazione.`);
      }
    } catch (error) {
      io.err(`${NAME}: controlli interrotti da un errore (${errorCode(error)}): il controllo non è riuscito.`);
      failed = true;
    } finally {
      if (created.length > 0 && !(await cleanUp(owner, checked, created, io))) failed = true;
    }
  } finally {
    await app.close().catch(() => undefined);
    await owner.close().catch(() => undefined);
  }
  return failed ? FAILURE_EXIT_CODE : 0;
}

const consoleIo: CliIo = {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

if (isEntryPoint(import.meta.url, NAME)) {
  // process.exit: una connessione rimasta aperta non deve tenere vivo il processo.
  const code = await runIsolationCheck(process.env, consoleIo).catch((error: unknown) => {
    console.error(`${NAME}: errore imprevisto (${errorCode(error)}).`);
    return FAILURE_EXIT_CODE;
  });
  process.exit(code);
}

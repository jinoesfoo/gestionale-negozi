// admin:purge-test-shops [--ids <id,…>] (05, riga di BIL-T09 e BIL-013; note del piano di BIL-T09, decisioni 5, 6, 7 e
// 13; 09 §Pulizia dopo il collaudo; 01, riga di STRIPE_SECRET_KEY): cancella i negozi di prova (is_test). Senza --ids
// tutti, con --ids solo quelli indicati e solo se is_test: un id senza negozio e un negozio che non è di prova si
// segnalano e non si toccano. Per ogni negozio, in ordine: imposta purge_requested_at, solo se nullo, con la riga di
// piattaforma test_shop_purge_requested (purge-cli.ts, una transazione che finisce subito: mentre cancella i file il
// comando non tiene bloccata la riga del negozio) e rilegge il negozio; se la sua riga di subscriptions ha un
// abbonamento Stripe lo rilegge con la chiave della sandbox: canceled o incomplete_expired = niente da annullare,
// resource_missing = negozio saltato con il suggerimento billing:reset-customer <id> (può essere un abbonamento reale,
// o di prova con il test clock scaduto), un altro errore = saltato, gli altri stati = subscriptions.cancel e, se
// fallisce, una nuova rilettura (annullato = si prosegue, altrimenti saltato). Un negozio saltato per Stripe torna con
// purge_requested_at nullo e la riga test_shop_purge_withdrawn, solo se l'aveva impostato il comando. Poi cancella
// tutte le versioni e i delete marker dei file sotto shops/<id>/ e infine chiama purge_shop; dopo un errore dei file
// (il database non si tocca) o del database purge_requested_at resta impostato: il negozio va ancora cancellato, e si
// rilancia il comando. Un negozio saltato non ferma gli altri.
// La decisione sull'abbonamento è la funzione pura testSubscriptionVerdict (decisione 6): cancelSubscription di
// sync.ts non si riusa, perché conta resource_missing come riuscita. isolation-check (decisione 9) pulisce i suoi
// negozi con purgeTestShops e l'elenco dei loro id, mai con la scelta «tutti».
// Codici d'uscita: 0 tutti cancellati, o nessun negozio di prova da cancellare; 2 uso sbagliato, elenco vuoto o chiave
// non valida (STRIPE_SECRET_KEY che manca, non comincia con sk_test_ o contiene ancora CAMBIA), senza toccare nulla né
// aprire il database; 3 almeno un negozio saltato (inesistente, non di prova, Stripe, file, database); 1 errore
// imprevisto, che stampa runCli. Il client Stripe si crea al primo negozio con un abbonamento, l'archivio dei file al
// primo negozio da cancellare, una volta per esecuzione. Non stampa mai la chiave né il testo libero degli errori di
// Stripe, dell'archivio o del database: solo tipi e codici.
import type { CliEnv } from '@/config/env';
import { isResourceMissing } from '@/server/billing/billing-stripe';
import { createStripeClient } from '@/server/billing/stripe-client';
import type { OwnerConnectionLike } from '@/server/db/billing-cli';
import { createOwnerConnection } from '@/server/db/owner-client';
import {
  purgeShopAsOwner,
  requestTestShopPurge,
  testShopTargets,
  withdrawTestShopPurgeRequest,
} from '@/server/db/purge-cli';
import { deleteAllVersions, shopFilesPrefix, StorageError } from '@/server/storage/delete-all-versions';
import { createStorage, storageConfigFromEnv } from '@/server/storage/s3';
import type { CliCommand, CliCommandContext, CliIo } from '../run';

const NAME = 'admin:purge-test-shops';
const DESCRIPTION = '[--ids <id,…>] — cancella i negozi di prova (BIL-T09).';
const IDS_FLAG = '--ids';
const USAGE_EXIT_CODE = 2;
const SKIPPED_EXIT_CODE = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Gli stati di un abbonamento finito: niente da annullare. */
const ENDED_STATUSES: ReadonlySet<string> = new Set(['canceled', 'incomplete_expired']);
/** Un tipo, un codice o uno stato che si può stampare: solo lettere, cifre e «_», mai testo libero. */
const PRINTABLE = /^[A-Za-z0-9_]{1,64}$/;

/** Gli argomenti: i negozi indicati con --ids (in minuscolo, senza ripetizioni, in ordine) o tutti i negozi di prova. */
export type PurgeArgs = { ok: true; ids: readonly string[] | 'all' } | { ok: false };

/** Senza argomenti tutti i negozi di prova; `--ids <id,…>` o `--ids=<id,…>`, una volta sola, con soli uuid. */
export function parsePurgeArgs(args: readonly string[]): PurgeArgs {
  let value: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    let current: string;
    if (arg === IDS_FLAG) {
      const next = args[index + 1];
      if (next === undefined) return { ok: false };
      current = next;
      index += 1;
    } else if (arg.startsWith(`${IDS_FLAG}=`)) {
      current = arg.slice(IDS_FLAG.length + 1);
    } else {
      return { ok: false };
    }
    if (value !== undefined) return { ok: false };
    value = current;
  }
  if (value === undefined) return { ok: true, ids: 'all' };
  // Un valore vuoto, di sole virgole o con un elemento vuoto ha almeno un elemento che non è un uuid.
  const parts = value.split(',');
  if (!parts.every((part) => UUID.test(part))) return { ok: false };
  return { ok: true, ids: [...new Set(parts.map((part) => part.toLowerCase()))] };
}

/** La lettura di un abbonamento su Stripe: lo stato, resource_missing oppure un altro errore. */
export type SubscriptionRead = { status: string } | 'missing' | 'error';

/** Che cosa fare dell'abbonamento: niente, annullarlo, oppure saltare il negozio (resource_missing o un errore). */
export type TestSubscriptionVerdict = 'nothing' | 'cancel' | 'skip_missing' | 'skip_error';

/**
 * La decisione sull'abbonamento di un negozio di prova (decisione 6): canceled e incomplete_expired non hanno niente da
 * annullare; resource_missing salta il negozio (può essere un abbonamento reale); un altro errore di Stripe lo salta;
 * ogni altro stato si annulla alla prima lettura e salta il negozio alla rilettura dopo un annullamento fallito.
 */
export function testSubscriptionVerdict(read: SubscriptionRead, afterFailedCancel: boolean): TestSubscriptionVerdict {
  if (read === 'missing') return 'skip_missing';
  if (read === 'error') return 'skip_error';
  if (ENDED_STATUSES.has(read.status)) return 'nothing';
  return afterFailedCancel ? 'skip_error' : 'cancel';
}

/** I metodi di Stripe che servono al comando. */
export interface PurgeStripe {
  subscriptions: {
    retrieve(id: string): PromiseLike<{ status: string }>;
    cancel(id: string): PromiseLike<unknown>;
  };
}

/** Ciò che serve a purgeTestShops: lo usano il comando e la pulizia di isolation-check. */
export interface PurgeTestShopsContext {
  /** La connessione del proprietario, aperta e chiusa da chi chiama. */
  owner: OwnerConnectionLike;
  /** Il client Stripe con la chiave sk_test_ già controllata: si chiama solo per un negozio con un abbonamento. */
  stripe: () => PurgeStripe;
  /** Cancella tutte le versioni e i delete marker dei file del negozio (shops/<id>/). */
  deleteFiles: (shopId: string) => Promise<void>;
  io: CliIo;
}

/** Tipo e codice di un errore di Stripe, solo se stampabili; mai il messaggio, che è testo libero. */
function describeStripeError(error: unknown): string {
  const { type, code } = (typeof error === 'object' && error !== null ? error : {}) as {
    type?: unknown;
    code?: unknown;
  };
  const parts = [type, code].filter((part): part is string => typeof part === 'string' && PRINTABLE.test(part));
  return parts.length === 0 ? 'errore' : parts.join(', ');
}

/**
 * Il codice di un errore dei file o del database: passo e codice di StorageError, il codice SQLSTATE di DbError,
 * altrimenti `code` o il nome dell'errore, solo se stampabili; mai il messaggio (chiavi, bucket, indirizzi, valori).
 */
function failureCode(error: unknown): string {
  if (error instanceof StorageError) {
    const parts = [error.step, error.code].filter((part) => PRINTABLE.test(part));
    return parts.length === 0 ? 'errore' : parts.join(', ');
  }
  const { code, name } = (typeof error === 'object' && error !== null ? error : {}) as {
    code?: unknown;
    name?: unknown;
  };
  return [code, name].find((part): part is string => typeof part === 'string' && PRINTABLE.test(part)) ?? 'errore';
}

interface SubscriptionReading {
  read: SubscriptionRead;
  /** Tipo e codice dell'errore, per read = 'error'. */
  error?: string;
}

/** Rilegge l'abbonamento su Stripe; resource_missing si riconosce dal codice dell'errore, mai dal messaggio. */
async function readSubscription(stripe: () => PurgeStripe, subscriptionId: string): Promise<SubscriptionReading> {
  try {
    const { status } = await stripe().subscriptions.retrieve(subscriptionId);
    return { read: { status } };
  } catch (error) {
    return isResourceMissing(error) ? { read: 'missing' } : { read: 'error', error: describeStripeError(error) };
  }
}

type StripeOutcome = { kind: 'settled' } | { kind: 'missing' } | { kind: 'failed'; reason: string };

/**
 * L'abbonamento del negozio su Stripe (decisione 6): rilettura, decisione, annullamento se serve e, se l'annullamento
 * fallisce, una nuova rilettura e la decisione dopo l'annullamento fallito.
 */
async function settleSubscription(stripe: () => PurgeStripe, subscriptionId: string): Promise<StripeOutcome> {
  const first = await readSubscription(stripe, subscriptionId);
  const verdict = testSubscriptionVerdict(first.read, false);
  if (verdict === 'nothing') return { kind: 'settled' };
  if (verdict === 'skip_missing') return { kind: 'missing' };
  if (verdict === 'skip_error') {
    return {
      kind: 'failed',
      reason: `Stripe non ha risposto alla lettura dell'abbonamento (${first.error ?? 'errore'})`,
    };
  }
  let cancelError: string;
  try {
    await stripe().subscriptions.cancel(subscriptionId);
    return { kind: 'settled' };
  } catch (error) {
    cancelError = describeStripeError(error);
  }
  const again = await readSubscription(stripe, subscriptionId);
  const finalVerdict = testSubscriptionVerdict(again.read, true);
  if (finalVerdict === 'nothing') return { kind: 'settled' };
  if (finalVerdict === 'skip_missing') return { kind: 'missing' };
  const state =
    typeof again.read === 'object'
      ? `risulta ancora ${PRINTABLE.test(again.read.status) ? again.read.status : 'non annullato'}`
      : `non ha risposto alla rilettura (${again.error ?? 'errore'})`;
  return { kind: 'failed', reason: `Stripe non ha annullato l'abbonamento (${cancelError}) e ${state}` };
}

/**
 * Un negozio di prova scelto dal comando: richiesta, abbonamento, file e database, in quest'ordine. true se l'ha
 * cancellato; false se l'ha saltato, dopo averlo scritto sullo standard error.
 */
async function purgeTestShop(context: PurgeTestShopsContext, id: string): Promise<boolean> {
  const { owner, io } = context;
  const requested = await requestTestShopPurge(owner, id);
  // Riletto dopo la richiesta: is_test e purge_requested_at, se il comando non l'ha impostato ora (richiesta già fatta,
  // o negozio cambiato da un'altra sessione dopo la scelta), e l'abbonamento Stripe di adesso.
  const [current] = await testShopTargets(owner, [id]);
  if (current === undefined) {
    io.err(`${id}: negozio inesistente, non toccato.`);
    return false;
  }
  if (!current.isTest || current.purgeRequestedAt === null) {
    io.err(
      `${id}: saltato: il negozio è cambiato durante il comando (non è più di prova, o la richiesta di cancellazione ` +
        'è stata ritirata); non ho cancellato nulla: controlla il negozio e rilancia il comando.',
    );
    return false;
  }

  if (current.subscriptionId !== null) {
    const outcome = await settleSubscription(context.stripe, current.subscriptionId);
    if (outcome.kind !== 'settled') {
      // Il motivo prima del ritiro: se il ritiro non riesce, la riga che dice perché il negozio è saltato c'è già.
      io.err(
        outcome.kind === 'missing'
          ? `${id}: saltato: Stripe, con la chiave di test, non trova l'abbonamento del negozio (resource_missing): può ` +
              "essere un abbonamento reale, oppure di prova con il test clock scaduto. Il negozio resta com'era; se " +
              `l'abbonamento è di prova, lancia billing:reset-customer ${id} e poi di nuovo questo comando.`
          : `${id}: saltato: ${outcome.reason}. Il negozio resta com'era: rilancia il comando.`,
      );
      // Decisione 5: la richiesta si ritira solo se l'aveva fatta il comando.
      if (requested) {
        try {
          await withdrawTestShopPurgeRequest(owner, id);
        } catch (error) {
          io.err(
            `${id}: la richiesta di cancellazione non è stata ritirata (${failureCode(error)}): purge_requested_at ` +
              'resta impostato, e i lavori pianificati ignorano il negozio finché non lo si azzera.',
          );
        }
      }
      return false;
    }
  }

  try {
    await context.deleteFiles(id);
  } catch (error) {
    io.err(
      `${id}: saltato: la cancellazione dei file non è riuscita (${failureCode(error)}); il database non è stato ` +
        'toccato e il negozio resta da cancellare: rilancia il comando.',
    );
    return false;
  }
  let purged: boolean;
  try {
    purged = await purgeShopAsOwner(owner, id, current.subscriptionId);
  } catch (error) {
    io.err(
      `${id}: saltato: la cancellazione nel database non è riuscita (${failureCode(error)}); i file sono già stati ` +
        'cancellati e il negozio resta da cancellare: controlla il negozio e rilancia il comando.',
    );
    return false;
  }
  if (!purged) {
    io.err(
      `${id}: saltato: nel database il negozio è cambiato dopo i controlli (non è più di prova, la richiesta di ` +
        "cancellazione è stata ritirata o l'abbonamento Stripe è un altro); i file sono già stati cancellati, il " +
        'resto no: controlla il negozio e rilancia il comando.',
    );
    return false;
  }
  io.out(`${id}: cancellato.`);
  return true;
}

/**
 * Cancella i negozi di prova scelti: 'all' tutti i negozi is_test, oppure gli id dati (isolation-check passa i suoi).
 * Restituisce il codice d'uscita: 0 tutti cancellati o nessun negozio di prova; 2 elenco vuoto o con un id che non è
 * un uuid, senza toccare nulla; 3 almeno un negozio saltato. Gli errori imprevisti (database non raggiungibile) escono.
 */
export async function purgeTestShops(context: PurgeTestShopsContext, ids: readonly string[] | 'all'): Promise<number> {
  const { owner, io } = context;
  let wanted: readonly string[] | 'all' = 'all';
  if (ids !== 'all') {
    if (ids.length === 0) {
      io.err(`${NAME}: l'elenco dei negozi da cancellare è vuoto: non ho toccato nulla.`);
      return USAGE_EXIT_CODE;
    }
    if (!ids.every((id) => UUID.test(id))) {
      io.err(`${NAME}: l'elenco dei negozi contiene un id che non è un uuid: non ho toccato nulla.`);
      return USAGE_EXIT_CODE;
    }
    wanted = [...new Set(ids.map((id) => id.toLowerCase()))];
  }

  const targets = await testShopTargets(owner, wanted);
  if (wanted === 'all' && targets.length === 0) {
    io.out(`${NAME}: nessun negozio di prova da cancellare.`);
    return 0;
  }
  const byId = new Map(targets.map((target) => [target.id, target]));
  const order = wanted === 'all' ? targets.map((target) => target.id) : wanted;
  // Il client Stripe solo per il primo negozio con un abbonamento, poi lo stesso per gli altri.
  let client: PurgeStripe | undefined;
  const shopContext: PurgeTestShopsContext = { ...context, stripe: () => (client ??= context.stripe()) };

  let purged = 0;
  let skipped = 0;
  for (const id of order) {
    const target = byId.get(id);
    let done = false;
    if (target === undefined) {
      io.err(`${id}: negozio inesistente, non toccato.`);
    } else if (!target.isTest) {
      io.err(`${id}: non è un negozio di prova, non toccato.`);
    } else {
      try {
        done = await purgeTestShop(shopContext, id);
      } catch (error) {
        // Un errore del database su questo negozio (richiesta, rilettura) non ferma gli altri: è un negozio saltato.
        io.err(
          `${id}: saltato: errore del database (${failureCode(error)}); controlla il negozio e rilancia il comando.`,
        );
      }
    }
    if (done) purged += 1;
    else skipped += 1;
  }
  io.out(`${NAME}: ${purged} cancellati, ${skipped} saltati.`);
  return skipped === 0 ? 0 : SKIPPED_EXIT_CODE;
}

export interface AdminPurgeTestShopsDeps {
  /** Il client Stripe per la chiave data (i test lo sostituiscono). */
  stripe?: (key: string) => PurgeStripe;
  /** La cancellazione dei file di un negozio, costruita dall'ambiente (i test la sostituiscono per simulare un guasto). */
  deleteFiles?: (env: CliEnv) => (shopId: string) => Promise<void>;
}

/** La cancellazione dei file dell'ambiente, con l'archivio creato al primo negozio e chiuso alla fine dell'esecuzione. */
function storageFiles(env: CliEnv): { deleteFiles: (shopId: string) => Promise<void>; close: () => void } {
  let storage: ReturnType<typeof createStorage> | undefined;
  return {
    deleteFiles: async (shopId) => {
      storage ??= createStorage(storageConfigFromEnv(env));
      await deleteAllVersions(storage, shopFilesPrefix(shopId));
    },
    close: () => storage?.client.destroy(),
  };
}

async function run(
  { name, args, env, io }: CliCommandContext,
  stripeFor: (key: string) => PurgeStripe,
  deleteFilesFor: AdminPurgeTestShopsDeps['deleteFiles'],
): Promise<number> {
  const parsed = parsePurgeArgs(args);
  if (!parsed.ok) {
    io.err(
      `Uso: ${name} [${IDS_FLAG} <id,…>]: senza ${IDS_FLAG} cancella tutti i negozi di prova; con ${IDS_FLAG} solo ` +
        'quelli indicati, con gli id (uuid) separati da virgole, una volta sola.',
    );
    return USAGE_EXIT_CODE;
  }
  const key = env.STRIPE_SECRET_KEY;
  if (key === undefined || !key.startsWith('sk_test_') || key.includes('CAMBIA')) {
    io.err(
      `${name}: STRIPE_SECRET_KEY manca, non comincia con sk_test_ oppure contiene ancora CAMBIA: serve la chiave della ` +
        'sandbox, che annulla gli abbonamenti dei negozi di prova prima di cancellarli. Non ho toccato nulla.',
    );
    return USAGE_EXIT_CODE;
  }

  const files =
    deleteFilesFor === undefined ? storageFiles(env) : { deleteFiles: deleteFilesFor(env), close: () => undefined };
  const owner = createOwnerConnection(env.DATABASE_OWNER_URL);
  try {
    return await purgeTestShops(
      { owner, stripe: () => stripeFor(key), deleteFiles: files.deleteFiles, io },
      parsed.ids,
    );
  } finally {
    files.close();
    await owner.close().catch(() => undefined);
  }
}

/** Il comando, con il client Stripe e la cancellazione dei file dati (i test li sostituiscono) o quelli veri. */
export function createAdminPurgeTestShopsCommand(deps: AdminPurgeTestShopsDeps = {}): CliCommand {
  const stripeFor = deps.stripe ?? ((key: string) => createStripeClient(key));
  return { description: DESCRIPTION, run: (context) => run(context, stripeFor, deps.deleteFiles) };
}

export const command: CliCommand = createAdminPurgeTestShopsCommand();
